import { describe, expect, it } from 'vitest';
import { createReviewStatusDismissals } from './reviewStatusDismissals';

describe('createReviewStatusDismissals', () => {
  it('restores a dismissal from storage only for the same repository and review', () => {
    // Given: the first instance uses shared browser storage
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    const original = createReviewStatusDismissals(() => storage);

    // When: the user dismisses a review and the page reloads
    original.add('repo-1', 'review-1');
    const reloaded = createReviewStatusDismissals(() => storage);

    // Then: the preference applies only to that repository and review
    expect(reloaded.has('repo-1', 'review-1')).toBe(true);
    expect(reloaded.has('repo-2', 'review-1')).toBe(false);
    expect(reloaded.has('repo-1', 'review-2')).toBe(false);
  });

  const unavailable = (): never => {
    throw new Error('Storage unavailable');
  };

  it.each([
    ['storage access', unavailable],
    ['storage methods', () => ({ getItem: unavailable, setItem: unavailable })],
  ])('keeps dismissals in memory when %s throws', (_scenario, getStorage) => {
    // Given: browser storage cannot be used
    const dismissals = createReviewStatusDismissals(getStorage);
    expect(dismissals.has('repo-1', 'review-1')).toBe(false);

    // When: the user dismisses the review
    dismissals.add('repo-1', 'review-1');

    // Then: the dismissal still applies in this instance
    expect(dismissals.has('repo-1', 'review-1')).toBe(true);
    expect(dismissals.has('repo-1', 'review-2')).toBe(false);
  });
});
