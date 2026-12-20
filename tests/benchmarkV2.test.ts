import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BenchmarkResult,
  BenchmarkStopReason,
  BenchmarkTestQuality,
  DailyReadiness,
  UserProgression,
  WorkoutLog,
} from '../src/types/workout';
import {
  areAllBenchmarkTestsValid,
  BENCHMARK_TEST_IDS,
  buildBenchmarkComparison,
  computeBenchmarkScaling,
  countUsableBenchmarkTests,
  countValidBenchmarkTests,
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
  it('ekstremno niski valjani sklekovi (1, 2, 3, 5, 8, 10) nikada ne podižu radni cilj iznad izmjerene sposobnosti ni u workouts.ts ni u phase3Programs.ts', () => {
    for (const maxPushups of [1, 2, 3, 5, 8, 10]) {
      const bench = makeValidBenchmark('2026-12-10', {
        wallSitSeconds: 60,
        plankSeconds: 60,
        maxPushups,
        upperBackHoldSeconds: 40,
      });
      const scale = computeBenchmarkScaling({ calisthenicsLevel: 2, benchmarkHistory: [bench] });
      assert.equal(scale.pushupsSource.scalingZone, 'low');
      assert.ok(scale.pushWorkingReps >= 1 && scale.pushWorkingReps <= maxPushups);
      assert.ok(scale.emomPushReps >= 1 && scale.emomPushReps <= scale.pushWorkingReps);
      assert.ok(scale.pyramidPeak >= 1 && scale.pyramidPeak <= maxPushups);
      assert.ok(scale.pushupChallengeDailyTarget >= 5 && scale.pushupChallengeDailyTarget <= 50);

      const prog = makeScalingProgression([bench], 2);
      const calPush = findExercise(prog, 'upper_deep_pushups_handles', 'calisthenics');
      const strBPush = findExercise(prog, 'upper_deep_pushups_handles', 'strength_b');
      const strCPush = findExercise(prog, 'upper_deep_pushups_handles', 'strength_c');
      const emomPush = findExercise(prog, 'emom_pushups_minute', 'emom');
      const challengePush = findExercise(prog, 'chal_pushups', 'challenge');

      assert.ok(
        (calPush.targetCount ?? 0) <= maxPushups,
        `calisthenics pushups (${calPush.targetCount}) ne smiju premašiti max=${maxPushups}`
      );
      assert.ok(
        (strBPush.targetCount ?? 0) <= maxPushups,
        `strength_b pushups (${strBPush.targetCount}) ne smiju premašiti max=${maxPushups}`
      );
      assert.ok(
        (strCPush.targetCount ?? 0) >= 1 && (strCPush.targetCount ?? 0) <= maxPushups,
        `strength_c tempo pushups (${strCPush.targetCount}) moraju biti 1..${maxPushups}`
      );
      assert.ok(
        (emomPush.targetCount ?? 0) <= maxPushups,
        `emom pushups (${emomPush.targetCount}) ne smiju premašiti max=${maxPushups}`
      );
      assert.equal(challengePush.targetCount, scale.pushupChallengeDailyTarget);
      assert.ok(
        (challengePush.targetCount ?? 0) <= 50,
        `challenge pushups (${challengePush.targetCount}) ne smiju skočiti na 100 za max=${maxPushups}`
      );
    }

    // Konkretna provjera za maxPushups = 1: radni cilj 1, Trening B 1, Trening C 1, EMOM 1, izazov 5
    const oneRepProg = makeScalingProgression([
      makeValidBenchmark('2026-12-10', { maxPushups: 1 }),
    ]);
    assert.equal(findExercise(oneRepProg, 'upper_deep_pushups_handles', 'strength_b').targetCount, 1);
    assert.equal(findExercise(oneRepProg, 'upper_deep_pushups_handles', 'strength_c').targetCount, 1);
    assert.equal(findExercise(oneRepProg, 'emom_pushups_minute', 'emom').targetCount, 1);
    assert.equal(findExercise(oneRepProg, 'chal_pushups', 'challenge').targetCount, 5);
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

    // Full monotonicity sweep: pushups 1..70
    let prevPush = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: 1 })] });
    for (let v = 2; v <= 70; v++) {
      const cur = computeBenchmarkScaling({ calisthenicsLevel: 1, benchmarkHistory: [makeValidBenchmark('2026-12-01', { maxPushups: v })] });
      assert.ok(cur.pushWorkingReps >= prevPush.pushWorkingReps, `pushWorkingReps pad na ${v}`);
      assert.ok(cur.emomPushReps >= prevPush.emomPushReps, `emomPushReps pad na ${v}`);
      assert.ok(cur.pyramidPeak >= prevPush.pyramidPeak, `pyramidPeak pad na ${v}`);
      assert.ok(cur.pushupChallengeDailyTarget >= prevPush.pushupChallengeDailyTarget, `challenge pad na ${v}`);
      assert.ok(cur.pushWorkingReps <= v, `pushWorkingReps > ${v}`);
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

  it('niski legacy rezultat bez testAssessments ostaje ispod izmjerene vrijednosti uz 0.9 konzervativni faktor', () => {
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
    assert.ok(scale.pushWorkingReps <= 2);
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

    // 2. YELLOW + benchmark due -> benchmark se odgađa, Rolling Queue nastavlja na strength_b i poštuje niske sklekove (<= 3)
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
    assert.ok((pushEx!.targetCount ?? 99) <= 3, 'yellow strength_b ne smije podići sklekove iznad max=3');

    // 3. RED + benchmark due -> recovery_choice, never benchmark
    const redPlan = getAdaptiveDailyPlan(
      '2026-12-18',
      lowPushDueProgression,
      [recentBackLog, recentStrengthALog],
      'red',
      redReadiness
    );
    assert.equal(redPlan.workout.type, 'recovery_choice');

    // 4. GREEN + recent benchmark (< 28 days) -> Rolling Queue stays untouched (strength_b after strength_a)
    const recentBenchProg = makeBaseProgression({
      totalWorkoutsCompleted: 10,
      calisthenicsLevel: 2,
      benchmarkHistory: [
        makeValidBenchmark('2026-12-10', {
          wallSitSeconds: 10,
          plankSeconds: 10,
          maxPushups: 3,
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
    assert.ok((greenPushEx!.targetCount ?? 99) <= 3);
  });
});

