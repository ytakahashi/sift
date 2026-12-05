import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Note } from '../../../domain/notes/types';
import type { NotesGateway } from '../../application/ports';
import { NotesActionError } from '../../application/ports';
import { useNotes } from './useNotes';

function createNote(id: string): Note {
  return {
    id,
    kind: 'file',
    path: 'a.ts',
    body: `note-${id}`,
    createdAt: 100,
    staleness: { kind: 'live' },
  };
}

interface GatewayMock extends NotesGateway {
  fetchNotes: Mock<NotesGateway['fetchNotes']>;
  fetchReview: Mock<NotesGateway['fetchReview']>;
  addNote: Mock<NotesGateway['addNote']>;
  updateNote: Mock<NotesGateway['updateNote']>;
  deleteNote: Mock<NotesGateway['deleteNote']>;
  clearNotes: Mock<NotesGateway['clearNotes']>;
  deleteStaleNotes: Mock<NotesGateway['deleteStaleNotes']>;
  deleteReviewNotes: Mock<NotesGateway['deleteReviewNotes']>;
}

function createGateway(): GatewayMock {
  return {
    fetchNotes: vi.fn(async () => [createNote('n1')]),
    fetchReview: vi.fn(async () => null),
    addNote: vi.fn(async () => createNote('created')),
    updateNote: vi.fn(async () => createNote('updated')),
    deleteNote: vi.fn(async () => {}),
    clearNotes: vi.fn(async () => {}),
    deleteStaleNotes: vi.fn(async () => 0),
    deleteReviewNotes: vi.fn(async () => 0),
  };
}

describe('useNotes', () => {
  let gateway: GatewayMock;
  const dismissals = { has: vi.fn(() => false), add: vi.fn() };

  beforeEach(() => {
    gateway = createGateway();
    dismissals.has.mockReset().mockReturnValue(false);
    dismissals.add.mockReset();
  });

  it('fetches notes on mount', async () => {
    // Given / When: the hook mounts for a repository
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));

    // Then: the server-side notes are loaded
    await waitFor(() => {
      expect(result.current.notes).toEqual([createNote('n1')]);
    });
    expect(gateway.fetchNotes).toHaveBeenCalledWith('my-app');
  });

  it('refetches the reconciled list after a successful mutation', async () => {
    // Given: the hook is mounted
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
    await waitFor(() => expect(result.current.notes).toHaveLength(1));
    gateway.fetchNotes.mockResolvedValue([createNote('n1'), createNote('created')]);

    // When: a note is added
    await act(async () => {
      await result.current.addNote({ kind: 'file', path: 'a.ts' }, 'body');
    });

    // Then: the list reflects the server truth, not an optimistic insert
    expect(gateway.addNote).toHaveBeenCalledWith('my-app', { kind: 'file', path: 'a.ts' }, 'body');
    expect(result.current.notes).toHaveLength(2);
  });

  it('rethrows editor-bound mutation failures without touching the error state', async () => {
    // Given: the server rejects the creation (e.g. 422 with a recovery hint)
    const rejection = new NotesActionError('Line 99 is not part of the current diff.', 422);
    gateway.addNote.mockRejectedValue(rejection);
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
    await waitFor(() => expect(result.current.notes).toHaveLength(1));

    // When / Then: the rejection reaches the caller (the editor displays it)
    await act(async () => {
      await expect(result.current.addNote({ kind: 'file', path: 'a.ts' }, 'body')).rejects.toBe(
        rejection,
      );
    });

    // Then: the page banner state stays untouched (the editor owns this error)
    expect(result.current.error).toBeNull();
    expect(result.current.mutating).toBe(false);
  });

  it('records delete failures in the error state and resolves normally', async () => {
    // Given: deletion fails on the server
    gateway.deleteNote.mockRejectedValue(new NotesActionError('boom', 500));
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
    await waitFor(() => expect(result.current.notes).toHaveLength(1));

    // When: the note is deleted (no editor exists to catch a rejection)
    await act(async () => {
      await result.current.deleteNote('n1');
    });

    // Then: the failure lands in the banner state instead of rejecting
    expect(result.current.error).toBe('boom');
    expect(result.current.mutating).toBe(false);
  });

  it('exposes mutating=true while a mutation is in flight', async () => {
    // Given: a deletion that resolves only when released
    let release: () => void = () => {};
    gateway.deleteNote.mockImplementation(
      () =>
        new Promise<void>((resolvePromise) => {
          release = resolvePromise;
        }),
    );
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
    await waitFor(() => expect(result.current.notes).toHaveLength(1));

    // When: the deletion starts
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.deleteNote('n1');
    });

    // Then: delete buttons can be disabled while in flight
    await waitFor(() => expect(result.current.mutating).toBe(true));

    // When: the server responds
    await act(async () => {
      release();
      await pending;
    });

    // Then: the flag resets
    expect(result.current.mutating).toBe(false);
  });

  it('clears the error state when a later refetch succeeds', async () => {
    // Given: the initial fetch fails and the banner shows the error
    gateway.fetchNotes.mockRejectedValueOnce(new NotesActionError('temporarily down', 503));
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
    await waitFor(() => expect(result.current.error).toBe('temporarily down'));

    // When: a later refetch succeeds (SSE / diff refresh after recovery)
    await act(async () => {
      await result.current.refetchNotes();
    });

    // Then: the stale failure banner is cleared along with the fresh data
    expect(result.current.error).toBeNull();
    expect(result.current.notes).toHaveLength(1);
  });

  describe('deleteStaleNotes', () => {
    const staleNote: Note = {
      ...createNote('n2'),
      staleness: { kind: 'stale', reason: 'file-out-of-diff' },
    };

    it('shows the refetched list instead of filtering the stale notes locally', async () => {
      // Given: the list holds a live and a stale note, and the server keeps the
      // stale one because it went back to live before the request arrived
      gateway.fetchNotes.mockResolvedValue([createNote('n1'), staleNote]);
      const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
      await waitFor(() => expect(result.current.notes).toHaveLength(2));
      gateway.deleteStaleNotes.mockResolvedValue(0);
      gateway.fetchNotes.mockResolvedValue([createNote('n1'), createNote('n2')]);

      // When: the stale notes are deleted in bulk
      await act(async () => {
        await result.current.deleteStaleNotes();
      });

      // Then: one request goes out and the server's answer replaces the list
      expect(gateway.deleteStaleNotes).toHaveBeenCalledTimes(1);
      expect(gateway.deleteStaleNotes).toHaveBeenCalledWith('my-app');
      expect(result.current.notes).toEqual([createNote('n1'), createNote('n2')]);
    });

    it('records failures in the error state and keeps the stale notes listed', async () => {
      // Given: the server cannot determine the current staleness
      gateway.fetchNotes.mockResolvedValue([staleNote]);
      gateway.deleteStaleNotes.mockRejectedValue(new NotesActionError('git diff failed', 500));
      const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
      await waitFor(() => expect(result.current.notes).toHaveLength(1));

      // When: the bulk deletion is attempted (no editor to catch a rejection)
      await act(async () => {
        await result.current.deleteStaleNotes();
      });

      // Then: the banner reports it and the notes stay, so it can be retried
      expect(result.current.error).toBe('git diff failed');
      expect(result.current.notes).toEqual([staleNote]);
      expect(result.current.mutating).toBe(false);
    });
  });

  describe('deleteReviewNotes', () => {
    it('refreshes notes and review status even when the server deletes zero threads', async () => {
      // Given: the view still shows a review and its thread after another tab removed them
      const review = { reviewId: 'r1', round: 1, verdict: 'approve', state: 'approved' } as const;
      const thread = { ...createNote('n2'), reviewId: review.reviewId };
      gateway.fetchNotes.mockResolvedValueOnce([createNote('n1'), thread]);
      gateway.fetchReview.mockResolvedValueOnce(review);
      const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
      await waitFor(() => expect(result.current.review).toEqual(review));

      // When: the user deletes the same review's threads
      await act(async () => {
        await result.current.deleteReviewNotes(review.reviewId);
      });

      // Then: the view reflects the server state after the no-op
      expect(gateway.deleteReviewNotes).toHaveBeenCalledExactlyOnceWith('my-app', review.reviewId);
      expect(result.current.notes).toEqual([createNote('n1')]);
      expect(result.current.review).toBeNull();
    });

    it('reports deletion failures and keeps the current notes', async () => {
      // Given: the server rejects deletion of a protected review
      const thread = { ...createNote('n1'), reviewId: 'r1' };
      gateway.fetchNotes.mockResolvedValue([thread]);
      gateway.deleteReviewNotes.mockRejectedValue(new NotesActionError('Review is protected', 409));
      const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
      await waitFor(() => expect(result.current.notes).toEqual([thread]));

      // When: the user attempts to delete the review's threads
      await act(async () => {
        await result.current.deleteReviewNotes('r1');
      });

      // Then: the error is available to the page and the thread remains
      expect(result.current.error).toBe('Review is protected');
      expect(result.current.notes).toEqual([thread]);
      expect(result.current.mutating).toBe(false);
    });
  });

  it.each(['deleteStaleNotes', 'deleteReviewNotes'] as const)(
    'exposes mutating=true while %s is in flight',
    async (operation) => {
      // Given: a bulk deletion that resolves only when released
      let release: (deletedCount: number) => void = () => {};
      gateway[operation].mockImplementation(
        () =>
          new Promise<number>((resolvePromise) => {
            release = resolvePromise;
          }),
      );
      const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
      await waitFor(() => expect(result.current.notes).toHaveLength(1));

      // When: the deletion starts
      let pending: Promise<void> = Promise.resolve();
      act(() => {
        pending =
          operation === 'deleteStaleNotes'
            ? result.current.deleteStaleNotes()
            : result.current.deleteReviewNotes('r1');
      });

      // Then: both the per-note and the bulk delete actions can be disabled
      await waitFor(() => expect(result.current.mutating).toBe(true));

      // When: the server responds
      await act(async () => {
        release(1);
        await pending;
      });

      // Then: the flag resets
      expect(result.current.mutating).toBe(false);
    },
  );

  it('restores a manually dismissed status after mounting again', async () => {
    // Given: a disconnected peer ended a review with no notes
    const review = { reviewId: 'r1', round: 1, verdict: 'comment', state: 'peer-gone' } as const;
    gateway.fetchReview.mockResolvedValue(review);
    gateway.fetchNotes.mockResolvedValue([]);
    const first = renderHook(() => useNotes(gateway, 'my-app', dismissals));
    await waitFor(() => expect(first.result.current.review).toEqual(review));

    // When: the user dismisses the status and opens the repository again
    act(() => first.result.current.dismissReviewStatus());
    expect(first.result.current.reviewStatusDismissed).toBe(true);
    expect(dismissals.add).toHaveBeenCalledWith('my-app', 'r1');
    first.unmount();
    dismissals.has.mockReturnValue(true);
    const second = renderHook(() => useNotes(gateway, 'my-app', dismissals));

    // Then: the persisted preference hides that same status
    await waitFor(() => expect(second.result.current.reviewStatusDismissed).toBe(true));
    expect(dismissals.has).toHaveBeenCalledWith('my-app', 'r1');
  });

  it('refetches on demand (SSE notes-changed / diff refresh)', async () => {
    // Given: the hook is mounted and the server state changes externally
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));
    await waitFor(() => expect(result.current.notes).toHaveLength(1));
    gateway.fetchNotes.mockResolvedValue([]);
    const review = { reviewId: 'r1', round: 1, verdict: 'comment', state: 'peer-gone' } as const;
    gateway.fetchReview.mockResolvedValue(review);

    // When: an external change triggers a refetch
    await act(async () => {
      await result.current.refetchNotes();
    });

    // Then: the reconciled (now empty) list is shown
    expect(result.current.notes).toEqual([]);
    expect(result.current.review).toEqual(review);
  });

  it('loads notes when the review endpoint fails', async () => {
    // Given
    gateway.fetchReview.mockRejectedValue(new NotesActionError('Review unavailable', 503));

    // When
    const { result } = renderHook(() => useNotes(gateway, 'my-app', dismissals));

    // Then
    await waitFor(() => expect(result.current.notes).toEqual([createNote('n1')]));
    expect(result.current.review).toBeNull();
    expect(result.current.error).toBe('Review unavailable');
  });
});
