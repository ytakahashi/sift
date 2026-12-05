import { useCallback, useEffect, useRef, useState } from 'react';
import { isFinishedReview, type ReviewSession } from '../../../domain/notes/review-session';
import type { Note, NoteCreateTarget } from '../../../domain/notes/types';
import type { RepositoryId } from '../../../domain/repository/repository';
import type { NotesGateway, ReviewStatusDismissals } from '../../application/ports';

export interface UseNotesResult {
  notes: Note[];
  review: ReviewSession | null;
  reviewStatusDismissed: boolean;
  dismissReviewStatus: () => void;
  /**
   * Editor-bound mutations (add/update) reject on failure so the editor can
   * keep the draft and show the server message inline; they never write the
   * shared `error` state.
   */
  addNote: (target: NoteCreateTarget, body: string) => Promise<void>;
  updateNote: (noteId: string, body: string) => Promise<void>;
  /**
   * Input-less mutations (the deletions) have no editor to report into, so
   * failures land in `error` (page banner) and the promise resolves normally.
   */
  deleteNote: (noteId: string) => Promise<void>;
  clearNotes: () => Promise<void>;
  deleteStaleNotes: () => Promise<void>;
  deleteReviewNotes: (reviewId: string) => Promise<void>;
  /** Re-reads reconciled notes and the current review after SSE and diff refresh. */
  refetchNotes: () => Promise<void>;
  mutating: boolean;
  error: string | null;
}

/**
 * Server-backed notes state. The server store is the single source of truth:
 * every mutation is followed by a refetch instead of optimistic updates, so
 * the UI always shows the reconciled result (including staleness changes and
 * re-anchoring that happened server-side during the request).
 */
export function useNotes(
  notesGateway: NotesGateway,
  repoId: RepositoryId,
  reviewStatusDismissals: ReviewStatusDismissals,
): UseNotesResult {
  const [notes, setNotes] = useState<Note[]>([]);
  const [review, setReview] = useState<ReviewSession | null>(null);
  const [dismissedReviewIds, setDismissedReviewIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [mutating, setMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Drops out-of-order fetch results (overlapping refetches from SSE bursts).
  const fetchSeqRef = useRef(0);

  const refetchNotes = useCallback(async (): Promise<void> => {
    const seq = ++fetchSeqRef.current;
    const [notesResult, reviewResult] = await Promise.allSettled([
      notesGateway.fetchNotes(repoId),
      notesGateway.fetchReview(repoId),
    ]);
    if (fetchSeqRef.current !== seq) {
      return;
    }
    if (notesResult.status === 'fulfilled') {
      setNotes(notesResult.value);
    }
    if (reviewResult.status === 'fulfilled') {
      const current = reviewResult.value;
      setReview(current);
      if (isFinishedReview(current) && reviewStatusDismissals.has(repoId, current.reviewId)) {
        setDismissedReviewIds((ids) =>
          ids.has(current.reviewId) ? ids : new Set([...ids, current.reviewId]),
        );
      }
    }
    // One endpoint can fail while the other still has a fresh result.
    const failure = [notesResult, reviewResult].find((result) => result.status === 'rejected');
    if (failure) {
      const reason: unknown = failure.reason;
      setError(reason instanceof Error ? reason.message : String(reason));
    } else {
      setError(null);
    }
  }, [notesGateway, repoId, reviewStatusDismissals]);

  const dismissReviewStatus = (): void => {
    if (isFinishedReview(review)) {
      reviewStatusDismissals.add(repoId, review.reviewId);
      setDismissedReviewIds((ids) => new Set([...ids, review.reviewId]));
    }
  };

  // Initial load: synchronizes with the server-side store (an external
  // system); setState only happens after the fetch resolves, not synchronously.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    void refetchNotes();
  }, [refetchNotes]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const addNote = useCallback(
    async (target: NoteCreateTarget, body: string): Promise<void> => {
      setMutating(true);
      try {
        await notesGateway.addNote(repoId, target, body);
        await refetchNotes();
      } finally {
        setMutating(false);
      }
    },
    [notesGateway, refetchNotes, repoId],
  );

  const updateNote = useCallback(
    async (noteId: string, body: string): Promise<void> => {
      setMutating(true);
      try {
        await notesGateway.updateNote(repoId, noteId, body);
        await refetchNotes();
      } finally {
        setMutating(false);
      }
    },
    [notesGateway, refetchNotes, repoId],
  );

  const deleteNote = useCallback(
    async (noteId: string): Promise<void> => {
      setMutating(true);
      setError(null);
      try {
        await notesGateway.deleteNote(repoId, noteId);
        await refetchNotes();
      } catch (deleteError: unknown) {
        setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
      } finally {
        setMutating(false);
      }
    },
    [notesGateway, refetchNotes, repoId],
  );

  const clearNotes = useCallback(async (): Promise<void> => {
    setMutating(true);
    setError(null);
    try {
      await notesGateway.clearNotes(repoId);
      await refetchNotes();
    } catch (clearError: unknown) {
      setError(clearError instanceof Error ? clearError.message : String(clearError));
    } finally {
      setMutating(false);
    }
  }, [notesGateway, refetchNotes, repoId]);

  const deleteBulkNotes = useCallback(
    async (request: () => Promise<number>): Promise<void> => {
      setMutating(true);
      setError(null);
      try {
        await request();
        // The server may re-anchor retained notes, update their staleness, or hide
        // a finished review whose last thread was removed.
        await refetchNotes();
      } catch (deleteError: unknown) {
        setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
      } finally {
        setMutating(false);
      }
    },
    [refetchNotes],
  );

  const deleteStaleNotes = useCallback(
    () => deleteBulkNotes(() => notesGateway.deleteStaleNotes(repoId)),
    [deleteBulkNotes, notesGateway, repoId],
  );

  const deleteReviewNotes = useCallback(
    (reviewId: string) => deleteBulkNotes(() => notesGateway.deleteReviewNotes(repoId, reviewId)),
    [deleteBulkNotes, notesGateway, repoId],
  );

  return {
    notes,
    review,
    reviewStatusDismissed: isFinishedReview(review) && dismissedReviewIds.has(review.reviewId),
    dismissReviewStatus,
    addNote,
    updateNote,
    deleteNote,
    clearNotes,
    deleteStaleNotes,
    deleteReviewNotes,
    refetchNotes,
    mutating,
    error,
  };
}
