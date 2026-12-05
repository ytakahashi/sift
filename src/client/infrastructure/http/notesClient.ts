import type { ReviewSession } from '../../../domain/notes/review-session';
import type { Note, NoteCreateTarget } from '../../../domain/notes/types';
import type { RepositoryId } from '../../../domain/repository/repository';
import { NotesActionError, type NotesGateway } from '../../application/ports';
import { readErrorMessage } from './errorResponse';

function notesUrl(repoId: RepositoryId, noteId?: string): string {
  const base = `/api/repositories/${encodeURIComponent(repoId)}/notes`;
  return noteId === undefined ? base : `${base}/${encodeURIComponent(noteId)}`;
}

async function requireOk(res: Response, fallback: string): Promise<Response> {
  if (!res.ok) {
    throw new NotesActionError(await readErrorMessage(res, fallback), res.status);
  }
  return res;
}

async function deleteNotesWithCount(url: string, scope: 'stale' | 'review'): Promise<number> {
  const res = await requireOk(
    await fetch(url, { method: 'DELETE' }),
    `Failed to delete ${scope} notes`,
  );
  const body = (await res.json().catch(() => null)) as { deletedCount?: unknown } | null;
  const count = body?.deletedCount;
  // The UI never renders the count, so validate it here to surface malformed responses.
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new NotesActionError(`Invalid delete ${scope} notes response`, res.status);
  }
  return count;
}

export const httpNotesGateway: NotesGateway = {
  async fetchNotes(repoId: RepositoryId): Promise<Note[]> {
    const res = await requireOk(await fetch(notesUrl(repoId)), 'Failed to fetch notes');
    const body = (await res.json()) as { notes: Note[] };
    return body.notes;
  },

  async fetchReview(repoId: RepositoryId): Promise<ReviewSession | null> {
    const res = await requireOk(
      await fetch(`/api/repositories/${encodeURIComponent(repoId)}/review`),
      'Failed to fetch review',
    );
    const body = (await res.json()) as { review: ReviewSession | null };
    return body.review;
  },

  async addNote(repoId: RepositoryId, target: NoteCreateTarget, body: string): Promise<Note> {
    const res = await requireOk(
      await fetch(notesUrl(repoId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, body }),
      }),
      'Failed to add note',
    );
    return (await res.json()) as Note;
  },

  async updateNote(repoId: RepositoryId, noteId: string, body: string): Promise<Note> {
    const res = await requireOk(
      await fetch(notesUrl(repoId, noteId), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      }),
      'Failed to update note',
    );
    return (await res.json()) as Note;
  },

  async deleteNote(repoId: RepositoryId, noteId: string): Promise<void> {
    await requireOk(
      await fetch(notesUrl(repoId, noteId), { method: 'DELETE' }),
      'Failed to delete note',
    );
  },

  async clearNotes(repoId: RepositoryId): Promise<void> {
    await requireOk(await fetch(notesUrl(repoId), { method: 'DELETE' }), 'Failed to clear notes');
  },

  async deleteStaleNotes(repoId: RepositoryId): Promise<number> {
    return deleteNotesWithCount(`${notesUrl(repoId)}?staleness=stale`, 'stale');
  },

  async deleteReviewNotes(repoId: RepositoryId, reviewId: string): Promise<number> {
    const query = new URLSearchParams({ reviewId });
    return deleteNotesWithCount(`${notesUrl(repoId)}?${query}`, 'review');
  },
};
