import type { ReactElement } from 'react';
import { ConfirmActionModal } from '../confirm-action/ConfirmActionModal';

interface DeleteReviewNotesConfirmModalProps {
  threadCount: number;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteReviewNotesConfirmModal({
  threadCount,
  disabled,
  onCancel,
  onConfirm,
}: DeleteReviewNotesConfirmModalProps): ReactElement {
  return (
    <ConfirmActionModal
      title="Delete Review Notes"
      message={`Delete ${threadCount} ${threadCount === 1 ? 'note' : 'notes'} from this review?`}
      details={[
        'Live, stale, and resolved threads in this review will all be deleted.',
        'This action cannot be undone.',
      ]}
      confirmLabel="Delete"
      danger
      disabled={disabled}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
