import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BenchmarkResult, WorkoutLog } from '../src/types/workout';
import { getDefaultProgression } from '../src/utils/storage';
import { mergeCloudAndLocalData } from '../src/utils/cloudSync';
import { hydrateWorkoutLogSnapshotsWithAdapter } from '../src/utils/normalizedFirestoreCodec';
import {
  processBenchmarkCompletion,
  processRestDayLog,
  processWorkoutSkip,
} from '../src/utils/progressionEngine';
import { getCanonicalWorkoutLogIdentity } from '../src/utils/workoutLogSanitizer';
import { computeWeeklyReview } from '../src/utils/weeklyReviewEngine';

const DATE = '2026-12-20';

function makeLog(sessionId: string, overrides: Partial<WorkoutLog> = {}): WorkoutLog {
  return {
    sessionId,
    dateKey: DATE,
    workoutId: 'strength_a_shared',
    title: 'Strength A',
    type: 'strength_a',
    status: 'completed',
    completedAt: `${DATE}T${sessionId.endsWith('1') ? '08:00:00' : '18:00:00'}.000Z`,
    durationMinutes: 30,
    userNotes: '',
    completedExerciseIds: ['verified_exercise'],
    performedExercises: [{
      exerciseId: 'verified_exercise',
      name: 'Verified exercise',
      status: 'completed',
    }],
    difficultyFeedback: 'just_right',
    painRating: 1,
    modeUsed: 'standard',
    ...overrides,
  };
}

function makeTodayState() {
  return {
    dateKey: DATE,
    workoutId: 'strength_a_shared',
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
  };
}

describe('C6.4 statistics consistency and event idempotency', () => {
  it('keeps distinct same-day sessions with the same workoutId during local/cloud merge', () => {
    const morning = makeLog('session_morning_1');
    const evening = makeLog('session_evening_2');
    const progression = {
      ...getDefaultProgression('joza'),
      totalWorkoutsCompleted: 0,
    };

    const merged = mergeCloudAndLocalData(
      progression,
      [morning, evening],
      makeTodayState(),
      progression,
      [{ ...morning }, { ...evening }],
      makeTodayState(),
      { asOfDateKey: DATE }
    );

    assert.equal(merged.workoutLogs.length, 2);
    assert.deepEqual(
      new Set(merged.workoutLogs.map(getCanonicalWorkoutLogIdentity)),
      new Set([
        getCanonicalWorkoutLogIdentity(morning),
        getCanonicalWorkoutLogIdentity(evening),
      ])
    );
    assert.equal(merged.progression.totalWorkoutsCompleted, 2);
  });

  it('keeps distinct same-day cloud sessions during normalized-log hydration', async () => {
    const morning = makeLog('session_morning_1');
    const evening = makeLog('session_evening_2');
    const snapshots = [morning, evening].map(log => ({
      id: `${log.dateKey}__sid__${log.sessionId}`,
      data: {
        sessionId: log.sessionId,
        dateKey: log.dateKey,
        workoutId: log.workoutId,
        title: log.title,
        type: log.type,
        status: log.status,
        completedAt: log.completedAt,
        durationMinutes: log.durationMinutes,
        userNotes: log.userNotes,
        completedExerciseIds: log.completedExerciseIds,
      },
    }));

    const hydrated = await hydrateWorkoutLogSnapshotsWithAdapter(
      snapshots,
      async () => ({ performedExercises: [], sets: [], painEvents: [] })
    );

    assert.equal(hydrated.completeLogs.length, 2);
    assert.equal(new Set(hydrated.completeLogs.map(getCanonicalWorkoutLogIdentity)).size, 2);
  });

  it('counts rest-day progression and streak side effects only once per canonical rest log', () => {
    const restLog: WorkoutLog = {
      sessionId: 'rest_session_2026_12_20',
      dateKey: DATE,
      workoutId: `rest_${DATE}`,
      title: 'Rest day',
      type: 'recovery_choice',
      status: 'rest_day',
      completedAt: `${DATE}T12:00:00.000Z`,
      durationMinutes: 0,
      userNotes: '',
      completedExerciseIds: [],
    };
    const initial = {
      ...getDefaultProgression('joza'),
      lastCompletedDate: '2026-12-19',
      currentStreak: 4,
      bestStreak: 4,
      streakFreezes: 1,
    };

    const first = processRestDayLog('recovery', initial, DATE, [restLog]).updatedProgression;
    const second = processRestDayLog('recovery', first, DATE, [restLog]).updatedProgression;

    assert.equal(first.restDaysCount, 1);
    assert.equal(second.restDaysCount, 1);
    assert.equal(second.currentStreak, 5);
    assert.equal(second.bestStreak, 5);
    assert.equal(second.streakFreezes, 1);
    assert.ok(second.completionEventIds?.includes(getCanonicalWorkoutLogIdentity(restLog)));
  });

  it('counts a skipped WorkoutLog and consumes a streak freeze only once', () => {
    const skipped = makeLog('skip_session_1', { status: 'skipped' });
    const identity = getCanonicalWorkoutLogIdentity(skipped);
    const initial = {
      ...getDefaultProgression('joza'),
      skippedWorkoutsCount: 0,
      currentStreak: 3,
      streakFreezes: 2,
    };

    const first = processWorkoutSkip('strength_a', initial, identity, DATE);
    const second = processWorkoutSkip('strength_a', first, identity, DATE);

    assert.equal(first.skippedWorkoutsCount, 1);
    assert.equal(second.skippedWorkoutsCount, 1);
    assert.equal(second.streakFreezes, 1);
    assert.equal(second.currentStreak, 3);
    assert.ok(second.completionEventIds?.includes(identity));
  });

  it('counts benchmark completion once even when the benchmark earns zero XP', () => {
    const benchmarkLog: WorkoutLog = {
      sessionId: 'benchmark_session_1',
      dateKey: DATE,
      workoutId: `monthly_benchmark_test_${DATE}`,
      title: 'Benchmark',
      type: 'benchmark',
      status: 'completed',
      completedAt: `${DATE}T10:00:00.000Z`,
      durationMinutes: 0,
      userNotes: '',
      completedExerciseIds: [],
      performedExercises: [],
    };
    const result: BenchmarkResult = {
      id: 'benchmark_result_1',
      dateKey: DATE,
      wallSitSeconds: 0,
      plankSeconds: 0,
      maxPushups: 0,
      upperBackHoldSeconds: 0,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'not_performed' },
        bench_plank: { quality: 'not_performed' },
        bench_max_pushups: { quality: 'not_performed' },
        bench_upper_back_hold: { quality: 'not_performed' },
      },
    };
    const initial = {
      ...getDefaultProgression('joza'),
      totalWorkoutsCompleted: 0,
      currentStreak: 2,
      streakFreezes: 1,
    };

    const first = processBenchmarkCompletion(result, benchmarkLog, initial, [benchmarkLog], DATE).updatedProgression;
    const second = processBenchmarkCompletion(result, benchmarkLog, first, [benchmarkLog], DATE).updatedProgression;

    assert.equal(first.totalWorkoutsCompleted, 1);
    assert.equal(second.totalWorkoutsCompleted, 1);
    assert.equal(second.currentStreak, first.currentStreak);
    assert.equal(second.streakFreezes, first.streakFreezes);
    assert.ok(second.completionEventIds?.includes(getCanonicalWorkoutLogIdentity(benchmarkLog)));
  });

  it('Weekly Review counts separate same-day sessions once each but ignores duplicate copies of the same session', () => {
    const morning = makeLog('session_morning_1');
    const evening = makeLog('session_evening_2');
    const progression = {
      ...getDefaultProgression('joza'),
      xpBaseline: 0,
      xp: 0,
      xpLedger: {},
      xpLegacyLogKeys: [],
      xpLegacyCutoffDate: '2026-01-01',
      xpMigratedAt: '2026-01-01T00:00:00.000Z',
    };

    const report = computeWeeklyReview(progression, [morning, evening, { ...morning }], DATE);
    assert.equal(report.activity.current.confirmedActivities, 2);
  });
});