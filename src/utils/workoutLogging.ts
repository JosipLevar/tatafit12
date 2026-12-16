import {
  DailyWorkout,
  ExerciseItem,
  PerformedExerciseRecord,
  ReplacedExerciseLogEntry,
  TataWorkoutMode,
  WorkoutLog,
  WorkoutMetrics,
} from '../types/workout';
import { getExerciseMetadata } from '../data/exerciseCatalog';
import { transformExerciseForMode } from './exerciseTarget';
import type { TodayState } from './storage';

export function getFullBonusExerciseId(dateKey: string): string {
  return `full_bonus_${dateKey}`;
}

/**
 * Computes the effective list of exercises displayed/executable for a workout under the chosen mode,
 * matching DailyWorkoutCard's rendering logic (microExercises for Micro mode, transformed exercises
 * for Standard/Full, plus the Full-mode 2-minute decompression bonus when applicable).
 */
export function getEffectiveWorkoutExercises(
  workout: DailyWorkout,
  mode: TataWorkoutMode,
  isVolumeReduced: boolean
): ExerciseItem[] {
  const baseList: ExerciseItem[] =
    mode === 'micro' && workout.microExercises && workout.microExercises.length > 0
      ? workout.microExercises
      : workout.exercises.map(ex =>
          transformExerciseForMode(ex, mode, isVolumeReduced, workout.type)
        );

  const shouldIncludeFullBonus =
    mode === 'full' &&
    workout.type !== 'recovery_choice' &&
    workout.type !== 'walking_challenge' &&
    workout.type !== 'benchmark';

  if (shouldIncludeFullBonus && workout.dateKey) {
    const bonusId = getFullBonusExerciseId(workout.dateKey);
    if (!baseList.some(e => e.id === bonusId)) {
      return [
        ...baseList,
        {
          id: bonusId,
          name: 'Full Bonus: 2-minutna dekompresija kralježnice & disanje',
          croatianName: 'Bonus za kraj: opuštanje živčanog sustava i kralježnice (2 min)',
          sets: 1,
          reps: '2 minute (120s)',
          targetCount: 120,
          isTimed: true,
          durationSeconds: 120,
          tempo: 'Polagani duboki izdisaji na nos',
          restSeconds: 0,
          description: 'Lezi na leđa s nogama na kauču pod 90° i diši duboko u trbuh 2 minute.',
          backFriendlyTip: 'Smiruje živčani sustav i rasterećuje donji dio leđa nakon pojačanog Full treninga.',
          targetMuscles: ['Kralježnica', 'Živčani sustav'],
        },
      ];
    }
  }

  return baseList;
}

/**
 * Returns the complete set of valid exercise IDs belonging to the active workout
 * (across active exercises, micro exercises, sections, replacement targets, and full bonus).
 */
export function getValidExerciseIdsForWorkout(
  workout: DailyWorkout,
  mode: TataWorkoutMode,
  isVolumeReduced: boolean,
  exerciseReplacements?: Record<string, ExerciseItem>
): Set<string> {
  const valid = new Set<string>();
  const effective = getEffectiveWorkoutExercises(workout, mode, isVolumeReduced);
  effective.forEach(e => valid.add(e.id));
  workout.exercises.forEach(e => valid.add(e.id));
  workout.microExercises?.forEach(e => valid.add(e.id));
  workout.sections?.forEach(sec => sec.exercises.forEach(e => valid.add(e.id)));
  if (workout.dateKey) {
    valid.add(getFullBonusExerciseId(workout.dateKey));
  }
  if (exerciseReplacements) {
    Object.values(exerciseReplacements).forEach(rep => {
      if (rep?.id) valid.add(rep.id);
    });
  }
  return valid;
}

/**
 * Ensures TodayState is strictly bound to the currently active workoutId and strips any stale
 * exercise IDs (e.g. upper-body IDs left over from a previous workout before a workout switch,
 * retroactive log shift, readiness change, or midnight transition — preventing the 25.11.2026 bug).
 */
export function scopeTodayStateToWorkout(
  todayState: TodayState,
  activeWorkout: DailyWorkout,
  mode: TataWorkoutMode,
  isVolumeReduced: boolean
): {
  scopedState: TodayState;
  didStripStaleIds: boolean;
  strippedIds: string[];
} {
  const validIds = getValidExerciseIdsForWorkout(
    activeWorkout,
    mode,
    isVolumeReduced,
    todayState.exerciseReplacements
  );

  const isDifferentWorkout =
    Boolean(todayState.workoutId) && todayState.workoutId !== activeWorkout.id;

  const currentCompleted = Array.isArray(todayState.completedExerciseIds)
    ? todayState.completedExerciseIds
    : [];
  const currentSkipped = Array.isArray(todayState.skippedExerciseIds)
    ? todayState.skippedExerciseIds
    : [];
  const currentReps = todayState.exerciseReps || {};

  const strippedIds: string[] = [];

  let nextCompleted: string[];
  let nextSkipped: string[];
  let nextReps: Record<string, number>;

  if (isDifferentWorkout) {
    // Workout explicitly switched on the same date -> reset stale exercise progress cleanly
    strippedIds.push(...currentCompleted, ...currentSkipped);
    nextCompleted = [];
    nextSkipped = [];
    nextReps = {};
  } else {
    nextCompleted = currentCompleted.filter(id => {
      const ok = validIds.has(id);
      if (!ok) strippedIds.push(id);
      return ok;
    });
    nextSkipped = currentSkipped.filter(id => {
      const ok = validIds.has(id) && !nextCompleted.includes(id);
      if (!ok && !nextCompleted.includes(id)) strippedIds.push(id);
      return ok;
    });
    nextReps = {};
    for (const [k, v] of Object.entries(currentReps)) {
      if (validIds.has(k)) {
        nextReps[k] = v;
      }
    }
  }

  const uniqueStripped = Array.from(new Set(strippedIds));
  const needsWorkoutIdBind = todayState.workoutId !== activeWorkout.id;
  const didStripStaleIds =
    uniqueStripped.length > 0 ||
    nextCompleted.length !== currentCompleted.length ||
    nextSkipped.length !== currentSkipped.length ||
    Object.keys(nextReps).length !== Object.keys(currentReps).length;

  if (!didStripStaleIds && !needsWorkoutIdBind) {
    return {
      scopedState: todayState,
      didStripStaleIds: false,
      strippedIds: [],
    };
  }

  return {
    scopedState: {
      ...todayState,
      workoutId: activeWorkout.id,
      completedExerciseIds: nextCompleted,
      skippedExerciseIds: nextSkipped,
      exerciseReps: nextReps,
      ...(isDifferentWorkout ? { warmupCompleted: false } : {}),
    },
    didStripStaleIds,
    strippedIds: uniqueStripped,
  };
}

export interface ReliableLogExtras {
  rpe?: number;
  actualDurationMinutes?: number;
  challengeRepsCompleted?: number;
  metrics?: WorkoutMetrics;
}

export interface BuildReliableWorkoutLogParams {
  dateKey: string;
  plannedWorkout: DailyWorkout;
  activeWorkout: DailyWorkout;
  modeUsed: TataWorkoutMode;
  isVolumeReduced: boolean;
  isRetroactiveDate: boolean;
  todayState: TodayState;
  exerciseReplacements?: Record<string, ExerciseItem>;
  difficulty: 'too_easy' | 'just_right' | 'too_hard';
  painRating: number;
  userNotes: string;
  durationMinutes: number;
  extras?: ReliableLogExtras;
  existingCompletedLog?: WorkoutLog;
}

/**
 * Builds a reliable schemaVersion 2 WorkoutLog that cleanly separates:
 * - Planned workout (plannedWorkoutId, plannedTitle, plannedType, plannedExerciseIds)
 * - Actual performed workout (completedExerciseIds, skippedExerciseIds, performedExercises, replacedExercises)
 *
 * Guarantees that foreign/stale exercise IDs from another workout can NEVER enter the log.
 */
export function buildReliableWorkoutLog(params: BuildReliableWorkoutLogParams): WorkoutLog {
  const {
    dateKey,
    plannedWorkout,
    activeWorkout,
    modeUsed,
    isVolumeReduced,
    isRetroactiveDate,
    todayState,
    exerciseReplacements = {},
    difficulty,
    painRating,
    userNotes,
    durationMinutes,
    extras,
    existingCompletedLog,
  } = params;

  const isUpdatingExistingCompleted = Boolean(existingCompletedLog);

  // If updating notes/metrics/pain on an already-completed historical or today log, preserve its recorded exercise execution intact
  if (isUpdatingExistingCompleted && existingCompletedLog) {
    return {
      ...existingCompletedLog,
      durationMinutes,
      painRating,
      difficultyFeedback: difficulty,
      userNotes,
      ...(extras?.rpe !== undefined ? { rpe: extras.rpe } : {}),
      ...(extras?.challengeRepsCompleted !== undefined
        ? { challengeRepsCompleted: extras.challengeRepsCompleted }
        : {}),
      ...(extras?.metrics ? { metrics: extras.metrics } : {}),
    };
  }

  const plannedExercises = getEffectiveWorkoutExercises(plannedWorkout, modeUsed, isVolumeReduced);
  const activeExercises = getEffectiveWorkoutExercises(activeWorkout, modeUsed, isVolumeReduced);

  const plannedExerciseIds = plannedExercises.map(e => e.id);
  const activeExerciseIds = new Set(activeExercises.map(e => e.id));

  // Reverse map: replacementExercise.id -> original planned exercise
  const replacementByNewId = new Map<string, ExerciseItem>();
  const replacedExercises: ReplacedExerciseLogEntry[] = [];

  for (const plannedEx of plannedExercises) {
    const rep = exerciseReplacements[plannedEx.id];
    if (rep && rep.id !== plannedEx.id) {
      replacementByNewId.set(rep.id, plannedEx);
      replacedExercises.push({
        originalExerciseId: plannedEx.id,
        originalExerciseName: plannedEx.name,
        replacementExerciseId: rep.id,
        replacementExerciseName: rep.name,
      });
    }
  }

  // Strictly scope todayState IDs to activeWorkout ONLY (blocks 25.11.2026 stale ID leak!)
  const isTodayStateForSameWorkout =
    !isRetroactiveDate &&
    todayState.dateKey === dateKey &&
    (!todayState.workoutId || todayState.workoutId === activeWorkout.id);

  const validTickedIds = isTodayStateForSameWorkout
    ? Array.from(
        new Set(
          (todayState.completedExerciseIds || []).filter(id => activeExerciseIds.has(id))
        )
      )
    : [];

  const validExplicitSkippedIds = isTodayStateForSameWorkout
    ? Array.from(
        new Set(
          (todayState.skippedExerciseIds || []).filter(
            id => activeExerciseIds.has(id) && !validTickedIds.includes(id)
          )
        )
      )
    : [];

  const explicitlySkippedSet = new Set(validExplicitSkippedIds);
  const tickedSet = new Set(validTickedIds);

  // Determine actual completed vs skipped exercises:
  // - If user ticked >= 1 valid exercise in today's session, honor their exact ticks (unticked -> skipped).
  // - If retroactive log or user clicked "Završi trening" directly without ticking individual boxes,
  //   count all active exercises except any explicitly skipped ones as completed.
  const hasExplicitSessionTicks = validTickedIds.length > 0;

  const completedIds: string[] = [];
  const skippedIds: string[] = [];
  const performedExercises: PerformedExerciseRecord[] = [];

  for (const ex of activeExercises) {
    const wasExplicitlySkipped = explicitlySkippedSet.has(ex.id);
    const isCompleted = hasExplicitSessionTicks
      ? tickedSet.has(ex.id)
      : !wasExplicitlySkipped;

    const status: 'completed' | 'skipped' = isCompleted ? 'completed' : 'skipped';
    if (isCompleted) {
      completedIds.push(ex.id);
    } else {
      skippedIds.push(ex.id);
    }

    const originalPlanned = replacementByNewId.get(ex.id);
    const meta = getExerciseMetadata(ex);
    const actualCount =
      isTodayStateForSameWorkout && typeof todayState.exerciseReps?.[ex.id] === 'number'
        ? todayState.exerciseReps[ex.id]
        : undefined;

    performedExercises.push({
      exerciseId: ex.id,
      ...(originalPlanned ? { originalExerciseId: originalPlanned.id } : {}),
      name: ex.name,
      status,
      plannedSets: ex.sets,
      plannedReps: ex.reps,
      ...(actualCount !== undefined && actualCount > 0 ? { actualCount } : {}),
      ...(ex.isTimed ? { isTimed: true } : {}),
      ...(originalPlanned ? { wasReplaced: true } : {}),
      activityType: meta.activityType,
      primaryCategory: meta.primaryCategory,
    });
  }

  return {
    schemaVersion: 2,
    dateKey,
    workoutId: activeWorkout.id,
    title: activeWorkout.title,
    type: activeWorkout.type,
    status: 'completed',
    completedAt: new Date().toISOString(),
    durationMinutes,
    painRating,
    difficultyFeedback: difficulty,
    userNotes,
    completedExerciseIds: completedIds,
    modeUsed,
    plannedWorkoutId: plannedWorkout.id,
    plannedTitle: plannedWorkout.title,
    plannedType: plannedWorkout.type,
    plannedExerciseIds,
    performedExercises,
    ...(replacedExercises.length > 0 ? { replacedExercises } : {}),
    ...(skippedIds.length > 0 ? { skippedExerciseIds: skippedIds } : {}),
    ...(extras?.rpe !== undefined ? { rpe: extras.rpe } : {}),
    ...(extras?.challengeRepsCompleted !== undefined
      ? { challengeRepsCompleted: extras.challengeRepsCompleted }
      : {}),
    ...(extras?.metrics ? { metrics: extras.metrics } : {}),
  };
}

/**
 * Non-destructive backward-compatible reader for legacy logs (pre-Phase 1).
 * Never mutates stored records; synthesizes safe fallback planned/performed fields in memory
 * so future Balance Engine & analytics code can treat legacy and v2 logs uniformly.
 */
export function normalizeWorkoutLog(log: WorkoutLog): WorkoutLog {
  const completedIds = Array.isArray(log.completedExerciseIds) ? log.completedExerciseIds : [];
  if (log.schemaVersion === 2 && Array.isArray(log.performedExercises)) {
    return log;
  }

  return {
    ...log,
    plannedWorkoutId: log.plannedWorkoutId || log.workoutId,
    plannedTitle: log.plannedTitle || log.title,
    plannedType: log.plannedType || log.type,
    plannedExerciseIds: log.plannedExerciseIds || completedIds,
    performedExercises:
      log.performedExercises ||
      completedIds.map(id => {
        const meta = getExerciseMetadata(id);
        return {
          exerciseId: id,
          name: id,
          status: 'completed' as const,
          activityType: meta.activityType,
          primaryCategory: meta.primaryCategory,
        };
      }),
    replacedExercises: log.replacedExercises || [],
    skippedExerciseIds: log.skippedExerciseIds || [],
  };
}

/**
 * Safe TodayState merge across local and server/cloud sources.
 * Prevents the cross-device stale ID leak where two different workouts on the same dateKey
 * had their completedExerciseIds blindly Set-unioned together.
 */
export function mergeTodayStatesSafely(
  localToday: TodayState,
  remoteToday: Partial<TodayState> | null | undefined,
  currentZagrebDate: string,
  preferRemoteOnConflict = false
): TodayState {
  if (!remoteToday || remoteToday.dateKey !== currentZagrebDate) {
    return {
      ...localToday,
      skippedExerciseIds: localToday.skippedExerciseIds || [],
      workoutId: localToday.workoutId ?? null,
    };
  }

  const localWid = localToday.workoutId || null;
  const remoteWid = remoteToday.workoutId || null;
  const localSwap = localToday.customWorkoutSwap || null;
  const remoteSwap = remoteToday.customWorkoutSwap || null;
  const localAiId = localToday.customAiWorkout?.id || null;
  const remoteAiId = remoteToday.customAiWorkout?.id || null;

  // Two states are compatible for exercise-level union ONLY if they represent the same workout
  const workoutIdsConflict = Boolean(localWid && remoteWid && localWid !== remoteWid);
  const customSwapConflict = Boolean(
    (localSwap && remoteSwap && localSwap !== remoteSwap) ||
      (localAiId && remoteAiId && localAiId !== remoteAiId) ||
      (Boolean(localAiId) !== Boolean(remoteAiId) && (localToday.completedExerciseIds.length > 0 || (remoteToday.completedExerciseIds?.length || 0) > 0))
  );

  if (workoutIdsConflict || customSwapConflict) {
    if (preferRemoteOnConflict) {
      return {
        dateKey: currentZagrebDate,
        workoutId: remoteWid,
        completedExerciseIds: Array.from(new Set(remoteToday.completedExerciseIds || [])),
        skippedExerciseIds: Array.from(new Set(remoteToday.skippedExerciseIds || [])),
        exerciseReps: { ...(remoteToday.exerciseReps || {}) },
        exerciseReplacements: { ...(remoteToday.exerciseReplacements || {}) },
        customWorkoutSwap: remoteSwap,
        customAiWorkout: remoteToday.customAiWorkout || null,
        warmupCompleted: Boolean(remoteToday.warmupCompleted),
      };
    }
    return {
      ...localToday,
      dateKey: currentZagrebDate,
      workoutId: localWid,
      skippedExerciseIds: localToday.skippedExerciseIds || [],
    };
  }

  const mergedCompleted = Array.from(
    new Set([
      ...(localToday.completedExerciseIds || []),
      ...(remoteToday.completedExerciseIds || []),
    ])
  );
  const completedSet = new Set(mergedCompleted);
  const mergedSkipped = Array.from(
    new Set([
      ...(localToday.skippedExerciseIds || []),
      ...(remoteToday.skippedExerciseIds || []),
    ])
  ).filter(id => !completedSet.has(id));

  return {
    dateKey: currentZagrebDate,
    workoutId: localWid || remoteWid || null,
    completedExerciseIds: mergedCompleted,
    skippedExerciseIds: mergedSkipped,
    exerciseReps: preferRemoteOnConflict
      ? { ...(localToday.exerciseReps || {}), ...(remoteToday.exerciseReps || {}) }
      : { ...(remoteToday.exerciseReps || {}), ...(localToday.exerciseReps || {}) },
    exerciseReplacements: preferRemoteOnConflict
      ? { ...(localToday.exerciseReplacements || {}), ...(remoteToday.exerciseReplacements || {}) }
      : { ...(remoteToday.exerciseReplacements || {}), ...(localToday.exerciseReplacements || {}) },
    customWorkoutSwap: localSwap || remoteSwap || null,
    customAiWorkout: localToday.customAiWorkout || remoteToday.customAiWorkout || null,
    warmupCompleted: Boolean(localToday.warmupCompleted || remoteToday.warmupCompleted),
  };
}
