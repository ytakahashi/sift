import type { RepositoryId } from '../../../domain/repository/repository';
import type { ReviewStatusDismissals } from '../../application/ports';

function storageKey(repoId: RepositoryId, reviewId: string): string {
  return `sift:dismissed-review:${encodeURIComponent(repoId)}:${reviewId}`;
}

export function createReviewStatusDismissals(
  getStorage: () => Pick<Storage, 'getItem' | 'setItem'>,
): ReviewStatusDismissals {
  const dismissed = new Set<string>();

  return {
    has(repoId, reviewId) {
      const key = storageKey(repoId, reviewId);
      if (dismissed.has(key)) return true;
      try {
        return getStorage().getItem(key) === '1';
      } catch (_error: unknown) {
        return false;
      }
    },
    add(repoId, reviewId) {
      const key = storageKey(repoId, reviewId);
      dismissed.add(key);
      try {
        getStorage().setItem(key, '1');
      } catch (_error: unknown) {
        // Keep the dismissal in memory when browser storage is unavailable.
      }
    },
  };
}
