import {
  DailyWorkout,
  ExerciseExecutionFeedback,
  ExerciseItem,
  ExercisePainEvent,
  ExerciseStatusVersion,
  PainRatingSource,
  PerformedExerciseRecord,
  PerformedSetRecord,
  ReplacedExerciseLogEntry,
  TataWorkoutMode,
  WorkoutLog,
  WorkoutMetrics,
} from '../types/workout';
import { getExerciseMetadata } from '../data/exerciseCatalog';
import {
  getFullBonusExerciseId,
  projectPainEventsToLegacyPainRating,
  resolveActiveWorkoutExercises,
  resolveExerciseLaterality,
  summarizePerformedSets,
} from './workoutExecution';
import {
  generateWorkoutSessionId,
  sanitizeExerciseExecutionFeedback,
  sanitizeExerciseFeedbackMap,
  sanitizeExercisePainEvents,
  sanitizeExerciseSetsMap,
  sanitizePerformedSetRecords,
  sanitizeWorkoutSessionId,
  validatePerformedSetLoad,
} from './workoutLogSanitizer';
import { unlinkDeletedSetsFromFeedback } from './painTracking';
import type { TodayState } from './storage';

export { getFullBonusExerciseId };

/**
 * Computes the canonical effective list of exercises displayed/executable for a workout under the chosen mode,
 * delegating directly to `resolveActiveWorkoutExercises()` (sections order, micro/standard/full mode,
 * volume reduction, benchmark protection, replacements, and Full Bonus).
 */
export function getEffectiveWorkoutExercises(
  workout: DailyWorkout,
  mode: TataWorkoutMode,
  isVolumeReduced: boolean,
  exerciseReplacements?: Record<string, ExerciseItem>
): ExerciseItem[] {
  return resolveActiveWorkoutExercises({
    workout,
    mode,
    isVolumeReduced,
    exerciseReplacements,
  }).map(item => item.exercise);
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
  isVolumeReduced: boolean,
  forceWorkoutSwitch = false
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
    forceWorkoutSwitch || (Boolean(todayState.workoutId) && todayState.workoutId !== activeWorkout.id);

  const currentCompleted = Array.isArray(todayState.completedExerciseIds)
    ? todayState.completedExerciseIds
    : [];
  const currentSkipped = Array.isArray(todayState.skippedExerciseIds)
    ? todayState.skippedExerciseIds
    : [];
  const currentReps = todayState.exerciseReps || {};
  const currentSets = todayState.exerciseSets || {};
  const currentFeedback = todayState.exerciseFeedback || {};

  const strippedIds: string[] = [];

  let nextCompleted: string[];
  let nextSkipped: string[];
  let nextReps: Record<string, number>;
  let nextSets: Record<string, PerformedSetRecord[]>;
  let nextFeedback: Record<string, ExerciseExecutionFeedback>;

  if (isDifferentWorkout) {
    // Workout explicitly switched on the same date -> reset stale exercise progress cleanly
    strippedIds.push(
      ...currentCompleted,
      ...currentSkipped,
      ...Object.keys(currentReps),
      ...Object.keys(todayState.exerciseStatusVersions || {}),
      ...Object.keys(currentSets),
      ...Object.keys(currentFeedback)
    );
    nextCompleted = [];
    nextSkipped = [];
    nextReps = {};
    nextSets = {};
    nextFeedback = {};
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
      } else {
        strippedIds.push(k);
      }
    }
    for (const id of Object.keys(todayState.exerciseStatusVersions || {})) {
      if (!validIds.has(id)) strippedIds.push(id);
    }
    nextSets = {};
    for (const [k, v] of Object.entries(currentSets)) {
      if (validIds.has(k)) {
        const clean = sanitizePerformedSetRecords(v);
        if (clean && clean.length > 0) {
          nextSets[k] = clean;
        }
      } else {
        strippedIds.push(k);
      }
    }
    nextFeedback = {};
    for (const [k, v] of Object.entries(currentFeedback)) {
      if (validIds.has(k)) {
        const clean = sanitizeExerciseExecutionFeedback(v);
        if (clean) {
          nextFeedback[k] = clean;
        }
      } else {
        strippedIds.push(k);
      }
    }
  }

  const uniqueStripped = Array.from(new Set(strippedIds));
  const needsWorkoutIdBind = todayState.workoutId !== activeWorkout.id;
  const mutationAt = new Date().toISOString();
  const nextStatusVersions: Record<string, ExerciseStatusVersion> = isDifferentWorkout
    ? {}
    : { ...(todayState.exerciseStatusVersions || {}) };
  const nextDeletionLedger: Record<string, string> = { ...(todayState.deletionLedger || {}) };
  // Deletion metadata is date-scoped, not workout-scoped. Preserve it across workout switches
  // so returning to a previous workout cannot rehydrate its stale normalized child documents.
  const nextDeletedExerciseSets: Record<string, Record<string, string>> = {
    ...(todayState.deletedExerciseSets || {}),
  };
  const nextDeletedExerciseFeedback: Record<string, string> = {
    ...(todayState.deletedExerciseFeedback || {}),
  };
  const nextDeletedPainEvents: Record<string, Record<string, string>> = {
    ...(todayState.deletedPainEvents || {}),
  };

  if (isDifferentWorkout) {
    // A date-wide reset marker also invalidates stale child documents from a previously
    // selected destination workout, not only the session currently visible on this device.
    nextDeletionLedger[`reset::${mutationAt}`] = mutationAt;
    // Switching the active workout explicitly discards the previous workout's live execution
    // state. Record durable deletions before clearing it; otherwise switching back on the same
    // date can rehydrate stale sets/feedback from the old session subcollections.
    const previouslyConfirmedIds = new Set([
      ...currentCompleted,
      ...currentSkipped,
      ...Object.entries(todayState.exerciseStatusVersions || {})
        .filter(([, version]) => version.status === 'completed' || version.status === 'skipped')
        .map(([id]) => id),
    ]);
    for (const id of previouslyConfirmedIds) {
      nextStatusVersions[id] = { status: 'unconfirmed', updatedAt: mutationAt };
      nextDeletionLedger[`status::${id}::${mutationAt}`] = mutationAt;
    }
    for (const [id, sets] of Object.entries(currentSets)) {
      if (!Array.isArray(sets) || sets.length === 0) continue;
      const setDeletions = { ...(nextDeletedExerciseSets[id] || {}) };
      for (const set of sets) {
        setDeletions[String(set.setNumber)] = mutationAt;
        nextDeletionLedger[`set::${id}::${set.setNumber}::${mutationAt}`] = mutationAt;
      }
      nextDeletedExerciseSets[id] = setDeletions;
    }
    for (const [id, feedback] of Object.entries(currentFeedback)) {
      nextDeletedExerciseFeedback[id] = mutationAt;
      nextDeletionLedger[`feedback::${id}::${mutationAt}`] = mutationAt;
      const painDeletions = { ...(nextDeletedPainEvents[id] || {}) };
      for (const event of feedback.painEvents || []) {
        const key = painEventKey(event);
        painDeletions[key] = mutationAt;
        nextDeletionLedger[`pain::${id}::${key}::${mutationAt}`] = mutationAt;
      }
      if (Object.keys(painDeletions).length > 0) nextDeletedPainEvents[id] = painDeletions;
    }
  } else {
    for (const id of uniqueStripped) {
      if (currentCompleted.includes(id) || currentSkipped.includes(id)) {
        nextStatusVersions[id] = { status: 'unconfirmed', updatedAt: mutationAt };
        nextDeletionLedger[`status::${id}::${mutationAt}`] = mutationAt;
      }
      const removedSets = currentSets[id] || [];
      if (removedSets.length > 0) {
        const setDeletions = { ...(nextDeletedExerciseSets[id] || {}) };
        for (const set of removedSets) {
          setDeletions[String(set.setNumber)] = mutationAt;
          nextDeletionLedger[`set::${id}::${set.setNumber}::${mutationAt}`] = mutationAt;
        }
        nextDeletedExerciseSets[id] = setDeletions;
      }
      const removedFeedback = currentFeedback[id];
      if (removedFeedback) {
        nextDeletedExerciseFeedback[id] = mutationAt;
        nextDeletionLedger[`feedback::${id}::${mutationAt}`] = mutationAt;
        const painDeletions = { ...(nextDeletedPainEvents[id] || {}) };
        for (const event of removedFeedback.painEvents || []) {
          painDeletions[painEventKey(event)] = mutationAt;
          nextDeletionLedger[`pain::${id}::${painEventKey(event)}::${mutationAt}`] = mutationAt;
        }
        if (Object.keys(painDeletions).length > 0) nextDeletedPainEvents[id] = painDeletions;
      }
    }
    for (const [id, version] of Object.entries(nextStatusVersions)) {
      if (!validIds.has(id) && version.status !== 'unconfirmed') {
        nextStatusVersions[id] = { status: 'unconfirmed', updatedAt: mutationAt };
        nextDeletionLedger[`status::${id}::${mutationAt}`] = mutationAt;
      }
    }
  }

  const didStripStaleIds =
    uniqueStripped.length > 0 ||
    nextCompleted.length !== currentCompleted.length ||
    nextSkipped.length !== currentSkipped.length ||
    Object.keys(nextReps).length !== Object.keys(currentReps).length ||
    Object.keys(nextSets).length !== Object.keys(currentSets).length ||
    Object.keys(nextFeedback).length !== Object.keys(currentFeedback).length;

  if (!didStripStaleIds && !needsWorkoutIdBind && !forceWorkoutSwitch) {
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
      exerciseStatusVersions: nextStatusVersions,
      deletionLedger: nextDeletionLedger,
      deletedExerciseSets: nextDeletedExerciseSets,
      deletedExerciseFeedback: nextDeletedExerciseFeedback,
      deletedPainEvents: nextDeletedPainEvents,
      exerciseReps: nextReps,
      ...(todayState.exerciseSets !== undefined || Object.keys(nextSets).length > 0
        ? { exerciseSets: nextSets }
        : {}),
      ...(todayState.exerciseFeedback !== undefined || Object.keys(nextFeedback).length > 0
        ? { exerciseFeedback: nextFeedback }
        : {}),
      updatedAt: mutationAt,
      ...(isDifferentWorkout ? { warmupCompleted: false, sessionStartedAt: null } : {}),
    },
    didStripStaleIds,
    strippedIds: uniqueStripped,
  };
}

/**
 * Pure helper that updates `todayState.exerciseFeedback[exId]` while preserving all valid fields
 * (`rpe`, `executionQuality`, `painRating`, `painEvents`, `explicitPainFreeConfirmed`, `updatedAt`).
 * Removes the entry cleanly when all feedback fields are cleared.
 */
export function applyExerciseFeedbackToTodayState(
  state: TodayState,
  exId: string,
  nextEntry: ExerciseExecutionFeedback,
  nowIso?: string
): TodayState {
  const mutationAt = nowIso || new Date().toISOString();
  const previous = state.exerciseFeedback?.[exId];
  const sanitizedWithoutTimestamp = sanitizeExerciseExecutionFeedback(nextEntry);
  const nextMap: Record<string, ExerciseExecutionFeedback> = {
    ...(state.exerciseFeedback || {}),
  };
  const deletedExerciseFeedback = { ...(state.deletedExerciseFeedback || {}) };
  const deletedPainEvents = { ...(state.deletedPainEvents || {}) };
  const deletionLedger = { ...(state.deletionLedger || {}) };
  const exercisePainDeletions = { ...(deletedPainEvents[exId] || {}) };
  const previousEvents = previous?.painEvents || [];
  const nextEventsRaw = sanitizedWithoutTimestamp?.painEvents || [];
  const nextKeys = new Set(nextEventsRaw.map(painEventKey));

  for (const event of previousEvents) {
    const key = painEventKey(event);
    if (!nextKeys.has(key)) {
      exercisePainDeletions[key] = mutationAt;
      deletionLedger[`pain::${exId}::${key}::${mutationAt}`] = mutationAt;
    }
  }

  const nextEvents = nextEventsRaw.map(event => {
    const oldEvent = previousEvents.find(candidate => painEventKey(candidate) === painEventKey(event));
    const updatedAt = oldEvent
      ? oldEvent.updatedAt
      : event.updatedAt || mutationAt;
    return {
      ...event,
      ...(updatedAt ? { updatedAt } : {}),
    };
  });

  if (!sanitizedWithoutTimestamp) {
    delete nextMap[exId];
    deletedExerciseFeedback[exId] = mutationAt;
    deletionLedger[`feedback::${exId}::${mutationAt}`] = mutationAt;
  } else {
    const comparableFeedback = (value: ExerciseExecutionFeedback) =>
      JSON.stringify({
        ...value,
        updatedAt: undefined,
        painEvents: (value.painEvents || []).map(({ updatedAt: _updatedAt, ...event }) => event),
      });
    const feedbackChanged =
      !previous || comparableFeedback(previous) !== comparableFeedback(sanitizedWithoutTimestamp);
    const feedbackUpdatedAt = feedbackChanged
      ? (!previous && sanitizedWithoutTimestamp.updatedAt ? sanitizedWithoutTimestamp.updatedAt : mutationAt)
      : previous.updatedAt || sanitizedWithoutTimestamp.updatedAt;
    const withTimestamp = sanitizeExerciseExecutionFeedback({
      ...sanitizedWithoutTimestamp,
      painEvents: nextEvents,
      ...(feedbackUpdatedAt ? { updatedAt: feedbackUpdatedAt } : {}),
    });
    if (withTimestamp) {
      nextMap[exId] = withTimestamp;
    } else {
      delete nextMap[exId];
      deletedExerciseFeedback[exId] = mutationAt;
      deletionLedger[`feedback::${exId}::${mutationAt}`] = mutationAt;
    }
  }

  if (Object.keys(exercisePainDeletions).length > 0) deletedPainEvents[exId] = exercisePainDeletions;
  return {
    ...state,
    exerciseFeedback: nextMap,
    deletedExerciseFeedback,
    deletedPainEvents,
    deletionLedger,
    updatedAt: mutationAt,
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
  /** Optional explicit canonical sessionId (defaults to generated unique ID on new log creation; ignored when updating existingCompletedLog). */
  sessionId?: string;
  dateKey: string;
  plannedWorkout: DailyWorkout;
  activeWorkout: DailyWorkout;
  modeUsed: TataWorkoutMode;
  isVolumeReduced: boolean;
  isRetroactiveDate: boolean;
  todayState: TodayState;
  exerciseReplacements?: Record<string, ExerciseItem>;
  difficulty?: 'too_easy' | 'just_right' | 'too_hard';
  painRating?: number;
  userNotes: string;
  durationMinutes?: number;
  extras?: ReliableLogExtras;
  existingCompletedLog?: WorkoutLog;
  /**
   * Optional explicit map of user-entered completed sets per exercise ID.
   * When omitted for an exercise, `completedSets` is intentionally left undefined
   * (NEVER fabricated from planned `ex.sets`).
   */
  exerciseCompletedSets?: Record<string, number>;
  /**
   * Optional Phase 5.1 structured per-set records keyed by active exercise ID.
   * Falls back to `todayState.exerciseSets` when `todayState` belongs to the active workout.
   * RIR recorded on sets is NEVER auto-converted into RPE.
   */
  exerciseSets?: Record<string, PerformedSetRecord[]>;
  /**
   * Optional per-exercise execution feedback explicitly entered by the user
   * (per-exercise RPE, execution quality, legacy pain rating, and 0–10 painEvents).
   * Falls back to `todayState.exerciseFeedback` when `todayState` belongs to the active workout.
   * Values are NEVER copied or inferred from global session `extras.rpe` or session `painRating`.
   */
  exerciseFeedback?: Record<string, ExerciseExecutionFeedback>;
  /**
   * Optional explicit flag when user confirms the session as a whole (e.g. retroactive calendar entry
   * or explicit "Potvrdi cijelu sesiju" action) without tracking individual exercises.
   * Even when true, NO unticked exercise is EVER fabricated as 'completed'.
   */
  sessionConfirmedWithoutExerciseTracking?: boolean;
  /**
   * @deprecated Since Phase 5.2, unticked exercises ALWAYS remain `'unconfirmed'` unless
   * explicitly present in `todayState.skippedExerciseIds`. Retained as an optional no-op
   * for backward compatibility with existing callers.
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
 *   Ticked exercises get `'completed'`, explicitly skipped get `'skipped'`, and all remaining
 *   unticked exercises stay `'unconfirmed'` (NEVER auto-converted to `'skipped'` or `'completed'`).
 * - `completedSets` is NEVER copied from planned `ex.sets`; it is populated ONLY when the user
 *   explicitly provides performed sets (`exerciseCompletedSets[ex.id] > 0`).
 * - Replaced exercises are always recorded with their actual replacement metadata & `originalExerciseId`.
 */
export function buildReliableWorkoutLog(params: BuildReliableWorkoutLogParams): WorkoutLog {
  const {
    sessionId: explicitSessionId,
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
    exerciseSets,
    exerciseFeedback,
    sessionConfirmedWithoutExerciseTracking = false,
  } = params;

  const isUpdatingExistingCompleted = Boolean(existingCompletedLog);

  // If updating notes/metrics/pain on an already-completed historical or today log, preserve its recorded exercise execution intact
  if (isUpdatingExistingCompleted && existingCompletedLog) {
    const canMergeSameTodayEdits =
      !isRetroactiveDate &&
      todayState.dateKey === dateKey &&
      todayState.workoutId === existingCompletedLog.workoutId;

    const deletionInfo = expandTodayStateDeletionLedger(todayState.deletionLedger || {});
    const deletedSets = mergeNestedDeletionTimestampMaps(
      todayState.deletedExerciseSets,
      deletionInfo.exerciseSets
    );
    const deletedFeedback = mergeDeletionTimestampMaps(
      todayState.deletedExerciseFeedback,
      deletionInfo.exerciseFeedback
    );
    const deletedPainEvents = mergeNestedDeletionTimestampMaps(
      todayState.deletedPainEvents,
      deletionInfo.painEvents
    );

    const mergedPerformedExercises =
      canMergeSameTodayEdits && Array.isArray(existingCompletedLog.performedExercises)
        ? existingCompletedLog.performedExercises.map(row => {
            const rawSets = (exerciseSets ?? todayState.exerciseSets)?.[row.exerciseId];
            const setsToMerge =
              rawSets !== undefined
                ? sanitizePerformedSetRecords(rawSets) || []
                : sanitizePerformedSetRecords(row.sets) || [];
            const nextSets = setsToMerge.filter(set => {
              const deletedAtMs = Math.max(
                timestampMs(deletedSets[row.exerciseId]?.[String(set.setNumber)]),
                timestampMs(deletionInfo.globalResetAt)
              );
              return deletedAtMs === 0 || timestampMs(set.updatedAt) > deletedAtMs;
            });

            const rawFeedback = (exerciseFeedback ?? todayState.exerciseFeedback)?.[row.exerciseId];
            const explicitFb = sanitizeExerciseExecutionFeedback(rawFeedback);
            const feedbackDeletedAtMs = Math.max(
              timestampMs(deletedFeedback[row.exerciseId]),
              timestampMs(deletionInfo.globalResetAt)
            );
            const feedbackWasDeleted =
              feedbackDeletedAtMs > 0 &&
              (!explicitFb || timestampMs(explicitFb.updatedAt) <= feedbackDeletedAtMs);

            const hasExplicitPainEvents = Boolean(
              rawFeedback &&
                typeof rawFeedback === 'object' &&
                !Array.isArray(rawFeedback) &&
                Object.prototype.hasOwnProperty.call(rawFeedback, 'painEvents')
            );
            const painEventsToMerge = hasExplicitPainEvents
              ? sanitizeExercisePainEvents((rawFeedback as ExerciseExecutionFeedback).painEvents) || []
              : feedbackDeletedAtMs > 0
                ? []
                : sanitizeExercisePainEvents(row.painEvents) || [];
            const nextPainEvents = feedbackWasDeleted
              ? []
              : painEventsToMerge.filter(event => {
                  const deletedAtMs = Math.max(
                    timestampMs(deletedPainEvents[row.exerciseId]?.[painEventKey(event)]),
                    timestampMs(deletionInfo.globalResetAt)
                  );
                  return deletedAtMs === 0 || timestampMs(event.updatedAt) > deletedAtMs;
                });

            const nextRpe = explicitFb?.rpe ?? (feedbackDeletedAtMs > 0 ? undefined : row.rpe);
            const nextQuality =
              explicitFb?.executionQuality ??
              (feedbackDeletedAtMs > 0 ? undefined : row.executionQuality);

            let nextPainRating = feedbackDeletedAtMs > 0 ? undefined : row.painRating;
            let nextPainSource = feedbackDeletedAtMs > 0 ? undefined : row.painRatingSource;
            if (!feedbackWasDeleted && explicitFb) {
              if (explicitFb.painRating !== undefined) {
                nextPainRating = Math.round(explicitFb.painRating);
                nextPainSource = 'explicit_legacy';
              } else {
                const projected = projectPainEventsToLegacyPainRating(
                  nextPainEvents,
                  explicitFb.explicitPainFreeConfirmed
                );
                if (projected !== undefined) {
                  nextPainRating = projected;
                  nextPainSource = 'projected_from_pain_events';
                } else if (row.painRatingSource === 'projected_from_pain_events') {
                  nextPainRating = undefined;
                  nextPainSource = undefined;
                }
              }
            } else if (!feedbackWasDeleted && row.painRatingSource === 'projected_from_pain_events') {
              const projected = projectPainEventsToLegacyPainRating(nextPainEvents, false);
              if (projected !== undefined) {
                nextPainRating = projected;
                nextPainSource = 'projected_from_pain_events';
              } else {
                nextPainRating = undefined;
                nextPainSource = undefined;
              }
            }

            const rowBase: PerformedExerciseRecord = { ...row };
            delete rowBase.sets;
            delete rowBase.painEvents;
            delete rowBase.rpe;
            delete rowBase.executionQuality;
            delete rowBase.painRating;
            delete rowBase.painRatingSource;

            return {
              ...rowBase,
              ...(nextSets.length > 0 ? { sets: nextSets } : {}),
              ...(nextPainEvents.length > 0 ? { painEvents: nextPainEvents } : {}),
              ...(nextRpe !== undefined ? { rpe: nextRpe } : {}),
              ...(nextQuality !== undefined ? { executionQuality: nextQuality } : {}),
              ...(nextPainRating !== undefined ? { painRating: nextPainRating } : {}),
              ...(nextPainSource !== undefined ? { painRatingSource: nextPainSource } : {}),
            };
          })
        : existingCompletedLog.performedExercises;

    return {
      ...existingCompletedLog,
      durationMinutes:
        typeof durationMinutes === 'number' && Number.isFinite(durationMinutes) && durationMinutes > 0
          ? Math.round(durationMinutes * 100) / 100
          : existingCompletedLog.durationMinutes,
      ...(typeof painRating === 'number' && Number.isFinite(painRating) && painRating >= 1 && painRating <= 5
        ? { painRating }
        : {}),
      ...(difficulty ? { difficultyFeedback: difficulty } : {}),
      userNotes,
      ...(mergedPerformedExercises ? { performedExercises: mergedPerformedExercises } : {}),
      ...(extras?.rpe !== undefined ? { rpe: extras.rpe } : {}),
      ...(extras?.challengeRepsCompleted !== undefined
        ? { challengeRepsCompleted: extras.challengeRepsCompleted }
        : {}),
      ...(extras?.metrics ? { metrics: extras.metrics } : {}),
    };
  }

  const plannedExercises = getEffectiveWorkoutExercises(plannedWorkout, modeUsed, isVolumeReduced);
  const activeExercises = getEffectiveWorkoutExercises(
    activeWorkout,
    modeUsed,
    isVolumeReduced,
    exerciseReplacements
  );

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

  const isSessionExplicitlyConfirmed = sessionConfirmedWithoutExerciseTracking === true;

  const effectiveSetsSource: Record<string, PerformedSetRecord[]> | undefined =
    exerciseSets ?? (isTodayStateForSameWorkout ? todayState.exerciseSets : undefined);
  const effectiveFeedbackSource: Record<string, ExerciseExecutionFeedback> | undefined =
    exerciseFeedback ?? (isTodayStateForSameWorkout ? todayState.exerciseFeedback : undefined);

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
    } else {
      // Phase 5.2 strict status rule: unticked exercises NEVER auto-convert to 'skipped' or 'completed'
      status = 'unconfirmed';
    }

    const originalPlanned = replacementByNewId.get(ex.id);
    const meta = getExerciseMetadata(ex);
    const laterality = resolveExerciseLaterality(ex);
    const rawCleanSets = sanitizePerformedSetRecords(effectiveSetsSource?.[ex.id]);
    const validDefaultLoad = ex.defaultLoadMetadata
      ? validatePerformedSetLoad(ex.defaultLoadMetadata)
      : null;
    const cleanSets =
      rawCleanSets && validDefaultLoad?.valid && validDefaultLoad.load
        ? rawCleanSets.map(s =>
            (s.status === 'completed' || s.status === 'partial') && !s.load
              ? { ...s, load: validDefaultLoad.load }
              : s
          )
        : rawCleanSets;
    const hasRecordedSets = Boolean(cleanSets && cleanSets.length > 0);
    const setsSummary = summarizePerformedSets(cleanSets, laterality);

    // Phase 5.3 critical rules:
    // 1. If structured `cleanSets` exist, they are strictly authoritative — NEVER read or sum legacy `exerciseReps`.
    // 2. For unilateral exercises, NEVER treat `L + R` as a single per-side `actualCount` — leave `actualCount` undefined
    //    so downstream progression/balance code never misinterprets `L + R` (`sets` remains source of truth).
    // 3. Legacy `todayState.exerciseReps` is used ONLY when no `cleanSets` exist for this exercise.
    const repsFromToday =
      !hasRecordedSets &&
      isTodayStateForSameWorkout &&
      typeof todayState.exerciseReps?.[ex.id] === 'number'
        ? todayState.exerciseReps[ex.id]
        : undefined;

    const actualCount = hasRecordedSets
      ? laterality === 'bilateral' && !setsSummary.hasUnilateralMetrics && setsSummary.totalPerformedCount > 0
        ? setsSummary.totalPerformedCount
        : undefined
      : repsFromToday !== undefined && repsFromToday > 0
        ? repsFromToday
        : undefined;

    // Phase 2.2 + 5.1 + 5.3: NEVER copy planned `ex.sets` into `completedSets`.
    // Populate `completedSets` ONLY from explicit `exerciseCompletedSets` or actually completed set records.
    const rawExplicitSets = exerciseCompletedSets?.[ex.id];
    const explicitCompletedSets =
      isConfirmedCompleted &&
      typeof rawExplicitSets === 'number' &&
      Number.isFinite(rawExplicitSets) &&
      rawExplicitSets > 0
        ? Math.round(rawExplicitSets)
        : setsSummary.completedSetsCount > 0
          ? setsSummary.completedSetsCount
          : undefined;

    // Phase 3.1 + 5.1: Attach per-exercise feedback ONLY when explicitly provided.
    // - NEVER infer or copy from session extras.rpe or global session painRating.
    // - NEVER auto-convert set-level RIR into RPE.
    // - Preserve lossless 0–10 `painEvents` whenever recorded (including if pain led to a skip).
    // - Compatibility projection to legacy 1–5 `painRating` is strictly separated via `painRatingSource`
    //   and NEVER inferred from absence of pain records.
    const rawFeedbackAnyStatus = effectiveFeedbackSource?.[ex.id];
    const cleanPainEvents = sanitizeExercisePainEvents(rawFeedbackAnyStatus?.painEvents);
    const rawExFeedback = isConfirmedCompleted ? rawFeedbackAnyStatus : undefined;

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

    let resolvedExPain: number | undefined;
    let resolvedPainSource: PainRatingSource | undefined;
    if (
      rawExFeedback &&
      typeof rawExFeedback.painRating === 'number' &&
      Number.isFinite(rawExFeedback.painRating) &&
      rawExFeedback.painRating >= 1 &&
      rawExFeedback.painRating <= 5
    ) {
      resolvedExPain = Math.round(rawExFeedback.painRating);
      resolvedPainSource = 'explicit_legacy';
    } else if (rawExFeedback) {
      const projected = projectPainEventsToLegacyPainRating(
        cleanPainEvents,
        rawExFeedback.explicitPainFreeConfirmed
      );
      if (projected !== undefined) {
        resolvedExPain = projected;
        resolvedPainSource = 'projected_from_pain_events';
      }
    }

    const shouldAttachLaterality = Boolean(cleanSets || ex.laterality);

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
      ...(resolvedExPain !== undefined ? { painRating: resolvedExPain } : {}),
      ...(resolvedPainSource !== undefined ? { painRatingSource: resolvedPainSource } : {}),
      ...(shouldAttachLaterality ? { laterality: resolveExerciseLaterality(ex) } : {}),
      ...(cleanSets ? { sets: cleanSets } : {}),
      ...(cleanPainEvents ? { painEvents: cleanPainEvents } : {}),
      ...(typeof ex.variantSignature === 'string' && ex.variantSignature.trim().length > 0
        ? { variantSignature: ex.variantSignature.trim().slice(0, 80) }
        : {}),
      activityType: meta.activityType,
      primaryCategory: meta.primaryCategory,
    });
  }

  const canonicalSessionId =
    sanitizeWorkoutSessionId(explicitSessionId) ??
    generateWorkoutSessionId(dateKey, activeWorkout.id);

  return {
    sessionId: canonicalSessionId,
    schemaVersion: 2,
    dateKey,
    workoutId: activeWorkout.id,
    title: activeWorkout.title,
    type: activeWorkout.type,
    status: 'completed',
    completedAt: new Date().toISOString(),
    durationMinutes:
      typeof durationMinutes === 'number' && Number.isFinite(durationMinutes) && durationMinutes > 0
        ? Math.round(durationMinutes * 100) / 100
        : existingCompletedLog?.durationMinutes || 0,
    ...(typeof painRating === 'number' && Number.isFinite(painRating) && painRating >= 1 && painRating <= 5
      ? { painRating }
      : {}),
    ...(difficulty ? { difficultyFeedback: difficulty } : {}),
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

function mergeSetRecordPair(
  localSet: PerformedSetRecord,
  remoteSet: PerformedSetRecord,
  preferRemoteOnConflict: boolean
): PerformedSetRecord {
  const localTs = localSet.completedAt || '';
  const remoteTs = remoteSet.completedAt || '';
  if (localTs && remoteTs && localTs !== remoteTs) {
    return remoteTs > localTs ? remoteSet : localSet;
  }
  if (localTs && !remoteTs) return localSet;
  if (remoteTs && !localTs) return remoteSet;

  // Non-pending status always beats pending when timestamps are absent
  if (localSet.status !== 'pending' && remoteSet.status === 'pending') return localSet;
  if (remoteSet.status !== 'pending' && localSet.status === 'pending') return remoteSet;

  return preferRemoteOnConflict ? remoteSet : localSet;
}

function timestampMs(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mergeDeletionTimestampMaps(
  localRaw: Record<string, string> | undefined,
  remoteRaw: Record<string, string> | undefined
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const key of new Set([...Object.keys(localRaw || {}), ...Object.keys(remoteRaw || {})])) {
    const localValue = localRaw?.[key];
    const remoteValue = remoteRaw?.[key];
    if (!localValue) {
      if (remoteValue) merged[key] = remoteValue;
    } else if (!remoteValue || timestampMs(localValue) >= timestampMs(remoteValue)) {
      merged[key] = localValue;
    } else {
      merged[key] = remoteValue;
    }
  }
  return merged;
}

function expandTodayStateDeletionLedger(
  ledger: Record<string, string>
): {
  exerciseSets: Record<string, Record<string, string>>;
  exerciseFeedback: Record<string, string>;
  painEvents: Record<string, Record<string, string>>;
  exerciseStatuses: Record<string, string>;
  globalResetAt: string | null;
} {
  const exerciseSets: Record<string, Record<string, string>> = {};
  const exerciseFeedback: Record<string, string> = {};
  const painEvents: Record<string, Record<string, string>> = {};
  const exerciseStatuses: Record<string, string> = {};
  let globalResetAt: string | null = null;
  const keepLatest = (target: Record<string, string>, key: string, value: string) => {
    if (!target[key] || timestampMs(value) > timestampMs(target[key])) target[key] = value;
  };

  for (const [key, deletedAt] of Object.entries(ledger)) {
    if (key.startsWith('reset::')) {
      if (!globalResetAt || timestampMs(deletedAt) > timestampMs(globalResetAt)) {
        globalResetAt = deletedAt;
      }
    } else if (key.startsWith('status::')) {
      const rest = key.slice('status::'.length);
      const separator = rest.lastIndexOf('::');
      if (separator > 0) keepLatest(exerciseStatuses, rest.slice(0, separator), deletedAt);
    } else if (key.startsWith('set::')) {
      const rest = key.slice('set::'.length);
      const timestampSeparator = rest.lastIndexOf('::');
      const identity = timestampSeparator > 0 ? rest.slice(0, timestampSeparator) : '';
      const setSeparator = identity.lastIndexOf('::');
      if (setSeparator > 0) {
        const exerciseId = identity.slice(0, setSeparator);
        const setNumber = identity.slice(setSeparator + 2);
        exerciseSets[exerciseId] = { ...(exerciseSets[exerciseId] || {}) };
        keepLatest(exerciseSets[exerciseId], setNumber, deletedAt);
      }
    } else if (key.startsWith('feedback::')) {
      const rest = key.slice('feedback::'.length);
      const timestampSeparator = rest.lastIndexOf('::');
      if (timestampSeparator > 0) {
        keepLatest(exerciseFeedback, rest.slice(0, timestampSeparator), deletedAt);
      }
    } else if (key.startsWith('pain::')) {
      const rest = key.slice('pain::'.length);
      const eventSeparator = rest.indexOf('::');
      const timestampSeparator = rest.lastIndexOf('::');
      if (eventSeparator > 0 && timestampSeparator > eventSeparator) {
        const exerciseId = rest.slice(0, eventSeparator);
        const eventKey = rest.slice(eventSeparator + 2, timestampSeparator);
        painEvents[exerciseId] = { ...(painEvents[exerciseId] || {}) };
        keepLatest(painEvents[exerciseId], eventKey, deletedAt);
      }
    }
  }
  return { exerciseSets, exerciseFeedback, painEvents, exerciseStatuses, globalResetAt };
}

function mergeNestedDeletionTimestampMaps(
  localRaw: Record<string, Record<string, string>> | undefined,
  remoteRaw: Record<string, Record<string, string>> | undefined
): Record<string, Record<string, string>> {
  const merged: Record<string, Record<string, string>> = {};
  for (const exerciseId of new Set([
    ...Object.keys(localRaw || {}),
    ...Object.keys(remoteRaw || {}),
  ])) {
    const entries = mergeDeletionTimestampMaps(
      localRaw?.[exerciseId],
      remoteRaw?.[exerciseId]
    );
    if (Object.keys(entries).length > 0) merged[exerciseId] = entries;
  }
  return merged;
}

interface ExerciseStatusMergeResult {
  versions: Record<string, ExerciseStatusVersion>;
  completedExerciseIds: string[];
  skippedExerciseIds: string[];
}

function resolveExerciseStatusSnapshot(state: TodayState): ExerciseStatusMergeResult {
  const versions: Record<string, ExerciseStatusVersion> = {
    ...(state.exerciseStatusVersions || {}),
  };
  const deletionInfo = expandTodayStateDeletionLedger(state.deletionLedger || {});
  const statusDeletions = deletionInfo.exerciseStatuses;
  const completed = new Set<string>();
  const skipped = new Set<string>();
  const allIds = new Set([
    ...Object.keys(versions),
    ...Object.keys(statusDeletions),
    ...(state.completedExerciseIds || []),
    ...(state.skippedExerciseIds || []),
  ]);
  for (const id of allIds) {
    const version = versions[id] || (
      (state.completedExerciseIds || []).includes(id)
        ? { status: 'completed' as const, updatedAt: '1970-01-01T00:00:00.000Z' }
        : (state.skippedExerciseIds || []).includes(id)
          ? { status: 'skipped' as const, updatedAt: '1970-01-01T00:00:00.000Z' }
          : undefined
    );
    const specificDeletedAt = statusDeletions[id];
    const deletedAt =
      timestampMs(deletionInfo.globalResetAt) > timestampMs(specificDeletedAt)
        ? deletionInfo.globalResetAt || undefined
        : specificDeletedAt;
    const effectiveVersion =
      deletedAt && timestampMs(deletedAt) >= timestampMs(version?.updatedAt)
        ? { status: 'unconfirmed' as const, updatedAt: deletedAt }
        : version;
    if (effectiveVersion) versions[id] = effectiveVersion;
    if (effectiveVersion?.status === 'completed') completed.add(id);
    if (effectiveVersion?.status === 'skipped') skipped.add(id);
  }
  return {
    versions,
    completedExerciseIds: Array.from(completed),
    skippedExerciseIds: Array.from(skipped).filter(id => !completed.has(id)),
  };
}

function mergeExerciseStatusVersions(
  localToday: TodayState,
  remoteToday: Partial<TodayState>,
  preferRemoteOnConflict: boolean
): ExerciseStatusMergeResult {
  const remoteState = {
    ...localToday,
    ...remoteToday,
    completedExerciseIds: remoteToday.completedExerciseIds || [],
    skippedExerciseIds: remoteToday.skippedExerciseIds || [],
    exerciseStatusVersions: remoteToday.exerciseStatusVersions || {},
  } as TodayState;
  const localSnapshot = resolveExerciseStatusSnapshot(localToday);
  const remoteSnapshot = resolveExerciseStatusSnapshot(remoteState);
  const versions: Record<string, ExerciseStatusVersion> = {};
  const completed = new Set<string>();
  const skipped = new Set<string>();
  const allIds = new Set([
    ...Object.keys(localSnapshot.versions),
    ...Object.keys(remoteSnapshot.versions),
    ...localSnapshot.completedExerciseIds,
    ...localSnapshot.skippedExerciseIds,
    ...remoteSnapshot.completedExerciseIds,
    ...remoteSnapshot.skippedExerciseIds,
  ]);

  for (const id of allIds) {
    const localVersion = localSnapshot.versions[id] ||
      (localSnapshot.completedExerciseIds.includes(id)
        ? { status: 'completed' as const, updatedAt: '1970-01-01T00:00:00.000Z' }
        : localSnapshot.skippedExerciseIds.includes(id)
          ? { status: 'skipped' as const, updatedAt: '1970-01-01T00:00:00.000Z' }
          : undefined);
    const remoteVersion = remoteSnapshot.versions[id] ||
      (remoteSnapshot.completedExerciseIds.includes(id)
        ? { status: 'completed' as const, updatedAt: '1970-01-01T00:00:00.000Z' }
        : remoteSnapshot.skippedExerciseIds.includes(id)
          ? { status: 'skipped' as const, updatedAt: '1970-01-01T00:00:00.000Z' }
          : undefined);

    let winner: ExerciseStatusVersion | undefined;
    if (!localVersion) winner = remoteVersion;
    else if (!remoteVersion) winner = localVersion;
    else if (timestampMs(localVersion.updatedAt) === timestampMs(remoteVersion.updatedAt)) {
      winner = preferRemoteOnConflict ? remoteVersion : localVersion;
    } else {
      winner = timestampMs(remoteVersion.updatedAt) > timestampMs(localVersion.updatedAt)
        ? remoteVersion
        : localVersion;
    }
    if (!winner) continue;

    const hasExplicitVersion = Boolean(localSnapshot.versions[id] || remoteSnapshot.versions[id]);
    if (!hasExplicitVersion) {
      // Preserve the legacy rule: completed wins over skipped when neither side has versions.
      if (
        localSnapshot.completedExerciseIds.includes(id) ||
        remoteSnapshot.completedExerciseIds.includes(id)
      ) completed.add(id);
      else if (
        localSnapshot.skippedExerciseIds.includes(id) ||
        remoteSnapshot.skippedExerciseIds.includes(id)
      ) skipped.add(id);
      continue;
    }

    versions[id] = winner;
    if (winner.status === 'completed') completed.add(id);
    if (winner.status === 'skipped') skipped.add(id);
  }

  return {
    versions,
    completedExerciseIds: Array.from(completed),
    skippedExerciseIds: Array.from(skipped).filter(id => !completed.has(id)),
  };
}

function mergeExerciseSetsMaps(
  localSetsRaw: Record<string, PerformedSetRecord[]> | undefined,
  remoteSetsRaw: Record<string, PerformedSetRecord[]> | undefined,
  preferRemoteOnConflict: boolean,
  deletedSets: Record<string, Record<string, string>>,
  globalResetAt: string | null = null
): Record<string, PerformedSetRecord[]> {
  const localSets = sanitizeExerciseSetsMap(localSetsRaw);
  const remoteSets = sanitizeExerciseSetsMap(remoteSetsRaw);
  const allExerciseIds = new Set([...Object.keys(localSets), ...Object.keys(remoteSets)]);
  const merged: Record<string, PerformedSetRecord[]> = {};

  for (const exId of allExerciseIds) {
    const lList = localSets[exId] || [];
    const rList = remoteSets[exId] || [];
    const bySetNum = new Map<number, PerformedSetRecord>();
    for (const setNumber of new Set([
      ...lList.map(item => item.setNumber),
      ...rList.map(item => item.setNumber),
    ])) {
      const l = lList.find(item => item.setNumber === setNumber);
      const r = rList.find(item => item.setNumber === setNumber);
      let winner: PerformedSetRecord | undefined;
      if (!l) winner = r;
      else if (!r) winner = l;
      else {
        const lAt = timestampMs(l.updatedAt);
        const rAt = timestampMs(r.updatedAt);
        if (lAt === rAt) winner = mergeSetRecordPair(l, r, preferRemoteOnConflict);
        else winner = rAt > lAt ? r : l;
      }
      if (!winner) continue;
      const deletedAt = Math.max(
        timestampMs(deletedSets[exId]?.[String(setNumber)]),
        timestampMs(globalResetAt)
      );
      const itemAt = timestampMs(winner.updatedAt);
      if (deletedAt >= itemAt && deletedAt > 0) continue;
      bySetNum.set(setNumber, winner);
    }

    const sorted = Array.from(bySetNum.values())
      .sort((a, b) => a.setNumber - b.setNumber)
      .slice(0, 30);
    if (sorted.length > 0) merged[exId] = sorted;
  }

  return merged;
}

function painEventKey(e: ExercisePainEvent): string {
  return `${e.location}|${e.side}|${e.intensity}|${e.onset}|${e.setNumber ?? ''}|${e.note ?? ''}`;
}

function mergeExerciseFeedbackMaps(
  localFbRaw: Record<string, ExerciseExecutionFeedback> | undefined,
  remoteFbRaw: Record<string, ExerciseExecutionFeedback> | undefined,
  preferRemoteOnConflict: boolean,
  deletedFeedback: Record<string, string>,
  deletedPainEvents: Record<string, Record<string, string>>,
  globalResetAt: string | null = null
): Record<string, ExerciseExecutionFeedback> {
  const localFb = sanitizeExerciseFeedbackMap(localFbRaw);
  const remoteFb = sanitizeExerciseFeedbackMap(remoteFbRaw);
  const allExerciseIds = new Set([...Object.keys(localFb), ...Object.keys(remoteFb)]);
  const merged: Record<string, ExerciseExecutionFeedback> = {};

  for (const exId of allExerciseIds) {
    const l = localFb[exId];
    const r = remoteFb[exId];
    const lTs = l?.updatedAt || '1970-01-01T00:00:00.000Z';
    const rTs = r?.updatedAt || '1970-01-01T00:00:00.000Z';
    const deletedAt = Math.max(timestampMs(deletedFeedback[exId]), timestampMs(globalResetAt));
    const latestFeedbackAt = Math.max(timestampMs(lTs), timestampMs(rTs));
    if (deletedAt > 0 && deletedAt >= latestFeedbackAt) continue;
    if (!l && !r) continue;

    const remoteWinsScalar =
      timestampMs(rTs) === timestampMs(lTs)
        ? preferRemoteOnConflict
        : timestampMs(rTs) > timestampMs(lTs);
    const primary = remoteWinsScalar ? (r || l)! : (l || r)!;
    const secondary = remoteWinsScalar ? l : r;

    const painMap = new Map<string, { event: ExercisePainEvent; updatedAtMs: number }>();
    const addEvents = (
      events: ExercisePainEvent[] | undefined
    ) => {
      for (const event of events || []) {
        const key = painEventKey(event);
        const updatedAtMs = timestampMs(event.updatedAt);
        const existing = painMap.get(key);
        if (!existing || updatedAtMs >= existing.updatedAtMs) {
          painMap.set(key, { event, updatedAtMs });
        }
      }
    };
    if (remoteWinsScalar) {
      addEvents(l?.painEvents);
      addEvents(r?.painEvents);
    } else {
      addEvents(r?.painEvents);
      addEvents(l?.painEvents);
    }

    const mergedPainEvents = Array.from(painMap.entries())
      .filter(([key, value]) => {
        const deletedEventAt = Math.max(
          timestampMs(deletedPainEvents[exId]?.[key]),
          timestampMs(globalResetAt)
        );
        return deletedEventAt === 0 || value.updatedAtMs > deletedEventAt;
      })
      .map(([, value]) => value.event)
      .slice(0, 20);

    const latestUpdatedAt = timestampMs(lTs) >= timestampMs(rTs) ? lTs : rTs;
    const hasExerciseInducedPain = mergedPainEvents.some(
      event =>
        (event.onset === 'during_exercise' || event.onset === 'after_exercise') &&
        event.intensity > 0
    );

    const combined: ExerciseExecutionFeedback = {
      ...(primary.rpe !== undefined
        ? { rpe: primary.rpe }
        : secondary?.rpe !== undefined
          ? { rpe: secondary.rpe }
          : {}),
      ...(primary.executionQuality !== undefined
        ? { executionQuality: primary.executionQuality }
        : secondary?.executionQuality !== undefined
          ? { executionQuality: secondary.executionQuality }
          : {}),
      ...(primary.painRating !== undefined
        ? { painRating: primary.painRating }
        : secondary?.painRating !== undefined
          ? { painRating: secondary.painRating }
          : {}),
      ...(mergedPainEvents.length > 0 ? { painEvents: mergedPainEvents } : {}),
      ...(primary.explicitPainFreeConfirmed === true && !hasExerciseInducedPain
        ? { explicitPainFreeConfirmed: true }
        : secondary?.explicitPainFreeConfirmed === true && !hasExerciseInducedPain
          ? { explicitPainFreeConfirmed: true }
          : {}),
      ...(latestUpdatedAt ? { updatedAt: latestUpdatedAt } : {}),
    };
    const clean = sanitizeExerciseExecutionFeedback(combined);
    if (clean) merged[exId] = clean;
  }

  return merged;
}

function normalizeSessionStartedAt(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (trimmed.length < 10 || trimmed.length > 40) return null;
  return trimmed;
}

function pickEarlierSessionStartedAt(localVal: unknown, remoteVal: unknown): string | null {
  const l = normalizeSessionStartedAt(localVal);
  const r = normalizeSessionStartedAt(remoteVal);
  if (l && r) return l <= r ? l : r;
  return l || r || null;
}

/**
 * Safe TodayState merge across local and server/cloud sources.
 * Prevents the cross-device stale ID leak where two different workouts on the same dateKey
 * had their completedExerciseIds blindly Set-unioned together, and safely merges
 * Phase 5.1 per-set tracking (`exerciseSets`) and live feedback (`exerciseFeedback`).
 */
export function mergeTodayStatesSafely(
  localToday: TodayState,
  remoteToday: Partial<TodayState> | null | undefined,
  currentZagrebDate: string,
  preferRemoteOnConflict = false
): TodayState {
  const localUpdatedAtCandidate = normalizeSessionStartedAt(localToday.updatedAt);
  const remoteUpdatedAtCandidate = normalizeSessionStartedAt(remoteToday?.updatedAt);
  const localUpdatedMs = localUpdatedAtCandidate ? Date.parse(localUpdatedAtCandidate) : Number.NaN;
  const remoteUpdatedMs = remoteUpdatedAtCandidate ? Date.parse(remoteUpdatedAtCandidate) : Number.NaN;
  const localUpdatedAt = Number.isFinite(localUpdatedMs) ? localUpdatedAtCandidate : null;
  const remoteUpdatedAt = Number.isFinite(remoteUpdatedMs) ? remoteUpdatedAtCandidate : null;
  const mergedUpdatedAt =
    localUpdatedAt && remoteUpdatedAt
      ? (localUpdatedMs >= remoteUpdatedMs ? localUpdatedAt : remoteUpdatedAt)
      : localUpdatedAt || remoteUpdatedAt || undefined;

  if (!remoteToday || remoteToday.dateKey !== currentZagrebDate) {
    if (localToday.dateKey === currentZagrebDate) {
      // Re-run as a self-merge so local deletion markers are applied even without a
      // matching cloud root document (for example after a date/session handoff).
      return mergeTodayStatesSafely(localToday, localToday, currentZagrebDate, false);
    }
    const cleanSets = sanitizeExerciseSetsMap(localToday.exerciseSets);
    const cleanFeedback = sanitizeExerciseFeedbackMap(localToday.exerciseFeedback);
    const cleanStartedAt = normalizeSessionStartedAt(localToday.sessionStartedAt);
    return {
      ...localToday,
      skippedExerciseIds: localToday.skippedExerciseIds || [],
      workoutId: localToday.workoutId ?? null,
      ...(localToday.exerciseSets !== undefined || Object.keys(cleanSets).length > 0
        ? { exerciseSets: cleanSets }
        : {}),
      ...(localToday.exerciseFeedback !== undefined || Object.keys(cleanFeedback).length > 0
        ? { exerciseFeedback: cleanFeedback }
        : {}),
      ...(localToday.sessionStartedAt !== undefined || cleanStartedAt !== null
        ? { sessionStartedAt: cleanStartedAt }
        : {}),
    };
  }

  const localWid = localToday.workoutId || null;
  const remoteWid = remoteToday.workoutId || null;
  const localSwap = localToday.customWorkoutSwap || null;
  const remoteSwap = remoteToday.customWorkoutSwap || null;
  const localAiId = localToday.customAiWorkout?.id || null;
  const remoteAiId = remoteToday.customAiWorkout?.id || null;

  // A date-wide reset makes a null workoutId an explicit choice, not an unassigned
  // legacy value. Treat it as a conflict so an older active session cannot reclaim the day.
  const localResetAt = timestampMs(
    expandTodayStateDeletionLedger(localToday.deletionLedger || {}).globalResetAt
  );
  const remoteResetAt = timestampMs(
    expandTodayStateDeletionLedger(remoteToday.deletionLedger || {}).globalResetAt
  );
  const workoutIdsConflict = Boolean(
    (localWid && remoteWid && localWid !== remoteWid) ||
      (!localWid && remoteWid && localResetAt > 0) ||
      (localWid && !remoteWid && remoteResetAt > 0)
  );
  const customSwapConflict = Boolean(
    (localSwap && remoteSwap && localSwap !== remoteSwap) ||
      (localAiId && remoteAiId && localAiId !== remoteAiId) ||
      (Boolean(localAiId) !== Boolean(remoteAiId) && (localToday.completedExerciseIds.length > 0 || (remoteToday.completedExerciseIds?.length || 0) > 0))
  );

  const mergedDeletionLedger = mergeDeletionTimestampMaps(
    localToday.deletionLedger,
    remoteToday.deletionLedger
  );
  const ledgerDeletions = expandTodayStateDeletionLedger(mergedDeletionLedger);

  if (workoutIdsConflict || customSwapConflict) {
    const localResetAt = timestampMs(
      expandTodayStateDeletionLedger(localToday.deletionLedger || {}).globalResetAt
    );
    const remoteResetAt = timestampMs(
      expandTodayStateDeletionLedger(remoteToday.deletionLedger || {}).globalResetAt
    );
    const localResetOverridesRemote =
      localResetAt > 0 && localResetAt >= remoteUpdatedMs;
    const remoteResetOverridesLocal =
      remoteResetAt > 0 && remoteResetAt >= localUpdatedMs;
    let useRemote = preferRemoteOnConflict;
    if (localResetOverridesRemote && !remoteResetOverridesLocal) useRemote = false;
    else if (remoteResetOverridesLocal && !localResetOverridesRemote) useRemote = true;
    else if (localResetOverridesRemote && remoteResetOverridesLocal && localResetAt !== remoteResetAt) {
      useRemote = remoteResetAt > localResetAt;
    }

    const selected = (useRemote ? remoteToday : localToday) as TodayState;
    const selectedWithMergedMarkers: TodayState = {
      ...selected,
      dateKey: currentZagrebDate,
      deletionLedger: mergedDeletionLedger,
      deletedExerciseSets: mergeNestedDeletionTimestampMaps(
        mergeNestedDeletionTimestampMaps(localToday.deletedExerciseSets, remoteToday.deletedExerciseSets),
        ledgerDeletions.exerciseSets
      ),
      deletedExerciseFeedback: mergeDeletionTimestampMaps(
        mergeDeletionTimestampMaps(localToday.deletedExerciseFeedback, remoteToday.deletedExerciseFeedback),
        ledgerDeletions.exerciseFeedback
      ),
      exerciseReplacementVersions: mergeDeletionTimestampMaps(
        localToday.exerciseReplacementVersions,
        remoteToday.exerciseReplacementVersions
      ),
      deletedExerciseReplacements: mergeDeletionTimestampMaps(
        localToday.deletedExerciseReplacements,
        remoteToday.deletedExerciseReplacements
      ),
      deletedPainEvents: mergeNestedDeletionTimestampMaps(
        mergeNestedDeletionTimestampMaps(localToday.deletedPainEvents, remoteToday.deletedPainEvents),
        ledgerDeletions.painEvents
      ),
    };
    // Self-merge the selected workout with the combined date ledger. This applies a
    // date-wide reset to stale child records without unioning data from another workout.
    return mergeTodayStatesSafely(
      selectedWithMergedMarkers,
      selectedWithMergedMarkers,
      currentZagrebDate,
      false
    );
  }

  const localStatusState = { ...localToday, deletionLedger: mergedDeletionLedger };
  const remoteStatusState = { ...remoteToday, deletionLedger: mergedDeletionLedger };
  const mergedStatus = mergeExerciseStatusVersions(
    localStatusState,
    remoteStatusState,
    preferRemoteOnConflict
  );
  const mergedStatusVersions = mergedStatus.versions;
  const mergedCompleted = mergedStatus.completedExerciseIds;
  const mergedSkipped = mergedStatus.skippedExerciseIds;
  const mergedDeletedExerciseSets = mergeNestedDeletionTimestampMaps(
    mergeNestedDeletionTimestampMaps(localToday.deletedExerciseSets, remoteToday.deletedExerciseSets),
    ledgerDeletions.exerciseSets
  );
  const mergedDeletedExerciseFeedback = mergeDeletionTimestampMaps(
    mergeDeletionTimestampMaps(localToday.deletedExerciseFeedback, remoteToday.deletedExerciseFeedback),
    ledgerDeletions.exerciseFeedback
  );
  const mergedDeletedPainEvents = mergeNestedDeletionTimestampMaps(
    mergeNestedDeletionTimestampMaps(localToday.deletedPainEvents, remoteToday.deletedPainEvents),
    ledgerDeletions.painEvents
  );

  const mergedSets = mergeExerciseSetsMaps(
    localToday.exerciseSets,
    remoteToday.exerciseSets,
    preferRemoteOnConflict,
    mergedDeletedExerciseSets,
    ledgerDeletions.globalResetAt
  );
  const mergedFeedback = mergeExerciseFeedbackMaps(
    localToday.exerciseFeedback,
    remoteToday.exerciseFeedback,
    preferRemoteOnConflict,
    mergedDeletedExerciseFeedback,
    mergedDeletedPainEvents,
    ledgerDeletions.globalResetAt
  );
  const globalResetAtMs = timestampMs(ledgerDeletions.globalResetAt);
  const mergedReplacementVersions = mergeDeletionTimestampMaps(
    localToday.exerciseReplacementVersions,
    remoteToday.exerciseReplacementVersions
  );
  const mergedDeletedExerciseReplacements = mergeDeletionTimestampMaps(
    mergeDeletionTimestampMaps(
      localToday.deletedExerciseReplacements,
      remoteToday.deletedExerciseReplacements
    ),
    Object.fromEntries(
      Object.entries(mergedDeletionLedger)
        .filter(([key]) => key.startsWith('reset::'))
        .map(([key, value]) => [key, value])
    )
  );
  const replacementIds = new Set([
    ...Object.keys(localToday.exerciseReplacements || {}),
    ...Object.keys(remoteToday.exerciseReplacements || {}),
    ...Object.keys(mergedReplacementVersions),
    ...Object.keys(mergedDeletedExerciseReplacements),
  ]);
  const mergedExerciseReplacements: Record<string, ExerciseItem> = {};
  for (const originalId of replacementIds) {
    const localReplacement = localToday.exerciseReplacements?.[originalId];
    const remoteReplacement = remoteToday.exerciseReplacements?.[originalId];
    const localVersion = timestampMs(
      localToday.exerciseReplacementVersions?.[originalId] ||
      (localReplacement ? localToday.updatedAt : undefined)
    );
    const remoteVersion = timestampMs(
      remoteToday.exerciseReplacementVersions?.[originalId] ||
      (remoteReplacement ? remoteToday.updatedAt : undefined)
    );
    const deletedAt = Math.max(
      timestampMs(mergedDeletedExerciseReplacements[originalId]),
      globalResetAtMs
    );
    const useRemoteReplacement = remoteVersion > localVersion ||
      (remoteVersion === localVersion && preferRemoteOnConflict);
    const candidate = useRemoteReplacement ? remoteReplacement : localReplacement;
    const candidateVersion = useRemoteReplacement ? remoteVersion : localVersion;
    if (candidate && candidateVersion > deletedAt) {
      mergedExerciseReplacements[originalId] = candidate;
    }
  }
  const localSessionStartedAt = normalizeSessionStartedAt(localToday.sessionStartedAt);
  const remoteSessionStartedAt = normalizeSessionStartedAt(remoteToday.sessionStartedAt);
  const localSessionIsAfterReset =
    globalResetAtMs === 0 ||
    (localSessionStartedAt !== null && timestampMs(localSessionStartedAt) > globalResetAtMs);
  const remoteSessionIsAfterReset =
    globalResetAtMs === 0 ||
    (remoteSessionStartedAt !== null && timestampMs(remoteSessionStartedAt) > globalResetAtMs);
  const localExerciseReps = localSessionIsAfterReset ? localToday.exerciseReps || {} : {};
  const remoteExerciseReps = remoteSessionIsAfterReset ? remoteToday.exerciseReps || {} : {};
  const mergedExerciseReps = preferRemoteOnConflict
    ? { ...localExerciseReps, ...remoteExerciseReps }
    : { ...remoteExerciseReps, ...localExerciseReps };
  const mergedWarmupCompleted = Boolean(
    (localSessionIsAfterReset && localToday.warmupCompleted) ||
      (remoteSessionIsAfterReset && remoteToday.warmupCompleted)
  );
  const mergedStartedAt = pickEarlierSessionStartedAt(
    localSessionIsAfterReset ? localSessionStartedAt : null,
    remoteSessionIsAfterReset ? remoteSessionStartedAt : null
  );

  return {
    dateKey: currentZagrebDate,
    ...(mergedUpdatedAt ? { updatedAt: mergedUpdatedAt } : {}),
    workoutId: localWid || remoteWid || null,
    completedExerciseIds: mergedCompleted,
    skippedExerciseIds: mergedSkipped,
    ...(Object.keys(mergedStatusVersions).length > 0
      ? { exerciseStatusVersions: mergedStatusVersions }
      : {}),
    ...(Object.keys(mergedDeletionLedger).length > 0
      ? { deletionLedger: mergedDeletionLedger }
      : {}),
    ...(Object.keys(mergedDeletedExerciseSets).length > 0
      ? { deletedExerciseSets: mergedDeletedExerciseSets }
      : {}),
    ...(Object.keys(mergedDeletedExerciseFeedback).length > 0
      ? { deletedExerciseFeedback: mergedDeletedExerciseFeedback }
      : {}),
    ...(Object.keys(mergedDeletedPainEvents).length > 0
      ? { deletedPainEvents: mergedDeletedPainEvents }
      : {}),
    exerciseReps: mergedExerciseReps,
    exerciseReplacements: mergedExerciseReplacements,
    ...(Object.keys(mergedReplacementVersions).length > 0
      ? { exerciseReplacementVersions: mergedReplacementVersions }
      : {}),
    ...(Object.keys(mergedDeletedExerciseReplacements).length > 0
      ? { deletedExerciseReplacements: mergedDeletedExerciseReplacements }
      : {}),
    ...(Object.keys(mergedSets).length > 0 ? { exerciseSets: mergedSets } : {}),
    ...(Object.keys(mergedFeedback).length > 0 ? { exerciseFeedback: mergedFeedback } : {}),
    ...(globalResetAtMs > 0
      ? { sessionStartedAt: mergedStartedAt }
      : mergedStartedAt !== null
        ? { sessionStartedAt: mergedStartedAt }
        : {}),
    customWorkoutSwap: localSwap || remoteSwap || null,
    customAiWorkout: localToday.customAiWorkout || remoteToday.customAiWorkout || null,
    warmupCompleted: mergedWarmupCompleted,
  };
}

/**
 * Pure TodayState updater for per-set records (Phase 5.3 + Phase 5.5).
 * - Sanitizes `nextSets` via `sanitizePerformedSetRecords` (enforces 1..30 sets, strict load, no L+R/bilateral mixing).
 * - Deletes the exercise key when no valid sets remain.
 * - NEVER auto-marks the exercise completed or skipped in `completedExerciseIds` / `skippedExerciseIds`.
 * - NEVER mutates legacy `exerciseReps`.
 * - Phase 5.5: If a previously saved set was deleted, preserves every pain event intact and unlinks
 *   ONLY the now-deleted `setNumber` reference (never deletes or alters pain intensity/location).
 */
export function applyExerciseSetsToTodayState(
  state: TodayState,
  exerciseId: string,
  nextSets: PerformedSetRecord[],
  nowIso = new Date().toISOString()
): TodayState {
  const previousSets = state.exerciseSets?.[exerciseId] || [];
  const cleanSets = sanitizePerformedSetRecords(nextSets);
  const previousByNumber = new Map(previousSets.map(item => [item.setNumber, item]));
  const nextByNumber = new Map((cleanSets || []).map(item => [item.setNumber, item]));
  const deletedExerciseSets = { ...(state.deletedExerciseSets || {}) };
  const deletionLedger = { ...(state.deletionLedger || {}) };
  const exerciseDeletions = { ...(deletedExerciseSets[exerciseId] || {}) };

  for (const previous of previousSets) {
    if (!nextByNumber.has(previous.setNumber)) {
      exerciseDeletions[String(previous.setNumber)] = nowIso;
      deletionLedger[`set::${exerciseId}::${previous.setNumber}::${nowIso}`] = nowIso;
    }
  }

  const versionedSets = (cleanSets || []).map(item => {
    const previous = previousByNumber.get(item.setNumber);
    if (!previous) return { ...item, updatedAt: item.updatedAt || nowIso };
    const previousComparable = { ...previous, updatedAt: undefined };
    const nextComparable = { ...item, updatedAt: undefined };
    const changed = JSON.stringify(previousComparable) !== JSON.stringify(nextComparable);
    const updatedAt = changed ? nowIso : previous.updatedAt || item.updatedAt;
    return {
      ...item,
      ...(updatedAt ? { updatedAt } : {}),
    };
  });

  const nextExerciseSets: Record<string, PerformedSetRecord[]> = {
    ...(state.exerciseSets || {}),
  };
  if (versionedSets.length > 0) nextExerciseSets[exerciseId] = versionedSets;
  else delete nextExerciseSets[exerciseId];

  if (Object.keys(exerciseDeletions).length > 0) deletedExerciseSets[exerciseId] = exerciseDeletions;
  const existingFeedback = state.exerciseFeedback?.[exerciseId];
  const unlinkedFeedback = unlinkDeletedSetsFromFeedback(existingFeedback, previousSets, versionedSets);
  const nextFeedback = { ...(state.exerciseFeedback || {}) };
  if (unlinkedFeedback && unlinkedFeedback !== existingFeedback) {
    nextFeedback[exerciseId] = { ...unlinkedFeedback, updatedAt: nowIso };
  }

  return {
    ...state,
    exerciseSets: nextExerciseSets,
    exerciseFeedback: nextFeedback,
    deletedExerciseSets,
    deletionLedger,
    updatedAt: nowIso,
  };
}

