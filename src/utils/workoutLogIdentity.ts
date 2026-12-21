import type { WorkoutLog } from '../types/workout';

/**
 * Canonical WorkoutLog identity.
 *
 * New records use their immutable sessionId, preventing two executions of the
 * same workout on the same date from colliding. Legacy records without a
 * sessionId retain the historical dateKey + workoutId key so XP migration
 * anchors and old backups remain compatible.
 */
export function getWorkoutLogIdentityKey(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): string {
  const sessionId =
    typeof log.sessionId === 'string' && log.sessionId.trim().length > 0
      ? log.sessionId.trim()
      : undefined;

  return sessionId
    ? `session:${log.dateKey}:${log.workoutId}:${sessionId}`
    : `legacy:${log.dateKey}:${log.workoutId}`;
}

export function areSameWorkoutLog(
  a: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>,
  b: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): boolean {
  return getWorkoutLogIdentityKey(a) === getWorkoutLogIdentityKey(b);
}

/**
 * Stable deduplication: when duplicate copies of the same session arrive from
 * local/cloud sync, prefer the record with the latest completedAt timestamp.
 * Distinct sessionIds are never collapsed.
 */
export function deduplicateWorkoutLogs<T extends WorkoutLog>(logs: readonly T[]): T[] {
  const byIdentity = new Map<string, T>();
  for (const log of logs) {
    if (!log || typeof log.dateKey !== 'string' || typeof log.workoutId !== 'string') continue;
    const key = getWorkoutLogIdentityKey(log);
    const previous = byIdentity.get(key);
    if (!previous || (log.completedAt || '').localeCompare(previous.completedAt || '') >= 0) {
      byIdentity.set(key, log);
    }
  }
  return Array.from(byIdentity.values());
}
