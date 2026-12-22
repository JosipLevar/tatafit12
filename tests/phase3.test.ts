import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_USER_EQUIPMENT,
  EXERCISE_METADATA_REGISTRY,
  auditExerciseDatabase,
  getExerciseMetadata,
  isExerciseCompatibleWithEquipment,
  isPullingStrengthExercise,
  isScapularControlExercise,
} from '../src/data/exerciseCatalog';
import {
  SPINE_HIP_RESILIENCE_EXERCISES,
  getWorkoutDatabase,
  getWorkoutWarmup,
} from '../src/data/workouts';
import { getDefaultProgression } from '../src/utils/storage';
import type { TodayState } from '../src/utils/storage';
import { buildReliableWorkoutLog } from '../src/utils/workoutLogging';
import {
  analyzeCompletedLogExecution,
  computeTrainingBalance,
} from '../src/utils/trainingBalanceEngine';
import {
  adaptWorkoutForOwnedEquipment,
  checkWorkoutEquipmentFeasibility,
  classifyActualStrengthSlot,
  computeAdaptiveRecommendation,
  computeStrengthQueueState,
} from '../src/utils/trainingQueueEngine';
import {
  applyTransparentProgressionToWorkout,
  evaluateExerciseProgression,
  extractVerifiedExerciseExposures,
} from '../src/utils/exerciseProgression';
import { getAdaptiveDailyPlan, getEquipmentFreeRestDayWorkout } from '../src/utils/dailyWorkoutGenerator';
import { filterCompatibleExerciseReplacements } from '../src/utils/workoutExecution';
import { sanitizeWorkoutLogForFirestore } from '../src/utils/workoutLogSanitizer';
import type { DailyWorkout, EquipmentId, ExerciseItem, WorkoutLog } from '../src/types/workout';

const defaultProgression = getDefaultProgression();
const workoutDb = getWorkoutDatabase(defaultProgression);

function getTemplate(type: DailyWorkout['type'], dateKey = '2026-12-16'): DailyWorkout {
  const tpl = workoutDb.find(w => w.type === type);
  assert.ok(tpl, `Workout template for type "${type}" must exist`);
  return { ...tpl, dateKey };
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

function makeVerifiedCompletedLog(
  type: DailyWorkout['type'],
  dateKey: string,
  opts: {
    modeUsed?: 'micro' | 'standard' | 'full';
    painRating?: number;
    difficulty?: 'too_easy' | 'just_right' | 'too_hard';
    rpe?: number;
    exerciseRpe?: number;
    exercisePainRating?: number;
    executionQuality?: 'clean' | 'solid' | 'compromised';
    soreAreas?: string[];
    exerciseReplacements?: Record<string, ExerciseItem>;
    subsetIds?: string[];
    omitRpe?: boolean;
    omitReps?: boolean;
  } = {}
): WorkoutLog {
  const planned = getTemplate(type, dateKey);
  const modeUsed = opts.modeUsed ?? 'standard';
  const replacements = opts.exerciseReplacements ?? {};

  const active: DailyWorkout = {
    ...planned,
    exercises: planned.exercises.map(ex => replacements[ex.id] ?? ex),
    sections: planned.sections?.map(sec => ({
      ...sec,
      exercises: sec.exercises.map(ex => replacements[ex.id] ?? ex),
    })),
  };

  const sourceList =
    modeUsed === 'micro' && active.microExercises && active.microExercises.length > 0
      ? active.microExercises
      : active.exercises;

  const targetIds = opts.subsetIds ?? sourceList.map(ex => ex.id);
  const exerciseReps: Record<string, number> = {};
  if (!opts.omitReps) {
    for (const ex of sourceList) {
      if (targetIds.includes(ex.id)) {
        exerciseReps[ex.id] = ex.targetCount ?? ex.sets * 10;
      }
    }
  }

  const exerciseFeedback: Record<
    string,
    { rpe?: number; executionQuality?: 'clean' | 'solid' | 'compromised'; painRating?: number }
  > = {};
  if (
    opts.exerciseRpe !== undefined ||
    opts.executionQuality !== undefined ||
    opts.exercisePainRating !== undefined
  ) {
    for (const id of targetIds) {
      exerciseFeedback[id] = {
        ...(opts.exerciseRpe !== undefined ? { rpe: opts.exerciseRpe } : {}),
        ...(opts.executionQuality !== undefined ? { executionQuality: opts.executionQuality } : {}),
        ...(opts.exercisePainRating !== undefined ? { painRating: opts.exercisePainRating } : {}),
      };
    }
  }

  return buildReliableWorkoutLog({
    dateKey,
    plannedWorkout: planned,
    activeWorkout: active,
    modeUsed,
    isVolumeReduced: false,
    isRetroactiveDate: false,
    todayState: makeTodayState(dateKey, active.id, {
      completedExerciseIds: targetIds,
      exerciseReps,
      exerciseReplacements: replacements,
    }),
    exerciseReplacements: replacements,
    difficulty: opts.difficulty ?? 'just_right',
    painRating: opts.painRating ?? 1,
    userNotes: '',
    durationMinutes: modeUsed === 'micro' ? 14 : active.durationMin,
    extras: {
      ...(opts.omitRpe ? {} : { rpe: opts.rpe ?? 7 }),
      ...(opts.soreAreas ? { metrics: { soreAreas: opts.soreAreas } } : {}),
    },
    ...(Object.keys(exerciseFeedback).length > 0 ? { exerciseFeedback } : {}),
  });
}

describe('Phase 3 — 1 & 2: Rolling Strength Program A / B / C / D Structure & Optionality', () => {
  it('generates structured Trening A, B, and C with warm-up, main, accessory, stabilization, cooldown, and varied sets/reps', () => {
    const a = getTemplate('strength_a');
    const b = getTemplate('strength_b');
    const c = getTemplate('strength_c');

    for (const w of [a, b, c]) {
      assert.ok(w.durationMin >= 45 && w.durationMin <= 55, `${w.type} duration should be ~45–55 min`);
      assert.ok(w.primaryGoalHr && w.primaryGoalHr.length > 10, `${w.type} must have primaryGoalHr`);
      assert.ok(w.targetCategories && w.targetCategories.length >= 3, `${w.type} must declare targetCategories`);
      assert.ok(w.cooldownSteps && w.cooldownSteps.length >= 2, `${w.type} must include cooldownSteps`);
      assert.ok(w.sections && w.sections.length >= 3, `${w.type} must have structured sections`);
      assert.ok(w.microExercises && w.microExercises.length >= 2, `${w.type} must have microExercises`);

      const warmup = getWorkoutWarmup(w.type, 'standard');
      assert.ok(warmup && warmup.steps.length >= 3, `${w.type} must have a structured warm-up`);

      // Must NOT have uniform identical sets across every exercise (anti-template uniformity check)
      const distinctSetCounts = new Set(w.exercises.map(ex => ex.sets));
      assert.ok(
        distinctSetCounts.size >= 2,
        `${w.type} must vary sets by exercise role (found only ${Array.from(distinctSetCounts).join(',')})`
      );

      // Must include main + accessory/stabilization roles
      const roles = new Set(w.exercises.map(ex => ex.exerciseRole));
      assert.ok(roles.has('main'), `${w.type} must have main exercises`);
      assert.ok(roles.has('stabilization') || roles.has('accessory'), `${w.type} must have accessory/stabilization`);
    }

    // Trening B must have BOTH real pulling_strength exercises AND scapular_control exercises
    const bPulling = b.exercises.filter(ex => isPullingStrengthExercise(ex));
    const bScapular = b.exercises.filter(ex => isScapularControlExercise(ex));
    assert.ok(bPulling.length >= 2, 'Trening B must include >= 2 real pulling_strength exercises');
    assert.ok(bScapular.length >= 1, 'Trening B must also include scapular_control work');

    // Trening C must be purposefully distinct from A and B (not a copy)
    const aIds = new Set(a.exercises.map(ex => ex.id));
    const bIds = new Set(b.exercises.map(ex => ex.id));
    const cOnlyIds = c.exercises.filter(ex => !aIds.has(ex.id) && !bIds.has(ex.id));
    assert.ok(cOnlyIds.length >= 4, 'Trening C must have distinct purposeful movement/full-body exercises');
  });

  it('keeps Trening D strictly optional with zero training debt and only surfaces it naturally after 3/7d strength', () => {
    const d = getTemplate('strength_d');
    assert.equal(d.programSlot, 'D');
    assert.ok(d.exercises.length >= 5);
    assert.ok(getWorkoutWarmup('strength_d', 'standard'));

    // With 0 strength sessions in 7d, queue recommends A (never mandatory D) and zero debt
    const recFresh = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: [],
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.equal(recFresh.recommendedWorkoutType, 'strength_a');
    assert.equal(recFresh.queueState.hasTrainingDebt, false);

    // After 3 verified strength workouts (A, B, C) within 7d, queue slot is optional D (and zero debt)
    const logs3 = [
      makeVerifiedCompletedLog('strength_a', '2026-12-10'),
      makeVerifiedCompletedLog('strength_b', '2026-12-12'),
      makeVerifiedCompletedLog('strength_c', '2026-12-14'),
    ];
    const queueAfter3 = computeStrengthQueueState(logs3, '2026-12-16');
    assert.equal(queueAfter3.nextNaturalSlot, 'D');
    assert.equal(queueAfter3.hasTrainingDebt, false);

    // Even if user NEVER does D and takes rest/mobility, no debt ever accrues
    const recAfter3 = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logs3,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.equal(recAfter3.queueState.hasTrainingDebt, false);
    assert.ok(
      recAfter3.alternativeOptions.some(opt => opt.workoutType === 'strength_d'),
      'Trening D should remain available as an optional choice'
    );
  });
});

describe('Phase 3 — 3, 4 & 5: Rolling Queue Order, Rest Days, Cardio & Mobility Non-Interference', () => {
  it('advances Rolling Strength Queue strictly in A -> B -> C -> A order based on verified execution', () => {
    const q0 = computeStrengthQueueState([], '2026-12-16');
    assert.equal(q0.nextNaturalSlot, 'A');

    const logA = makeVerifiedCompletedLog('strength_a', '2026-12-10');
    const analyzedA = analyzeCompletedLogExecution(logA, '2026-12-16');
    assert.ok(analyzedA);
    assert.equal(classifyActualStrengthSlot(analyzedA), 'A');
    const q1 = computeStrengthQueueState([logA], '2026-12-16');
    assert.equal(q1.nextNaturalSlot, 'B');

    const logB = makeVerifiedCompletedLog('strength_b', '2026-12-12');
    const analyzedB = analyzeCompletedLogExecution(logB, '2026-12-16');
    assert.ok(analyzedB);
    assert.equal(classifyActualStrengthSlot(analyzedB), 'B');
    const q2 = computeStrengthQueueState([logA, logB], '2026-12-16');
    assert.equal(q2.nextNaturalSlot, 'C');

    // Once A, B, C are older than 7 days (or < 3 in 7d), after C the cycle wraps cleanly back to A
    const logAOld = makeVerifiedCompletedLog('strength_a', '2026-12-01');
    const logBOld = makeVerifiedCompletedLog('strength_b', '2026-12-05');
    const logCRecent = makeVerifiedCompletedLog('strength_c', '2026-12-14');
    const analyzedC = analyzeCompletedLogExecution(logCRecent, '2026-12-16');
    assert.ok(analyzedC);
    assert.equal(classifyActualStrengthSlot(analyzedC), 'C');
    const qWrap = computeStrengthQueueState([logAOld, logBOld, logCRecent], '2026-12-16');
    assert.equal(qWrap.lastCompletedSlot, 'C');
    assert.equal(qWrap.nextNaturalSlot, 'A');

    // Adaptive recommendation selects strength_a / strength_b / strength_c directly
    const recB = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: [logA],
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.equal(recB.recommendedWorkoutType, 'strength_b');
    assert.ok(recB.recommendedDurationMin && recB.recommendedDurationMin >= 45);
    assert.ok(recB.recommendedGoalHr && recB.recommendedGoalHr.length > 5);
    assert.ok(recB.recommendedCategoriesHr && recB.recommendedCategoriesHr.length > 0);
  });

  it('orders multiple same-day strength sessions by completion time, independent of input array order', () => {
    const earlierA = {
      ...makeVerifiedCompletedLog('strength_a', '2026-12-19'),
      sessionId: 'c3_same_day_a',
      completedAt: '2026-12-19T08:00:00.000Z',
    };
    const laterB = {
      ...makeVerifiedCompletedLog('strength_b', '2026-12-19'),
      sessionId: 'c3_same_day_b',
      completedAt: '2026-12-19T18:00:00.000Z',
    };

    const forward = computeStrengthQueueState([earlierA, laterB], '2026-12-20');
    const reversed = computeStrengthQueueState([laterB, earlierA], '2026-12-20');

    assert.equal(forward.lastCompletedSlot, 'B');
    assert.equal(reversed.lastCompletedSlot, 'B');
    assert.equal(forward.nextNaturalSlot, 'C');
    assert.equal(reversed.nextNaturalSlot, 'C');
  });

  it('resumes the oldest A/B/C slot by timestamp when multiple core sessions share a date', () => {
    const earlierB = {
      ...makeVerifiedCompletedLog('strength_b', '2026-12-15'),
      sessionId: 'c3_resume_b_earlier',
      completedAt: '2026-12-15T08:00:00.000Z',
    };
    const laterA = {
      ...makeVerifiedCompletedLog('strength_a', '2026-12-15'),
      sessionId: 'c3_resume_a_later',
      completedAt: '2026-12-15T18:00:00.000Z',
    };
    const logC = {
      ...makeVerifiedCompletedLog('strength_c', '2026-12-16'),
      sessionId: 'c3_resume_c',
      completedAt: '2026-12-16T10:00:00.000Z',
    };
    const logD = {
      ...makeVerifiedCompletedLog('strength_d', '2026-12-17'),
      sessionId: 'c3_resume_d',
      completedAt: '2026-12-17T10:00:00.000Z',
    };

    const queue = computeStrengthQueueState([laterA, logD, earlierB, logC], '2026-12-18');

    assert.equal(queue.lastCompletedSlot, 'D');
    assert.equal(queue.strengthCompletedCount7d, 3);
    assert.equal(
      queue.nextNaturalSlot,
      'B',
      'The earlier B session must be resumed before the later A session'
    );
  });

  it('counts duplicate copies of one canonical session only once toward the strength queue', () => {
    const log = {
      ...makeVerifiedCompletedLog('strength_a', '2026-12-19'),
      sessionId: 'c3_duplicate_queue_session',
      completedAt: '2026-12-19T10:00:00.000Z',
    };

    const queue = computeStrengthQueueState([log, { ...log }], '2026-12-20');

    assert.equal(queue.strengthCompletedCount7d, 1);
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(queue.nextNaturalSlot, 'B');
  });

  it('does not count a date as a consecutive rest day when a completed workout also exists that date', () => {
    const workout = {
      ...makeVerifiedCompletedLog('strength_a', '2026-12-19'),
      sessionId: 'c3_workout_on_rest_date',
      completedAt: '2026-12-19T18:00:00.000Z',
    };
    const rest: WorkoutLog = {
      dateKey: '2026-12-19',
      workoutId: 'rest_2026-12-19',
      title: 'Dan odmora',
      type: 'recovery_choice',
      status: 'rest_day',
      completedAt: '2026-12-19T08:00:00.000Z',
      durationMinutes: 0,
      userNotes: '',
      completedExerciseIds: [],
    };

    const queue = computeStrengthQueueState([workout, rest], '2026-12-20');
    const balance = computeTrainingBalance(
      [workout, rest, { ...rest, workoutId: 'duplicate_rest_same_date' }],
      '2026-12-20',
      DEFAULT_USER_EQUIPMENT
    );
    assert.equal(queue.consecutiveRestDays, 0);
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(
      balance.sessionBreakdown7d.restDays,
      0,
      'A date with a completed workout must not also be reported as a rest day'
    );
  });

  it('preserves exact Strength Queue order after Rest Days without resetting or creating debt', () => {
    const logA = makeVerifiedCompletedLog('strength_a', '2026-12-11');
    const rest1: WorkoutLog = {
      dateKey: '2026-12-12',
      workoutId: 'rest_2026-12-12',
      title: 'Pametan Odmor',
      type: 'recovery_choice',
      status: 'rest_day',
      completedAt: '2026-12-12T10:00:00.000Z',
      durationMinutes: 0,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [],
    };
    const rest2: WorkoutLog = { ...rest1, dateKey: '2026-12-13', workoutId: 'rest_2026-12-13' };
    const rest3: WorkoutLog = { ...rest1, dateKey: '2026-12-14', workoutId: 'rest_2026-12-14' };
    const rest4: WorkoutLog = { ...rest1, dateKey: '2026-12-15', workoutId: 'rest_2026-12-15' };

    const queue = computeStrengthQueueState([logA, rest1, rest2, rest3, rest4], '2026-12-16');
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(queue.nextNaturalSlot, 'B');
    assert.equal(queue.consecutiveRestDays, 4);
    assert.equal(queue.hasTrainingDebt, false);
  });

  it('ensures cardio, hip_mobility, spine_thoracic, and back_bulletproof NEVER advance the Strength Queue', () => {
    const logA = makeVerifiedCompletedLog('strength_a', '2026-12-10');
    const logWalk = makeVerifiedCompletedLog('walking_challenge', '2026-12-11');
    const logRun = makeVerifiedCompletedLog('running', '2026-12-12');
    const logHip = makeVerifiedCompletedLog('hip_mobility', '2026-12-13');
    const logSpine = makeVerifiedCompletedLog('spine_thoracic', '2026-12-14');
    const logLegacyBack = makeVerifiedCompletedLog('back_bulletproof', '2026-12-15');

    for (const nonStrengthLog of [logWalk, logRun, logHip, logSpine, logLegacyBack]) {
      const analyzed = analyzeCompletedLogExecution(nonStrengthLog, '2026-12-16');
      assert.ok(analyzed);
      assert.equal(classifyActualStrengthSlot(analyzed), null);
    }

    const queue = computeStrengthQueueState(
      [logA, logWalk, logRun, logHip, logSpine, logLegacyBack],
      '2026-12-16'
    );
    assert.equal(queue.lastCompletedSlot, 'A');
    assert.equal(queue.nextNaturalSlot, 'B');
    assert.equal(queue.strengthCompletedCount7d, 1);
  });
});

describe('C3 — Deterministic exercise progression across same-day sessions', () => {
  it('uses the latest completedAt exposure when the same exercise is logged twice on one date', () => {
    const template = getTemplate('strength_a', '2026-12-19');
    const exerciseId = template.exercises[0].id;
    const earlier = {
      ...makeVerifiedCompletedLog('strength_a', '2026-12-19'),
      sessionId: 'c3_exposure_earlier',
      completedAt: '2026-12-19T08:00:00.000Z',
    };
    const later = {
      ...makeVerifiedCompletedLog('strength_a', '2026-12-19'),
      sessionId: 'c3_exposure_later',
      completedAt: '2026-12-19T18:00:00.000Z',
    };

    const earlierCount = 8;
    const laterCount = 14;
    earlier.performedExercises = earlier.performedExercises?.map(record =>
      record.exerciseId === exerciseId ? { ...record, actualCount: earlierCount } : record
    );
    later.performedExercises = later.performedExercises?.map(record =>
      record.exerciseId === exerciseId ? { ...record, actualCount: laterCount } : record
    );

    const forward = extractVerifiedExerciseExposures(exerciseId, [earlier, later], '2026-12-19');
    const reversed = extractVerifiedExerciseExposures(exerciseId, [later, earlier], '2026-12-19');

    assert.equal(forward[0]?.actualCount, laterCount);
    assert.equal(reversed[0]?.actualCount, laterCount);
  });
});

describe('Phase 3 — 6, 7 & 8: Split Mobility Programs, ID Preservation & Jefferson Curl', () => {
  it('splits Spine & Hip Resilience into hip_mobility and spine_thoracic covering all 11 existing exercises without duplicating metadata', () => {
    const hip = getTemplate('hip_mobility');
    const spine = getTemplate('spine_thoracic');
    const legacy = getTemplate('back_bulletproof');

    assert.ok(hip.exercises.length >= 8, 'hip_mobility should be a rich standalone hip/foot/glute program');
    assert.ok(spine.exercises.length >= 7, 'spine_thoracic should be a rich standalone spine/thoracic/trunk program');
    assert.ok(getWorkoutWarmup('hip_mobility', 'standard'));
    assert.ok(getWorkoutWarmup('spine_thoracic', 'standard'));

    const hipIds = new Set(hip.exercises.map(ex => ex.id));
    const spineIds = new Set(spine.exercises.map(ex => ex.id));
    const combinedSplitIds = new Set([...hipIds, ...spineIds]);

    // Every single one of the 11 existing SPINE_HIP_RESILIENCE_EXERCISES must exist in hip_mobility or spine_thoracic
    for (const ex of SPINE_HIP_RESILIENCE_EXERCISES) {
      assert.ok(
        combinedSplitIds.has(ex.id),
        `Existing Spine & Hip Resilience exercise "${ex.id}" must be preserved in hip_mobility or spine_thoracic`
      );
      assert.ok(
        EXERCISE_METADATA_REGISTRY[ex.id],
        `Metadata registry entry for "${ex.id}" must exist without duplication`
      );
    }

    // No exercise duplicated between hip_mobility and spine_thoracic
    for (const id of hipIds) {
      assert.equal(spineIds.has(id), false, `Exercise "${id}" must not be duplicated across hip_mobility and spine_thoracic`);
    }

    // Legacy back_bulletproof must remain 100% intact for backward compatibility
    assert.equal(legacy.exercises.length, SPINE_HIP_RESILIENCE_EXERCISES.length);
  });

  it('preserves Jefferson Curl (back_jefferson_curl) with conservativeProgression and ultra-conservative progression rule', () => {
    const spine = getTemplate('spine_thoracic');
    const jc = spine.exercises.find(ex => ex.id === 'back_jefferson_curl');
    assert.ok(jc, 'back_jefferson_curl must be preserved in spine_thoracic');

    const meta = getExerciseMetadata('back_jefferson_curl');
    assert.equal(meta.conservativeProgression, true);
    assert.equal(meta.primaryCategory, 'spine_thoracic_mobility');

    // No history -> maintain_insufficient_data (conservative start)
    const eval0 = evaluateExerciseProgression(jc, [], '2026-12-16');
    assert.equal(eval0.action, 'maintain_insufficient_data');
    assert.equal(eval0.isConservativeRule, true);

    // Pain >= 2 -> immediate hold_or_regress
    const painLog = makeVerifiedCompletedLog('spine_thoracic', '2026-12-14', {
      painRating: 2,
      rpe: 6,
      executionQuality: 'solid',
    });
    const evalPain = evaluateExerciseProgression(jc, [painLog], '2026-12-16');
    assert.equal(evalPain.action, 'hold_or_regress');

    // 2 verified pain-free sessions -> NOT enough yet (requires >= 3 spanning >= 14 days)
    const clean1 = makeVerifiedCompletedLog('spine_thoracic', '2026-12-01', {
      painRating: 1,
      exerciseRpe: 5.5,
      executionQuality: 'clean',
      exercisePainRating: 1,
    });
    const clean2 = makeVerifiedCompletedLog('spine_thoracic', '2026-12-08', {
      painRating: 1,
      exerciseRpe: 6,
      executionQuality: 'clean',
      exercisePainRating: 1,
    });
    const evalTwo = evaluateExerciseProgression(jc, [clean1, clean2], '2026-12-16');
    assert.equal(evalTwo.action, 'maintain');

    // 3 verified pain-free low-RPE sessions within only 6 days -> still maintain (needs >= 14 days span)
    const cleanClose1 = makeVerifiedCompletedLog('spine_thoracic', '2026-12-10', {
      painRating: 1,
      exerciseRpe: 5.5,
      executionQuality: 'clean',
      exercisePainRating: 1,
    });
    const cleanClose2 = makeVerifiedCompletedLog('spine_thoracic', '2026-12-12', {
      painRating: 1,
      exerciseRpe: 5.5,
      executionQuality: 'solid',
      exercisePainRating: 1,
    });
    const cleanClose3 = makeVerifiedCompletedLog('spine_thoracic', '2026-12-15', {
      painRating: 1,
      exerciseRpe: 6,
      executionQuality: 'clean',
      exercisePainRating: 1,
    });
    const evalClose = evaluateExerciseProgression(jc, [cleanClose1, cleanClose2, cleanClose3], '2026-12-16');
    assert.equal(evalClose.action, 'maintain');

    // 3 verified pain-free low-RPE sessions spanning >= 14 days -> conservative tempo/breath refinement (never load increase)
    const clean3 = makeVerifiedCompletedLog('spine_thoracic', '2026-12-15', {
      painRating: 1,
      exerciseRpe: 6,
      executionQuality: 'clean',
      exercisePainRating: 1,
    });
    const evalReady = evaluateExerciseProgression(jc, [clean1, clean2, clean3], '2026-12-16');
    assert.equal(evalReady.action, 'small_progression');
    assert.match(evalReady.suggestionHr, /bez dodavanja opterećenja|tempo|kontrole/i);
  });
});

describe('Phase 3 — 9 & 10: Equipment Compatibility & Strict band_anchor Enforcement', () => {
  it('ensures ZERO exercises across the entire database require unavailable equipment with DEFAULT_USER_EQUIPMENT', () => {
    const audit = auditExerciseDatabase(workoutDb);
    assert.equal(
      audit.missingRegistryIds.length,
      0,
      `Missing metadata registry IDs: ${audit.missingRegistryIds.join(', ')}`
    );
    assert.equal(
      audit.duplicateIdsWithinWorkouts.length,
      0,
      `Duplicate IDs within workouts: ${audit.duplicateIdsWithinWorkouts.join(', ')}`
    );
    assert.equal(
      audit.incompatibleWithDefaultEquipmentIds.length,
      0,
      `Incompatible exercises with owned equipment: ${audit.incompatibleWithDefaultEquipmentIds.join(', ')}`
    );

    const unavailableGear: EquipmentId[] = [
      'dumbbells',
      'kettlebell',
      'pullup_bar',
      'gymnastic_rings',
      'bench',
      'closed_loop_band',
      'heavy_band',
      'band_anchor',
    ];

    const phase3Types: DailyWorkout['type'][] = [
      'strength_a',
      'strength_b',
      'strength_c',
      'strength_d',
      'hip_mobility',
      'spine_thoracic',
    ];
    for (const type of phase3Types) {
      const tpl = getTemplate(type);
      const feasibility = checkWorkoutEquipmentFeasibility(tpl, DEFAULT_USER_EQUIPMENT);
      assert.equal(
        feasibility.isEquipmentFeasible,
        true,
        `${type} contains incompatible exercises: ${feasibility.incompatibleExerciseNames.join(', ')}`
      );
      for (const ex of tpl.exercises) {
        const meta = getExerciseMetadata(ex);
        for (const gear of unavailableGear) {
          assert.equal(
            meta.requiredEquipment.includes(gear),
            false,
            `${ex.id} must NOT require unavailable gear "${gear}"`
          );
        }
      }
    }
  });

  it('audits sections and microExercises instead of checking only the main exercise array', () => {
    const base = getTemplate('strength_b');
    const unsupported = {
      id: 'band_face_pull',
      name: 'Band Face Pull',
      sets: 3,
      reps: '15',
      description: 'Test',
      backFriendlyTip: 'Test',
      targetMuscles: ['Gornja leđa'],
    };
    const sectionOnly: DailyWorkout = {
      ...base,
      exercises: base.exercises.filter(ex => ex.id !== 'band_face_pull'),
      sections: [{ id: 'section_only_test', title: 'Section only', recommendedTime: '5 min', exercises: [unsupported] }],
      microExercises: [],
    };
    const microOnly: DailyWorkout = {
      ...base,
      exercises: base.exercises.filter(ex => ex.id !== 'band_face_pull'),
      microExercises: [unsupported],
    };
    assert.equal(checkWorkoutEquipmentFeasibility(sectionOnly, DEFAULT_USER_EQUIPMENT).isEquipmentFeasible, false);
    assert.equal(checkWorkoutEquipmentFeasibility(microOnly, DEFAULT_USER_EQUIPMENT).isEquipmentFeasible, false);
    const sectionAudit = auditExerciseDatabase([sectionOnly], DEFAULT_USER_EQUIPMENT);
    assert.ok(sectionAudit.incompatibleWithDefaultEquipmentIds.includes('band_face_pull'));
  });

  it('marks a workout infeasible instead of returning it as executable when an alternative cannot be found', () => {
    const unsupported = {
      id: 'band_face_pull',
      name: 'Band Face Pull',
      sets: 3,
      reps: '15',
      description: 'Test',
      backFriendlyTip: 'Test',
      targetMuscles: ['Gornja leđa'],
    };
    const synthetic: DailyWorkout = {
      ...getTemplate('strength_b'),
      exercises: [unsupported],
      sections: [{ id: 'only_unsupported', title: 'Only unsupported', recommendedTime: '5 min', exercises: [unsupported] }],
      microExercises: [unsupported],
    };
    const adapted = adaptWorkoutForOwnedEquipment(synthetic, []);
    if (adapted.equipmentAdaptation?.isFeasible === false) {
      assert.equal(checkWorkoutEquipmentFeasibility(adapted, []).isEquipmentFeasible, false);
      assert.equal(adapted.exercises[0].id, 'band_face_pull', 'original plan is retained for retry, not silently shown');
    } else {
      assert.equal(checkWorkoutEquipmentFeasibility(adapted, []).isEquipmentFeasible, true);
      assert.ok(adapted.exercises.every(ex => isExerciseCompatibleWithEquipment(ex, [])));
      assert.ok((adapted.sections || []).every(section => section.exercises.every(ex => isExerciseCompatibleWithEquipment(ex, []))));
      assert.ok((adapted.microExercises || []).every(ex => isExerciseCompatibleWithEquipment(ex, [])));
    }
  });

  it('provides an equipment-free rest-day fallback that remains feasible with an empty inventory', () => {
    const rest = getEquipmentFreeRestDayWorkout('2026-12-22');
    assert.equal(rest.type, 'recovery_choice');
    assert.deepEqual(rest.exercises.map(ex => ex.id), ['rec_rest_day_log']);
    assert.equal(checkWorkoutEquipmentFeasibility(rest, []).isEquipmentFeasible, true);
  });

  it('drops stale manual replacements after equipment is removed', () => {
    const stale = filterCompatibleExerciseReplacements({
      back_extension: {
        id: 'band_face_pull',
        name: 'Band Face Pull',
        sets: 3,
        reps: '15',
        description: 'Test',
        backFriendlyTip: 'Test',
        targetMuscles: ['Gornja leđa'],
      },
    }, DEFAULT_USER_EQUIPMENT);
    assert.equal(Object.keys(stale).length, 0);
  });

  it('strictly enforces band_anchor: blocks band_face_pull without anchor while allowing seated/split-stance/hinge band rows', () => {
    assert.equal(
      isExerciseCompatibleWithEquipment('band_face_pull', DEFAULT_USER_EQUIPMENT),
      false,
      'band_face_pull MUST be blocked when band_anchor is not owned'
    );
    assert.equal(
      isExerciseCompatibleWithEquipment('band_face_pull', [...DEFAULT_USER_EQUIPMENT, 'band_anchor']),
      true,
      'band_face_pull becomes compatible only when band_anchor is explicitly added'
    );

    for (const id of [
      'band_seated_row',
      'band_split_stance_row',
      'band_hinge_row',
      'band_pull_apart',
      'band_overhead_pull_apart',
      'band_biceps_curl',
    ]) {
      assert.equal(
        isExerciseCompatibleWithEquipment(id, DEFAULT_USER_EQUIPMENT),
        true,
        `${id} must be executable with owned open band and no anchor`
      );
    }

    // Synthetic workout containing band_face_pull must be swapped out by adaptWorkoutForOwnedEquipment
    const synthetic: DailyWorkout = {
      ...getTemplate('strength_b'),
      exercises: [
        ...getTemplate('strength_b').exercises,
        {
          id: 'band_face_pull',
          name: 'Band Face Pull',
          sets: 3,
          reps: '15',
          description: 'Test',
          backFriendlyTip: 'Test',
          targetMuscles: ['Gornja leđa'],
        },
      ],
    };
    const adapted = adaptWorkoutForOwnedEquipment(synthetic, DEFAULT_USER_EQUIPMENT);
    assert.equal(
      adapted.exercises.some(ex => ex.id === 'band_face_pull'),
      false,
      'adaptWorkoutForOwnedEquipment must never leave band_face_pull in a workout without band_anchor'
    );
  });
});

describe('Phase 3 — 11, 12, 13 & 14: Evidence Integrity, Replacements, Progression & Micro Workouts', () => {
  it('P2: penalizes every workout type completed yesterday, independent of log order', () => {
    const yesterday = '2026-12-15';
    const target = '2026-12-16';
    const logA = makeVerifiedCompletedLog('strength_a', yesterday);
    const logB = makeVerifiedCompletedLog('strength_b', yesterday);
    const onlyA = computeAdaptiveRecommendation({
      dateKey: target,
      progression: defaultProgression,
      workoutLogs: [logA],
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    const bothForward = computeAdaptiveRecommendation({
      dateKey: target,
      progression: defaultProgression,
      workoutLogs: [logA, logB],
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    const bothReverse = computeAdaptiveRecommendation({
      dateKey: target,
      progression: defaultProgression,
      workoutLogs: [logB, logA],
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    const scoreFor = (recommendation: ReturnType<typeof computeAdaptiveRecommendation>, type: DailyWorkout['type']) =>
      recommendation.alternativeOptions.find(option => option.workoutType === type)?.score;
    const scoreA = scoreFor(bothForward, 'strength_a');
    const scoreB = scoreFor(bothForward, 'strength_b');
    assert.equal(scoreFor(bothReverse, 'strength_a'), scoreA);
    assert.equal(scoreFor(bothReverse, 'strength_b'), scoreB);
    assert.ok(scoreA !== undefined && scoreB !== undefined, 'Both yesterday workout types should remain inspectable as alternatives');
    assert.ok(
      scoreB < (scoreFor(onlyA, 'strength_b') ?? Number.POSITIVE_INFINITY),
      'A strength_b completed yesterday must penalize strength_b even when another session is also present'
    );
  });

  it('never turns planned volume into actual volume in Balance Engine or Progression Engine', () => {
    const plannedA = getTemplate('strength_a', '2026-12-14');
    // Unconfirmed / zero-tracked completion (even with explicit session confirmation)
    const unconfirmedLog = buildReliableWorkoutLog({
      dateKey: '2026-12-14',
      plannedWorkout: plannedA,
      activeWorkout: plannedA,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState('2026-12-14', plannedA.id, { completedExerciseIds: [] }),
      exerciseReplacements: {},
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 48,
      sessionConfirmedWithoutExerciseTracking: true,
    });

    const balance = computeTrainingBalance([unconfirmedLog], '2026-12-16', DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.domains.strength_muscular.sessions7d, 0);
    assert.equal(balance.categories.knee_dominant.workUnits7d, 0);

    const queue = computeStrengthQueueState([unconfirmedLog], '2026-12-16');
    assert.equal(queue.lastCompletedSlot, null);
    assert.equal(queue.nextNaturalSlot, 'A');

    // Progression engine ignores unconfirmed exercises completely
    const exposures = extractVerifiedExerciseExposures('legs_tempo_box_squat', [unconfirmedLog], '2026-12-16');
    assert.equal(exposures.length, 0);
    const prog = evaluateExerciseProgression('legs_tempo_box_squat', [unconfirmedLog], '2026-12-16');
    assert.equal(prog.action, 'maintain_insufficient_data');
  });

  it('credits replacement exercise categories in Balance Engine and NEVER credits progression to the replaced original ID', () => {
    const replacementEx: ExerciseItem = {
      id: 'back_glute_bridge',
      name: 'Glute Bridge (Most)',
      sets: 3,
      reps: '12',
      targetCount: 36,
      description: 'Zamjena',
      backFriendlyTip: 'Bezbolno',
      targetMuscles: ['Gluteus'],
    };

    const logWithSwap = makeVerifiedCompletedLog('strength_a', '2026-12-14', {
      exerciseReplacements: { legs_tempo_box_squat: replacementEx },
      rpe: 6.5,
      painRating: 1,
      executionQuality: 'clean',
    });

    // Original replaced exercise MUST NOT get verified exposure or progression credit
    const origExposures = extractVerifiedExerciseExposures('legs_tempo_box_squat', [logWithSwap], '2026-12-16');
    assert.equal(origExposures.length, 0);
    const origProg = evaluateExerciseProgression('legs_tempo_box_squat', [logWithSwap], '2026-12-16');
    assert.equal(origProg.action, 'maintain_insufficient_data');

    // Replacement exercise DOES get verified exposure & gluteus dose
    const repExposures = extractVerifiedExerciseExposures('back_glute_bridge', [logWithSwap], '2026-12-16');
    assert.equal(repExposures.length, 1);
    const balance = computeTrainingBalance([logWithSwap], '2026-12-16', DEFAULT_USER_EQUIPMENT);
    assert.ok(
      balance.categories.gluteus.workUnits7d > 0,
      'Replacement exercise category must receive actual balance credit'
    );
  });

  it('enforces transparent progression rules: never fabricates missing data, holds/regresses on pain or high RPE, progresses on clean low-RPE work', () => {
    // Missing RPE -> insufficient data (no invented progression)
    const logMissingRpe = makeVerifiedCompletedLog('strength_b', '2026-12-14', {
      omitRpe: true,
      difficulty: 'just_right',
      painRating: 1,
    });
    const evalMissing = evaluateExerciseProgression('band_seated_row', [logMissingRpe], '2026-12-16');
    assert.equal(evalMissing.action, 'maintain_insufficient_data');

    // Hard / painful / compromised -> hold_or_regress (NEVER auto-progress)
    const logHard = makeVerifiedCompletedLog('strength_b', '2026-12-14', {
      rpe: 9.5,
      difficulty: 'too_hard',
      painRating: 3,
      executionQuality: 'compromised',
    });
    const evalHard = evaluateExerciseProgression('band_seated_row', [logHard], '2026-12-16');
    assert.equal(evalHard.action, 'hold_or_regress');

    // Clean, pain-free, controlled exercise-level RPE <= 7.5 with verified volume -> earned small_progression
    const logClean = makeVerifiedCompletedLog('strength_b', '2026-12-14', {
      exerciseRpe: 7,
      difficulty: 'just_right',
      painRating: 1,
      exercisePainRating: 1,
      executionQuality: 'clean',
    });
    const evalClean = evaluateExerciseProgression('band_seated_row', [logClean], '2026-12-16');
    assert.equal(evalClean.action, 'small_progression');

    // applyTransparentProgressionToWorkout annotates the exercise cleanly
    const { workout: annotated } = applyTransparentProgressionToWorkout(
      getTemplate('strength_b', '2026-12-16'),
      [logClean],
      '2026-12-16'
    );
    const rowEx = annotated.exercises.find(ex => ex.id === 'band_seated_row');
    assert.ok(rowEx?.progressionNote?.includes('Progresija:'));
  });

  it('C4: exercise progression adds advisory notes only and preserves each section prescription', () => {
    const base = getTemplate('strength_b', '2026-12-16');
    const target = base.exercises.find(ex => ex.id === 'band_seated_row');
    assert.ok(target, 'Strength B must contain the test row exercise');

    const topLevelExercise: ExerciseItem = {
      ...target,
      sets: 4,
      reps: '8-10 ponavljanja',
      targetCount: 10,
      defaultLoadMetadata: { type: 'bodyweight', label: 'Main prescription' },
    };
    const sectionExercise: ExerciseItem = {
      ...target,
      sets: 2,
      reps: '6 ponavljanja',
      targetCount: 6,
      defaultLoadMetadata: { type: 'bodyweight', label: 'Short-block prescription' },
    };
    const workout: DailyWorkout = {
      ...base,
      exercises: base.exercises.map(ex =>
        ex.id === target.id ? topLevelExercise : ex
      ),
      sections: [{
        id: 'c4-short-section',
        title: 'Skraćeni blok',
        recommendedTime: 'Kratka sesija',
        exercises: [sectionExercise],
      }],
    };

    const log = makeVerifiedCompletedLog('strength_b', '2026-12-14', {
      exerciseRpe: 7,
      difficulty: 'just_right',
      painRating: 1,
      exercisePainRating: 1,
      executionQuality: 'clean',
      subsetIds: [target.id],
    });
    const { workout: annotated, recommendations } = applyTransparentProgressionToWorkout(
      workout,
      [log],
      '2026-12-16'
    );

    const withoutNote = (exercise: ExerciseItem) => {
      const { progressionNote: _progressionNote, ...prescription } = exercise;
      return prescription;
    };
    const annotatedMain = annotated.exercises.find(ex => ex.id === target.id);
    const annotatedSection = annotated.sections?.[0].exercises[0];
    assert.ok(annotatedMain?.progressionNote?.includes('Progresija:'));
    assert.ok(annotatedSection?.progressionNote?.includes('Progresija:'));
    assert.equal(recommendations[target.id].action, 'small_progression');

    assert.deepEqual(withoutNote(annotatedMain!), withoutNote(topLevelExercise));
    assert.deepEqual(withoutNote(annotatedSection!), withoutNote(sectionExercise));
    assert.equal(annotatedMain?.sets, 4);
    assert.equal(annotatedMain?.targetCount, 10);
    assert.equal(annotatedSection?.sets, 2);
    assert.equal(annotatedSection?.targetCount, 6);
    assert.equal(annotatedSection?.defaultLoadMetadata?.label, 'Short-block prescription');
  });

  it('handles Micro workouts proportionally in Training Balance Engine without advancing the Strength Queue', () => {
    const microA = makeVerifiedCompletedLog('strength_a', '2026-12-14', { modeUsed: 'micro' });
    const stdA = makeVerifiedCompletedLog('strength_a', '2026-12-14', { modeUsed: 'standard' });

    const microBalance = computeTrainingBalance([microA], '2026-12-16', DEFAULT_USER_EQUIPMENT);
    const stdBalance = computeTrainingBalance([stdA], '2026-12-16', DEFAULT_USER_EQUIPMENT);

    assert.ok(
      microBalance.domains.strength_muscular.sessions7d > 0 &&
        microBalance.domains.strength_muscular.sessions7d < stdBalance.domains.strength_muscular.sessions7d,
      'Micro workout should contribute proportionally less than a full standard workout'
    );

    const queueAfterMicro = computeStrengthQueueState([microA], '2026-12-16');
    assert.equal(queueAfterMicro.lastCompletedSlot, null, 'Micro workout must NOT advance Strength Queue');
    assert.equal(queueAfterMicro.nextNaturalSlot, 'A');
  });
});

describe('Phase 3 — 15: Backward Compatibility with Legacy Logs, Generator & Firestore Sanitizer', () => {
  it('remains 100% compatible with legacy user-data-store.json logs and sanitizes all new Phase 3 WorkoutTypes', () => {
    const storePath = path.resolve(process.cwd(), 'user-data-store.json');
    if (fs.existsSync(storePath)) {
      const raw = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
      const legacyLogs: WorkoutLog[] = raw?.profiles?.joza?.workoutLogs ?? raw?.workoutLogs ?? [];
      assert.ok(Array.isArray(legacyLogs));

      const plan = getAdaptiveDailyPlan(
        '2026-12-16',
        defaultProgression,
        legacyLogs,
        'green',
        undefined,
        'standard'
      );
      assert.ok(plan.workout && plan.workout.exercises.length > 0);
      assert.equal(plan.recommendation.queueState.hasTrainingDebt, false);
    }

    // Verify Firestore sanitizer preserves all 6 new Phase 3 types cleanly
    const newTypes: DailyWorkout['type'][] = [
      'strength_a',
      'strength_b',
      'strength_c',
      'strength_d',
      'hip_mobility',
      'spine_thoracic',
    ];
    for (const type of newTypes) {
      const log = makeVerifiedCompletedLog(type, '2026-12-15');
      const sanitized = sanitizeWorkoutLogForFirestore(log, 'test-uid');
      assert.equal(sanitized.type, type, `Firestore sanitizer must preserve WorkoutType "${type}"`);
      assert.equal(sanitized.status, 'completed');
      assert.ok(Array.isArray(sanitized.performedExercises) && sanitized.performedExercises.length > 0);
    }
  });
});
