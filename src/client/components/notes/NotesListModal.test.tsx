import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileNote, LineNote } from '../../../domain/notes/types';
import { NotesListModal } from './NotesListModal';

const originalClipboard = navigator.clipboard;

function createLineNote(overrides?: Partial<LineNote>): LineNote {
  return {
    id: 'line-note',
    kind: 'line',
    path: 'src/line.ts',
    startLine: 10,
    endLine: 10,
    bucket: 'working',
    body: 'line note body',
    createdAt: 1000,
    staleness: { kind: 'live' },
    ...overrides,
  };
}

function createFileNote(overrides?: Partial<FileNote>): FileNote {
  return {
    id: 'file-note',
    kind: 'file',
    path: 'src/file.ts',
    body: 'file note body',
    createdAt: 2000,
    staleness: { kind: 'live' },
    ...overrides,
  };
}

describe('NotesListModal', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      writable: true,
      configurable: true,
    });
  });

  it('shows line and file note locations with the correct line suffix', () => {
    // Given: line and file notes are mixed in the list
    const notes = [createLineNote({ startLine: 10, endLine: 12 }), createFileNote()];

    // When: the modal is rendered
    render(
      <NotesListModal
        review={null}
        notes={notes}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // Then: line notes include a line suffix and file notes show only the path
    expect(screen.getByText('src/line.ts#L10-L12')).toBeDefined();
    expect(screen.getByText('src/file.ts')).toBeDefined();
    expect(screen.queryByText('src/file.ts#L10')).toBeNull();
  });

  it('shows the latest response under the status even when the review has no threads', () => {
    const responseBody = 'Updated the tests.\n\nVerified the build.';

    // Given / When
    render(
      <NotesListModal
        review={{
          reviewId: 'r1',
          round: 2,
          verdict: 'request_changes',
          state: 'awaiting-response',
          lastResponse: { round: 1, body: responseBody },
        }}
        notes={[]}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => false}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // Then
    const scrollArea = within(screen.getByTestId('notes-modal-scroll-area'));
    const status = scrollArea.getByRole('status');
    expect(status.textContent).toBe(
      'Review · Round 2 · Last verdict: Changes requested · Awaiting response',
    );
    const heading = scrollArea.getByRole('heading', { name: 'Response · Round 1' });
    expect(status.closest('.notes-review-status')?.nextElementSibling).toBe(heading.parentElement);
    expect(heading.nextElementSibling?.textContent).toBe(responseBody);
    expect(screen.queryByRole('button', { name: 'Dismiss review status' })).toBeNull();
    expect(screen.getByText('No notes yet.')).toBeDefined();
  });

  it('dismisses a finished review status and returns focus to the close button', () => {
    // Given: a completed review with no notes
    const props = {
      review: {
        reviewId: 'r1',
        round: 2,
        verdict: 'approve',
        state: 'approved',
        lastResponse: { round: 1, body: 'Updated the tests.' },
      },
      notes: [],
      onClose: vi.fn(),
      onDismissReviewStatus: vi.fn(),
      onDeleteNote: vi.fn(),
      onDeleteStaleNotes: vi.fn(),
      onDeleteReviewNotes: vi.fn(),
      canSelectLocation: () => false,
      onAddNote: vi.fn(),
      onSelectLocation: vi.fn(),
    } satisfies ComponentProps<typeof NotesListModal>;
    const { rerender } = render(<NotesListModal {...props} />);
    expect(screen.getByRole('heading', { name: 'Response · Round 1' })).toBeDefined();
    expect(screen.getByText('Updated the tests.')).toBeDefined();
    const dismiss = screen.getByRole('button', { name: 'Dismiss review status' });
    dismiss.focus();

    // When: the user dismisses the status and the parent records it
    fireEvent.click(dismiss);
    expect(props.onDismissReviewStatus).toHaveBeenCalledOnce();
    rerender(<NotesListModal {...props} reviewStatusDismissed />);

    // Then: the notes dialog stays open and focus stays inside it
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Response · Round 1' })).toBeNull();
    expect(screen.queryByText('Updated the tests.')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByText('No notes yet.')).toBeDefined();
  });

  describe('review deletion', () => {
    const review = {
      reviewId: 'current',
      round: 2,
      verdict: 'approve',
      state: 'approved',
    } as const;
    const currentThread = createFileNote({ id: 'current-note', reviewId: review.reviewId });

    function modalProps(
      overrides: Partial<ComponentProps<typeof NotesListModal>> = {},
    ): ComponentProps<typeof NotesListModal> {
      return {
        review,
        notes: [currentThread],
        onClose: vi.fn(),
        onDismissReviewStatus: vi.fn(),
        onDeleteNote: vi.fn(),
        onDeleteStaleNotes: vi.fn(),
        onDeleteReviewNotes: vi.fn(),
        canSelectLocation: () => false,
        onAddNote: vi.fn(),
        onSelectLocation: vi.fn(),
        ...overrides,
      } satisfies ComponentProps<typeof NotesListModal>;
    }

    function reviewDeleteButton(): HTMLButtonElement {
      return screen.getByRole('button', { name: /^Delete notes from review at / });
    }

    it.each([undefined, '', ' \t\n '])(
      'omits the response heading when the response body is %j',
      (body) => {
        // Given / When: the current review has no visible response text
        render(
          <NotesListModal
            {...modalProps({ review: { ...review, lastResponse: { round: 1, body } } })}
          />,
        );

        // Then: the review status is still visible
        expect(screen.getByRole('status')).toBeDefined();
        expect(screen.queryByRole('heading', { name: 'Response · Round 1' })).toBeNull();
      },
    );

    it('lists the current review first and orders earlier reviews by their first thread', () => {
      // Given: the notes arrive out of order, with a mix of live, stale, resolved and user notes
      vi.setSystemTime(new Date(2026, 11, 5, 18, 0));
      const notes = [
        createLineNote({
          reviewId: 'first',
          createdAt: new Date(2026, 11, 5, 16, 0).getTime(),
          status: 'resolved',
        }),
        createFileNote({ id: 'user' }),
        createFileNote({
          id: 'second-note',
          reviewId: 'second',
          createdAt: new Date(2026, 11, 5, 14, 32).getTime(),
        }),
        currentThread,
        createFileNote({
          id: 'first-note',
          reviewId: 'first',
          createdAt: new Date(2026, 11, 4, 13, 15).getTime(),
          staleness: { kind: 'stale', reason: 'file-out-of-diff' },
        }),
      ];

      // When: the notes modal opens
      render(<NotesListModal {...modalProps({ notes })} />);

      // Then: each row counts all of its threads and earlier reviews use local dates and times
      const rows = within(screen.getByRole('list', { name: 'Reviews' })).getAllByRole('listitem');
      expect(rows).toHaveLength(3);
      expect(rows[0].textContent).toContain(
        'Review · Round 2 · Last verdict: Approved · Complete · 1 thread',
      );
      expect(rows[1].textContent).toContain('Earlier review · 14:32 · 1 thread');
      expect(rows[2].textContent).toContain('Earlier review · 12/04 13:15 · 2 threads');
    });

    it('keeps the review row and its delete action after dismissing the status', () => {
      // Given: the approved review still has a thread and a response from the previous round
      vi.setSystemTime(new Date(2026, 11, 5, 18, 0));
      const props = modalProps({
        review: { ...review, lastResponse: { round: 1, body: 'Updated the tests.' } },
        notes: [{ ...currentThread, createdAt: new Date(2026, 11, 5, 14, 32).getTime() }],
      });
      const { rerender } = render(<NotesListModal {...props} />);

      // When: dismissal is applied
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss review status' }));
      rerender(<NotesListModal {...props} reviewStatusDismissed />);

      // Then: the status is hidden while the row remains actionable
      expect(props.onDismissReviewStatus).toHaveBeenCalledOnce();
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Response · Round 1' })).toBeNull();
      expect(screen.getByRole('listitem').textContent).toContain('Review · 14:32 · 1 thread');
      expect(reviewDeleteButton().disabled).toBe(false);
    });

    it('deletes only the selected earlier review after confirmation', () => {
      // Given: the list contains a current review and an earlier one with two threads
      const props = modalProps({
        notes: [
          currentThread,
          createFileNote({ id: 'old-file', reviewId: 'earlier' }),
          createLineNote({ id: 'old-line', reviewId: 'earlier' }),
        ],
      });
      const { rerender } = render(<NotesListModal {...props} />);
      const trigger = screen.getByRole('button', { name: /^Delete notes from earlier review at / });
      trigger.focus();

      // When: the user opens the confirmation and cancels with Escape
      fireEvent.click(trigger);
      const dialog = screen.getByRole('dialog', { name: 'Delete Review Notes' });
      expect(within(dialog).getByText('Delete 2 notes from this review?')).toBeDefined();
      expect(
        within(dialog).getByText(
          'Live, stale, and resolved threads in this review will all be deleted.',
        ),
      ).toBeDefined();
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
      fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });

      // Then: focus returns to the triggering row and no request is sent
      expect(screen.queryByRole('dialog', { name: 'Delete Review Notes' })).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(props.onDeleteReviewNotes).not.toHaveBeenCalled();

      // When / Then: accepting a new confirmation submits that review ID
      fireEvent.click(trigger);
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Delete Review Notes' })).getByRole('button', {
          name: 'Delete',
        }),
      );
      expect(props.onDeleteReviewNotes).toHaveBeenCalledExactlyOnceWith('earlier');
      expect(props.onDeleteNote).not.toHaveBeenCalled();
      expect(props.onDeleteStaleNotes).not.toHaveBeenCalled();

      // When: the notes refresh removes the focused trigger after confirmation closes
      expect(document.activeElement).toBe(trigger);
      rerender(<NotesListModal {...props} notes={[currentThread]} />);

      // Then: focus stays in the notes dialog
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    });

    it.each(['awaiting-review', 'awaiting-response', 'needs-user'] as const)(
      'closes confirmation and explains protection when the review becomes %s',
      (state) => {
        // Given: a deletable review with an open confirmation
        const props = modalProps();
        const { rerender } = render(<NotesListModal {...props} />);
        reviewDeleteButton().focus();
        fireEvent.click(reviewDeleteButton());
        expect(screen.getByText('Delete 1 note from this review?')).toBeDefined();

        // When: the review becomes protected
        rerender(<NotesListModal {...props} review={{ ...review, state }} />);

        // Then: the confirmation closes and the row explains why deletion is disabled
        expect(screen.queryByRole('dialog', { name: 'Delete Review Notes' })).toBeNull();
        expect(reviewDeleteButton().disabled).toBe(true);
        expect(
          screen.getByRole('button', {
            name: /^Delete notes from review at /,
            description: 'Protected by the current review.',
          }),
        ).toBe(reviewDeleteButton());
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
        expect(props.onDeleteReviewNotes).not.toHaveBeenCalled();
      },
    );

    it('blocks confirmation during a mutation and closes it if the threads disappear', () => {
      // Given: a disconnected review still has an open thread and is eligible for deletion
      const props = modalProps({
        review: {
          ...review,
          state: 'peer-gone',
          lastResponse: { round: 1, body: 'Updated the tests.' },
        },
        notes: [{ ...currentThread, status: 'open' }],
      });
      const { rerender } = render(<NotesListModal {...props} />);
      expect(screen.getByRole('heading', { name: 'Response · Round 1' })).toBeDefined();
      reviewDeleteButton().focus();
      fireEvent.click(reviewDeleteButton());

      // When: a mutation starts while confirmation is open
      rerender(<NotesListModal {...props} mutationDisabled />);

      // Then: confirmation is disabled and the user can still cancel
      const dialog = within(screen.getByRole('dialog', { name: 'Delete Review Notes' }));
      expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete' }).disabled).toBe(true);
      expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(
        false,
      );

      // When: another update removes the review and its last thread
      rerender(
        <NotesListModal {...props} review={null} notes={[createFileNote({ id: 'user' })]} />,
      );

      // Then: the confirmation and review row disappear and the notes list stays open
      expect(screen.queryByRole('dialog', { name: 'Delete Review Notes' })).toBeNull();
      expect(screen.queryByRole('list', { name: 'Reviews' })).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Response · Round 1' })).toBeNull();
      expect(screen.queryByText('Updated the tests.')).toBeNull();
      expect(screen.getByRole('dialog', { name: 'Your Notes (1)' })).toBeDefined();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
      expect(props.onDeleteReviewNotes).not.toHaveBeenCalled();
    });
  });

  it('groups stale notes under their own heading, after the notes that still apply', () => {
    // Given: a mix of notes that do and do not still match the diff
    const notes = [
      createLineNote({ id: 'live', body: 'live note body' }),
      createFileNote({
        id: 'stale',
        body: 'stale note body',
        staleness: { kind: 'stale', reason: 'file-out-of-diff' },
      }),
    ];

    // When: the modal is rendered
    const { container } = render(
      <NotesListModal
        review={null}
        notes={notes}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // Then: the actionable notes come first, and the rest are set apart with
    // their count and the reason they no longer apply
    const renderedText = container.textContent ?? '';
    expect(renderedText.indexOf('live note body')).toBeLessThan(
      renderedText.indexOf('stale note body'),
    );
    expect(screen.getByText('Stale (1)')).toBeDefined();
    expect(screen.getByText('this file is no longer part of the diff')).toBeDefined();

    // Then: the header separates the two counts instead of showing one total,
    // so it reads as outstanding work rather than a note count
    expect(screen.getByText('Your Notes (1 + 1 stale)')).toBeDefined();
  });

  it('omits the stale count from the header when nothing is stale', () => {
    // Given: only notes that still apply
    render(
      <NotesListModal
        review={null}
        notes={[createLineNote()]}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // Then: the header stays a plain count
    expect(screen.getByText('Your Notes (1)')).toBeDefined();
  });

  it('opens as a modal dialog named by its header, focusing the close button', () => {
    // Given / When
    render(
      <NotesListModal
        review={null}
        notes={[createLineNote()]}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // Then: focus starts on Close, not in the note form, so nothing is typed by accident
    const dialog = screen.getByRole('dialog', { name: 'Your Notes (1)' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('closes on Escape', () => {
    // Given
    const onClose = vi.fn();
    render(
      <NotesListModal
        review={null}
        notes={[createLineNote()]}
        onClose={onClose}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // When
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' });

    // Then
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the Copy action outside the scrollable notes area so it stays reachable', () => {
    // Given: enough notes to require the notes list to scroll on a short viewport
    const notes = Array.from({ length: 10 }, (_, index) =>
      createLineNote({ id: `note-${index}`, body: `note body ${index}` }),
    );

    // When: the modal is rendered
    render(
      <NotesListModal
        review={null}
        notes={notes}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // Then: only the notes list scrolls; the Copy action sits outside it and
    // is always visible regardless of scroll position
    const panel = screen.getByRole('dialog', { name: 'Your Notes (10)' });
    const scrollArea = screen.getByTestId('notes-modal-scroll-area');
    const copyButton = screen.getByRole('button', { name: 'Copy' });
    expect(panel.style.maxHeight).toBe('calc(100% - 60px)');
    expect(scrollArea.style.overflowY).toBe('auto');
    expect(scrollArea.contains(screen.getByText('note body 0'))).toBe(true);
    expect(scrollArea.contains(copyButton)).toBe(false);
    expect(panel.contains(copyButton)).toBe(true);
  });

  it('copies mixed notes with file notes excluding line numbers', async () => {
    // Given: a mixed notes list and a mocked clipboard
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      writable: true,
      configurable: true,
    });
    const notes = [createLineNote({ startLine: 10, endLine: 12 }), createFileNote()];
    render(
      <NotesListModal
        review={null}
        notes={notes}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // When: Copy is clicked
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    });

    // Then: the clipboard text keeps the line suffix only for line notes
    expect(writeText).toHaveBeenCalledWith(
      '> src/line.ts#L10-L12\nline note body\n\n> src/file.ts\nfile note body',
    );
  });

  describe('bulk stale deletion', () => {
    const staleNote = createFileNote({
      id: 'stale',
      body: 'stale note body',
      staleness: { kind: 'stale', reason: 'file-out-of-diff' },
    });

    function renderModal(
      overrides: Partial<ComponentProps<typeof NotesListModal>> = {},
    ): ReturnType<typeof render> {
      return render(
        <NotesListModal
          review={null}
          notes={[createLineNote(), staleNote]}
          onClose={vi.fn()}
          onDismissReviewStatus={vi.fn()}
          onDeleteNote={vi.fn()}
          onDeleteStaleNotes={vi.fn()}
          onDeleteReviewNotes={vi.fn()}
          canSelectLocation={() => true}
          onAddNote={vi.fn(async () => {})}
          onSelectLocation={vi.fn()}
          {...overrides}
        />,
      );
    }

    function bulkDeleteButton(): HTMLElement {
      return screen.getByRole('button', { name: 'Delete stale notes' });
    }

    it('offers the bulk action only while something is stale', () => {
      // Given / When: nothing is stale, so there is no stale section
      const { rerender } = renderModal({ notes: [createLineNote()] });

      // Then: the action has no notes to act on and is not shown
      expect(screen.queryByRole('button', { name: 'Delete stale notes' })).toBeNull();

      // When: a note goes stale
      rerender(
        <NotesListModal
          review={null}
          notes={[createLineNote(), staleNote]}
          onClose={vi.fn()}
          onDismissReviewStatus={vi.fn()}
          onDeleteNote={vi.fn()}
          onDeleteStaleNotes={vi.fn()}
          onDeleteReviewNotes={vi.fn()}
          canSelectLocation={() => true}
          onAddNote={vi.fn(async () => {})}
          onSelectLocation={vi.fn()}
        />,
      );

      // Then: the action appears next to the stale heading
      expect(bulkDeleteButton()).toBeDefined();
    });

    it('deletes nothing until the confirmation is accepted', () => {
      // Given: a stale note and a modal that reports bulk deletions
      const onDeleteStaleNotes = vi.fn();
      renderModal({ onDeleteStaleNotes });

      // When: the bulk action is clicked
      fireEvent.click(bulkDeleteButton());

      // Then: a confirmation asks first, naming what goes and what stays
      expect(screen.getByText('Delete 1 stale note?')).toBeDefined();
      expect(
        screen.getByText('Only stale notes without review protection will be deleted.'),
      ).toBeDefined();
      expect(onDeleteStaleNotes).not.toHaveBeenCalled();

      // When: the confirmation is dismissed
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      // Then: nothing was requested and the dialog is gone
      expect(onDeleteStaleNotes).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: 'Delete Stale Notes' })).toBeNull();
    });

    it('dismisses only the confirmation on Escape, keeping the list open', () => {
      // Given: the confirmation is open on top of the list
      const onClose = vi.fn();
      renderModal({ onClose });
      fireEvent.click(bulkDeleteButton());

      // When
      fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' });

      // Then
      expect(screen.queryByRole('dialog', { name: 'Delete Stale Notes' })).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('requests the deletion once when confirmed', () => {
      // Given: the confirmation is open
      const onDeleteStaleNotes = vi.fn();
      renderModal({ onDeleteStaleNotes });
      fireEvent.click(bulkDeleteButton());

      // When: the deletion is confirmed (the dialog's Delete, not a note's)
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Delete Stale Notes' })).getByRole('button', {
          name: 'Delete',
        }),
      );

      // Then: one request goes out and the dialog closes
      expect(onDeleteStaleNotes).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog', { name: 'Delete Stale Notes' })).toBeNull();
    });

    it('disables both deletions while a notes mutation is in flight', () => {
      // Given: a mutation started elsewhere in the page
      renderModal({ mutationDisabled: true });

      // Then: neither the per-note nor the bulk action can start a second one
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Delete stale notes' }).disabled,
      ).toBe(true);
      const perNoteDeletes = screen.getAllByRole<HTMLButtonElement>('button', { name: 'Delete' });
      expect(perNoteDeletes.every((button) => button.disabled)).toBe(true);
    });

    it('closes the confirmation when the last stale note is gone', () => {
      // Given: the confirmation is open for the only stale note
      const { rerender } = renderModal();
      fireEvent.click(bulkDeleteButton());
      expect(screen.getByText('Delete 1 stale note?')).toBeDefined();

      // When: a refetch shows that note back as live (file restored elsewhere)
      rerender(
        <NotesListModal
          review={null}
          notes={[createLineNote()]}
          onClose={vi.fn()}
          onDismissReviewStatus={vi.fn()}
          onDeleteNote={vi.fn()}
          onDeleteStaleNotes={vi.fn()}
          onDeleteReviewNotes={vi.fn()}
          canSelectLocation={() => true}
          onAddNote={vi.fn(async () => {})}
          onSelectLocation={vi.fn()}
        />,
      );

      // Then: there is nothing left to confirm, so the dialog closes
      expect(screen.queryByRole('dialog', { name: 'Delete Stale Notes' })).toBeNull();
    });

    it('counts every stale note in the confirmation', () => {
      // Given: more than one stale note
      renderModal({
        notes: [
          staleNote,
          createLineNote({
            id: 'stale-2',
            staleness: { kind: 'stale', reason: 'content-changed' },
          }),
        ],
      });

      // When: the bulk action is clicked
      fireEvent.click(bulkDeleteButton());

      // Then: the wording matches the number currently displayed
      expect(screen.getByText('Delete 2 stale notes?')).toBeDefined();
    });

    it('excludes protected stale threads from deletion and dismisses confirmation when only protected threads remain', () => {
      // Given
      const review = {
        reviewId: 'r1',
        round: 2,
        verdict: 'request_changes',
        state: 'awaiting-review',
      } as const;
      const protectedNote = {
        ...staleNote,
        id: 'protected',
        reviewId: review.reviewId,
        status: 'open',
      } as const;
      const onDeleteNote = vi.fn();
      const props = {
        review,
        onClose: vi.fn(),
        onDismissReviewStatus: vi.fn(),
        onDeleteNote,
        onDeleteStaleNotes: vi.fn(),
        onDeleteReviewNotes: vi.fn(),
        canSelectLocation: () => false,
        onAddNote: vi.fn(async () => {}),
        onSelectLocation: vi.fn(),
      };
      const { rerender } = render(<NotesListModal {...props} notes={[protectedNote, staleNote]} />);

      // When
      const [protectedDelete, deletableDelete] = screen.getAllByRole('button', { name: 'Delete' });
      fireEvent.click(protectedDelete);
      fireEvent.click(bulkDeleteButton());

      // Then
      expect(protectedDelete).toHaveProperty('disabled', true);
      expect(protectedDelete.title).toBe('Protected by the current review.');
      expect(onDeleteNote).not.toHaveBeenCalled();
      expect(deletableDelete).toHaveProperty('disabled', false);
      expect(screen.getByText('Stale (1 deletable · 1 protected)')).toBeDefined();
      expect(screen.getByText('Delete 1 stale note?')).toBeDefined();

      // When: the deletable note is removed while confirmation is open
      rerender(<NotesListModal {...props} notes={[protectedNote]} />);

      // Then
      expect(screen.getByText('Stale (0 deletable · 1 protected)')).toBeDefined();
      expect(screen.queryByRole('dialog', { name: 'Delete Stale Notes' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete stale notes' })).toBeNull();
    });
  });

  it('calls onSelectLocation with the note when its location is clicked', () => {
    // Given: a rendered modal with a line note
    const note = createLineNote({ startLine: 10, endLine: 12 });
    const onSelectLocation = vi.fn();
    render(
      <NotesListModal
        review={null}
        notes={[note]}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => true}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={onSelectLocation}
      />,
    );

    // When: the note's location is clicked
    fireEvent.click(screen.getByRole('button', { name: 'src/line.ts#L10-L12' }));

    // Then: onSelectLocation is called with the note
    expect(onSelectLocation).toHaveBeenCalledWith(note);
  });

  it('renders a location without a button when the current diff has no destination', () => {
    // Given: a file note targets a tracked file outside the current diff
    const note = createFileNote({ path: 'src/unchanged.ts' });
    render(
      <NotesListModal
        review={null}
        notes={[note]}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => false}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // When / Then: the path remains visible but is not presented as an action
    expect(screen.getByText('src/unchanged.ts')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'src/unchanged.ts' })).toBeNull();
  });

  it('shows the creation form and an empty state when there are no notes', () => {
    // Given / When: the first note has not been created yet
    render(
      <NotesListModal
        review={null}
        notes={[]}
        onClose={vi.fn()}
        onDismissReviewStatus={vi.fn()}
        onDeleteNote={vi.fn()}
        onDeleteStaleNotes={vi.fn()}
        onDeleteReviewNotes={vi.fn()}
        canSelectLocation={() => false}
        onAddNote={vi.fn(async () => {})}
        onSelectLocation={vi.fn()}
      />,
    );

    // Then: creation is available alongside an explicit empty list
    expect(screen.getByRole('form', { name: 'Add file note' })).toBeDefined();
    expect(screen.getByText('No notes yet.')).toBeDefined();
    expect(screen.getByText('Your Notes (0)')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveProperty('disabled', true);
  });
});
