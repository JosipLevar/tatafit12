import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyReadiness, WorkoutLog } from '../src/types/workout';
import { getDefaultProgression } from '../src/utils/storage';
import type { TodayState } from '../src/utils/storage';
import { mergeCloudAndLocalData } from '../src/utils/cloudSync';
import { getDailyActivityStatus, getMovableMainSlotLog } from '../src/utils/dailyActivityStatus';
import { generateWorkoutForDate } from '../src/utils/dailyWorkoutGenerator';
import { computeXpReconciliation } from '../src/utils/xpEngine';
import { getCanonicalWorkoutLogIdentity } from '../src/utils/workoutLogSanitizer';
import { computeWeeklyReview } from '../src/utils/weeklyReviewEngine';
import {
  calculateDeterministicReadinessAnalysis,
  deriveReadinessFormValues,
} from '../src/components/ReadinessModal';
import { getZagrebDateString, getZagrebYesterdayDateString } from '../src/utils/dateUtils';

const TODAY = getZagrebDateString();
const YESTERDAY = getZagrebYesterdayDateString(TODAY);

function makeProgression() {
  return {
    ...getDefaultProgression('joza'),
    xp: 0,
    xpBaseline: 0,
    xpLedger: {},
    xpLegacyLogKeys: [],
    xpLegacyCutoffDate: '2026-01-01',
    xpMigratedAt: '2026-01-01T00:00:00.000Z',
    totalWorkoutsCompleted: 0,
  };
}

function makeTodayState(): TodayState {
  return {
    dateKey: TODAY,
    workoutId: null,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    warmupCompleted: false,
  };
}

function makeRunningLog(
  sessionId: string,
  completedAt: string,
  actualDistanceKm: number
): WorkoutLog {
  return {
    sessionId,
    dateKey: TODAY,
    workoutId: 'running_progression_same_day',
    title: 'Trčanje – progresija',
    type: 'running',
    status: 'completed',
    completedAt,
    durationMinutes: 20,
    userNotes: '',
    completedExerciseIds: [],
    metrics: {
      plannedDistanceKm: 2.8,
      actualDistanceKm,
      actualDurationSec: 1200,
    },
  };
}

describe('P2 – Integracijski tokovi aplikacije', () => {
  it('povezuje cloud/local merge, višestruke sesije, dnevni status, povijest, XP i Weekly Review', () => {
    const morning = makeRunningLog(
      'session_morning_1',
      `${TODAY}T08:00:00.000Z`,
      2.8
    );
    const evening = makeRunningLog(
      'session_evening_2',
      `${TODAY}T18:00:00.000Z`,
      3.1
    );
    const progression = makeProgression();
    const todayState = makeTodayState();

    // Simulate each session arriving from both local and cloud snapshots.
    const merged = mergeCloudAndLocalData(
      progression,
      [morning, evening],
      todayState,
      progression,
      [{ ...morning }, { ...evening }],
      todayState,
      { asOfDateKey: TODAY }
    );

    assert.equal(merged.workoutLogs.length, 2);
    assert.deepEqual(
      new Set(merged.workoutLogs.map(getCanonicalWorkoutLogIdentity)),
      new Set([
        getCanonicalWorkoutLogIdentity(morning),
        getCanonicalWorkoutLogIdentity(evening),
      ])
    );

    // Storage order must not affect the daily primary log or historical workout.
    const forwardStatus = getDailyActivityStatus(merged.workoutLogs, TODAY);
    const reverseStatus = getDailyActivityStatus([...merged.workoutLogs].reverse(), TODAY);
    assert.equal(forwardStatus.status, 'completed_training');
    assert.equal(
      getCanonicalWorkoutLogIdentity(forwardStatus.primaryLog!),
      getCanonicalWorkoutLogIdentity(reverseStatus.primaryLog!)
    );
    assert.equal(forwardStatus.primaryLog?.sessionId, 'session_evening_2');
    assert.equal(getMovableMainSlotLog(merged.workoutLogs, TODAY)?.sessionId, 'session_evening_2');
    assert.equal(getMovableMainSlotLog([...merged.workoutLogs].reverse(), TODAY)?.sessionId, 'session_evening_2');

    const historicalWorkout = generateWorkoutForDate(
      TODAY,
      TODAY,
      progression,
      merged.workoutLogs
    );
    assert.equal(historicalWorkout.id, forwardStatus.primaryLog?.workoutId);
    assert.equal(historicalWorkout.title, forwardStatus.primaryLog?.title);

    const xp = computeXpReconciliation(progression, merged.workoutLogs);
    assert.equal(
      xp.breakdown.filter(event => event.kind === 'activity').length,
      2
    );

    const weekly = computeWeeklyReview(progression, merged.workoutLogs, TODAY);
    assert.equal(weekly.activity.current.confirmedActivities, 2);
  });

  it('ne prenosi readiness procjenu na novi datum i deterministički izračunava zaštitnu zonu', () => {
    const yesterdayReadiness: DailyReadiness = {
      dateKey: YESTERDAY,
      timestamp: `${YESTERDAY}T10:00:00.000Z`,
      sleepQuality: 'good',
      sleepHours24h: 8,
      energyLevel: 'good',
      jointOrSpinePain: 'none',
      muscleSoreness: 'none',
      level: 'green',
      recommendedMode: 'standard',
      recommendedSplit: false,
      recommendationReason: 'Prethodni dan.',
      isVolumeReduced: false,
      volumeReductionPercentage: 0,
    };

    const nextDayDraft = deriveReadinessFormValues(yesterdayReadiness, TODAY);
    assert.equal(nextDayDraft.sleepBucketId, '4_5to6');
    assert.equal(nextDayDraft.energy, 'average');
    assert.equal(nextDayDraft.jointPain, 'none');
    assert.equal(nextDayDraft.muscleSoreness, 'none');

    const analysis = calculateDeterministicReadinessAnalysis({
      sleepBucketId: 'over7_5',
      energyLevel: 'good',
      jointOrSpinePain: 'moderate',
      muscleSoreness: 'none',
      isHealthProfile: true,
    });
    assert.equal(analysis.level, 'red');
    assert.equal(analysis.isVolumeReduced, true);
    assert.equal(analysis.recommendedMode, 'micro');
  });
});
