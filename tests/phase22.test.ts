import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_USER_EQUIPMENT,
  EXERCISE_METADATA_REGISTRY,
} from '../src/data/exerciseCatalog';
import { getWorkoutDatabase } from '../src/data/workouts';
import { getDefaultProgression } from '../src/utils/storage';
import type { TodayState } from '../src/utils/storage';
import {
  buildReliableWorkoutLog,
  classifyWorkoutLogExecution,
  normalizeWorkoutLog,
} from '../src/utils/workoutLogging';
import {
  UNMEASURED_SETS_CONSERVATIVE_FACTOR,
  analyzeCompletedLogExecution,
  computePerformedExerciseDose,
  computeTrainingBalance,
} from '../src/utils/trainingBalanceEngine';
import {
  classifyActualStrengthSlot,
  computeStrengthQueueState,
} from '../src/utils/trainingQueueEngine';
import {
  deserializeWorkoutLogFromFirestore,
  sanitizeWorkoutLogForFirestore,
} from '../src/utils/workoutLogSanitizer';
import type { DailyWorkout, PerformedExerciseRecord, WorkoutLog } from '../src/types/workout';

const defaultProgression = getDefaultProgression();
const workoutDb = getWorkoutDatabase(defaultProgression);

function getTemplate(type: DailyWorkout['type']): DailyWorkout {
  const tpl = workoutDb.find(w => w.type === type);
  assert.ok(tpl, `Workout template for type "${type}" must exist`);
  return { ...tpl, dateKey: '2026-12-16' };
}

function makeTodayState(
  dateKey: string,
  workoutId: string,
  overrides: Partial<TodayState> = {}
): TodayState {
  return {
    dateKey,
    workoutId,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: false,
    ...overrides,
  };
}

// ============================================================================
// 1. WORKOUT LOGGING — EXPLICIT WHOLE-SESSION CONFIRMATION (TESTS 1–5)
// ============================================================================
describe('Phase 2.2 — Workout Logging: Explicit Session Confirmation (Tests 1–5)', () => {
  const upperTpl = getTemplate('calisthenics');
  const dateKey = '2026-12-16';
  const asOfDate = '2026-12-16';

  it('Test 1: explicitly confirmed session with 0 ticked exercises -> confirmed session, 0 completed rows, 0 invented volume, queue does NOT advance', () => {
    const log = buildReliableWorkoutLog({
      dateKey: '2026-12-15',
      plannedWorkout: { ...upperTpl, dateKey: '2026-12-15' },
      activeWorkout: { ...upperTpl, dateKey: '2026-12-15' },
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState('2026-12-15', upperTpl.id),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Potvrdio cijelu sesiju bez označavanja pojedinačnih vježbi',
      durationMinutes: 22,
      sessionConfirmedWithoutExerciseTracking: true,
    });

    assert.equal(log.sessionConfirmedWithoutExerciseTracking, true);
    assert.equal(log.completedExerciseIds.length, 0);
    assert.ok(Array.isArray(log.performedExercises) && log.performedExercises.length > 0);
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'completed').length,
      0,
      'No individual exercise may get status completed'
    );
    assert.ok(
      log.performedExercises!.every(p => p.status === 'unconfirmed'),
      'All unticked exercises must remain unconfirmed'
    );

    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'session_confirmed_without_exercise_details');
    assert.equal(summary.isSessionExplicitlyConfirmed, true);
    assert.equal(summary.confirmedCount, 0);
    assert.equal(summary.unconfirmedCount, upperTpl.exercises.length);

    // Balance Engine must NOT invent muscle volume from unconfirmed exercises
    const balance = computeTrainingBalance([log], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.categories.horizontal_push.workUnits7d, 0);
    assert.equal(balance.categories.horizontal_pull.workUnits7d, 0);
    assert.equal(balance.domains.strength_muscular.sessions7d, 0);

    // Strength Queue must NOT advance based on unconfirmed exercises
    const analyzed = analyzeCompletedLogExecution(log, asOfDate);
    assert.ok(analyzed);
    assert.equal(classifyActualStrengthSlot(analyzed!), null);
    const queue = computeStrengthQueueState([log], asOfDate, balance);
    assert.equal(queue.lastCompletedSlot, null);
    assert.equal(queue.nextNaturalSlot, 'A');
  });

  it('Test 2: finished session WITHOUT explicit whole-session confirmation & 0 ticked exercises -> NOT treated as confirmed session', () => {
    const log = buildReliableWorkoutLog({
      dateKey: '2026-12-15',
      plannedWorkout: { ...upperTpl, dateKey: '2026-12-15' },
      activeWorkout: { ...upperTpl, dateKey: '2026-12-15' },
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState('2026-12-15', upperTpl.id),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Samo kliknuo Završi trening bez potvrde sesije i bez kvačica',
      durationMinutes: 18,
    });

    assert.equal(log.sessionConfirmedWithoutExerciseTracking, undefined);
    assert.equal(log.completedExerciseIds.length, 0);
    assert.ok(log.performedExercises!.every(p => p.status === 'unconfirmed'));

    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'no_confirmed_exercises');
    assert.equal(summary.isSessionExplicitlyConfirmed, false);
    assert.equal(summary.confirmedCount, 0);

    const balance = computeTrainingBalance([log], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.categories.horizontal_push.workUnits7d, 0);
    const queue = computeStrengthQueueState([log], asOfDate, balance);
    assert.equal(queue.lastCompletedSlot, null);
  });

  it('Test 3: explicitly confirmed session with partial ticked exercises -> ticked completed, unticked unconfirmed, classified partial', () => {
    const ticked = upperTpl.exercises.slice(0, 2).map(e => e.id);
    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: upperTpl,
      activeWorkout: upperTpl,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(dateKey, upperTpl.id, {
        completedExerciseIds: ticked,
      }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Odradio 2 vježbe i potvrdio sesiju',
      durationMinutes: 14,
      sessionConfirmedWithoutExerciseTracking: true,
    });

    assert.equal(log.sessionConfirmedWithoutExerciseTracking, true);
    assert.deepEqual(log.completedExerciseIds, ticked);
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'completed').length,
      2
    );
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'unconfirmed').length,
      upperTpl.exercises.length - 2
    );

    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'partial_exercises_confirmed');
    assert.equal(summary.isSessionExplicitlyConfirmed, true);
    assert.equal(summary.confirmedCount, 2);
    assert.equal(summary.unconfirmedCount, upperTpl.exercises.length - 2);
  });

  it('Test 4: confirmed session must NEVER auto-mark unticked or explicitly skipped exercises as completed', () => {
    const tickedId = upperTpl.exercises[0].id;
    const explicitSkippedId = upperTpl.exercises[1].id;
    const untickedIds = upperTpl.exercises.slice(2).map(e => e.id);

    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: upperTpl,
      activeWorkout: upperTpl,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(dateKey, upperTpl.id, {
        completedExerciseIds: [tickedId],
        skippedExerciseIds: [explicitSkippedId],
      }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 12,
      sessionConfirmedWithoutExerciseTracking: true,
    });

    const byId = new Map(log.performedExercises!.map(p => [p.exerciseId, p]));
    assert.equal(byId.get(tickedId)?.status, 'completed');
    assert.equal(byId.get(explicitSkippedId)?.status, 'skipped');
    for (const uId of untickedIds) {
      assert.equal(
        byId.get(uId)?.status,
        'unconfirmed',
        `Unticked exercise ${uId} must remain unconfirmed, NEVER completed`
      );
      assert.ok(!log.completedExerciseIds.includes(uId));
    }
  });

  it('Test 5: legacy logs without new optional fields remain 100% backward compatible', () => {
    const realLegacyLogs: WorkoutLog[] = [
      {
        dateKey: '2026-11-10',
        workoutId: 'animal_flow_primal_foundations_2026-11-10',
        title: 'Animal Flow: Primal Kretanje & Trup',
        type: 'animal_flow',
        status: 'completed',
        completedAt: '2026-11-10T17:15:00.000Z',
        durationMinutes: 20,
        painRating: 1,
        difficultyFeedback: 'just_right',
        userNotes: 'Povijesni zapis bez novih polja.',
        completedExerciseIds: ['af_beast_hold', 'af_crab_reach'],
      },
      {
        dateKey: '2026-11-13',
        workoutId: 'workout_back_bulletproof_primary_2026-11-13',
        title: 'Bulletproof Leđa & Donji Lanac',
        type: 'back_bulletproof',
        status: 'completed',
        completedAt: '2026-11-13T17:30:00.000Z',
        durationMinutes: 25,
        painRating: 1,
        difficultyFeedback: 'just_right',
        userNotes: 'Povijesni zapis za leđa.',
        completedExerciseIds: ['back_tibialis_raise', 'back_back_extensions'],
      },
    ];

    const legacyV1: WorkoutLog = {
      dateKey: '2026-11-18',
      workoutId: 'legacy_upper_2026-11-18',
      title: 'Stari gornji dio bez novih polja',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-11-18T10:00:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
    };

    const summary = classifyWorkoutLogExecution(legacyV1);
    assert.equal(summary.completeness, 'legacy_unstructured');
    assert.equal(summary.isSessionExplicitlyConfirmed, false);
    assert.equal(summary.confirmedCount, 1);

    const normalized = normalizeWorkoutLog(legacyV1);
    assert.equal(normalized.sessionConfirmedWithoutExerciseTracking, undefined);
    assert.equal(normalized.performedExercises?.[0].completedSets, undefined);

    // Anonymized historical legacy logs must process without error
    assert.ok(realLegacyLogs.length > 0, 'Expected anonymized historical legacy logs');
    const balance = computeTrainingBalance([...realLegacyLogs, legacyV1], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.ok(balance.categories.horizontal_push);
  });
});

// ============================================================================
// 2. ACTUAL EXERCISE DOSE — SETS, REPS/DURATION, RPE, NO DOUBLE-COUNTING (TESTS 6–10)
// ============================================================================
describe('Phase 2.2 — Actual Exercise Dose & Training Balance Integrity (Tests 6–10)', () => {
  const upperTpl = getTemplate('calisthenics');
  const dateKey = '2026-12-15';
  const asOfDate = '2026-12-16';

  it('Test 6: confirmed exercise without entered sets must NOT auto-receive completedSets === plannedSets', () => {
    const firstEx = upperTpl.exercises[0];
    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: { ...upperTpl, dateKey },
      activeWorkout: { ...upperTpl, dateKey },
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(dateKey, upperTpl.id, {
        completedExerciseIds: [firstEx.id],
      }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 10,
    });

    const row = log.performedExercises!.find(p => p.exerciseId === firstEx.id);
    assert.ok(row);
    assert.equal(row!.status, 'completed');
    assert.equal(row!.plannedSets, firstEx.sets, 'plannedSets must preserve template sets');
    assert.equal(
      row!.completedSets,
      undefined,
      'completedSets MUST stay undefined when user did not enter sets'
    );

    const analyzed = analyzeCompletedLogExecution(log, asOfDate);
    assert.ok(analyzed);
    assert.equal(analyzed!.exercises.length, 1);
    assert.equal(analyzed!.exercises[0].hasVerifiedSets, false);
    assert.equal(analyzed!.exercises[0].hasVerifiedVolume, false);
    assert.equal(
      analyzed!.exercises[0].doseFactor,
      UNMEASURED_SETS_CONSERVATIVE_FACTOR,
      'Unmeasured completed exercise must use conservative baseline (0.80), not plannedSets'
    );
  });

  it('Test 7: explicitly entered completedSets is properly recorded and honored by Balance Engine', () => {
    const firstEx = upperTpl.exercises[0];
    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: { ...upperTpl, dateKey },
      activeWorkout: { ...upperTpl, dateKey },
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(dateKey, upperTpl.id, {
        completedExerciseIds: [firstEx.id],
      }),
      exerciseCompletedSets: { [firstEx.id]: 2 },
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Odradio 2 serije umjesto planiranih',
      durationMinutes: 10,
    });

    const row = log.performedExercises!.find(p => p.exerciseId === firstEx.id);
    assert.ok(row);
    assert.equal(row!.plannedSets, firstEx.sets);
    assert.equal(row!.completedSets, 2);

    const analyzed = analyzeCompletedLogExecution(log, asOfDate);
    assert.ok(analyzed);
    assert.equal(analyzed!.exercises[0].hasVerifiedSets, true);
    assert.equal(analyzed!.exercises[0].hasVerifiedVolume, true);
    assert.equal(analyzed!.exercises[0].doseFactor, 0.67); // 2/3 rounded to 2 decimals
  });

  it('Test 8: actual reps/duration (actualCount) is cleanly distinguished from planned (plannedReps)', () => {
    const firstEx = upperTpl.exercises[0]; // e.g. plannedReps "10-12"
    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: { ...upperTpl, dateKey },
      activeWorkout: { ...upperTpl, dateKey },
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(dateKey, upperTpl.id, {
        completedExerciseIds: [firstEx.id],
        exerciseReps: { [firstEx.id]: 18 },
      }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 10,
    });

    const row = log.performedExercises!.find(p => p.exerciseId === firstEx.id);
    assert.ok(row);
    assert.equal(row!.plannedReps, firstEx.reps);
    assert.equal(row!.actualCount, 18);
    assert.equal(row!.completedSets, undefined);

    const balance = computeTrainingBalance([log], asOfDate, DEFAULT_USER_EQUIPMENT);
    const primaryCat = row!.primaryCategory!;
    assert.equal(
      balance.categories[primaryCat].knownVolume7d,
      18,
      'knownVolume7d must report actual logged reps/duration, not planned reps'
    );
  });

  it('Test 9: missing RPE is NEVER treated as a measured RPE', () => {
    const logNoRpe: WorkoutLog = {
      schemaVersion: 2,
      dateKey,
      workoutId: 'no_rpe_test',
      title: 'Gornji dio bez RPE',
      type: 'calisthenics',
      status: 'completed',
      completedAt: `${dateKey}T10:00:00.000Z`,
      durationMinutes: 15,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
      performedExercises: [
        {
          exerciseId: 'upper_deep_pushups_handles',
          name: 'Duboki sklekovi na ručkama',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          plannedReps: '12',
          // rpe intentionally omitted!
        },
      ],
    };

    const analyzed = analyzeCompletedLogExecution(logNoRpe, asOfDate);
    assert.ok(analyzed);
    assert.equal(analyzed!.exercises[0].measuredRpe, null);
    assert.equal(analyzed!.exercises[0].doseFactor, 1.0); // neutral intensityMod = 1.0

    const balance = computeTrainingBalance([logNoRpe], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(
      balance.categories.horizontal_push.avgRpe7d,
      null,
      'avgRpe7d must be null when neither exercise nor session RPE was measured'
    );

    // Contrast: when exercise-level RPE IS explicitly provided, avgRpe7d reports it accurately
    const logWithExRpe: WorkoutLog = {
      ...logNoRpe,
      performedExercises: [
        { ...logNoRpe.performedExercises![0], rpe: 8 },
      ],
    };
    const balanceWithRpe = computeTrainingBalance([logWithExRpe], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balanceWithRpe.categories.horizontal_push.avgRpe7d, 8);
  });

  it('Test 10: Training Balance Engine does NOT double-count planned and performed data', () => {
    const meta = EXERCISE_METADATA_REGISTRY.upper_deep_pushups_handles;
    const baseLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey,
      workoutId: 'double_count_guard',
      title: 'Test bez dvostrukog brojanja',
      type: 'calisthenics',
      status: 'completed',
      completedAt: `${dateKey}T10:00:00.000Z`,
      durationMinutes: 15,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
    };

    // Case 1: completedSets explicitly entered (2 sets x 12 = 24 reps) — changing plannedSets (2 vs 5) must NOT change dose!
    const peWithPlan2: PerformedExerciseRecord = {
      exerciseId: 'upper_deep_pushups_handles',
      name: 'Duboki sklekovi',
      status: 'completed',
      plannedSets: 2,
      completedSets: 2,
      plannedReps: '12',
      actualCount: 24,
    };
    const peWithPlan5: PerformedExerciseRecord = {
      ...peWithPlan2,
      plannedSets: 5,
    };
    const dosePlan2 = computePerformedExerciseDose(peWithPlan2, baseLog, meta);
    const dosePlan5 = computePerformedExerciseDose(peWithPlan5, baseLog, meta);
    assert.equal(
      dosePlan2,
      dosePlan5,
      'Changing plannedSets must NEVER alter dose when completedSets is entered'
    );
    // 2/3 = 0.67, actualCount=24 matches 2*12 -> volumeMod=1.0 -> exact 0.67 (not double-penalized against 5 planned sets!)
    assert.equal(dosePlan2, 0.67);

    // Case 2: completedSets omitted — changing plannedSets (1 vs 3 vs 6) must NOT change dose!
    const unmeasuredPlan1: PerformedExerciseRecord = {
      exerciseId: 'upper_deep_pushups_handles',
      name: 'Duboki sklekovi',
      status: 'completed',
      plannedSets: 1,
      plannedReps: '12',
    };
    const unmeasuredPlan6: PerformedExerciseRecord = {
      ...unmeasuredPlan1,
      plannedSets: 6,
    };
    const unmeasuredDose1 = computePerformedExerciseDose(unmeasuredPlan1, baseLog, meta);
    const unmeasuredDose6 = computePerformedExerciseDose(unmeasuredPlan6, baseLog, meta);
    assert.equal(unmeasuredDose1, UNMEASURED_SETS_CONSERVATIVE_FACTOR);
    assert.equal(
      unmeasuredDose1,
      unmeasuredDose6,
      'Changing plannedSets must NEVER alter dose when completedSets is missing'
    );

    // Full balance check across both logs
    const balA = computeTrainingBalance(
      [{ ...baseLog, performedExercises: [peWithPlan2] }],
      asOfDate,
      DEFAULT_USER_EQUIPMENT
    );
    const balB = computeTrainingBalance(
      [{ ...baseLog, performedExercises: [peWithPlan5] }],
      asOfDate,
      DEFAULT_USER_EQUIPMENT
    );
    assert.equal(
      balA.categories.horizontal_push.workUnits7d,
      balB.categories.horizontal_push.workUnits7d
    );
  });
});

// ============================================================================
// 3. FIRESTORE SANITIZATION & ROUND-TRIP DESERIALIZATION (TESTS 11–15)
// ============================================================================
describe('Phase 2.2 — Firestore Sanitization & Deserialization Integrity (Tests 11–15)', () => {
  const ownerId = 'test_uid_joza_123';

  function makeSanitizerLog(performedExercises: PerformedExerciseRecord[], overrides: Partial<WorkoutLog> = {}): WorkoutLog {
    return {
      schemaVersion: 2,
      dateKey: '2026-12-16',
      workoutId: 'calisthenics_2026-12-16',
      title: 'Gornji dio tijela & balans leđa',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-16T11:30:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Test sanitizacije',
      completedExerciseIds: performedExercises
        .filter(p => p.status === 'completed')
        .map(p => p.exerciseId),
      performedExercises,
      ...overrides,
    };
  }

  it('Test 11: status "completed" stays "completed" through sanitize and deserialize', () => {
    const input = makeSanitizerLog([
      {
        exerciseId: 'upper_deep_pushups_handles',
        name: 'Duboki sklekovi',
        status: 'completed',
        plannedSets: 3,
      },
    ]);

    const sanitized = sanitizeWorkoutLogForFirestore(input, ownerId);
    const storedRows = sanitized.performedExercises as Array<Record<string, unknown>>;
    assert.equal(storedRows[0].status, 'completed');

    const roundTripped = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(roundTripped.performedExercises?.[0].status, 'completed');
  });

  it('Test 12: status "skipped" stays "skipped" through sanitize and deserialize', () => {
    const input = makeSanitizerLog([
      {
        exerciseId: 'upper_pike_shoulder_pushup',
        name: 'Pike sklekovi',
        status: 'skipped',
        plannedSets: 3,
      },
    ]);

    const sanitized = sanitizeWorkoutLogForFirestore(input, ownerId);
    const storedRows = sanitized.performedExercises as Array<Record<string, unknown>>;
    assert.equal(storedRows[0].status, 'skipped');

    const roundTripped = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(roundTripped.performedExercises?.[0].status, 'skipped');
  });

  it('Test 13: status "replaced" stays "replaced" through sanitize and deserialize', () => {
    const input = makeSanitizerLog([
      {
        exerciseId: 'upper_towel_pull_balance',
        name: 'Izometrijsko povlačenje ručnikom',
        status: 'replaced',
        plannedSets: 3,
      },
    ]);

    const sanitized = sanitizeWorkoutLogForFirestore(input, ownerId);
    const storedRows = sanitized.performedExercises as Array<Record<string, unknown>>;
    assert.equal(storedRows[0].status, 'replaced');

    const roundTripped = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(roundTripped.performedExercises?.[0].status, 'replaced');
  });

  it('Test 14: status "unconfirmed" stays "unconfirmed" through sanitize and deserialize', () => {
    const input = makeSanitizerLog([
      {
        exerciseId: 'legs_tempo_box_squat',
        name: 'Tempo Box Squat',
        status: 'unconfirmed',
        plannedSets: 3,
      },
    ]);

    const sanitized = sanitizeWorkoutLogForFirestore(input, ownerId);
    const storedRows = sanitized.performedExercises as Array<Record<string, unknown>>;
    assert.equal(storedRows[0].status, 'unconfirmed');

    const roundTripped = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(roundTripped.performedExercises?.[0].status, 'unconfirmed');
  });

  it('Test 15: optional new fields are properly saved and read back, and absent optional fields are never fabricated', () => {
    const input = makeSanitizerLog(
      [
        {
          exerciseId: 'band_seated_row',
          originalExerciseId: 'upper_towel_pull_balance',
          name: 'Sjedeće veslanje otvorenom elastičnom trakom',
          status: 'completed',
          plannedSets: 3,
          completedSets: 4,
          plannedReps: '15',
          actualCount: 60,
          rpe: 8,
          executionQuality: 'clean',
          wasReplaced: true,
          activityType: 'strength',
          primaryCategory: 'horizontal_pull',
        },
        {
          exerciseId: 'upper_deep_pushups_handles',
          name: 'Duboki sklekovi',
          status: 'completed',
          plannedSets: 3,
          // completedSets, rpe, executionQuality intentionally omitted
        },
      ],
      {
        sessionConfirmedWithoutExerciseTracking: true,
        rpe: 8,
      }
    );

    const sanitized = sanitizeWorkoutLogForFirestore(input, ownerId);
    assert.equal(sanitized.sessionConfirmedWithoutExerciseTracking, true);
    assert.equal(sanitized.rpe, 8);

    const rows = sanitized.performedExercises as Array<Record<string, unknown>>;
    assert.equal(rows[0].completedSets, 4);
    assert.equal(rows[0].plannedSets, 3);
    assert.equal(rows[0].actualCount, 60);
    assert.equal(rows[0].rpe, 8);
    assert.equal(rows[0].executionQuality, 'clean');
    assert.equal(rows[0].wasReplaced, true);
    assert.equal(rows[0].originalExerciseId, 'upper_towel_pull_balance');

    // Second row must NOT have fabricated completedSets, rpe, or executionQuality
    assert.equal('completedSets' in rows[1], false);
    assert.equal('rpe' in rows[1], false);
    assert.equal('executionQuality' in rows[1], false);

    // Round-trip deserialize back into WorkoutLog
    const deserialized = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(deserialized.sessionConfirmedWithoutExerciseTracking, true);
    assert.equal(deserialized.rpe, 8);
    assert.equal(deserialized.performedExercises?.[0].completedSets, 4);
    assert.equal(deserialized.performedExercises?.[0].rpe, 8);
    assert.equal(deserialized.performedExercises?.[0].executionQuality, 'clean');
    assert.equal(deserialized.performedExercises?.[0].actualCount, 60);
    assert.equal(deserialized.performedExercises?.[1].completedSets, undefined);
    assert.equal(deserialized.performedExercises?.[1].rpe, undefined);
    assert.equal(deserialized.performedExercises?.[1].executionQuality, undefined);

    // Legacy Firestore doc without any Phase 2.2 fields reads back cleanly without inventing fields
    const legacyFirestoreDoc: Record<string, unknown> = {
      ownerId,
      dateKey: '2026-11-10',
      workoutId: 'legacy_1',
      title: 'Stari zapis',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-11-10T10:00:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
    };
    const legacyOut = deserializeWorkoutLogFromFirestore(legacyFirestoreDoc);
    assert.equal(legacyOut.sessionConfirmedWithoutExerciseTracking, undefined);
    assert.equal(legacyOut.performedExercises, undefined);
    assert.equal(legacyOut.rpe, undefined);
    assert.deepEqual(legacyOut.completedExerciseIds, ['upper_deep_pushups_handles']);
  });
});
