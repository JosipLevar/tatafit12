import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { getWorkoutDatabase } from '../src/data/workouts';
import { DEFAULT_USER_EQUIPMENT } from '../src/data/exerciseCatalog';
import { getDefaultProgression } from '../src/utils/storage';
import type { TodayState } from '../src/utils/storage';
import { buildReliableWorkoutLog } from '../src/utils/workoutLogging';
import {
  evaluateExerciseProgression,
  extractVerifiedExerciseExposures,
} from '../src/utils/exerciseProgression';
import { processWorkoutCompletion } from '../src/utils/progressionEngine';
import { getCanonicalWorkoutLogIdentity } from '../src/utils/workoutLogSanitizer';
import {
  computeAdaptiveRecommendation,
  computeStrengthQueueState,
} from '../src/utils/trainingQueueEngine';
import { computeTrainingBalance } from '../src/utils/trainingBalanceEngine';
import {
  deserializeWorkoutLogFromFirestore,
  sanitizeWorkoutLogForFirestore,
} from '../src/utils/workoutLogSanitizer';
import {
  WorkoutCompletionModal,
  dispatchWorkoutCompletionSubmit,
  getInitialCompletionModalRpe,
  type WorkoutCompletionExtras,
} from '../src/components/WorkoutCompletionModal';
import { ExerciseModal } from '../src/components/ExerciseModal';
import type {
  DailyWorkout,
  ExerciseExecutionFeedback,
  WorkoutLog,
} from '../src/types/workout';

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

function makeVerifiedLog(
  type: DailyWorkout['type'],
  dateKey: string,
  opts: {
    modeUsed?: 'micro' | 'standard' | 'full';
    sessionRpe?: number;
    difficulty?: 'too_easy' | 'just_right' | 'too_hard';
    sessionPainRating?: number;
    exerciseFeedback?: Record<string, ExerciseExecutionFeedback>;
    allExerciseFeedback?: ExerciseExecutionFeedback;
    subsetIds?: string[];
    sessionConfirmedWithoutExerciseTracking?: boolean;
    omitReps?: boolean;
  } = {}
): WorkoutLog {
  const tpl = getTemplate(type, dateKey);
  const modeUsed = opts.modeUsed ?? 'standard';
  const sourceList =
    modeUsed === 'micro' && tpl.microExercises && tpl.microExercises.length > 0
      ? tpl.microExercises
      : tpl.exercises;

  const targetIds = opts.subsetIds ?? sourceList.map(ex => ex.id);
  const exerciseReps: Record<string, number> = {};
  if (!opts.omitReps) {
    for (const ex of sourceList) {
      if (targetIds.includes(ex.id)) {
        exerciseReps[ex.id] = ex.targetCount ?? ex.sets * 10;
      }
    }
  }

  let feedbackMap = opts.exerciseFeedback;
  if (!feedbackMap && opts.allExerciseFeedback) {
    feedbackMap = {};
    for (const id of targetIds) {
      feedbackMap[id] = { ...opts.allExerciseFeedback };
    }
  }

  return buildReliableWorkoutLog({
    dateKey,
    plannedWorkout: tpl,
    activeWorkout: tpl,
    modeUsed,
    isVolumeReduced: false,
    isRetroactiveDate: false,
    todayState: makeTodayState(dateKey, tpl.id, {
      completedExerciseIds: targetIds,
      exerciseReps,
    }),
    exerciseReplacements: {},
    difficulty: opts.difficulty ?? 'just_right',
    painRating: opts.sessionPainRating ?? 1,
    userNotes: '',
    durationMinutes: modeUsed === 'micro' ? 14 : tpl.durationMin,
    extras: opts.sessionRpe !== undefined ? { rpe: opts.sessionRpe } : {},
    exerciseFeedback: feedbackMap,
    sessionConfirmedWithoutExerciseTracking:
      opts.sessionConfirmedWithoutExerciseTracking === true,
  });
}

// ============================================================================
// KOREKCIJA A — Exercise Progression Integrity (10 Required Tests)
// ============================================================================

describe('Phase 3.1 — Korekcija A: Exercise Progression Integrity & Real Data Only', () => {
  it('A1: New WorkoutCompletionModal has NO pre-selected RPE (undefined by default) and ExerciseModal feedback starts unselected', () => {
    // 1. State initializer returns undefined for a new workout
    assert.equal(getInitialCompletionModalRpe(undefined), undefined);

    // 2. Rendered WorkoutCompletionModal has ZERO aria-pressed="true" on any session-rpe-* button
    const workoutA = getTemplate('strength_a', '2026-12-16');
    const completionHtml = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout: workoutA,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
        confirmedExercisesCount: 3,
        totalExercisesCount: workoutA.exercises.length,
      })
    );
    assert.ok(
      completionHtml.includes('nije odabrano'),
      'WorkoutCompletionModal must explicitly indicate that session RPE is unselected'
    );
    for (const val of [5, 6, 7, 8, 9, 10]) {
      assert.ok(
        completionHtml.includes(`data-testid="session-rpe-${val}"`),
        `RPE button ${val} should be rendered`
      );
      assert.equal(
        completionHtml.includes(`data-testid="session-rpe-${val}" aria-pressed="true"`),
        false,
        `Session RPE ${val} MUST NOT be pre-selected on a new workout`
      );
    }

    // 3. ExerciseModal optional per-exercise feedback controls also start completely unselected
    const exerciseHtml = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: workoutA.exercises[0],
        isOpen: true,
        onClose: () => {},
        isCompleted: false,
        onToggleComplete: () => {},
        feedback: undefined,
        onUpdateFeedback: () => {},
      })
    );
    assert.equal(
      exerciseHtml.includes('aria-pressed="true"'),
      false,
      'ExerciseModal per-exercise feedback buttons MUST NOT have any pre-selected value'
    );
  });

  it('A2: Saving a workout without selecting RPE leaves log.rpe and per-exercise rpe strictly undefined', () => {
    const workoutB = getTemplate('strength_b', '2026-12-16');
    let submittedExtras: WorkoutCompletionExtras | undefined;

    dispatchWorkoutCompletionSubmit(
      {
        difficulty: 'just_right',
        painRating: 1,
        notes: 'Brzi unos bez RPE-a',
        rpe: undefined,
        actualDurationMinutes: 48,
        sessionConfirmedWithoutExerciseTracking: false,
      },
      (_d, _p, _n, extras) => {
        submittedExtras = extras;
      }
    );

    assert.ok(submittedExtras);
    assert.equal(submittedExtras.rpe, undefined, 'Submitted extras.rpe must be undefined');
    assert.equal('rpe' in submittedExtras, false, 'extras must not carry an explicit rpe key when unselected');

    const built = buildReliableWorkoutLog({
      dateKey: '2026-12-16',
      plannedWorkout: workoutB,
      activeWorkout: workoutB,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState('2026-12-16', workoutB.id, {
        completedExerciseIds: workoutB.exercises.map(e => e.id),
      }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 48,
      extras: submittedExtras,
    });

    assert.equal(built.rpe, undefined, 'log.rpe must remain undefined when user did not select RPE');
    for (const rec of built.performedExercises ?? []) {
      assert.equal(rec.rpe, undefined, `performedExercises[${rec.exerciseId}].rpe must remain undefined`);
      assert.equal(rec.executionQuality, undefined);
      assert.equal(rec.painRating, undefined);
    }
  });

  it('A3: Session log.rpe is NEVER copied into performedExercises[i].rpe or extractVerifiedExerciseExposures().rpe', () => {
    const logWithOnlySessionRpe = makeVerifiedLog('strength_b', '2026-12-14', {
      sessionRpe: 6,
      sessionPainRating: 1,
      difficulty: 'just_right',
      // Notice: NO exerciseFeedback passed!
    });

    assert.equal(logWithOnlySessionRpe.rpe, 6, 'Session RPE is stored at session level');
    for (const rec of logWithOnlySessionRpe.performedExercises ?? []) {
      assert.equal(
        rec.rpe,
        undefined,
        `Session RPE must NEVER be copied into performedExercises[${rec.exerciseId}].rpe`
      );
    }

    const exposures = extractVerifiedExerciseExposures(
      'band_seated_row',
      [logWithOnlySessionRpe],
      '2026-12-16'
    );
    assert.equal(exposures.length, 1);
    assert.equal(exposures[0].rpe, null, 'Verified exposure exercise rpe must be null when only session RPE exists');
    assert.equal(exposures[0].sessionRpe, 6, 'Session RPE is kept strictly separate as sessionRpe');

    // Even if we add explicit clean quality + pain=1, session RPE alone must NEVER unlock small_progression
    const logSessionRpeOnlyWithQuality = makeVerifiedLog('strength_b', '2026-12-14', {
      sessionRpe: 6,
      sessionPainRating: 1,
      allExerciseFeedback: {
        executionQuality: 'clean',
        painRating: 1,
        // no exercise rpe!
      },
    });
    const evalRes = evaluateExerciseProgression(
      'band_seated_row',
      [logSessionRpeOnlyWithQuality],
      '2026-12-16'
    );
    assert.equal(
      evalRes.action,
      'maintain_insufficient_data',
      'Session RPE must NEVER substitute for measured per-exercise RPE'
    );
  });

  it('A4: Global session difficultyFeedback === "too_easy" alone NEVER triggers per-exercise small_progression', () => {
    const logTooEasy = makeVerifiedLog('strength_b', '2026-12-14', {
      difficulty: 'too_easy',
      sessionRpe: 5,
      sessionPainRating: 1,
    });
    const eval1 = evaluateExerciseProgression('band_seated_row', [logTooEasy], '2026-12-16');
    assert.equal(eval1.action, 'maintain_insufficient_data');

    // Even with explicit quality & pain, if exercise RPE is high (8.5) or missing, too_easy NEVER overrides it
    const logTooEasyHighExRpe = makeVerifiedLog('strength_b', '2026-12-14', {
      difficulty: 'too_easy',
      sessionPainRating: 1,
      allExerciseFeedback: {
        rpe: 8,
        executionQuality: 'clean',
        painRating: 1,
      },
    });
    const eval2 = evaluateExerciseProgression('band_seated_row', [logTooEasyHighExRpe], '2026-12-16');
    assert.equal(
      eval2.action,
      'maintain',
      'Session too_easy must NOT trigger small_progression when exercise RPE is above 7.5'
    );

    // Conversely, global difficultyFeedback === "too_hard" remains a valid conservative stop signal
    const logTooHard = makeVerifiedLog('strength_b', '2026-12-14', {
      difficulty: 'too_hard',
      sessionPainRating: 1,
      allExerciseFeedback: {
        rpe: 7,
        executionQuality: 'solid',
        painRating: 1,
      },
    });
    const evalHard = evaluateExerciseProgression('band_seated_row', [logTooHard], '2026-12-16');
    assert.equal(evalHard.action, 'hold_or_regress');
  });

  it('A5: executionQuality === null NEVER triggers small_progression even when exercise RPE and pain are explicitly entered', () => {
    const logNullQuality = makeVerifiedLog('strength_a', '2026-12-14', {
      sessionPainRating: 1,
      allExerciseFeedback: {
        rpe: 6.5,
        painRating: 1,
        // executionQuality intentionally omitted -> null
      },
    });
    const exposures = extractVerifiedExerciseExposures(
      'legs_tempo_box_squat',
      [logNullQuality],
      '2026-12-16'
    );
    assert.equal(exposures.length, 1);
    assert.equal(exposures[0].executionQuality, null);

    const evalRes = evaluateExerciseProgression(
      'legs_tempo_box_squat',
      [logNullQuality],
      '2026-12-16'
    );
    assert.equal(
      evalRes.action,
      'maintain_insufficient_data',
      'null executionQuality MUST NEVER trigger small_progression'
    );
  });

  it('A6: Positive progression (small_progression) triggers ONLY when executionQuality is explicitly "clean" or "solid" plus explicit exercise RPE, pain, and verified volume', () => {
    for (const quality of ['clean', 'solid'] as const) {
      const logValid = makeVerifiedLog('strength_a', '2026-12-14', {
        sessionPainRating: 1,
        allExerciseFeedback: {
          rpe: 7,
          executionQuality: quality,
          painRating: 1,
        },
      });
      const evalRes = evaluateExerciseProgression(
        'legs_tempo_box_squat',
        [logValid],
        '2026-12-16'
      );
      assert.equal(
        evalRes.action,
        'small_progression',
        `Explicit executionQuality="${quality}" with explicit exercise RPE <= 7.5, pain <= 2, and verified volume must allow small_progression`
      );
    }

    // Compromised quality immediately blocks progression
    const logCompromised = makeVerifiedLog('strength_a', '2026-12-14', {
      sessionPainRating: 1,
      allExerciseFeedback: {
        rpe: 6,
        executionQuality: 'compromised',
        painRating: 1,
      },
    });
    assert.equal(
      evaluateExerciseProgression('legs_tempo_box_squat', [logCompromised], '2026-12-16').action,
      'hold_or_regress'
    );
  });

  it('A7: Missing exercise-level RPE returns maintain_insufficient_data (never fabricates from session RPE or defaults)', () => {
    const logNoExRpe = makeVerifiedLog('strength_c', '2026-12-14', {
      sessionRpe: 6,
      difficulty: 'too_easy',
      sessionPainRating: 1,
      allExerciseFeedback: {
        executionQuality: 'clean',
        painRating: 1,
      },
    });
    const evalRes = evaluateExerciseProgression('pull_band_hinge_row', [logNoExRpe], '2026-12-16');
    assert.equal(evalRes.action, 'maintain_insufficient_data');
  });

  it('A8: Global painRating stops progression, while default session painRating === 1 NEVER confirms pain-free per-exercise execution', () => {
    // 1. Default session painRating === 1 WITHOUT explicit exercise-level painRating -> MUST NOT progress
    const logDefaultSessionPain = makeVerifiedLog('strength_b', '2026-12-14', {
      sessionPainRating: 1,
      allExerciseFeedback: {
        rpe: 6.5,
        executionQuality: 'clean',
        // painRating intentionally omitted at exercise level!
      },
    });
    const evalNoExPain = evaluateExerciseProgression(
      'band_seated_row',
      [logDefaultSessionPain],
      '2026-12-16'
    );
    assert.equal(
      evalNoExPain.action,
      'maintain_insufficient_data',
      'Default session painRating=1 must NOT be treated as confirmed pain-free exercise execution'
    );

    // 2. Global session painRating >= 3 STILL acts as a conservative stop signal even if exercise feedback was clean
    const logGlobalPain = makeVerifiedLog('strength_b', '2026-12-14', {
      sessionPainRating: 3,
      allExerciseFeedback: {
        rpe: 6.5,
        executionQuality: 'clean',
        painRating: 1,
      },
    });
    assert.equal(
      evaluateExerciseProgression('band_seated_row', [logGlobalPain], '2026-12-16').action,
      'hold_or_regress'
    );

    // 3. Exercise-level painRating >= 3 ALSO stops progression even if session painRating === 1
    const logExPain = makeVerifiedLog('strength_b', '2026-12-14', {
      sessionPainRating: 1,
      allExerciseFeedback: {
        rpe: 6.5,
        executionQuality: 'clean',
        painRating: 3,
      },
    });
    assert.equal(
      evaluateExerciseProgression('band_seated_row', [logExPain], '2026-12-16').action,
      'hold_or_regress'
    );
  });

  it('C3: cardio targets progress only after pain-tolerable verified volume', () => {
    const initial = getDefaultProgression();
    const runBelowTarget = processWorkoutCompletion(
      'running',
      'c3_run_below_target',
      'too_easy',
      1,
      initial,
      [],
      'standard',
      [],
      '2026-12-19',
      { actualDistanceKm: Math.max(0.1, initial.runningDistanceKm - 0.3) }
    );
    assert.equal(
      runBelowTarget.updatedProgression.runningDistanceKm,
      initial.runningDistanceKm,
      'A logged run below target must not increase the next distance, even when marked too easy'
    );

    const walkWithoutSteps = processWorkoutCompletion(
      'walking_challenge',
      'c3_walk_no_metrics',
      'just_right',
      1,
      initial,
      [],
      'standard',
      [],
      '2026-12-19'
    );
    const walkBelowTarget = processWorkoutCompletion(
      'walking_challenge',
      'c3_walk_below_target',
      'just_right',
      1,
      initial,
      [],
      'standard',
      [],
      '2026-12-19',
      { actualSteps: Math.max(1, initial.walkingStepsTarget - 500) }
    );
    const walkAtTarget = processWorkoutCompletion(
      'walking_challenge',
      'c3_walk_at_target',
      'just_right',
      1,
      initial,
      [],
      'standard',
      [],
      '2026-12-19',
      { actualSteps: initial.walkingStepsTarget }
    );

    assert.equal(walkWithoutSteps.updatedProgression.walkingStepsTarget, initial.walkingStepsTarget);
    assert.equal(walkBelowTarget.updatedProgression.walkingStepsTarget, initial.walkingStepsTarget);
    assert.equal(
      walkAtTarget.updatedProgression.walkingStepsTarget,
      initial.walkingStepsTarget + 1000
    );
  });

  it('C3: partial strength sessions do not advance the global program level', () => {
    const initial = getDefaultProgression();
    const template = getTemplate('strength_a', '2026-12-19');
    const partialLog = makeVerifiedLog('strength_a', '2026-12-19', {
      subsetIds: [template.exercises[0].id],
      sessionPainRating: 1,
    });
    const fullLog = makeVerifiedLog('strength_a', '2026-12-19', {
      sessionPainRating: 1,
    });

    const partialResult = processWorkoutCompletion(
      'strength_a',
      partialLog.workoutId,
      'just_right',
      1,
      initial,
      [partialLog],
      'standard',
      partialLog.completedExerciseIds,
      '2026-12-19'
    );
    const fullResult = processWorkoutCompletion(
      'strength_a',
      fullLog.workoutId,
      'just_right',
      1,
      initial,
      [fullLog],
      'standard',
      fullLog.completedExerciseIds,
      '2026-12-19'
    );

    assert.equal(
      partialResult.updatedProgression.calisthenicsLevel,
      initial.calisthenicsLevel,
      'A single confirmed exercise is insufficient to raise the full-program level'
    );
    assert.equal(
      fullResult.updatedProgression.calisthenicsLevel,
      initial.calisthenicsLevel + 1,
      'A verified full strength session may raise the global program level'
    );
  });

  it('C3: micro sessions earn completion credit but do not advance global workout levels', () => {
    const initial = getDefaultProgression();
    const microLog = makeVerifiedLog('strength_a', '2026-12-19', {
      modeUsed: 'micro',
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 1 },
    });

    const result = processWorkoutCompletion(
      'strength_a',
      microLog.workoutId,
      'just_right',
      1,
      initial,
      [microLog],
      'micro',
      microLog.completedExerciseIds,
      '2026-12-19'
    );

    assert.equal(result.updatedProgression.calisthenicsLevel, initial.calisthenicsLevel);
    assert.equal(
      result.updatedProgression.totalWorkoutsCompleted,
      initial.totalWorkoutsCompleted + 1,
      'A micro session remains a completed workout for history and completion totals'
    );
  });

  it('C3: duplicate copies of one canonical session count as one progression exposure', () => {
    const log = makeVerifiedLog('strength_a', '2026-12-19', {
      sessionPainRating: 1,
      allExerciseFeedback: {
        rpe: 6,
        executionQuality: 'clean',
        painRating: 1,
      },
    });
    const duplicate = { ...log };
    const targetExerciseId = log.performedExercises?.[0]?.exerciseId;
    assert.ok(targetExerciseId, 'Test log must contain at least one confirmed exercise');

    const exposures = extractVerifiedExerciseExposures(
      targetExerciseId,
      [log, duplicate],
      '2026-12-20'
    );

    assert.equal(exposures.length, 1);
  });

  it('C3: Training Balance uses per-exercise pain when session pain is absent', () => {
    const makePainLog = (painRating: number): WorkoutLog => {
      const log = makeVerifiedLog('strength_a', '2026-12-19', {
        allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating },
      });
      delete log.painRating;
      log.performedExercises = [{
        exerciseId: 'legs_tempo_box_squat',
        name: 'Tempo box squat',
        status: 'completed',
        completedSets: 3,
        actualCount: 30,
        rpe: 6,
        executionQuality: 'clean',
        painRating,
      }];
      log.completedExerciseIds = ['legs_tempo_box_squat'];
      return log;
    };

    const painFree = computeTrainingBalance(
      [makePainLog(1)],
      '2026-12-20',
      DEFAULT_USER_EQUIPMENT
    );
    const painful = computeTrainingBalance(
      [makePainLog(4)],
      '2026-12-20',
      DEFAULT_USER_EQUIPMENT
    );
    const duplicatedSession = makePainLog(1);
    const duplicatedBalance = computeTrainingBalance(
      [duplicatedSession, { ...duplicatedSession }],
      '2026-12-20',
      DEFAULT_USER_EQUIPMENT
    );

    assert.equal(
      duplicatedBalance.categories.knee_dominant.workUnits7d,
      painFree.categories.knee_dominant.workUnits7d,
      'Duplicate copies of the same session must not double category volume'
    );
    assert.equal(painful.categories.knee_dominant.avgPainRating7d, 4);
    assert.ok(
      painful.categories.knee_dominant.workUnits7d <
        painFree.categories.knee_dominant.workUnits7d,
      'High exercise-level pain must conservatively reduce credited category dose'
    );
  });

  it('C3: selected knee and foot/Achilles soreness blocks progression for matching lower-limb exercises', () => {
    const kneeLog = makeVerifiedLog('strength_a', '2026-12-19', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 1 },
    });
    kneeLog.metrics = { soreAreas: ['Koljena'] };
    kneeLog.performedExercises = [{
      exerciseId: 'legs_tempo_box_squat',
      name: 'Tempo box squat',
      status: 'completed',
      completedSets: 3,
      actualCount: 30,
      rpe: 6,
      executionQuality: 'clean',
      painRating: 1,
    }];
    kneeLog.completedExerciseIds = ['legs_tempo_box_squat'];

    assert.equal(
      evaluateExerciseProgression('legs_tempo_box_squat', [kneeLog], '2026-12-20').action,
      'hold_or_regress',
      'Selected knee soreness must block progression for knee-dominant exercises'
    );

    const hipLog = makeVerifiedLog('strength_a', '2026-12-19', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 1 },
    });
    hipLog.metrics = { soreAreas: ['Desni kuk'] };
    hipLog.performedExercises = [{
      exerciseId: 'hip_hinge_b_stance_rdl',
      name: 'B-stance Romanian deadlift',
      status: 'completed',
      completedSets: 3,
      actualCount: 30,
      rpe: 6,
      executionQuality: 'clean',
      painRating: 1,
    }];
    hipLog.completedExerciseIds = ['hip_hinge_b_stance_rdl'];

    assert.equal(
      evaluateExerciseProgression('hip_hinge_b_stance_rdl', [hipLog], '2026-12-20').action,
      'hold_or_regress',
      'Selected hip soreness must block progression for hip-dominant exercises'
    );

    const footLog = makeVerifiedLog('strength_a', '2026-12-19', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 1 },
    });
    footLog.metrics = { soreAreas: ['Stopala/Ahilova'] };
    footLog.performedExercises = [{
      exerciseId: 'short_foot_arch_control',
      name: 'Short foot arch control',
      status: 'completed',
      completedSets: 3,
      actualCount: 30,
      rpe: 6,
      executionQuality: 'clean',
      painRating: 1,
    }];
    footLog.completedExerciseIds = ['short_foot_arch_control'];

    assert.equal(
      evaluateExerciseProgression('short_foot_arch_control', [footLog], '2026-12-20').action,
      'hold_or_regress',
      'Selected foot/Achilles soreness must block progression for foot-strength exercises'
    );
  });

  it('A9: Jefferson Curl (back_jefferson_curl) NEVER progresses without explicit exercise-level RPE, quality, and pain=1 across >= 3 sessions spanning >= 14 days', () => {
    // 3 sessions spanning 14 days with session pain=1 & session rpe=5, but NO per-exercise feedback
    const s1NoEx = makeVerifiedLog('spine_thoracic', '2026-12-01', { sessionRpe: 5, sessionPainRating: 1 });
    const s2NoEx = makeVerifiedLog('spine_thoracic', '2026-12-08', { sessionRpe: 5, sessionPainRating: 1 });
    const s3NoEx = makeVerifiedLog('spine_thoracic', '2026-12-15', { sessionRpe: 5, sessionPainRating: 1 });
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [s1NoEx, s2NoEx, s3NoEx], '2026-12-16').action,
      'maintain_insufficient_data'
    );

    // 3 sessions spanning 14 days with exercise RPE + quality, but WITHOUT explicit exercise pain confirmation
    const s1NoPain = makeVerifiedLog('spine_thoracic', '2026-12-01', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 5.5, executionQuality: 'clean' },
    });
    const s2NoPain = makeVerifiedLog('spine_thoracic', '2026-12-08', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 5.5, executionQuality: 'clean' },
    });
    const s3NoPain = makeVerifiedLog('spine_thoracic', '2026-12-15', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean' },
    });
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [s1NoPain, s2NoPain, s3NoPain], '2026-12-16').action,
      'maintain_insufficient_data',
      'Jefferson Curl MUST NEVER treat default session painRating=1 as confirmed pain-free'
    );

    // 3 sessions spanning 14 days where ONE older session lacked explicit exercise pain=1 -> still maintain
    const s1Full = makeVerifiedLog('spine_thoracic', '2026-12-01', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 5.5, executionQuality: 'clean', painRating: 1 },
    });
    const s2MissingQuality = makeVerifiedLog('spine_thoracic', '2026-12-08', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 5.5, painRating: 1 },
    });
    const s3Full = makeVerifiedLog('spine_thoracic', '2026-12-15', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 1 },
    });
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [s1Full, s2MissingQuality, s3Full], '2026-12-16').action,
      'maintain'
    );

    // 3 sessions spanning 14 days where ALL 3 have explicit exercise RPE <= 6.5, clean/solid quality, AND exercise pain=1 -> small_progression
    const s2Full = makeVerifiedLog('spine_thoracic', '2026-12-08', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'solid', painRating: 1 },
    });
    const ready = evaluateExerciseProgression('back_jefferson_curl', [s1Full, s2Full, s3Full], '2026-12-16');
    assert.equal(ready.action, 'small_progression');
    assert.equal(ready.isConservativeRule, true);
  });

  it('A10: Legacy historical logs and Firestore sanitizer round-trip remain 100% compatible without fabricating RPE, quality, or pain', () => {
    // 1. Legacy v1 log without performedExercises or exercise feedback
    const legacyV1: WorkoutLog = {
      dateKey: '2026-11-20',
      workoutId: 'legacy_back_2026-11-20',
      title: 'Spine & Hip',
      type: 'back_bulletproof',
      status: 'completed',
      completedAt: '2026-11-20T18:00:00.000Z',
      durationMinutes: 30,
      painRating: 1,
      difficultyFeedback: 'too_easy',
      userNotes: 'Stari zapis',
      completedExerciseIds: ['back_jefferson_curl', 'back_glute_bridge'],
      rpe: 6,
    };

    const legacyExposures = extractVerifiedExerciseExposures(
      'back_jefferson_curl',
      [legacyV1],
      '2026-12-16'
    );
    assert.equal(legacyExposures.length, 1);
    assert.equal(legacyExposures[0].rpe, null, 'Legacy log must NOT fabricate exercise RPE from session log.rpe');
    assert.equal(legacyExposures[0].executionQuality, null);
    assert.equal(legacyExposures[0].exercisePainRating, null);
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [legacyV1], '2026-12-16').action,
      'maintain_insufficient_data'
    );

    // 2. Firestore sanitizer round-trip preserves explicit exercise feedback AND leaves missing fields absent
    const logMixed = makeVerifiedLog('strength_b', '2026-12-14', {
      exerciseFeedback: {
        band_seated_row: { rpe: 7, executionQuality: 'clean', painRating: 1 },
      },
    });
    const sanitized = sanitizeWorkoutLogForFirestore(logMixed, 'uid-test');
    const restored = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(restored.rpe, undefined, 'Undefined session RPE must not be fabricated during Firestore round-trip');
    const rowRec = restored.performedExercises?.find(r => r.exerciseId === 'band_seated_row');
    assert.ok(rowRec);
    assert.equal(rowRec.rpe, 7);
    assert.equal(rowRec.executionQuality, 'clean');
    assert.equal(rowRec.painRating, 1);

    const otherRec = restored.performedExercises?.find(r => r.exerciseId !== 'band_seated_row');
    assert.ok(otherRec);
    assert.equal(otherRec.rpe, undefined);
    assert.equal(otherRec.executionQuality, undefined);
    assert.equal(otherRec.painRating, undefined);

    // 3. Real historical store (if present) evaluates cleanly with zero errors
    const storePath = path.resolve(process.cwd(), 'user-data-store.json');
    if (fs.existsSync(storePath)) {
      const raw = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
      const storeLogs: WorkoutLog[] = raw?.profiles?.joza?.workoutLogs ?? raw?.workoutLogs ?? [];
      assert.ok(Array.isArray(storeLogs));
      const evalStore = evaluateExerciseProgression('back_jefferson_curl', storeLogs, '2026-12-16');
      assert.ok(['maintain_insufficient_data', 'maintain', 'hold_or_regress'].includes(evalStore.action));
    }
  });
});

// ============================================================================
// KOREKCIJA B — Optional Trening D Eligibility (8 Required Tests)
// ============================================================================

describe('Phase 3.1 — Korekcija B: Strict Eligibility for Optional Trening D', () => {
  it('B1: Two confirmed main strength workouts (A, B) in 7d -> Trening D is NOT recommended (nextNaturalSlot === C)', () => {
    const logs = [
      makeVerifiedLog('strength_a', '2026-12-11'),
      makeVerifiedLog('strength_b', '2026-12-13'),
    ];
    const balance = computeTrainingBalance(logs, '2026-12-16', DEFAULT_USER_EQUIPMENT);
    const queue = computeStrengthQueueState(logs, '2026-12-16', balance);
    assert.equal(queue.strengthCompletedCount7d, 2);
    assert.equal(queue.strengthSessions7d, 2);
    assert.equal(queue.nextNaturalSlot, 'C');

    const rec = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logs,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(rec.recommendedWorkoutType, 'strength_d');
    assert.notEqual(rec.recommendedSlot, 'D');
    assert.equal(rec.queueState.nextNaturalSlot, 'C');
  });

  it('B2: Two confirmed main strength workouts (A, B) + two hip_mobility sessions in 7d -> D is STILL NOT recommended (mobility NEVER unlocks D)', () => {
    const logs = [
      makeVerifiedLog('strength_a', '2026-12-10'),
      makeVerifiedLog('hip_mobility', '2026-12-11'),
      makeVerifiedLog('strength_b', '2026-12-12'),
      makeVerifiedLog('hip_mobility', '2026-12-14'),
    ];

    // Confirm Training Balance Engine itself remains untouched (hip_mobility still contributes partial strength credit there)
    const balance = computeTrainingBalance(logs, '2026-12-16', DEFAULT_USER_EQUIPMENT);
    assert.ok(
      balance.domains.strength_muscular.sessions7d >= 2,
      'Training Balance Engine continues its normal domain accounting untouched'
    );

    // Rolling Queue MUST ignore mobility credit for strength count and D eligibility!
    const queue = computeStrengthQueueState(logs, '2026-12-16', balance);
    assert.equal(queue.strengthCompletedCount7d, 2);
    assert.equal(queue.strengthSessions7d, 2);
    assert.equal(queue.lastCompletedSlot, 'B');
    assert.equal(queue.nextNaturalSlot, 'C');

    const rec = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logs,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(
      rec.recommendedWorkoutType,
      'strength_d',
      'Hip Mobility sessions MUST NEVER unlock optional Trening D'
    );
    assert.notEqual(rec.recommendedSlot, 'D');
    assert.equal(rec.queueState.nextNaturalSlot, 'C');
  });

  it('B3: Two confirmed main strength workouts (A, B) + two spine_thoracic sessions in 7d -> D is STILL NOT recommended', () => {
    const logs = [
      makeVerifiedLog('strength_a', '2026-12-10'),
      makeVerifiedLog('spine_thoracic', '2026-12-11'),
      makeVerifiedLog('strength_b', '2026-12-12'),
      makeVerifiedLog('spine_thoracic', '2026-12-14'),
    ];

    const balance = computeTrainingBalance(logs, '2026-12-16', DEFAULT_USER_EQUIPMENT);
    const queue = computeStrengthQueueState(logs, '2026-12-16', balance);
    assert.equal(queue.strengthCompletedCount7d, 2);
    assert.equal(queue.strengthSessions7d, 2);
    assert.equal(queue.nextNaturalSlot, 'C');

    const rec = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logs,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(
      rec.recommendedWorkoutType,
      'strength_d',
      'Spine & Thoracic sessions MUST NEVER unlock optional Trening D'
    );
    assert.notEqual(rec.recommendedSlot, 'D');
    assert.equal(rec.queueState.nextNaturalSlot, 'C');
  });

  it('B4: Three confirmed main strength workouts (A, B, C) in 7d -> optional Trening D becomes eligible with zero debt', () => {
    const logs = [
      makeVerifiedLog('strength_a', '2026-12-10'),
      makeVerifiedLog('strength_b', '2026-12-12'),
      makeVerifiedLog('strength_c', '2026-12-14'),
    ];
    const balance = computeTrainingBalance(logs, '2026-12-16', DEFAULT_USER_EQUIPMENT);
    const queue = computeStrengthQueueState(logs, '2026-12-16', balance);
    assert.equal(queue.strengthCompletedCount7d, 3);
    assert.equal(queue.strengthSessions7d, 3);
    assert.equal(queue.nextNaturalSlot, 'D');
    assert.equal(queue.hasTrainingDebt, false);

    // When cardio is also covered alongside 3 verified main strength sessions (A, B, C),
    // optional Trening D surfaces cleanly as the top recommendation with zero debt
    const logsWithCardio = [
      ...logs,
      makeVerifiedLog('walking_challenge', '2026-12-11'),
      makeVerifiedLog('tabata', '2026-12-13'),
    ];
    const rec = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logsWithCardio,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.equal(rec.queueState.nextNaturalSlot, 'D');
    assert.equal(rec.recommendedSlot, 'D');
    assert.equal(rec.recommendedWorkoutType, 'strength_d');
    assert.equal(rec.queueState.hasTrainingDebt, false);
  });

  it('B5: Micro strength workouts NEVER increment the main strength count for Trening D', () => {
    const logs = [
      makeVerifiedLog('strength_a', '2026-12-10', { modeUsed: 'standard' }),
      makeVerifiedLog('strength_b', '2026-12-12', { modeUsed: 'standard' }),
      makeVerifiedLog('strength_c', '2026-12-13', { modeUsed: 'micro' }),
      makeVerifiedLog('strength_a', '2026-12-14', { modeUsed: 'micro' }),
    ];

    const balance = computeTrainingBalance(logs, '2026-12-16', DEFAULT_USER_EQUIPMENT);
    const queue = computeStrengthQueueState(logs, '2026-12-16', balance);
    assert.equal(queue.strengthCompletedCount7d, 2);
    assert.equal(queue.lastCompletedSlot, 'B');
    assert.equal(queue.nextNaturalSlot, 'C');

    const rec = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logs,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(rec.recommendedWorkoutType, 'strength_d');
  });

  it('B6: Cardio and walks (walking_challenge, running, tabata) NEVER increment the main strength count for Trening D', () => {
    const logs = [
      makeVerifiedLog('strength_a', '2026-12-10'),
      makeVerifiedLog('strength_b', '2026-12-12'),
      makeVerifiedLog('walking_challenge', '2026-12-13'),
      makeVerifiedLog('running', '2026-12-14'),
      makeVerifiedLog('tabata', '2026-12-15'),
    ];

    const balance = computeTrainingBalance(logs, '2026-12-16', DEFAULT_USER_EQUIPMENT);
    const queue = computeStrengthQueueState(logs, '2026-12-16', balance);
    assert.equal(queue.strengthCompletedCount7d, 2);
    assert.equal(queue.lastCompletedSlot, 'B');
    assert.equal(queue.nextNaturalSlot, 'C');

    const rec = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logs,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(rec.recommendedWorkoutType, 'strength_d');
  });

  it('B7: Unconfirmed (0 ticked) and insufficient (1-exercise partial) sessions NEVER increment the count for Trening D', () => {
    const tplC = getTemplate('strength_c', '2026-12-13');
    const unconfirmedC = makeVerifiedLog('strength_c', '2026-12-13', {
      subsetIds: [],
      sessionConfirmedWithoutExerciseTracking: true,
    });
    const singleExC = makeVerifiedLog('strength_c', '2026-12-14', {
      subsetIds: [tplC.exercises[0].id],
    });
    const unconfirmedNoFlagC = makeVerifiedLog('strength_c', '2026-12-15', {
      subsetIds: [],
      sessionConfirmedWithoutExerciseTracking: false,
    });

    const logs = [
      makeVerifiedLog('strength_a', '2026-12-10'),
      makeVerifiedLog('strength_b', '2026-12-12'),
      unconfirmedC,
      singleExC,
      unconfirmedNoFlagC,
    ];

    const balance = computeTrainingBalance(logs, '2026-12-16', DEFAULT_USER_EQUIPMENT);
    const queue = computeStrengthQueueState(logs, '2026-12-16', balance);
    assert.equal(queue.strengthCompletedCount7d, 2);
    assert.equal(queue.lastCompletedSlot, 'B');
    assert.equal(queue.nextNaturalSlot, 'C');

    const rec = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logs,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(rec.recommendedWorkoutType, 'strength_d');
  });

  it('B8: After completing Trening D, next natural slot ALWAYS resumes the oldest neglected slot in A/B/C and NEVER repeats D', () => {
    // Scenario 1: A (day -6), B (day -4), C (day -2), D (day -1) -> oldest in A/B/C is A
    const logsCase1 = [
      makeVerifiedLog('strength_a', '2026-12-10'),
      makeVerifiedLog('strength_b', '2026-12-12'),
      makeVerifiedLog('strength_c', '2026-12-14'),
      makeVerifiedLog('strength_d', '2026-12-15'),
    ];
    const q1 = computeStrengthQueueState(logsCase1, '2026-12-16');
    assert.equal(q1.lastCompletedSlot, 'D');
    assert.equal(q1.strengthCompletedCount7d, 3, 'D itself must not inflate A/B/C core count beyond 3');
    assert.equal(q1.nextNaturalSlot, 'A', 'After D, nextNaturalSlot must resume oldest core slot (A), NOT D');

    const rec1 = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logsCase1,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(rec1.recommendedWorkoutType, 'strength_d');
    assert.equal(rec1.queueState.nextNaturalSlot, 'A');

    // Scenario 2: C (day -6), A (day -4), B (day -2), D (day -1) -> oldest in A/B/C is C
    const logsCase2 = [
      makeVerifiedLog('strength_c', '2026-12-10'),
      makeVerifiedLog('strength_a', '2026-12-12'),
      makeVerifiedLog('strength_b', '2026-12-14'),
      makeVerifiedLog('strength_d', '2026-12-15'),
    ];
    const q2 = computeStrengthQueueState(logsCase2, '2026-12-16');
    assert.equal(q2.lastCompletedSlot, 'D');
    assert.equal(q2.nextNaturalSlot, 'C', 'After D, nextNaturalSlot must resume oldest core slot (C)');

    const rec2 = computeAdaptiveRecommendation({
      dateKey: '2026-12-16',
      progression: defaultProgression,
      workoutLogs: logsCase2,
      readinessLevel: 'green',
      preferredMode: 'standard',
    });
    assert.notEqual(rec2.recommendedWorkoutType, 'strength_d');
    assert.equal(rec2.queueState.nextNaturalSlot, 'C');
  });
});

// ============================================================================
// KOREKCIJA 3.1.1 — Strict Pain-Free Confirmation (exercisePainRating === 1)
// ============================================================================

describe('Phase 3.1.1 — Strict Pain-Free Confirmation for Positive Progression', () => {
  it('3.1.1-1: Explicit exercisePainRating === 1 with all other required signals enables small_progression', () => {
    const logPainFree = makeVerifiedLog('strength_b', '2026-12-14', {
      sessionPainRating: 1,
      difficulty: 'just_right',
      allExerciseFeedback: {
        rpe: 7,
        executionQuality: 'clean',
        painRating: 1,
      },
    });

    const evalRes = evaluateExerciseProgression('band_seated_row', [logPainFree], '2026-12-16');
    assert.equal(evalRes.action, 'small_progression');
    assert.equal(evalRes.lastPainRating, 1);
  });

  it('3.1.1-2 & 3.1.1-3: Explicit exercisePainRating === 2 NEVER enables small_progression and returns maintain with mild-pain explanation', () => {
    const logMildPain = makeVerifiedLog('strength_b', '2026-12-14', {
      sessionPainRating: 1,
      difficulty: 'too_easy',
      allExerciseFeedback: {
        rpe: 6,
        executionQuality: 'clean',
        painRating: 2,
      },
    });

    const evalRes = evaluateExerciseProgression('band_seated_row', [logMildPain], '2026-12-16');
    assert.notEqual(evalRes.action, 'small_progression');
    assert.equal(evalRes.action, 'maintain');
    assert.equal(evalRes.lastPainRating, 2);
    assert.match(evalRes.reasonHr, /blaga bol/i);
  });

  it('3.1.1-4: Explicit exercisePainRating >= 3 returns hold_or_regress', () => {
    for (const painVal of [3, 4, 5]) {
      const logPain = makeVerifiedLog('strength_a', '2026-12-14', {
        sessionPainRating: 1,
        difficulty: 'just_right',
        allExerciseFeedback: {
          rpe: 6,
          executionQuality: 'clean',
          painRating: painVal,
        },
      });
      const evalRes = evaluateExerciseProgression(
        'legs_tempo_box_squat',
        [logPain],
        '2026-12-16'
      );
      assert.equal(
        evalRes.action,
        'hold_or_regress',
        `exercisePainRating=${painVal} must return hold_or_regress`
      );
    }
  });

  it('3.1.1-5: Jefferson Curl still requires >= 3 qualifying pain-free (1/5) sessions spanning >= 14 days', () => {
    const s1 = makeVerifiedLog('spine_thoracic', '2026-12-01', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 5.5, executionQuality: 'clean', painRating: 1 },
    });
    const s2 = makeVerifiedLog('spine_thoracic', '2026-12-08', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'solid', painRating: 1 },
    });
    const s3Short = makeVerifiedLog('spine_thoracic', '2026-12-12', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 1 },
    });
    const s3Span14 = makeVerifiedLog('spine_thoracic', '2026-12-15', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 1 },
    });
    const s3MildPain = makeVerifiedLog('spine_thoracic', '2026-12-15', {
      sessionPainRating: 1,
      allExerciseFeedback: { rpe: 6, executionQuality: 'clean', painRating: 2 },
    });

    // Only 2 sessions -> maintain
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [s1, s2], '2026-12-16').action,
      'maintain'
    );
    // 3 sessions but only 11 days span (< 14 days) -> maintain
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [s1, s2, s3Short], '2026-12-16').action,
      'maintain'
    );
    // Latest session with mild pain (2/5) -> conservative hold_or_regress for Jefferson Curl
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [s1, s2, s3MildPain], '2026-12-16').action,
      'hold_or_regress'
    );
    // 3 qualifying pain-free sessions spanning >= 14 days -> small_progression
    assert.equal(
      evaluateExerciseProgression('back_jefferson_curl', [s1, s2, s3Span14], '2026-12-16').action,
      'small_progression'
    );
  });
  it('C3: ponovljena obrada istog kanonskog WorkoutLog identiteta ne mijenja brojač, streak ni globalnu progresiju', () => {
    const log = makeVerifiedLog('strength_b', '2026-12-15', {
      modeUsed: 'standard',
      sessionPainRating: 1,
      difficulty: 'just_right',
    });
    const identifiedLog: WorkoutLog = {
      ...log,
      sessionId: 'session_c3_idempotency_1',
    };
    const identity = getCanonicalWorkoutLogIdentity(identifiedLog);
    const once = processWorkoutCompletion(
      identifiedLog.type,
      identifiedLog.workoutId,
      identifiedLog.difficultyFeedback,
      identifiedLog.painRating,
      defaultProgression,
      [identifiedLog],
      'standard',
      identifiedLog.completedExerciseIds,
      identifiedLog.dateKey,
      identifiedLog.metrics,
      identity
    );
    const twice = processWorkoutCompletion(
      identifiedLog.type,
      identifiedLog.workoutId,
      identifiedLog.difficultyFeedback,
      identifiedLog.painRating,
      once.updatedProgression,
      [identifiedLog],
      'standard',
      identifiedLog.completedExerciseIds,
      identifiedLog.dateKey,
      identifiedLog.metrics,
      identity
    );
    assert.equal(twice.updatedProgression.totalWorkoutsCompleted, once.updatedProgression.totalWorkoutsCompleted);
    assert.equal(twice.updatedProgression.calisthenicsLevel, once.updatedProgression.calisthenicsLevel);
    assert.equal(twice.updatedProgression.currentStreak, once.updatedProgression.currentStreak);
  });

  it('C3: dvije stvarne sesije istog tipa i dana imaju neovisan identitet i obje se računaju', () => {
    const first = makeVerifiedLog('strength_b', '2026-12-15', {
      modeUsed: 'standard',
      sessionPainRating: 1,
      difficulty: 'just_right',
    });
    const second: WorkoutLog = {
      ...first,
      sessionId: 'session_c3_idempotency_2',
      completedAt: '2026-12-15T12:00:00.000Z',
    };
    const firstIdentity = getCanonicalWorkoutLogIdentity(first);
    const secondIdentity = getCanonicalWorkoutLogIdentity(second);
    assert.notEqual(firstIdentity, secondIdentity);
    const once = processWorkoutCompletion(
      first.type, first.workoutId, first.difficultyFeedback, first.painRating,
      defaultProgression, [first], 'standard', first.completedExerciseIds,
      first.dateKey, first.metrics, firstIdentity
    );
    const two = processWorkoutCompletion(
      second.type, second.workoutId, second.difficultyFeedback, second.painRating,
      once.updatedProgression, [first, second], 'standard', second.completedExerciseIds,
      second.dateKey, second.metrics, secondIdentity
    );
    assert.equal(
      two.updatedProgression.totalWorkoutsCompleted,
      once.updatedProgression.totalWorkoutsCompleted + 1
    );
  });

});

