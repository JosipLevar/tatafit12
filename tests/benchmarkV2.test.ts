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
  evaluatePushupRegressionCalibrationStatus,
  formatInclineCalibrationSurfaceHr,
  formatInclineLoadLabel,
  getBenchmarkForDate,
  getEffectiveBenchmarkTestQuality,
  getLatestBenchmark,
  getPreviousBenchmarkBeforeDate,
  hasAnyAttemptedBenchmarkTest,
  hasExerciseAttributedPain,
  hasPreExistingPainOnly,
  isBenchmarkTestUsableForScaling,
  isStopReasonAllowedForValidTest,
  resolveConfirmedTodayBenchmarkValues,
  resolveQualityWithStopReason,
  sanitizeBenchmarkHistory,
  sanitizePushupRegressionCalibration,
  validatePushupRegressionCalibration,
} from '../src/utils/benchmarkProgression';
import { getAdaptiveDailyPlan } from '../src/utils/dailyWorkoutGenerator';
import {
  buildBenchmarkResultFromDraft,
  buildInitialBenchmarkDraft,
} from '../src/components/BenchmarkModal';
import {
  BENCHMARK_WORKOUT_TEMPLATE,
  getWorkoutDatabase,
} from '../src/data/workouts';
import { buildBenchmarkWorkoutLog } from '../src/utils/dailyActivityStatus';
import {
  processBenchmarkCompletion,
  recordBenchmarkResult,
} from '../src/utils/progressionEngine';
import {
  deserializeWorkoutLogFromFirestore,
  sanitizeWorkoutLogForFirestore,
} from '../src/utils/workoutLogSanitizer';
import {
  buildNormalizedWorkoutLogBundle,
  persistWorkoutLogWithAdapter,
  reassembleWorkoutLogFromSubcollections,
  WorkoutLogPersistenceAdapter,
} from '../src/utils/normalizedFirestoreCodec';
import {
  mergeCloudAndLocalData,
  sanitizeProgressionForFirestore,
} from '../src/utils/cloudSync';
import { getDefaultProgression, TodayState } from '../src/utils/storage';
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


