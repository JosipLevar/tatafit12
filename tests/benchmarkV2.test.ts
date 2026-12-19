import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BenchmarkResult,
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
  resolveConfirmedTodayBenchmarkValues,
  sanitizeBenchmarkHistory,
} from '../src/utils/benchmarkProgression';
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

  it('promjena upperBackHoldSeconds NE mijenja towel biceps, towel row, yoga block chest crush, trap raise niti pyramid W-T', () => {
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

    for (const id of ['iso_towel_row_upper_back', 'iso_yoga_block_chest_crush']) {
      assert.equal(
        findExercise(low, id).reps,
        findExercise(high, id).reps
      );
    }
    // Allowed rough scapular reference on iso_supine_elbow_back_drive
    assert.notEqual(
      findExercise(low, 'iso_supine_elbow_back_drive').reps,
      findExercise(high, 'iso_supine_elbow_back_drive').reps
    );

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
    assert.equal(invalidScale.scapularHoldWorkSec, defaultScale.scapularHoldWorkSec);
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
