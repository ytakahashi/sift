import { Hono, type Context } from 'hono';
import { stream } from 'hono/streaming';
import type { DiffProvider } from '../../domain/diff/diff-provider';
import { createDiffFileId } from '../../domain/diff/file-id';
import type { ConfirmedFileGeneration } from '../../domain/diff/file-generation';
import type { DiffFile } from '../../domain/diff/types';
import type { AnchoredNoteTarget } from '../../domain/notes/anchored-note';
import { isNoteEligibleFile } from '../../domain/notes/note-eligibility';
import { resolveLineNoteTarget } from '../../domain/notes/resolve-line-note-target';
import type { NoteCreateTarget } from '../../domain/notes/types';
import type { RepositoryId } from '../../domain/repository/repository';
import type { Env } from './env';
import { REVIEW_PARTICIPANT_HEADER } from '../contract/review-transport';
import type { FileGenerationProvider } from '../services/file-generation-provider';
import type { NotesCurrentState, NotesStore, ReviewCommentDraft } from '../services/notes-store';
import {
  NoteGenerationUnavailableError,
  NoteRequestValidationError,
  NoteTargetResolutionError,
} from '../services/notes-store';
import type { RepositoryResolver } from '../services/repository-resolver';
import {
  isSubmoduleIndexEntry,
  type RepositoryIndexEntry,
  type RepositoryIndexProvider,
} from '../services/repository-index-provider';
import { toNoteResponse } from './note-response';
import {
  parseReviewRequest,
  ReviewCommentError,
  reviewParticipantIdSchema,
  reviewPollRequestSchema,
  reviewRequestSchema,
  reviewResponseRequestSchema,
} from './review-request';
import { handleRouteError } from './route-error';

export interface CreateNotesRoutesOptions {
  repositoryResolver: RepositoryResolver;
  notesStore: NotesStore;
  createDiffProvider: (repositoryPath: string) => DiffProvider;
  createFileGenerationProvider: (repositoryPath: string) => FileGenerationProvider;
  createRepositoryIndexProvider: (repositoryPath: string) => RepositoryIndexProvider;
  notifyNotesChanged: (repoId: RepositoryId) => void;
}

/** Current repository state shared between reconcile and POST target resolution. */
interface RepoNotesContext extends NotesCurrentState {
  repoId: RepositoryId;
  /** Index entries for requested file targets outside the diff. */
  repositoryTargets?: ReadonlyMap<string, RepositoryIndexEntry>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonBody(c: Context<Env>): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch (_error: unknown) {
    throw new NoteRequestValidationError('Note request body must be a JSON object.');
  }
  if (!isRecord(body)) {
    throw new NoteRequestValidationError('Note request body must be a JSON object.');
  }
  return body;
}

function readNoteBody(body: Record<string, unknown>): string {
  const noteBody = body.body;
  if (typeof noteBody !== 'string' || noteBody.trim() === '') {
    throw new NoteRequestValidationError('Note requires a non-empty string body.');
  }
  return noteBody;
}

function readPositiveLineNumber(value: unknown, fieldName: 'startLine' | 'endLine'): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new NoteRequestValidationError(
      `Line note target requires a positive integer "${fieldName}" (new-file-side line number).`,
    );
  }
  return value;
}

function readRepositoryRelativeNotePath(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new NoteRequestValidationError('Note target requires a non-empty string path.');
  }

  // Note paths are portable repository-relative identities. Reject both POSIX
  // and Windows escape forms before they can reach Git or filesystem ports.
  const isAbsolute =
    value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(value);
  const hasParentSegment = value.split(/[\\/]/).includes('..');
  if (isAbsolute || hasParentSegment || value.includes('\0')) {
    throw new NoteRequestValidationError(
      'Note target path must be repository-relative and must not contain parent-directory segments.',
    );
  }

  return value;
}

function readCreateTarget(body: Record<string, unknown>): NoteCreateTarget {
  const target = body.target;
  if (!isRecord(target)) {
    throw new NoteRequestValidationError('Note requires a target object.');
  }

  const path = readRepositoryRelativeNotePath(target.path);

  if (target.kind === 'file') {
    if (target.bucket !== undefined) {
      throw new NoteRequestValidationError(
        'File notes are pane-agnostic; "bucket" is not allowed for target kind "file".',
      );
    }
    return { kind: 'file', path };
  }

  if (target.kind === 'line') {
    const startLine = readPositiveLineNumber(target.startLine, 'startLine');
    const endLine = readPositiveLineNumber(target.endLine, 'endLine');
    if (startLine > endLine) {
      throw new NoteRequestValidationError(
        'Line note target requires "startLine" to be less than or equal to "endLine".',
      );
    }
    const bucket = target.bucket;
    if (bucket !== undefined && bucket !== 'working' && bucket !== 'staged') {
      throw new NoteRequestValidationError(
        'Line note "bucket" must be "working" or "staged" when specified.',
      );
    }
    return { kind: 'line', path, startLine, endLine, bucket };
  }

  throw new NoteRequestValidationError('Note target kind must be "line" or "file".');
}

type NotesDeleteScope = { kind: 'all' } | { kind: 'stale' } | { kind: 'review'; reviewId: string };

/**
 * Only an empty query can clear all notes. Parse the raw URL to preserve
 * duplicate parameters, which Hono's query() would collapse.
 */
function readNotesDeleteScope(url: string): NotesDeleteScope {
  const entries = [...new URL(url).searchParams];
  if (entries.length === 0) {
    return { kind: 'all' };
  }
  if (entries.length === 1) {
    const [[name, value]] = entries;
    if (name === 'staleness' && value === 'stale') {
      return { kind: 'stale' };
    }
    if (name === 'reviewId' && value !== '') {
      return { kind: 'review', reviewId: value };
    }
  }
  throw new NoteRequestValidationError(
    'Deleting notes accepts no query parameters (clear all), "staleness=stale", or a non-empty "reviewId".',
  );
}

function formatRequestedLineRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `Line ${startLine}` : `Lines ${startLine}-${endLine}`;
}

function hasSubmoduleAtPath(context: RepoNotesContext, path: string): boolean {
  return [...context.workingFiles, ...context.stagedFiles].some(
    (file) => file.path === path && !isNoteEligibleFile(file),
  );
}

function hasOnlySubmoduleAtPath(context: RepoNotesContext, path: string): boolean {
  return hasSubmoduleAtPath(context, path) && findEligibleFileByPath(context, path) === null;
}

function findEligibleFileByPath(context: RepoNotesContext, path: string): DiffFile | null {
  return (
    [...context.workingFiles, ...context.stagedFiles].find(
      (file) => file.path === path && isNoteEligibleFile(file),
    ) ?? null
  );
}

/**
 * Looks up the creation-time anchor generation. Creation never stores an
 * indeterminate or ineligible anchor: unavailable state aborts with 503 so
 * the client can retry, while a confirmed invalid entry is rejected as a
 * target error.
 */
function requireConfirmedGeneration(
  context: RepoNotesContext,
  path: string,
): ConfirmedFileGeneration {
  const generation = context.generations.get(path);
  if (generation === undefined || generation.kind === 'unavailable') {
    throw new NoteGenerationUnavailableError(
      `Could not determine the current state of "${path}". Retry with the same content.`,
    );
  }
  if (generation.kind === 'ineligible') {
    throw new NoteTargetResolutionError(
      `"${path}" is not a regular file or symlink; notes cannot be attached to it.`,
      'ineligible',
    );
  }
  return generation;
}

function resolveCreateTarget(
  context: RepoNotesContext,
  request: NoteCreateTarget,
): { target: AnchoredNoteTarget; generation: ConfirmedFileGeneration; lineContents?: string[] } {
  if (request.kind === 'file') {
    const file = findEligibleFileByPath(context, request.path);
    if (!file) {
      if (hasOnlySubmoduleAtPath(context, request.path)) {
        throw new NoteTargetResolutionError(
          `"${request.path}" is a submodule; notes cannot be attached to submodules.`,
          'ineligible',
        );
      }

      const indexEntry = context.repositoryTargets?.get(request.path);
      if (!indexEntry) {
        throw new NoteTargetResolutionError(
          `"${request.path}" is neither tracked nor part of the current diff.`,
          'not-found',
        );
      }
      if (isSubmoduleIndexEntry(indexEntry)) {
        throw new NoteTargetResolutionError(
          `"${request.path}" is a submodule; notes cannot be attached to submodules.`,
          'ineligible',
        );
      }

      const generation = requireConfirmedGeneration(context, request.path);
      if (generation.kind === 'deleted') {
        throw new NoteTargetResolutionError(
          `"${request.path}" is tracked but does not exist in the worktree.`,
          'not-found',
        );
      }
      return {
        target: {
          kind: 'file',
          fileId: createDiffFileId(request.path),
          scope: 'repository',
        },
        generation,
      };
    }
    return {
      target: { kind: 'file', fileId: file.id, scope: 'diff' },
      generation: requireConfirmedGeneration(context, file.path),
    };
  }

  const resolution = resolveLineNoteTarget({
    workingFiles: context.workingFiles,
    stagedFiles: context.stagedFiles,
    path: request.path,
    startLine: request.startLine,
    endLine: request.endLine,
    bucketConstraint: request.bucket ? { kind: 'only', bucket: request.bucket } : undefined,
  });

  if (resolution.kind === 'ambiguous') {
    const requestedRange = formatRequestedLineRange(request.startLine, request.endLine);
    const verb = request.startLine === request.endLine ? 'exists' : 'exist';
    throw new NoteTargetResolutionError(
      `${requestedRange} of "${request.path}" ${verb} in both the working and staged diffs. ` +
        'Specify "bucket": "working" or "staged".',
      'ambiguous',
    );
  }
  if (resolution.kind === 'not-found') {
    if (hasOnlySubmoduleAtPath(context, request.path)) {
      throw new NoteTargetResolutionError(
        `"${request.path}" is a submodule; notes cannot be attached to submodules.`,
        'ineligible',
      );
    }
    const requestedRange = formatRequestedLineRange(request.startLine, request.endLine);
    const message =
      request.startLine === request.endLine
        ? `${requestedRange} of "${request.path}" is not part of the current diff. `
        : `${requestedRange} of "${request.path}" are not fully contained in a single hunk ` +
          'of the current diff. ';
    throw new NoteTargetResolutionError(
      message + 'For a file-level comment, use target kind "file".',
      'not-found',
    );
  }

  return {
    target: {
      kind: 'line',
      fileId: resolution.target.fileId,
      bucket: resolution.target.bucket,
      hunkId: resolution.target.hunkId,
      startNewLineNumber: request.startLine,
      endNewLineNumber: request.endLine,
    },
    generation: requireConfirmedGeneration(context, request.path),
    lineContents: resolution.target.lineContents,
  };
}

function prepareComment(
  context: RepoNotesContext,
  target: NoteCreateTarget,
  body: string,
): ReviewCommentDraft {
  const resolved = resolveCreateTarget(context, target);
  return {
    draft: { path: target.path, target: resolved.target, body },
    anchor: { generation: resolved.generation, lineContents: resolved.lineContents },
  };
}

function validateComment<T>(index: number, validate: () => T): T {
  try {
    return validate();
  } catch (error: unknown) {
    throw new ReviewCommentError(index, error);
  }
}

export function createNotesRoutes(options: CreateNotesRoutesOptions): Hono<Env> {
  const notesRoutes = new Hono<Env>();
  const resolver = options.repositoryResolver;

  /**
   * Loads the current repository state notes are judged against: both pane
   * diffs and the batch-fetched worktree generations of the note-eligible
   * paths. Loading only, so each caller decides how the store consumes it.
   */
  const loadRepoNotesContext = async (
    c: Context<Env>,
    createRequests: readonly NoteCreateTarget[] = [],
  ): Promise<RepoNotesContext> => {
    const repository = await resolver.resolveRepository(c.req.param('repoId') as string);
    const diffProvider = options.createDiffProvider(repository.path);
    const [workingFiles, stagedFiles] = await Promise.all([
      diffProvider.getFiles('working'),
      diffProvider.getFiles('staged'),
    ]);

    const diffFiles = [...workingFiles, ...stagedFiles];
    const diffPaths = new Set(diffFiles.map((file) => file.path));
    const indexPaths = new Set(
      createRequests
        .filter((request) => request.kind === 'file' && !diffPaths.has(request.path))
        .map((request) => request.path),
    );
    const repositoryTargets = indexPaths.size
      ? await options
          .createRepositoryIndexProvider(repository.path)
          .getIndexEntries([...indexPaths])
      : undefined;

    // Stored note paths must participate in every reconciliation path. A
    // missing generation leaves a live repository-scoped note live forever,
    // including when DELETE staleness=stale asks the store to judge it.
    const existingNotes = await options.notesStore.list(repository.id);
    const paths = [
      ...new Set([
        ...diffFiles.filter(isNoteEligibleFile).map((file) => file.path),
        ...existingNotes.map((note) => note.path),
        ...[...(repositoryTargets ?? [])].flatMap(([path, entry]) =>
          isSubmoduleIndexEntry(entry) ? [] : [path],
        ),
      ]),
    ];
    const generations = await options
      .createFileGenerationProvider(repository.path)
      .getWorktreeGenerations(paths);

    return {
      repoId: repository.id,
      workingFiles,
      stagedFiles,
      generations,
      ...(repositoryTargets ? { repositoryTargets } : {}),
    };
  };

  /**
   * Shared preprocessing for every handler except the collection DELETE:
   * loads the current state and reconciles the store so every note in the
   * response reports its staleness against the repository state as it is right
   * now. Stale notes are returned like any other; it is the caller that decides
   * what to do with them.
   */
  const reconcileRepo = async (
    c: Context<Env>,
    createRequests: readonly NoteCreateTarget[] = [],
  ): Promise<RepoNotesContext> => {
    const context = await loadRepoNotesContext(c, createRequests);
    const changed = await options.notesStore.reconcile(context.repoId, context);
    if (changed) {
      options.notifyNotesChanged(context.repoId);
    }
    return context;
  };

  notesRoutes.get('/repositories/:repoId/notes', async (c) => {
    try {
      const reviewIds = new URL(c.req.url).searchParams.getAll('reviewId');
      if (reviewIds.length > 1 || reviewIds[0]?.trim() === '') {
        throw new NoteRequestValidationError('Expected a single non-empty reviewId.');
      }
      const context = await reconcileRepo(c);
      const notes = await options.notesStore.list(context.repoId);
      const selected = reviewIds.length
        ? notes.filter((note) => note.reviewId === reviewIds[0])
        : notes;
      return c.json({ notes: selected.map(toNoteResponse) });
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.post('/repositories/:repoId/notes', async (c) => {
    try {
      const body = await readJsonBody(c);
      const { source = 'user' } = body;
      if (source !== 'user' && source !== 'mcp') {
        throw new NoteRequestValidationError('Note source must be "user" or "mcp".');
      }
      const noteBody = readNoteBody(body);
      const request = readCreateTarget(body);
      const context = await reconcileRepo(c, [request]);

      const { draft, anchor } = prepareComment(context, request, noteBody);
      const note = await options.notesStore.add(context.repoId, draft, anchor, source);
      options.notifyNotesChanged(context.repoId);
      return c.json(toNoteResponse(note), 201);
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.patch('/repositories/:repoId/notes/:noteId', async (c) => {
    try {
      const context = await reconcileRepo(c);
      const body = await readJsonBody(c);
      const noteBody = readNoteBody(body);

      const note = await options.notesStore.updateBody(
        context.repoId,
        c.req.param('noteId') as string,
        noteBody,
      );
      options.notifyNotesChanged(context.repoId);
      return c.json(toNoteResponse(note));
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.delete('/repositories/:repoId/notes/:noteId', async (c) => {
    try {
      const context = await reconcileRepo(c);
      await options.notesStore.remove(context.repoId, c.req.param('noteId') as string);
      options.notifyNotesChanged(context.repoId);
      return c.body(null, 204);
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.delete('/repositories/:repoId/notes', async (c) => {
    try {
      const scope = readNotesDeleteScope(c.req.url);

      if (scope.kind === 'stale') {
        // Judging and deleting have to share one state, so the store reconciles
        // as part of the deletion instead of the route reconciling first.
        const context = await loadRepoNotesContext(c);
        const result = await options.notesStore.deleteStale(context.repoId, context);
        if (result.changed) {
          options.notifyNotesChanged(context.repoId);
        }
        return c.json({ deletedCount: result.deletedCount });
      }

      const repository = await resolver.resolveRepository(c.req.param('repoId') as string);
      if (scope.kind === 'review') {
        const deletedCount = await options.notesStore.removeReviewThreads(
          repository.id,
          scope.reviewId,
        );
        if (deletedCount > 0) {
          options.notifyNotesChanged(repository.id);
        }
        return c.json({ deletedCount });
      }

      await options.notesStore.clear(repository.id);
      options.notifyNotesChanged(repository.id);
      return c.body(null, 204);
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.get('/repositories/:repoId/review', async (c) => {
    try {
      const repository = await resolver.resolveRepository(c.req.param('repoId'));
      const review = await options.notesStore.getVisibleReview(repository.id);
      return c.json({ review: review ?? null });
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.post('/repositories/:repoId/review/participants', async (c) => {
    try {
      const participantId = parseReviewRequest(
        reviewParticipantIdSchema,
        c.req.header(REVIEW_PARTICIPANT_HEADER),
      );
      const repository = await resolver.resolveRepository(c.req.param('repoId'));
      c.req.raw.signal.throwIfAborted();
      const disconnect = options.notesStore.connectReviewParticipant(repository.id, participantId);
      c.header('Content-Type', 'application/octet-stream');
      c.header('Cache-Control', 'no-store');
      return stream(c, async (connection) => {
        // Install cleanup before acknowledging registration. Closing the stream is the
        // only signal required, including when the MCP process is killed.
        const closed = new Promise<void>((resolve) => connection.onAbort(resolve));
        // Keep HTTP clients with body idle timeouts connected between turns.
        const keepalive = setInterval(() => void connection.write('\0'), 15_000);
        try {
          await connection.write('ready');
          await closed;
        } finally {
          clearInterval(keepalive);
          if (disconnect()) {
            options.notifyNotesChanged(repository.id);
          }
        }
      });
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.post('/repositories/:repoId/review/wait', async (c) => {
    try {
      const participantId = parseReviewRequest(
        reviewParticipantIdSchema,
        c.req.header(REVIEW_PARTICIPANT_HEADER),
      );
      const poll = parseReviewRequest(reviewPollRequestSchema, await readJsonBody(c));
      const repository = await resolver.resolveRepository(c.req.param('repoId'));
      const { review, observedReviewId } = await options.notesStore.waitForReview(
        repository.id,
        { ...poll, participantId },
        c.req.raw.signal,
      );
      return c.json({ review: review ?? null, observedReviewId });
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.post('/repositories/:repoId/review/submit-review', async (c) => {
    try {
      const { comments, ...submission } = parseReviewRequest(
        reviewRequestSchema,
        await readJsonBody(c),
      );
      const requests = comments.map((comment, index) =>
        validateComment(index, () => {
          if (!isRecord(comment)) {
            throw new NoteRequestValidationError('Expected a note request object.');
          }
          return { target: readCreateTarget(comment), body: readNoteBody(comment) };
        }),
      );

      // Resolve against the same repository snapshot and leave the store untouched
      // until every comment is ready. Staleness has no bearing on review transitions.
      const context = requests.length
        ? await loadRepoNotesContext(
            c,
            requests.map(({ target }) => target),
          )
        : undefined;
      const drafts = context
        ? requests.map(({ target, body }, index) =>
            validateComment(index, () => prepareComment(context, target, body)),
          )
        : [];
      const repoId =
        context?.repoId ?? (await resolver.resolveRepository(c.req.param('repoId'))).id;
      const participantId = c.req.header(REVIEW_PARTICIPANT_HEADER);
      const session =
        participantId === undefined
          ? await options.notesStore.submitReview(repoId, submission, drafts)
          : await options.notesStore.submitReview(
              repoId,
              submission,
              drafts,
              parseReviewRequest(reviewParticipantIdSchema, participantId),
            );
      options.notifyNotesChanged(repoId);
      return c.json(session);
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  notesRoutes.post('/repositories/:repoId/review/submit-response', async (c) => {
    try {
      const submission = parseReviewRequest(reviewResponseRequestSchema, await readJsonBody(c));
      const repository = await resolver.resolveRepository(c.req.param('repoId'));
      const participantId = c.req.header(REVIEW_PARTICIPANT_HEADER);
      const session =
        participantId === undefined
          ? await options.notesStore.submitResponse(repository.id, submission)
          : await options.notesStore.submitResponse(
              repository.id,
              submission,
              parseReviewRequest(reviewParticipantIdSchema, participantId),
            );
      options.notifyNotesChanged(repository.id);
      return c.json(session);
    } catch (error: unknown) {
      return handleRouteError(c, error);
    }
  });

  return notesRoutes;
}
