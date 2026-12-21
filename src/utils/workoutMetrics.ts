import type { DailyWorkout } from '../types/workout';

/**
 * Resolve the planned distance from the exact workout shown to the user.
 *
 * The generated running workout stores its effective, benchmark-scaled target
 * in the run_main_distance exercise (meters). Progression.runningDistanceKm is
 * only the baseline input and can differ after cross-discipline scaling.
 */
export function resolvePlannedRunningDistanceKm(
  workout: Pick<DailyWorkout, 'type' | 'exercises'>,
  fallbackKm?: number
): number | undefined {
  if (workout.type !== 'running') return undefined;

  const distanceExercise = workout.exercises.find(exercise => exercise.id === 'run_main_distance');
  const targetMeters = distanceExercise?.targetCount;

  if (
    typeof targetMeters === 'number' &&
    Number.isFinite(targetMeters) &&
    targetMeters > 0 &&
    targetMeters <= 100_000
  ) {
    return Math.round((targetMeters / 1000) * 100) / 100;
  }

  if (
    typeof fallbackKm === 'number' &&
    Number.isFinite(fallbackKm) &&
    fallbackKm > 0 &&
    fallbackKm <= 100
  ) {
    return Math.round(fallbackKm * 100) / 100;
  }

  return undefined;
}
