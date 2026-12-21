import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BenchmarkResult,
  BenchmarkStopReason,
  BenchmarkTestQuality,
  DailyReadiness,
  ExercisePainEvent,
  PushupRegressionCalibration,
  UserProgression,
  WorkoutLog,
} from '../src/types/workout';
import {
  areAllBenchmarkTestsValid,
  BENCHMARK_TEST_IDS,
  buildBenchmarkComparison,
  computeBenchmarkScaling,
  computePushupChallengePlan,
  countUsableBenchmarkTests,
  countValidBenchmarkTests,
  doesChallengeRecordMatchActiveVariant,
  enforceBenchmarkPushupConstraintsOnExercise,
  enforceBenchmarkPushupConstraintsOnWorkout,
  evaluatePushupRegressionCalibrationStatus,
  formatInclineCalibrationSurfaceHr,
  formatInclineLoadLabel,
  getBenchmarkForDate,
  getCanonicalPushupChallengeSessionKey,
  getEffectiveBenchmarkTestQuality,
  getLatestBenchmark,
  getPreviousBenchmarkBeforeDate,
  hasAnyAttemptedBenchmarkTest,
  hasExerciseAttributedPain,
  hasPreExistingPainOnly,
  isBenchmarkTestUsableForScaling,
  isStopReasonAllowedForValidTest,
  isValidSetRir,
  parseLegacyUnconfirmedPushupCalibration,
  preserveStoredOrLegacyPushupCalibration,
  PUSHUP_VARIANT_SIGNATURE_DEFAULT,
  PUSHUP_VARIANT_SIGNATURE_HANDLES_MID_HIGH,
  PUSHUP_VARIANT_SIGNATURE_INCLINE_UNCALIBRATED,
  PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
  resolveConfirmedTodayBenchmarkValues,
  resolveQualityWithStopReason,
  sanitizeBenchmarkHistory,
  sanitizePushupRegressionCalibration,
  STANDARD_FLOOR_LOAD_LABEL,
  validatePushupRegressionCalibration,
} from '../src/utils/benchmarkProgression';
import { getAdaptiveDailyPlan } from '../src/utils/dailyWorkoutGenerator';
import {
  buildBenchmarkResultFromDraft,
  buildInitialBenchmarkDraft,
} from '../src/components/BenchmarkModal';
import {
  applyCalibrationSurfaceChange,
  canSubmitCalibrationDraft,
  canSubmitCalibrationPainSelection,
  createInitialCalibrationDraft,
  evaluateCalibrationFormSubmission,
  getCalibrationPainSelectionOnFormToggle,
  PushupCalibrationCard,
  resolveInitialCalibrationPainSelection,
} from '../src/components/PushupCalibrationCard';
import {
  BENCHMARK_WORKOUT_TEMPLATE,
  getExerciseAlternatives,
  getWorkoutDatabase,
  SPINE_HIP_RESILIENCE_EXERCISES,
} from '../src/data/workouts';
import { buildPhase3Workouts } from '../src/data/phase3Programs';
import { adaptWorkoutForOwnedEquipment } from '../src/utils/trainingQueueEngine';
import {
  applyTataModeExerciseSwap,
  buildTataModeSession,
  getTataModeSwapAlternatives,
} from '../src/utils/tataModeEngine';
import { buildBenchmarkWorkoutLog } from '../src/utils/dailyActivityStatus';
import {
  processBenchmarkCompletion,
  processWorkoutCompletion,
  recordBenchmarkResult,
} from '../src/utils/progressionEngine';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  classifySessionLogDocId,
  deserializeWorkoutLogFromFirestore,
  generateWorkoutSessionId,
  getCanonicalWorkoutLogIdentity,
  isPreviousFormatSessionDocId,
  makePreviousSessionLogDocId,
  makeSafeLogDocId,
  MAX_HISTORICAL_WORKOUT_SESSION_ID_LENGTH,
  MAX_WORKOUT_SESSION_ID_LENGTH,
  MIN_WORKOUT_SESSION_ID_LENGTH,
  parseHistoricalWorkoutSessionId,
  resolveAnyStoredWorkoutSessionId,
  sanitizeWorkoutLogForFirestore,
  sanitizeWorkoutSessionId,
} from '../src/utils/workoutLogSanitizer';
import {
  buildNormalizedWorkoutLogBundle,
  deleteWorkoutLogWithAdapter,
  getWorkoutLogKey,
  hydrateWorkoutLogSnapshotsWithAdapter,
  migratePreviousSessionWorkoutLogsWithAdapter,
  persistWorkoutLogWithAdapter,
  reassembleWorkoutLogFromSubcollections,
  WorkoutLogDeletionAdapter,
  WorkoutLogMigrationAdapter,
  WorkoutLogPersistenceAdapter,
} from '../src/utils/normalizedFirestoreCodec';
import {
  mergeCloudAndLocalData,
  sanitizeProgressionForFirestore,
} from '../src/utils/cloudSync';
import {
  getDefaultProgression,
  loadProgression,
  loadWorkoutLogs,
  saveProgression,
  saveWorkoutLog,
  syncUserDataWithServer,
  TodayState,
} from '../src/utils/storage';
import { shouldUsePerSetTracker } from '../src/utils/workoutExecution';
import { buildReliableWorkoutLog } from '../src/utils/workoutLogging';

function makeValidBenchmark(
  dateKey: string,
  values: {
    wallSitSeconds?: number;
    plankSeconds?: number;
    maxPushups?: number;
    upperBackHoldSeconds?: number;
  },
  overrides: Partial<BenchmarkResult> = {}
): BenchmarkResult {
  return {
    id: `bench_${dateKey}`,
    dateKey,
    wallSitSeconds: values.wallSitSeconds ?? 60,
    plankSeconds: values.plankSeconds ?? 90,
    maxPushups: values.maxPushups ?? 20,
    upperBackHoldSeconds: values.upperBackHoldSeconds ?? 45,
    notes: '',
    testAssessments: {
      bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
      bench_plank: { quality: 'valid', stopReason: 'technical_limit' },
      bench_max_pushups: { quality: 'valid', stopReason: 'technical_limit' },
      bench_upper_back_hold: { quality: 'valid', stopReason: 'technical_limit' },
    },
    ...overrides,
  };
}

function makeBaseProgression(overrides: Partial<UserProgression> = {}): UserProgression {
  const def = getDefaultProgression('joza');
  return {
    ...def,
    xp: 0,
    xpBaseline: 0,
    xpLedger: {},
    xpLegacyLogKeys: [],
    xpMigratedAt: '2026-01-01T00:00:00.000Z',
    totalWorkoutsCompleted: 0,
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: null,
    unlockedBadges: [],
    benchmarkHistory: [],
    ...overrides,
  };
}

function makeScalingProgression(benchmarkHistory: BenchmarkResult[], calisthenicsLevel = 1): UserProgression {
  return makeBaseProgression({
    calisthenicsLevel,
    benchmarkHistory,
  });
}

function findExercise(prog: UserProgression, exerciseId: string, workoutType?: string) {
  const db = getWorkoutDatabase(prog);
  for (const w of db) {
    if (workoutType && w.type !== workoutType) continue;
    const ex = w.exercises.find(e => e.id === exerciseId);
    if (ex) return ex;
  }
  assert.fail(`Exercise "${exerciseId}" (workoutType=${workoutType ?? 'any'}) must exist in database`);
}

// ============================================================================
// A. MODAL & POVIJEST
// ============================================================================
describe('Benchmark 2.0 – A. Modal, inicijalno stanje i deterministička povijest', () => {
  it('novi benchmark počinje potpuno prazan (not_performed) i nikada ne kopira prethodni rezultat', () => {
    const oldResult = makeValidBenchmark('2026-11-01', {
      wallSitSeconds: 75,
      plankSeconds: 110,
      maxPushups: 28,
      upperBackHoldSeconds: 55,
    });

    const draft = buildInitialBenchmarkDraft({
      history: [oldResult],
      targetDateKey: '2026-12-18',
      confirmedTodayValues: undefined,
    });

    assert.equal(draft.existingId, null);
    assert.equal(draft.isEditingExisting, false);
    for (const testId of BENCHMARK_TEST_IDS) {
      assert.equal(draft.tests[testId].valueText, '');
      assert.equal(draft.tests[testId].quality, 'not_performed');
      assert.equal(draft.tests[testId].hasPainEvent, false);
    }

    const built = buildBenchmarkResultFromDraft(draft);
    assert.equal(built.wallSitSeconds, 0);
    assert.equal(built.plankSeconds, 0);
    assert.equal(built.maxPushups, 0);
    assert.equal(built.upperBackHoldSeconds, 0);
    assert.equal(hasAnyAttemptedBenchmarkTest(built), false);
    assert.notEqual(built.wallSitSeconds, oldResult.wallSitSeconds);
  });

  it('uređivanje postojećeg datuma učitava isključivo taj točan datum i čuva stabilan id', () => {
    const older = makeValidBenchmark(
      '2026-10-01',
      {
        wallSitSeconds: 45,
        plankSeconds: 60,
        maxPushups: 15,
        upperBackHoldSeconds: 30,
      },
      { id: 'bench_stable_oct' }
    );
    const newer = makeValidBenchmark(
      '2026-11-15',
      {
        wallSitSeconds: 70,
        plankSeconds: 100,
        maxPushups: 25,
        upperBackHoldSeconds: 50,
      },
      { id: 'bench_stable_nov' }
    );

    const exact = getBenchmarkForDate([newer, older], '2026-10-01');
    assert.ok(exact);
    assert.equal(exact.id, 'bench_stable_oct');
    assert.equal(exact.wallSitSeconds, 45);
    assert.equal(getBenchmarkForDate([newer, older], '2026-12-01'), null);

    const draft = buildInitialBenchmarkDraft({
      history: [newer, older],
      targetDateKey: '2026-10-01',
      confirmedTodayValues: { bench_wall_sit: 99 },
    });

    assert.equal(draft.existingId, 'bench_stable_oct');
    assert.equal(draft.isEditingExisting, true);
    assert.equal(draft.tests.bench_wall_sit.valueText, '45');
    assert.equal(draft.tests.bench_wall_sit.quality, 'valid');

    const rebuilt = buildBenchmarkResultFromDraft(draft);
    assert.equal(rebuilt.id, 'bench_stable_oct');
  });

  it('nesortirani benchmarkHistory vraća deterministički najnoviji, prethodni i točnu usporedbu', () => {
    const b1 = makeValidBenchmark('2026-09-01', { wallSitSeconds: 40, plankSeconds: 60, maxPushups: 12, upperBackHoldSeconds: 30 });
    const b3 = makeValidBenchmark('2026-12-01', { wallSitSeconds: 80, plankSeconds: 120, maxPushups: 28, upperBackHoldSeconds: 60 });
    const b2 = makeValidBenchmark('2026-10-15', { wallSitSeconds: 60, plankSeconds: 90, maxPushups: 20, upperBackHoldSeconds: 45 });

    const unsorted = [b2, b3, b1];
    assert.equal(getLatestBenchmark(unsorted)?.dateKey, '2026-12-01');
    assert.equal(getPreviousBenchmarkBeforeDate(unsorted, '2026-12-01')?.dateKey, '2026-10-15');
    assert.equal(getPreviousBenchmarkBeforeDate(unsorted, '2026-10-15')?.dateKey, '2026-09-01');
    assert.equal(getPreviousBenchmarkBeforeDate(unsorted, '2026-09-01'), null);

    const report = buildBenchmarkComparison(b3, unsorted);
    assert.equal(report.isFirstBenchmark, false);
    const ws = report.rows.find(t => t.testId === 'bench_wall_sit')!;
    assert.equal(ws.previousValue, 60);
    assert.equal(ws.previousDateKey, '2026-10-15');
    assert.equal(ws.delta, 20);
    assert.equal(ws.direction, 'improved');
  });

  it('retroaktivni datum nikada ne povlači današnje vrijednosti iz todayState', () => {
    const confirmedRetro = resolveConfirmedTodayBenchmarkValues({
      todayState: {
        dateKey: '2026-12-18',
        completedExerciseIds: ['bench_wall_sit', 'bench_plank'],
        exerciseReps: { bench_wall_sit: 72, bench_plank: 105 },
      },
      targetDateKey: '2026-12-10',
      currentDateStr: '2026-12-18',
    });
    assert.deepEqual(confirmedRetro, {});

    const confirmedToday = resolveConfirmedTodayBenchmarkValues({
      todayState: {
        dateKey: '2026-12-18',
        completedExerciseIds: ['bench_wall_sit'],
        exerciseReps: { bench_wall_sit: 72, bench_plank: 105, bench_max_pushups: 0 },
      },
      targetDateKey: '2026-12-18',
      currentDateStr: '2026-12-18',
    });
    assert.deepEqual(confirmedToday, { bench_wall_sit: 72 });

    const draft = buildInitialBenchmarkDraft({
      history: [],
      targetDateKey: '2026-12-18',
      confirmedTodayValues: confirmedToday,
    });
    assert.equal(draft.tests.bench_wall_sit.valueText, '72');
    assert.equal(draft.tests.bench_wall_sit.quality, 'valid');
    assert.equal(draft.tests.bench_wall_sit.pulledFromToday, true);
    assert.equal(draft.tests.bench_plank.valueText, '');
    assert.equal(draft.tests.bench_plank.quality, 'not_performed');
  });
});

// ============================================================================
// B. KVALITETA I BOL
// ============================================================================
describe('Benchmark 2.0 – B. Kvaliteta testova, bol i djelomično spremanje', () => {
  it('submaximal, pain_stopped, modified, not_performed i 0 nikada ne ulaze u skaliranje', () => {
    const partialInvalid: BenchmarkResult = {
      id: 'bench_2026-12-18',
      dateKey: '2026-12-18',
      wallSitSeconds: 90,
      plankSeconds: 120,
      maxPushups: 30,
      upperBackHoldSeconds: 0,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'submaximal', stopReason: 'voluntary_stop' },
        bench_plank: { quality: 'pain_stopped', stopReason: 'pain' },
        bench_max_pushups: { quality: 'modified', stopReason: 'other' },
        bench_upper_back_hold: { quality: 'valid', stopReason: 'technical_limit' },
      },
    };

    for (const testId of BENCHMARK_TEST_IDS) {
      assert.equal(isBenchmarkTestUsableForScaling(partialInvalid, testId), false);
    }
    assert.equal(countUsableBenchmarkTests(partialInvalid), 0);
    assert.equal(countValidBenchmarkTests(partialInvalid), 0);
    assert.equal(areAllBenchmarkTestsValid(partialInvalid), false);
  });

  it('bol before_exercise ne pripisuje se testu i ne degradira valjan test; during/after isključuje test iz skaliranja', () => {
    const result: BenchmarkResult = {
      id: 'bench_2026-12-18',
      dateKey: '2026-12-18',
      wallSitSeconds: 65,
      plankSeconds: 85,
      maxPushups: 18,
      upperBackHoldSeconds: 45,
      notes: '',
      testAssessments: {
        bench_wall_sit: {
          quality: 'valid',
          stopReason: 'technical_limit',
          painEvent: {
            location: 'lower_back_lumbar',
            side: 'midline',
            intensity: 3,
            onset: 'before_exercise',
            note: 'Blaga jutarnja ukočenost prije testa',
          },
        },
        bench_plank: {
          quality: 'valid', // even if marked valid, during_exercise pain blocks scaling
          stopReason: 'technical_limit',
          painEvent: {
            location: 'lower_back_lumbar',
            side: 'midline',
            intensity: 5,
            onset: 'during_exercise',
          },
        },
        bench_max_pushups: {
          quality: 'valid',
          stopReason: 'technical_limit',
          painEvent: {
            location: 'shoulder',
            side: 'right',
            intensity: 4,
            onset: 'after_exercise',
          },
        },
        bench_upper_back_hold: {
          quality: 'valid',
          stopReason: 'technical_limit',
        },
      },
    };

    // before_exercise: NOT attributed to exercise, test stays usable
    assert.equal(hasPreExistingPainOnly(result.testAssessments!.bench_wall_sit), true);
    assert.equal(hasExerciseAttributedPain(result.testAssessments!.bench_wall_sit), false);
    assert.equal(isBenchmarkTestUsableForScaling(result, 'bench_wall_sit'), true);

    // during_exercise & after_exercise: attributed to exercise, excluded from scaling
    assert.equal(hasExerciseAttributedPain(result.testAssessments!.bench_plank), true);
    assert.equal(isBenchmarkTestUsableForScaling(result, 'bench_plank'), false);

    assert.equal(hasExerciseAttributedPain(result.testAssessments!.bench_max_pushups), true);
    assert.equal(isBenchmarkTestUsableForScaling(result, 'bench_max_pushups'), false);

    // Check WorkoutLog projection: before_exercise must NOT project into exercise painRating, during/after MUST
    const log = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result,
      modeUsed: 'standard',
    });
    assert.equal(log.painRating, undefined);
    assert.equal(log.difficultyFeedback, undefined);

    const wsRow = log.performedExercises!.find(p => p.exerciseId === 'bench_wall_sit')!;
    assert.equal(wsRow.status, 'completed');
    assert.equal(wsRow.painEvents?.length, 1);
    assert.equal(wsRow.painEvents![0].onset, 'before_exercise');
    assert.equal(wsRow.painRating, undefined);

    const plankRow = log.performedExercises!.find(p => p.exerciseId === 'bench_plank')!;
    assert.equal(plankRow.painEvents?.length, 1);
    assert.equal(plankRow.painEvents![0].onset, 'during_exercise');
    assert.equal(typeof plankRow.painRating, 'number');
    assert.equal(plankRow.painRatingSource, 'projected_from_pain_events');

    // Absence of pain on upper_back_hold must NEVER fabricate painRating: 1
    const ubRow = log.performedExercises!.find(p => p.exerciseId === 'bench_upper_back_hold')!;
    assert.equal(ubRow.status, 'completed');
    assert.equal(ubRow.painRating, undefined);
    assert.equal(ubRow.painEvents, undefined);
  });

  it('djelomični benchmark (2/4 testa) sprema se ispravno, neodrađeni testovi ostaju unconfirmed, a 0 testova blokira spremanje', () => {
    const partial: BenchmarkResult = {
      id: 'bench_2026-12-18',
      dateKey: '2026-12-18',
      wallSitSeconds: 55,
      plankSeconds: 0,
      maxPushups: 18,
      upperBackHoldSeconds: 0,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
        bench_plank: { quality: 'not_performed' },
        bench_max_pushups: { quality: 'valid', stopReason: 'technical_limit' },
        bench_upper_back_hold: { quality: 'not_performed' },
      },
    };

    assert.equal(hasAnyAttemptedBenchmarkTest(partial), true);
    assert.equal(countValidBenchmarkTests(partial), 2);
    assert.equal(areAllBenchmarkTestsValid(partial), false);

    const log = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result: partial,
      modeUsed: 'standard',
    });
    assert.deepEqual(log.completedExerciseIds, ['bench_wall_sit', 'bench_max_pushups']);
    assert.equal(log.skippedExerciseIds, undefined);
    const plankRow = log.performedExercises!.find(p => p.exerciseId === 'bench_plank')!;
    const ubRow = log.performedExercises!.find(p => p.exerciseId === 'bench_upper_back_hold')!;
    assert.equal(plankRow.status, 'unconfirmed');
    assert.equal(ubRow.status, 'unconfirmed');

    const empty: BenchmarkResult = {
      id: 'bench_empty',
      dateKey: '2026-12-18',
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
    assert.equal(hasAnyAttemptedBenchmarkTest(empty), false);
  });
});

// ============================================================================
// C. IZVJEŠTAJ I USPOREDBA
// ============================================================================
describe('Benchmark 2.0 – C. Usporedni izvještaj, baseline, djelomični i legacy zapisi', () => {
  it('prvi benchmark jasno se označava kao baseline bez lažne delte', () => {
    const first = makeValidBenchmark('2026-11-01', {
      wallSitSeconds: 50,
      plankSeconds: 70,
      maxPushups: 15,
      upperBackHoldSeconds: 40,
    });
    const report = buildBenchmarkComparison(first, [first]);
    assert.equal(report.isFirstBenchmark, true);
    assert.equal(report.validCount, 4);
    for (const row of report.rows) {
      assert.equal(row.direction, 'baseline');
      assert.equal(row.delta, null);
      assert.equal(row.previousValue, null);
    }
  });

  it('drugi benchmark računa točnu deltu i smjer (napredak / stagnacija / pad)', () => {
    const b1 = makeValidBenchmark('2026-11-01', {
      wallSitSeconds: 50,
      plankSeconds: 80,
      maxPushups: 20,
      upperBackHoldSeconds: 40,
    });
    const b2 = makeValidBenchmark('2026-12-01', {
      wallSitSeconds: 65, // +15 improved
      plankSeconds: 80,   // 0 same
      maxPushups: 16,     // -4 declined
      upperBackHoldSeconds: 50, // +10 improved
    });

    const report = buildBenchmarkComparison(b2, [b1, b2]);
    assert.equal(report.isFirstBenchmark, false);

    const ws = report.rows.find(t => t.testId === 'bench_wall_sit')!;
    assert.equal(ws.delta, 15);
    assert.equal(ws.direction, 'improved');

    const pl = report.rows.find(t => t.testId === 'bench_plank')!;
    assert.equal(pl.delta, 0);
    assert.equal(pl.direction, 'same');

    const pu = report.rows.find(t => t.testId === 'bench_max_pushups')!;
    assert.equal(pu.delta, -4);
    assert.equal(pu.direction, 'declined');
  });

  it('djelomični noviji benchmark ne briše starije valjane testove drugih disciplina, a nevaljan test ne prikazuje lažnu usporedbu', () => {
    const b1 = makeValidBenchmark('2026-11-01', {
      wallSitSeconds: 55,
      plankSeconds: 90,
      maxPushups: 22,
      upperBackHoldSeconds: 45,
    });
    const b2: BenchmarkResult = {
      id: 'bench_2026-12-01',
      dateKey: '2026-12-01',
      wallSitSeconds: 70,
      plankSeconds: 40, // submaximal - must NOT be compared or overwrite plank scaling
      maxPushups: 0,    // not performed - must preserve b1 pushups in scaling
      upperBackHoldSeconds: 0,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
        bench_plank: { quality: 'submaximal', stopReason: 'voluntary_stop' },
        bench_max_pushups: { quality: 'not_performed' },
        bench_upper_back_hold: { quality: 'not_performed' },
      },
    };

    const report = buildBenchmarkComparison(b2, [b1, b2]);
    const ws = report.rows.find(t => t.testId === 'bench_wall_sit')!;
    assert.equal(ws.comparable, true);
    assert.equal(ws.delta, 15);
    assert.equal(ws.direction, 'improved');

    const pl = report.rows.find(t => t.testId === 'bench_plank')!;
    assert.equal(pl.comparable, false);
    assert.equal(pl.direction, 'not_comparable');
    assert.equal(pl.delta, null);
    assert.equal(pl.previousValue, 90);

    const pu = report.rows.find(t => t.testId === 'bench_max_pushups')!;
    assert.equal(pu.comparable, false);
    assert.equal(pu.currentQuality, 'not_performed');
    assert.equal(pu.previousValue, 22);

    // Independent per-test scaling preserves older valid tests for plank, pushups, upper back
    const scale = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [b1, b2],
    });
    assert.equal(scale.wallSitSource.sourceDateKey, '2026-12-01');
    assert.equal(scale.wallSitSource.rawValue, 70);
    assert.equal(scale.plankSource.sourceDateKey, '2026-11-01');
    assert.equal(scale.plankSource.rawValue, 90);
    assert.equal(scale.pushupsSource.sourceDateKey, '2026-11-01');
    assert.equal(scale.pushupsSource.rawValue, 22);
    assert.equal(scale.upperBackSource.sourceDateKey, '2026-11-01');
    assert.equal(scale.upperBackSource.rawValue, 45);
  });

  it('legacy benchmark bez testAssessments označava se kao legacy_unverified i koristi konzervativni faktor', () => {
    const legacy: BenchmarkResult = {
      id: 'bench_legacy',
      dateKey: '2026-08-01',
      wallSitSeconds: 60,
      plankSeconds: 80,
      maxPushups: 20,
      upperBackHoldSeconds: 50,
      notes: '',
    };

    assert.equal(getEffectiveBenchmarkTestQuality(legacy, 'bench_wall_sit'), 'legacy_unverified');
    const report = buildBenchmarkComparison(legacy, [legacy]);
    assert.equal(report.isLegacyCurrent, true);
    assert.equal(report.rows[0].currentQuality, 'legacy_unverified');

    const legacyScale = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [legacy] });
    const validSame = makeValidBenchmark('2026-08-01', {
      wallSitSeconds: 60,
      plankSeconds: 80,
      maxPushups: 20,
      upperBackHoldSeconds: 50,
    });
    const validScale = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [validSame] });

    // Conservative 0.9 damping on legacy_unverified produces <= valid working targets
    assert.ok(legacyScale.wallSitWorkSec <= validScale.wallSitWorkSec);
    assert.ok(legacyScale.pushWorkingReps <= validScale.pushWorkingReps);
    assert.ok(legacyScale.plankWorkSec <= validScale.plankWorkSec);
    assert.equal(legacyScale.pushupsSource.sourceQuality, 'legacy_unverified');
    assert.equal(validScale.pushupsSource.sourceQuality, 'valid');
  });
});

// ============================================================================
// D. STROGO IZRAVNO SKALIRANJE (POZITIVNI I NEGATIVNI TESTOVI)
// ============================================================================
describe('Benchmark 2.0 – D. Strogo izravno skaliranje (pozitivni i negativni testovi)', () => {
  it('promjena wallSitSeconds skalira samo wall sit vježbe, a NE mijenja squat, split squat niti glute bridge', () => {
    const low = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 20, plankSeconds: 60, maxPushups: 15, upperBackHoldSeconds: 40 }),
    ]);
    const high = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 120, plankSeconds: 60, maxPushups: 15, upperBackHoldSeconds: 40 }),
    ]);

    assert.notEqual(
      findExercise(low, 'iso_wall_sit_40').reps,
      findExercise(high, 'iso_wall_sit_40').reps
    );

    assert.notEqual(
      findExercise(low, 'emom_wallsit_minute').reps,
      findExercise(high, 'emom_wallsit_minute').reps
    );
    // Negative: EMOM box squat MUST NOT change with wallSitSeconds
    assert.equal(
      findExercise(low, 'emom_box_squat_minute').reps,
      findExercise(high, 'emom_box_squat_minute').reps
    );

    // Negative: Legs workout exercises MUST NOT change with wallSitSeconds
    for (const id of ['legs_tempo_box_squat', 'legs_split_squat_block', 'legs_marching_glute_bridge']) {
      assert.equal(
        findExercise(low, id).reps,
        findExercise(high, id).reps,
        `${id} ne smije ovisiti o wallSitSeconds`
      );
    }

    // Negative: Back Bulletproof glute bridge & adapted split squat MUST NOT change with wallSitSeconds
    for (const id of ['back_glute_bridge', 'back_adapted_split_squat']) {
      assert.equal(
        findExercise(low, id, 'back_bulletproof').reps,
        findExercise(high, id, 'back_bulletproof').reps,
        `${id} ne smije ovisiti o wallSitSeconds`
      );
    }
  });

  it('promjena plankSeconds skalira samo prednji plank (EMOM plank), a NE mijenja dead bug, side plank niti beast hold', () => {
    const low = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 20, maxPushups: 15, upperBackHoldSeconds: 40 }),
    ]);
    const high = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 180, maxPushups: 15, upperBackHoldSeconds: 40 }),
    ]);

    assert.notEqual(
      findExercise(low, 'emom_plank_taps_minute').reps,
      findExercise(high, 'emom_plank_taps_minute').reps
    );

    for (const id of ['back_dead_bug', 'back_side_plank_knees']) {
      assert.equal(
        findExercise(low, id, 'back_bulletproof').reps,
        findExercise(high, id, 'back_bulletproof').reps,
        `${id} ne smije ovisiti o plankSeconds`
      );
    }

    assert.equal(
      findExercise(low, 'af_beast_hold').reps,
      findExercise(high, 'af_beast_hold').reps
    );
  });

  it('promjena maxPushups skalira samo sklekove, a NE mijenja pike pushup (ni u workouts.ts ni u phase3Programs.ts) niti triceps dips', () => {
    const low = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 60, maxPushups: 5, upperBackHoldSeconds: 40 }),
    ]);
    const high = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 60, maxPushups: 40, upperBackHoldSeconds: 40 }),
    ]);

    assert.notEqual(
      findExercise(low, 'upper_deep_pushups_handles', 'calisthenics').reps,
      findExercise(high, 'upper_deep_pushups_handles', 'calisthenics').reps
    );
    for (const id of ['upper_pike_shoulder_pushup', 'upper_triceps_dips_couch']) {
      assert.equal(
        findExercise(low, id, 'calisthenics').reps,
        findExercise(high, id, 'calisthenics').reps,
        `${id} u workouts.ts ne smije ovisiti o maxPushups`
      );
    }

    // Phase 3 strength_b (Upper Body) must also keep pike pushup independent of maxPushups while scaling deep pushups
    assert.notEqual(
      findExercise(low, 'upper_deep_pushups_handles', 'strength_b').reps,
      findExercise(high, 'upper_deep_pushups_handles', 'strength_b').reps
    );
    assert.equal(
      findExercise(low, 'upper_pike_shoulder_pushup', 'strength_b').reps,
      findExercise(high, 'upper_pike_shoulder_pushup', 'strength_b').reps,
      'upper_pike_shoulder_pushup u phase3Programs.ts ne smije ovisiti o maxPushups'
    );

    assert.notEqual(
      findExercise(low, 'pyramid_pushups').reps,
      findExercise(high, 'pyramid_pushups').reps
    );
    for (const id of ['pyramid_triceps_dips', 'pyramid_towel_biceps']) {
      assert.equal(
        findExercise(low, id).reps,
        findExercise(high, id).reps
      );
    }
  });

  it('promjena upperBackHoldSeconds NE skalira nijednu vježbu (uključujući iso_supine_elbow_back_drive, towel biceps, towel row, chest crush, trap raise i pyramid W-T)', () => {
    const low = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 60, maxPushups: 15, upperBackHoldSeconds: 15 }),
    ]);
    const high = makeScalingProgression([
      makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 60, maxPushups: 15, upperBackHoldSeconds: 120 }),
    ]);

    for (const id of ['upper_towel_biceps_curl', 'upper_towel_pull_balance']) {
      assert.equal(
        findExercise(low, id, 'calisthenics').reps,
        findExercise(high, id, 'calisthenics').reps
      );
    }

    for (const id of ['iso_towel_row_upper_back', 'iso_yoga_block_chest_crush', 'iso_supine_elbow_back_drive']) {
      assert.equal(
        findExercise(low, id).reps,
        findExercise(high, id).reps,
        `${id} ne smije se skalirati iz Prone W-Hold testa`
      );
    }
    assert.equal(findExercise(low, 'iso_supine_elbow_back_drive').targetCount, 35);
    assert.equal(findExercise(high, 'iso_supine_elbow_back_drive').targetCount, 35);

    assert.equal(
      findExercise(low, 'back_trap_raise', 'back_bulletproof').reps,
      findExercise(high, 'back_trap_raise', 'back_bulletproof').reps
    );
    assert.equal(
      findExercise(low, 'pyramid_upper_back_wt').reps,
      findExercise(high, 'pyramid_upper_back_wt').reps
    );
  });

  it('nevaljani testovi nikada ne podižu skaliranje', () => {
    const invalidHigh: BenchmarkResult = {
      id: 'bench_invalid',
      dateKey: '2026-12-18',
      wallSitSeconds: 180,
      plankSeconds: 240,
      maxPushups: 60,
      upperBackHoldSeconds: 150,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'submaximal' },
        bench_plank: { quality: 'pain_stopped' },
        bench_max_pushups: { quality: 'modified' },
        bench_upper_back_hold: {
          quality: 'valid',
          painEvent: {
            location: 'upper_back_thoracic',
            side: 'midline',
            intensity: 4,
            onset: 'during_exercise',
          },
        },
      },
    };

    const defaultScale = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [] });
    const invalidScale = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [invalidHigh] });
    assert.equal(invalidScale.hasAnyScalingBenchmark, false);
    assert.equal(invalidScale.pushWorkingReps, defaultScale.pushWorkingReps);
    assert.equal(invalidScale.wallSitWorkSec, defaultScale.wallSitWorkSec);
    assert.equal(invalidScale.plankWorkSec, defaultScale.plankWorkSec);
    assert.equal(invalidScale.upperBackSource.sourceQuality, 'none');
    assert.equal(invalidScale.upperBackSource.scalingZone, 'none');
  });

  it('BENCHMARK_WORKOUT_TEMPLATE ima standardizirane odmore >= 180s između maksimalnih testova i ne tvrdi +75 bonus XP', () => {
    assert.equal(BENCHMARK_WORKOUT_TEMPLATE.description.includes('75'), false);
    assert.equal(BENCHMARK_WORKOUT_TEMPLATE.exercises.length, 4);
    // Tests 1..3 have >= 180s rest before the next max test; test 4 is final (0s)
    for (const ex of BENCHMARK_WORKOUT_TEMPLATE.exercises.slice(0, 3)) {
      assert.ok((ex.restSeconds ?? 0) >= 180, `${ex.id} mora imati pauzu >= 180s`);
    }
    assert.equal(BENCHMARK_WORKOUT_TEMPLATE.exercises[3].restSeconds, 0);
  });
});

// ============================================================================
// E. WORKOUTLOG, XP, PROGRESSION, PERSISTENCE & SYNC
// ============================================================================
describe('Benchmark 2.0 – E. WorkoutLog, XP, progresija, sanitizer i Firestore sync', () => {
  it('buildBenchmarkWorkoutLog ne izmišlja painRating, difficultyFeedback ni trajanje 15 min', () => {
    const result = makeValidBenchmark('2026-12-18', {
      wallSitSeconds: 60,
      plankSeconds: 90,
      maxPushups: 20,
      upperBackHoldSeconds: 45,
    });
    const log = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result,
      modeUsed: 'standard',
    });
    assert.equal(log.type, 'benchmark');
    assert.equal(log.status, 'completed');
    assert.equal(log.painRating, undefined);
    assert.equal('painRating' in log, false);
    assert.equal(log.difficultyFeedback, undefined);
    assert.equal('difficultyFeedback' in log, false);
    assert.equal(log.durationMinutes, 0);
    assert.deepEqual(log.completedExerciseIds, [...BENCHMARK_TEST_IDS]);
  });

  it('processBenchmarkCompletion dodjeljuje proporcionalni XP (4/4=120, 2/4=60), otključava badge samo na 4/4 valid i ne mijenja nevezane razine', () => {
    const initial = makeBaseProgression({
      calisthenicsLevel: 3,
      runningLevel: 4,
      backRehabCount: 7,
      animalFlowLevel: 2,
    });

    // Partial 2/4 valid -> 60 XP, NO benchmark champion badge
    const partial: BenchmarkResult = {
      id: 'bench_2026-12-18',
      dateKey: '2026-12-18',
      wallSitSeconds: 60,
      plankSeconds: 90,
      maxPushups: 0,
      upperBackHoldSeconds: 0,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
        bench_plank: { quality: 'valid', stopReason: 'technical_limit' },
        bench_max_pushups: { quality: 'not_performed' },
        bench_upper_back_hold: { quality: 'not_performed' },
      },
    };
    const partialLog = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result: partial,
      modeUsed: 'standard',
    });
    const partialLogs: WorkoutLog[] = [partialLog];
    const recordedPartial = recordBenchmarkResult(partial, initial);
    const partialOut = processBenchmarkCompletion(
      partial,
      partialLog,
      recordedPartial.updatedProgression,
      partialLogs,
      '2026-12-18'
    );
    assert.equal(partialOut.xpGained, 60);
    assert.equal(partialOut.updatedProgression.xp, 60);
    assert.equal(partialOut.updatedProgression.totalWorkoutsCompleted, 1);
    assert.equal(partialOut.updatedProgression.lastCompletedDate, '2026-12-18');
    assert.equal(partialOut.updatedProgression.currentStreak, 1);
    assert.equal(partialOut.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), false);
    // Unrelated progression levels untouched
    assert.equal(partialOut.updatedProgression.calisthenicsLevel, 3);
    assert.equal(partialOut.updatedProgression.runningLevel, 4);
    assert.equal(partialOut.updatedProgression.backRehabCount, 7);
    assert.equal(partialOut.updatedProgression.animalFlowLevel, 2);

    // Edit same date to 4/4 valid -> upgrades log in-place (no duplicate log), XP becomes 120 (delta +60), unlocks badge
    const full = makeValidBenchmark('2026-12-18', {
      wallSitSeconds: 60,
      plankSeconds: 90,
      maxPushups: 22,
      upperBackHoldSeconds: 50,
    });
    const fullLog = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result: full,
      modeUsed: 'standard',
      existingBenchmarkLog: partialLog,
    });
    const fullLogs: WorkoutLog[] = [fullLog];
    const recordedFull = recordBenchmarkResult(full, partialOut.updatedProgression);
    assert.equal(recordedFull.updatedProgression.benchmarkHistory!.length, 1);
    assert.equal(recordedFull.updatedProgression.benchmarkHistory![0].id, 'bench_2026-12-18');
    assert.equal(recordedFull.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), true);

    const fullOut = processBenchmarkCompletion(
      full,
      fullLog,
      recordedFull.updatedProgression,
      fullLogs,
      '2026-12-18'
    );
    assert.equal(fullOut.updatedProgression.xp, 120);
    assert.equal(fullOut.xpGained, 60);
    assert.equal(fullOut.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), true);

    // Re-saving identical benchmark on same date gives 0 extra XP
    const repeatOut = processBenchmarkCompletion(
      full,
      fullLog,
      fullOut.updatedProgression,
      fullLogs,
      '2026-12-18'
    );
    assert.equal(repeatOut.updatedProgression.xp, 120);
    assert.equal(repeatOut.xpGained, 0);
  });

  it('recordBenchmarkResult ne otključava badge_benchmark_champion za submaximal ili pain_stopped rezultat', () => {
    const initial = makeBaseProgression();
    const submax: BenchmarkResult = {
      id: 'bench_2026-12-18',
      dateKey: '2026-12-18',
      wallSitSeconds: 60,
      plankSeconds: 90,
      maxPushups: 20,
      upperBackHoldSeconds: 45,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'valid' },
        bench_plank: { quality: 'submaximal' },
        bench_max_pushups: { quality: 'valid' },
        bench_upper_back_hold: { quality: 'valid' },
      },
    };
    const next = recordBenchmarkResult(submax, initial);
    assert.equal(next.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), false);
  });

  it('sanitizer, normalized Firestore codec i cloudSync round-trip čuvaju izostavljeni painRating/difficultyFeedback, painEvents i testAssessments', async () => {
    const bench: BenchmarkResult = {
      id: 'bench_2026-12-18',
      dateKey: '2026-12-18',
      wallSitSeconds: 65,
      plankSeconds: 95,
      maxPushups: 14,
      upperBackHoldSeconds: 50,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
        bench_plank: { quality: 'valid', stopReason: 'technical_limit' },
        bench_max_pushups: {
          quality: 'pain_stopped',
          stopReason: 'pain',
          painEvent: {
            location: 'shoulder',
            side: 'right',
            intensity: 4,
            onset: 'during_exercise',
            note: 'Rame',
          },
        },
        bench_upper_back_hold: { quality: 'valid', stopReason: 'technical_limit' },
      },
    };

    const log = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result: bench,
      modeUsed: 'standard',
    });
    const sanitizedDoc = sanitizeWorkoutLogForFirestore(log, 'owner_1');
    assert.equal('painRating' in sanitizedDoc, false);
    assert.equal('difficultyFeedback' in sanitizedDoc, false);
    assert.equal(sanitizedDoc.durationMinutes, 0);

    const deserialized = deserializeWorkoutLogFromFirestore(sanitizedDoc);
    assert.equal(deserialized.painRating, undefined);
    assert.equal(deserialized.difficultyFeedback, undefined);

    // Normalized Firestore bundle + reconstruction + update path without undefined fields
    const bundle = buildNormalizedWorkoutLogBundle(log, 'owner_1', '2026-12-18__workout_benchmark');
    assert.equal('painRating' in bundle.parentDoc, false);
    assert.equal('difficultyFeedback' in bundle.parentDoc, false);
    assert.equal(bundle.painEvents.length, 1);
    assert.equal(bundle.painEvents[0].data.location, 'shoulder');

    const reconstructed = reassembleWorkoutLogFromSubcollections(bundle.parentDoc, {
      performedExercises: bundle.performedExercises.map(pe => pe.data as unknown as Record<string, unknown>),
      sets: bundle.sets.map(s => s.data as unknown as Record<string, unknown>),
      painEvents: bundle.painEvents.map(p => p.data as unknown as Record<string, unknown>),
    });
    assert.equal(reconstructed.painRating, undefined);
    assert.equal(reconstructed.difficultyFeedback, undefined);
    const puPe = reconstructed.performedExercises!.find(p => p.exerciseId === 'bench_max_pushups')!;
    assert.equal(puPe.painEvents?.length, 1);
    assert.equal(puPe.painEvents![0].location, 'shoulder');

    // Updating an existing legacy benchmark log strips old fake painRating & difficultyFeedback cleanly
    let savedParent: Record<string, unknown> | null = null;
    const adapter: WorkoutLogPersistenceAdapter = {
      createServerTimestamp: () => 'SERVER_TS',
      getExistingParent: async () => ({
        ownerId: 'owner_1',
        dateKey: '2026-12-18',
        workoutId: 'workout_benchmark',
        title: 'Mjesečni Benchmark Test',
        type: 'benchmark',
        status: 'completed',
        completedAt: log.completedAt,
        durationMinutes: 15,
        painRating: 1,
        difficultyFeedback: 'just_right',
        userNotes: 'Old',
        completedExerciseIds: ['bench_wall_sit'],
        detailsMode: 'normalized',
        detailsStatus: 'complete',
        createdAt: 'OLD_TS',
        updatedAt: 'OLD_TS',
      }),
      createParentDoc: async () => {},
      finalizeParentComplete: async () => {},
      createAtomicSingleBatch: async () => {},
      updateParentDoc: async (payload: Record<string, unknown>) => {
        savedParent = payload;
      },
      fetchAllExistingChildren: async () => ({
        performedExercises: { docs: [], complete: true },
        sets: { docs: [], complete: true },
        painEvents: { docs: [], complete: true },
      }),
      commitChildUpsertBatches: async () => {},
      commitChildDeleteBatches: async () => {},
    };
    await persistWorkoutLogWithAdapter({
      log,
      ownerId: 'owner_1',
      logId: '2026-12-18__workout_benchmark',
      adapter,
    });
    assert.ok(savedParent);
    assert.equal('painRating' in savedParent!, false);
    assert.equal('difficultyFeedback' in savedParent!, false);
    assert.equal(Object.values(savedParent!).includes(undefined), false);

    // Profile Firestore sanitization & local/cloud merge preserves testAssessments & deterministic order
    const prog = makeBaseProgression({
      benchmarkHistory: [bench, makeValidBenchmark('2026-10-01', { wallSitSeconds: 45 })],
    });
    const sanitizedProfile = sanitizeProgressionForFirestore(prog);
    const syncedHistory = sanitizedProfile.benchmarkHistory as BenchmarkResult[];
    assert.equal(syncedHistory.length, 2);
    assert.equal(syncedHistory[0].dateKey, '2026-10-01');
    assert.equal(syncedHistory[1].dateKey, '2026-12-18');
    assert.equal(syncedHistory[1].testAssessments?.bench_max_pushups?.painEvent?.location, 'shoulder');

    const emptyToday: TodayState = {
      dateKey: '2026-12-18',
      workoutId: 'workout_benchmark',
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseReplacements: {},
      customWorkoutSwap: null,
      customAiWorkout: null,
      warmupCompleted: false,
    };
    const merged = mergeCloudAndLocalData(
      prog,
      [log],
      emptyToday,
      makeBaseProgression({
        benchmarkHistory: sanitizeBenchmarkHistory([makeValidBenchmark('2026-09-01', { wallSitSeconds: 35 })]),
      }),
      [],
      null,
      { asOfDateKey: '2026-12-18' }
    );
    assert.deepEqual(
      merged.progression.benchmarkHistory!.map((b: BenchmarkResult) => b.dateKey),
      ['2026-09-01', '2026-10-01', '2026-12-18']
    );
    assert.equal(
      merged.progression.benchmarkHistory![2].testAssessments?.bench_max_pushups?.painEvent?.intensity,
      4
    );
  });
});

// ============================================================================
// F. DONJE GRANICE, ZONE SKALIRANJA (LOW / MID / HIGH) I MONOTONOST
// ============================================================================
describe('Benchmark 2.0 – F. Donje granice, zone skaliranja (low / mid / high) i monotonost', () => {
  it('niska zona sklekova (1–4 povišeni / 5–10 pod) nikad ne propisuje duboke sklekove na ručkama ni maksimalne 1RM pokušaje na podu', () => {
    // 1–4: low_incline (bez kalibracije -> privremeni povišeni ciljevi, ne podni 1RM pokušaji)
    for (const maxPushups of [1, 2, 3, 4]) {
      const bench = makeValidBenchmark('2026-12-10', {
        wallSitSeconds: 60,
        plankSeconds: 60,
        maxPushups,
        upperBackHoldSeconds: 40,
      });
      const scale = computeBenchmarkScaling({ calisthenicsLevel: 2, benchmarkHistory: [bench] });
      assert.equal(scale.pushupsSource.scalingZone, 'low');
      assert.equal(scale.pushupSubZone, 'low_incline');
      assert.equal(scale.pushupRegressionStatus, 'uncalibrated');
      assert.equal(scale.pushWorkingReps, 8);
      assert.equal(scale.strengthCPushReps, 6);
      assert.equal(scale.emomPushReps, 5);
      assert.equal(scale.pyramidPeak, 3);
      assert.equal(scale.pushupChallengePlan.mode, 'calibration_temporary');
      assert.equal(scale.pushupChallengePlan.isConfirmedNormalChallenge, false);
      assert.equal(scale.pushupChallengePlan.sets, 3);
      assert.equal(scale.pushupChallengePlan.repsPerSet, 5);
      assert.equal(scale.pushupChallengeDailyTarget, 15);

      const prog = makeScalingProgression([bench], 2);
      const calPush = findExercise(prog, 'upper_deep_pushups_handles', 'calisthenics');
      const strBPush = findExercise(prog, 'upper_deep_pushups_handles', 'strength_b');
      const strCPush = findExercise(prog, 'upper_deep_pushups_handles', 'strength_c');
      const emomPush = findExercise(prog, 'emom_pushups_minute', 'emom');
      const challengePush = findExercise(prog, 'chal_pushups', 'challenge');

      assert.equal(calPush.targetCount, 8);
      assert.equal(strBPush.targetCount, 8);
      assert.equal(strCPush.targetCount, 6);
      assert.equal(emomPush.targetCount, 5);
      assert.equal(challengePush.targetCount, 15);
      assert.equal(challengePush.sets, 3);
      assert.ok(strBPush.name.toLowerCase().includes('povišeni'));
      assert.ok(challengePush.name.toLowerCase().includes('povišeni'));
    }

    // 5–10: low_floor (standardni sklekovi na podu, strogo submaksimalni < max, bez ručki)
    for (const maxPushups of [5, 6, 8, 10]) {
      const bench = makeValidBenchmark('2026-12-10', {
        wallSitSeconds: 60,
        plankSeconds: 60,
        maxPushups,
        upperBackHoldSeconds: 40,
      });
      const scale = computeBenchmarkScaling({ calisthenicsLevel: 2, benchmarkHistory: [bench] });
      assert.equal(scale.pushupsSource.scalingZone, 'low');
      assert.equal(scale.pushupSubZone, 'low_floor');
      assert.equal(scale.pushupRegressionStatus, 'not_applicable');
      assert.ok(scale.pushWorkingReps >= 3 && scale.pushWorkingReps < maxPushups);
      assert.ok(scale.strengthCPushReps >= 2 && scale.strengthCPushReps < maxPushups);
      assert.ok(scale.emomPushReps >= 2 && scale.emomPushReps <= scale.pushWorkingReps);
      assert.ok(scale.pyramidPeak >= 2 && scale.pyramidPeak < maxPushups);
      assert.equal(
        scale.pushupChallengePlan.sets * scale.pushupChallengePlan.repsPerSet,
        scale.pushupChallengeDailyTarget
      );

      const prog = makeScalingProgression([bench], 2);
      const calPush = findExercise(prog, 'upper_deep_pushups_handles', 'calisthenics');
      const strBPush = findExercise(prog, 'upper_deep_pushups_handles', 'strength_b');
      const strCPush = findExercise(prog, 'upper_deep_pushups_handles', 'strength_c');
      const emomPush = findExercise(prog, 'emom_pushups_minute', 'emom');
      const challengePush = findExercise(prog, 'chal_pushups', 'challenge');

      assert.ok((calPush.targetCount ?? 0) < maxPushups);
      assert.ok((strBPush.targetCount ?? 0) < maxPushups);
      assert.ok((strCPush.targetCount ?? 0) < maxPushups);
      assert.ok((emomPush.targetCount ?? 0) < maxPushups);
      assert.equal(challengePush.targetCount, scale.pushupChallengeDailyTarget);
      assert.equal(challengePush.sets, scale.pushupChallengePlan.sets);
      assert.ok(strBPush.name.toLowerCase().includes('podu'));
      assert.equal(strBPush.name.toLowerCase().includes('ručkama'), false);
    }
  });

  it('ekstremno niski valjani Wall Sit i Plank (1s, 5s, 10s, 14s, 20s, 40s) nikada ne skaču na 30s niti iznad izmjerenog rezultata', () => {
    for (const sec of [1, 5, 10, 14, 15, 20, 30, 40]) {
      const bench = makeValidBenchmark('2026-12-10', {
        wallSitSeconds: sec,
        plankSeconds: sec,
        maxPushups: 15,
        upperBackHoldSeconds: 30,
      });
      const scale = computeBenchmarkScaling({ calisthenicsLevel: 2, benchmarkHistory: [bench] });
      assert.equal(scale.wallSitSource.scalingZone, 'low');
      assert.equal(scale.plankSource.scalingZone, 'low');
      assert.ok(scale.wallSitWorkSec >= 1 && scale.wallSitWorkSec <= sec);
      assert.ok(scale.emomWallSitSec >= 1 && scale.emomWallSitSec <= scale.wallSitWorkSec);
      assert.ok(scale.plankWorkSec >= 1 && scale.plankWorkSec <= sec);
      assert.ok(scale.emomPlankWorkSec >= 1 && scale.emomPlankWorkSec <= scale.plankWorkSec);

      const prog = makeScalingProgression([bench], 2);
      const isoWs = findExercise(prog, 'iso_wall_sit_40', 'isometrics');
      const emomWs = findExercise(prog, 'emom_wallsit_minute', 'emom');
      const emomPl = findExercise(prog, 'emom_plank_taps_minute', 'emom');

      assert.equal(isoWs.targetCount, scale.wallSitWorkSec);
      assert.ok((isoWs.targetCount ?? 0) <= sec);
      assert.equal(emomWs.targetCount, scale.emomWallSitSec);
      assert.ok((emomWs.targetCount ?? 0) <= sec);
      assert.equal(emomPl.targetCount, scale.emomPlankWorkSec);
      assert.ok((emomPl.targetCount ?? 0) <= sec);
    }

    // Specifičan slučaj iz pregleda: Wall Sit 10s i Plank 10s ne smiju dati 30s
    const tenSecScale = computeBenchmarkScaling({
      calisthenicsLevel: 2,
      benchmarkHistory: [makeValidBenchmark('2026-12-10', { wallSitSeconds: 10, plankSeconds: 10 })],
    });
    assert.equal(tenSecScale.wallSitWorkSec, 7);
    assert.equal(tenSecScale.emomWallSitSec, 6);
    assert.equal(tenSecScale.plankWorkSec, 7);
    assert.equal(tenSecScale.emomPlankWorkSec, 6);
  });

  it('granice zona (low -> mid -> high) i potpuna monotonost kroz cijeli raspon za sve 3 skalirane discipline', () => {
    // Pushups boundaries: 10 (low) -> 11 (mid), 29 (mid) -> 30 (high)
    const pu10 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 10 })] });
    const pu11 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 11 })] });
    const pu29 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 29 })] });
    const pu30 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 30 })] });
    const pu80 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 80 })] });

    assert.equal(pu10.pushupsSource.scalingZone, 'low');
    assert.equal(pu11.pushupsSource.scalingZone, 'mid');
    assert.equal(pu29.pushupsSource.scalingZone, 'mid');
    assert.equal(pu30.pushupsSource.scalingZone, 'high');
    assert.equal(pu80.pushupsSource.scalingZone, 'high');
    assert.equal(pu80.pushWorkingReps, 22);
    assert.equal(pu80.emomPushReps, 16);
    assert.equal(pu80.pyramidPeak, 8);
    assert.equal(pu80.pushupChallengeDailyTarget, 150);

    // Wall Sit boundaries: 40 (low) -> 41 (mid), 120 (mid) -> 121 (high)
    const ws40 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { wallSitSeconds: 40 })] });
    const ws41 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { wallSitSeconds: 41 })] });
    const ws120 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { wallSitSeconds: 120 })] });
    const ws121 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { wallSitSeconds: 121 })] });
    assert.equal(ws40.wallSitSource.scalingZone, 'low');
    assert.equal(ws41.wallSitSource.scalingZone, 'mid');
    assert.equal(ws120.wallSitSource.scalingZone, 'mid');
    assert.equal(ws121.wallSitSource.scalingZone, 'high');
    assert.equal(ws121.wallSitWorkSec, 90);
    assert.equal(ws121.emomWallSitSec, 45);

    // Plank boundaries: 40 (low) -> 41 (mid), 115 (mid) -> 116 (high)
    const pl40 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { plankSeconds: 40 })] });
    const pl41 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { plankSeconds: 41 })] });
    const pl115 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { plankSeconds: 115 })] });
    const pl116 = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { plankSeconds: 116 })] });
    assert.equal(pl40.plankSource.scalingZone, 'low');
    assert.equal(pl41.plankSource.scalingZone, 'mid');
    assert.equal(pl115.plankSource.scalingZone, 'mid');
    assert.equal(pl116.plankSource.scalingZone, 'high');
    assert.equal(pl116.plankWorkSec, 80);
    assert.equal(pl116.emomPlankWorkSec, 45);

    // Full monotonicity sweep for standard floor -> mid -> high (5..70)
    // (1..4 je povišena regresija s individualnom kalibracijom, pa nije usporediva s podnim brojem ponavljanja)
    let prevPush = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 5 })] });
    assert.equal(prevPush.pushupSubZone, 'low_floor');
    assert.ok(prevPush.pushWorkingReps < 5);
    for (let v = 6; v <= 70; v++) {
      const cur = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: v })] });
      assert.ok(cur.pushWorkingReps >= prevPush.pushWorkingReps, `pushWorkingReps pad na ${v}`);
      assert.ok(cur.emomPushReps >= prevPush.emomPushReps, `emomPushReps pad na ${v}`);
      assert.ok(cur.pyramidPeak >= prevPush.pyramidPeak, `pyramidPeak pad na ${v}`);
      assert.ok(cur.pushupChallengeDailyTarget >= prevPush.pushupChallengeDailyTarget, `challenge pad na ${v}`);
      assert.ok(cur.pushWorkingReps < v, `pushWorkingReps >= ${v}`);
      prevPush = cur;
    }

    // Full monotonicity sweep: wall sit & plank 1..180
    let prevIso = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { wallSitSeconds: 1, plankSeconds: 1 })] });
    for (let s = 2; s <= 180; s++) {
      const cur = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { wallSitSeconds: s, plankSeconds: s })] });
      assert.ok(cur.wallSitWorkSec >= prevIso.wallSitWorkSec, `wallSitWorkSec pad na ${s}s`);
      assert.ok(cur.emomWallSitSec >= prevIso.emomWallSitSec, `emomWallSitSec pad na ${s}s`);
      assert.ok(cur.plankWorkSec >= prevIso.plankWorkSec, `plankWorkSec pad na ${s}s`);
      assert.ok(cur.emomPlankWorkSec >= prevIso.emomPlankWorkSec, `emomPlankWorkSec pad na ${s}s`);
      assert.ok(cur.wallSitWorkSec <= s, `wallSitWorkSec > ${s}s`);
      assert.ok(cur.plankWorkSec <= s, `plankWorkSec > ${s}s`);
      prevIso = cur;
    }
  });

  it('niski legacy rezultat bez testAssessments primjenjuje 0.9 konzervativni faktor i ispravno ulazi u low_incline za sklekove ≤ 4', () => {
    const lowLegacy: BenchmarkResult = {
      id: 'bench_low_legacy',
      dateKey: '2026-07-01',
      wallSitSeconds: 10,
      plankSeconds: 10,
      maxPushups: 2,
      upperBackHoldSeconds: 10,
      notes: '',
    };
    const scale = computeBenchmarkScaling({ calisthenicsLevel: 2, benchmarkHistory: [lowLegacy] });
    assert.equal(scale.pushupsSource.sourceQuality, 'legacy_unverified');
    assert.equal(scale.wallSitSource.sourceQuality, 'legacy_unverified');
    assert.equal(scale.plankSource.sourceQuality, 'legacy_unverified');
    assert.equal(scale.pushupSubZone, 'low_incline');
    assert.equal(scale.pushupRegressionStatus, 'uncalibrated');
    assert.equal(scale.pushWorkingReps, 8);
    assert.ok(scale.wallSitWorkSec <= 9);
    assert.ok(scale.plankWorkSec <= 9);
  });
});

// ============================================================================
// G. STROGA VALIDACIJA KOMBINACIJA quality × stopReason
// ============================================================================
describe('Benchmark 2.0 – G. Validacija svih kombinacija quality i stopReason', () => {
  it('dopuštene i nedopuštene stopReason vrijednosti uz quality === valid', () => {
    assert.equal(isStopReasonAllowedForValidTest(undefined), true);
    assert.equal(isStopReasonAllowedForValidTest('technical_limit'), true);
    assert.equal(isStopReasonAllowedForValidTest('voluntary_stop'), false);
    assert.equal(isStopReasonAllowedForValidTest('setup_problem'), false);
    assert.equal(isStopReasonAllowedForValidTest('pain'), false);
    assert.equal(isStopReasonAllowedForValidTest('other'), false);

    assert.equal(resolveQualityWithStopReason('valid', undefined), 'valid');
    assert.equal(resolveQualityWithStopReason('valid', 'technical_limit'), 'valid');
    assert.equal(resolveQualityWithStopReason('valid', 'voluntary_stop'), 'submaximal');
    assert.equal(resolveQualityWithStopReason('valid', 'setup_problem'), 'modified');
    assert.equal(resolveQualityWithStopReason('valid', 'pain'), 'pain_stopped');
    assert.equal(resolveQualityWithStopReason('valid', 'other'), 'submaximal');
  });

  it('sve kombinacije quality × stopReason ispravno ulaze ili se isključuju iz getEffectiveBenchmarkTestQuality, skaliranja i usporedbe', () => {
    const qualities: BenchmarkTestQuality[] = [
      'valid',
      'submaximal',
      'modified',
      'pain_stopped',
      'not_performed',
    ];
    const stopReasons: Array<BenchmarkStopReason | undefined> = [
      undefined,
      'technical_limit',
      'voluntary_stop',
      'setup_problem',
      'pain',
      'other',
    ];

    const baseline = makeValidBenchmark('2026-10-01', {
      wallSitSeconds: 50,
      plankSeconds: 70,
      maxPushups: 15,
      upperBackHoldSeconds: 40,
    });

    for (const quality of qualities) {
      for (const stopReason of stopReasons) {
        const shouldBeValid =
          quality === 'valid' && (stopReason === undefined || stopReason === 'technical_limit');

        const candidate: BenchmarkResult = {
          id: `bench_${quality}_${stopReason ?? 'none'}`,
          dateKey: '2026-12-01',
          wallSitSeconds: 120,
          plankSeconds: 150,
          maxPushups: 40,
          upperBackHoldSeconds: 90,
          notes: '',
          testAssessments: {
            bench_wall_sit: { quality, stopReason },
            bench_plank: { quality, stopReason },
            bench_max_pushups: { quality, stopReason },
            bench_upper_back_hold: { quality, stopReason },
          },
        };

        const effective = getEffectiveBenchmarkTestQuality(candidate, 'bench_wall_sit');
        if (shouldBeValid) {
          assert.equal(effective, 'valid');
          assert.equal(isBenchmarkTestUsableForScaling(candidate, 'bench_wall_sit'), true);
        } else {
          assert.notEqual(effective, 'valid', `${quality} + ${stopReason} ne smije biti valid`);
          assert.equal(isBenchmarkTestUsableForScaling(candidate, 'bench_wall_sit'), false);
        }

        // Skaliranje i usporedba nikad ne smiju prihvatiti nevaljanu kombinaciju
        const scale = computeBenchmarkScaling({
          calisthenicsLevel: 1,
          benchmarkHistory: [baseline, candidate],
        });
        assert.equal(
          scale.wallSitSource.sourceDateKey,
          shouldBeValid ? '2026-12-01' : '2026-10-01',
          `wallSitSource za ${quality} + ${stopReason}`
        );

        const report = buildBenchmarkComparison(candidate, [baseline, candidate]);
        const wsRow = report.rows.find(r => r.testId === 'bench_wall_sit')!;
        assert.equal(wsRow.comparable, shouldBeValid, `comparable za ${quality} + ${stopReason}`);
      }
    }
  });

  it('buildBenchmarkResultFromDraft automatski usklađuje nekompatibilan valid + stopReason pri spremanju iz modala', () => {
    const draft = buildInitialBenchmarkDraft({
      history: [],
      targetDateKey: '2026-12-18',
    });
    draft.tests.bench_wall_sit = {
      ...draft.tests.bench_wall_sit,
      valueText: '85',
      quality: 'valid',
      stopReason: 'voluntary_stop',
    };
    draft.tests.bench_plank = {
      ...draft.tests.bench_plank,
      valueText: '95',
      quality: 'valid',
      stopReason: 'setup_problem',
    };
    draft.tests.bench_max_pushups = {
      ...draft.tests.bench_max_pushups,
      valueText: '20',
      quality: 'valid',
      stopReason: 'pain',
    };
    draft.tests.bench_upper_back_hold = {
      ...draft.tests.bench_upper_back_hold,
      valueText: '50',
      quality: 'valid',
      stopReason: 'other',
    };

    const built = buildBenchmarkResultFromDraft(draft);
    assert.equal(built.testAssessments?.bench_wall_sit?.quality, 'submaximal');
    assert.equal(built.testAssessments?.bench_plank?.quality, 'modified');
    assert.equal(built.testAssessments?.bench_max_pushups?.quality, 'pain_stopped');
    assert.equal(built.testAssessments?.bench_upper_back_hold?.quality, 'submaximal');
    assert.equal(countValidBenchmarkTests(built), 0);
  });
});

// ============================================================================
// H. NEOVISNOST DISCIPLINA I GENERIRANJE TRENINGA (GREEN / YELLOW / RED)
// ============================================================================
describe('Benchmark 2.0 – H. Neovisnost disciplina i generiranje treninga za green / yellow / red spremnost', () => {
  it('samo valjan Prone W-Hold ne aktivira hasAnyScalingBenchmark i ne mijenja nijedan cilj treninga', () => {
    const onlyWHold: BenchmarkResult = {
      id: 'bench_whold_only',
      dateKey: '2026-12-10',
      wallSitSeconds: 0,
      plankSeconds: 0,
      maxPushups: 0,
      upperBackHoldSeconds: 110,
      notes: '',
      testAssessments: {
        bench_wall_sit: { quality: 'not_performed' },
        bench_plank: { quality: 'not_performed' },
        bench_max_pushups: { quality: 'not_performed' },
        bench_upper_back_hold: { quality: 'valid', stopReason: 'technical_limit' },
      },
    };
    const baselineProg = makeScalingProgression([], 2);
    const wHoldProg = makeScalingProgression([onlyWHold], 2);

    const scale = computeBenchmarkScaling({ calisthenicsLevel: 2, benchmarkHistory: [onlyWHold] });
    assert.equal(scale.hasAnyScalingBenchmark, false);
    assert.equal(scale.upperBackSource.sourceQuality, 'valid');
    assert.equal(scale.upperBackSource.rawValue, 110);
    assert.equal(scale.upperBackSource.scalingZone, 'none');

    // Svi radni ciljevi u bazi ostaju identični bazi bez benchmarka
    for (const check of [
      ['iso_supine_elbow_back_drive', 'isometrics'],
      ['iso_wall_sit_40', 'isometrics'],
      ['upper_deep_pushups_handles', 'strength_b'],
      ['emom_plank_taps_minute', 'emom'],
    ] as const) {
      assert.equal(
        findExercise(wHoldProg, check[0], check[1]).targetCount,
        findExercise(baselineProg, check[0], check[1]).targetCount
      );
    }
  });

  it('djelomični benchmark i neovisnost disciplina: promjena jedne discipline nikad ne mijenja druge tri', () => {
    const base = makeValidBenchmark('2026-11-01', {
      wallSitSeconds: 60,
      plankSeconds: 80,
      maxPushups: 20,
      upperBackHoldSeconds: 45,
    });
    const baseScale = computeBenchmarkScaling({ calisthenicsLevel: 2, benchmarkHistory: [base] });

    const onlyPushChanged = computeBenchmarkScaling({
      calisthenicsLevel: 2,
      benchmarkHistory: [makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 80, maxPushups: 4, upperBackHoldSeconds: 45 })],
    });
    assert.notEqual(onlyPushChanged.pushWorkingReps, baseScale.pushWorkingReps);
    assert.equal(onlyPushChanged.wallSitWorkSec, baseScale.wallSitWorkSec);
    assert.equal(onlyPushChanged.plankWorkSec, baseScale.plankWorkSec);

    const onlyWallSitChanged = computeBenchmarkScaling({
      calisthenicsLevel: 2,
      benchmarkHistory: [makeValidBenchmark('2026-11-01', { wallSitSeconds: 12, plankSeconds: 80, maxPushups: 20, upperBackHoldSeconds: 45 })],
    });
    assert.notEqual(onlyWallSitChanged.wallSitWorkSec, baseScale.wallSitWorkSec);
    assert.equal(onlyWallSitChanged.pushWorkingReps, baseScale.pushWorkingReps);
    assert.equal(onlyWallSitChanged.plankWorkSec, baseScale.plankWorkSec);

    const onlyPlankChanged = computeBenchmarkScaling({
      calisthenicsLevel: 2,
      benchmarkHistory: [makeValidBenchmark('2026-11-01', { wallSitSeconds: 60, plankSeconds: 12, maxPushups: 20, upperBackHoldSeconds: 45 })],
    });
    assert.notEqual(onlyPlankChanged.plankWorkSec, baseScale.plankWorkSec);
    assert.equal(onlyPlankChanged.pushWorkingReps, baseScale.pushWorkingReps);
    assert.equal(onlyPlankChanged.wallSitWorkSec, baseScale.wallSitWorkSec);
  });

  it('generiranje treninga za green, yellow i red spremnost poštuje zakazivanje benchmarka, točan XP copy i Rolling Queue / Balance Engine', () => {
    const recentBackLog: WorkoutLog = {
      dateKey: '2026-12-16',
      workoutId: 'workout_back',
      title: 'Spine & Hip Resilience',
      type: 'back_bulletproof',
      status: 'completed',
      completedAt: '2026-12-16T08:00:00.000Z',
      durationMinutes: 25,
      userNotes: '',
      completedExerciseIds: ['back_dead_bug'],
    };
    const recentStrengthALog: WorkoutLog = {
      dateKey: '2026-12-17',
      workoutId: 'workout_strength_a',
      title: 'Trening A',
      type: 'strength_a',
      status: 'completed',
      completedAt: '2026-12-17T08:00:00.000Z',
      durationMinutes: 40,
      userNotes: '',
      completedExerciseIds: [
        'legs_tempo_box_squat',
        'legs_split_squat_block',
        'legs_marching_glute_bridge',
      ],
    };

    const dueProgression = makeBaseProgression({
      totalWorkoutsCompleted: 6,
      calisthenicsLevel: 2,
      benchmarkHistory: [],
    });

    const greenReadiness: DailyReadiness = {
      dateKey: '2026-12-18',
      sleepQuality: 'good',
      energyLevel: 'good',
      jointOrSpinePain: 'none',
      muscleSoreness: 'none',
      level: 'green',
      isVolumeReduced: false,
      timestamp: '2026-12-18T07:00:00.000Z',
    };
    const yellowReadiness: DailyReadiness = {
      dateKey: '2026-12-18',
      sleepQuality: 'normal',
      energyLevel: 'average',
      jointOrSpinePain: 'mild',
      muscleSoreness: 'mild',
      level: 'yellow',
      isVolumeReduced: true,
      timestamp: '2026-12-18T07:00:00.000Z',
    };
    const redReadiness: DailyReadiness = {
      dateKey: '2026-12-18',
      sleepQuality: 'terrible',
      energyLevel: 'exhausted',
      jointOrSpinePain: 'moderate',
      muscleSoreness: 'moderate',
      level: 'red',
      isVolumeReduced: true,
      timestamp: '2026-12-18T07:00:00.000Z',
    };

    // 1. GREEN + benchmark due -> benchmark day with updated XP Engine Lite copy (no +75 bonus XP)
    const greenPlan = getAdaptiveDailyPlan(
      '2026-12-18',
      dueProgression,
      [recentBackLog, recentStrengthALog],
      'green',
      greenReadiness
    );
    assert.equal(greenPlan.workout.type, 'benchmark');
    assert.equal(greenPlan.workout.description.includes('+75'), false);
    assert.equal(greenPlan.workout.description.includes('bonus XP'), false);
    assert.equal(greenPlan.workout.description.includes('do 120 XP'), true);

    // 2. YELLOW + benchmark due -> benchmark se odgađa, Rolling Queue nastavlja na strength_b i koristi povišene sklekove za max=3
    const lowPushDueProgression = makeBaseProgression({
      totalWorkoutsCompleted: 10,
      calisthenicsLevel: 2,
      benchmarkHistory: [
        makeValidBenchmark('2026-11-01', {
          wallSitSeconds: 10,
          plankSeconds: 10,
          maxPushups: 3,
          upperBackHoldSeconds: 30,
        }),
      ],
    });
    const yellowPlan = getAdaptiveDailyPlan(
      '2026-12-18',
      lowPushDueProgression,
      [recentBackLog, recentStrengthALog],
      'yellow',
      yellowReadiness
    );
    assert.notEqual(yellowPlan.workout.type, 'benchmark');
    assert.equal(yellowPlan.workout.type, 'strength_b');
    const pushEx = yellowPlan.workout.exercises.find(e => e.id === 'upper_deep_pushups_handles');
    assert.ok(pushEx);
    assert.ok(pushEx!.name.toLowerCase().includes('povišeni'));
    assert.equal(pushEx!.name.toLowerCase().includes('ručkama'), false);
    assert.equal(pushEx!.targetCount, 8);

    // 3. RED + benchmark due -> recovery_choice, never benchmark
    const redPlan = getAdaptiveDailyPlan(
      '2026-12-18',
      lowPushDueProgression,
      [recentBackLog, recentStrengthALog],
      'red',
      redReadiness
    );
    assert.equal(redPlan.workout.type, 'recovery_choice');

    // 4. GREEN + recent benchmark (< 28 days) u low_floor zoni (max=6) -> standardni sklekovi na podu (< 6, bez ručki)
    const recentBenchProg = makeBaseProgression({
      totalWorkoutsCompleted: 10,
      calisthenicsLevel: 2,
      benchmarkHistory: [
        makeValidBenchmark('2026-12-10', {
          wallSitSeconds: 10,
          plankSeconds: 10,
          maxPushups: 6,
          upperBackHoldSeconds: 30,
        }),
      ],
    });
    const greenNormalPlan = getAdaptiveDailyPlan(
      '2026-12-18',
      recentBenchProg,
      [recentBackLog, recentStrengthALog],
      'green',
      greenReadiness
    );
    assert.equal(greenNormalPlan.workout.type, 'strength_b');
    const greenPushEx = greenNormalPlan.workout.exercises.find(e => e.id === 'upper_deep_pushups_handles');
    assert.ok(greenPushEx);
    assert.ok(greenPushEx!.name.toLowerCase().includes('podu'));
    assert.equal(greenPushEx!.name.toLowerCase().includes('ručkama'), false);
    assert.ok((greenPushEx!.targetCount ?? 99) < 6);
  });
});

// ============================================================================
// I. LOW PUSHUP ZONE (1–4 POVIŠENI / 5–10 POD), KALIBRACIJA I DINAMIČKI IZAZOV
// ============================================================================
function makeValidInclineCalibration(
  overrides: Partial<PushupRegressionCalibration> = {}
): PushupRegressionCalibration {
  const heightPreset = overrides.heightPreset ?? 'counter_table';
  const heightCm = overrides.heightCm ?? 90;
  const surfaceLabel = overrides.surfaceLabel;
  const validated = validatePushupRegressionCalibration({
    variant: 'incline_pushup',
    heightPreset,
    heightCm,
    surfaceLabel,
    calibratedWorkingReps: overrides.calibratedWorkingReps ?? 10,
    calibratedRir: overrides.calibratedRir ?? 3,
    executionQuality: overrides.executionQuality ?? 'clean',
    hadExercisePain: overrides.hadExercisePain ?? false,
    calibratedAt: overrides.calibratedAt ?? '2026-12-10',
    benchmarkDateKey: overrides.benchmarkDateKey ?? '2026-12-10',
    benchmarkMaxPushups: overrides.benchmarkMaxPushups ?? 2,
  });
  if (!validated.valid || !validated.calibration) {
    throw new Error(`Helper makeValidInclineCalibration failed: ${validated.errorHr}`);
  }
  return validated.calibration;
}

function makeChallengePushupLog(params: {
  dateKey: string;
  loadLabel: string;
  exerciseName?: string;
  plannedSets: number;
  repsPerSet: number;
  rir?: number;
  executionQuality?: 'clean' | 'solid' | 'compromised';
  painEvents?: ExercisePainEvent[];
  difficultyFeedback?: WorkoutLog['difficultyFeedback'];
}): WorkoutLog {
  const sets = Array.from({ length: params.plannedSets }, (_, i) => ({
    setNumber: i + 1,
    status: 'completed' as const,
    reps: params.repsPerSet,
    ...(params.rir !== undefined ? { rir: params.rir } : {}),
    load: { type: 'bodyweight' as const, label: params.loadLabel },
  }));
  return {
    dateKey: params.dateKey,
    workoutId: 'workout_challenge',
    title: 'Dnevni izazov',
    type: 'challenge',
    status: 'completed',
    completedAt: `${params.dateKey}T18:00:00.000Z`,
    durationMinutes: 15,
    userNotes: '',
    difficultyFeedback: params.difficultyFeedback,
    completedExerciseIds: ['chal_pushups'],
    performedExercises: [
      {
        exerciseId: 'chal_pushups',
        name: params.exerciseName ?? `Sklekovi: ${params.loadLabel}`,
        status: 'completed',
        plannedSets: params.plannedSets,
        actualCount: params.plannedSets * params.repsPerSet,
        executionQuality: params.executionQuality,
        ...(params.painEvents ? { painEvents: params.painEvents } : {}),
        sets,
      },
    ],
  };
}

describe('Benchmark 2.0 – I. Low Pushup Zone (1–4 povišeni / 5–10 pod), kalibracija i dinamički Dnevni izazov', () => {
  it('1. stroga validacija kalibracije: zahtijeva 8–12 pon., RIR 2–4, clean/solid i bez boli; odbija kompromitiranu tehniku, bol i previsok napor', () => {
    const ok = validatePushupRegressionCalibration({
      heightPreset: 'counter_table',
      heightCm: 90,
      calibratedWorkingReps: 10,
      calibratedRir: 3,
      executionQuality: 'clean',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(ok.valid, true);
    assert.ok(ok.calibration);
    assert.equal(ok.calibration!.variant, 'incline_pushup');
    assert.equal(ok.calibration!.variantSignature, 'incline:counter_table:90cm');

    // Odbija kompromitiranu izvedbu čak i uz dobar RIR i ponavljanja
    const compromised = validatePushupRegressionCalibration({
      heightPreset: 'counter_table',
      calibratedWorkingReps: 10,
      calibratedRir: 3,
      executionQuality: 'compromised',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(compromised.valid, false);

    // Odbija bol tijekom kalibracije
    const painful = validatePushupRegressionCalibration({
      heightPreset: 'counter_table',
      calibratedWorkingReps: 10,
      calibratedRir: 3,
      executionQuality: 'clean',
      hadExercisePain: true,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(painful.valid, false);

    // Odbija RIR < 2 i RIR > 4
    const tooHardRir = validatePushupRegressionCalibration({
      heightPreset: 'counter_table',
      calibratedWorkingReps: 10,
      calibratedRir: 1,
      executionQuality: 'clean',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(tooHardRir.valid, false);

    const tooEasyRir = validatePushupRegressionCalibration({
      heightPreset: 'counter_table',
      calibratedWorkingReps: 10,
      calibratedRir: 5,
      executionQuality: 'clean',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(tooEasyRir.valid, false);

    // Odbija reps < 8 ili > 12
    const tooFewReps = validatePushupRegressionCalibration({
      heightPreset: 'couch_bench',
      calibratedWorkingReps: 7,
      calibratedRir: 3,
      executionQuality: 'solid',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 4,
    });
    assert.equal(tooFewReps.valid, false);

    const tooManyReps = validatePushupRegressionCalibration({
      heightPreset: 'wall_high',
      calibratedWorkingReps: 13,
      calibratedRir: 3,
      executionQuality: 'clean',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 1,
    });
    assert.equal(tooManyReps.valid, false);

    // Custom preset bez naziva površine se odbija
    const missingCustomLabel = validatePushupRegressionCalibration({
      heightPreset: 'custom',
      calibratedWorkingReps: 10,
      calibratedRir: 2,
      executionQuality: 'solid',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 3,
    });
    assert.equal(missingCustomLabel.valid, false);

    // Benchmark izvan 1–4 se odbija
    const outOfZone = validatePushupRegressionCalibration({
      heightPreset: 'couch_bench',
      calibratedWorkingReps: 10,
      calibratedRir: 3,
      executionQuality: 'clean',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 5,
    });
    assert.equal(outOfZone.valid, false);
    assert.equal(sanitizePushupRegressionCalibration({ invalid: true }), undefined);
  });

  it('2. životni ciklus kalibracije: uncalibrated -> calibrated -> novi benchmark u 1–4 (reconfirmation) -> ≥5 (not_applicable) -> povratak u 1–4 (NE aktivira staru kalibraciju automatski)', () => {
    const b1 = makeValidBenchmark('2026-10-01', { maxPushups: 2 });
    const cal1 = makeValidInclineCalibration({
      benchmarkDateKey: '2026-10-01',
      calibratedAt: '2026-10-01',
      benchmarkMaxPushups: 2,
      heightPreset: 'counter_table',
      heightCm: 90,
      calibratedWorkingReps: 10,
    });

    // a) Bez kalibracije -> uncalibrated (privremeni 3×5 = 15, nije normalni Dnevni izazov)
    const sUncal = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [b1] });
    assert.equal(sUncal.pushupSubZone, 'low_incline');
    assert.equal(sUncal.pushupRegressionStatus, 'uncalibrated');
    assert.equal(sUncal.activePushupCalibration, null);
    assert.equal(sUncal.pushupChallengePlan.isConfirmedNormalChallenge, false);
    assert.equal(sUncal.pushupChallengePlan.mode, 'calibration_temporary');
    assert.equal(sUncal.pushupChallengePlan.dailyTarget, 15);

    // b) S potvrđenom kalibracijom -> calibrated (W=10, B=10, C=8, EMOM=6, Izazov 4×5 = 20)
    const sCal = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [b1],
      pushupRegressionCalibration: cal1,
    });
    assert.equal(sCal.pushupRegressionStatus, 'calibrated');
    assert.equal(sCal.activePushupCalibration?.variantSignature, cal1.variantSignature);
    assert.equal(sCal.pushWorkingReps, 10);
    assert.equal(sCal.strengthCPushReps, 8);
    assert.equal(sCal.emomPushReps, 6);
    assert.equal(sCal.pyramidPeak, 4);
    assert.equal(sCal.pushupChallengePlan.isConfirmedNormalChallenge, true);
    assert.equal(sCal.pushupChallengePlan.mode, 'calibrated_incline');
    assert.equal(sCal.pushupChallengePlan.sets, 4);
    assert.equal(sCal.pushupChallengePlan.repsPerSet, 5);
    assert.equal(sCal.pushupChallengePlan.dailyTarget, 20);

    // c) Novi benchmark u 1–4 (2 -> 3 na noviji datum) -> reconfirmation_needed (vraća u privremeni način)
    const b2 = makeValidBenchmark('2026-11-01', { maxPushups: 3 });
    const sNewInZone = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [b1, b2],
      pushupRegressionCalibration: cal1,
    });
    assert.equal(sNewInZone.pushupSubZone, 'low_incline');
    assert.equal(sNewInZone.pushupRegressionStatus, 'reconfirmation_needed');
    assert.equal(sNewInZone.activePushupCalibration, null);
    assert.equal(sNewInZone.stalePushupCalibration?.variantSignature, cal1.variantSignature);
    assert.ok(sNewInZone.pushupReconfirmationReasonHr);
    assert.equal(sNewInZone.pushupChallengePlan.isConfirmedNormalChallenge, false);
    assert.equal(sNewInZone.pushupChallengePlan.dailyTarget, 15);

    // d) Prelazak na benchmark >= 5 -> not_applicable (low_floor, standardni sklekovi na podu)
    const b3 = makeValidBenchmark('2026-11-20', { maxPushups: 6 });
    const sFloor = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [b1, b2, b3],
      pushupRegressionCalibration: cal1,
    });
    assert.equal(sFloor.pushupSubZone, 'low_floor');
    assert.equal(sFloor.pushupRegressionStatus, 'not_applicable');
    assert.equal(sFloor.activePushupCalibration, null);
    assert.equal(sFloor.pushWorkingReps, 4);

    // e) Kasniji povratak u zonu 1–4 nakon što je korisnik bio na >= 5 -> OBAVEZNA ponovna potvrda
    const b4 = makeValidBenchmark('2026-12-15', { maxPushups: 2 });
    const sReturned = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [b1, b3, b4],
      pushupRegressionCalibration: cal1,
    });
    assert.equal(sReturned.pushupSubZone, 'low_incline');
    assert.equal(sReturned.pushupRegressionStatus, 'reconfirmation_needed');
    assert.equal(sReturned.activePushupCalibration, null);
    assert.ok(sReturned.pushupReconfirmationReasonHr?.includes('≥5'));
    assert.equal(sReturned.pushupChallengePlan.isConfirmedNormalChallenge, false);

    // Direktna provjera evaluatePushupRegressionCalibrationStatus za slučaj kad se vrati na isti datum/vrijednost nakon >= 5
    const evalRes = evaluatePushupRegressionCalibrationStatus({
      pushupsSource: sReturned.pushupsSource,
      sortedHistoryAsc: [b1, b3, b4],
      storedCalibration: cal1,
    });
    assert.equal(evalRes.status, 'reconfirmation_needed');
    assert.equal(evalRes.activeCalibration, null);
  });

  it('3. NULA spomena dubokih sklekova na ručkama / mini paralettama u svih 6 predložaka (i mikro verzijama) za benchmarke 1, 4, 5 i 10', () => {
    const templates = ['strength_b', 'strength_c', 'calisthenics', 'emom', 'pyramid', 'challenge'] as const;
    const forbiddenFragments = ['duboki sklekovi na ručkama', 'na ručkama', 'mini paralett'];

    const cases: Array<{ label: string; maxPushups: number; calibration?: PushupRegressionCalibration }> = [
      { label: 'max=1 uncalibrated', maxPushups: 1 },
      {
        label: 'max=1 calibrated',
        maxPushups: 1,
        calibration: makeValidInclineCalibration({
          benchmarkMaxPushups: 1,
          heightPreset: 'counter_table',
          heightCm: 90,
          calibratedWorkingReps: 10,
        }),
      },
      {
        label: 'max=4 calibrated',
        maxPushups: 4,
        calibration: makeValidInclineCalibration({
          benchmarkMaxPushups: 4,
          heightPreset: 'couch_bench',
          heightCm: 45,
          calibratedWorkingReps: 10,
        }),
      },
      { label: 'max=5 floor', maxPushups: 5 },
      { label: 'max=10 floor', maxPushups: 10 },
    ];

    for (const c of cases) {
      const bench = makeValidBenchmark('2026-12-10', { maxPushups: c.maxPushups });
      const prog = makeBaseProgression({
        calisthenicsLevel: 2,
        benchmarkHistory: [bench],
        ...(c.calibration ? { pushupRegressionCalibration: c.calibration } : {}),
      });
      const db = getWorkoutDatabase(prog, [], '2026-12-15');

      for (const tplKey of templates) {
        const w = db.find(item => item.type === tplKey);
        assert.ok(w, `${c.label}: nedostaje predložak ${tplKey}`);

        const textsToCheck: Array<{ where: string; text: string }> = [
          { where: `${tplKey}.title`, text: w.title },
          { where: `${tplKey}.tagline`, text: w.tagline },
          { where: `${tplKey}.description`, text: w.description },
        ];
        for (const ex of [...w.exercises, ...(w.microExercises || [])]) {
          textsToCheck.push(
            { where: `${tplKey}.${ex.id}.name`, text: ex.name },
            { where: `${tplKey}.${ex.id}.croatianName`, text: ex.croatianName || '' },
            { where: `${tplKey}.${ex.id}.description`, text: ex.description }
          );
        }

        for (const item of textsToCheck) {
          const lower = item.text.toLowerCase();
          for (const forbidden of forbiddenFragments) {
            assert.equal(
              lower.includes(forbidden),
              false,
              `[${c.label}] ${item.where} sadrži zabranjeni pojam "${forbidden}": "${item.text}"`
            );
          }
        }
      }
    }
  });

  it('4. dinamički Dnevni izazov: zahtijeva 2 uzastopne sesije s RIR >= 4 u istoj visini; nedostajući RIR ili RIR 2–3 nikad ne povećavaju volumen; promjena visine resetira niz; bol i pad kvalitete spuštaju volumen; pre-existing bol (before_exercise) se ignorira', () => {
    const bench = makeValidBenchmark('2026-12-01', { maxPushups: 2 });
    const calCounter = makeValidInclineCalibration({
      benchmarkDateKey: '2026-12-01',
      calibratedAt: '2026-12-01',
      benchmarkMaxPushups: 2,
      heightPreset: 'counter_table',
      heightCm: 90,
      calibratedWorkingReps: 10, // repsPerSet = 5, baseSets = 4 -> 20
    });
    const counterLoad = formatInclineLoadLabel(calCounter);

    // a) 3 čiste bezbolne sesije BEZ unesenog RIR-a -> NIKAD ne povećava volumen
    const logsNoRir = [
      makeChallengePushupLog({ dateKey: '2026-12-02', loadLabel: counterLoad, plannedSets: 4, repsPerSet: 5, executionQuality: 'clean' }),
      makeChallengePushupLog({ dateKey: '2026-12-04', loadLabel: counterLoad, plannedSets: 4, repsPerSet: 5, executionQuality: 'clean' }),
      makeChallengePushupLog({ dateKey: '2026-12-06', loadLabel: counterLoad, plannedSets: 4, repsPerSet: 5, executionQuality: 'clean' }),
    ];
    const scaleNoRir = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench], pushupRegressionCalibration: calCounter },
      logsNoRir,
      '2026-12-07'
    );
    assert.equal(scaleNoRir.pushupChallengePlan.sets, 4);
    assert.equal(scaleNoRir.pushupChallengePlan.dailyTarget, 20);
    assert.equal(scaleNoRir.pushupChallengePlan.volumeAction, 'maintain');

    // b) 3 čiste bezbolne sesije s RIR = 3 (ispod praga RIR >= 4) -> NIKAD ne povećava volumen
    const logsRir3 = [
      makeChallengePushupLog({ dateKey: '2026-12-02', loadLabel: counterLoad, plannedSets: 4, repsPerSet: 5, rir: 3, executionQuality: 'clean' }),
      makeChallengePushupLog({ dateKey: '2026-12-04', loadLabel: counterLoad, plannedSets: 4, repsPerSet: 5, rir: 3, executionQuality: 'clean' }),
      makeChallengePushupLog({ dateKey: '2026-12-06', loadLabel: counterLoad, plannedSets: 4, repsPerSet: 5, rir: 3, executionQuality: 'solid' }),
    ];
    const scaleRir3 = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench], pushupRegressionCalibration: calCounter },
      logsRir3,
      '2026-12-07'
    );
    assert.equal(scaleRir3.pushupChallengePlan.sets, 4);
    assert.equal(scaleRir3.pushupChallengePlan.volumeAction, 'maintain');

    // c) 1 kvalificirana sesija (RIR >= 4, clean) -> još ne povećava (consecutive = 1)
    const logQ1 = makeChallengePushupLog({
      dateKey: '2026-12-02',
      loadLabel: counterLoad,
      plannedSets: 4,
      repsPerSet: 5,
      rir: 4,
      executionQuality: 'clean',
    });
    const scale1Q = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench], pushupRegressionCalibration: calCounter },
      [logQ1],
      '2026-12-03'
    );
    assert.equal(scale1Q.pushupChallengePlan.sets, 4);
    assert.equal(scale1Q.pushupChallengePlan.consecutiveQualifiedSessions, 1);
    assert.equal(scale1Q.pushupChallengePlan.volumeAction, 'maintain');

    // d) 2 uzastopne kvalificirane sesije (RIR >= 4) + pre-existing bol (before_exercise) koja SE IGNORIRA -> povećava na 5×5 = 25!
    const logQ2WithPreExistingPain = makeChallengePushupLog({
      dateKey: '2026-12-04',
      loadLabel: counterLoad,
      plannedSets: 4,
      repsPerSet: 5,
      rir: 5,
      executionQuality: 'solid',
      painEvents: [
        {
          location: 'shoulder',
          side: 'left',
          intensity: 6,
          onset: 'before_exercise',
          note: 'Stara ukočenost od spavanja',
        },
      ],
    });
    const scale2Q = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench], pushupRegressionCalibration: calCounter },
      [logQ1, logQ2WithPreExistingPain],
      '2026-12-05'
    );
    assert.equal(scale2Q.pushupChallengePlan.sets, 5);
    assert.equal(scale2Q.pushupChallengePlan.repsPerSet, 5);
    assert.equal(scale2Q.pushupChallengePlan.dailyTarget, 25);
    assert.equal(scale2Q.pushupChallengePlan.volumeAction, 'increase');

    // e) Promjena visine/površine -> stare sesije na staroj visini NE smiju se brojati za novu visinu!
    const calBenchHeight = makeValidInclineCalibration({
      benchmarkDateKey: '2026-12-01',
      calibratedAt: '2026-12-01',
      benchmarkMaxPushups: 2,
      heightPreset: 'couch_bench',
      heightCm: 45,
      calibratedWorkingReps: 10,
    });
    const scaleNewHeight = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench], pushupRegressionCalibration: calBenchHeight },
      [logQ1, logQ2WithPreExistingPain],
      '2026-12-05'
    );
    assert.equal(scaleNewHeight.pushupChallengePlan.sets, 4);
    assert.equal(scaleNewHeight.pushupChallengePlan.dailyTarget, 20);
    assert.equal(scaleNewHeight.pushupChallengePlan.volumeAction, 'maintain');

    // f) Blaga bol tijekom vježbe (intensity: 2, during_exercise) spušta volumen za -1 seriju
    const logMildPain = makeChallengePushupLog({
      dateKey: '2026-12-06',
      loadLabel: counterLoad,
      plannedSets: 5,
      repsPerSet: 5,
      rir: 4,
      executionQuality: 'solid',
      painEvents: [
        {
          location: 'shoulder',
          side: 'right',
          intensity: 2,
          onset: 'during_exercise',
        },
      ],
    });
    const scaleMildPain = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench], pushupRegressionCalibration: calCounter },
      [logQ1, logQ2WithPreExistingPain, logMildPain],
      '2026-12-07'
    );
    assert.equal(scaleMildPain.pushupChallengePlan.sets, 4);
    assert.equal(scaleMildPain.pushupChallengePlan.volumeAction, 'regress_tolerance');
    assert.equal(scaleMildPain.pushupChallengePlan.painStopRecommended, false);

    // g) Umjerena/jača bol tijekom vježbe (intensity: 4) -> odmah na minSets (3×5 = 15) + painStopRecommended
    const logModPain = makeChallengePushupLog({
      dateKey: '2026-12-08',
      loadLabel: counterLoad,
      plannedSets: 4,
      repsPerSet: 5,
      rir: 4,
      executionQuality: 'solid',
      painEvents: [
        {
          location: 'shoulder',
          side: 'right',
          intensity: 4,
          onset: 'during_exercise',
        },
      ],
    });
    const scaleModPain = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench], pushupRegressionCalibration: calCounter },
      [logQ1, logQ2WithPreExistingPain, logModPain],
      '2026-12-09'
    );
    assert.equal(scaleModPain.pushupChallengePlan.sets, 3);
    assert.equal(scaleModPain.pushupChallengePlan.dailyTarget, 15);
    assert.equal(scaleModPain.pushupChallengePlan.volumeAction, 'regress_pain_stop');
    assert.equal(scaleModPain.pushupChallengePlan.painStopRecommended, true);

    // h) Standardni podni izazov (max=5 -> 5×2 = 10; nakon 2 čiste RIR >= 4 sesije -> 6×2 = 12)
    const bench5 = makeValidBenchmark('2026-12-01', { maxPushups: 5 });
    const floorLog1 = makeChallengePushupLog({
      dateKey: '2026-12-02',
      loadLabel: 'Standardni sklekovi na podu',
      plannedSets: 5,
      repsPerSet: 2,
      rir: 4,
      executionQuality: 'clean',
    });
    const floorLog2 = makeChallengePushupLog({
      dateKey: '2026-12-04',
      loadLabel: 'Standardni sklekovi na podu',
      plannedSets: 5,
      repsPerSet: 2,
      rir: 4,
      executionQuality: 'clean',
    });
    const scaleFloorBase = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [bench5] }, [], '2026-12-05');
    assert.equal(scaleFloorBase.pushupChallengePlan.sets, 5);
    assert.equal(scaleFloorBase.pushupChallengePlan.repsPerSet, 2);
    assert.equal(scaleFloorBase.pushupChallengePlan.dailyTarget, 10);

    const scaleFloorProg = computeBenchmarkScaling(
      { calisthenicsLevel: 1, benchmarkHistory: [bench5] },
      [floorLog1, floorLog2],
      '2026-12-05'
    );
    assert.equal(scaleFloorProg.pushupChallengePlan.sets, 6);
    assert.equal(scaleFloorProg.pushupChallengePlan.repsPerSet, 2);
    assert.equal(scaleFloorProg.pushupChallengePlan.dailyTarget, 12);
    assert.equal(scaleFloorProg.pushupChallengePlan.volumeAction, 'increase');

    // Direktna provjera computePushupChallengePlan za kompromitiranu kvalitetu
    const compPlan = computePushupChallengePlan({
      pushupSubZone: 'low_floor',
      regressionStatus: 'not_applicable',
      activeCalibration: null,
      effectiveMaxPushups: 8,
      pushWorkingReps: 5,
      emomPushReps: 3,
      midHighDailyTarget: 15,
      asOfDateKey: '2026-12-06',
      workoutLogs: [
        makeChallengePushupLog({
          dateKey: '2026-12-05',
          loadLabel: 'Standardni sklekovi na podu',
          plannedSets: 5,
          repsPerSet: 3,
          rir: 4,
          executionQuality: 'compromised',
        }),
      ],
    });
    assert.equal(compPlan.sets, 4);
    assert.equal(compPlan.volumeAction, 'regress_tolerance');
  });

  it('5. W-T protuteža zadržava postojećih 5 × 10 = 50 s činjeničnim opisom bez tvrdnje o "optimalnosti"', () => {
    for (const maxPushups of [1, 4, 5, 10, 20]) {
      const prog = makeBaseProgression({
        calisthenicsLevel: 2,
        benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups })],
      });
      const db = getWorkoutDatabase(prog, [], '2026-12-15');
      const challengeWorkout = db.find(w => w.type === 'challenge')!;
      const wt = challengeWorkout.exercises.find(e => e.id === 'chal_scapular_balance');
      assert.ok(wt);
      assert.equal(wt!.sets, 5);
      assert.equal(wt!.targetCount, 50);
      assert.equal(wt!.description.toLowerCase().includes('optimaln'), false);
    }
  });

  it('6. bilježenje serija (shouldUsePerSetTracker + buildReliableWorkoutLog) i cloudSync/Firestore perzistencija kalibracije', () => {
    const bench = makeValidBenchmark('2026-12-10', { maxPushups: 2 });
    const cal = makeValidInclineCalibration({
      benchmarkDateKey: '2026-12-10',
      calibratedAt: '2026-12-10',
      benchmarkMaxPushups: 2,
      heightPreset: 'counter_table',
      heightCm: 90,
      calibratedWorkingReps: 10,
    });
    const prog = makeBaseProgression({
      calisthenicsLevel: 2,
      benchmarkHistory: [bench],
      pushupRegressionCalibration: cal,
    });
    const db = getWorkoutDatabase(prog, [], '2026-12-12');
    const challengeWorkout = db.find(w => w.type === 'challenge')!;
    const chalPush = challengeWorkout.exercises.find(e => e.id === 'chal_pushups')!;

    // chal_pushups koristi ExerciseSetTracker za per-set unos RIR-a i varijante
    assert.equal(shouldUsePerSetTracker(chalPush), true);
    assert.equal(chalPush.defaultLoadMetadata?.type, 'bodyweight');
    assert.ok(chalPush.defaultLoadMetadata?.label?.includes(formatInclineCalibrationSurfaceHr(cal)));

    // buildReliableWorkoutLog automatski lijepi defaultLoadMetadata kad korisnik nije upisao vlastiti load
    const reliableLog = buildReliableWorkoutLog({
      dateKey: '2026-12-12',
      plannedWorkout: challengeWorkout,
      activeWorkout: challengeWorkout,
      modeUsed: 'full',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: {
        dateKey: '2026-12-12',
        workoutId: challengeWorkout.id,
        completedExerciseIds: ['chal_pushups'],
        skippedExerciseIds: [],
        exerciseReps: {},
      },
      difficulty: 'just_right',
      painRating: 1,
      durationMinutes: 15,
      userNotes: 'Test',
      exerciseSets: {
        chal_pushups: [
          { setNumber: 1, status: 'completed', reps: 5, rir: 4 },
          { setNumber: 2, status: 'completed', reps: 5, rir: 4, load: { type: 'bodyweight', label: 'Ručni override' } },
        ],
      },
      exerciseFeedback: {
        chal_pushups: { executionQuality: 'clean', explicitPainFreeConfirmed: true },
      },
    });
    const perf = reliableLog.performedExercises?.find(p => p.exerciseId === 'chal_pushups');
    assert.ok(perf);
    assert.equal(perf!.sets?.[0].load?.label, chalPush.defaultLoadMetadata?.label);
    assert.equal(perf!.sets?.[1].load?.label, 'Ručni override');

    // sanitizeProgressionForFirestore čuva valjanu kalibraciju i odbacuje nevaljanu
    const sanitizedValid = sanitizeProgressionForFirestore(prog);
    const sanitizedCal = sanitizedValid.pushupRegressionCalibration as
      | PushupRegressionCalibration
      | undefined;
    assert.equal(sanitizedCal?.variantSignature, cal.variantSignature);
    const sanitizedInvalid = sanitizeProgressionForFirestore({
      ...prog,
      pushupRegressionCalibration: {
        ...cal,
        executionQuality: 'compromised' as unknown as 'clean',
      },
    });
    assert.equal(sanitizedInvalid.pushupRegressionCalibration, undefined);

    // mergeCloudAndLocalData bira noviji calibratedAt
    const newerCal = makeValidInclineCalibration({
      benchmarkDateKey: '2026-12-10',
      calibratedAt: '2026-12-14',
      benchmarkMaxPushups: 2,
      heightPreset: 'couch_bench',
      heightCm: 45,
      calibratedWorkingReps: 9,
    });
    const dummyToday: TodayState = {
      dateKey: '2026-12-15',
      completedExerciseIds: [],
      exerciseReps: {},
    };
    const merged = mergeCloudAndLocalData(
      { ...prog, pushupRegressionCalibration: cal },
      [],
      dummyToday,
      { ...prog, pushupRegressionCalibration: newerCal },
      [],
      null,
      { asOfDateKey: '2026-12-15' }
    );
    assert.equal(merged.progression.pushupRegressionCalibration?.calibratedAt, '2026-12-14');
    assert.equal(merged.progression.pushupRegressionCalibration?.heightPreset, 'couch_bench');
  });
});

// ============================================================================
// BENCHMARK 2.0 – ZAVRŠNI TEHNIČKI REVIEW (KOREKCIJE 1, 2 I 3)
// ============================================================================

describe('Benchmark 2.0 – J. Korekcija 1: Potpunost RIR-a po svim završenim serijama Dnevnog izazova i deduplikacija sesija', () => {
  const cal = makeValidInclineCalibration({
    heightPreset: 'counter_table',
    heightCm: 90,
    calibratedWorkingReps: 10, // repsPerSet = 5, baseSets = 4, minSets = 3, maxSets = 6
    calibratedRir: 3,
    calibratedAt: '2026-12-01',
    benchmarkDateKey: '2026-12-01',
    benchmarkMaxPushups: 2,
  });
  const inclineLabel = formatInclineLoadLabel(cal);

  function buildDetailedChallengeLog(params: {
    dateKey: string;
    workoutId?: string;
    completedAt?: string;
    plannedSets?: number;
    variantSignature?: string;
    loadLabel?: string;
    sets: Array<{
      setNumber: number;
      status: 'completed' | 'partial' | 'skipped' | 'pending';
      reps?: number;
      rir?: unknown;
      loadLabel?: string;
    }>;
    executionQuality?: 'clean' | 'solid' | 'compromised';
    painEvents?: ExercisePainEvent[];
  }): WorkoutLog {
    const sets = params.sets.map(s => ({
      setNumber: s.setNumber,
      status: s.status,
      ...(s.reps !== undefined ? { reps: s.reps } : {}),
      ...(s.rir !== undefined ? { rir: s.rir as number } : {}),
      ...(s.loadLabel !== undefined
        ? { load: { type: 'bodyweight' as const, label: s.loadLabel } }
        : params.loadLabel
          ? { load: { type: 'bodyweight' as const, label: params.loadLabel } }
          : {}),
    }));
    const completedReps = sets
      .filter(s => s.status === 'completed' || s.status === 'partial')
      .reduce((acc, s) => acc + (s.reps || 0), 0);

    return {
      dateKey: params.dateKey,
      workoutId: params.workoutId ?? 'workout_challenge',
      title: 'Dnevni izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: params.completedAt ?? `${params.dateKey}T18:00:00.000Z`,
      durationMinutes: 12,
      userNotes: '',
      completedExerciseIds: ['chal_pushups'],
      performedExercises: [
        {
          exerciseId: 'chal_pushups',
          name: `Sklekovi: ${params.loadLabel ?? inclineLabel}`,
          status: 'completed',
          plannedSets: params.plannedSets ?? 4,
          completedSets: sets.filter(s => s.status === 'completed').length,
          actualCount: completedReps,
          executionQuality: params.executionQuality ?? 'clean',
          ...(params.variantSignature ? { variantSignature: params.variantSignature } : {}),
          ...(params.painEvents ? { painEvents: params.painEvents } : {}),
          sets,
        },
      ],
    };
  }

  function evalSingleSessionIncline(log: WorkoutLog) {
    return computePushupChallengePlan({
      pushupSubZone: 'low_incline',
      regressionStatus: 'calibrated',
      activeCalibration: cal,
      effectiveMaxPushups: 2,
      pushWorkingReps: 10,
      emomPushReps: 6,
      midHighDailyTarget: 20,
      workoutLogs: [log],
      asOfDateKey: '2026-12-20',
    });
  }

  it('isValidSetRir strogo prihvaća samo konačne brojeve 0–10', () => {
    assert.equal(isValidSetRir(0), true);
    assert.equal(isValidSetRir(4), true);
    assert.equal(isValidSetRir(10), true);
    assert.equal(isValidSetRir(undefined), false);
    assert.equal(isValidSetRir(null), false);
    assert.equal(isValidSetRir(Number.NaN), false);
    assert.equal(isValidSetRir(Number.POSITIVE_INFINITY), false);
    assert.equal(isValidSetRir(-1), false);
    assert.equal(isValidSetRir(11), false);
    assert.equal(isValidSetRir('4'), false);
  });

  it('pokriva svih 10 slučajeva iz tablice potpunosti RIR-a i serija', () => {
    // 1. 4/4 completed, [4, 4, 4, 4] -> DA
    const c1 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [4, 4, 4, 4].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
      })
    );
    assert.equal(c1.consecutiveQualifiedSessions, 1);

    // 2. 4/4 completed, [5, 4, 6, 4] -> DA
    const c2 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [5, 4, 6, 4].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
      })
    );
    assert.equal(c2.consecutiveQualifiedSessions, 1);

    // 3. 4/4 completed, [5, 4, 3, 4] -> NE (minRir=3 < 4, prosjek 4.0 NE smije kvalificirati!)
    const c3 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [5, 4, 3, 4].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
      })
    );
    assert.equal(c3.consecutiveQualifiedSessions, 0);

    // 4. 4/4 completed, [5, null, null, null] -> NE
    const c4 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [5, null, null, null].map((rir, i) => ({
          setNumber: i + 1,
          status: 'completed',
          reps: 5,
          rir,
        })),
      })
    );
    assert.equal(c4.consecutiveQualifiedSessions, 0);

    // 5. 4/4 completed, [4, 4, 4, undefined] -> NE
    const c5 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [4, 4, 4, undefined].map((rir, i) => ({
          setNumber: i + 1,
          status: 'completed',
          reps: 5,
          rir,
        })),
      })
    );
    assert.equal(c5.consecutiveQualifiedSessions, 0);

    // 6. 4/4 completed, [null, null, null, null] -> NE
    const c6 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [null, null, null, null].map((rir, i) => ({
          setNumber: i + 1,
          status: 'completed',
          reps: 5,
          rir,
        })),
      })
    );
    assert.equal(c6.consecutiveQualifiedSessions, 0);

    // 7. 3/4 completed (plannedSets=4), [5, 5, 5] -> NE
    const c7 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        plannedSets: 4,
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [5, 5, 5].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 7, rir })),
      })
    );
    assert.equal(c7.consecutiveQualifiedSessions, 0);

    // 8. 3/4 completed + 1 skipped, [5, 5, 5, null] -> NE
    const c8 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        plannedSets: 4,
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [
          { setNumber: 1, status: 'completed', reps: 6, rir: 5 },
          { setNumber: 2, status: 'completed', reps: 6, rir: 5 },
          { setNumber: 3, status: 'completed', reps: 6, rir: 5 },
          { setNumber: 4, status: 'skipped', rir: null },
        ],
      })
    );
    assert.equal(c8.consecutiveQualifiedSessions, 0);

    // 9. 4/4 completed, [5, 5, 5, 5] + pain during_exercise -> NE (i regresija!)
    const c9 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [5, 5, 5, 5].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
        painEvents: [
          { location: 'shoulder', side: 'right', intensity: 3, onset: 'during_exercise' },
        ],
      })
    );
    assert.equal(c9.consecutiveQualifiedSessions, 0);
    assert.equal(c9.volumeAction, 'regress_tolerance');
    assert.equal(c9.sets, 3);

    // 10. 4/4 completed, [5, 5, 5, 5] + pain before_exercise -> DA (pre-existing pain se ignorira)
    const c10 = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [5, 5, 5, 5].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
        painEvents: [
          { location: 'lower_back_lumbar', side: 'midline', intensity: 4, onset: 'before_exercise' },
        ],
      })
    );
    assert.equal(c10.consecutiveQualifiedSessions, 1);
  });

  it('odbija parcijalne serije, dodatne serije izvan propisanog broja, deduplicira dvostruko spremljenu sesiju i prekida niz kod sesije bez RIR-a', () => {
    // Partial set -> NE
    const partial = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        plannedSets: 4,
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [
          { setNumber: 1, status: 'completed', reps: 5, rir: 5 },
          { setNumber: 2, status: 'completed', reps: 5, rir: 5 },
          { setNumber: 3, status: 'completed', reps: 5, rir: 5 },
          { setNumber: 4, status: 'partial', reps: 5, rir: 5 },
        ],
      })
    );
    assert.equal(partial.consecutiveQualifiedSessions, 0);

    // Extra set (5 sets logged for plannedSets=4) -> NE
    const extra = evalSingleSessionIncline(
      buildDetailedChallengeLog({
        dateKey: '2026-12-05',
        plannedSets: 4,
        variantSignature: cal.variantSignature,
        loadLabel: inclineLabel,
        sets: [1, 2, 3, 4, 5].map(n => ({ setNumber: n, status: 'completed', reps: 5, rir: 5 })),
      })
    );
    assert.equal(extra.consecutiveQualifiedSessions, 0);

    // Duplicate save / repeated sync of the SAME session MUST NOT count twice!
    const dupLogA = buildDetailedChallengeLog({
      dateKey: '2026-12-05',
      workoutId: 'workout_challenge',
      completedAt: '2026-12-05T18:00:00.000Z',
      variantSignature: cal.variantSignature,
      loadLabel: inclineLabel,
      sets: [5, 5, 5, 5].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
    });
    const dupLogB = buildDetailedChallengeLog({
      dateKey: '2026-12-05',
      workoutId: 'workout_challenge',
      completedAt: '2026-12-05T18:05:00.000Z',
      variantSignature: cal.variantSignature,
      loadLabel: inclineLabel,
      sets: [5, 5, 5, 5].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
    });
    const dupPlan = computePushupChallengePlan({
      pushupSubZone: 'low_incline',
      regressionStatus: 'calibrated',
      activeCalibration: cal,
      effectiveMaxPushups: 2,
      pushWorkingReps: 10,
      emomPushReps: 6,
      midHighDailyTarget: 20,
      workoutLogs: [dupLogA, dupLogB],
      asOfDateKey: '2026-12-20',
    });
    assert.equal(dupPlan.sets, 4, 'Duplicirana ista sesija NE smije povećati volumen');
    assert.equal(dupPlan.consecutiveQualifiedSessions, 1);

    // Missing RIR between two qualified sessions breaks the streak (no increase)
    const s1 = buildDetailedChallengeLog({
      dateKey: '2026-12-05',
      variantSignature: cal.variantSignature,
      loadLabel: inclineLabel,
      sets: [5, 5, 5, 5].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
    });
    const s2MissingOneRir = buildDetailedChallengeLog({
      dateKey: '2026-12-07',
      variantSignature: cal.variantSignature,
      loadLabel: inclineLabel,
      sets: [5, 5, 5, undefined].map((rir, i) => ({
        setNumber: i + 1,
        status: 'completed',
        reps: 5,
        rir,
      })),
    });
    const s3 = buildDetailedChallengeLog({
      dateKey: '2026-12-09',
      variantSignature: cal.variantSignature,
      loadLabel: inclineLabel,
      sets: [5, 5, 5, 5].map((rir, i) => ({ setNumber: i + 1, status: 'completed', reps: 5, rir })),
    });
    const brokenStreakPlan = computePushupChallengePlan({
      pushupSubZone: 'low_incline',
      regressionStatus: 'calibrated',
      activeCalibration: cal,
      effectiveMaxPushups: 2,
      pushWorkingReps: 10,
      emomPushReps: 6,
      midHighDailyTarget: 20,
      workoutLogs: [s1, s2MissingOneRir, s3],
      asOfDateKey: '2026-12-20',
    });
    assert.equal(brokenStreakPlan.sets, 4);
    assert.equal(brokenStreakPlan.consecutiveQualifiedSessions, 1);
  });

  it('end-to-end integracija: buildReliableWorkoutLog -> computeBenchmarkScaling -> getWorkoutDatabase povećava volumen tek nakon 2 potpune sesije sa svim RIR ≥ 4', () => {
    const prog: UserProgression = {
      ...makeBaseProgression(),
      benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 6 })],
    };
    const db0 = getWorkoutDatabase(prog, [], '2026-12-05');
    const challengeTemplate = db0.find(w => w.type === 'challenge')!;
    const chalEx0 = challengeTemplate.exercises.find(e => e.id === 'chal_pushups')!;
    assert.equal(chalEx0.sets, 5); // 5×2 = 10 za benchmark 6 (floor)
    assert.equal(chalEx0.variantSignature, PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR);

    // Sesija 1: 5/5 serija, ali 5. serija NEMA RIR -> ne kvalificira
    const logPartialRir = buildReliableWorkoutLog({
      dateKey: '2026-12-05',
      plannedWorkout: challengeTemplate,
      activeWorkout: challengeTemplate,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: {
        dateKey: '2026-12-05',
        workoutId: challengeTemplate.id,
        completedExerciseIds: ['chal_pushups'],
        skippedExerciseIds: [],
        exerciseReps: {},
      },
      difficulty: 'just_right',
      painRating: 1,
      durationMinutes: 10,
      userNotes: '',
      exerciseSets: {
        chal_pushups: [
          { setNumber: 1, status: 'completed', reps: 2, rir: 5 },
          { setNumber: 2, status: 'completed', reps: 2, rir: 5 },
          { setNumber: 3, status: 'completed', reps: 2, rir: 4 },
          { setNumber: 4, status: 'completed', reps: 2, rir: 4 },
          { setNumber: 5, status: 'completed', reps: 2 },
        ],
      },
      exerciseFeedback: {
        chal_pushups: { executionQuality: 'clean', explicitPainFreeConfirmed: true },
      },
    });
    assert.equal(
      logPartialRir.performedExercises?.find(p => p.exerciseId === 'chal_pushups')?.variantSignature,
      PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR
    );

    // Sesija 2 i 3: svih 5/5 serija s eksplicitnim RIR >= 4 -> nakon 2 uzastopne povećava na 6 serija!
    const makeFullRirSession = (dateKey: string) =>
      buildReliableWorkoutLog({
        dateKey,
        plannedWorkout: challengeTemplate,
        activeWorkout: challengeTemplate,
        modeUsed: 'standard',
        isVolumeReduced: false,
        isRetroactiveDate: false,
        todayState: {
          dateKey,
          workoutId: challengeTemplate.id,
          completedExerciseIds: ['chal_pushups'],
          skippedExerciseIds: [],
          exerciseReps: {},
        },
        difficulty: 'just_right',
        painRating: 1,
        durationMinutes: 10,
        userNotes: '',
        exerciseSets: {
          chal_pushups: [1, 2, 3, 4, 5].map(n => ({
            setNumber: n,
            status: 'completed' as const,
            reps: 2,
            rir: 4,
          })),
        },
        exerciseFeedback: {
          chal_pushups: { executionQuality: 'clean', explicitPainFreeConfirmed: true },
        },
      });

    const logFull1 = makeFullRirSession('2026-12-07');
    const logFull2 = makeFullRirSession('2026-12-09');

    // Nakon [logPartialRir, logFull1]: samo 1 kvalificirana -> nema povećanja (ostaje 5 serija)
    const scaleAfterPartialAndOneFull = computeBenchmarkScaling(
      prog,
      [logPartialRir, logFull1],
      '2026-12-10'
    );
    assert.equal(scaleAfterPartialAndOneFull.pushupChallengePlan.sets, 5);
    assert.equal(scaleAfterPartialAndOneFull.pushupChallengePlan.consecutiveQualifiedSessions, 1);

    // Nakon [logPartialRir, logFull1, logFull2]: 2 uzastopne potpune -> povećanje na 6 serija (6×2 = 12)!
    const dbAfterTwoFull = getWorkoutDatabase(
      prog,
      [logPartialRir, logFull1, logFull2],
      '2026-12-10'
    );
    const chalExAfter = dbAfterTwoFull
      .find(w => w.type === 'challenge')!
      .exercises.find(e => e.id === 'chal_pushups')!;
    assert.equal(chalExAfter.sets, 6);
    assert.equal(chalExAfter.targetCount, 12);
  });
});

describe('Benchmark 2.0 – K. Korekcija 2: Fail-closed podudaranje za standard_floor i stabilni variantSignature', () => {
  const cal90 = makeValidInclineCalibration({
    heightPreset: 'counter_table',
    heightCm: 90,
    calibratedWorkingReps: 10,
    calibratedRir: 3,
    calibratedAt: '2026-12-01',
    benchmarkDateKey: '2026-12-01',
    benchmarkMaxPushups: 2,
  });
  const label90 = formatInclineLoadLabel(cal90);

  it('pokriva svih 8 slučajeva podudaranja varijante (strogo fail-closed za standard_floor)', () => {
    // 1. standard_floor + standard_floor (kanonski variantSignature) -> prihvaća
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Standardni sklekovi na podu kroz dan',
          status: 'completed',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
          sets: [
            {
              setNumber: 1,
              status: 'completed',
              reps: 3,
              rir: 5,
              load: { type: 'bodyweight', label: STANDARD_FLOOR_LOAD_LABEL },
            },
          ],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      true
    );

    // 2. standard_floor + calibrated_incline -> odbija
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Povišeni sklekovi (Kuhinjski pult / stol (~90 cm)) kroz dan',
          status: 'completed',
          variantSignature: cal90.variantSignature,
          sets: [
            {
              setNumber: 1,
              status: 'completed',
              reps: 5,
              rir: 5,
              load: { type: 'bodyweight', label: label90 },
            },
          ],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      false
    );

    // 3. standard_floor + duboki sklekovi na ručkama (sa signatureom i bez signaturea) -> odbija
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Sklekovi na ručkama u serijama kroz dan',
          status: 'completed',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_HANDLES_MID_HIGH,
          sets: [{ setNumber: 1, status: 'completed', reps: 8, rir: 5 }],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      false
    );
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Duboki sklekovi na ručkama kroz dan',
          status: 'completed',
          sets: [{ setNumber: 1, status: 'completed', reps: 8, rir: 5 }],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      false
    );

    // 4. standard_floor + legacy log bez oznake varijante / bez load.label -> odbija (fail-closed!)
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Sklekovi kroz dan',
          status: 'completed',
          sets: [{ setNumber: 1, status: 'completed', reps: 4, rir: 5 }],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      false
    );

    // 5. standard_floor + nepoznata/nepotpuna varijanta -> odbija
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Sklekovi',
          status: 'completed',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_DEFAULT,
          sets: [{ setNumber: 1, status: 'completed', reps: 4, rir: 5 }],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      false
    );
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Sklekovi',
          status: 'completed',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_INCLINE_UNCALIBRATED,
          sets: [{ setNumber: 1, status: 'completed', reps: 5, rir: 5 }],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      false
    );

    // 6. calibrated_incline + ista visina -> prihvaća
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Bilo koji prikazni naziv',
          status: 'completed',
          variantSignature: cal90.variantSignature,
          sets: [
            {
              setNumber: 1,
              status: 'completed',
              reps: 5,
              rir: 5,
              load: { type: 'bodyweight', label: label90 },
            },
          ],
        },
        'calibrated_incline',
        label90,
        cal90
      ),
      true
    );

    // 7. calibrated_incline + druga visina -> odbija
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Povišeni sklekovi (Kauč / klupa (~45 cm))',
          status: 'completed',
          variantSignature: 'incline:couch_bench:45cm',
          sets: [
            {
              setNumber: 1,
              status: 'completed',
              reps: 5,
              rir: 5,
              load: { type: 'bodyweight', label: 'Povišeno: Kauč / klupa (~45 cm)' },
            },
          ],
        },
        'calibrated_incline',
        label90,
        cal90
      ),
      false
    );

    // 8. standard_floor ostaje stabilan neovisno o promjeni display namea zahvaljujući variantSignature
    assert.equal(
      doesChallengeRecordMatchActiveVariant(
        {
          exerciseId: 'chal_pushups',
          name: 'Horizontalni potisak vlastitom težinom (novi UI naziv)',
          status: 'completed',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
          sets: [{ setNumber: 1, status: 'completed', reps: 3, rir: 5 }],
        },
        'standard_floor',
        STANDARD_FLOOR_LOAD_LABEL,
        null
      ),
      true
    );
  });

  it('integracija: povijest dubokih sklekova na ručkama i legacy zapisa bez varijante ostaje netaknuta ali NE povećava volumen u low_floor zoni', () => {
    const legacyHandlesLog1: WorkoutLog = {
      dateKey: '2026-12-03',
      workoutId: 'workout_challenge',
      title: 'Dnevni izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-12-03T18:00:00.000Z',
      durationMinutes: 15,
      userNotes: 'Stari zapis na ručkama',
      completedExerciseIds: ['chal_pushups'],
      performedExercises: [
        {
          exerciseId: 'chal_pushups',
          name: 'Sklekovi na ručkama u serijama kroz dan',
          status: 'completed',
          plannedSets: 5,
          actualCount: 25,
          executionQuality: 'clean',
          sets: [1, 2, 3, 4, 5].map(n => ({ setNumber: n, status: 'completed', reps: 5, rir: 5 })),
        },
      ],
    };
    const legacyUnlabeledLog2: WorkoutLog = {
      dateKey: '2026-12-05',
      workoutId: 'workout_challenge',
      title: 'Dnevni izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-12-05T18:00:00.000Z',
      durationMinutes: 15,
      userNotes: 'Stari zapis bez oznake varijante',
      completedExerciseIds: ['chal_pushups'],
      performedExercises: [
        {
          exerciseId: 'chal_pushups',
          name: 'Dnevni sklekovi',
          status: 'completed',
          plannedSets: 5,
          actualCount: 20,
          executionQuality: 'clean',
          sets: [1, 2, 3, 4, 5].map(n => ({ setNumber: n, status: 'completed', reps: 4, rir: 5 })),
        },
      ],
    };

    const logs = [legacyHandlesLog1, legacyUnlabeledLog2];
    const prog: UserProgression = {
      ...makeBaseProgression(),
      benchmarkHistory: [makeValidBenchmark('2026-12-06', { maxPushups: 8 })],
    };

    const scaling = computeBenchmarkScaling(prog, logs, '2026-12-10');
    assert.equal(scaling.pushupSubZone, 'low_floor');
    assert.equal(scaling.pushupChallengePlan.sets, 5, 'Legacy i ručke NE smiju povećati volumen standard_floor');
    assert.equal(scaling.pushupChallengePlan.consecutiveQualifiedSessions, 0);
    // Povijesni zapisi ostaju netaknuti (ne brišu se niti mijenjaju)
    assert.equal(logs.length, 2);
    assert.equal(logs[0].performedExercises?.[0].name, 'Sklekovi na ručkama u serijama kroz dan');
    assert.equal(logs[1].performedExercises?.[0].name, 'Dnevni sklekovi');
  });

  it('variantSignature prolazi neoštećeno kroz sanitizeWorkoutLogForFirestore i normalized Firestore codec round-trip', () => {
    const prog: UserProgression = {
      ...makeBaseProgression(),
      benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 7 })],
    };
    const challengeWorkout = getWorkoutDatabase(prog, [], '2026-12-10').find(
      w => w.type === 'challenge'
    )!;
    const reliableLog = buildReliableWorkoutLog({
      dateKey: '2026-12-10',
      plannedWorkout: challengeWorkout,
      activeWorkout: challengeWorkout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: {
        dateKey: '2026-12-10',
        workoutId: challengeWorkout.id,
        completedExerciseIds: ['chal_pushups'],
        skippedExerciseIds: [],
        exerciseReps: {},
      },
      difficulty: 'just_right',
      painRating: 1,
      durationMinutes: 12,
      userNotes: '',
      exerciseSets: {
        chal_pushups: [1, 2, 3, 4, 5].map(n => ({
          setNumber: n,
          status: 'completed' as const,
          reps: 2,
          rir: 4,
        })),
      },
      exerciseFeedback: {
        chal_pushups: { executionQuality: 'clean', explicitPainFreeConfirmed: true },
      },
    });

    const sanitized = sanitizeWorkoutLogForFirestore(reliableLog, 'uid_test');
    const deserialized = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(
      deserialized.performedExercises?.find(p => p.exerciseId === 'chal_pushups')?.variantSignature,
      PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR
    );

    const bundle = buildNormalizedWorkoutLogBundle(reliableLog, 'uid_test');
    const peDoc = bundle.performedExercises.find(p => p.data.exerciseId === 'chal_pushups');
    assert.equal(peDoc?.data.variantSignature, PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR);

    const reassembled = reassembleWorkoutLogFromSubcollections(bundle.parentDoc, {
      performedExercises: bundle.performedExercises.map(p => ({ ...p.data })),
      sets: bundle.sets.map(s => ({ ...s.data })),
      painEvents: bundle.painEvents.map(e => ({ ...e.data })),
    });
    assert.equal(
      reassembled.performedExercises?.find(p => p.exerciseId === 'chal_pushups')?.variantSignature,
      PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR
    );
  });
});

describe('Benchmark 2.0 – L. Korekcija 3: Eksplicitna potvrda hadExercisePain === false, 3-state UI i sigurna legacy migracija', () => {
  const baseDraft = {
    heightPreset: 'counter_table' as const,
    heightCm: 90,
    calibratedWorkingReps: 10,
    calibratedRir: 3,
    executionQuality: 'clean' as const,
    calibratedAt: '2026-12-10',
    benchmarkDateKey: '2026-12-10',
    benchmarkMaxPushups: 2,
  };

  it('strogo prihvaća samo hadExercisePain === false i odbija true, undefined, null, "false", 0', () => {
    const valid = validatePushupRegressionCalibration({ ...baseDraft, hadExercisePain: false });
    assert.equal(valid.valid, true);
    assert.equal(valid.calibration?.hadExercisePain, false);

    assert.equal(validatePushupRegressionCalibration({ ...baseDraft, hadExercisePain: true }).valid, false);
    assert.equal(validatePushupRegressionCalibration({ ...baseDraft }).valid, false);
    assert.equal(validatePushupRegressionCalibration({ ...baseDraft, hadExercisePain: undefined }).valid, false);
    assert.equal(validatePushupRegressionCalibration({ ...baseDraft, hadExercisePain: null }).valid, false);
    assert.equal(validatePushupRegressionCalibration({ ...baseDraft, hadExercisePain: 'false' }).valid, false);
    assert.equal(validatePushupRegressionCalibration({ ...baseDraft, hadExercisePain: 0 }).valid, false);

    // sanitizePushupRegressionCalibration NIKADA ne pretvara missing u false
    assert.equal(sanitizePushupRegressionCalibration({ ...baseDraft }), undefined);
    assert.equal(sanitizePushupRegressionCalibration({ ...baseDraft, hadExercisePain: null }), undefined);
    assert.equal(sanitizePushupRegressionCalibration({ ...baseDraft, hadExercisePain: 'false' }), undefined);
  });

  it('UI 3-state modeli: inicijalno stanje je UVIJEK null (neodgovoreno), čak i uz postojeću potvrđenu kalibraciju', () => {
    assert.equal(resolveInitialCalibrationPainSelection(null), null);
    assert.equal(canSubmitCalibrationPainSelection(null), false);
    assert.equal(canSubmitCalibrationPainSelection(true), false);
    assert.equal(canSubmitCalibrationPainSelection(false), true);

    const activeValid = makeValidInclineCalibration({ hadExercisePain: false });
    assert.equal(resolveInitialCalibrationPainSelection(activeValid), null);
  });

  it('legacy zapis bez hadExercisePain prelazi u reconfirmation_needed bez izmišljanja hadExercisePain: false, čuva se kao povijesni podatak i omogućuje novu eksplicitnu kalibraciju', () => {
    const legacyRawWithoutPain = {
      variant: 'incline_pushup' as const,
      heightPreset: 'counter_table' as const,
      heightCm: 90,
      calibratedWorkingReps: 10,
      calibratedRir: 3,
      executionQuality: 'clean' as const,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
      variantSignature: 'incline:counter_table:90cm',
    };

    // Prepoznaje se kao legacy zapis (bez hadExercisePain), ali nije valjana aktivna kalibracija
    const parsedLegacy = parseLegacyUnconfirmedPushupCalibration(legacyRawWithoutPain);
    assert.ok(parsedLegacy);
    assert.equal('hadExercisePain' in parsedLegacy!, false);

    const progWithLegacy = {
      ...makeBaseProgression(),
      xp: 450,
      benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 2 })],
      pushupRegressionCalibration: legacyRawWithoutPain as unknown as PushupRegressionCalibration,
    };

    const scaling = computeBenchmarkScaling(progWithLegacy, [], '2026-12-12');
    assert.equal(scaling.pushupRegressionStatus, 'reconfirmation_needed');
    assert.equal(scaling.activePushupCalibration, null);
    assert.equal(scaling.stalePushupCalibration, null);
    assert.ok(scaling.legacyUnconfirmedPushupCalibration);
    assert.equal(scaling.pushupChallengePlan.mode, 'calibration_temporary');
    assert.equal(scaling.pushupChallengePlan.dailyTarget, 15);
    assert.ok(scaling.pushupReconfirmationReasonHr?.toLowerCase().includes('odsutnosti boli'));

    // Stroga Firestore normalizacija (default za create): ne emitira legacy kalibraciju bez hadExercisePain
    const sanitizedOnce = sanitizeProgressionForFirestore(progWithLegacy);
    assert.equal(sanitizedOnce.pushupRegressionCalibration, undefined);
    assert.equal(sanitizedOnce.xp, 450);
    const sanitizedTwice = sanitizeProgressionForFirestore(
      sanitizedOnce as unknown as UserProgression
    );
    assert.equal(sanitizedTwice.pushupRegressionCalibration, undefined);
    assert.equal(sanitizedTwice.xp, 450);

    // Kad se izričito čuva netaknuti legacy zapis tijekom nepovezanog updatea: ostaje netaknut BEZ hadExercisePain
    const sanitizedPreserveLegacy = sanitizeProgressionForFirestore(progWithLegacy, {
      preserveLegacyCalibration: true,
    });
    assert.ok(sanitizedPreserveLegacy.pushupRegressionCalibration);
    assert.equal(
      'hadExercisePain' in
        (sanitizedPreserveLegacy.pushupRegressionCalibration as Record<string, unknown>),
      false
    );

    // mergeCloudAndLocalData: čuva legacy zapis kao povijesni podatak BEZ pretvaranja u hadExercisePain: false
    // (ostaje neaktivan u reconfirmation_needed), a nova potvrđena kalibracija ga zamjenjuje
    const dummyToday: TodayState = {
      dateKey: '2026-12-12',
      completedExerciseIds: [],
      exerciseReps: {},
    };
    const mergedLegacyOnly = mergeCloudAndLocalData(
      progWithLegacy,
      [],
      dummyToday,
      progWithLegacy,
      [],
      null,
      { asOfDateKey: '2026-12-12' }
    );
    assert.ok(mergedLegacyOnly.progression.pushupRegressionCalibration);
    assert.equal(
      'hadExercisePain' in
        (mergedLegacyOnly.progression.pushupRegressionCalibration as unknown as Record<string, unknown>),
      false
    );
    const mergedLegacyScaling = computeBenchmarkScaling(
      mergedLegacyOnly.progression,
      [],
      '2026-12-12'
    );
    assert.equal(mergedLegacyScaling.pushupRegressionStatus, 'reconfirmation_needed');
    assert.equal(mergedLegacyScaling.activePushupCalibration, null);

    const validConfirmedCal = makeValidInclineCalibration({
      calibratedAt: '2026-12-12',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
      hadExercisePain: false,
    });
    const mergedValidBeatsLegacy = mergeCloudAndLocalData(
      { ...progWithLegacy, pushupRegressionCalibration: validConfirmedCal },
      [],
      dummyToday,
      progWithLegacy,
      [],
      null,
      { asOfDateKey: '2026-12-12' }
    );
    assert.equal(mergedValidBeatsLegacy.progression.pushupRegressionCalibration?.hadExercisePain, false);
    assert.equal(
      mergedValidBeatsLegacy.progression.pushupRegressionCalibration?.calibratedAt,
      '2026-12-12'
    );
  });
});

describe('Benchmark 2.0 – M. Calibration UI: nikad automatski ne potvrđuje odsutnost boli', () => {
  const validDraftBase = {
    heightPreset: 'counter_table' as const,
    heightCm: 90,
    calibratedWorkingReps: 10,
    calibratedRir: 3,
    executionQuality: 'clean' as const,
    calibratedAt: '2026-12-18',
    benchmarkDateKey: '2026-12-10',
    benchmarkMaxPushups: 2,
  };

  it('1–3. inicijalno stanje potvrde boli je uvijek null bez kalibracije, s aktivnom kalibracijom (hadExercisePain: false) i s legacy kalibracijom', () => {
    const activeCal = makeValidInclineCalibration({
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
      hadExercisePain: false,
    });
    const legacyCal = {
      variant: 'incline_pushup' as const,
      heightPreset: 'counter_table' as const,
      heightCm: 90,
      calibratedWorkingReps: 10,
      calibratedRir: 3,
      executionQuality: 'clean' as const,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
      variantSignature: 'incline:counter_table:90cm',
    };

    assert.equal(resolveInitialCalibrationPainSelection(null), null);
    assert.equal(resolveInitialCalibrationPainSelection(activeCal), null);
    assert.equal(
      resolveInitialCalibrationPainSelection(legacyCal as unknown as PushupRegressionCalibration),
      null
    );

    // Provjera stvarnog renderiranog React komponentnog HTML-a za sva 3 scenarija
    const scenarios = [
      {
        label: 'uncalibrated',
        prog: {
          ...makeBaseProgression(),
          benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 2 })],
        },
      },
      {
        label: 'active_calibrated_pain_free',
        prog: {
          ...makeBaseProgression(),
          benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 2 })],
          pushupRegressionCalibration: activeCal,
        },
      },
      {
        label: 'legacy_without_pain_flag',
        prog: {
          ...makeBaseProgression(),
          benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 2 })],
          pushupRegressionCalibration: legacyCal as unknown as PushupRegressionCalibration,
        },
      },
    ];

    for (const sc of scenarios) {
      const scaling = computeBenchmarkScaling(sc.prog, [], '2026-12-18');
      const html = renderToStaticMarkup(
        React.createElement(PushupCalibrationCard, {
          scaling,
          todayDateKey: '2026-12-18',
          onSaveCalibration: () => {},
          defaultExpanded: true,
        })
      );
      assert.ok(
        html.includes('data-pain-state="unanswered"'),
        `${sc.label}: pain confirmation must start as unanswered`
      );
      assert.ok(
        html.includes('data-testid="calibration-pain-free-btn" aria-pressed="false"'),
        `${sc.label}: "Bez boli" button must NOT be pre-selected`
      );
      assert.ok(
        html.includes('data-testid="calibration-had-pain-btn" aria-pressed="false"'),
        `${sc.label}: "Osjetio sam bol" button must NOT be pre-selected`
      );
      assert.ok(
        html.includes('data-testid="pushup-calibration-save-btn" disabled=""'),
        `${sc.label}: Save button must be disabled until user explicitly selects pain-free`
      );
    }
  });

  it('4–6. bez odabira (null) spremanje je onemogućeno; eksplicitni false omogućuje spremanje; eksplicitni true blokira spremanje', () => {
    // 4. Bez odabira
    assert.equal(canSubmitCalibrationPainSelection(null), false);
    assert.equal(
      validatePushupRegressionCalibration({ ...validDraftBase, hadExercisePain: undefined }).valid,
      false
    );

    // 5. Eksplicitni false -> dopušta spremanje i proizvodi valjanu kalibraciju
    assert.equal(canSubmitCalibrationPainSelection(false), true);
    const validRes = validatePushupRegressionCalibration({
      ...validDraftBase,
      hadExercisePain: false,
    });
    assert.equal(validRes.valid, true);
    assert.equal(validRes.calibration?.hadExercisePain, false);

    // 6. Eksplicitni true -> blokira spremanje valjane kalibracije
    assert.equal(canSubmitCalibrationPainSelection(true), false);
    const painRes = validatePushupRegressionCalibration({
      ...validDraftBase,
      hadExercisePain: true,
    });
    assert.equal(painRes.valid, false);
  });

  it('7. ponovno otvaranje / reset forme uvijek vraća painSelection na null bez nasljeđivanja prijašnje potvrde', () => {
    const activeCal = makeValidInclineCalibration({ hadExercisePain: false });
    assert.equal(getCalibrationPainSelectionOnFormToggle(false, activeCal), null);
    assert.equal(getCalibrationPainSelectionOnFormToggle(true, activeCal), null);
    assert.equal(getCalibrationPainSelectionOnFormToggle(true, null), null);
  });
});

describe('Benchmark 2.0 – N. Kanonski identitet trening-sesije, deduplikacija i end-to-end persistence', () => {
  function makeQualifiedFloorLog(params: {
    sessionId?: string;
    dateKey: string;
    workoutId?: string;
    completedAt?: string;
    plannedSets?: number;
    rirs?: number[];
    quality?: 'clean' | 'solid' | 'compromised';
    status?: WorkoutLog['status'];
    setStatuses?: Array<'completed' | 'partial' | 'skipped'>;
  }): WorkoutLog {
    const plannedSets = params.plannedSets ?? 5;
    const rirs = params.rirs ?? Array.from({ length: plannedSets }, () => 4);
    const statuses = params.setStatuses ?? Array.from({ length: plannedSets }, () => 'completed');
    const sets = statuses.map((status, idx) => ({
      setNumber: idx + 1,
      status,
      reps: status === 'skipped' ? undefined : 3,
      rir: rirs[idx],
      load: { type: 'bodyweight' as const, label: STANDARD_FLOOR_LOAD_LABEL },
    }));
    const completedCount = sets.filter(s => s.status === 'completed').length;
    return {
      ...(params.sessionId !== undefined ? { sessionId: params.sessionId } : {}),
      schemaVersion: 2,
      dateKey: params.dateKey,
      workoutId: params.workoutId ?? 'workout_challenge',
      title: 'Dnevni Izazov',
      type: 'challenge',
      status: params.status ?? 'completed',
      completedAt: params.completedAt ?? `${params.dateKey}T10:00:00.000Z`,
      durationMinutes: 12,
      userNotes: '',
      completedExerciseIds: completedCount > 0 ? ['chal_pushups'] : [],
      performedExercises: [
        {
          exerciseId: 'chal_pushups',
          name: 'Standardni sklekovi na podu kroz dan',
          status: completedCount > 0 ? 'completed' : 'skipped',
          plannedSets,
          completedSets: completedCount,
          actualCount: completedCount * 3,
          executionQuality: params.quality ?? 'clean',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
          sets,
        },
      ],
    };
  }

  function runFloorPlan(logs: WorkoutLog[], asOfDateKey = '2026-12-20') {
    return computePushupChallengePlan({
      pushupSubZone: 'low_floor',
      regressionStatus: 'not_applicable',
      activeCalibration: null,
      effectiveMaxPushups: 8,
      pushWorkingReps: 5,
      emomPushReps: 4,
      midHighDailyTarget: 100,
      workoutLogs: logs,
      asOfDateKey,
    });
  }

  function installMockLocalStorage(): { restore: () => void; store: Map<string, string> } {
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
      key: (idx: number) => Array.from(store.keys())[idx] ?? null,
      get length() {
        return store.size;
      },
    };
    (globalThis as Record<string, unknown>).localStorage = mockStorage;
    // Prevent ensureSeedData from injecting historical seed logs or overwriting progression
    store.set('tatafit_joza_seed_v1', 'true');
    store.set('tatafit_joza_back_2026_11_13_v1', 'true');
    return {
      store,
      restore: () => {
        if (prevStorage === undefined) {
          delete (globalThis as Record<string, unknown>).localStorage;
        } else {
          (globalThis as Record<string, unknown>).localStorage = prevStorage;
        }
      },
    };
  }

  it('1. isti sessionId zapisan dvaput lokalno računa se samo jednom', () => {
    const mock = installMockLocalStorage();
    try {
      const log = makeQualifiedFloorLog({
        sessionId: 'sess_20261215_chal_001',
        dateKey: '2026-12-15',
      });
      saveWorkoutLog(log, 'joza');
      saveWorkoutLog({ ...log }, 'joza');
      const stored = loadWorkoutLogs('joza');
      assert.equal(stored.length, 1);

      // Čak i ako se isti sessionId izravno proslijedi dvaput u polju -> računa se jednom
      const planFromDuplicateInput = runFloorPlan([log, { ...log }], '2026-12-18');
      assert.equal(planFromDuplicateInput.consecutiveQualifiedSessions, 1);
      assert.equal(planFromDuplicateInput.volumeStep, 0);
      assert.equal(planFromDuplicateInput.sets, 5);
    } finally {
      mock.restore();
    }
  });

  it('2. isti sessionId prisutan lokalno i u cloudu računa se samo jednom', () => {
    const localLog = makeQualifiedFloorLog({
      sessionId: 'sess_20261215_chal_shared',
      dateKey: '2026-12-15',
      completedAt: '2026-12-15T10:00:00.000Z',
    });
    const cloudLog = makeQualifiedFloorLog({
      sessionId: 'sess_20261215_chal_shared',
      dateKey: '2026-12-15',
      completedAt: '2026-12-15T10:00:00.000Z',
    });
    const baseProg = {
      ...makeBaseProgression(),
      benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 8 })],
    };
    const dummyToday: TodayState = {
      dateKey: '2026-12-15',
      completedExerciseIds: [],
      exerciseReps: {},
    };

    const merged = mergeCloudAndLocalData(baseProg, [localLog], dummyToday, baseProg, [cloudLog], null, {
      asOfDateKey: '2026-12-18',
    });
    assert.equal(merged.workoutLogs.length, 1);
    assert.equal(merged.workoutLogs[0].sessionId, 'sess_20261215_chal_shared');

    const plan = runFloorPlan(merged.workoutLogs, '2026-12-18');
    assert.equal(plan.consecutiveQualifiedSessions, 1);
    assert.equal(plan.volumeStep, 0);
  });

  it('3. ažuriranje postojećeg loga s istim sessionId-om ne stvara novu kvalificiranu sesiju', () => {
    const original = makeQualifiedFloorLog({
      sessionId: 'sess_20261215_chal_edit',
      dateKey: '2026-12-15',
      completedAt: '2026-12-15T10:00:00.000Z',
    });
    const updated = {
      ...original,
      userNotes: 'Dodana bilješka naknadno',
      durationMinutes: 14,
      completedAt: '2026-12-15T10:05:00.000Z',
    };

    assert.equal(makeSafeLogDocId(original), makeSafeLogDocId(updated));
    assert.equal(
      getCanonicalPushupChallengeSessionKey(original),
      getCanonicalPushupChallengeSessionKey(updated)
    );

    const plan = runFloorPlan([original, updated], '2026-12-18');
    assert.equal(plan.consecutiveQualifiedSessions, 1);
    assert.equal(plan.volumeStep, 0);
    assert.equal(plan.sets, 5);
  });

  it('4. dvije različite kvalificirane sesije istog dana s istim workoutId i različitim sessionId računaju se obje', () => {
    const mock = installMockLocalStorage();
    try {
      const morningSession = makeQualifiedFloorLog({
        sessionId: 'sess_20261215_chal_morning',
        dateKey: '2026-12-15',
        workoutId: 'workout_challenge',
        completedAt: '2026-12-15T08:30:00.000Z',
      });
      const eveningSession = makeQualifiedFloorLog({
        sessionId: 'sess_20261215_chal_evening',
        dateKey: '2026-12-15',
        workoutId: 'workout_challenge',
        completedAt: '2026-12-15T18:45:00.000Z',
      });

      assert.notEqual(makeSafeLogDocId(morningSession), makeSafeLogDocId(eveningSession));
      assert.notEqual(
        getCanonicalPushupChallengeSessionKey(morningSession),
        getCanonicalPushupChallengeSessionKey(eveningSession)
      );

      saveWorkoutLog(morningSession, 'joza');
      const afterBoth = saveWorkoutLog(eveningSession, 'joza');
      assert.equal(afterBoth.length, 2);

      const baseProg = {
        ...makeBaseProgression(),
        benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 8 })],
      };
      const dummyToday: TodayState = {
        dateKey: '2026-12-15',
        completedExerciseIds: [],
        exerciseReps: {},
      };
      const merged = mergeCloudAndLocalData(
        baseProg,
        [morningSession],
        dummyToday,
        baseProg,
        [eveningSession],
        null,
        { asOfDateKey: '2026-12-18' }
      );
      assert.equal(merged.workoutLogs.length, 2);

      const plan = runFloorPlan(merged.workoutLogs, '2026-12-18');
      assert.equal(plan.volumeStep, 1);
      assert.equal(plan.sets, 6);
      assert.equal(plan.volumeAction, 'increase');
      // Nakon povećanja volumena (+1 serija), brojač za sljedeći korak resetira se na 0
      assert.equal(plan.consecutiveQualifiedSessions, 0);
    } finally {
      mock.restore();
    }
  });

  it('5. dvije sesije na različite datume s različitim sessionId računaju se odvojeno', () => {
    const day1 = makeQualifiedFloorLog({
      sessionId: 'sess_20261214_chal_a',
      dateKey: '2026-12-14',
    });
    const day2 = makeQualifiedFloorLog({
      sessionId: 'sess_20261216_chal_b',
      dateKey: '2026-12-16',
    });

    const plan = runFloorPlan([day1, day2], '2026-12-18');
    assert.equal(plan.volumeStep, 1);
    assert.equal(plan.sets, 6);
    assert.equal(plan.volumeAction, 'increase');
    assert.equal(plan.consecutiveQualifiedSessions, 0);
  });

  it('6. legacy log bez sessionId ima deterministički ključ bez izmišljanja ID-a i nikad ne stvara lažne nove sesije', () => {
    const legacyLog = makeQualifiedFloorLog({
      dateKey: '2026-12-14',
      workoutId: 'workout_challenge',
    });
    assert.equal(legacyLog.sessionId, undefined);
    assert.equal(makeSafeLogDocId(legacyLog), '2026-12-14__workout_challenge');

    const key1 = getCanonicalPushupChallengeSessionKey(legacyLog);
    const key2 = getCanonicalPushupChallengeSessionKey(legacyLog);
    assert.equal(key1, 'legacy::2026-12-14__workout_challenge');
    assert.equal(key1, key2);

    // Firestore roundtrip NE smije izmisliti sessionId za legacy zapis
    const sanitized = sanitizeWorkoutLogForFirestore(legacyLog, 'owner_legacy');
    assert.equal('sessionId' in sanitized, false);
    const deserialized = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(deserialized.sessionId, undefined);

    // Duplikat istog legacy loga ili ažuriranje legacy loga NE smije stvoriti 2 sesije
    const legacyEdited = { ...legacyLog, userNotes: 'Uređeni legacy zapis', completedAt: '2026-12-14T12:00:00.000Z' };
    const plan = runFloorPlan([legacyLog, deserialized, legacyEdited], '2026-12-18');
    assert.equal(plan.consecutiveQualifiedSessions, 1);
    assert.equal(plan.volumeStep, 0);
  });

  it('7. ponovljeni cloud sync bez promjene podataka je potpuno idempotentan i ne mijenja streak', () => {
    const session = makeQualifiedFloorLog({
      sessionId: 'sess_20261215_chal_sync',
      dateKey: '2026-12-15',
    });
    const baseProg = {
      ...makeBaseProgression(),
      benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 8 })],
    };
    const dummyToday: TodayState = {
      dateKey: '2026-12-15',
      completedExerciseIds: [],
      exerciseReps: {},
    };

    let currentProg: UserProgression = baseProg;
    let currentLogs = [session];
    for (let i = 0; i < 3; i++) {
      const merged = mergeCloudAndLocalData(
        currentProg,
        currentLogs,
        dummyToday,
        currentProg,
        [session],
        null,
        { asOfDateKey: '2026-12-18' }
      );
      currentProg = merged.progression;
      currentLogs = merged.workoutLogs;
    }

    assert.equal(currentLogs.length, 1);
    const plan = runFloorPlan(currentLogs, '2026-12-18');
    assert.equal(plan.consecutiveQualifiedSessions, 1);
    assert.equal(plan.volumeStep, 0);
  });

  it('8. nepotpuna, preskočena ili nekvalitetna sesija s novim sessionId ne povećava streak', () => {
    const qualified1 = makeQualifiedFloorLog({
      sessionId: 'sess_20261214_good',
      dateKey: '2026-12-14',
    });
    const incompleteSession = makeQualifiedFloorLog({
      sessionId: 'sess_20261215_incomplete',
      dateKey: '2026-12-15',
      plannedSets: 5,
      setStatuses: ['completed', 'completed', 'completed', 'completed', 'skipped'],
      rirs: [4, 4, 4, 4, 4],
    });
    const skippedSession = makeQualifiedFloorLog({
      sessionId: 'sess_20261216_skipped',
      dateKey: '2026-12-16',
      status: 'skipped',
    });
    const compromisedSession = makeQualifiedFloorLog({
      sessionId: 'sess_20261217_compromised',
      dateKey: '2026-12-17',
      quality: 'compromised',
    });

    const planIncomplete = runFloorPlan([qualified1, incompleteSession], '2026-12-18');
    assert.equal(planIncomplete.volumeStep, 0);
    assert.equal(planIncomplete.consecutiveQualifiedSessions, 0);

    const planSkipped = runFloorPlan([qualified1, skippedSession], '2026-12-18');
    assert.equal(planSkipped.volumeStep, 0);
    assert.equal(planSkipped.consecutiveQualifiedSessions, 1);

    const planCompromised = runFloorPlan([qualified1, compromisedSession], '2026-12-18');
    assert.equal(planCompromised.volumeStep, -1);
    assert.equal(planCompromised.consecutiveQualifiedSessions, 0);
    assert.equal(planCompromised.volumeAction, 'regress_tolerance');
  });

  it('9. End-to-end tok: workout execution -> buildReliableWorkoutLog -> localStorage -> cloud normalized sync -> merge -> computePushupChallengePlan', () => {
    const mock = installMockLocalStorage();
    try {
      const prog: UserProgression = {
        ...makeBaseProgression(),
        benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 8 })],
      };
      const dbWorkouts = getWorkoutDatabase(prog, [], '2026-12-15');
      const challengeWorkout = dbWorkouts.find(w => w.type === 'challenge')!;
      assert.ok(challengeWorkout);

      const makeTodayForChallenge = (dateKey: string): TodayState => ({
        dateKey,
        workoutId: challengeWorkout.id,
        completedExerciseIds: ['chal_pushups', 'chal_wt'],
        exerciseReps: {},
        exerciseSets: {
          chal_pushups: [1, 2, 3, 4, 5].map(setNumber => ({
            setNumber,
            status: 'completed' as const,
            reps: 3,
            rir: 4,
            load: { type: 'bodyweight' as const, label: STANDARD_FLOOR_LOAD_LABEL },
          })),
        },
        exerciseFeedback: {
          chal_pushups: {
            executionQuality: 'clean',
            explicitPainFreeConfirmed: true,
          },
        },
      });

      // Sesija 1: izvršavanje -> buildReliableWorkoutLog -> localStorage
      const today1 = makeTodayForChallenge('2026-12-15');
      const executedLog1 = buildReliableWorkoutLog({
        dateKey: '2026-12-15',
        plannedWorkout: challengeWorkout,
        activeWorkout: challengeWorkout,
        modeUsed: 'standard',
        isVolumeReduced: false,
        isRetroactiveDate: false,
        todayState: today1,
        difficulty: 'just_right',
        painRating: 1,
        userNotes: 'Prva sesija',
        durationMinutes: 12,
      });

      assert.ok(sanitizeWorkoutSessionId(executedLog1.sessionId), 'New execution must get a canonical sessionId');
      saveWorkoutLog(executedLog1, 'joza');
      const localAfter1 = loadWorkoutLogs('joza');
      assert.equal(localAfter1.length, 1);
      assert.equal(localAfter1[0].sessionId, executedLog1.sessionId);

      // Cloud sync roundtrip (normalized bundle + subcollection reassembly)
      const bundle1 = buildNormalizedWorkoutLogBundle(localAfter1[0], 'uid_e2e');
      assert.equal(bundle1.parentDoc.sessionId, executedLog1.sessionId);
      const cloudHydrated1 = reassembleWorkoutLogFromSubcollections(bundle1.parentDoc, {
        performedExercises: bundle1.performedExercises.map(d => d.data as unknown as Record<string, unknown>),
        sets: bundle1.sets.map(d => d.data as unknown as Record<string, unknown>),
        painEvents: bundle1.painEvents.map(d => d.data as unknown as Record<string, unknown>),
      });
      assert.equal(cloudHydrated1.sessionId, executedLog1.sessionId);

      // Merge local + cloud za istu sesiju -> mora ostati 1 sesija, streak = 1
      const merged1 = mergeCloudAndLocalData(prog, localAfter1, today1, prog, [cloudHydrated1], null, {
        asOfDateKey: '2026-12-18',
      });
      assert.equal(merged1.workoutLogs.length, 1);
      const planAfter1 = computeBenchmarkScaling(merged1.progression, merged1.workoutLogs, '2026-12-18').pushupChallengePlan;
      assert.equal(planAfter1.consecutiveQualifiedSessions, 1);
      assert.equal(planAfter1.volumeStep, 0);

      // Uređivanje postojeće sesije (update_existing) -> čuva ISTI sessionId i NE povećava streak
      const editedLog1 = buildReliableWorkoutLog({
        dateKey: '2026-12-15',
        plannedWorkout: challengeWorkout,
        activeWorkout: challengeWorkout,
        modeUsed: 'standard',
        isVolumeReduced: false,
        isRetroactiveDate: false,
        todayState: today1,
        difficulty: 'just_right',
        painRating: 1,
        userNotes: 'Ažurirana bilješka',
        durationMinutes: 15,
        existingCompletedLog: localAfter1[0],
      });
      assert.equal(editedLog1.sessionId, executedLog1.sessionId);
      assert.equal(makeSafeLogDocId(editedLog1), makeSafeLogDocId(executedLog1));
      saveWorkoutLog(editedLog1, 'joza');
      const localAfterEdit = loadWorkoutLogs('joza');
      assert.equal(localAfterEdit.length, 1);
      const mergedAfterEdit = mergeCloudAndLocalData(
        prog,
        localAfterEdit,
        today1,
        prog,
        [cloudHydrated1],
        null,
        { asOfDateKey: '2026-12-18' }
      );
      assert.equal(mergedAfterEdit.workoutLogs.length, 1);
      assert.equal(
        computeBenchmarkScaling(mergedAfterEdit.progression, mergedAfterEdit.workoutLogs, '2026-12-18')
          .pushupChallengePlan.consecutiveQualifiedSessions,
        1
      );

      // Sesija 2: druga zasebna izvedba ISTOG DANA s istim workoutId -> dobiva novi sessionId -> obje se čuvaju i obje broje!
      const executedLog2 = buildReliableWorkoutLog({
        dateKey: '2026-12-15',
        plannedWorkout: challengeWorkout,
        activeWorkout: challengeWorkout,
        modeUsed: 'standard',
        isVolumeReduced: false,
        isRetroactiveDate: false,
        todayState: today1,
        difficulty: 'just_right',
        painRating: 1,
        userNotes: 'Druga zasebna sesija istog dana',
        durationMinutes: 12,
      });
      assert.ok(sanitizeWorkoutSessionId(executedLog2.sessionId));
      assert.notEqual(executedLog2.sessionId, executedLog1.sessionId);

      saveWorkoutLog(executedLog2, 'joza');
      const localAfter2 = loadWorkoutLogs('joza');
      assert.equal(localAfter2.length, 2);

      const bundle2 = buildNormalizedWorkoutLogBundle(executedLog2, 'uid_e2e');
      assert.notEqual(bundle2.logId, bundle1.logId);
      const cloudHydrated2 = reassembleWorkoutLogFromSubcollections(bundle2.parentDoc, {
        performedExercises: bundle2.performedExercises.map(d => d.data as unknown as Record<string, unknown>),
        sets: bundle2.sets.map(d => d.data as unknown as Record<string, unknown>),
        painEvents: bundle2.painEvents.map(d => d.data as unknown as Record<string, unknown>),
      });

      const merged2 = mergeCloudAndLocalData(
        prog,
        localAfter2,
        today1,
        prog,
        [cloudHydrated1, cloudHydrated2],
        null,
        { asOfDateKey: '2026-12-18' }
      );
      assert.equal(merged2.workoutLogs.length, 2);
      const planAfter2 = computeBenchmarkScaling(merged2.progression, merged2.workoutLogs, '2026-12-18').pushupChallengePlan;
      assert.equal(planAfter2.volumeStep, 1);
      assert.equal(planAfter2.sets, 6);
      assert.equal(planAfter2.volumeAction, 'increase');
      assert.equal(planAfter2.consecutiveQualifiedSessions, 0);
    } finally {
      mock.restore();
    }
  });

  it('10. localStorage čuva netaknutu legacy kalibraciju kao povijesni podatak (bez pretvaranja u hadExercisePain: false) i odbacuje bolnu/nevaljanu kalibraciju', () => {
    const mock = installMockLocalStorage();
    try {
      const legacyRaw = {
        variant: 'incline_pushup' as const,
        heightPreset: 'counter_table' as const,
        heightCm: 90,
        calibratedWorkingReps: 10,
        calibratedRir: 3,
        executionQuality: 'clean' as const,
        calibratedAt: '2026-12-10',
        benchmarkDateKey: '2026-12-10',
        benchmarkMaxPushups: 2,
        variantSignature: 'incline:counter_table:90cm',
      };
      const progWithLegacy: UserProgression = {
        ...makeBaseProgression(),
        benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 2 })],
        pushupRegressionCalibration: legacyRaw as unknown as PushupRegressionCalibration,
      };
      saveProgression(progWithLegacy, 'joza');
      const reloaded = loadProgression('joza');
      assert.ok(reloaded.pushupRegressionCalibration);
      assert.equal(
        'hadExercisePain' in
          (reloaded.pushupRegressionCalibration as unknown as Record<string, unknown>),
        false
      );
      assert.equal(
        preserveStoredOrLegacyPushupCalibration({ ...legacyRaw, hadExercisePain: true }),
        undefined
      );

      // Aktivni scaling tretira je isključivo kao neaktivnu legacy kalibraciju (reconfirmation_needed)
      const scaling = computeBenchmarkScaling(reloaded, [], '2026-12-18');
      assert.equal(scaling.pushupRegressionStatus, 'reconfirmation_needed');
      assert.equal(scaling.activePushupCalibration, null);
      assert.ok(scaling.legacyUnconfirmedPushupCalibration);

      // Spremanje nove eksplicitne kalibracije s hadExercisePain: false čisto je zamjenjuje
      const confirmed = makeValidInclineCalibration({
        calibratedAt: '2026-12-18',
        benchmarkDateKey: '2026-12-10',
        benchmarkMaxPushups: 2,
        hadExercisePain: false,
      });
      saveProgression({ ...reloaded, pushupRegressionCalibration: confirmed }, 'joza');
      const reloadedConfirmed = loadProgression('joza');
      assert.equal(reloadedConfirmed.pushupRegressionCalibration?.hadExercisePain, false);
      const scalingConfirmed = computeBenchmarkScaling(reloadedConfirmed, [], '2026-12-18');
      assert.equal(scalingConfirmed.pushupRegressionStatus, 'calibrated');
      assert.equal(scalingConfirmed.activePushupCalibration?.hadExercisePain, false);
    } finally {
      mock.restore();
    }
  });
});

describe('Benchmark 2.0 – O. sessionId duljina (1..64), injektivnost Firestore docId-ja i sinkronizacija pravila', () => {
  function makeSampleLog(overrides: Partial<WorkoutLog> = {}): WorkoutLog {
    return {
      schemaVersion: 2,
      dateKey: '2026-12-18',
      workoutId: 'workout_challenge',
      title: 'Dnevni Izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-12-18T10:00:00.000Z',
      durationMinutes: 12,
      userNotes: '',
      completedExerciseIds: ['chal_pushups'],
      ...overrides,
    };
  }

  it('1. najkraći dopušteni sessionId (1 znak) je valjan i proizvodi jednoznačan docId unutar Firestore granice', () => {
    assert.equal(MIN_WORKOUT_SESSION_ID_LENGTH, 1);
    for (const shortId of ['a', 'Z', '0', '_', '-']) {
      assert.equal(sanitizeWorkoutSessionId(shortId), shortId);
      const log = makeSampleLog({ sessionId: shortId });
      const docId = makeSafeLogDocId(log);
      assert.equal(docId, `2026-12-18__sid__${shortId}`);
      assert.ok(docId.length <= 128);
      assert.match(docId, /^[a-zA-Z0-9_\-]{1,128}$/);
      assert.equal(getCanonicalWorkoutLogIdentity(log), `session::2026-12-18::${shortId}`);
      assert.equal(getWorkoutLogKey(log), `2026-12-18__sid__${shortId}`);
    }
  });

  it('2. najduži dopušteni sessionId (64 znaka) je valjan, čuva se bez skraćivanja i docId ima točno 81 znak (<= 128)', () => {
    assert.equal(MAX_WORKOUT_SESSION_ID_LENGTH, 64);
    const maxId = 'a'.repeat(63) + 'Z';
    assert.equal(maxId.length, 64);
    assert.equal(sanitizeWorkoutSessionId(maxId), maxId);

    const log = makeSampleLog({
      workoutId: 'workout_' + 'w'.repeat(90),
      sessionId: maxId,
    });
    const docId = makeSafeLogDocId(log);
    assert.equal(docId, `2026-12-18__sid__${maxId}`);
    assert.equal(docId.length, 81);
    assert.ok(docId.length <= 128);
    assert.match(docId, /^[a-zA-Z0-9_\-]{1,128}$/);

    const sanitized = sanitizeWorkoutLogForFirestore(log, 'uid_max');
    assert.equal(sanitized.sessionId, maxId);
  });

  it('3. sessionId dulji od dopuštene granice (>64 znaka) ili s nevaljanim znakovima se odbija bez tihog skraćivanja', () => {
    const overlong65 = 'a'.repeat(65);
    const overlong128 = 'b'.repeat(128);
    assert.equal(sanitizeWorkoutSessionId(''), undefined);
    assert.equal(sanitizeWorkoutSessionId(overlong65), undefined);
    assert.equal(sanitizeWorkoutSessionId(overlong128), undefined);
    assert.equal(sanitizeWorkoutSessionId(' sess_padded '), undefined);
    assert.equal(sanitizeWorkoutSessionId('bad!id'), undefined);
    assert.equal(sanitizeWorkoutSessionId('bad/id'), undefined);
    assert.equal(sanitizeWorkoutSessionId(null), undefined);
    assert.equal(sanitizeWorkoutSessionId(12345), undefined);

    // sanitizeWorkoutLogForFirestore NE smije tiho skratiti overlong sessionId na 64 znaka
    const logWithOverlong = makeSampleLog({ sessionId: overlong65 });
    const sanitized = sanitizeWorkoutLogForFirestore(logWithOverlong, 'uid_overlong');
    assert.equal('sessionId' in sanitized, false);
  });

  it('4. dva dugačka sessionId-ja s istim početkom (63 znaka) i različitim završetkom nikad ne koliziraju', () => {
    const sharedPrefix63 = 'sess_20261218_workout_challenge_identical_prefix_0123456789abcd';
    assert.equal(sharedPrefix63.length, 63);
    const sidA = `${sharedPrefix63}A`;
    const sidB = `${sharedPrefix63}B`;
    assert.equal(sidA.length, 64);
    assert.equal(sidB.length, 64);

    const logA = makeSampleLog({ sessionId: sidA });
    const logB = makeSampleLog({ sessionId: sidB });

    const docIdA = makeSafeLogDocId(logA);
    const docIdB = makeSafeLogDocId(logB);
    assert.notEqual(docIdA, docIdB);
    assert.ok(docIdA.endsWith('A'));
    assert.ok(docIdB.endsWith('B'));
    assert.notEqual(getCanonicalWorkoutLogIdentity(logA), getCanonicalWorkoutLogIdentity(logB));
    assert.notEqual(getWorkoutLogKey(logA), getWorkoutLogKey(logB));

    // Delimiter-split napad (različiti workoutId + različiti sessionId koji sadrže '__') također nikad ne kolizira
    const split1 = makeSampleLog({ workoutId: 'a', sessionId: 'b__c' });
    const split2 = makeSampleLog({ workoutId: 'a__b', sessionId: 'c' });
    assert.notEqual(makeSafeLogDocId(split1), makeSafeLogDocId(split2));
    assert.notEqual(getWorkoutLogKey(split1), getWorkoutLogKey(split2));

    // Matrica injektivnosti kroz cijeli raspon duljina 1..64 i generirane ID-jeve -> 0 kolizija
    const validCandidates: Array<{ workoutId: string; sessionId: string }> = [];
    for (let len = 1; len <= MAX_WORKOUT_SESSION_ID_LENGTH; len++) {
      validCandidates.push({ workoutId: 'workout_challenge', sessionId: 'x'.repeat(len) });
      if (len >= 2) {
        validCandidates.push({
          workoutId: 'workout_challenge',
          sessionId: `${'x'.repeat(len - 1)}y`,
        });
      }
    }
    for (let i = 0; i < 200; i++) {
      const generated = generateWorkoutSessionId(
        '2026-12-18',
        `very_long_workout_identifier_number_${i}_${'z'.repeat(80)}`
      );
      assert.ok(
        generated.length >= MIN_WORKOUT_SESSION_ID_LENGTH &&
          generated.length <= MAX_WORKOUT_SESSION_ID_LENGTH,
        `Generated sessionId must fit 1..64 chars, got ${generated.length}`
      );
      assert.equal(sanitizeWorkoutSessionId(generated), generated);
      validCandidates.push({ workoutId: 'workout_challenge', sessionId: generated });
    }

    const docIdSet = new Set<string>();
    const logKeySet = new Set<string>();
    const identitySet = new Set<string>();
    for (const c of validCandidates) {
      const l = makeSampleLog({ workoutId: c.workoutId, sessionId: c.sessionId });
      const docId = makeSafeLogDocId(l);
      assert.ok(docId.length <= 128);
      assert.match(docId, /^[a-zA-Z0-9_\-]{1,128}$/);
      docIdSet.add(docId);
      logKeySet.add(getWorkoutLogKey(l));
      identitySet.add(getCanonicalWorkoutLogIdentity(l));
    }
    assert.equal(docIdSet.size, validCandidates.length);
    assert.equal(logKeySet.size, validCandidates.length);
    assert.equal(identitySet.size, validCandidates.length);
  });

  it('5. ponovljeno generiranje document ID-ja za isti sessionId je 100% determinističko', () => {
    const sid = 'sess_20261218_stable_determinism_01';
    const log = makeSampleLog({ sessionId: sid });
    const firstDocId = makeSafeLogDocId(log);
    const firstBundle = buildNormalizedWorkoutLogBundle(log, 'uid_det');
    for (let i = 0; i < 10; i++) {
      assert.equal(makeSafeLogDocId(log), firstDocId);
      assert.equal(buildNormalizedWorkoutLogBundle(log, 'uid_det').logId, firstDocId);
      assert.equal(firstBundle.logId, firstDocId);
    }
  });

  it('6. uređivanje postojeće sesije čuva isti sessionId i isti Firestore document ID', () => {
    const baseProg: UserProgression = {
      ...makeBaseProgression(),
      benchmarkHistory: [makeValidBenchmark('2026-12-10', { maxPushups: 8 })],
    };
    const workout = getWorkoutDatabase(baseProg, [], '2026-12-18').find(
      w => w.type === 'challenge'
    )!;
    const today: TodayState = {
      dateKey: '2026-12-18',
      workoutId: workout.id,
      completedExerciseIds: ['chal_pushups'],
      exerciseReps: {},
    };

    const initialLog = buildReliableWorkoutLog({
      dateKey: '2026-12-18',
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: today,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Inicijalna bilješka',
      durationMinutes: 10,
    });
    assert.ok(initialLog.sessionId);
    assert.ok(initialLog.sessionId!.length <= MAX_WORKOUT_SESSION_ID_LENGTH);

    const editedLog = buildReliableWorkoutLog({
      dateKey: '2026-12-18',
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: today,
      difficulty: 'too_easy',
      painRating: 1,
      userNotes: 'Ažurirana bilješka nakon uređivanja',
      durationMinutes: 14,
      existingCompletedLog: initialLog,
    });

    assert.equal(editedLog.sessionId, initialLog.sessionId);
    assert.equal(makeSafeLogDocId(editedLog), makeSafeLogDocId(initialLog));
    assert.equal(getWorkoutLogKey(editedLog), getWorkoutLogKey(initialLog));
    assert.equal(
      getCanonicalWorkoutLogIdentity(editedLog),
      getCanonicalWorkoutLogIdentity(initialLog)
    );
  });

  it('7. local/cloud round-trip preko persistWorkoutLogWithAdapter, reassemble i mergeCloudAndLocalData čuva isti sessionId i docId', async () => {
    const sid = 'sess_20261218_rt_' + 'k'.repeat(47);
    assert.equal(sid.length, 64);
    const localLog = makeSampleLog({
      sessionId: sid,
      performedExercises: [
        {
          exerciseId: 'chal_pushups',
          name: 'Standardni sklekovi na podu kroz dan',
          status: 'completed',
          plannedSets: 5,
          completedSets: 5,
          actualCount: 15,
          executionQuality: 'clean',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
          sets: [1, 2, 3, 4, 5].map(setNumber => ({
            setNumber,
            status: 'completed' as const,
            reps: 3,
            rir: 4,
            load: { type: 'bodyweight' as const, label: STANDARD_FLOOR_LOAD_LABEL },
          })),
        },
      ],
    });

    const expectedDocId = makeSafeLogDocId(localLog);
    assert.equal(expectedDocId, `2026-12-18__sid__${sid}`);

    const stored: { parent: Record<string, unknown> | null } = { parent: null };
    const storedPe: Array<{ id: string; data: Record<string, unknown> }> = [];
    const storedSets: Array<{ id: string; data: Record<string, unknown> }> = [];
    const storedPain: Array<{ id: string; data: Record<string, unknown> }> = [];

    const adapter: WorkoutLogPersistenceAdapter = {
      getExistingParent: async () => stored.parent,
      createAtomicSingleBatch: async (parentPayload, childOps) => {
        stored.parent = parentPayload;
        for (const op of childOps) {
          if (op.subcollection === 'performedExercises') storedPe.push({ id: op.docId, data: op.payload });
          if (op.subcollection === 'sets') storedSets.push({ id: op.docId, data: op.payload });
          if (op.subcollection === 'painEvents') storedPain.push({ id: op.docId, data: op.payload });
        }
      },
      createParentDoc: async parentPayload => {
        stored.parent = parentPayload;
      },
      finalizeParentComplete: async () => {},
      updateParentDoc: async parentPayload => {
        stored.parent = parentPayload;
      },
      fetchAllExistingChildren: async () => ({
        performedExercises: { docs: storedPe, complete: true },
        sets: { docs: storedSets, complete: true },
        painEvents: { docs: storedPain, complete: true },
      }),
      commitChildUpsertBatches: async () => {},
      commitChildDeleteBatches: async () => {},
      createServerTimestamp: () => 'SERVER_TS',
    };

    const persistRes = await persistWorkoutLogWithAdapter({
      log: localLog,
      ownerId: 'uid_rt',
      logId: expectedDocId,
      adapter,
    });
    assert.equal(persistRes.outcome, 'created_atomic');
    assert.equal(persistRes.finalizedComplete, true);
    assert.ok(stored.parent);
    assert.equal(stored.parent.sessionId, sid);
    assert.equal(storedPe.length, 1);
    assert.equal(storedPe[0].data.logId, expectedDocId);
    assert.equal(storedSets.length, 5);
    assert.equal(storedSets[0].data.logId, expectedDocId);

    const cloudReassembled = reassembleWorkoutLogFromSubcollections(stored.parent, {
      performedExercises: storedPe.map(d => d.data),
      sets: storedSets.map(d => d.data),
      painEvents: storedPain.map(d => d.data),
    });
    assert.equal(cloudReassembled.sessionId, sid);
    assert.equal(makeSafeLogDocId(cloudReassembled), expectedDocId);
    assert.equal(getWorkoutLogKey(cloudReassembled), getWorkoutLogKey(localLog));

    const baseProg = makeBaseProgression();
    const dummyToday: TodayState = {
      dateKey: '2026-12-18',
      completedExerciseIds: [],
      exerciseReps: {},
    };
    const merged = mergeCloudAndLocalData(
      baseProg,
      [localLog],
      dummyToday,
      baseProg,
      [cloudReassembled],
      null,
      { asOfDateKey: '2026-12-18' }
    );
    assert.equal(merged.workoutLogs.length, 1);
    assert.equal(merged.workoutLogs[0].sessionId, sid);
    assert.equal(makeSafeLogDocId(merged.workoutLogs[0]), expectedDocId);
  });

  it('8–9. legacy log bez sessionId-ja zadržava nepromijenjeni legacy docId i deterministički identitet bez izmišljanja ID-a', () => {
    const legacyLog = makeSampleLog({
      dateKey: '2026-11-13',
      workoutId: 'workout_back_bulletproof_primary_2026-11-13',
    });
    assert.equal(legacyLog.sessionId, undefined);
    assert.equal(
      makeSafeLogDocId(legacyLog),
      '2026-11-13__workout_back_bulletproof_primary_2026-11-13'
    );
    assert.equal(
      getWorkoutLogKey(legacyLog),
      '2026-11-13_workout_back_bulletproof_primary_2026-11-13'
    );
    assert.equal(
      getCanonicalWorkoutLogIdentity(legacyLog),
      'legacy::2026-11-13__workout_back_bulletproof_primary_2026-11-13'
    );

    const sanitized = sanitizeWorkoutLogForFirestore(legacyLog, 'uid_legacy');
    assert.equal('sessionId' in sanitized, false);
    const deserialized = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(deserialized.sessionId, undefined);
    assert.equal(makeSafeLogDocId(deserialized), makeSafeLogDocId(legacyLog));
  });

  it('10. Firestore pravila (firestore.rules) i firebase-blueprint.json sinkronizirano ograničavaju sessionId na 1..64 znaka i odbijaju nevaljane vrijednosti', () => {
    const rulesSrc = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const blueprint = JSON.parse(
      readFileSync(resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8')
    );

    assert.ok(
      rulesSrc.includes(
        "function isValidWorkoutSessionId(id) {\n      return id is string && id.size() >= 1 && id.size() <= 64 && id.matches('^[a-zA-Z0-9_\\\\-]+$');\n    }"
      ),
      'firestore.rules must enforce isValidWorkoutSessionId with 1..64 length and ^[a-zA-Z0-9_\\-]+$ regex'
    );
    assert.ok(
      rulesSrc.includes("&& (!('sessionId' in data) || isValidWorkoutSessionId(data.sessionId))"),
      'isValidWorkoutLog must validate optional sessionId via isValidWorkoutSessionId'
    );

    const bpSessionId = blueprint.entities.WorkoutLogDoc.properties.sessionId;
    assert.equal(bpSessionId.minLength, MIN_WORKOUT_SESSION_ID_LENGTH);
    assert.equal(bpSessionId.maxLength, MAX_WORKOUT_SESSION_ID_LENGTH);
    assert.equal(bpSessionId.pattern, '^[a-zA-Z0-9_\\-]+$');
  });
});

// ============================================================================
// Block P: Migracija prethodnog Firestore sessionId formata (`__${workout}__${sid}` -> `__sid__${sid}`)
// ============================================================================
describe('Benchmark 2.0 – P. Migracija prethodnog Firestore sessionId formata, idempotentnost, brisanje i povijesni 65..128 ID-jevi', () => {
  interface MockTimestamp {
    seconds: number;
    nanoseconds: number;
    toMillis: () => number;
  }

  function makeMockTimestamp(iso: string): MockTimestamp {
    const ms = Date.parse(iso);
    return {
      seconds: Math.floor(ms / 1000),
      nanoseconds: (ms % 1000) * 1_000_000,
      toMillis: () => ms,
    };
  }

  interface StoredDocEntry {
    parent: Record<string, unknown>;
    performedExercises: Map<string, Record<string, unknown>>;
    sets: Map<string, Record<string, unknown>>;
    painEvents: Map<string, Record<string, unknown>>;
  }

  interface StoreOpRecord {
    op:
      | 'write_parent_atomic'
      | 'write_parent_create'
      | 'write_parent_update'
      | 'finalize_complete'
      | 'write_child_batch'
      | 'delete_child_batch'
      | 'verify_read_parent'
      | 'verify_read_children'
      | 'delete_child'
      | 'delete_parent';
    docId: string;
    detail?: string;
  }

  function createInMemoryWorkoutLogsStore(ownerId = 'uid_mig') {
    const docs = new Map<string, StoredDocEntry>();
    const ops: StoreOpRecord[] = [];
    let nowIso = '2026-12-20T12:00:00.000Z';

    const faultHooks: {
      failCanonicalWrite?: boolean;
      leaveCanonicalWritingAfterCreate?: boolean;
      failOnDeleteDocId?: string | null;
      dropChildOnVerifyForDocId?: string | null;
    } = {};

    const seedFromLog = (
      log: WorkoutLog,
      docId: string,
      opts?: {
        createdAtIso?: string;
        updatedAtIso?: string;
        detailsStatus?: 'complete' | 'writing';
        preserveHistoricalSessionId?: boolean;
      }
    ) => {
      const createdAt = makeMockTimestamp(opts?.createdAtIso ?? '2026-12-10T09:00:00.000Z');
      const updatedAt = makeMockTimestamp(opts?.updatedAtIso ?? opts?.createdAtIso ?? '2026-12-10T09:00:00.000Z');
      const bundle = buildNormalizedWorkoutLogBundle(log, ownerId, docId);
      const parent: Record<string, unknown> = {
        ...bundle.parentDoc,
        ...(opts?.preserveHistoricalSessionId && log.sessionId ? { sessionId: log.sessionId } : {}),
        detailsStatus: opts?.detailsStatus ?? 'complete',
        createdAt,
        updatedAt,
      };
      const peMap = new Map<string, Record<string, unknown>>();
      const setMap = new Map<string, Record<string, unknown>>();
      const painMap = new Map<string, Record<string, unknown>>();

      for (const pe of bundle.performedExercises) {
        peMap.set(pe.docId, { ...pe.data, createdAt, updatedAt });
      }
      for (const s of bundle.sets) {
        setMap.set(s.docId, { ...s.data, createdAt, updatedAt });
      }
      for (const p of bundle.painEvents) {
        painMap.set(p.docId, { ...p.data, createdAt, updatedAt });
      }
      docs.set(docId, {
        parent,
        performedExercises: peMap,
        sets: setMap,
        painEvents: painMap,
      });
    };

    const listParentSnapshots = () =>
      Array.from(docs.entries())
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([id, entry]) => ({ id, data: { ...entry.parent } }));

    const makePersistenceAdapter = (logId: string): WorkoutLogPersistenceAdapter => ({
      getExistingParent: async () => {
        const entry = docs.get(logId);
        return entry ? { ...entry.parent } : null;
      },
      createAtomicSingleBatch: async (parentPayload, childOps) => {
        if (faultHooks.failCanonicalWrite) {
          throw new Error('INJECTED_CANONICAL_WRITE_FAILURE');
        }
        ops.push({ op: 'write_parent_atomic', docId: logId });
        const peMap = new Map<string, Record<string, unknown>>();
        const setMap = new Map<string, Record<string, unknown>>();
        const painMap = new Map<string, Record<string, unknown>>();
        for (const op of childOps) {
          if (op.subcollection === 'performedExercises') peMap.set(op.docId, { ...op.payload });
          if (op.subcollection === 'sets') setMap.set(op.docId, { ...op.payload });
          if (op.subcollection === 'painEvents') painMap.set(op.docId, { ...op.payload });
        }
        const effectiveParent = faultHooks.leaveCanonicalWritingAfterCreate
          ? { ...parentPayload, detailsStatus: 'writing' }
          : { ...parentPayload };
        docs.set(logId, {
          parent: effectiveParent,
          performedExercises: peMap,
          sets: setMap,
          painEvents: painMap,
        });
        if (faultHooks.leaveCanonicalWritingAfterCreate) {
          throw new Error('INJECTED_INTERRUPTION_LEAVING_WRITING');
        }
      },
      createParentDoc: async parentPayload => {
        if (faultHooks.failCanonicalWrite) {
          throw new Error('INJECTED_CANONICAL_WRITE_FAILURE');
        }
        ops.push({ op: 'write_parent_create', docId: logId });
        docs.set(logId, {
          parent: { ...parentPayload },
          performedExercises: new Map(),
          sets: new Map(),
          painEvents: new Map(),
        });
      },
      finalizeParentComplete: async () => {
        ops.push({ op: 'finalize_complete', docId: logId });
        const entry = docs.get(logId);
        if (entry) {
          entry.parent = { ...entry.parent, detailsStatus: 'complete', updatedAt: makeMockTimestamp(nowIso) };
        }
      },
      updateParentDoc: async parentPayload => {
        if (faultHooks.failCanonicalWrite) {
          throw new Error('INJECTED_CANONICAL_UPDATE_FAILURE');
        }
        ops.push({ op: 'write_parent_update', docId: logId });
        const existing = docs.get(logId);
        const createdAt = existing?.parent.createdAt ?? makeMockTimestamp(nowIso);
        if (existing) {
          existing.parent = { ...parentPayload, createdAt };
        } else {
          docs.set(logId, {
            parent: { ...parentPayload, createdAt },
            performedExercises: new Map(),
            sets: new Map(),
            painEvents: new Map(),
          });
        }
      },
      fetchAllExistingChildren: async () => {
        const entry = docs.get(logId);
        return {
          performedExercises: {
            docs: entry ? Array.from(entry.performedExercises.entries()).map(([id, data]) => ({ id, data })) : [],
            complete: true,
          },
          sets: {
            docs: entry ? Array.from(entry.sets.entries()).map(([id, data]) => ({ id, data })) : [],
            complete: true,
          },
          painEvents: {
            docs: entry ? Array.from(entry.painEvents.entries()).map(([id, data]) => ({ id, data })) : [],
            complete: true,
          },
        };
      },
      commitChildUpsertBatches: async batches => {
        const total = batches.reduce((acc, b) => acc + b.length, 0);
        ops.push({ op: 'write_child_batch', docId: logId, detail: `count=${total}` });
        const entry = docs.get(logId);
        if (!entry) return;
        for (const batch of batches) {
          for (const op of batch) {
            if (op.subcollection === 'performedExercises') entry.performedExercises.set(op.docId, { ...op.payload });
            if (op.subcollection === 'sets') entry.sets.set(op.docId, { ...op.payload });
            if (op.subcollection === 'painEvents') entry.painEvents.set(op.docId, { ...op.payload });
          }
        }
      },
      commitChildDeleteBatches: async batches => {
        const total = batches.reduce((acc, b) => acc + b.length, 0);
        ops.push({ op: 'delete_child_batch', docId: logId, detail: `count=${total}` });
        const entry = docs.get(logId);
        if (!entry) return;
        for (const batch of batches) {
          for (const op of batch) {
            if (op.subcollection === 'performedExercises') entry.performedExercises.delete(op.docId);
            if (op.subcollection === 'sets') entry.sets.delete(op.docId);
            if (op.subcollection === 'painEvents') entry.painEvents.delete(op.docId);
          }
        }
      },
      createServerTimestamp: () => makeMockTimestamp(nowIso),
    });

    const deleteDocAndChildren = async (docId: string) => {
      if (faultHooks.failOnDeleteDocId === docId) {
        throw new Error(`INJECTED_DELETE_FAILURE:${docId}`);
      }
      const entry = docs.get(docId);
      if (!entry) {
        return { deletedChildCount: 0, deletedParent: false };
      }
      let deletedChildCount = 0;
      for (const peId of Array.from(entry.performedExercises.keys())) {
        entry.performedExercises.delete(peId);
        deletedChildCount += 1;
        ops.push({ op: 'delete_child', docId, detail: `performedExercises/${peId}` });
      }
      for (const sId of Array.from(entry.sets.keys())) {
        entry.sets.delete(sId);
        deletedChildCount += 1;
        ops.push({ op: 'delete_child', docId, detail: `sets/${sId}` });
      }
      for (const pId of Array.from(entry.painEvents.keys())) {
        entry.painEvents.delete(pId);
        deletedChildCount += 1;
        ops.push({ op: 'delete_child', docId, detail: `painEvents/${pId}` });
      }
      docs.delete(docId);
      ops.push({ op: 'delete_parent', docId });
      return { deletedChildCount, deletedParent: true };
    };

    const migrationAdapter: WorkoutLogMigrationAdapter = {
      getParentDoc: async docId => {
        ops.push({ op: 'verify_read_parent', docId });
        const entry = docs.get(docId);
        return entry ? { ...entry.parent } : null;
      },
      fetchAllChildren: async docId => {
        ops.push({ op: 'verify_read_children', docId });
        const entry = docs.get(docId);
        const setsList = entry ? Array.from(entry.sets.entries()).map(([id, data]) => ({ id, data })) : [];
        const adjustedSets =
          faultHooks.dropChildOnVerifyForDocId === docId ? setsList.slice(0, Math.max(0, setsList.length - 1)) : setsList;
        return {
          performedExercises: {
            docs: entry ? Array.from(entry.performedExercises.entries()).map(([id, data]) => ({ id, data })) : [],
            complete: true,
          },
          sets: {
            docs: adjustedSets,
            complete: true,
          },
          painEvents: {
            docs: entry ? Array.from(entry.painEvents.entries()).map(([id, data]) => ({ id, data })) : [],
            complete: true,
          },
        };
      },
      persistToDocId: async ({ log, logId, sourceProvenance, preservedTimestamps }) =>
        persistWorkoutLogWithAdapter({
          log,
          ownerId,
          logId,
          adapter: makePersistenceAdapter(logId),
          sourceProvenance,
          preservedTimestamps,
        }),
      deleteDocAndChildren,
    };

    const deletionAdapter: WorkoutLogDeletionAdapter = {
      getParentDoc: async docId => {
        const entry = docs.get(docId);
        return entry ? { ...entry.parent } : null;
      },
      listAllParentDocs: async () => listParentSnapshots(),
      deleteDocAndChildren,
    };

    return {
      docs,
      ops,
      faultHooks,
      setNowIso: (iso: string) => {
        nowIso = iso;
      },
      seedFromLog,
      listParentSnapshots,
      migrationAdapter,
      deletionAdapter,
    };
  }

  function makeRichChallengeLog(overrides: Partial<WorkoutLog> = {}): WorkoutLog {
    return {
      sessionId: 'sess_20261218_alpha01',
      dateKey: '2026-12-18',
      workoutId: 'workout_challenge',
      title: 'Dnevni Izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-12-18T17:15:00.000Z',
      durationMinutes: 14,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Čiste serije kroz dan',
      completedExerciseIds: ['chal_pushups', 'chal_wt'],
      challengeRepsCompleted: 15,
      modeUsed: 'standard',
      rpe: 6,
      metrics: {
        volumeVsPlan: 'as_planned',
        actualDurationSec: 840,
      },
      schemaVersion: 2,
      performedExercises: [
        {
          exerciseId: 'chal_pushups',
          name: 'Standardni sklekovi na podu kroz dan',
          status: 'completed',
          plannedSets: 5,
          completedSets: 5,
          actualCount: 15,
          rpe: 6,
          executionQuality: 'clean',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
          sets: [1, 2, 3, 4, 5].map(setNumber => ({
            setNumber,
            status: 'completed' as const,
            reps: 3,
            rir: 4,
            load: { type: 'bodyweight' as const, label: STANDARD_FLOOR_LOAD_LABEL },
          })),
          painEvents: [
            {
              location: 'shoulder',
              side: 'left',
              intensity: 2,
              onset: 'during_exercise',
              setNumber: 3,
              note: 'Blaga zategnutost ramena',
            },
          ],
        },
        {
          exerciseId: 'chal_wt',
          name: 'W-T aktivacija lopatica',
          status: 'completed',
          plannedSets: 5,
          completedSets: 5,
          actualCount: 50,
          executionQuality: 'clean',
          sets: [1, 2, 3, 4, 5].map(setNumber => ({
            setNumber,
            status: 'completed' as const,
            reps: 10,
            rir: 5,
          })),
        },
      ],
      ...overrides,
    };
  }

  it('1–2. stari format (__workout__sessionId) migrira u kanonski __sid__ format, čuva parent polja, timestampove i sve 3 child podkolekcije, uz strogi redoslijed write -> verify -> delete_child -> delete_parent', async () => {
    const store = createInMemoryWorkoutLogsStore('uid_p1');
    const log = makeRichChallengeLog({ sessionId: 'sess_20261218_old_to_new' });
    const oldDocId = makePreviousSessionLogDocId(log)!;
    const canonicalDocId = makeSafeLogDocId(log);

    assert.equal(oldDocId, '2026-12-18__workout_challenge__sess_20261218_old_to_new');
    assert.equal(canonicalDocId, '2026-12-18__sid__sess_20261218_old_to_new');
    assert.equal(isPreviousFormatSessionDocId(oldDocId, log), true);
    assert.equal(isPreviousFormatSessionDocId(canonicalDocId, log), false);

    store.seedFromLog(log, oldDocId, {
      createdAtIso: '2026-12-18T17:15:10.000Z',
      updatedAtIso: '2026-12-18T17:20:00.000Z',
    });

    const report = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p1',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [],
      adapter: store.migrationAdapter,
    });

    assert.equal(report.migratedCount, 1);
    assert.equal(report.failedCount, 0);
    assert.equal(report.deferredCount, 0);
    assert.equal(report.entries[0].status, 'migrated_created');
    assert.equal(report.entries[0].deletedOldDoc, true);

    // Stari dokument više ne postoji; postoji isključivo kanonski dokument
    assert.equal(store.docs.has(oldDocId), false);
    assert.equal(store.docs.has(canonicalDocId), true);
    assert.equal(report.finalLogSnapshots.length, 1);
    assert.equal(report.finalLogSnapshots[0].id, canonicalDocId);

    const canonicalEntry = store.docs.get(canonicalDocId)!;
    assert.equal(canonicalEntry.parent.sessionId, log.sessionId);
    assert.equal(canonicalEntry.parent.completedAt, log.completedAt);
    assert.equal(canonicalEntry.parent.durationMinutes, 14);
    assert.equal(canonicalEntry.parent.userNotes, 'Čiste serije kroz dan');
    assert.equal(canonicalEntry.parent.challengeRepsCompleted, 15);
    assert.equal(canonicalEntry.parent.rpe, 6);
    assert.equal(canonicalEntry.parent.detailsMode, 'normalized');
    assert.equal(canonicalEntry.parent.detailsStatus, 'complete');
    assert.equal(
      (canonicalEntry.parent.createdAt as MockTimestamp).toMillis(),
      Date.parse('2026-12-18T17:15:10.000Z')
    );
    assert.equal(
      (canonicalEntry.parent.updatedAt as MockTimestamp).toMillis(),
      Date.parse('2026-12-18T17:20:00.000Z')
    );

    // Sve 3 child podkolekcije očuvane i vezane uz canonicalDocId
    assert.equal(canonicalEntry.performedExercises.size, 2);
    assert.equal(canonicalEntry.sets.size, 10);
    assert.equal(canonicalEntry.painEvents.size, 1);
    for (const child of [
      ...canonicalEntry.performedExercises.values(),
      ...canonicalEntry.sets.values(),
      ...canonicalEntry.painEvents.values(),
    ]) {
      assert.equal(child.logId, canonicalDocId);
    }

    // Reassembly vraća identične podatke uključujući variantSignature, RIR i painEvents
    const reassembled = reassembleWorkoutLogFromSubcollections(canonicalEntry.parent, {
      performedExercises: Array.from(canonicalEntry.performedExercises.values()),
      sets: Array.from(canonicalEntry.sets.values()),
      painEvents: Array.from(canonicalEntry.painEvents.values()),
    });
    assert.equal(reassembled.sessionId, log.sessionId);
    assert.equal(reassembled.performedExercises?.length, 2);
    assert.equal(
      reassembled.performedExercises?.[0].variantSignature,
      PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR
    );
    assert.equal(reassembled.performedExercises?.[0].sets?.length, 5);
    assert.equal(reassembled.performedExercises?.[0].sets?.[0].rir, 4);
    assert.equal(reassembled.performedExercises?.[0].painEvents?.length, 1);
    assert.equal(reassembled.performedExercises?.[0].painEvents?.[0].location, 'shoulder');

    // Provjera strogog poretka operacija: write canonical -> verify canonical -> delete old children -> delete old parent
    const writeIdx = store.ops.findIndex(
      o => o.op === 'write_parent_atomic' && o.docId === canonicalDocId
    );
    const verifyParentIdx = store.ops.findIndex(
      (o, i) => i > writeIdx && o.op === 'verify_read_parent' && o.docId === canonicalDocId
    );
    const verifyChildrenIdx = store.ops.findIndex(
      (o, i) => i > verifyParentIdx && o.op === 'verify_read_children' && o.docId === canonicalDocId
    );
    const firstDeleteChildIdx = store.ops.findIndex(
      o => o.op === 'delete_child' && o.docId === oldDocId
    );
    const lastDeleteChildIdx = store.ops.reduce(
      (acc, o, i) => (o.op === 'delete_child' && o.docId === oldDocId ? i : acc),
      -1
    );
    const deleteParentIdx = store.ops.findIndex(
      o => o.op === 'delete_parent' && o.docId === oldDocId
    );

    assert.ok(writeIdx >= 0, 'Canonical write mora biti zabilježen');
    assert.ok(verifyParentIdx > writeIdx, 'Verifikacija kanonskog parenta mora ići nakon upisa');
    assert.ok(
      verifyChildrenIdx > verifyParentIdx,
      'Verifikacija child podkolekcija mora ići prije brisanja'
    );
    assert.ok(
      firstDeleteChildIdx > verifyChildrenIdx,
      'Brisanje starih child dokumenata smije krenuti tek nakon potpune verifikacije'
    );
    assert.ok(
      deleteParentIdx > lastDeleteChildIdx,
      'Brisanje starog parenta mora biti zadnje (nakon svih child dokumenata)'
    );
  });

  it('3. prekinuta migracija (A: canonical ostane u writing; B: greška pri brisanju starog) čuva stari dokument i čisto se dovršava na sljedećem pokretanju', async () => {
    // Scenarij 3A: Prekid usred upisa ostavlja canonical u detailsStatus='writing'
    const storeA = createInMemoryWorkoutLogsStore('uid_p3a');
    const logA = makeRichChallengeLog({ sessionId: 'sess_20261218_interrupt_a' });
    const oldDocIdA = makePreviousSessionLogDocId(logA)!;
    const canonicalDocIdA = makeSafeLogDocId(logA);
    storeA.seedFromLog(logA, oldDocIdA);

    storeA.faultHooks.leaveCanonicalWritingAfterCreate = true;
    const runA1 = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p3a',
      allLogSnapshots: storeA.listParentSnapshots(),
      localLogs: [],
      adapter: storeA.migrationAdapter,
    });

    assert.equal(runA1.failedCount, 1);
    assert.equal(runA1.entries[0].deletedOldDoc, false);
    assert.equal(storeA.docs.has(oldDocIdA), true, 'Stari doc MORA ostati netaknut pri prekidu');
    assert.equal(storeA.docs.get(canonicalDocIdA)?.parent.detailsStatus, 'writing');

    // Drugo pokretanje nakon oporavka mreže: obnavlja canonical -> complete, verificira i briše stari
    storeA.faultHooks.leaveCanonicalWritingAfterCreate = false;
    const runA2 = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p3a',
      allLogSnapshots: storeA.listParentSnapshots(),
      localLogs: [],
      adapter: storeA.migrationAdapter,
    });

    assert.equal(runA2.migratedCount, 1);
    assert.equal(runA2.failedCount, 0);
    assert.equal(runA2.entries[0].status, 'migrated_recovered_writing');
    assert.equal(runA2.entries[0].deletedOldDoc, true);
    assert.equal(storeA.docs.has(oldDocIdA), false);
    assert.equal(storeA.docs.get(canonicalDocIdA)?.parent.detailsStatus, 'complete');
    assert.equal(storeA.docs.get(canonicalDocIdA)?.sets.size, 10);

    // Scenarij 3B: Canonical je uspješno upisan i verificiran, ali brisanje starog doca padne
    const storeB = createInMemoryWorkoutLogsStore('uid_p3b');
    const logB = makeRichChallengeLog({ sessionId: 'sess_20261218_interrupt_b' });
    const oldDocIdB = makePreviousSessionLogDocId(logB)!;
    const canonicalDocIdB = makeSafeLogDocId(logB);
    storeB.seedFromLog(logB, oldDocIdB);

    storeB.faultHooks.failOnDeleteDocId = oldDocIdB;
    const runB1 = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p3b',
      allLogSnapshots: storeB.listParentSnapshots(),
      localLogs: [],
      adapter: storeB.migrationAdapter,
    });
    assert.equal(runB1.failedCount, 1);
    assert.equal(storeB.docs.has(canonicalDocIdB), true);
    assert.equal(storeB.docs.get(canonicalDocIdB)?.parent.detailsStatus, 'complete');
    assert.equal(storeB.docs.has(oldDocIdB), true);

    // Drugo pokretanje dovršava deduplikaciju bez nepotrebnog ponovnog pisanja canonical doca
    storeB.faultHooks.failOnDeleteDocId = null;
    storeB.ops.length = 0;
    const runB2 = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p3b',
      allLogSnapshots: storeB.listParentSnapshots(),
      localLogs: [],
      adapter: storeB.migrationAdapter,
    });
    assert.equal(runB2.deduplicatedCount, 1);
    assert.equal(runB2.entries[0].status, 'deduplicated_kept_canonical');
    assert.equal(runB2.entries[0].deletedOldDoc, true);
    assert.equal(storeB.docs.has(oldDocIdB), false);
    assert.equal(storeB.docs.has(canonicalDocIdB), true);
    assert.equal(
      storeB.ops.some(o => o.op === 'write_parent_update' || o.op === 'write_parent_atomic'),
      false,
      'Već kompletan kanonski doc ne smije se nepotrebno prepisivati'
    );
  });

  it('4. idempotentnost: drugo pokretanje migracije nad već migriranim podacima ne radi nikakve upise ni brisanja', async () => {
    const store = createInMemoryWorkoutLogsStore('uid_p4');
    const log = makeRichChallengeLog({ sessionId: 'sess_20261218_idempotent' });
    const oldDocId = makePreviousSessionLogDocId(log)!;
    store.seedFromLog(log, oldDocId);

    const first = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p4',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [],
      adapter: store.migrationAdapter,
    });
    assert.equal(first.migratedCount, 1);

    store.ops.length = 0;
    const second = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p4',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [],
      adapter: store.migrationAdapter,
    });

    assert.equal(second.migratedCount, 0);
    assert.equal(second.deduplicatedCount, 0);
    assert.equal(second.deferredCount, 0);
    assert.equal(second.failedCount, 0);
    assert.equal(second.entries.length, 0);
    assert.equal(store.ops.length, 0, 'Drugi prolaz mora biti čisti no-op (0 upisa, 0 brisanja)');
    assert.equal(store.docs.size, 1);
  });

  it('5. postojeći noviji/bogatiji kanonski zapis NE smije biti prebrisan starijim zapisom iz starog formata', async () => {
    const store = createInMemoryWorkoutLogsStore('uid_p5');
    const oldLog = makeRichChallengeLog({
      sessionId: 'sess_20261218_keep_newer',
      userNotes: 'Stara bilješka',
      durationMinutes: 10,
      completedAt: '2026-12-18T17:00:00.000Z',
    });
    const newerCanonicalLog = makeRichChallengeLog({
      sessionId: 'sess_20261218_keep_newer',
      userNotes: 'Novija kanonska bilješka nakon uređivanja',
      durationMinutes: 18,
      completedAt: '2026-12-18T17:00:00.000Z',
    });

    const oldDocId = makePreviousSessionLogDocId(oldLog)!;
    const canonicalDocId = makeSafeLogDocId(newerCanonicalLog);

    store.seedFromLog(oldLog, oldDocId, {
      createdAtIso: '2026-12-18T17:00:00.000Z',
      updatedAtIso: '2026-12-18T17:05:00.000Z',
    });
    store.seedFromLog(newerCanonicalLog, canonicalDocId, {
      createdAtIso: '2026-12-18T17:00:00.000Z',
      updatedAtIso: '2026-12-18T19:30:00.000Z',
    });

    const report = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p5',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [],
      adapter: store.migrationAdapter,
    });

    assert.equal(report.deduplicatedCount, 1);
    assert.equal(report.entries[0].status, 'deduplicated_kept_canonical');
    assert.equal(store.docs.has(oldDocId), false);
    assert.equal(store.docs.has(canonicalDocId), true);
    assert.equal(
      store.docs.get(canonicalDocId)?.parent.userNotes,
      'Novija kanonska bilješka nakon uređivanja'
    );
    assert.equal(store.docs.get(canonicalDocId)?.parent.durationMinutes, 18);
  });

  it('6. nepotpun kanonski zapis (verifikacija faila / writing) i nepotpun stari zapis (writing bez pouzdanog izvora) NE smiju izazvati brisanje starog dokumenta', async () => {
    // 6A: Verifikacija canonical child podkolekcije ne prolazi -> stari doc ostaje netaknut
    const storeA = createInMemoryWorkoutLogsStore('uid_p6a');
    const logA = makeRichChallengeLog({ sessionId: 'sess_20261218_verify_fail' });
    const oldDocIdA = makePreviousSessionLogDocId(logA)!;
    const canonicalDocIdA = makeSafeLogDocId(logA);
    storeA.seedFromLog(logA, oldDocIdA);
    storeA.faultHooks.dropChildOnVerifyForDocId = canonicalDocIdA;

    const repA = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p6a',
      allLogSnapshots: storeA.listParentSnapshots(),
      localLogs: [],
      adapter: storeA.migrationAdapter,
    });

    assert.equal(repA.deferredCount, 1);
    assert.equal(repA.entries[0].status, 'deferred_incomplete_target');
    assert.equal(repA.entries[0].deletedOldDoc, false);
    assert.equal(storeA.docs.has(oldDocIdA), true, 'Bez prošle verifikacije stari doc se NE smije obrisati');

    // 6B: Stari doc je u detailsStatus: 'writing' bez pouzdanog lokalnog zapisa -> odgođeno, 0 upisa i 0 brisanja
    const storeB = createInMemoryWorkoutLogsStore('uid_p6b');
    const logB = makeRichChallengeLog({ sessionId: 'sess_20261218_old_writing' });
    const oldDocIdB = makePreviousSessionLogDocId(logB)!;
    storeB.seedFromLog(logB, oldDocIdB, { detailsStatus: 'writing' });

    const repB = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p6b',
      allLogSnapshots: storeB.listParentSnapshots(),
      localLogs: [],
      adapter: storeB.migrationAdapter,
    });

    assert.equal(repB.deferredCount, 1);
    assert.equal(repB.entries[0].status, 'deferred_incomplete_source');
    assert.equal(repB.entries[0].deletedOldDoc, false);
    assert.equal(storeB.docs.has(oldDocIdB), true);
    assert.equal(storeB.docs.has(makeSafeLogDocId(logB)), false);

    // 6C: Kanonski doc je u detailsStatus: 'writing' i oporavak zakaže -> stari doc ostaje netaknut
    const storeC = createInMemoryWorkoutLogsStore('uid_p6c');
    const logC = makeRichChallengeLog({ sessionId: 'sess_20261218_target_writing_fail' });
    const oldDocIdC = makePreviousSessionLogDocId(logC)!;
    const canonicalDocIdC = makeSafeLogDocId(logC);
    storeC.seedFromLog(logC, oldDocIdC);
    storeC.seedFromLog(logC, canonicalDocIdC, { detailsStatus: 'writing' });
    storeC.faultHooks.failCanonicalWrite = true;

    const repC = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p6c',
      allLogSnapshots: storeC.listParentSnapshots(),
      localLogs: [],
      adapter: storeC.migrationAdapter,
    });

    assert.equal(repC.failedCount, 1);
    assert.equal(repC.entries[0].deletedOldDoc, false);
    assert.equal(storeC.docs.has(oldDocIdC), true);
  });

  it('7. deleteWorkoutLogWithAdapter sigurno briše nemigrirani stari doc (child-first, parent-last) i NIKAD ne briše drugu sesiju istog dana ni session doc kad se briše legacy zapis', async () => {
    const store = createInMemoryWorkoutLogsStore('uid_p7');
    const sessionA = makeRichChallengeLog({
      sessionId: 'sess_20261218_morning',
      completedAt: '2026-12-18T08:00:00.000Z',
    });
    const sessionB = makeRichChallengeLog({
      sessionId: 'sess_20261218_evening',
      completedAt: '2026-12-18T19:00:00.000Z',
    });
    const oldDocA = makePreviousSessionLogDocId(sessionA)!;
    const oldDocB = makePreviousSessionLogDocId(sessionB)!;
    const canonicalDocB = makeSafeLogDocId(sessionB);

    // Session A je nemigriran stari format; Session B je u stanju paralelne migracije (oba doca postoje)
    store.seedFromLog(sessionA, oldDocA);
    store.seedFromLog(sessionB, oldDocB);
    store.seedFromLog(sessionB, canonicalDocB);

    // Brišemo samo Session A -> smije obrisati ISKLJUČIVO oldDocA (child-first, parent-last), Session B netaknut!
    const delA = await deleteWorkoutLogWithAdapter({
      log: sessionA,
      adapter: store.deletionAdapter,
    });
    assert.deepEqual(delA.deletedDocIds, [oldDocA]);
    assert.equal(delA.deletedChildCount, 13); // 2 PE + 10 sets + 1 painEvent
    assert.equal(store.docs.has(oldDocA), false);
    assert.equal(store.docs.has(oldDocB), true);
    assert.equal(store.docs.has(canonicalDocB), true);

    const lastChildA = store.ops.reduce(
      (acc, o, i) => (o.op === 'delete_child' && o.docId === oldDocA ? i : acc),
      -1
    );
    const parentDelA = store.ops.findIndex(o => o.op === 'delete_parent' && o.docId === oldDocA);
    assert.ok(parentDelA > lastChildA, 'Brisanje mora ići child-first, parent-last');

    // Brišemo Session B -> čisti oba podudarna doca (canonical + old) jer oba imaju identičan sessionId
    const delB = await deleteWorkoutLogWithAdapter({
      log: sessionB,
      adapter: store.deletionAdapter,
    });
    assert.equal(delB.deletedDocIds.length, 2);
    assert.equal(store.docs.size, 0);

    // Legacy delete odbija obrisati dokument koji ima sessionId
    const rogueSessionAtLegacyId = makeRichChallengeLog({ sessionId: 'sess_guarded' });
    const legacyDocId = '2026-12-18__workout_challenge';
    store.seedFromLog(rogueSessionAtLegacyId, legacyDocId);
    const legacyTarget = makeRichChallengeLog({ sessionId: undefined });
    const delLegacy = await deleteWorkoutLogWithAdapter({
      log: legacyTarget,
      adapter: store.deletionAdapter,
    });
    assert.deepEqual(delLegacy.deletedDocIds, []);
    assert.equal(store.docs.has(legacyDocId), true);
  });

  it('8. dvije sesije istog dana za isti workoutId s različitim sessionId-jevima migriraju odvojeno u dva kanonska dokumenta bez kolizije', async () => {
    const store = createInMemoryWorkoutLogsStore('uid_p8');
    const sess1 = makeRichChallengeLog({
      sessionId: 'sess_20261218_run_one',
      completedAt: '2026-12-18T08:30:00.000Z',
      userNotes: 'Jutarnja sesija',
    });
    const sess2 = makeRichChallengeLog({
      sessionId: 'sess_20261218_run_two',
      completedAt: '2026-12-18T18:45:00.000Z',
      userNotes: 'Večernja sesija',
    });

    store.seedFromLog(sess1, makePreviousSessionLogDocId(sess1)!);
    store.seedFromLog(sess2, makePreviousSessionLogDocId(sess2)!);

    const report = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p8',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [],
      adapter: store.migrationAdapter,
    });

    assert.equal(report.migratedCount, 2);
    assert.equal(store.docs.size, 2);
    assert.equal(store.docs.get(makeSafeLogDocId(sess1))?.parent.userNotes, 'Jutarnja sesija');
    assert.equal(store.docs.get(makeSafeLogDocId(sess2))?.parent.userNotes, 'Večernja sesija');
  });

  it('9. legacy zapis bez sessionId-ja nikada se ne dira u migraciji', async () => {
    const store = createInMemoryWorkoutLogsStore('uid_p9');
    const legacyLog = makeRichChallengeLog({
      sessionId: undefined,
      dateKey: '2026-11-10',
      workoutId: 'workout_strength_a',
      title: 'Snaga A',
      type: 'strength_a',
    });
    const legacyDocId = makeSafeLogDocId(legacyLog);
    assert.equal(legacyDocId, '2026-11-10__workout_strength_a');
    store.seedFromLog(legacyLog, legacyDocId);

    const report = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p9',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [],
      adapter: store.migrationAdapter,
    });

    assert.equal(report.migratedCount, 0);
    assert.equal(report.entries.length, 0);
    assert.equal(store.ops.length, 0);
    assert.equal(store.docs.has(legacyDocId), true);
    assert.equal('sessionId' in store.docs.get(legacyDocId)!.parent, false);
  });

  it('10. povijesni sessionId duljine 65..128 znakova sigurno se čuva bez skraćivanja i bez izmišljanja novog ID-a, dok novi zapisi >64 ostaju strogo odbijeni', async () => {
    const histSid = `hist_${'z'.repeat(85)}`; // 90 znakova (unutar 65..128)
    assert.equal(histSid.length, 90);
    assert.ok(histSid.length > MAX_WORKOUT_SESSION_ID_LENGTH);
    assert.ok(histSid.length <= MAX_HISTORICAL_WORKOUT_SESSION_ID_LENGTH);

    // Novi upisi STROGO odbijaju 65..128 (granica za nove ID-jeve NIJE proširena!)
    assert.equal(sanitizeWorkoutSessionId(histSid), undefined);
    assert.equal(parseHistoricalWorkoutSessionId(histSid), histSid);
    assert.equal(parseHistoricalWorkoutSessionId('short_ok'), undefined);
    assert.equal(parseHistoricalWorkoutSessionId('x'.repeat(129)), undefined);
    assert.deepEqual(resolveAnyStoredWorkoutSessionId(histSid), {
      sessionId: histSid,
      format: 'historical_extended',
    });

    const histLog = makeRichChallengeLog({
      sessionId: histSid,
      userNotes: 'Povijesni 90-znakovni sessionId',
    });

    // Default sanitizeWorkoutLogForFirestore (novi zapisi) i dalje odbija >64
    const defaultSanitized = sanitizeWorkoutLogForFirestore(histLog, 'uid_p10');
    assert.equal('sessionId' in defaultSanitized, false);

    // Opt-in preserveHistoricalSessionId čuva povijesni ID samo za postojeće dokumente
    const preservedSanitized = sanitizeWorkoutLogForFirestore(histLog, 'uid_p10', {
      preserveHistoricalSessionId: true,
    });
    assert.equal(preservedSanitized.sessionId, histSid);

    // Deserializacija, identitet, logKey i docId čuvaju puni 90-znakovni sessionId
    const deserialized = deserializeWorkoutLogFromFirestore(preservedSanitized);
    assert.equal(deserialized.sessionId, histSid);
    assert.equal(getCanonicalWorkoutLogIdentity(deserialized), `session::2026-12-18::${histSid}`);
    assert.equal(getWorkoutLogKey(deserialized), `2026-12-18__hsid__${histSid}`);
    const expectedHistDocId = makePreviousSessionLogDocId(histLog)!;
    assert.equal(makeSafeLogDocId(deserialized), expectedHistDocId);
    assert.ok(expectedHistDocId.length <= 128);

    // Migracija eksplicitno čuva povijesni 65..128 zapis bez brisanja i bez izmišljanja novog ID-a
    const store = createInMemoryWorkoutLogsStore('uid_p10');
    store.seedFromLog(histLog, expectedHistDocId, { preserveHistoricalSessionId: true });

    const report = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p10',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [histLog],
      adapter: store.migrationAdapter,
    });

    assert.equal(report.preservedHistoricalExtendedCount, 1);
    assert.equal(report.migratedCount, 0);
    assert.equal(report.entries[0].status, 'preserved_historical_extended');
    assert.equal(report.entries[0].deletedOldDoc, false);
    assert.equal(store.docs.has(expectedHistDocId), true);
    assert.equal(store.docs.get(expectedHistDocId)?.parent.sessionId, histSid);

    // Sigurno brisanje povijesnog 65..128 zapisa ga pronalazi i briše po točnom sessionId-ju
    const delHist = await deleteWorkoutLogWithAdapter({
      log: histLog,
      adapter: store.deletionAdapter,
    });
    assert.deepEqual(delHist.deletedDocIds, [expectedHistDocId]);
    assert.equal(store.docs.has(expectedHistDocId), false);
  });

  it('11. local/cloud merge nakon migracije (i lokalni noviji i cloud noviji) vraća točno jedan kanonski zapis te hidratacija pravilno rješava privremenu koegzistenciju', async () => {
    const baseProg = makeBaseProgression();
    const dummyToday: TodayState = {
      dateKey: '2026-12-18',
      completedExerciseIds: [],
      exerciseReps: {},
    };

    // 11A: Lokalni zapis je noviji od starog cloud zapisa -> migracija upisuje noviji lokalni sadržaj u canonical
    const storeLocalNewer = createInMemoryWorkoutLogsStore('uid_p11a');
    const oldCloudLog = makeRichChallengeLog({
      sessionId: 'sess_20261218_local_newer',
      userNotes: 'Stari cloud tekst',
      completedAt: '2026-12-18T17:00:00.000Z',
    });
    const newerLocalLog = makeRichChallengeLog({
      sessionId: 'sess_20261218_local_newer',
      userNotes: 'Noviji offline lokalni tekst',
      completedAt: '2026-12-18T18:30:00.000Z',
      durationMinutes: 19,
    });
    storeLocalNewer.seedFromLog(oldCloudLog, makePreviousSessionLogDocId(oldCloudLog)!, {
      createdAtIso: '2026-12-18T17:00:00.000Z',
      updatedAtIso: '2026-12-18T17:05:00.000Z',
    });

    const migA = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p11a',
      allLogSnapshots: storeLocalNewer.listParentSnapshots(),
      localLogs: [newerLocalLog],
      adapter: storeLocalNewer.migrationAdapter,
    });
    assert.equal(migA.migratedCount, 1);
    const hydratedA = await hydrateWorkoutLogSnapshotsWithAdapter(migA.finalLogSnapshots, async docId => {
      const sub = await storeLocalNewer.migrationAdapter.fetchAllChildren(docId);
      return {
        performedExercises: sub.performedExercises.docs,
        sets: sub.sets.docs,
        painEvents: sub.painEvents.docs,
      };
    });
    const mergedA = mergeCloudAndLocalData(
      baseProg,
      [newerLocalLog],
      dummyToday,
      baseProg,
      hydratedA.completeLogs,
      null,
      { asOfDateKey: '2026-12-18' }
    );
    assert.equal(mergedA.workoutLogs.length, 1);
    assert.equal(mergedA.workoutLogs[0].userNotes, 'Noviji offline lokalni tekst');
    assert.equal(mergedA.workoutLogs[0].durationMinutes, 19);

    // 11B: Cloud zapis je noviji od lokalnog zapisa -> migracija i merge čuvaju noviji cloud zapis
    const storeCloudNewer = createInMemoryWorkoutLogsStore('uid_p11b');
    const olderLocalLog = makeRichChallengeLog({
      sessionId: 'sess_20261218_cloud_newer',
      userNotes: 'Stariji lokalni tekst',
      completedAt: '2026-12-18T16:00:00.000Z',
    });
    const newerCloudLog = makeRichChallengeLog({
      sessionId: 'sess_20261218_cloud_newer',
      userNotes: 'Noviji cloud tekst s drugog uređaja',
      completedAt: '2026-12-18T20:00:00.000Z',
      durationMinutes: 22,
    });
    storeCloudNewer.seedFromLog(newerCloudLog, makePreviousSessionLogDocId(newerCloudLog)!, {
      createdAtIso: '2026-12-18T16:00:00.000Z',
      updatedAtIso: '2026-12-18T20:05:00.000Z',
    });

    const migB = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_p11b',
      allLogSnapshots: storeCloudNewer.listParentSnapshots(),
      localLogs: [olderLocalLog],
      adapter: storeCloudNewer.migrationAdapter,
    });
    assert.equal(migB.migratedCount, 1);
    const hydratedB = await hydrateWorkoutLogSnapshotsWithAdapter(migB.finalLogSnapshots, async docId => {
      const sub = await storeCloudNewer.migrationAdapter.fetchAllChildren(docId);
      return {
        performedExercises: sub.performedExercises.docs,
        sets: sub.sets.docs,
        painEvents: sub.painEvents.docs,
      };
    });
    const mergedB = mergeCloudAndLocalData(
      baseProg,
      [olderLocalLog],
      dummyToday,
      baseProg,
      hydratedB.completeLogs,
      null,
      { asOfDateKey: '2026-12-18' }
    );
    assert.equal(mergedB.workoutLogs.length, 1);
    assert.equal(mergedB.workoutLogs[0].userNotes, 'Noviji cloud tekst s drugog uređaja');
    assert.equal(mergedB.workoutLogs[0].durationMinutes, 22);

    // 11C: Privremena koegzistencija (stari kompletan + kanonski u `writing` ili noviji kompletan)
    // ne smije dopustiti da abecedni poredak prebriše noviji canonical niti da `writing` sakrije stari kompletan zapis
    const storeCoexist = createInMemoryWorkoutLogsStore('uid_p11c');
    const sidCo = 'sess_20261218_coexist';
    const oldCo = makeRichChallengeLog({
      sessionId: sidCo,
      userNotes: 'Stari kompletan',
      completedAt: '2026-12-18T15:00:00.000Z',
    });
    const newCo = makeRichChallengeLog({
      sessionId: sidCo,
      userNotes: 'Noviji kanonski kompletan',
      completedAt: '2026-12-18T19:00:00.000Z',
    });
    const oldCoId = makePreviousSessionLogDocId(oldCo)!;
    const newCoId = makeSafeLogDocId(newCo);
    // Abecedno: '2026-12-18__sid__...' < '2026-12-18__workout_challenge__...'
    assert.ok(newCoId < oldCoId);

    storeCoexist.seedFromLog(newCo, newCoId, {
      createdAtIso: '2026-12-18T15:00:00.000Z',
      updatedAtIso: '2026-12-18T19:00:00.000Z',
    });
    storeCoexist.seedFromLog(oldCo, oldCoId, {
      createdAtIso: '2026-12-18T15:00:00.000Z',
      updatedAtIso: '2026-12-18T15:05:00.000Z',
    });
    const hydratedCo = await hydrateWorkoutLogSnapshotsWithAdapter(
      storeCoexist.listParentSnapshots(),
      async docId => {
        const sub = await storeCoexist.migrationAdapter.fetchAllChildren(docId);
        return {
          performedExercises: sub.performedExercises.docs,
          sets: sub.sets.docs,
          painEvents: sub.painEvents.docs,
        };
      }
    );
    assert.equal(hydratedCo.completeLogs.length, 1);
    assert.equal(hydratedCo.completeLogs[0].userNotes, 'Noviji kanonski kompletan');

    // A ako je canonical u `writing` dok je stari kompletan, `incompleteWritingLogKeys` NE smije sakriti stari kompletan zapis
    storeCoexist.docs.get(newCoId)!.parent.detailsStatus = 'writing';
    const hydratedWritingCo = await hydrateWorkoutLogSnapshotsWithAdapter(
      storeCoexist.listParentSnapshots(),
      async docId => {
        const sub = await storeCoexist.migrationAdapter.fetchAllChildren(docId);
        return {
          performedExercises: sub.performedExercises.docs,
          sets: sub.sets.docs,
          painEvents: sub.painEvents.docs,
        };
      }
    );
    assert.equal(hydratedWritingCo.completeLogs.length, 1);
    assert.equal(hydratedWritingCo.completeLogs[0].userNotes, 'Stari kompletan');
    assert.equal(hydratedWritingCo.incompleteWritingLogKeys.size, 0);

    // 11D: Provjera syncUserDataWithServer (server noviji od lokalnog -> čuva noviji server zapis bez duplikata)
    const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;
    const origSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
    const origFetch = globalThis.fetch;
    const memStore = new Map<string, string>();
    const makeMemStorage = (): Storage => ({
      get length() {
        return memStore.size;
      },
      clear: () => memStore.clear(),
      getItem: (k: string) => memStore.get(k) ?? null,
      key: (i: number) => Array.from(memStore.keys())[i] ?? null,
      removeItem: (k: string) => {
        memStore.delete(k);
      },
      setItem: (k: string, v: string) => {
        memStore.set(k, v);
      },
    });
    try {
      (globalThis as Record<string, unknown>).localStorage = makeMemStorage();
      (globalThis as Record<string, unknown>).sessionStorage = makeMemStorage();
      saveProgression(baseProg, 'joza');
      saveWorkoutLog(olderLocalLog, 'joza');

      globalThis.fetch = (async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              progression: baseProg,
              workoutLogs: [newerCloudLog],
              todayState: dummyToday,
            },
          }),
        }) as unknown as Response) as typeof fetch;

      const serverSynced = await syncUserDataWithServer('joza');
      assert.equal(serverSynced.synced, true);
      const matched = serverSynced.workoutLogs.filter(
        l => l.sessionId === 'sess_20261218_cloud_newer'
      );
      assert.equal(matched.length, 1);
      assert.equal(matched[0].userNotes, 'Noviji cloud tekst s drugog uređaja');
    } finally {
      (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
      (globalThis as Record<string, unknown>).sessionStorage = origSessionStorage;
      globalThis.fetch = origFetch;
    }
  });

  it('12. ponovljeni sync (višestruka migracija + hidratacija + merge) ne stvara nikakve duplikate ni u cloudu ni lokalno', async () => {
    const store = createInMemoryWorkoutLogsStore('uid_p12');
    const s1 = makeRichChallengeLog({
      sessionId: 'sess_20261218_repeat_1',
      completedAt: '2026-12-18T09:00:00.000Z',
    });
    const s2 = makeRichChallengeLog({
      sessionId: 'sess_20261218_repeat_2',
      completedAt: '2026-12-18T18:00:00.000Z',
    });
    const legacy = makeRichChallengeLog({
      sessionId: undefined,
      dateKey: '2026-11-05',
      workoutId: 'workout_strength_a',
      type: 'strength_a',
    });

    store.seedFromLog(s1, makePreviousSessionLogDocId(s1)!);
    store.seedFromLog(s2, makePreviousSessionLogDocId(s2)!);
    store.seedFromLog(legacy, makeSafeLogDocId(legacy));

    const baseProg = makeBaseProgression();
    const dummyToday: TodayState = {
      dateKey: '2026-12-18',
      completedExerciseIds: [],
      exerciseReps: {},
    };
    let localLogs: WorkoutLog[] = [s1, s2, legacy];

    for (let cycle = 0; cycle < 4; cycle++) {
      const mig = await migratePreviousSessionWorkoutLogsWithAdapter({
        ownerId: 'uid_p12',
        allLogSnapshots: store.listParentSnapshots(),
        localLogs,
        adapter: store.migrationAdapter,
      });
      if (cycle === 0) {
        assert.equal(mig.migratedCount, 2);
      } else {
        assert.equal(mig.migratedCount, 0);
        assert.equal(mig.deduplicatedCount, 0);
      }

      const hydrated = await hydrateWorkoutLogSnapshotsWithAdapter(mig.finalLogSnapshots, async docId => {
        const sub = await store.migrationAdapter.fetchAllChildren(docId);
        return {
          performedExercises: sub.performedExercises.docs,
          sets: sub.sets.docs,
          painEvents: sub.painEvents.docs,
        };
      });
      const merged = mergeCloudAndLocalData(
        baseProg,
        localLogs,
        dummyToday,
        baseProg,
        hydrated.completeLogs,
        null,
        { asOfDateKey: '2026-12-18' }
      );
      localLogs = merged.workoutLogs;
      assert.equal(localLogs.length, 3, `Ciklus ${cycle + 1} mora imati točno 3 zapisa bez duplikata`);
      assert.equal(store.docs.size, 3, `Cloud u ciklusu ${cycle + 1} mora imati točno 3 dokumenta`);
    }

    assert.equal(store.docs.has(makeSafeLogDocId(s1)), true);
    assert.equal(store.docs.has(makeSafeLogDocId(s2)), true);
    assert.equal(store.docs.has(makeSafeLogDocId(legacy)), true);
  });
});

// ============================================================================
// Block Q: Consolidated Finalization – Očuvanje legacy benchmark statusa (Req 1)
// ============================================================================
describe('Benchmark 2.0 – Q. Consolidated Finalization: Očuvanje legacy_unverified statusa', () => {
  const legacyEntry: BenchmarkResult = {
    id: 'bench_legacy_2026-08-15',
    dateKey: '2026-08-15',
    wallSitSeconds: 60,
    plankSeconds: 90,
    maxPushups: 12,
    upperBackHoldSeconds: 45,
    notes: 'Stari pre-2.0 benchmark',
  };

  it('Q1: otvaranje i spremanje legacy benchmarka bez promjena čuva legacy_unverified (bez testAssessments)', () => {
    const draft = buildInitialBenchmarkDraft({
      history: [legacyEntry],
      targetDateKey: '2026-08-15',
    });
    assert.equal(draft.isEditingExisting, true);
    assert.equal(draft.sourceWasLegacyWithoutAssessments, true);
    for (const testId of BENCHMARK_TEST_IDS) {
      assert.equal(draft.tests[testId].quality, 'legacy_unverified');
    }

    const saved = buildBenchmarkResultFromDraft(draft);
    assert.equal(saved.id, legacyEntry.id);
    assert.equal(saved.testAssessments, undefined);
    for (const testId of BENCHMARK_TEST_IDS) {
      assert.equal(getEffectiveBenchmarkTestQuality(saved, testId), 'legacy_unverified');
    }
    assert.equal(areAllBenchmarkTestsValid(saved), false);
    assert.equal(countValidBenchmarkTests(saved), 0);
  });

  it('Q2: uređivanje samo bilješke (notes) na legacy benchmarku čuva legacy_unverified bez promaknuća u valid', () => {
    const draft = buildInitialBenchmarkDraft({
      history: [legacyEntry],
      targetDateKey: '2026-08-15',
    });
    draft.notes = 'Ažurirana samo bilješka bez ponovnog testiranja';

    const saved = buildBenchmarkResultFromDraft(draft);
    assert.equal(saved.notes, 'Ažurirana samo bilješka bez ponovnog testiranja');
    assert.equal(saved.testAssessments, undefined);
    for (const testId of BENCHMARK_TEST_IDS) {
      assert.equal(getEffectiveBenchmarkTestQuality(saved, testId), 'legacy_unverified');
    }
    assert.equal(areAllBenchmarkTestsValid(saved), false);
  });

  it('Q3: eksplicitna potvrda/uređivanje samo JEDNOG testa pretvara isključivo taj test u valid, a ostala 3 ostaju legacy_unverified', () => {
    const draft = buildInitialBenchmarkDraft({
      history: [legacyEntry],
      targetDateKey: '2026-08-15',
    });
    draft.tests.bench_max_pushups = {
      ...draft.tests.bench_max_pushups,
      valueText: '14',
      quality: 'valid',
      stopReason: 'technical_limit',
    };

    const saved = buildBenchmarkResultFromDraft(draft);
    assert.ok(saved.testAssessments, 'testAssessments mora postojati nakon eksplicitne potvrde jednog testa');
    assert.equal(getEffectiveBenchmarkTestQuality(saved, 'bench_max_pushups'), 'valid');
    assert.equal(getEffectiveBenchmarkTestQuality(saved, 'bench_wall_sit'), 'legacy_unverified');
    assert.equal(getEffectiveBenchmarkTestQuality(saved, 'bench_plank'), 'legacy_unverified');
    assert.equal(getEffectiveBenchmarkTestQuality(saved, 'bench_upper_back_hold'), 'legacy_unverified');
    assert.equal(areAllBenchmarkTestsValid(saved), false);
    assert.equal(countValidBenchmarkTests(saved), 1);

    // Preživljava sanitizeBenchmarkHistory i sanitizeProgressionForFirestore bez gubitka legacy_unverified
    const sanitizedHist = sanitizeBenchmarkHistory([saved]);
    assert.equal(sanitizedHist.length, 1);
    assert.equal(getEffectiveBenchmarkTestQuality(sanitizedHist[0], 'bench_max_pushups'), 'valid');
    assert.equal(getEffectiveBenchmarkTestQuality(sanitizedHist[0], 'bench_wall_sit'), 'legacy_unverified');
    assert.equal(getEffectiveBenchmarkTestQuality(sanitizedHist[0], 'bench_plank'), 'legacy_unverified');
    assert.equal(getEffectiveBenchmarkTestQuality(sanitizedHist[0], 'bench_upper_back_hold'), 'legacy_unverified');

    const cloudProg = sanitizeProgressionForFirestore({
      ...getDefaultProgression(),
      benchmarkHistory: sanitizedHist,
    }) as Record<string, unknown>;
    const cloudBench = (cloudProg.benchmarkHistory as BenchmarkResult[])[0];
    assert.equal(getEffectiveBenchmarkTestQuality(cloudBench, 'bench_wall_sit'), 'legacy_unverified');
    assert.equal(getEffectiveBenchmarkTestQuality(cloudBench, 'bench_max_pushups'), 'valid');
  });

  it('Q4: konzervativno 90% skaliranje ostaje aktivno za nedirnute legacy testove, a potvrđeni test prelazi na valid', () => {
    const scaleBefore = computeBenchmarkScaling({
      calisthenicsLevel: 2,
      benchmarkHistory: [legacyEntry],
    });
    assert.equal(scaleBefore.wallSitSource.sourceQuality, 'legacy_unverified');
    assert.equal(scaleBefore.wallSitSource.effectiveValue, Math.round(60 * 0.9));
    assert.equal(scaleBefore.pushupsSource.sourceQuality, 'legacy_unverified');
    assert.equal(scaleBefore.pushupsSource.effectiveValue, Math.round(12 * 0.9));

    const draft = buildInitialBenchmarkDraft({
      history: [legacyEntry],
      targetDateKey: '2026-08-15',
    });
    draft.tests.bench_max_pushups = {
      ...draft.tests.bench_max_pushups,
      quality: 'valid',
      stopReason: 'technical_limit',
    };
    const partialSaved = buildBenchmarkResultFromDraft(draft);
    const scaleAfter = computeBenchmarkScaling({
      calisthenicsLevel: 2,
      benchmarkHistory: [partialSaved],
    });
    assert.equal(scaleAfter.pushupsSource.sourceQuality, 'valid');
    assert.equal(scaleAfter.pushupsSource.effectiveValue, 12);
    assert.equal(scaleAfter.wallSitSource.sourceQuality, 'legacy_unverified');
    assert.equal(scaleAfter.wallSitSource.effectiveValue, Math.round(60 * 0.9));
    assert.equal(scaleAfter.plankSource.sourceQuality, 'legacy_unverified');
    assert.equal(scaleAfter.plankSource.effectiveValue, Math.round(90 * 0.9));
  });

  it('Q5: legacy ni djelomično potvrđeni legacy benchmark nikada ne otključavaju badge_benchmark_champion', () => {
    const baseProg = getDefaultProgression();
    const draft = buildInitialBenchmarkDraft({
      history: [legacyEntry],
      targetDateKey: '2026-08-15',
    });
    const unchangedLegacy = buildBenchmarkResultFromDraft(draft);
    const res1 = recordBenchmarkResult(unchangedLegacy, baseProg);
    assert.equal(res1.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), false);

    draft.tests.bench_wall_sit = {
      ...draft.tests.bench_wall_sit,
      quality: 'valid',
      stopReason: 'technical_limit',
    };
    const oneConfirmed = buildBenchmarkResultFromDraft(draft);
    const res2 = recordBenchmarkResult(oneConfirmed, baseProg);
    assert.equal(res2.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), false);

    // Ni processWorkoutCompletion ne smije otključati badge za legacy benchmark
    const benchLog = buildBenchmarkWorkoutLog({
      dateKey: '2026-08-15',
      result: oneConfirmed,
      modeUsed: 'standard',
      durationMinutes: 10,
    });
    const res3 = processWorkoutCompletion(
      'benchmark',
      benchLog.workoutId,
      'just_right',
      1,
      { ...baseProg, benchmarkHistory: [oneConfirmed] },
      [benchLog],
      'standard',
      benchLog.completedExerciseIds,
      '2026-08-15'
    );
    assert.equal(res3.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), false);
  });
});

// ============================================================================
// Block R: Consolidated Finalization – Odvajanje Nove kalibracije od Uređivanja (Req 2)
// ============================================================================
describe('Benchmark 2.0 – R. Consolidated Finalization: Nova kalibracija vs Uređivanje postojeće', () => {
  const activeCal: PushupRegressionCalibration = {
    variant: 'incline_pushup',
    heightPreset: 'counter_table',
    heightCm: 90,
    surfaceLabel: 'Kuhinjski pult',
    calibratedWorkingReps: 10,
    calibratedRir: 3,
    executionQuality: 'clean',
    hadExercisePain: false,
    calibratedAt: '2026-12-10',
    benchmarkDateKey: '2026-12-10',
    benchmarkMaxPushups: 2,
    variantSignature: 'incline:counter_table:90cm',
  };

  it('R1: Nova kalibracija počinje s praznim reps/RIR/quality/pain poljima (površina se može predložiti)', () => {
    const draft = createInitialCalibrationDraft('new', activeCal);
    assert.equal(draft.mode, 'new');
    assert.equal(draft.heightPreset, 'counter_table');
    assert.equal(draft.heightCmText, '90');
    assert.equal(draft.repsText, '');
    assert.equal(draft.rir, null);
    assert.equal(draft.executionQuality, null);
    assert.equal(draft.painSelection, null);
    assert.equal(draft.acceptedPrefilledMeasurements, false);
    assert.equal(canSubmitCalibrationDraft(draft), false);

    const evalRes = evaluateCalibrationFormSubmission({
      draft,
      todayDateKey: '2026-12-18',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(evalRes.valid, false);
  });

  it('R2: Uređivanje postojeće kalibracije uvijek ima painSelection === null i blokira spremanje dok korisnik ne potvrdi pred-ispunjena mjerenja i odsutnost boli', () => {
    const editDraft = createInitialCalibrationDraft('edit', activeCal);
    assert.equal(editDraft.mode, 'edit');
    assert.equal(editDraft.repsText, '10');
    assert.equal(editDraft.rir, 3);
    assert.equal(editDraft.executionQuality, 'clean');
    assert.equal(editDraft.painSelection, null);
    assert.equal(editDraft.acceptedPrefilledMeasurements, false);
    assert.equal(canSubmitCalibrationDraft(editDraft), false);

    // Samo painSelection = false BEZ potvrde pred-ispunjenih mjerenja -> BLOKIRANO
    const painOnly = { ...editDraft, painSelection: false as const };
    assert.equal(canSubmitCalibrationDraft(painOnly), false);
    assert.equal(
      evaluateCalibrationFormSubmission({
        draft: painOnly,
        todayDateKey: '2026-12-18',
        benchmarkDateKey: '2026-12-10',
        benchmarkMaxPushups: 2,
      }).valid,
      false
    );

    // Samo potvrda mjerenja BEZ potvrde odsutnosti boli -> BLOKIRANO
    const confirmOnly = { ...editDraft, acceptedPrefilledMeasurements: true };
    assert.equal(canSubmitCalibrationDraft(confirmOnly), false);

    // Obje eksplicitne potvrde -> DOZVOLJENO
    const ready = {
      ...editDraft,
      acceptedPrefilledMeasurements: true,
      painSelection: false as const,
    };
    assert.equal(canSubmitCalibrationDraft(ready), true);
    const ok = evaluateCalibrationFormSubmission({
      draft: ready,
      todayDateKey: '2026-12-18',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.calibration?.hadExercisePain, false);
  });

  it('R3: promjena visine/površine u Edit modu poništava pred-ispunjena mjerenja i blokira spremanje do svježeg unosa', () => {
    const readyEdit = {
      ...createInitialCalibrationDraft('edit', activeCal),
      acceptedPrefilledMeasurements: true,
      painSelection: false as const,
    };
    const afterHeightChange = applyCalibrationSurfaceChange(readyEdit, {
      heightPreset: 'couch_bench',
      heightCmText: '50',
    });
    assert.equal(afterHeightChange.heightPreset, 'couch_bench');
    assert.equal(afterHeightChange.heightCmText, '50');
    assert.equal(afterHeightChange.repsText, '');
    assert.equal(afterHeightChange.rir, null);
    assert.equal(afterHeightChange.executionQuality, null);
    assert.equal(afterHeightChange.painSelection, null);
    assert.equal(afterHeightChange.acceptedPrefilledMeasurements, false);
    assert.equal(afterHeightChange.prefillInvalidatedBySurfaceChange, true);
    assert.equal(canSubmitCalibrationDraft(afterHeightChange), false);

    // Nakon svježeg unosa za novu visinu spremanje uspijeva bez starog prefill checkboxa
    const reEntered = {
      ...afterHeightChange,
      repsText: '9',
      rir: 2,
      executionQuality: 'solid' as const,
      painSelection: false as const,
    };
    assert.equal(canSubmitCalibrationDraft(reEntered), true);
    const res = evaluateCalibrationFormSubmission({
      draft: reEntered,
      todayDateKey: '2026-12-18',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
    });
    assert.equal(res.valid, true);
    assert.equal(res.calibration?.heightPreset, 'couch_bench');
    assert.equal(res.calibration?.calibratedWorkingReps, 9);
  });

  it('R4: PushupCalibrationCard renderira odvojene gumbe Nova kalibracija i Uredi postojeću umjesto dvosmislenog Promijeni', () => {
    const bench = makeValidBenchmark('2026-12-10', { maxPushups: 2 });
    const scale = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [bench],
      pushupRegressionCalibration: activeCal,
    });
    const html = renderToStaticMarkup(
      React.createElement(PushupCalibrationCard, {
        scaling: scale,
        todayDateKey: '2026-12-18',
        onSaveCalibration: () => {},
      })
    );
    assert.ok(html.includes('Nova kalibracija'), 'Mora postojati jasan gumb Nova kalibracija');
    assert.ok(html.includes('Uredi postojeću'), 'Mora postojati jasan gumb Uredi postojeću');
    assert.equal(html.includes('>Promijeni<'), false, 'Ne smije postojati dvosmisleni gumb Promijeni');
  });

  it('R5: nevaljani/kompromitirani unosi i legacy kalibracija bez hadExercisePain blokiraju aktivaciju', () => {
    const baseNew = createInitialCalibrationDraft('new', null);
    const compromised = {
      ...baseNew,
      repsText: '10',
      rir: 3,
      executionQuality: 'compromised' as const,
      painSelection: false as const,
    };
    assert.equal(
      evaluateCalibrationFormSubmission({
        draft: compromised,
        todayDateKey: '2026-12-18',
        benchmarkDateKey: '2026-12-10',
        benchmarkMaxPushups: 2,
      }).valid,
      false
    );

    const withPain = {
      ...baseNew,
      repsText: '10',
      rir: 3,
      executionQuality: 'clean' as const,
      painSelection: true as const,
    };
    assert.equal(canSubmitCalibrationDraft(withPain), false);
    assert.equal(
      evaluateCalibrationFormSubmission({
        draft: withPain,
        todayDateKey: '2026-12-18',
        benchmarkDateKey: '2026-12-10',
        benchmarkMaxPushups: 2,
      }).valid,
      false
    );

    // Legacy kalibracija bez hadExercisePain -> ostaje neaktivna i otvara se u 'new' modu
    const legacyCal = { ...activeCal } as Record<string, unknown>;
    delete legacyCal.hadExercisePain;
    const bench = makeValidBenchmark('2026-12-10', { maxPushups: 2 });
    const scaleLegacy = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [bench],
      pushupRegressionCalibration: legacyCal as unknown as PushupRegressionCalibration,
    });
    assert.equal(scaleLegacy.pushupRegressionStatus, 'reconfirmation_needed');
    assert.equal(scaleLegacy.activePushupCalibration, null);
    const forcedNew = createInitialCalibrationDraft(
      'edit',
      scaleLegacy.activePushupCalibration,
      scaleLegacy.legacyUnconfirmedPushupCalibration
    );
    assert.equal(forcedNew.mode, 'new');
    assert.equal(forcedNew.repsText, '');
    assert.equal(forcedNew.rir, null);
    assert.equal(forcedNew.painSelection, null);
  });
});

// ============================================================================
// Block S: Consolidated Finalization – Svi generatori, swapovi, AI Coach, Badge & XP integritet (Req 3, 5, 6, 7)
// ============================================================================
describe('Benchmark 2.0 – S. Consolidated Finalization: Jedinstvena zaštita sklekova kroz sve generatore, badge gating i XP integritet', () => {
  const HANDLES_FORBIDDEN_RE = /(na\s+ručkama|duboki\s+sklek|dubokih\s+sklek|parallet)/i;

  function assertSafePushupExercise(
    ex: { id: string; name: string; croatianName?: string; reps: string; targetCount?: number; description?: string; variantSignature?: string },
    zone: '1-4_uncal' | '1-4_cal' | '5-10',
    maxPushups: number,
    contextLabel: string
  ) {
    const idLower = ex.id.toLowerCase();
    if (idLower === 'bench_max_pushups' || idLower.includes('triceps_dip')) return;
    const combined = `${ex.id} ${ex.name} ${ex.croatianName || ''}`.toLowerCase();
    if (/\bpike\b/i.test(combined)) return;
    if (!/(push[\s_-]?up|sklek)/i.test(combined)) return;

    assert.equal(
      HANDLES_FORBIDDEN_RE.test(`${ex.name} ${ex.croatianName || ''} ${ex.reps}`),
      false,
      `${contextLabel} (${ex.id}): duboki sklekovi/ručke zabranjeni u zoni ${zone} -> "${ex.name}" / "${ex.reps}"`
    );

    if (zone === '1-4_uncal') {
      assert.equal(
        ex.variantSignature,
        PUSHUP_VARIANT_SIGNATURE_INCLINE_UNCALIBRATED,
        `${contextLabel} (${ex.id}): nekalibrirana 1–4 zona mora imati uncalibrated variantSignature`
      );
      if (idLower !== 'chal_pushups' && idLower !== 'chal_pushups_micro' && !idLower.includes('pyr')) {
        assert.ok((ex.targetCount ?? 0) <= 8, `${contextLabel} (${ex.id}): nekalibrirana radna serija <= 8`);
      }
    } else if (zone === '1-4_cal') {
      assert.ok(
        ex.variantSignature?.startsWith('incline:'),
        `${contextLabel} (${ex.id}): kalibrirana 1–4 zona mora nositi kalibrirani incline potpis`
      );
    } else if (zone === '5-10') {
      if (
        idLower !== 'chal_pushups' &&
        idLower !== 'chal_pushups_micro' &&
        !idLower.includes('pyr') &&
        !idLower.includes('incline')
      ) {
        assert.ok(
          (ex.targetCount ?? 0) < maxPushups,
          `${contextLabel} (${ex.id}): radni sklekovi na podu (${ex.targetCount}) moraju biti strogo < benchmark max (${maxPushups})`
        );
      }
    }
  }

  it('S1: SVI generatori (Phase 3 A/B/C/D, Daily Generator i nakon starijih viših logova, EMOM, Pyramid, Calisthenics, Challenge, Tata Mode, Alternatives, Equipment Adapt) poštuju Benchmark 2.0 ograničenja', () => {
    const cal90: PushupRegressionCalibration = {
      variant: 'incline_pushup',
      heightPreset: 'counter_table',
      heightCm: 90,
      calibratedWorkingReps: 9,
      calibratedRir: 3,
      executionQuality: 'clean',
      hadExercisePain: false,
      calibratedAt: '2026-12-10',
      benchmarkDateKey: '2026-12-10',
      benchmarkMaxPushups: 2,
      variantSignature: 'incline:counter_table:90cm',
    };

    const scenarios: Array<{
      label: string;
      zone: '1-4_uncal' | '1-4_cal' | '5-10';
      maxPushups: number;
      calibration?: PushupRegressionCalibration;
    }> = [
      { label: 'Benchmark 2 (nekalibrirano)', zone: '1-4_uncal', maxPushups: 2 },
      { label: 'Benchmark 2 (kalibrirano 90cm)', zone: '1-4_cal', maxPushups: 2, calibration: cal90 },
      { label: 'Benchmark 5 (standard floor)', zone: '5-10', maxPushups: 5 },
      { label: 'Benchmark 6 (standard floor)', zone: '5-10', maxPushups: 6 },
    ];

    // Stariji log s višim ponavljanjima kako bismo provjerili da applyTransparentProgressionToWorkout NE probija low-zone strop!
    const historicalHighPushupLog: WorkoutLog = {
      dateKey: '2026-12-08',
      workoutId: 'workout_strength_b',
      title: 'Trening B',
      type: 'strength_b',
      status: 'completed',
      completedAt: '2026-12-08T10:00:00.000Z',
      durationMinutes: 25,
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
      performedExercises: [
        {
          exerciseId: 'upper_deep_pushups_handles',
          name: 'Duboki sklekovi na ručkama',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          actualCount: 18,
          sets: [
            { setNumber: 1, status: 'completed', reps: 18, rir: 3 },
            { setNumber: 2, status: 'completed', reps: 18, rir: 3 },
            { setNumber: 3, status: 'completed', reps: 18, rir: 3 },
          ],
        },
      ],
    };

    for (const sc of scenarios) {
      const bench = makeValidBenchmark('2026-12-10', { maxPushups: sc.maxPushups });
      const prog: UserProgression = {
        ...getDefaultProgression(),
        calisthenicsLevel: 2,
        benchmarkHistory: [bench],
        ...(sc.calibration ? { pushupRegressionCalibration: sc.calibration } : {}),
      };
      const scale = computeBenchmarkScaling(prog, [], '2026-12-18');

      // 1. Potvrda dogovorenog privremenog 3×5 režima za 1–4 bez kalibracije
      if (sc.zone === '1-4_uncal') {
        assert.equal(scale.pushupChallengePlan.mode, 'calibration_temporary');
        assert.equal(scale.pushupChallengePlan.isConfirmedNormalChallenge, false);
        assert.equal(scale.pushupChallengePlan.sets, 3);
        assert.equal(scale.pushupChallengePlan.repsPerSet, 5);
        assert.equal(scale.pushupChallengePlan.dailyTarget, 15);
      }

      // 2. getWorkoutDatabase (uključuje Phase 3 A/B/C/D, EMOM, Pyramid, Calisthenics, Challenge)
      const db = getWorkoutDatabase(prog, [], '2026-12-18');
      for (const w of db) {
        for (const ex of [...w.exercises, ...(w.microExercises || [])]) {
          assertSafePushupExercise(ex, sc.zone, sc.maxPushups, `${sc.label} / db:${w.type}`);
        }
      }

      // 3. buildPhase3Workouts izravno
      const p3 = buildPhase3Workouts({
        spineHipExercises: SPINE_HIP_RESILIENCE_EXERCISES,
        calisthenicsLevel: 2,
        asOfDateKey: '2026-12-18',
        precomputedScale: scale,
      });
      for (const w of p3) {
        for (const ex of [...w.exercises, ...(w.microExercises || [])]) {
          assertSafePushupExercise(ex, sc.zone, sc.maxPushups, `${sc.label} / phase3:${w.type}`);
        }
      }

      // 4. Daily Workout Generator (uključujući slučaj sa starijim 18-rep logom za Trening B!)
      const dailyPlan = getAdaptiveDailyPlan(
        '2026-12-18',
        prog,
        [historicalHighPushupLog],
        'green'
      );
      for (const ex of [...dailyPlan.workout.exercises, ...(dailyPlan.workout.microExercises || [])]) {
        assertSafePushupExercise(ex, sc.zone, sc.maxPushups, `${sc.label} / dailyGenerator`);
      }

      // 5. adaptWorkoutForOwnedEquipment (bodyweight-only korisnik bez ručki)
      const upperWorkout = db.find(w => w.type === 'strength_b')!;
      const adapted = adaptWorkoutForOwnedEquipment(upperWorkout, [], scale);
      for (const ex of [...adapted.exercises, ...(adapted.microExercises || [])]) {
        assertSafePushupExercise(ex, sc.zone, sc.maxPushups, `${sc.label} / adaptEquipment`);
      }

      // 6. getExerciseAlternatives (uključuje incline_pushup i zamjene za sklekove)
      const pushEx = upperWorkout.exercises.find(e => e.id === 'upper_deep_pushups_handles')!;
      const alts = getExerciseAlternatives(pushEx, [], ['mini_parallettes'], scale);
      for (const alt of alts) {
        assertSafePushupExercise(alt, sc.zone, sc.maxPushups, `${sc.label} / alternatives`);
      }

      // 7. Tata Mode (5, 8, 15 min) + Swap alternatives + Apply swap
      for (const dur of [5, 8, 15] as const) {
        const tm = buildTataModeSession({
          categoryId: 'upper_micro',
          durationMin: dur,
          dateKey: '2026-12-18',
          workoutLogs: [],
          progression: prog,
          ownedEquipment: ['mini_parallettes', 'light_open_band', 'band_anchor'],
        });
        for (const ex of tm.activeExercises) {
          assertSafePushupExercise(ex, sc.zone, sc.maxPushups, `${sc.label} / tataMode(${dur}m)`);
          const swapAlts = getTataModeSwapAlternatives(ex.id, tm, {
            progression: prog,
            workoutLogs: [],
            ownedEquipment: ['mini_parallettes', 'light_open_band', 'band_anchor'],
          });
          for (const sa of swapAlts) {
            assertSafePushupExercise(sa, sc.zone, sc.maxPushups, `${sc.label} / tataSwapAlt`);
          }
          if (swapAlts.length > 0) {
            const swapped = applyTataModeExerciseSwap(tm, ex.id, swapAlts[0], scale);
            for (const swEx of swapped.activeExercises) {
              assertSafePushupExercise(swEx, sc.zone, sc.maxPushups, `${sc.label} / tataSwapped`);
            }
          }
        }
      }
    }
  });

  it('S2: processWorkoutCompletion strogo uvjetuje badge_benchmark_champion na sva 4 strogo valid testa', () => {
    const baseProg = getDefaultProgression();
    const invalidCases: Array<{ label: string; bench: BenchmarkResult }> = [
      {
        label: 'partial (samo 3 testa)',
        bench: {
          id: 'b_part',
          dateKey: '2026-12-18',
          wallSitSeconds: 60,
          plankSeconds: 90,
          maxPushups: 15,
          upperBackHoldSeconds: 0,
          notes: '',
          testAssessments: {
            bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
            bench_plank: { quality: 'valid', stopReason: 'technical_limit' },
            bench_max_pushups: { quality: 'valid', stopReason: 'technical_limit' },
            bench_upper_back_hold: { quality: 'not_performed' },
          },
        },
      },
      {
        label: 'submaximal test',
        bench: {
          ...makeValidBenchmark('2026-12-18', {}),
          testAssessments: {
            bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
            bench_plank: { quality: 'submaximal', stopReason: 'voluntary_stop' },
            bench_max_pushups: { quality: 'valid', stopReason: 'technical_limit' },
            bench_upper_back_hold: { quality: 'valid', stopReason: 'technical_limit' },
          },
        },
      },
      {
        label: 'pain_stopped test',
        bench: {
          ...makeValidBenchmark('2026-12-18', {}),
          testAssessments: {
            bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
            bench_plank: { quality: 'valid', stopReason: 'technical_limit' },
            bench_max_pushups: { quality: 'pain_stopped', stopReason: 'pain' },
            bench_upper_back_hold: { quality: 'valid', stopReason: 'technical_limit' },
          },
        },
      },
      {
        label: 'modified test',
        bench: {
          ...makeValidBenchmark('2026-12-18', {}),
          testAssessments: {
            bench_wall_sit: { quality: 'valid', stopReason: 'technical_limit' },
            bench_plank: { quality: 'valid', stopReason: 'technical_limit' },
            bench_max_pushups: { quality: 'modified', stopReason: 'other' },
            bench_upper_back_hold: { quality: 'valid', stopReason: 'technical_limit' },
          },
        },
      },
      {
        label: 'legacy bez testAssessments',
        bench: {
          id: 'b_leg',
          dateKey: '2026-12-18',
          wallSitSeconds: 60,
          plankSeconds: 90,
          maxPushups: 15,
          upperBackHoldSeconds: 45,
          notes: '',
        },
      },
    ];

    for (const c of invalidCases) {
      const log = buildBenchmarkWorkoutLog({
        dateKey: '2026-12-18',
        result: c.bench,
        modeUsed: 'standard',
        durationMinutes: 12,
      });
      const out = processWorkoutCompletion(
        'benchmark',
        log.workoutId,
        'just_right',
        1,
        { ...baseProg, benchmarkHistory: [c.bench] },
        [log],
        'standard',
        log.completedExerciseIds,
        '2026-12-18'
      );
      assert.equal(
        out.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'),
        false,
        `${c.label}: NE SMIJE otključati badge_benchmark_champion`
      );
    }

    // Sva 4 strogo valid -> OTKLJUČAVA badge_benchmark_champion
    const allValid = makeValidBenchmark('2026-12-18', {});
    const validLog = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result: allValid,
      modeUsed: 'standard',
      durationMinutes: 12,
    });
    const outValid = processWorkoutCompletion(
      'benchmark',
      validLog.workoutId,
      'just_right',
      1,
      { ...baseProg, benchmarkHistory: [allValid] },
      [validLog],
      'standard',
      validLog.completedExerciseIds,
      '2026-12-18'
    );
    assert.equal(outValid.updatedProgression.unlockedBadges.includes('badge_benchmark_champion'), true);
  });

  it('S3: uređivanje benchmarka istog dana ažurira na mjestu, čuva durationMinutes i ne daje dupli XP/trening/streak', () => {
    const baseProg = getDefaultProgression();
    const initial = makeValidBenchmark('2026-12-18', { maxPushups: 12 });
    const firstLog = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result: initial,
      modeUsed: 'standard',
      durationMinutes: 14,
      nowIso: '2026-12-18T10:00:00.000Z',
    });
    assert.equal(firstLog.durationMinutes, 14);

    const afterFirstRecord = recordBenchmarkResult(initial, baseProg).updatedProgression;
    const afterFirst = processBenchmarkCompletion(
      initial,
      firstLog,
      afterFirstRecord,
      [firstLog],
      '2026-12-18'
    );
    const xpAfterFirst = afterFirst.updatedProgression.xp;
    const totalAfterFirst = afterFirst.updatedProgression.totalWorkoutsCompleted;
    const streakAfterFirst = afterFirst.updatedProgression.currentStreak;

    // Uređivanje bez prosljeđivanja durationMinutes mora sačuvati postojeće trajanje (14 min)
    const edited = makeValidBenchmark('2026-12-18', { maxPushups: 14 }, { id: initial.id });
    const editedLog = buildBenchmarkWorkoutLog({
      dateKey: '2026-12-18',
      result: edited,
      modeUsed: 'standard',
      existingBenchmarkLog: firstLog,
      nowIso: '2026-12-18T11:00:00.000Z',
    });
    assert.equal(editedLog.durationMinutes, 14);
    assert.equal(editedLog.completedAt, firstLog.completedAt);

    const afterEditRecord = recordBenchmarkResult(edited, afterFirst.updatedProgression).updatedProgression;
    const afterEdit = processBenchmarkCompletion(
      edited,
      editedLog,
      afterEditRecord,
      [editedLog],
      '2026-12-18'
    );
    assert.equal(afterEdit.updatedProgression.xp, xpAfterFirst);
    assert.equal(afterEdit.updatedProgression.totalWorkoutsCompleted, totalAfterFirst);
    assert.equal(afterEdit.updatedProgression.currentStreak, streakAfterFirst);
    assert.equal(afterEdit.updatedProgression.benchmarkHistory?.length, 1);

    // Ponovljeno identično spremanje je strogo idempotentno
    const afterIdenticalRecord = recordBenchmarkResult(edited, afterEdit.updatedProgression).updatedProgression;
    const afterIdentical = processBenchmarkCompletion(
      edited,
      editedLog,
      afterIdenticalRecord,
      [editedLog],
      '2026-12-18'
    );
    assert.equal(afterIdentical.updatedProgression.xp, xpAfterFirst);
    assert.equal(afterIdentical.updatedProgression.totalWorkoutsCompleted, totalAfterFirst);
    assert.equal(afterIdentical.updatedProgression.benchmarkHistory?.length, 1);
  });
});

// ============================================================================
// Block T: Consolidated Finalization – Identitet (dateKey + sessionId) i semantička verifikacija migracije (Req 8)
// ============================================================================
describe('Benchmark 2.0 – T. Consolidated Finalization: Identitet (dateKey + sessionId) i duboka semantička verifikacija migracije', () => {
  function makeSessionChallengeLog(dateKey: string, sessionId: string, reps = 5, rir = 4): WorkoutLog {
    return {
      dateKey,
      sessionId,
      workoutId: 'workout_challenge',
      title: 'Dnevni Izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: `${dateKey}T10:00:00.000Z`,
      durationMinutes: 10,
      userNotes: `Bilješka za ${dateKey}`,
      completedExerciseIds: ['chal_pushups'],
      performedExercises: [
        {
          exerciseId: 'chal_pushups',
          name: 'Standardni sklekovi na podu',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          actualCount: reps * 3,
          executionQuality: 'clean',
          variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
          sets: [
            { setNumber: 1, status: 'completed', reps, rir },
            { setNumber: 2, status: 'completed', reps, rir },
            { setNumber: 3, status: 'completed', reps, rir },
          ],
        },
      ],
    };
  }

  interface MiniStoreEntry {
    parent: Record<string, unknown>;
    performedExercises: Map<string, Record<string, unknown>>;
    sets: Map<string, Record<string, unknown>>;
    painEvents: Map<string, Record<string, unknown>>;
  }

  function makeMiniStore(ownerId = 'uid_t') {
    const docs = new Map<string, MiniStoreEntry>();
    const ts = { seconds: 1790000000, nanoseconds: 0, toMillis: () => 1790000000000 };

    const seed = (log: WorkoutLog, docId: string) => {
      const bundle = buildNormalizedWorkoutLogBundle(log, ownerId, docId);
      const peMap = new Map<string, Record<string, unknown>>();
      const setMap = new Map<string, Record<string, unknown>>();
      const painMap = new Map<string, Record<string, unknown>>();
      for (const pe of bundle.performedExercises) peMap.set(pe.docId, { ...pe.data, createdAt: ts, updatedAt: ts });
      for (const s of bundle.sets) setMap.set(s.docId, { ...s.data, createdAt: ts, updatedAt: ts });
      for (const p of bundle.painEvents) painMap.set(p.docId, { ...p.data, createdAt: ts, updatedAt: ts });
      docs.set(docId, {
        parent: { ...bundle.parentDoc, detailsStatus: 'complete', createdAt: ts, updatedAt: ts },
        performedExercises: peMap,
        sets: setMap,
        painEvents: painMap,
      });
    };

    const listParentSnapshots = () =>
      Array.from(docs.entries()).map(([id, entry]) => ({ id, data: { ...entry.parent } }));

    const makePersistenceAdapter = (logId: string): WorkoutLogPersistenceAdapter => ({
      getExistingParent: async () => (docs.has(logId) ? { ...docs.get(logId)!.parent } : null),
      createAtomicSingleBatch: async (parentPayload, childOps) => {
        const entry: MiniStoreEntry = {
          parent: { ...parentPayload, createdAt: parentPayload.createdAt ?? ts, updatedAt: parentPayload.updatedAt ?? ts },
          performedExercises: new Map(),
          sets: new Map(),
          painEvents: new Map(),
        };
        for (const op of childOps) {
          entry[op.subcollection].set(op.docId, {
            ...op.payload,
            createdAt: op.payload.createdAt ?? ts,
            updatedAt: op.payload.updatedAt ?? ts,
          });
        }
        docs.set(logId, entry);
      },
      createParentDoc: async parentPayload => {
        docs.set(logId, {
          parent: { ...parentPayload, createdAt: parentPayload.createdAt ?? ts, updatedAt: parentPayload.updatedAt ?? ts },
          performedExercises: new Map(),
          sets: new Map(),
          painEvents: new Map(),
        });
      },
      finalizeParentComplete: async () => {
        const e = docs.get(logId);
        if (e) e.parent = { ...e.parent, detailsStatus: 'complete', updatedAt: ts };
      },
      updateParentDoc: async parentPayload => {
        const existing = docs.get(logId);
        const createdAt = existing?.parent.createdAt ?? ts;
        if (existing) {
          existing.parent = { ...parentPayload, createdAt };
        } else {
          docs.set(logId, {
            parent: { ...parentPayload, createdAt },
            performedExercises: new Map(),
            sets: new Map(),
            painEvents: new Map(),
          });
        }
      },
      fetchAllExistingChildren: async () => {
        const e = docs.get(logId);
        return {
          performedExercises: {
            docs: e ? Array.from(e.performedExercises.entries()).map(([id, data]) => ({ id, data: { ...data } })) : [],
            complete: true,
          },
          sets: {
            docs: e ? Array.from(e.sets.entries()).map(([id, data]) => ({ id, data: { ...data } })) : [],
            complete: true,
          },
          painEvents: {
            docs: e ? Array.from(e.painEvents.entries()).map(([id, data]) => ({ id, data: { ...data } })) : [],
            complete: true,
          },
        };
      },
      commitChildUpsertBatches: async batches => {
        const e = docs.get(logId);
        if (!e) return;
        for (const batch of batches) {
          for (const op of batch) {
            e[op.subcollection].set(op.docId, {
              ...op.payload,
              createdAt: op.payload.createdAt ?? ts,
              updatedAt: op.payload.updatedAt ?? ts,
            });
          }
        }
      },
      commitChildDeleteBatches: async batches => {
        const e = docs.get(logId);
        if (!e) return;
        for (const batch of batches) {
          for (const op of batch) {
            e[op.subcollection].delete(op.docId);
          }
        }
      },
      createServerTimestamp: () => ts,
    });

    const deleteDocAndChildren = async (docId: string) => {
      const entry = docs.get(docId);
      if (!entry) return { deletedChildCount: 0, deletedParent: false };
      const deletedChildCount =
        entry.performedExercises.size + entry.sets.size + entry.painEvents.size;
      docs.delete(docId);
      return { deletedChildCount, deletedParent: true };
    };

    let corruptTargetOnWrite: ((entry: MiniStoreEntry) => void) | null = null;

    const migrationAdapter: WorkoutLogMigrationAdapter = {
      getParentDoc: async docId => (docs.has(docId) ? { ...docs.get(docId)!.parent } : null),
      fetchAllChildren: async docId => {
        const e = docs.get(docId);
        return {
          performedExercises: {
            docs: e ? Array.from(e.performedExercises.entries()).map(([id, data]) => ({ id, data: { ...data } })) : [],
            complete: true,
          },
          sets: {
            docs: e ? Array.from(e.sets.entries()).map(([id, data]) => ({ id, data: { ...data } })) : [],
            complete: true,
          },
          painEvents: {
            docs: e ? Array.from(e.painEvents.entries()).map(([id, data]) => ({ id, data: { ...data } })) : [],
            complete: true,
          },
        };
      },
      persistToDocId: async ({ log, logId, sourceProvenance, preservedTimestamps }) => {
        const res = await persistWorkoutLogWithAdapter({
          log,
          ownerId,
          logId,
          adapter: makePersistenceAdapter(logId),
          sourceProvenance,
          preservedTimestamps,
        });
        if (corruptTargetOnWrite && docs.has(logId)) {
          corruptTargetOnWrite(docs.get(logId)!);
        }
        return res;
      },
      deleteDocAndChildren,
    };

    const deletionAdapter: WorkoutLogDeletionAdapter = {
      getParentDoc: async docId => (docs.has(docId) ? { ...docs.get(docId)!.parent } : null),
      listAllParentDocs: async () => listParentSnapshots(),
      deleteDocAndChildren,
    };

    return {
      docs,
      seed,
      listParentSnapshots,
      migrationAdapter,
      deletionAdapter,
      setCorruptHook: (fn: typeof corruptTargetOnWrite) => {
        corruptTargetOnWrite = fn;
      },
    };
  }

  it('T1: isti sessionId na dva različita datuma ostaje odvojen u identitetu, saveWorkoutLog, migraciji i brisanju', async () => {
    const sharedSid = 'sess_shared_cross_date';
    const logDay1 = makeSessionChallengeLog('2026-10-01', sharedSid, 5, 4);
    const logDay2 = makeSessionChallengeLog('2026-10-02', sharedSid, 6, 5);

    assert.equal(getCanonicalWorkoutLogIdentity(logDay1), `session::2026-10-01::${sharedSid}`);
    assert.equal(getCanonicalWorkoutLogIdentity(logDay2), `session::2026-10-02::${sharedSid}`);
    assert.notEqual(getCanonicalWorkoutLogIdentity(logDay1), getCanonicalWorkoutLogIdentity(logDay2));

    // Lokalni storage saveWorkoutLog čuva oba datuma odvojeno
    const memStorage = new Map<string, string>();
    const prevLS = (globalThis as { localStorage?: Storage }).localStorage;
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => { memStorage.set(k, v); },
      removeItem: (k: string) => { memStorage.delete(k); },
      clear: () => { memStorage.clear(); },
      key: (i: number) => Array.from(memStorage.keys())[i] ?? null,
      get length() { return memStorage.size; },
    };
    try {
      saveWorkoutLog(logDay1);
      saveWorkoutLog(logDay2);
      const stored = loadWorkoutLogs().filter(l => l.sessionId === sharedSid);
      assert.equal(stored.length, 2, 'Isti sessionId na različitim datumima ne smije pregaziti drugi datum');
      assert.ok(stored.some(l => l.dateKey === '2026-10-01' && l.sessionId === sharedSid));
      assert.ok(stored.some(l => l.dateKey === '2026-10-02' && l.sessionId === sharedSid));
    } finally {
      if (prevLS === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        (globalThis as { localStorage?: Storage }).localStorage = prevLS;
      }
    }

    // Cloud migracija migrira oba neovisno
    const store = makeMiniStore('uid_t1');
    store.seed(logDay1, makePreviousSessionLogDocId(logDay1)!);
    store.seed(logDay2, makePreviousSessionLogDocId(logDay2)!);

    const mig = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_t1',
      allLogSnapshots: store.listParentSnapshots(),
      localLogs: [logDay1, logDay2],
      adapter: store.migrationAdapter,
    });
    assert.equal(mig.migratedCount, 2);
    assert.equal(store.docs.has(makeSafeLogDocId(logDay1)), true);
    assert.equal(store.docs.has(makeSafeLogDocId(logDay2)), true);

    // Brisanje za 2026-10-01 NE SMIJE obrisati 2026-10-02!
    const del = await deleteWorkoutLogWithAdapter({
      log: logDay1,
      adapter: store.deletionAdapter,
    });
    assert.deepEqual(del.deletedDocIds, [makeSafeLogDocId(logDay1)]);
    assert.equal(store.docs.has(makeSafeLogDocId(logDay1)), false);
    assert.equal(store.docs.has(makeSafeLogDocId(logDay2)), true);
  });

  it('T2: duboka semantička verifikacija detektira neslaganje u parent i child payloadu te NE briše stari dokument', async () => {
    // 2a: Parent field mismatch (oštećen userNotes nakon zapisa)
    const logA = makeSessionChallengeLog('2026-10-05', 'sess_sem_parent', 5, 4);
    const oldDocA = makePreviousSessionLogDocId(logA)!;
    const storeA = makeMiniStore('uid_t2a');
    storeA.seed(logA, oldDocA);
    storeA.setCorruptHook(entry => {
      entry.parent.userNotes = 'KORUMPIRANA_BILJESKA';
    });

    const migA = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_t2a',
      allLogSnapshots: storeA.listParentSnapshots(),
      localLogs: [logA],
      adapter: storeA.migrationAdapter,
    });
    assert.equal(migA.deferredCount, 1);
    assert.equal(migA.entries[0].status, 'deferred_incomplete_target');
    assert.equal(migA.entries[0].deletedOldDoc, false);
    assert.equal(storeA.docs.has(oldDocA), true, 'Stari doc se NE smije obrisati ako parent polja ne odgovaraju');

    // 2b: Child payload mismatch (isti broj child dokumenata i valjan logId, ali pogrešan reps/rir u setu)
    const logB = makeSessionChallengeLog('2026-10-06', 'sess_sem_child', 5, 4);
    const oldDocB = makePreviousSessionLogDocId(logB)!;
    const storeB = makeMiniStore('uid_t2b');
    storeB.seed(logB, oldDocB);
    storeB.setCorruptHook(entry => {
      const firstSetKey = Array.from(entry.sets.keys())[0];
      const existingSet = entry.sets.get(firstSetKey)!;
      entry.sets.set(firstSetKey, { ...existingSet, reps: 99, rir: 0 });
    });

    const migB = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_t2b',
      allLogSnapshots: storeB.listParentSnapshots(),
      localLogs: [logB],
      adapter: storeB.migrationAdapter,
    });
    assert.equal(migB.deferredCount, 1);
    assert.equal(migB.entries[0].status, 'deferred_incomplete_target');
    assert.equal(migB.entries[0].deletedOldDoc, false);
    assert.equal(storeB.docs.has(oldDocB), true, 'Stari doc se NE smije obrisati ako child set payload ne odgovara');
  });

  it('T3: nepoznati/dvosmisleni stari docId (deferred_ambiguous_source) i konflikt kanonskog zapisa (deferred_conflict) nikada ne brišu podatke', async () => {
    const logAmb = makeSessionChallengeLog('2026-10-07', 'sess_ambig_1', 5, 4);
    const weirdDocId = '2026-10-07__custom_unknown_prefix__sess_ambig_1';
    assert.equal(classifySessionLogDocId(weirdDocId, logAmb), 'ambiguous');
    assert.equal(isPreviousFormatSessionDocId(weirdDocId, logAmb), false);

    const storeAmb = makeMiniStore('uid_t3a');
    storeAmb.seed(logAmb, weirdDocId);

    const migAmb = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_t3a',
      allLogSnapshots: storeAmb.listParentSnapshots(),
      localLogs: [],
      adapter: storeAmb.migrationAdapter,
    });
    assert.equal(migAmb.deferredCount, 1);
    assert.equal(migAmb.entries[0].status, 'deferred_ambiguous_source');
    assert.equal(migAmb.entries[0].deletedOldDoc, false);
    assert.equal(storeAmb.docs.has(weirdDocId), true);

    // Konflikt: postojeći kanonski dokument ima drugi workoutId/type od starog dokumenta s istim (dateKey, sessionId)
    const oldChallenge = makeSessionChallengeLog('2026-10-08', 'sess_conflict_1', 5, 4);
    const canonicalDifferentWorkout: WorkoutLog = {
      ...oldChallenge,
      workoutId: 'workout_strength_a',
      title: 'Trening A',
      type: 'strength_a',
    };
    const oldDocConflict = makePreviousSessionLogDocId(oldChallenge)!;
    const canonicalDocConflict = makeSafeLogDocId(oldChallenge);

    const storeConf = makeMiniStore('uid_t3b');
    storeConf.seed(oldChallenge, oldDocConflict);
    storeConf.seed(canonicalDifferentWorkout, canonicalDocConflict);

    const migConf = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: 'uid_t3b',
      allLogSnapshots: storeConf.listParentSnapshots(),
      localLogs: [],
      adapter: storeConf.migrationAdapter,
    });
    assert.equal(migConf.deferredCount, 1);
    assert.equal(migConf.entries[0].status, 'deferred_conflict');
    assert.equal(migConf.entries[0].deletedOldDoc, false);
    assert.equal(storeConf.docs.has(oldDocConflict), true);
    assert.equal(storeConf.docs.has(canonicalDocConflict), true);
  });
});









describe('C4 – Benchmark defaults are independent from global program progression', () => {
  it('does not increase unmeasured Benchmark fallback targets when calisthenicsLevel rises', () => {
    const beginner = computeBenchmarkScaling({
      calisthenicsLevel: 1,
      benchmarkHistory: [],
    });
    const advanced = computeBenchmarkScaling({
      calisthenicsLevel: 10,
      benchmarkHistory: [],
    });

    assert.deepEqual(
      {
        effectiveMaxPushups: advanced.effectiveMaxPushups,
        pushWorkingReps: advanced.pushWorkingReps,
        emomPushReps: advanced.emomPushReps,
        pyramidPeak: advanced.pyramidPeak,
        wallSitWorkSec: advanced.wallSitWorkSec,
        plankWorkSec: advanced.plankWorkSec,
        effectiveUpperBackSec: advanced.effectiveUpperBackSec,
      },
      {
        effectiveMaxPushups: beginner.effectiveMaxPushups,
        pushWorkingReps: beginner.pushWorkingReps,
        emomPushReps: beginner.emomPushReps,
        pyramidPeak: beginner.pyramidPeak,
        wallSitWorkSec: beginner.wallSitWorkSec,
        plankWorkSec: beginner.plankWorkSec,
        effectiveUpperBackSec: beginner.effectiveUpperBackSec,
      }
    );
    assert.equal(advanced.pushupsSource.sourceQuality, 'none');
    assert.equal(advanced.wallSitSource.sourceQuality, 'none');
    assert.equal(advanced.plankSource.sourceQuality, 'none');
    assert.equal(advanced.upperBackSource.sourceQuality, 'none');
  });

  it('uses the same measured working targets across global program levels when Benchmark data is valid', () => {
    const benchmarkHistory = [
      makeValidBenchmark('2026-12-01', {
        wallSitSeconds: 60,
        plankSeconds: 90,
        maxPushups: 20,
        upperBackHoldSeconds: 45,
      }),
    ];
    const lowLevel = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory });
    const highLevel = computeBenchmarkScaling({ calisthenicsLevel: 10, benchmarkHistory });

    assert.equal(highLevel.pushWorkingReps, lowLevel.pushWorkingReps);
    assert.equal(highLevel.wallSitWorkSec, lowLevel.wallSitWorkSec);
    assert.equal(highLevel.plankWorkSec, lowLevel.plankWorkSec);
    assert.equal(highLevel.pushupsSource.effectiveValue, 20);
    assert.equal(highLevel.wallSitSource.effectiveValue, 60);
    assert.equal(highLevel.plankSource.effectiveValue, 90);
  });
});
