import type { ReactElement } from 'react';
import {
  isFinishedReview,
  type ReviewSession,
  type ReviewState,
  type ReviewVerdict,
} from '../../../domain/notes/review-session';
import {
  formatReviewStart,
  type ReviewNoteGroup,
} from '../../presentation/notes/review-note-groups';
import { NoteDeleteButton } from './NoteDeleteButton';

interface NotesReviewListProps {
  groups: ReviewNoteGroup[];
  review: ReviewSession | null;
  statusDismissed: boolean;
  mutationDisabled: boolean;
  onDismissStatus: () => void;
  onDeleteReview: (reviewId: string) => void;
}

const REVIEW_STATUS_LABELS: Record<ReviewState, string> = {
  'awaiting-response': 'Awaiting response',
  'awaiting-review': 'Awaiting review',
  approved: 'Complete',
  'needs-user': 'Needs user input',
  'peer-gone': 'Peer disconnected',
};

const REVIEW_VERDICT_LABELS: Record<ReviewVerdict, string> = {
  request_changes: 'Changes requested',
  comment: 'Comment',
  approve: 'Approved',
};

export function NotesReviewList({
  groups,
  review,
  statusDismissed,
  mutationDisabled,
  onDismissStatus,
  onDeleteReview,
}: NotesReviewListProps): ReactElement | null {
  const visibleStatus = statusDismissed ? null : review;
  if (!visibleStatus && groups.length === 0) return null;

  const now = new Date();
  const currentGroup = groups.find(({ reviewId }) => reviewId === review?.reviewId);

  const renderRow = (
    group: ReviewNoteGroup | undefined,
    status: ReviewSession | null,
  ): ReactElement => {
    const isCurrent = group === currentGroup;
    const reviewLabel = isCurrent ? 'Review' : 'Earlier review';
    const start = group ? formatReviewStart(group.firstCreatedAt, now) : undefined;
    const response = status?.lastResponse;
    return (
      <li key={group?.reviewId ?? status?.reviewId}>
        <div className="notes-review-status">
          <div>
            {status ? (
              <span role="status">
                Review · Round {status.round} · Last verdict:{' '}
                {REVIEW_VERDICT_LABELS[status.verdict]} · {REVIEW_STATUS_LABELS[status.state]}
              </span>
            ) : (
              <span>
                {reviewLabel} · {start}
              </span>
            )}
            {group && (
              <span className="notes-review-thread-count">
                {' · '}
                {group.threadCount} {group.threadCount === 1 ? 'thread' : 'threads'}
              </span>
            )}
          </div>
          <div className="notes-review-actions">
            {isFinishedReview(status) && (
              <button
                className="notes-review-dismiss"
                type="button"
                aria-label="Dismiss review status"
                onClick={onDismissStatus}
              >
                Dismiss
              </button>
            )}
            {group && (
              <NoteDeleteButton
                note={group}
                review={review}
                ariaLabel={`Delete notes from ${reviewLabel.toLowerCase()} at ${start}`}
                onClick={() => onDeleteReview(group.reviewId)}
                disabled={mutationDisabled}
              />
            )}
          </div>
        </div>
        {response?.body?.trim() && (
          <div className="notes-review-response">
            <h2 className="notes-review-response-heading">Response · Round {response.round}</h2>
            <p className="notes-review-response-body">{response.body}</p>
          </div>
        )}
      </li>
    );
  };

  return (
    <ul className="notes-review-list" role="list" aria-label="Reviews">
      {(currentGroup || visibleStatus) && renderRow(currentGroup, visibleStatus)}
      {groups.filter((group) => group !== currentGroup).map((group) => renderRow(group, null))}
    </ul>
  );
}
