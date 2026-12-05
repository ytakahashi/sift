import { useId, type ReactElement } from 'react';
import { isProtectedReviewThread, type ReviewSession } from '../../../domain/notes/review-session';
import type { Note } from '../../../domain/notes/types';
import { NoteActionButton } from './NoteActionButton';

interface NoteDeleteButtonProps {
  note: Pick<Note, 'reviewId'>;
  review?: ReviewSession | null;
  onClick: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}

const REVIEW_PROTECTION_REASON = 'Protected by the current review.';

export function NoteDeleteButton({
  note,
  review,
  onClick,
  disabled,
  ariaLabel,
}: NoteDeleteButtonProps): ReactElement {
  const descriptionId = useId();
  const protectedByReview = isProtectedReviewThread(note, review ?? undefined);

  const button = (
    <NoteActionButton
      label="Delete"
      onClick={onClick}
      variant="danger"
      disabled={disabled || protectedByReview}
      aria-label={ariaLabel}
      aria-describedby={protectedByReview ? descriptionId : undefined}
      title={protectedByReview ? REVIEW_PROTECTION_REASON : undefined}
    />
  );

  return protectedByReview ? (
    <span className="note-delete-protected">
      {button}
      <span id={descriptionId}>{REVIEW_PROTECTION_REASON}</span>
    </span>
  ) : (
    button
  );
}
