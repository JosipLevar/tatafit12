import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyWorkout } from '../src/types/workout';
import { resolvePlannedRunningDistanceKm } from '../src/utils/workoutMetrics';

function makeRunningWorkout(targetMeters?: number): Pick<DailyWorkout, 'type' | 'exercises'> {
  return {
    type: 'running',
    exercises: targetMeters === undefined
      ? []
      : [{ id: 'run_main_distance', targetCount: targetMeters } as DailyWorkout['exercises'][number]],
  };
}

describe('resolvePlannedRunningDistanceKm', () => {
  it('uses the effective scaled distance stored on the active workout, not the progression baseline', () => {
    const workout = makeRunningWorkout(2800);
    assert.equal(resolvePlannedRunningDistanceKm(workout, 2.3), 2.8);
  });

  it('uses the progression fallback only when the running workout has no structured distance target', () => {
    assert.equal(resolvePlannedRunningDistanceKm(makeRunningWorkout(), 2.3), 2.3);
  });

  it('does not resolve a running distance for non-running workouts', () => {
    const workout = {
      type: 'walking_challenge',
      exercises: [{ id: 'run_main_distance', targetCount: 2800 }],
    } as unknown as Pick<DailyWorkout, 'type' | 'exercises'>;
    assert.equal(resolvePlannedRunningDistanceKm(workout, 2.3), undefined);
  });

  it('rejects invalid targets and invalid fallbacks', () => {
    assert.equal(resolvePlannedRunningDistanceKm(makeRunningWorkout(0), 0), undefined);
    assert.equal(resolvePlannedRunningDistanceKm(makeRunningWorkout(-100), -2), undefined);
  });
});
