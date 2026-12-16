import {
  DailyWorkout,
  ExerciseExecutionFeedback,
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
  sessionConfirmedWithoutExerciseTracking?: boolean;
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
  /**
   * Optional explicit map of user-entered completed sets per exercise ID.
   * When omitted for an exercise, `completedSets` is intentionally left undefined
   * (NEVER fabricated from planned `ex.sets`).
   */
  exerciseCompletedSets?: Record<string, number>;
  /**
   * Optional per-exercise execution feedback explicitly entered by the user
   * (per-exercise RPE, execution quality, and confirmed exercise pain rating).
   * Values are attached ONLY to confirmed `'completed'` exercises and are NEVER
   * copied or inferred from global session `extras.rpe` or session `painRating`.
   */
  exerciseFeedback?: Record<string, ExerciseExecutionFeedback>;
  /**
   * Optional explicit flag when user confirms the session as a whole (e.g. retroactive calendar entry
   * or explicit "Potvrdi cijelu sesiju" action) without tracking individual exercises.
   * Even when true, NO unticked exercise is EVER fabricated as 'completed'.
   */
  sessionConfirmedWithoutExerciseTracking?: boolean;
  /**
   * Optional flag (default `false`) used by Tata Mode interrupted micro-sessions:
   * when `true` and >=1 exercise is confirmed, unticked exercises that were NOT explicitly
   * skipped remain `'unconfirmed'` instead of being auto-converted to `'skipped'`.
   * Preserves 100% existing behavior for all callers when omitted or `false`.
   */
  preserveUnconfirmedOnPartial?: boolean;
}

export interface WorkoutLogExecutionSummary {
  completeness:
    | 'all_exercises_confirmed'
    | 'partial_exercises_confirmed'
    | 'session_confirmed_without_exercise_details'
    | 'no_confirmed_exercises'
    | 'legacy_unstructured';
  /** True when the user explicitly confirmed the session as a whole (or confirmed every exercise). */
  isSessionExplicitlyConfirmed: boolean;
  confirmedCount: number;
  skippedCount: number;
  unconfirmedCount: number;
  replacedCount: number;
  hasReplacements: boolean;
}

/**
 * Classifies how reliably individual exercises were recorded in a WorkoutLog.
 * Cleanly separates:
 * 1) all exercises explicitly confirmed (`all_exercises_confirmed`),
 * 2) partial exercises confirmed (`partial_exercises_confirmed`),
 * 3) session explicitly confirmed without per-exercise details, or verified cardio metrics
 *    (`session_confirmed_without_exercise_details`),
 * 4) session finished without explicit session confirmation and with zero confirmed exercises
 *    (`no_confirmed_exercises`),
 * 5) legacy pre-v2 log without structured `performedExercises` (`legacy_unstructured`).
 */
export function classifyWorkoutLogExecution(log: WorkoutLog): WorkoutLogExecutionSummary {
  const explicitReplacedEntries = Array.isArray(log.replacedExercises)
    ? log.replacedExercises.length
    : 0;
  const isWholeSessionConfirmed = log.sessionConfirmedWithoutExerciseTracking === true;

  if (!Array.isArray(log.performedExercises)) {
    const legacyCompletedCount = Array.isArray(log.completedExerciseIds)
      ? log.completedExerciseIds.length
      : 0;
    return {
      completeness: 'legacy_unstructured',
      isSessionExplicitlyConfirmed: isWholeSessionConfirmed,
      confirmedCount: legacyCompletedCount,
      skippedCount: Array.isArray(log.skippedExerciseIds) ? log.skippedExerciseIds.length : 0,
      unconfirmedCount: 0,
      replacedCount: explicitReplacedEntries,
      hasReplacements: explicitReplacedEntries > 0,
    };
  }

  let confirmedCount = 0;
  let skippedCount = 0;
  let unconfirmedCount = 0;
  let replacedStatusCount = 0;
  let hasReplacedRow = explicitReplacedEntries > 0;

  for (const row of log.performedExercises) {
    if (row.wasReplaced || row.status === 'replaced') hasReplacedRow = true;
    if (row.status === 'completed') confirmedCount += 1;
    else if (row.status === 'skipped') skippedCount += 1;
    else if (row.status === 'unconfirmed') unconfirmedCount += 1;
    else if (row.status === 'replaced') replacedStatusCount += 1;
  }

  const replacedCount = Math.max(explicitReplacedEntries, replacedStatusCount);
  const actionableRows = log.performedExercises.length - replacedStatusCount;
  const hasVerifiedSessionMetrics = Boolean(
    (typeof log.metrics?.actualDistanceKm === 'number' && log.metrics.actualDistanceKm > 0) ||
      (typeof log.metrics?.actualSteps === 'number' && log.metrics.actualSteps > 0)
  );

  if (actionableRows > 0 && confirmedCount === actionableRows) {
    return {
      completeness: 'all_exercises_confirmed',
      isSessionExplicitlyConfirmed: true,
      confirmedCount,
      skippedCount,
      unconfirmedCount,
      replacedCount,
      hasReplacements: hasReplacedRow,
    };
  }

  if (confirmedCount > 0) {
    return {
      completeness: 'partial_exercises_confirmed',
      isSessionExplicitlyConfirmed: isWholeSessionConfirmed,
      confirmedCount,
      skippedCount,
      unconfirmedCount,
      replacedCount,
      hasReplacements: hasReplacedRow,
    };
  }

  if (isWholeSessionConfirmed || hasVerifiedSessionMetrics) {
    return {
      completeness: 'session_confirmed_without_exercise_details',
      isSessionExplicitlyConfirmed: isWholeSessionConfirmed,
      confirmedCount: 0,
      skippedCount,
      unconfirmedCount,
      replacedCount,
      hasReplacements: hasReplacedRow,
    };
  }

  return {
    completeness: 'no_confirmed_exercises',
    isSessionExplicitlyConfirmed: false,
    confirmedCount: 0,
    skippedCount,
    unconfirmedCount,
    replacedCount,
    hasReplacements: hasReplacedRow,
  };
}

/**
 * Builds a reliable schemaVersion 2 WorkoutLog that cleanly separates:
 * - Planned workout (plannedWorkoutId, plannedTitle, plannedType, plannedExerciseIds, plannedSets, plannedReps)
 * - Actual performed workout (completedExerciseIds, skippedExerciseIds, performedExercises, replacedExercises,
 *   explicit completedSets, actualCount)
 *
 * CRITICAL INTEGRITY INVARIANTS (Phase 2.1 + 2.2):
 * - Foreign/stale exercise IDs from another workout can NEVER enter the log.
 * - Case A (`sessionConfirmedWithoutExerciseTracking: true` & 0 ticked exercises):
 *   Session is recorded as explicitly confirmed (`sessionConfirmedWithoutExerciseTracking: true`),
 *   NO exercise gets status `'completed'`, unticked exercises remain `'unconfirmed'`.
 * - Case B (no explicit whole-session confirmation & 0 ticked exercises):
 *   `sessionConfirmedWithoutExerciseTracking` is NOT set, `completedExerciseIds` stays `[]`,
 *   unticked exercises remain `'unconfirmed'`, and session is NOT treated as explicitly confirmed.
 * - Case C (user ticked >= 1 individual exercises):
 *   Ticked exercises get `'completed'`, explicitly skipped get `'skipped'`, remaining unticked get
 *   `'unconfirmed'` (if session was also confirmed as a whole) or `'skipped'` (standard partial finish) —
 *   NEVER `'completed'`.
 * - `completedSets` is NEVER copied from planned `ex.sets`; it is populated ONLY when the user
 *   explicitly provides performed sets (`exerciseCompletedSets[ex.id] > 0`).
 * - Replaced exercises are always recorded with their actual replacement metadata & `originalExerciseId`.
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
    exerciseCompletedSets,
    exerciseFeedback,
    sessionConfirmedWithoutExerciseTracking = false,
    preserveUnconfirmedOnPartial = false,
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

  const hasExplicitSessionTicks = validTickedIds.length > 0;
  const isSessionExplicitlyConfirmed = sessionConfirmedWithoutExerciseTracking === true;

  const completedIds: string[] = [];
  const skippedIds: string[] = [];
  const performedExercises: PerformedExerciseRecord[] = [];

  for (const ex of activeExercises) {
    const wasExplicitlySkipped = explicitlySkippedSet.has(ex.id);
    const isConfirmedCompleted = tickedSet.has(ex.id);

    let status: PerformedExerciseRecord['status'];
    if (isConfirmedCompleted) {
      status = 'completed';
      completedIds.push(ex.id);
    } else if (wasExplicitlySkipped) {
      status = 'skipped';
      skippedIds.push(ex.id);
    } else if (
      hasExplicitSessionTicks &&
      !isSessionExplicitlyConfirmed &&
      !preserveUnconfirmedOnPartial
    ) {
      // Standard partial finish (without whole-session confirmation or interrupted preservation):
      // unticked rows are recorded as skipped
      status = 'skipped';
      skippedIds.push(ex.id);
    } else {
      // Case A (explicit session confirm with 0 ticks), Case B (finish with 0 ticks),
      // Case C (explicit session confirm with partial ticks), or interrupted Tata Mode micro-session:
      // unticked remain 'unconfirmed' (NEVER 'completed')
      status = 'unconfirmed';
    }

    const originalPlanned = replacementByNewId.get(ex.id);
    const meta = getExerciseMetadata(ex);
    const actualCount =
      isTodayStateForSameWorkout && typeof todayState.exerciseReps?.[ex.id] === 'number'
        ? todayState.exerciseReps[ex.id]
        : undefined;

    // Phase 2.2: NEVER copy planned `ex.sets` into `completedSets`.
    // Only persist `completedSets` when the user explicitly enters a positive set count.
    const rawExplicitSets = exerciseCompletedSets?.[ex.id];
    const explicitCompletedSets =
      isConfirmedCompleted &&
      typeof rawExplicitSets === 'number' &&
      Number.isFinite(rawExplicitSets) &&
      rawExplicitSets > 0
        ? Math.round(rawExplicitSets)
        : undefined;

    // Phase 3.1: Attach per-exercise feedback ONLY when explicitly provided for a completed exercise.
    // NEVER infer or copy from session extras.rpe or global session painRating.
    const rawExFeedback = isConfirmedCompleted ? exerciseFeedback?.[ex.id] : undefined;
    const explicitExRpe =
      rawExFeedback &&
      typeof rawExFeedback.rpe === 'number' &&
      Number.isFinite(rawExFeedback.rpe) &&
      rawExFeedback.rpe >= 1 &&
      rawExFeedback.rpe <= 10
        ? rawExFeedback.rpe
        : undefined;
    const explicitExQuality =
      rawExFeedback &&
      (rawExFeedback.executionQuality === 'clean' ||
        rawExFeedback.executionQuality === 'solid' ||
        rawExFeedback.executionQuality === 'compromised')
        ? rawExFeedback.executionQuality
        : undefined;
    const explicitExPain =
      rawExFeedback &&
      typeof rawExFeedback.painRating === 'number' &&
      Number.isFinite(rawExFeedback.painRating) &&
      rawExFeedback.painRating >= 1 &&
      rawExFeedback.painRating <= 5
        ? Math.round(rawExFeedback.painRating)
        : undefined;

    performedExercises.push({
      exerciseId: ex.id,
      ...(originalPlanned ? { originalExerciseId: originalPlanned.id } : {}),
      name: ex.name,
      status,
      plannedSets: ex.sets,
      ...(explicitCompletedSets !== undefined ? { completedSets: explicitCompletedSets } : {}),
      plannedReps: ex.reps,
      ...(actualCount !== undefined && actualCount > 0 ? { actualCount } : {}),
      ...(ex.isTimed ? { isTimed: true } : {}),
      ...(originalPlanned ? { wasReplaced: true } : {}),
      ...(explicitExRpe !== undefined ? { rpe: explicitExRpe } : {}),
      ...(explicitExQuality !== undefined ? { executionQuality: explicitExQuality } : {}),
      ...(explicitExPain !== undefined ? { painRating: explicitExPain } : {}),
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
    ...(isSessionExplicitlyConfirmed ? { sessionConfirmedWithoutExerciseTracking: true } : {}),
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
 * so Balance Engine & analytics code can treat legacy and v2 logs uniformly without inventing exercises.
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
