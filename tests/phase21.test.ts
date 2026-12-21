import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_USER_EQUIPMENT,
  EXERCISE_METADATA_REGISTRY,
  isExerciseCompatibleWithEquipment,
  isPullingStrengthExercise,
  isScapularControlExercise,
} from '../src/data/exerciseCatalog';
import { getExerciseAlternatives, getWorkoutDatabase } from '../src/data/workouts';
import { getDefaultProgression } from '../src/utils/storage';
import type { TodayState } from '../src/utils/storage';
import {
  buildReliableWorkoutLog,
  classifyWorkoutLogExecution,
  normalizeWorkoutLog,
} from '../src/utils/workoutLogging';
import {
  analyzeCompletedLogExecution,
  computePerformedExerciseDose,
  computeTrainingBalance,
} from '../src/utils/trainingBalanceEngine';
import {
  classifyActualStrengthSlot,
  computeStrengthQueueState,
} from '../src/utils/trainingQueueEngine';
import type { DailyWorkout, ExerciseItem, WorkoutLog } from '../src/types/workout';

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

function makeCompletedLogFromTemplate(
  dateKey: string,
  tpl: DailyWorkout,
  opts: {
    modeUsed?: 'micro' | 'standard' | 'full';
    rpe?: number;
    completedExerciseIds?: string[];
  } = {}
): WorkoutLog {
  const modeUsed = opts.modeUsed ?? 'standard';
  const exercises =
    modeUsed === 'micro' && tpl.microExercises && tpl.microExercises.length > 0
      ? tpl.microExercises
      : tpl.exercises;
  const completedIds = opts.completedExerciseIds ?? exercises.map(e => e.id);
  const completedSet = new Set(completedIds);

  return {
    schemaVersion: 2,
    dateKey,
    workoutId: `${tpl.id}_${dateKey}`,
    title: tpl.title,
    type: tpl.type,
    status: 'completed',
    completedAt: `${dateKey}T10:00:00.000Z`,
    durationMinutes: modeUsed === 'micro' ? 7 : tpl.durationMin,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    completedExerciseIds: completedIds,
    modeUsed,
    rpe: opts.rpe ?? 7,
    plannedWorkoutId: `${tpl.id}_${dateKey}`,
    plannedTitle: tpl.title,
    plannedType: tpl.type,
    plannedExerciseIds: exercises.map(e => e.id),
    performedExercises: exercises.map(ex => ({
      exerciseId: ex.id,
      name: ex.name,
      status: completedSet.has(ex.id) ? 'completed' : 'skipped',
      plannedSets: ex.sets,
      completedSets: completedSet.has(ex.id) ? ex.sets : undefined,
      plannedReps: ex.reps,
      isTimed: ex.isTimed,
    })),
  };
}

// ============================================================================
// 1. WORKOUT LOGGING TESTS
// ============================================================================
describe('1. Workout Logging Reliability (Phase 2.1)', () => {
  const upperTpl = getTemplate('calisthenics');
  const dateKey = '2026-12-16';

  it('zero ticked completed exercises -> NO exercise may automatically get status "completed"', () => {
    const todayState = makeTodayState(dateKey, upperTpl.id, {
      completedExerciseIds: [],
      skippedExerciseIds: [],
    });

    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: upperTpl,
      activeWorkout: upperTpl,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Kliknuo Završi bez označavanja vježbi',
      durationMinutes: 20,
    });

    assert.equal(log.completedExerciseIds.length, 0, 'completedExerciseIds must be empty');
    assert.ok(Array.isArray(log.performedExercises) && log.performedExercises.length > 0);
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'completed').length,
      0,
      'Zero exercises may be auto-marked completed'
    );
    assert.ok(
      log.performedExercises!.every(p => p.status === 'unconfirmed'),
      'Unticked exercises when 0 ticked must be recorded as unconfirmed'
    );

    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'no_confirmed_exercises');
    assert.equal(summary.confirmedCount, 0);
  });

  it('retroactive session without per-exercise ticks + cardio metrics -> separates session from unconfirmed exercises', () => {
    const runTpl = getTemplate('running');
    const log = buildReliableWorkoutLog({
      dateKey: '2026-12-14',
      plannedWorkout: runTpl,
      activeWorkout: runTpl,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: true,
      todayState: makeTodayState('2026-12-16', upperTpl.id),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Odradio 2km lagano',
      durationMinutes: 14,
      extras: {
        metrics: {
          plannedDistanceKm: 1.3,
          actualDistanceKm: 2.0,
        },
      },
      sessionConfirmedWithoutExerciseTracking: true,
    });

    assert.equal(log.completedExerciseIds.length, 0, 'Must not invent completed exercise IDs');
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'completed').length,
      0,
      'No exercise fabricated as completed'
    );
    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'session_confirmed_without_exercise_details');
  });

  it('all exercises completed -> every active exercise has status "completed"', () => {
    const allIds = upperTpl.exercises.map(e => e.id);
    const todayState = makeTodayState(dateKey, upperTpl.id, {
      completedExerciseIds: allIds,
    });

    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: upperTpl,
      activeWorkout: upperTpl,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Sve odrađeno',
      durationMinutes: 24,
    });

    assert.equal(log.completedExerciseIds.length, allIds.length);
    assert.ok(log.performedExercises!.every(p => p.status === 'completed'));
    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'all_exercises_confirmed');
    assert.equal(summary.confirmedCount, allIds.length);
  });

  it('partial workout -> only ticked exercises are completed, remaining unticked stay unconfirmed (never auto-skipped)', () => {
    const ticked = upperTpl.exercises.slice(0, 2).map(e => e.id);
    const todayState = makeTodayState(dateKey, upperTpl.id, {
      completedExerciseIds: ticked,
    });

    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: upperTpl,
      activeWorkout: upperTpl,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Beba se probudila na pola',
      durationMinutes: 11,
    });

    assert.deepEqual(log.completedExerciseIds, ticked);
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'completed').length,
      2
    );
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'skipped').length,
      0,
      'Unticked exercises must NEVER be auto-converted to skipped'
    );
    assert.equal(
      log.performedExercises!.filter(p => p.status === 'unconfirmed').length,
      upperTpl.exercises.length - 2
    );
    assert.equal(log.skippedExerciseIds, undefined);
    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'partial_exercises_confirmed');
  });

  it('replaced exercise -> logs replacement exercise ID, originalExerciseId, and replacedExercises entry', () => {
    const originalEx = upperTpl.exercises[0];
    const replacementEx: ExerciseItem = {
      id: `${originalEx.id}_alt_band_seated_row`,
      name: 'Sjedeće veslanje otvorenom elastičnom trakom',
      sets: 3,
      reps: '15 ponavljanja',
      targetCount: 15,
      description: 'Veslanje elastičnom trakom preko stopala.',
      backFriendlyTip: 'Neutralna kralježnica.',
      targetMuscles: ['Latissimus', 'Romboidi'],
    };

    const activeWorkout: DailyWorkout = {
      ...upperTpl,
      exercises: [replacementEx, ...upperTpl.exercises.slice(1)],
    };

    const todayState = makeTodayState(dateKey, activeWorkout.id, {
      completedExerciseIds: [replacementEx.id],
      exerciseReplacements: { [originalEx.id]: replacementEx },
    });

    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: upperTpl,
      activeWorkout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      exerciseReplacements: { [originalEx.id]: replacementEx },
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 15,
    });

    assert.equal(log.replacedExercises?.length, 1);
    assert.equal(log.replacedExercises![0].originalExerciseId, originalEx.id);
    assert.equal(log.replacedExercises![0].replacementExerciseId, replacementEx.id);

    const repRow = log.performedExercises!.find(p => p.exerciseId === replacementEx.id);
    assert.ok(repRow);
    assert.equal(repRow!.status, 'completed');
    assert.equal(repRow!.wasReplaced, true);
    assert.equal(repRow!.originalExerciseId, originalEx.id);
    assert.equal(repRow!.primaryCategory, 'horizontal_pull');
    assert.equal(classifyWorkoutLogExecution(log).hasReplacements, true);
  });

  it('explicitly skipped exercise -> recorded as skipped and never completed', () => {
    const skippedId = upperTpl.exercises[0].id;
    const completedId = upperTpl.exercises[1].id;
    const todayState = makeTodayState(dateKey, upperTpl.id, {
      completedExerciseIds: [completedId],
      skippedExerciseIds: [skippedId],
    });

    const log = buildReliableWorkoutLog({
      dateKey,
      plannedWorkout: upperTpl,
      activeWorkout: upperTpl,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 2,
      userNotes: 'Preskočio prvu vježbu zbog zapešća',
      durationMinutes: 10,
    });

    assert.ok(log.skippedExerciseIds?.includes(skippedId));
    assert.ok(!log.completedExerciseIds.includes(skippedId));
    const skippedRow = log.performedExercises!.find(p => p.exerciseId === skippedId);
    assert.equal(skippedRow?.status, 'skipped');
  });

  it('legacy log without v2 logging fields remains backward compatible without inventing volume', () => {
    const legacyLog: WorkoutLog = {
      dateKey: '2026-11-10',
      workoutId: 'legacy_calisthenics_2026-11-10',
      title: 'Stari gornji dio',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-11-10T10:00:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
    };

    const summary = classifyWorkoutLogExecution(legacyLog);
    assert.equal(summary.completeness, 'legacy_unstructured');
    assert.equal(summary.confirmedCount, 1);

    const normalized = normalizeWorkoutLog(legacyLog);
    assert.equal(normalized.performedExercises?.length, 1);
    assert.equal(normalized.performedExercises![0].exerciseId, 'upper_deep_pushups_handles');
    assert.equal(normalized.performedExercises![0].actualCount, undefined);
    assert.equal(normalized.performedExercises![0].plannedSets, undefined);
  });
});

// ============================================================================
// 2. TRAINING BALANCE ENGINE TESTS
// ============================================================================
describe('2. Training Balance Engine (Phase 2.1)', () => {
  const asOfDate = '2026-12-16';

  it('micro workout with 1 high-quality exercise gets fair dose without double-penalty, independent of planned count', () => {
    const micro1Log: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'micro_push_1',
      title: 'Micro trening: sklekovi',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 6,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
      modeUsed: 'micro',
      rpe: 8,
      plannedExerciseIds: ['upper_deep_pushups_handles'],
      performedExercises: [
        {
          exerciseId: 'upper_deep_pushups_handles',
          name: 'Duboki sklekovi na ručkama',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          plannedReps: '10-12',
          actualCount: 36,
          rpe: 8,
          executionQuality: 'clean',
        },
      ],
    };

    // Same actual exercise inside a workout that originally had 5 planned exercises -> dose MUST be identical!
    const sameExerciseLargePlan: WorkoutLog = {
      ...micro1Log,
      plannedExerciseIds: ['a', 'b', 'c', 'd', 'upper_deep_pushups_handles'],
    };

    const balanceA = computeTrainingBalance([micro1Log], asOfDate, DEFAULT_USER_EQUIPMENT);
    const balanceB = computeTrainingBalance([sameExerciseLargePlan], asOfDate, DEFAULT_USER_EQUIPMENT);

    assert.equal(
      balanceA.categories.horizontal_push.workUnits7d,
      balanceB.categories.horizontal_push.workUnits7d,
      'Planned exercise count must NOT alter actual performed dose'
    );
    assert.ok(
      balanceA.categories.horizontal_push.workUnits7d >= 1.0,
      `Quality 3-set micro pushup should earn >= 1.0 workUnits (got ${balanceA.categories.horizontal_push.workUnits7d})`
    );
    assert.ok(
      balanceA.domains.strength_muscular.sessions7d >= 0.45 &&
        balanceA.domains.strength_muscular.sessions7d < 0.75,
      `1-exercise micro strength session credit should be meaningful yet < full session (got ${balanceA.domains.strength_muscular.sessions7d})`
    );
  });

  it('micro workout with 2 quality exercises scores higher than 1-exercise micro and credits both categories', () => {
    const micro1: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'micro_1',
      title: 'Micro 1',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 6,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
      modeUsed: 'micro',
      rpe: 8,
      performedExercises: [
        {
          exerciseId: 'upper_deep_pushups_handles',
          name: 'Duboki sklekovi',
          status: 'completed',
          completedSets: 3,
          plannedSets: 3,
          plannedReps: '12',
          actualCount: 36,
        },
      ],
    };

    const micro2: WorkoutLog = {
      ...micro1,
      workoutId: 'micro_2',
      title: 'Micro 2',
      completedExerciseIds: ['upper_deep_pushups_handles', 'band_seated_row'],
      performedExercises: [
        ...micro1.performedExercises!,
        {
          exerciseId: 'band_seated_row',
          name: 'Sjedeće veslanje trakom',
          status: 'completed',
          completedSets: 3,
          plannedSets: 3,
          plannedReps: '15',
          actualCount: 45,
        },
      ],
    };

    const b1 = computeTrainingBalance([micro1], asOfDate, DEFAULT_USER_EQUIPMENT);
    const b2 = computeTrainingBalance([micro2], asOfDate, DEFAULT_USER_EQUIPMENT);

    assert.ok(
      b2.domains.strength_muscular.sessions7d > b1.domains.strength_muscular.sessions7d,
      '2-exercise micro must contribute more than 1-exercise micro'
    );
    assert.ok(
      b2.domains.strength_muscular.sessions7d < 1.0,
      '2-exercise micro must still remain below 1.0 full session ceiling'
    );
    assert.ok(b2.categories.horizontal_push.workUnits7d >= 1.0);
    assert.ok(b2.categories.horizontal_pull.workUnits7d >= 1.0);
  });

  it('metric-only cardio logged in Tata Mode stays a micro session, not a full session', () => {
    const microRun: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'micro_run_metrics_only',
      title: 'Micro trčanje',
      type: 'running',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 6,
      userNotes: '',
      completedExerciseIds: [],
      modeUsed: 'micro',
      performedExercises: [],
      metrics: { actualDistanceKm: 1.3 },
    };

    const balance = computeTrainingBalance([microRun], asOfDate, DEFAULT_USER_EQUIPMENT);

    assert.equal(balance.sessionBreakdown7d.micro, 1);
    assert.equal(balance.sessionBreakdown7d.full, 0);
    assert.equal(
      balance.domains.cardiovascular_fitness.sessions7d,
      0.65,
      'Verified aggregate cardio metrics must not erase the micro-session ceiling'
    );
  });

  it('skipped exercises contribute strictly 0', () => {
    const skippedDose = computePerformedExerciseDose(
      {
        exerciseId: 'legs_tempo_box_squat',
        name: 'Tempo Box Squat',
        status: 'skipped',
        plannedSets: 3,
      },
      makeCompletedLogFromTemplate('2026-12-15', getTemplate('squat_challenge')),
      EXERCISE_METADATA_REGISTRY.legs_tempo_box_squat
    );
    assert.equal(skippedDose, 0);

    const log: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'partial_legs',
      title: 'Noge i gluteus (naslov ne smije dati bodove)',
      type: 'squat_challenge',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 8,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['legs_calf_tibialis_superset'],
      performedExercises: [
        { exerciseId: 'legs_tempo_box_squat', name: 'Box Squat', status: 'skipped', plannedSets: 3 },
        { exerciseId: 'legs_split_squat_block', name: 'Split Squat', status: 'skipped', plannedSets: 3 },
        { exerciseId: 'legs_marching_glute_bridge', name: 'Glute Bridge', status: 'skipped', plannedSets: 3 },
        { exerciseId: 'legs_calf_tibialis_superset', name: 'Listovi + Tibialis', status: 'completed', completedSets: 3, plannedSets: 3 },
      ],
    };

    const balance = computeTrainingBalance([log], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.categories.knee_dominant.workUnits7d, 0);
    assert.equal(balance.categories.gluteus.workUnits7d, 0);
    assert.ok(balance.categories.calves.workUnits7d > 0);
    assert.ok(balance.categories.tibialis.workUnits7d > 0);
  });

  it('replaced exercise credits replacement category, NOT original planned category', () => {
    const log: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'replaced_ex_test',
      title: 'Gornji dio',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 15,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles_alt_band_seated_row'],
      plannedExerciseIds: ['upper_deep_pushups_handles'],
      replacedExercises: [
        {
          originalExerciseId: 'upper_deep_pushups_handles',
          originalExerciseName: 'Duboki sklekovi',
          replacementExerciseId: 'upper_deep_pushups_handles_alt_band_seated_row',
          replacementExerciseName: 'Sjedeće veslanje elastičnom trakom',
        },
      ],
      performedExercises: [
        {
          exerciseId: 'upper_deep_pushups_handles_alt_band_seated_row',
          originalExerciseId: 'upper_deep_pushups_handles',
          name: 'Sjedeće veslanje elastičnom trakom',
          status: 'completed',
          completedSets: 3,
          plannedSets: 3,
          wasReplaced: true,
        },
      ],
    };

    const balance = computeTrainingBalance([log], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.categories.horizontal_push.workUnits7d, 0, 'Original push category must get 0');
    assert.ok(balance.categories.horizontal_pull.workUnits7d >= 0.9, 'Replacement row category must be credited');
    assert.ok(balance.pullingAudit.truePullingStrengthUnits7d >= 0.9);
  });

  it('Y-T-W and Prone Cobra do NOT increase true Pulling Strength', () => {
    const ytwLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'scap_only',
      title: 'Kontrola lopatica',
      type: 'core_challenge',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 15,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['back_trap_raise', 'pyramid_upper_back_wt', 'core_wall_angels_pair'],
      performedExercises: [
        { exerciseId: 'back_trap_raise', name: 'Y-T-W podizanja', status: 'completed', completedSets: 3, plannedSets: 3 },
        { exerciseId: 'pyramid_upper_back_wt', name: 'Prone W-T Cobra', status: 'completed', completedSets: 3, plannedSets: 3 },
        { exerciseId: 'core_wall_angels_pair', name: 'Wall Angels', status: 'completed', completedSets: 3, plannedSets: 3 },
      ],
    };

    const balance = computeTrainingBalance([ytwLog], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.pullingAudit.truePullingStrengthUnits7d, 0);
    assert.equal(balance.categories.horizontal_pull.truePullingStrengthUnits7d, 0);
    assert.equal(balance.categories.vertical_pull.truePullingStrengthUnits7d, 0);
    assert.equal(balance.categories.horizontal_pull.status, 'neglected');
    assert.ok(balance.pullingAudit.scapularControlUnits7d > 2.0);
    assert.ok(balance.categories.shoulder_stability.workUnits7d > 2.0);
  });

  it('real rowing (band_seated_row) DOES increase true Pulling Strength', () => {
    const rowLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'real_row',
      title: 'Veslanje trakom',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 15,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['band_seated_row'],
      performedExercises: [
        {
          exerciseId: 'band_seated_row',
          name: 'Sjedeće veslanje otvorenom elastičnom trakom',
          status: 'completed',
          completedSets: 4,
          plannedSets: 4,
          plannedReps: '15',
          actualCount: 60,
        },
      ],
    };

    const balance = computeTrainingBalance([rowLog], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.ok(balance.pullingAudit.truePullingStrengthUnits7d >= 1.2);
    assert.ok((balance.categories.horizontal_pull.truePullingStrengthUnits7d ?? 0) >= 1.2);
    assert.equal(balance.categories.horizontal_pull.status, 'balanced');
  });

  it('legacy logs without RPE and detailed fields remain compatible without inventing volume', () => {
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

    const legacyV1NoRpe: WorkoutLog = {
      dateKey: '2026-12-15',
      workoutId: 'legacy_no_rpe',
      title: 'Stari gornji trening',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
    };

    const legacyEmpty: WorkoutLog = {
      dateKey: '2026-12-14',
      workoutId: 'legacy_empty',
      title: 'Stari trening bez popisa vježbi',
      type: 'squat_challenge',
      status: 'completed',
      completedAt: '2026-12-14T10:00:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [],
    };

    const balance = computeTrainingBalance(
      [...realLegacyLogs, legacyV1NoRpe, legacyEmpty],
      asOfDate,
      DEFAULT_USER_EQUIPMENT
    );

    assert.equal(balance.categories.horizontal_push.knownVolume7d, null, 'Must never invent reps for legacy log');
    assert.ok(balance.categories.horizontal_push.workUnits7d > 0);
    assert.equal(balance.categories.knee_dominant.workUnits7d, 0, 'Empty legacy squat log must not fabricate leg volume');
    assert.equal(balance.sessionBreakdown7d.legacyWithoutDetails, 1);
  });
});

// ============================================================================
// 3. ROLLING TRAINING QUEUE TESTS
// ============================================================================
describe('3. Rolling Training Queue (Phase 2.1)', () => {
  const asOfDate = '2026-12-16';
  const lowerTpl = getTemplate('squat_challenge');
  const upperTpl = getTemplate('calisthenics');
  const runningTpl = getTemplate('running');
  const walkingTpl = getTemplate('walking_challenge');
  const mobilityTpl = getTemplate('back_bulletproof');

  it('Lower Body workout advances queue to slot A -> next natural slot is B', () => {
    const logs = [makeCompletedLogFromTemplate('2026-12-15', lowerTpl)];
    const queue = computeStrengthQueueState(logs, asOfDate);
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(queue.nextNaturalSlot, 'B');
  });

  it('Upper Body workout advances queue to slot B -> next natural slot is C', () => {
    const logs = [makeCompletedLogFromTemplate('2026-12-15', upperTpl)];
    const queue = computeStrengthQueueState(logs, asOfDate);
    assert.equal(queue.lastCompletedSlot, 'B');
    assert.equal(queue.nextNaturalSlot, 'C');
  });

  it('Cardio (running & walking) does NOT advance main Strength Queue', () => {
    const logs = [
      makeCompletedLogFromTemplate('2026-12-12', lowerTpl),
      makeCompletedLogFromTemplate('2026-12-13', runningTpl),
      makeCompletedLogFromTemplate('2026-12-14', walkingTpl),
    ];
    const queue = computeStrengthQueueState(logs, asOfDate);
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(queue.nextNaturalSlot, 'B');
  });

  it('Mobility (Spine & Hip Resilience) does NOT advance main Strength Queue', () => {
    const logs = [
      makeCompletedLogFromTemplate('2026-12-13', lowerTpl),
      makeCompletedLogFromTemplate('2026-12-14', mobilityTpl),
    ];
    const queue = computeStrengthQueueState(logs, asOfDate);
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(queue.nextNaturalSlot, 'B');
  });

  it('Rest Days do NOT advance/reset queue and NEVER create training debt', () => {
    const restDay = (dateKey: string): WorkoutLog => ({
      schemaVersion: 2,
      dateKey,
      workoutId: `rest_day_${dateKey}`,
      title: 'Dan odmora',
      type: 'recovery_choice',
      status: 'rest_day',
      completedAt: `${dateKey}T09:00:00.000Z`,
      durationMinutes: 0,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [],
    });

    const logs = [
      makeCompletedLogFromTemplate('2026-12-12', lowerTpl),
      restDay('2026-12-13'),
      restDay('2026-12-14'),
      restDay('2026-12-15'),
    ];
    const queue = computeStrengthQueueState(logs, asOfDate);
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(queue.nextNaturalSlot, 'B');
    assert.equal(queue.consecutiveRestDays, 3);
    assert.equal(queue.hasTrainingDebt, false);
  });

  it('Replacing Lower Body exercises with Upper Body exercises classifies as B (Upper), NEVER A (Lower)', () => {
    const swappedLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'squat_challenge_swapped_to_upper',
      title: lowerTpl.title,
      type: 'squat_challenge', // Wrapper says lower body, actual performed work is upper body!
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [
        'upper_deep_pushups_handles',
        'upper_pike_shoulder_pushup',
        'band_seated_row',
      ],
      performedExercises: [
        { exerciseId: 'upper_deep_pushups_handles', name: 'Duboki sklekovi', status: 'completed', completedSets: 3, plannedSets: 3 },
        { exerciseId: 'upper_pike_shoulder_pushup', name: 'Pike sklekovi', status: 'completed', completedSets: 3, plannedSets: 3 },
        { exerciseId: 'band_seated_row', name: 'Sjedeće veslanje trakom', status: 'completed', completedSets: 3, plannedSets: 3 },
      ],
    };

    const analyzed = analyzeCompletedLogExecution(swappedLog, asOfDate);
    assert.ok(analyzed);
    assert.equal(classifyActualStrengthSlot(analyzed!), 'B', 'Must classify strictly by actual upper exercises');
  });

  it('Insufficient data, unconfirmed session, or micro workout NEVER fabricates a Strength Queue slot', () => {
    const unconfirmedLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'unconfirmed_lower',
      title: lowerTpl.title,
      type: 'squat_challenge',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [],
      performedExercises: lowerTpl.exercises.map(ex => ({
        exerciseId: ex.id,
        name: ex.name,
        status: 'unconfirmed',
        plannedSets: ex.sets,
      })),
    };

    const microLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'micro_upper',
      title: upperTpl.title,
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 7,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles', 'band_seated_row'],
      modeUsed: 'micro',
      performedExercises: [
        { exerciseId: 'upper_deep_pushups_handles', name: 'Sklekovi', status: 'completed', completedSets: 3, plannedSets: 3 },
        { exerciseId: 'band_seated_row', name: 'Veslanje trakom', status: 'completed', completedSets: 3, plannedSets: 3 },
      ],
    };

    const ambiguousLowLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'ambiguous_single',
      title: upperTpl.title,
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-15T10:00:00.000Z',
      durationMinutes: 5,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['upper_deep_pushups_handles'],
      performedExercises: [
        { exerciseId: 'upper_deep_pushups_handles', name: 'Sklekovi', status: 'completed', completedSets: 2, plannedSets: 3 },
      ],
    };

    assert.equal(classifyActualStrengthSlot(analyzeCompletedLogExecution(unconfirmedLog, asOfDate)!), null);
    assert.equal(classifyActualStrengthSlot(analyzeCompletedLogExecution(microLog, asOfDate)!), null);
    assert.equal(classifyActualStrengthSlot(analyzeCompletedLogExecution(ambiguousLowLog, asOfDate)!), null);

    const queue = computeStrengthQueueState([unconfirmedLog, microLog, ambiguousLowLog], asOfDate);
    assert.equal(queue.lastCompletedSlot, null, 'None of these may fabricate a completed slot');
    assert.equal(queue.nextNaturalSlot, 'A');
  });
});

// ============================================================================
// 4. EQUIPMENT ANCHOR SAFETY & DATA PRESERVATION TESTS
// ============================================================================
describe('4. Band Equipment Anchor Safety & Core Data Preservation (Phase 2.1)', () => {
  it('band_face_pull requires band_anchor and is NOT recommended without it, while kept in catalog', () => {
    const facePull = EXERCISE_METADATA_REGISTRY.band_face_pull;
    assert.ok(facePull, 'band_face_pull must remain in catalog');
    assert.equal(facePull.requiresAnchor, true);
    assert.equal(isExerciseCompatibleWithEquipment(facePull, DEFAULT_USER_EQUIPMENT), false);
    assert.equal(
      isExerciseCompatibleWithEquipment(facePull, [...DEFAULT_USER_EQUIPMENT, 'band_anchor']),
      true
    );

    // Ensure getExerciseAlternatives never offers band_face_pull without band_anchor
    const upperTpl = getTemplate('calisthenics');
    const backEx = upperTpl.exercises.find(e => e.id === 'upper_towel_pull_balance')!;
    const altsWithoutAnchor = getExerciseAlternatives(backEx, upperTpl.exercises, DEFAULT_USER_EQUIPMENT);
    assert.ok(
      !altsWithoutAnchor.some(a => a.id.includes('band_face_pull')),
      'band_face_pull must not be offered as an alternative without band_anchor'
    );
  });

  it('band_overhead_pull_apart, band_seated_row, band_pull_apart, and band_biceps_curl have accurate anchor & pull classifications', () => {
    // band_seated_row: anchor-free (feet), true pulling strength
    assert.equal(EXERCISE_METADATA_REGISTRY.band_seated_row.requiresAnchor, false);
    assert.equal(isExerciseCompatibleWithEquipment('band_seated_row', DEFAULT_USER_EQUIPMENT), true);
    assert.equal(isPullingStrengthExercise('band_seated_row'), true);

    // band_pull_apart: anchor-free (hands), scapular control
    assert.equal(EXERCISE_METADATA_REGISTRY.band_pull_apart.requiresAnchor, false);
    assert.equal(isExerciseCompatibleWithEquipment('band_pull_apart', DEFAULT_USER_EQUIPMENT), true);
    assert.equal(isScapularControlExercise('band_pull_apart'), true);
    assert.equal(isPullingStrengthExercise('band_pull_apart'), false);

    // band_overhead_pull_apart: anchor-free (hands overhead), honestly classified as scapular_control (NOT pulling_strength!)
    assert.equal(EXERCISE_METADATA_REGISTRY.band_overhead_pull_apart.requiresAnchor, false);
    assert.equal(isExerciseCompatibleWithEquipment('band_overhead_pull_apart', DEFAULT_USER_EQUIPMENT), true);
    assert.equal(isScapularControlExercise('band_overhead_pull_apart'), true);
    assert.equal(isPullingStrengthExercise('band_overhead_pull_apart'), false);

    // band_biceps_curl: anchor-free (underfoot), elbow_flexion (not back pulling)
    assert.equal(EXERCISE_METADATA_REGISTRY.band_biceps_curl.requiresAnchor, false);
    assert.equal(isExerciseCompatibleWithEquipment('band_biceps_curl', DEFAULT_USER_EQUIPMENT), true);
    assert.equal(EXERCISE_METADATA_REGISTRY.band_biceps_curl.primaryCategory, 'elbow_flexion');
    assert.equal(EXERCISE_METADATA_REGISTRY.band_biceps_curl.pullClassification, 'none');
  });

  it('Jefferson Curl and Spine & Hip Resilience remain preserved and intact', () => {
    const jeff = EXERCISE_METADATA_REGISTRY.back_jefferson_curl;
    assert.ok(jeff, 'back_jefferson_curl must remain in catalog');
    assert.equal(jeff.conservativeProgression, true);

    const spineHipWorkout = workoutDb.find(w => w.type === 'back_bulletproof');
    assert.ok(spineHipWorkout, 'Spine & Hip Resilience workout must remain intact');
    assert.ok(
      spineHipWorkout!.exercises.some(e => e.id === 'back_jefferson_curl'),
      'Jefferson Curl must remain inside Spine & Hip Resilience'
    );
  });
});
