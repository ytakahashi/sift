import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { FileGeneration } from '../../domain/diff/file-generation';
import type { DiffFile } from '../../domain/diff/types';
import type { AnchoredNote } from '../../domain/notes/anchored-note';
import { ReviewConflict } from '../../domain/notes/review-session';
import type { Note, NoteStaleness } from '../../domain/notes/types';
import { REVIEW_PARTICIPANT_HEADER } from '../contract/review-transport';
import type { Env } from './env';
import { NoteNotFoundError } from '../services/notes-store';
import { RepositoryNotFoundError } from '../services/repository-resolver';
import { createNotesRoutes } from './notes';

interface FileFixtureOptions {
  path: string;
  kind?: DiffFile['kind'];
  hunkId?: string;
  lines?: Array<{ line: number; content: string }>;
}

function createFile(options: FileFixtureOptions): DiffFile {
  return {
    id: `file-${options.path}`,
    bucket: 'working',
    path: options.path,
    status: 'modified',
    kind: options.kind ?? 'text',
    displayPath: options.path,
    hunks: [
      {
        id: options.hunkId ?? `hunk-${options.path}-0`,
        header: '@@ -1,1 +1,1 @@',
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: (options.lines ?? []).map(({ line, content }, index) => ({
          id: `line-${options.path}-${index}`,
          type: 'add' as const,
          newLineNumber: line,
          content,
        })),
      },
    ],
  };
}

const LIVE: NoteStaleness = { kind: 'live' };

function createStoredNote(
  id: string,
  path = 'a.ts',
  staleness: NoteStaleness = LIVE,
  scope: 'diff' | 'repository' = 'diff',
): AnchoredNote {
  return {
    id,
    path,
    target: { kind: 'file', fileId: `file-${path}`, scope },
    body: `note-${id}`,
    createdAt: 100,
    staleness,
  };
}

/** The public shape a store-returned file note maps to. */
function createPublicFileNote(id: string, path = 'a.ts', staleness: NoteStaleness = LIVE): Note {
  return {
    id,
    kind: 'file',
    path,
    body: `note-${id}`,
    createdAt: 100,
    staleness,
  };
}

const FILE_GENERATION: FileGeneration = { kind: 'file', blobId: 'blob-1', mode: '100644' };

describe('notesRoutes', () => {
  let workingFiles: DiffFile[];
  let stagedFiles: DiffFile[];
  let generations: Map<string, FileGeneration>;
  let notesStore: {
    reconcile: Mock;
    list: Mock;
    add: Mock;
    updateBody: Mock;
    remove: Mock;
    removeReviewThreads: Mock;
    clear: Mock;
    deleteStale: Mock;
    getVisibleReview: Mock;
    connectReviewParticipant: Mock;
    waitForReview: Mock;
    submitReview: Mock;
    submitResponse: Mock;
  };
  let getWorktreeGenerations: Mock;
  let getIndexEntries: Mock;
  let getFiles: Mock;
  let notifyNotesChanged: Mock;
  let app: Hono<Env>;

  beforeEach(() => {
    workingFiles = [createFile({ path: 'a.ts', lines: [{ line: 5, content: 'alpha' }] })];
    stagedFiles = [];
    generations = new Map([['a.ts', FILE_GENERATION]]);

    notesStore = {
      reconcile: vi.fn().mockResolvedValue(false),
      list: vi.fn().mockResolvedValue([createStoredNote('n1')]),
      add: vi.fn().mockResolvedValue(createStoredNote('created')),
      updateBody: vi.fn().mockResolvedValue(createStoredNote('updated')),
      remove: vi.fn().mockResolvedValue(undefined),
      removeReviewThreads: vi.fn().mockResolvedValue(0),
      clear: vi.fn().mockResolvedValue(undefined),
      deleteStale: vi.fn().mockResolvedValue({ deletedCount: 0, changed: false }),
      getVisibleReview: vi.fn().mockResolvedValue(undefined),
      connectReviewParticipant: vi.fn(),
      waitForReview: vi.fn(),
      submitReview: vi.fn(),
      submitResponse: vi.fn(),
    };
    getWorktreeGenerations = vi.fn(async () => generations);
    getIndexEntries = vi.fn().mockResolvedValue(new Map());
    getFiles = vi.fn(async (bucket: string) => (bucket === 'working' ? workingFiles : stagedFiles));
    notifyNotesChanged = vi.fn();

    app = new Hono<Env>();
    app.route(
      '/api',
      createNotesRoutes({
        repositoryResolver: {
          listRepositories: vi.fn(),
          resolveRepository: vi.fn(async (repoId: string) => {
            if (repoId === 'missing') {
              throw new RepositoryNotFoundError('not configured');
            }
            return { id: repoId, name: repoId, path: `/repo/${repoId}` };
          }),
        },
        notesStore,
        createDiffProvider: () => ({ getFiles }),
        createFileGenerationProvider: () => ({ getWorktreeGenerations }),
        createRepositoryIndexProvider: () => ({ getIndexEntries }),
        notifyNotesChanged,
      }),
    );
  });

  async function postNote(body: unknown): Promise<Response> {
    return app.request('/api/repositories/my-repo/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  describe('review session API', () => {
    const notesUrl = '/api/repositories/my-repo/notes';
    const reviewUrl = '/api/repositories/my-repo/review';
    const validComment = { target: { kind: 'file', path: 'a.ts' }, body: 'Add coverage.' };
    const submission = { verdict: 'request_changes', comments: [validComment], threads: [] };
    const participantId = 'e48d0fc1-6166-46b8-8d32-feba8130ea0e';

    async function connectReviewParticipant(id: string): Promise<Response> {
      return app.request(`${reviewUrl}/participants`, {
        method: 'POST',
        headers: { [REVIEW_PARTICIPANT_HEADER]: id },
      });
    }

    async function postReview(action: string, body: unknown): Promise<Response> {
      return app.request(`${reviewUrl}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('rejects a poll longer than 45 seconds', async () => {
      // When
      const response = await app.request(`${reviewUrl}/wait`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [REVIEW_PARTICIPANT_HEADER]: participantId,
        },
        body: JSON.stringify({ role: 'implementer', waitMs: 45_001 }),
      });

      // Then
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_REQUEST_INVALID',
        error: expect.stringContaining('waitMs'),
      });
      expect(notesStore.waitForReview).not.toHaveBeenCalled();
    });

    it('rejects a participant header that is not a UUID', async () => {
      // When
      const response = await connectReviewParticipant('not-a-uuid');

      // Then
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ code: 'NOTE_REQUEST_INVALID' });
      expect(notesStore.connectReviewParticipant).not.toHaveBeenCalled();
    });

    it('returns 409 when a participant already has a connection', async () => {
      // Given
      const message = 'This review participant already has an open connection.';
      notesStore.connectReviewParticipant.mockReturnValueOnce(vi.fn().mockReturnValue(false));
      notesStore.connectReviewParticipant.mockImplementationOnce(() => {
        throw new ReviewConflict(message);
      });
      const first = await connectReviewParticipant(participantId);
      try {
        // When
        const second = await connectReviewParticipant(participantId);

        // Then
        expect(first.status).toBe(200);
        expect(second.status).toBe(409);
        await expect(second.json()).resolves.toEqual({ code: 'REVIEW_CONFLICT', error: message });
        expect(notesStore.connectReviewParticipant.mock.calls).toEqual([
          ['my-repo', participantId],
          ['my-repo', participantId],
        ]);
      } finally {
        await first.body?.cancel();
      }
    });

    it.each([true, false])('notifies on disconnect if the review changed (%s)', async (changed) => {
      // Given
      const disconnect = vi.fn().mockReturnValue(changed);
      notesStore.connectReviewParticipant.mockReturnValue(disconnect);
      const response = await connectReviewParticipant(participantId);
      const reader = response.body!.getReader();
      await reader.read();

      // When
      await reader.cancel();

      // Then
      await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
      expect(notifyNotesChanged.mock.calls).toEqual(changed ? [['my-repo']] : []);
    });

    it('validates all comments before handing off the review', async () => {
      // Given
      const invalidTarget = { target: { kind: 'file', path: 'missing.ts' }, body: 'Untracked' };

      // When
      const response = await postReview('submit-review', {
        ...submission,
        comments: [validComment, invalidTarget],
      });

      // Then
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_TARGET_NOT_FOUND',
        commentIndex: 1,
        error: expect.stringContaining('missing.ts'),
      });
      expect(notesStore.submitReview).not.toHaveBeenCalled();
      expect(notesStore.reconcile).not.toHaveBeenCalled();
      expect(notifyNotesChanged).not.toHaveBeenCalled();
    });

    it('reports the index of a malformed comment before loading Git data', async () => {
      // When
      const response = await postReview('submit-review', {
        ...submission,
        comments: [validComment, { ...validComment, body: '  ' }],
      });

      // Then
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_REQUEST_INVALID',
        commentIndex: 1,
        error: expect.stringContaining('non-empty string body'),
      });
      expect(getFiles).not.toHaveBeenCalled();
      expect(notesStore.submitReview).not.toHaveBeenCalled();
    });

    it('prepares diff and repository comments in one batch per provider', async () => {
      // Given
      getIndexEntries.mockResolvedValue(
        new Map([
          ['tracked.ts', { mode: '100644', blobId: 'index-blob' }],
          ['other.ts', { mode: '100644', blobId: 'other-blob' }],
        ]),
      );
      generations.set('tracked.ts', FILE_GENERATION);
      generations.set('other.ts', FILE_GENERATION);
      const session = {
        reviewId: 'review-1',
        round: 1,
        state: 'awaiting-response',
        verdict: 'comment',
      };
      notesStore.submitReview.mockResolvedValue(session);

      // When
      const response = await postReview('submit-review', {
        ...submission,
        verdict: 'comment',
        client: 'Test agent',
        comments: [
          validComment,
          { target: { kind: 'file', path: 'tracked.ts' }, body: 'Tracked file' },
          { target: { kind: 'file', path: 'other.ts' }, body: 'Other tracked file' },
        ],
      });

      // Then
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(session);
      expect(getIndexEntries).toHaveBeenCalledExactlyOnceWith(['tracked.ts', 'other.ts']);
      expect(getWorktreeGenerations).toHaveBeenCalledExactlyOnceWith([
        'a.ts',
        'tracked.ts',
        'other.ts',
      ]);
      expect(notesStore.submitReview).toHaveBeenCalledExactlyOnceWith(
        'my-repo',
        { verdict: 'comment', threads: [], client: 'Test agent' },
        [
          {
            draft: {
              path: 'a.ts',
              target: { kind: 'file', fileId: 'file-a.ts', scope: 'diff' },
              body: 'Add coverage.',
            },
            anchor: { generation: FILE_GENERATION },
          },
          {
            draft: {
              path: 'tracked.ts',
              target: { kind: 'file', fileId: 'file-tracked.ts', scope: 'repository' },
              body: 'Tracked file',
            },
            anchor: { generation: FILE_GENERATION },
          },
          {
            draft: {
              path: 'other.ts',
              target: { kind: 'file', fileId: 'file-other.ts', scope: 'repository' },
              body: 'Other tracked file',
            },
            anchor: { generation: FILE_GENERATION },
          },
        ],
      );
      expect(notifyNotesChanged).toHaveBeenCalledExactlyOnceWith('my-repo');
    });

    it('exposes the current session and dispatches responses without fetching diffs', async () => {
      // Given
      const session = {
        reviewId: 'review-1',
        round: 1,
        state: 'awaiting-review',
        verdict: 'request_changes',
      };
      notesStore.submitResponse.mockResolvedValue(session);
      notesStore.getVisibleReview.mockResolvedValue(session);
      const responseBody = {
        reviewId: session.reviewId,
        body: 'Changes made.',
        replies: [{ noteId: 'thread', resolution: 'fixed', body: 'Added coverage.' }],
      };

      // When
      const response = await postReview('submit-response', responseBody);
      const snapshot = await app.request(reviewUrl);

      // Then
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(session);
      await expect(snapshot.json()).resolves.toEqual({ review: session });
      expect(notesStore.getVisibleReview).toHaveBeenCalledExactlyOnceWith('my-repo');
      expect(notesStore.submitResponse).toHaveBeenCalledExactlyOnceWith('my-repo', responseBody);
      expect(getFiles).not.toHaveBeenCalled();
      expect(notifyNotesChanged).toHaveBeenCalledExactlyOnceWith('my-repo');
    });

    it('returns a null review when there is no visible status', async () => {
      // Given: the store has no review to display
      notesStore.getVisibleReview.mockResolvedValue(undefined);

      // When: a client refreshes the status
      const snapshot = await app.request(reviewUrl);

      // Then: the response clears the status in that client
      expect(snapshot.status).toBe(200);
      await expect(snapshot.json()).resolves.toEqual({ review: null });
    });

    it('passes an explicit review ID and thread resolutions to the store', async () => {
      // Given
      const request = {
        reviewId: 'paused-review',
        verdict: 'approve',
        threads: [{ noteId: 'thread', action: 'resolve' }],
      };
      notesStore.submitReview.mockResolvedValue({
        reviewId: request.reviewId,
        state: 'approved',
        round: 2,
      });

      // When
      const response = await postReview('submit-review', { ...request, comments: [] });

      // Then
      expect(response.status).toBe(200);
      expect(notesStore.submitReview).toHaveBeenCalledExactlyOnceWith('my-repo', request, []);
    });

    it('returns missing thread IDs in a conflict response', async () => {
      // Given
      notesStore.submitResponse.mockRejectedValue(
        new ReviewConflict('Reply required.', ['thread-1']),
      );

      // When
      const response = await postReview('submit-response', { reviewId: 'review-1', replies: [] });

      // Then
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        code: 'REVIEW_CONFLICT',
        error: 'Reply required.',
        noteIds: ['thread-1'],
      });
      expect(notifyNotesChanged).not.toHaveBeenCalled();
    });

    it('passes the ID of the review to abandon to the store', async () => {
      // Given
      const request = { verdict: 'comment', abandonReviewId: 'waiting-review', threads: [] };
      notesStore.submitReview.mockResolvedValue({
        reviewId: 'next',
        state: 'awaiting-response',
        round: 1,
      });

      // When
      const response = await postReview('submit-review', { ...request, comments: [] });

      // Then
      expect(response.status).toBe(200);
      expect(notesStore.submitReview).toHaveBeenCalledExactlyOnceWith('my-repo', request, []);
    });

    it('requires the review ID on a response', async () => {
      // When
      const response = await postReview('submit-response', { replies: [] });

      // Then
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_REQUEST_INVALID',
        error: expect.stringContaining('reviewId'),
      });
      expect(notesStore.submitResponse).not.toHaveBeenCalled();
    });

    it('includes stale threads for a given review ID and preserves their metadata', async () => {
      // Given
      const staleness = { kind: 'stale', reason: 'file-out-of-diff' } as const;
      const metadata = {
        reviewId: 'review-1',
        status: 'open',
        author: { role: 'reviewer', client: 'Test agent' },
        replies: [
          { author: { role: 'implementer' }, body: 'Fixed', round: 1, resolution: 'fixed' },
        ],
      } as const;
      notesStore.list.mockResolvedValue([
        createStoredNote('standalone'),
        { ...createStoredNote('thread', 'a.ts', staleness), ...metadata },
        { ...createStoredNote('old-thread'), ...metadata, reviewId: 'review-0' },
      ]);

      // When
      const response = await app.request(`${notesUrl}?reviewId=review-1`);

      // Then
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        notes: [{ ...createPublicFileNote('thread', 'a.ts', staleness), ...metadata }],
      });
    });
  });

  describe('reconcile preprocessing', () => {
    it('reconciles with pane diffs and generations of note-eligible paths only', async () => {
      // Given: panes contain a text file (twice, across panes) and a submodule
      workingFiles = [
        createFile({ path: 'a.ts', lines: [{ line: 5, content: 'alpha' }] }),
        createFile({ path: 'vendor/lib', kind: 'submodule' }),
      ];
      stagedFiles = [createFile({ path: 'a.ts', lines: [{ line: 1, content: 'beta' }] })];

      // When: notes are listed
      const response = await app.request('/api/repositories/my-repo/notes');

      // Then: generations are fetched once for the deduplicated eligible paths
      expect(response.status).toBe(200);
      expect(getWorktreeGenerations).toHaveBeenCalledTimes(1);
      expect(getWorktreeGenerations).toHaveBeenCalledWith(['a.ts']);

      // Then: the store reconciles against the fetched state
      expect(notesStore.reconcile).toHaveBeenCalledWith('my-repo', {
        repoId: 'my-repo',
        workingFiles,
        stagedFiles,
        generations,
      });
    });

    it('includes stored note paths that are absent from both pane diffs', async () => {
      // Given: a repository-scoped note targets an unchanged tracked file
      workingFiles = [];
      stagedFiles = [];
      notesStore.list.mockResolvedValue([
        createStoredNote('outside', 'src/unchanged.ts', LIVE, 'repository'),
      ]);
      generations = new Map([['src/unchanged.ts', FILE_GENERATION]]);

      // When: notes are listed and reconciled
      const response = await app.request('/api/repositories/my-repo/notes');

      // Then: its path participates in the one generation batch
      expect(response.status).toBe(200);
      expect(getWorktreeGenerations).toHaveBeenCalledTimes(1);
      expect(getWorktreeGenerations).toHaveBeenCalledWith(['src/unchanged.ts']);
      expect(notesStore.reconcile).toHaveBeenCalledWith(
        'my-repo',
        expect.objectContaining({ generations }),
      );
    });

    it('notifies subscribers when reconcile changed staleness or re-anchored notes', async () => {
      // Given: reconcile reports a change
      notesStore.reconcile.mockResolvedValue(true);

      // When: notes are listed (a read-only request)
      await app.request('/api/repositories/my-repo/notes');

      // Then: other clients are notified of the server-side change
      expect(notifyNotesChanged).toHaveBeenCalledWith('my-repo');
    });

    it('returns 404 for an unknown repository', async () => {
      // When: notes are listed for an unconfigured repoId
      const response = await app.request('/api/repositories/missing/notes');

      // Then: the resolver error maps to 404 with a stable classification
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({
        error: 'not configured',
        code: 'REPOSITORY_NOT_FOUND',
      });
    });

    it('does not reconcile when a pane diff cannot be loaded', async () => {
      // Given: Git fails while loading one of the pane diffs
      getFiles.mockRejectedValueOnce(new Error('git diff failed'));

      // When: notes are listed
      const response = await app.request('/api/repositories/my-repo/notes');

      // Then: the request fails without interpreting the missing diff as file removal
      expect(response.status).toBe(500);
      expect(notesStore.reconcile).not.toHaveBeenCalled();
      expect(notesStore.list).not.toHaveBeenCalled();
    });
  });

  describe('GET /notes', () => {
    it('returns the reconciled notes in their public, path-based shape', async () => {
      // When: notes are listed
      const response = await app.request('/api/repositories/my-repo/notes');

      // Then: the store contents are mapped to path-based notes; no fileId leaks
      expect(response.status).toBe(200);
      const payload = (await response.json()) as { notes: Note[] };
      expect(payload).toEqual({ notes: [createPublicFileNote('n1')] });
      expect(JSON.stringify(payload)).not.toContain('fileId');
    });

    it('returns a stale note with its recorded path and reason', async () => {
      // Given: the note's file was committed away, so reconcile marked it stale
      // and the panes no longer contain it. The response cannot look the
      // location up in the diff any more, and must not drop or unmark the note.
      const staleness: NoteStaleness = { kind: 'stale', reason: 'file-out-of-diff' };
      notesStore.list.mockResolvedValue([createStoredNote('n1', 'a.ts', staleness)]);
      workingFiles = [];
      stagedFiles = [];

      // When: notes are listed
      const response = await app.request('/api/repositories/my-repo/notes');

      // Then: the note comes back at the location it was written for, carrying
      // the reason it no longer applies
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        notes: [createPublicFileNote('n1', 'a.ts', staleness)],
      });
    });
  });

  describe('POST /notes (line note)', () => {
    it('resolves a unique target without bucket and stores the anchor', async () => {
      // Given: the store returns the created note anchored to the resolved
      // line target (not the default file-note fixture), so the response
      // assertion below actually exercises the line-note mapping
      notesStore.add.mockResolvedValue({
        id: 'created',
        path: 'a.ts',
        target: {
          kind: 'line',
          fileId: 'file-a.ts',
          bucket: 'working',
          hunkId: 'hunk-a.ts-0',
          startNewLineNumber: 5,
          endNewLineNumber: 5,
        },
        body: 'needs a guard',
        createdAt: 100,
      });

      // When: a line note is created for the only matching pane
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 5 },
        body: 'needs a guard',
      });

      // Then: the created note is returned in its public, path-based shape —
      // startLine/endLine/the resolved bucket, not fileId/hunkId/target
      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toEqual({
        id: 'created',
        kind: 'line',
        path: 'a.ts',
        startLine: 5,
        endLine: 5,
        bucket: 'working',
        body: 'needs a guard',
        createdAt: 100,
      });

      // Then: the requested path, the server-resolved target, and the anchor
      // are stored
      expect(notesStore.add).toHaveBeenCalledWith(
        'my-repo',
        {
          path: 'a.ts',
          target: {
            kind: 'line',
            fileId: 'file-a.ts',
            bucket: 'working',
            hunkId: 'hunk-a.ts-0',
            startNewLineNumber: 5,
            endNewLineNumber: 5,
          },
          body: 'needs a guard',
        },
        { generation: FILE_GENERATION, lineContents: ['alpha'] },
        'user',
      );
      expect(notifyNotesChanged).toHaveBeenCalledWith('my-repo');
      expect(getIndexEntries).not.toHaveBeenCalled();
    });

    it('resolves a multi-line range in one hunk and stores all line contents', async () => {
      // Given: one working hunk contains the complete requested range
      workingFiles = [
        createFile({
          path: 'a.ts',
          lines: [
            { line: 5, content: 'first' },
            { line: 6, content: 'second' },
            { line: 7, content: 'third' },
          ],
        }),
      ];

      // When: a note is created for the complete range
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 7 },
        body: 'review this block',
      });

      // Then: the resolved range and ordered content baseline are stored
      expect(response.status).toBe(201);
      expect(notesStore.add).toHaveBeenCalledWith(
        'my-repo',
        {
          path: 'a.ts',
          target: {
            kind: 'line',
            fileId: 'file-a.ts',
            bucket: 'working',
            hunkId: 'hunk-a.ts-0',
            startNewLineNumber: 5,
            endNewLineNumber: 7,
          },
          body: 'review this block',
        },
        { generation: FILE_GENERATION, lineContents: ['first', 'second', 'third'] },
        'user',
      );
    });

    it('respects an explicit bucket', async () => {
      // Given: the same line exists in both panes
      stagedFiles = [
        createFile({ path: 'a.ts', hunkId: 'hunk-staged', lines: [{ line: 5, content: 'beta' }] }),
      ];

      // When: the staged pane is requested explicitly
      const response = await postNote({
        target: {
          kind: 'line',
          path: 'a.ts',
          startLine: 5,
          endLine: 5,
          bucket: 'staged',
        },
        body: 'staged side',
      });

      // Then: the staged pane is resolved without ambiguity
      expect(response.status).toBe(201);
      const { target } = notesStore.add.mock.calls[0][1];
      expect(target.bucket).toBe('staged');
      expect(target.hunkId).toBe('hunk-staged');
    });

    it('returns 422 with a file-note hint when the line is not in the diff', async () => {
      // When: a note targets a line outside every hunk
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 99, endLine: 99 },
        body: 'x',
      });

      // Then: the error guides the agent toward a file note
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string; code: string };
      expect(payload.error).toContain('kind "file"');
      expect(payload.code).toBe('NOTE_TARGET_NOT_FOUND');
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 when a range spans separate hunks', async () => {
      // Given: both endpoints exist, but no single hunk contains the range
      const firstFile = createFile({
        path: 'a.ts',
        hunkId: 'hunk-first',
        lines: [
          { line: 5, content: 'first' },
          { line: 6, content: 'second' },
        ],
      });
      const secondHunk = createFile({
        path: 'a.ts',
        hunkId: 'hunk-second',
        lines: [
          { line: 8, content: 'third' },
          { line: 9, content: 'fourth' },
        ],
      }).hunks[0];
      workingFiles = [{ ...firstFile, hunks: [firstFile.hunks[0], secondHunk] }];

      // When: the requested range crosses the gap between hunks
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 6, endLine: 8 },
        body: 'x',
      });

      // Then: target resolution rejects the range with a distinct hint
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string };
      expect(payload.error).toContain('single hunk');
      expect(payload.error).toContain('Lines 6-8');
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 when a line inside the requested range is absent', async () => {
      // Given: one hunk contains the endpoints but not every line between them
      workingFiles = [
        createFile({
          path: 'a.ts',
          lines: [
            { line: 5, content: 'first' },
            { line: 7, content: 'third' },
          ],
        }),
      ];

      // When: the range includes the missing line 6
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 7 },
        body: 'x',
      });

      // Then: the incomplete range is rejected as a target-resolution error
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string };
      expect(payload.error).toContain('single hunk');
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 asking for a bucket when both panes match', async () => {
      // Given: the same line number exists in both panes
      stagedFiles = [createFile({ path: 'a.ts', lines: [{ line: 5, content: 'beta' }] })];

      // When: no bucket is specified
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 5 },
        body: 'x',
      });

      // Then: the error names the required parameter
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string; code: string };
      expect(payload.error).toContain('"bucket"');
      expect(payload.code).toBe('NOTE_TARGET_AMBIGUOUS');
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 asking for a bucket when a range matches both panes', async () => {
      // Given: both panes contain the complete requested range
      workingFiles = [
        createFile({
          path: 'a.ts',
          lines: [
            { line: 5, content: 'working-first' },
            { line: 6, content: 'working-second' },
          ],
        }),
      ];
      stagedFiles = [
        createFile({
          path: 'a.ts',
          lines: [
            { line: 5, content: 'staged-first' },
            { line: 6, content: 'staged-second' },
          ],
        }),
      ];

      // When: the request omits the bucket
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 6 },
        body: 'x',
      });

      // Then: the range is reported as ambiguous
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string };
      expect(payload.error).toContain('Lines 5-6');
      expect(payload.error).toContain('"bucket"');
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 when the path only matches a submodule', async () => {
      // Given: the path exists in the diff as a submodule entry
      workingFiles = [createFile({ path: 'vendor/lib', kind: 'submodule' })];

      // When: a line note targets the submodule
      const response = await postNote({
        target: { kind: 'line', path: 'vendor/lib', startLine: 1, endLine: 1 },
        body: 'x',
      });

      // Then: the error explains submodules are not note targets
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string; code: string };
      expect(payload.error).toContain('submodule');
      expect(payload.code).toBe('NOTE_TARGET_INELIGIBLE');
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('uses the line-not-found hint when an eligible file and submodule share the path', async () => {
      // Given: a type transition leaves an eligible file in one pane and a
      // submodule entry at the same path in the other pane
      workingFiles = [createFile({ path: 'a.ts', lines: [{ line: 5, content: 'alpha' }] })];
      stagedFiles = [createFile({ path: 'a.ts', kind: 'submodule' })];

      // When: a line absent from the eligible file is requested
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 99, endLine: 99 },
        body: 'x',
      });

      // Then: the path is not mislabeled as submodule-only, and the agent is
      // guided toward the valid file-note fallback
      expect(response.status).toBe(422);
      const payload = (await response.json()) as { error: string };
      expect(payload.error).toContain('kind "file"');
      expect(payload.error).not.toContain('is a submodule');
    });

    it('returns 503 without saving when the generation is unavailable', async () => {
      // Given: the target file's generation cannot be determined
      generations = new Map([['a.ts', { kind: 'unavailable', reason: 'read error' }]]);

      // When: a line note is created
      const response = await postNote({
        target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 5 },
        body: 'x',
      });

      // Then: the request fails as retryable and nothing is stored
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_GENERATION_UNAVAILABLE',
      });
      expect(notesStore.add).not.toHaveBeenCalled();
    });
  });

  describe('POST /notes (file note)', () => {
    it('passes the standalone MCP note source to the store', async () => {
      // Given
      const target = { kind: 'file', path: 'a.ts' };

      // When
      const response = await postNote({ target, body: 'from MCP', source: 'mcp' });

      // Then
      expect(response.status).toBe(201);
      expect(notesStore.add.mock.calls[0][3]).toBe('mcp');
    });

    it('creates a pane-agnostic file note', async () => {
      // When: a file note is created
      const response = await postNote({
        target: { kind: 'file', path: 'a.ts' },
        body: 'about this file',
      });

      // Then: the target carries no bucket and no line content is recorded
      expect(response.status).toBe(201);
      expect(notesStore.add).toHaveBeenCalledWith(
        'my-repo',
        {
          path: 'a.ts',
          target: { kind: 'file', fileId: 'file-a.ts', scope: 'diff' },
          body: 'about this file',
        },
        { generation: FILE_GENERATION, lineContents: undefined },
        'user',
      );
      expect(getIndexEntries).not.toHaveBeenCalled();
    });

    it('creates a repository-scoped note for a tracked file outside the diff', async () => {
      // Given: the file is absent from both panes but has a stage-zero index entry
      workingFiles = [];
      stagedFiles = [];
      notesStore.list.mockResolvedValue([]);
      getIndexEntries.mockResolvedValue(
        new Map([['src/unchanged.ts', { mode: '100644', blobId: 'index-blob' }]]),
      );
      generations = new Map([['src/unchanged.ts', FILE_GENERATION]]);

      // When: a file note targets the unchanged tracked file
      const response = await postNote({
        target: { kind: 'file', path: 'src/unchanged.ts' },
        body: 'update this caller too',
      });

      // Then: the target is anchored without requiring diff presence
      expect(response.status).toBe(201);
      expect(getIndexEntries).toHaveBeenCalledTimes(1);
      expect(getIndexEntries).toHaveBeenCalledWith(['src/unchanged.ts']);
      expect(notesStore.add).toHaveBeenCalledWith(
        'my-repo',
        {
          path: 'src/unchanged.ts',
          target: {
            kind: 'file',
            fileId: 'file-src/unchanged.ts',
            scope: 'repository',
          },
          body: 'update this caller too',
        },
        { generation: FILE_GENERATION, lineContents: undefined },
        'user',
      );
    });

    it('collects diff, stored-note, and creation paths in one deduplicated batch', async () => {
      // Given: the existing note repeats the diff path and adds one outside path
      notesStore.list.mockResolvedValue([
        createStoredNote('diff-note', 'a.ts'),
        createStoredNote('outside-note', 'src/existing.ts', LIVE, 'repository'),
      ]);
      getIndexEntries.mockResolvedValue(
        new Map([['src/new-target.ts', { mode: '100644', blobId: 'index-blob' }]]),
      );
      generations = new Map([
        ['a.ts', FILE_GENERATION],
        ['src/existing.ts', FILE_GENERATION],
        ['src/new-target.ts', FILE_GENERATION],
      ]);

      // When: another outside-diff file note is created
      const response = await postNote({
        target: { kind: 'file', path: 'src/new-target.ts' },
        body: 'new target',
      });

      // Then: all necessary paths use one provider call in stable order
      expect(response.status).toBe(201);
      expect(getWorktreeGenerations).toHaveBeenCalledTimes(1);
      expect(getWorktreeGenerations).toHaveBeenCalledWith([
        'a.ts',
        'src/existing.ts',
        'src/new-target.ts',
      ]);
    });

    it('returns 422 when the file is neither tracked nor part of the diff', async () => {
      // When: a file note targets an unknown path
      const response = await postNote({
        target: { kind: 'file', path: 'unknown.ts' },
        body: 'x',
      });

      // Then: the request is rejected
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ code: 'NOTE_TARGET_NOT_FOUND' });
      expect(getIndexEntries).toHaveBeenCalledWith(['unknown.ts']);
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 for an outside-diff submodule without fetching its generation', async () => {
      // Given: the index entry is a gitlink
      workingFiles = [];
      stagedFiles = [];
      notesStore.list.mockResolvedValue([]);
      getIndexEntries.mockResolvedValue(
        new Map([['vendor/lib', { mode: '160000', blobId: 'commit-id' }]]),
      );

      // When: a file note targets it
      const response = await postNote({
        target: { kind: 'file', path: 'vendor/lib' },
        body: 'x',
      });

      // Then: it is classified as ineligible, not missing
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_TARGET_INELIGIBLE',
      });
      expect(getWorktreeGenerations).toHaveBeenCalledWith([]);
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('does not consult the index for a submodule already visible in the diff', async () => {
      // Given: the diff identifies the path as a submodule
      workingFiles = [createFile({ path: 'vendor/lib', kind: 'submodule' })];

      // When: a file note targets it
      const response = await postNote({
        target: { kind: 'file', path: 'vendor/lib' },
        body: 'x',
      });

      // Then: diff-backed eligibility rejects it without another Git subprocess
      expect(response.status).toBe(422);
      expect(getIndexEntries).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_TARGET_INELIGIBLE',
      });
    });

    it('returns 422 when a tracked outside-diff file is absent from the worktree', async () => {
      // Given: the path remains in the index but has no worktree entry
      workingFiles = [];
      stagedFiles = [];
      notesStore.list.mockResolvedValue([]);
      getIndexEntries.mockResolvedValue(
        new Map([['src/deleted.ts', { mode: '100644', blobId: 'index-blob' }]]),
      );
      generations = new Map([['src/deleted.ts', { kind: 'deleted' }]]);

      // When
      const response = await postNote({
        target: { kind: 'file', path: 'src/deleted.ts' },
        body: 'x',
      });

      // Then
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ code: 'NOTE_TARGET_NOT_FOUND' });
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it.each([
      [
        'unavailable',
        'src/unavailable.ts',
        new Map<string, FileGeneration>([
          ['src/unavailable.ts', { kind: 'unavailable', reason: 'read error' }],
        ]),
      ],
      [
        'missing from the generation map',
        'src/missing-generation.ts',
        new Map<string, FileGeneration>(),
      ],
    ] as Array<[string, string, Map<string, FileGeneration>]>)(
      'returns 503 when an outside-diff generation is %s',
      async (_label, path, current) => {
        // Given: the target is tracked, but its generation is not confirmed
        workingFiles = [];
        stagedFiles = [];
        notesStore.list.mockResolvedValue([]);
        getIndexEntries.mockResolvedValue(
          new Map([[path, { mode: '100644', blobId: 'index-blob' }]]),
        );
        generations = current;

        // When: a file note is created
        const response = await postNote({
          target: { kind: 'file', path },
          body: 'x',
        });

        // Then: the indeterminate state is retryable and nothing is saved
        expect(response.status).toBe(503);
        expect(notesStore.add).not.toHaveBeenCalled();
      },
    );

    it('returns 500 without reconciling or saving when index lookup fails', async () => {
      // Given: Git cannot inspect the outside-diff target
      getIndexEntries.mockRejectedValue(new Error('git ls-files failed'));

      // When
      const response = await postNote({
        target: { kind: 'file', path: 'src/unknown.ts' },
        body: 'x',
      });

      // Then: the operational error is not translated into target absence
      expect(response.status).toBe(500);
      expect(notesStore.reconcile).not.toHaveBeenCalled();
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 without saving when the current entry is ineligible', async () => {
      // Given: the diff target was replaced by a confirmed non-file worktree entry
      generations = new Map([
        ['a.ts', { kind: 'ineligible', reason: 'not a regular file or symlink' }],
      ]);

      // When: a file note is created for that target
      const response = await postNote({
        target: { kind: 'file', path: 'a.ts' },
        body: 'x',
      });

      // Then: the invalid target is rejected rather than stored as an anchor
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_TARGET_INELIGIBLE',
      });
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns 422 when an outside-diff tracked path is not a file or symlink', async () => {
      // Given: the index contains the path, but its current worktree entry is ineligible
      workingFiles = [];
      stagedFiles = [];
      notesStore.list.mockResolvedValue([]);
      getIndexEntries.mockResolvedValue(
        new Map([['src/directory', { mode: '100644', blobId: 'index-blob' }]]),
      );
      generations = new Map([
        ['src/directory', { kind: 'ineligible', reason: 'not a regular file or symlink' }],
      ]);

      // When
      const response = await postNote({
        target: { kind: 'file', path: 'src/directory' },
        body: 'x',
      });

      // Then
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: 'NOTE_TARGET_INELIGIBLE',
      });
      expect(notesStore.add).not.toHaveBeenCalled();
    });

    it('returns the created note without leaking internal ids', async () => {
      // When: a file note is created
      const response = await postNote({
        target: { kind: 'file', path: 'a.ts' },
        body: 'about this file',
      });

      // Then: the response is the public, path-based shape
      expect(response.status).toBe(201);
      const payload = await response.json();
      expect(JSON.stringify(payload)).not.toContain('fileId');
    });
  });

  describe('POST /notes (request validation)', () => {
    it.each([
      ['malformed JSON', 'not-json'],
      [
        'empty body text',
        {
          target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 5 },
          body: '   ',
        },
      ],
      [
        'invalid bucket',
        {
          target: { kind: 'line', path: 'a.ts', startLine: 5, endLine: 5, bucket: 'x' },
          body: 'b',
        },
      ],
      [
        'bucket on a file note',
        { target: { kind: 'file', path: 'a.ts', bucket: 'working' }, body: 'b' },
      ],
      ['unknown target kind', { target: { kind: 'hunk', path: 'a.ts' }, body: 'b' }],
      ['an absolute POSIX path', { target: { kind: 'file', path: '/outside.ts' }, body: 'b' }],
      [
        'an absolute Windows path',
        {
          target: { kind: 'line', path: 'C:\\outside.ts', startLine: 1, endLine: 1 },
          body: 'b',
        },
      ],
      [
        'a POSIX parent-directory segment',
        { target: { kind: 'file', path: 'src/../../outside.ts' }, body: 'b' },
      ],
      [
        'a Windows parent-directory segment',
        {
          target: { kind: 'line', path: 'src\\..\\outside.ts', startLine: 1, endLine: 1 },
          body: 'b',
        },
      ],
      ['missing startLine', { target: { kind: 'line', path: 'a.ts', endLine: 5 }, body: 'b' }],
      ['missing endLine', { target: { kind: 'line', path: 'a.ts', startLine: 5 }, body: 'b' }],
      ['legacy line field', { target: { kind: 'line', path: 'a.ts', line: 5 }, body: 'b' }],
      [
        'non-integer startLine',
        { target: { kind: 'line', path: 'a.ts', startLine: 1.5, endLine: 5 }, body: 'b' },
      ],
      [
        'non-integer endLine',
        { target: { kind: 'line', path: 'a.ts', startLine: 1, endLine: 1.5 }, body: 'b' },
      ],
      [
        'non-positive startLine',
        { target: { kind: 'line', path: 'a.ts', startLine: 0, endLine: 5 }, body: 'b' },
      ],
      [
        'non-positive endLine',
        { target: { kind: 'line', path: 'a.ts', startLine: 1, endLine: -1 }, body: 'b' },
      ],
      [
        'unsafe startLine',
        {
          target: { kind: 'line', path: 'a.ts', startLine: Number.MAX_VALUE, endLine: 5 },
          body: 'b',
        },
      ],
      [
        'unsafe endLine',
        {
          target: { kind: 'line', path: 'a.ts', startLine: 1, endLine: Number.MAX_VALUE },
          body: 'b',
        },
      ],
      [
        'reversed range',
        { target: { kind: 'line', path: 'a.ts', startLine: 6, endLine: 5 }, body: 'b' },
      ],
    ] as Array<[string, unknown]>)('returns 400 for %s', async (_label, body) => {
      // When: an invalid creation request arrives
      const response = await postNote(body);

      // Then: it is rejected before resolution and nothing is stored
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ code: 'NOTE_REQUEST_INVALID' });
      expect(notesStore.add).not.toHaveBeenCalled();
      expect(getFiles).not.toHaveBeenCalled();
      expect(notesStore.list).not.toHaveBeenCalled();
      expect(getWorktreeGenerations).not.toHaveBeenCalled();
      expect(getIndexEntries).not.toHaveBeenCalled();
      expect(notesStore.reconcile).not.toHaveBeenCalled();
      expect(notifyNotesChanged).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /notes/:noteId', () => {
    it('updates the body and notifies', async () => {
      // When: a note body is updated
      const response = await app.request('/api/repositories/my-repo/notes/n1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'revised' }),
      });

      // Then: the updated note is returned in its public, path-based shape
      // (not the internal target the mocked store resolved to), and
      // subscribers are notified
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(createPublicFileNote('updated'));
      expect(notesStore.updateBody).toHaveBeenCalledWith('my-repo', 'n1', 'revised');
      expect(notifyNotesChanged).toHaveBeenCalledWith('my-repo');
    });

    it('returns 404 when the note does not exist', async () => {
      // Given: the store does not hold the note (deleted, or a wrong id —
      // reconcile no longer removes notes, so this is never a stale note)
      notesStore.updateBody.mockRejectedValue(new NoteNotFoundError('Note not found: n1'));

      // When: the missing note is updated
      const response = await app.request('/api/repositories/my-repo/notes/n1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'revised' }),
      });

      // Then: the typed error maps to 404
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toMatchObject({ code: 'NOTE_NOT_FOUND' });
    });
  });

  describe('DELETE /notes/:noteId', () => {
    it('removes the note after reconciling and notifies', async () => {
      // When: a note is removed
      const response = await app.request('/api/repositories/my-repo/notes/n1', {
        method: 'DELETE',
      });

      // Then: reconcile ran first, the note is removed, subscribers notified
      expect(response.status).toBe(204);
      expect(notesStore.reconcile).toHaveBeenCalledTimes(1);
      expect(notesStore.remove).toHaveBeenCalledWith('my-repo', 'n1');
      expect(notifyNotesChanged).toHaveBeenCalledWith('my-repo');
    });
  });

  describe('DELETE /notes', () => {
    async function deleteNotes(query = ''): Promise<Response> {
      return app.request(`/api/repositories/my-repo/notes${query}`, { method: 'DELETE' });
    }

    it('clears every note without reconciling and notifies', async () => {
      // When: all notes are cleared explicitly, without any query parameter
      const response = await deleteNotes();

      // Then: everything is removed anyway, so reconcile is skipped
      expect(response.status).toBe(204);
      expect(notesStore.clear).toHaveBeenCalledWith('my-repo');
      expect(notesStore.reconcile).not.toHaveBeenCalled();
      expect(notesStore.deleteStale).not.toHaveBeenCalled();
      expect(getWorktreeGenerations).not.toHaveBeenCalled();
      expect(notifyNotesChanged).toHaveBeenCalledWith('my-repo');
    });

    it('hands the current repository state to the store for staleness=stale', async () => {
      // Given: the panes contain a text file and a submodule, while a stored
      // repository-scoped note targets a path absent from both panes
      workingFiles = [
        createFile({ path: 'a.ts', lines: [{ line: 5, content: 'alpha' }] }),
        createFile({ path: 'vendor/lib', kind: 'submodule' }),
      ];
      stagedFiles = [createFile({ path: 'a.ts', lines: [{ line: 1, content: 'beta' }] })];
      notesStore.list.mockResolvedValue([
        createStoredNote('n1'),
        createStoredNote('outside', 'src/unchanged.ts', LIVE, 'repository'),
      ]);
      generations = new Map([
        ['a.ts', FILE_GENERATION],
        ['src/unchanged.ts', FILE_GENERATION],
      ]);

      // When: only the stale notes are deleted
      const response = await deleteNotes('?staleness=stale');

      // Then: the store judges and deletes against one freshly loaded state,
      // so the route does not reconcile separately
      expect(response.status).toBe(200);
      expect(getWorktreeGenerations).toHaveBeenCalledWith(['a.ts', 'src/unchanged.ts']);
      expect(notesStore.deleteStale).toHaveBeenCalledWith('my-repo', {
        repoId: 'my-repo',
        workingFiles,
        stagedFiles,
        generations,
      });
      expect(notesStore.reconcile).not.toHaveBeenCalled();
      expect(notesStore.clear).not.toHaveBeenCalled();
    });

    it('returns the number of notes the server actually deleted', async () => {
      // Given: the store deleted three notes that were still stale on arrival
      notesStore.deleteStale.mockResolvedValue({ deletedCount: 3, changed: true });

      // When: only the stale notes are deleted
      const response = await deleteNotes('?staleness=stale');

      // Then: the count reflects the server-side selection, not a client snapshot
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ deletedCount: 3 });
    });

    it('notifies subscribers once when the stored notes changed', async () => {
      // Given: reconcile alone changed the retained notes, deleting nothing
      notesStore.deleteStale.mockResolvedValue({ deletedCount: 0, changed: true });

      // When: only the stale notes are deleted
      const response = await deleteNotes('?staleness=stale');

      // Then: deleting nothing still succeeds, and one notification goes out
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ deletedCount: 0 });
      expect(notifyNotesChanged).toHaveBeenCalledTimes(1);
      expect(notifyNotesChanged).toHaveBeenCalledWith('my-repo');
    });

    it('does not notify subscribers when nothing changed', async () => {
      // Given: every note was already live and up to date
      notesStore.deleteStale.mockResolvedValue({ deletedCount: 0, changed: false });

      // When: only the stale notes are deleted
      const response = await deleteNotes('?staleness=stale');

      // Then: clients are not woken up for a no-op
      expect(response.status).toBe(200);
      expect(notifyNotesChanged).not.toHaveBeenCalled();
    });

    it('does not delete anything when a pane diff cannot be loaded', async () => {
      // Given: Git fails while loading one of the pane diffs
      getFiles.mockRejectedValueOnce(new Error('git diff failed'));

      // When: only the stale notes are deleted
      const response = await deleteNotes('?staleness=stale');

      // Then: without the current state there is nothing to judge staleness
      // against, so the request fails instead of falling back
      expect(response.status).toBe(500);
      expect(notesStore.deleteStale).not.toHaveBeenCalled();
      expect(notifyNotesChanged).not.toHaveBeenCalled();
    });

    it.each([0, 2])(
      'returns %i deleted review threads and notifies only on deletion',
      async (deletedCount) => {
        // Given: the review has this many threads left to delete
        notesStore.removeReviewThreads.mockResolvedValue(deletedCount);

        // When: the review's threads are deleted
        const response = await deleteNotes('?reviewId=review-1');

        // Then: only the review deletion runs, without loading Git state
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ deletedCount });
        expect(notesStore.removeReviewThreads).toHaveBeenCalledExactlyOnceWith(
          'my-repo',
          'review-1',
        );
        expect(notesStore.clear).not.toHaveBeenCalled();
        expect(notesStore.deleteStale).not.toHaveBeenCalled();
        expect(notesStore.reconcile).not.toHaveBeenCalled();
        expect(getFiles).not.toHaveBeenCalled();
        expect(getWorktreeGenerations).not.toHaveBeenCalled();
        expect(notifyNotesChanged.mock.calls).toEqual(deletedCount > 0 ? [['my-repo']] : []);
      },
    );

    it('returns a conflict when the requested review can continue', async () => {
      // Given: the store protects the requested review
      notesStore.removeReviewThreads.mockRejectedValue(new ReviewConflict('Review can continue.'));

      // When: the review's threads are deleted
      const response = await deleteNotes('?reviewId=review-1');

      // Then: the conflict is returned without a notification
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ code: 'REVIEW_CONFLICT' });
      expect(notifyNotesChanged).not.toHaveBeenCalled();
    });

    it.each([
      ['an empty staleness value', '?staleness='],
      ['an unknown value', '?staleness=live'],
      ['a valueless name', '?stale'],
      ['a repeated parameter', '?staleness=stale&staleness=stale'],
      ['an extra parameter', '?staleness=stale&force=1'],
      ['an unknown name', '?force=1'],
      ['an empty review ID', '?reviewId='],
      ['a repeated review ID', '?reviewId=review-1&reviewId=review-2'],
      ['combined deletion scopes', '?reviewId=review-1&staleness=stale'],
    ])('rejects %s without deleting notes', async (_label, query) => {
      // When: the collection is deleted with an invalid query
      const response = await deleteNotes(query);

      // Then: the typo is a request error, never the more destructive clear-all
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: expect.stringContaining('staleness=stale') as unknown as string,
        code: 'NOTE_REQUEST_INVALID',
      });
      expect(notesStore.clear).not.toHaveBeenCalled();
      expect(notesStore.deleteStale).not.toHaveBeenCalled();
      expect(notesStore.removeReviewThreads).not.toHaveBeenCalled();
      expect(getFiles).not.toHaveBeenCalled();
      expect(notifyNotesChanged).not.toHaveBeenCalled();
    });
  });
});
