import type { Note } from '../../../domain/notes/types';

export interface ReviewNoteGroup {
  reviewId: string;
  threadCount: number;
  firstCreatedAt: number;
}

export function groupNotesByReview(notes: readonly Note[]): ReviewNoteGroup[] {
  const groups = new Map<string, ReviewNoteGroup>();
  for (const { reviewId, createdAt } of notes) {
    if (reviewId === undefined) continue;
    const group = groups.get(reviewId);
    if (group) {
      group.threadCount++;
      group.firstCreatedAt = Math.min(group.firstCreatedAt, createdAt);
    } else {
      groups.set(reviewId, { reviewId, threadCount: 1, firstCreatedAt: createdAt });
    }
  }
  return [...groups.values()].sort((a, b) => b.firstCreatedAt - a.firstCreatedAt);
}

const reviewTimeFormat = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const reviewDateFormat = new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit' });

export function formatReviewStart(createdAt: number, now: Date): string {
  const startedAt = new Date(createdAt);
  const time = reviewTimeFormat.format(startedAt);
  return startedAt.toDateString() === now.toDateString()
    ? time
    : `${reviewDateFormat.format(startedAt)} ${time}`;
}
