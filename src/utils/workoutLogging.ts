import {
  DailyWorkout,
  ExerciseExecutionFeedback,
  ExerciseItem,
  ExercisePainEvent,
  PainRatingSource,
  PerformedExerciseRecord,
  PerformedSetRecord,
  ReplacedExerciseLogEntry,
  TataWorkoutMode,
  WorkoutLog,
  WorkoutMetrics,
  TodayStateDeletionTombstone,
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
  sanitizeTodayStateDeletionTombstones,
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
      }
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
  const didStripStaleIds =
    uniqueStripped.length > 0 ||
    nextCompleted.length !== currentCompleted.length ||
    nextSkipped.length !== currentSkipped.length ||
    Object.keys(nextReps).length !== Object.keys(currentReps).length ||
    Object.keys(nextSets).length !== Object.keys(currentSets).length ||
    Object.keys(nextFeedback).length !== Object.keys(currentFeedback).length;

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
      ...(todayState.exerciseSets !== undefined || Object.keys(nextSets).length > 0
        ? { exerciseSets: nextSets }
        : {}),
      ...(todayState.exerciseFeedback !== undefined || Object.keys(nextFeedback).length > 0
        ? { exerciseFeedback: nextFeedback }
        : {}),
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
function mergeTodayStateDeletionTombstones(
  existing: TodayStateDeletionTombstone[] | undefined,
  additions: TodayStateDeletionTombstone[]
): TodayStateDeletionTombstone[] {
  return sanitizeTodayStateDeletionTombstones([...(existing || []), ...additions]);
}

export function trackTodayStateStatusChanges(
  previous: TodayState,
  next: TodayState,
  nowIso?: string
): TodayState {
  const timestamp = nowIso || new Date().toISOString();
  const previousCompleted = new Set(previous.completedExerciseIds || []);
  const nextCompleted = new Set(next.completedExerciseIds || []);
  const previousSkipped = new Set(previous.skippedExerciseIds || []);
  const nextSkipped = new Set(next.skippedExerciseIds || []);
  const statusGenerationIds = mergeExerciseStatusGenerationIdsMaps(
    previous.statusGenerationIds,
    next.statusGenerationIds
  );
  const deletionOps: TodayStateDeletionTombstone[] = [];

  for (const exerciseId of previousCompleted) {
    if (!nextCompleted.has(exerciseId)) {
      deletionOps.push({
        kind: 'exercise_status',
        exerciseId,
        workoutId: next.workoutId || previous.workoutId || null,
        elementId: `completed_${generateWorkoutSessionId(next.dateKey, exerciseId)}`,
        deletedAt: timestamp,
      });
    }
  }
  for (const exerciseId of previousSkipped) {
    if (!nextSkipped.has(exerciseId)) {
      deletionOps.push({
        kind: 'exercise_status',
        exerciseId,
        workoutId: next.workoutId || previous.workoutId || null,
        elementId: `skipped_${generateWorkoutSessionId(next.dateKey, exerciseId)}`,
        deletedAt: timestamp,
      });
    }
  }

  for (const exerciseId of nextCompleted) {
    if (!previousCompleted.has(exerciseId) || !statusGenerationIds[exerciseId]?.completed) {
      statusGenerationIds[exerciseId] = {
        ...(statusGenerationIds[exerciseId] || {}),
        completed: timestamp,
      };
    }
  }
  for (const exerciseId of nextSkipped) {
    if (!previousSkipped.has(exerciseId) || !statusGenerationIds[exerciseId]?.skipped) {
      statusGenerationIds[exerciseId] = {
        ...(statusGenerationIds[exerciseId] || {}),
        skipped: timestamp,
      };
    }
  }

  return {
    ...next,
    statusGenerationIds,
    deletionTombstones: mergeTodayStateDeletionTombstones(next.deletionTombstones, deletionOps),
  };
}

function makeTodayStateDeletionTombstone(
  state: TodayState,
  kind: TodayStateDeletionTombstone['kind'],
  exerciseId: string,
  identity: { elementId?: string; legacyKey?: string },
  deletedAt: string
): TodayStateDeletionTombstone {
  return {
    kind,
    exerciseId,
    workoutId: state.workoutId || null,
    ...identity,
    deletedAt,
  };
}

export function filterTodayStateElementsByTombstones<T extends Partial<TodayState>>(
  state: T,
  tombstones: TodayStateDeletionTombstone[]
): T {
  const relevant = tombstones.filter(item =>
    item.workoutId === (state.workoutId || null)
  );
  const setTombstones = relevant.filter(item => item.kind === 'set');
  const feedbackTombstones = relevant.filter(item => item.kind === 'feedback');
  const painTombstones = relevant.filter(item => item.kind === 'pain_event');
  const statusTombstones = relevant.filter(item => item.kind === 'exercise_status');
  const statusGenerationIds = sanitizeExerciseStatusGenerationIdsMap(state.statusGenerationIds);
  const completedDeletes = new Map<string, string>();
  const skippedDeletes = new Map<string, string>();
  for (const item of statusTombstones) {
    const statusKind = item.elementId?.startsWith('completed_')
      ? 'completed'
      : item.elementId?.startsWith('skipped_')
        ? 'skipped'
        : undefined;
    if (statusKind === 'completed') {
      const previous = completedDeletes.get(item.exerciseId);
      if (!previous || item.deletedAt > previous) completedDeletes.set(item.exerciseId, item.deletedAt);
    } else if (statusKind === 'skipped') {
      const previous = skippedDeletes.get(item.exerciseId);
      if (!previous || item.deletedAt > previous) skippedDeletes.set(item.exerciseId, item.deletedAt);
    }
  }
  const completedExerciseIds = (state.completedExerciseIds || []).filter(id => {
    const deletedAt = completedDeletes.get(id);
    const updatedAt = statusGenerationIds[id]?.completed;
    return !deletedAt || Boolean(updatedAt && updatedAt > deletedAt);
  });
  const skippedExerciseIds = (state.skippedExerciseIds || []).filter(id => {
    const deletedAt = skippedDeletes.get(id);
    const updatedAt = statusGenerationIds[id]?.skipped;
    return !deletedAt || Boolean(updatedAt && updatedAt > deletedAt);
  });

  const exerciseSets = sanitizeExerciseSetsMap(state.exerciseSets);
  for (const [exerciseId, sets] of Object.entries(exerciseSets)) {
    const exerciseTombstones = setTombstones.filter(item => item.exerciseId === exerciseId);
    const deletedIds = new Set(exerciseTombstones.map(item => item.elementId).filter(Boolean));
    const deletedLegacyKeys = new Set(
      exerciseTombstones.map(item => item.legacyKey).filter(Boolean)
    );
    const kept = sets.filter(set =>
      set.recordId
        ? !deletedIds.has(set.recordId)
        : !deletedLegacyKeys.has(`setNumber:${set.setNumber}`)
    );
    if (kept.length > 0) exerciseSets[exerciseId] = kept;
    else delete exerciseSets[exerciseId];
  }

  const exerciseFeedback = sanitizeExerciseFeedbackMap(state.exerciseFeedback);
  for (const [exerciseId, feedback] of Object.entries(exerciseFeedback)) {
    const feedbackDeletes = feedbackTombstones.filter(item => item.exerciseId === exerciseId);
    const feedbackDeleted = feedback.feedbackId
      ? feedbackDeletes.some(item => item.elementId === feedback.feedbackId)
      : feedbackDeletes.some(item => item.legacyKey === 'feedback');
    if (feedbackDeleted) {
      delete exerciseFeedback[exerciseId];
      continue;
    }

    const painDeletes = painTombstones.filter(item => item.exerciseId === exerciseId);
    if (painDeletes.length > 0 && feedback.painEvents?.length) {
      const keptEvents = feedback.painEvents.filter((event, index) => {
        if (event.eventId) return !painDeletes.some(item => item.elementId === event.eventId);
        const legacyIndex = event.eventIndex ?? event.legacyEventIndex ?? index;
        return !painDeletes.some(item => item.legacyKey === `eventIndex:${legacyIndex}`);
      });
      const cleaned = sanitizeExerciseExecutionFeedback({
        ...feedback,
        ...(keptEvents.length > 0 ? { painEvents: keptEvents } : { painEvents: undefined }),
      });
      if (cleaned) exerciseFeedback[exerciseId] = cleaned;
      else delete exerciseFeedback[exerciseId];
    }
  }

  return {
    ...state,
    ...(state.completedExerciseIds !== undefined || completedDeletes.size > 0 ? { completedExerciseIds } : {}),
    ...(state.skippedExerciseIds !== undefined || skippedDeletes.size > 0 ? { skippedExerciseIds } : {}),
    ...(state.statusGenerationIds !== undefined ? { statusGenerationIds } : {}),
    ...(state.exerciseSets !== undefined ? { exerciseSets } : {}),
    ...(state.exerciseFeedback !== undefined ? { exerciseFeedback } : {}),
  } as T;
}

function getPainEventIdentityKey(event: ExercisePainEvent): string {
  return `${event.location}|${event.side}|${event.intensity}|${event.onset}|${event.setNumber ?? ''}|${event.note ?? ''}`;
}

export function applyExerciseFeedbackToTodayState(
  state: TodayState,
  exId: string,
  nextEntry: ExerciseExecutionFeedback,
  nowIso?: string
): TodayState {
  const timestamp = nowIso || new Date().toISOString();
  const previous = state.exerciseFeedback?.[exId];
  const sanitizedWithoutTimestamp = sanitizeExerciseExecutionFeedback(nextEntry);
  const nextMap: Record<string, ExerciseExecutionFeedback> = {
    ...(state.exerciseFeedback || {}),
  };
  const deletionOps: TodayStateDeletionTombstone[] = [];

  if (!sanitizedWithoutTimestamp) {
    if (previous) {
      deletionOps.push(makeTodayStateDeletionTombstone(
        state, 'feedback', exId,
        previous.feedbackId ? { elementId: previous.feedbackId } : { legacyKey: 'feedback' },
        timestamp
      ));
      (previous.painEvents || []).forEach((event, index) => {
        deletionOps.push(makeTodayStateDeletionTombstone(
          state, 'pain_event', exId,
          event.eventId
            ? { elementId: event.eventId }
            : { legacyKey: `eventIndex:${event.eventIndex ?? event.legacyEventIndex ?? index}` },
          timestamp
        ));
      });
    }
    delete nextMap[exId];
    return {
      ...state,
      exerciseFeedback: nextMap,
      deletionTombstones: mergeTodayStateDeletionTombstones(state.deletionTombstones, deletionOps),
    };
  }

  const feedbackId = sanitizedWithoutTimestamp.feedbackId || previous?.feedbackId ||
    generateWorkoutSessionId(state.dateKey, `feedback_${exId}`);
  const previousEvents = previous?.painEvents || [];
  const usedPreviousEventIndexes = new Set<number>();
  const usedEventIndexes = new Set<number>();
  const nextPainEvents = (sanitizedWithoutTimestamp.painEvents || []).map((event, index) => {
    let previousIndex = -1;
    if (event.eventId) {
      previousIndex = previousEvents.findIndex((candidate, candidateIndex) =>
        candidate.eventId === event.eventId && !usedPreviousEventIndexes.has(candidateIndex)
      );
    } else {
      previousIndex = previousEvents.findIndex((candidate, candidateIndex) =>
        !usedPreviousEventIndexes.has(candidateIndex) &&
        getPainEventIdentityKey(candidate) === getPainEventIdentityKey(event)
      );
    }

    const prior = previousIndex >= 0 ? previousEvents[previousIndex] : undefined;
    if (previousIndex >= 0) usedPreviousEventIndexes.add(previousIndex);
    if (prior && !prior.eventId) {
      deletionOps.push(makeTodayStateDeletionTombstone(
        state, 'pain_event', exId,
        { legacyKey: `eventIndex:${prior.eventIndex ?? prior.legacyEventIndex ?? previousIndex}` },
        timestamp
      ));
    }
    let stableEventIndex = event.eventIndex ?? prior?.eventIndex ?? prior?.legacyEventIndex ?? previousIndex;
    if (
      stableEventIndex < 0 ||
      stableEventIndex >= MAX_PAIN_EVENTS_PER_EXERCISE ||
      usedEventIndexes.has(stableEventIndex)
    ) {
      stableEventIndex = Array.from({ length: MAX_PAIN_EVENTS_PER_EXERCISE }, (_, slot) => slot)
        .find(slot => !usedEventIndexes.has(slot)) ?? index;
    }
    usedEventIndexes.add(stableEventIndex);
    return {
      ...event,
      eventId: event.eventId || prior?.eventId || generateWorkoutSessionId(state.dateKey, `pain_${exId}`),
      eventIndex: stableEventIndex,
      ...(event.legacyEventIndex !== undefined ? { legacyEventIndex: event.legacyEventIndex } : {}),
    };
  });

  previousEvents.forEach((event, index) => {
    if (usedPreviousEventIndexes.has(index)) return;
    deletionOps.push(makeTodayStateDeletionTombstone(
      state, 'pain_event', exId,
      event.eventId
        ? { elementId: event.eventId }
        : { legacyKey: `eventIndex:${event.eventIndex ?? event.legacyEventIndex ?? index}` },
      timestamp
    ));
  });

  if (previous && !previous.feedbackId) {
    deletionOps.push(makeTodayStateDeletionTombstone(
      state, 'feedback', exId, { legacyKey: 'feedback' }, timestamp
    ));
  }

  const withTimestamp = sanitizeExerciseExecutionFeedback({
    ...sanitizedWithoutTimestamp,
    feedbackId,
    painEvents: nextPainEvents,
    updatedAt: sanitizedWithoutTimestamp.updatedAt || timestamp,
  });
  if (withTimestamp) {
    nextMap[exId] = withTimestamp;
  } else {
    delete nextMap[exId];
  }

  return {
    ...state,
    exerciseFeedback: nextMap,
    deletionTombstones: mergeTodayStateDeletionTombstones(state.deletionTombstones, deletionOps),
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

    const mergedPerformedExercises =
      canMergeSameTodayEdits && Array.isArray(existingCompletedLog.performedExercises)
        ? existingCompletedLog.performedExercises.map(row => {
            const explicitSets = sanitizePerformedSetRecords(
              (exerciseSets ?? todayState.exerciseSets)?.[row.exerciseId]
            );
            const explicitFb = sanitizeExerciseExecutionFeedback(
              (exerciseFeedback ?? todayState.exerciseFeedback)?.[row.exerciseId]
            );
            const nextSets = explicitSets && explicitSets.length > 0 ? explicitSets : row.sets;
            const nextPainEvents =
              explicitFb?.painEvents && explicitFb.painEvents.length > 0
                ? explicitFb.painEvents
                : row.painEvents;
            const nextRpe = explicitFb?.rpe !== undefined ? explicitFb.rpe : row.rpe;
            const nextQuality =
              explicitFb?.executionQuality !== undefined
                ? explicitFb.executionQuality
                : row.executionQuality;

            let nextPainRating = row.painRating;
            let nextPainSource = row.painRatingSource;
            if (explicitFb) {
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
                }
              }
            }

            return {
              ...row,
              ...(nextSets ? { sets: nextSets } : {}),
              ...(nextPainEvents ? { painEvents: nextPainEvents } : {}),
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
  const localTs = localSet.updatedAt || localSet.completedAt || '';
  const remoteTs = remoteSet.updatedAt || remoteSet.completedAt || '';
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

function mergeExerciseSetsMaps(
  localSetsRaw: Record<string, PerformedSetRecord[]> | undefined,
  remoteSetsRaw: Record<string, PerformedSetRecord[]> | undefined,
  preferRemoteOnConflict: boolean
): Record<string, PerformedSetRecord[]> {
  const localSets = sanitizeExerciseSetsMap(localSetsRaw);
  const remoteSets = sanitizeExerciseSetsMap(remoteSetsRaw);
  const allExerciseIds = new Set([...Object.keys(localSets), ...Object.keys(remoteSets)]);
  const merged: Record<string, PerformedSetRecord[]> = {};

  for (const exId of allExerciseIds) {
    const lList = localSets[exId];
    const rList = remoteSets[exId];
    if (!lList) {
      merged[exId] = rList;
      continue;
    }
    if (!rList) {
      merged[exId] = lList;
      continue;
    }

    const bySetNum = new Map<number, PerformedSetRecord>();
    for (const s of lList) bySetNum.set(s.setNumber, s);
    for (const r of rList) {
      const existing = bySetNum.get(r.setNumber);
      if (!existing) {
        bySetNum.set(r.setNumber, r);
      } else {
        bySetNum.set(r.setNumber, mergeSetRecordPair(existing, r, preferRemoteOnConflict));
      }
    }

    const sorted = Array.from(bySetNum.values())
      .sort((a, b) => a.setNumber - b.setNumber)
      .slice(0, 30);
    if (sorted.length > 0) {
      merged[exId] = sorted;
    }
  }

  return merged;
}

function painEventKey(e: ExercisePainEvent): string {
  return `${e.location}|${e.side}|${e.intensity}|${e.onset}|${e.setNumber ?? ''}|${e.note ?? ''}`;
}

export function mergeExerciseStatusGenerationIdsMaps(
  local: Record<string, { completed?: string; skipped?: string }> | undefined,
  remote: Record<string, { completed?: string; skipped?: string }> | undefined
): Record<string, { completed?: string; skipped?: string }> {
  const localClean = sanitizeExerciseStatusGenerationIdsMap(local);
  const remoteClean = sanitizeExerciseStatusGenerationIdsMap(remote);
  const result: Record<string, { completed?: string; skipped?: string }> = { ...localClean };
  for (const [exerciseId, remoteValue] of Object.entries(remoteClean)) {
    const current = result[exerciseId] || {};
    const completed =
      !current.completed || (remoteValue.completed && remoteValue.completed > current.completed)
        ? remoteValue.completed
        : current.completed;
    const skipped =
      !current.skipped || (remoteValue.skipped && remoteValue.skipped > current.skipped)
        ? remoteValue.skipped
        : current.skipped;
    result[exerciseId] = {
      ...(completed ? { completed } : {}),
      ...(skipped ? { skipped } : {}),
    };
  }
  return result;
}

function mergeExerciseFeedbackMaps(
  localFbRaw: Record<string, ExerciseExecutionFeedback> | undefined,
  remoteFbRaw: Record<string, ExerciseExecutionFeedback> | undefined,
  preferRemoteOnConflict: boolean
): Record<string, ExerciseExecutionFeedback> {
  const localFb = sanitizeExerciseFeedbackMap(localFbRaw);
  const remoteFb = sanitizeExerciseFeedbackMap(remoteFbRaw);
  const allExerciseIds = new Set([...Object.keys(localFb), ...Object.keys(remoteFb)]);
  const merged: Record<string, ExerciseExecutionFeedback> = {};

  for (const exId of allExerciseIds) {
    const l = localFb[exId];
    const r = remoteFb[exId];
    if (!l) {
      merged[exId] = r;
      continue;
    }
    if (!r) {
      merged[exId] = l;
      continue;
    }

    const lTs = l.updatedAt || '';
    const rTs = r.updatedAt || '';
    const remoteWinsScalar =
      lTs && rTs && lTs !== rTs
        ? rTs > lTs
        : rTs && !lTs
          ? true
          : lTs && !rTs
            ? false
            : preferRemoteOnConflict;

    const primary = remoteWinsScalar ? r : l;
    const secondary = remoteWinsScalar ? l : r;

    // Union-deduplicate painEvents so pain recorded on any device is never silently dropped
    const painMap = new Map<string, ExercisePainEvent>();
    for (const ev of [...(secondary.painEvents || []), ...(primary.painEvents || [])]) {
      painMap.set(painEventKey(ev), ev);
    }
    const mergedPainEvents = Array.from(painMap.values()).slice(0, 20);

    const latestUpdatedAt =
      lTs && rTs ? (rTs >= lTs ? rTs : lTs) : lTs || rTs || undefined;

    const hasExerciseInducedPain = mergedPainEvents.some(
      ev =>
        (ev.onset === 'during_exercise' || ev.onset === 'after_exercise') &&
        ev.intensity > 0
    );

    const combined: ExerciseExecutionFeedback = {
      ...(primary.feedbackId || secondary.feedbackId
        ? { feedbackId: primary.feedbackId || secondary.feedbackId }
        : {}),
      ...(primary.rpe !== undefined
        ? { rpe: primary.rpe }
        : secondary.rpe !== undefined
          ? { rpe: secondary.rpe }
          : {}),
      ...(primary.executionQuality !== undefined
        ? { executionQuality: primary.executionQuality }
        : secondary.executionQuality !== undefined
          ? { executionQuality: secondary.executionQuality }
          : {}),
      ...(primary.painRating !== undefined
        ? { painRating: primary.painRating }
        : secondary.painRating !== undefined
          ? { painRating: secondary.painRating }
          : {}),
      ...(mergedPainEvents.length > 0 ? { painEvents: mergedPainEvents } : {}),
      ...(primary.explicitPainFreeConfirmed === true && !hasExerciseInducedPain
        ? { explicitPainFreeConfirmed: true }
        : secondary.explicitPainFreeConfirmed === true && !hasExerciseInducedPain
          ? { explicitPainFreeConfirmed: true }
          : {}),
      ...(latestUpdatedAt ? { updatedAt: latestUpdatedAt } : {}),
    };

    const clean = sanitizeExerciseExecutionFeedback(combined);
    if (clean) {
      merged[exId] = clean;
    }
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
    const localTombstones = sanitizeTodayStateDeletionTombstones(localToday.deletionTombstones);
    const filteredLocal = filterTodayStateElementsByTombstones(localToday, localTombstones);
    const cleanSets = sanitizeExerciseSetsMap(filteredLocal.exerciseSets);
    const cleanFeedback = sanitizeExerciseFeedbackMap(filteredLocal.exerciseFeedback);
    const cleanStartedAt = normalizeSessionStartedAt(filteredLocal.sessionStartedAt);
    return {
      ...filteredLocal,
      deletionTombstones: localTombstones,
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

  // Two states are compatible for exercise-level union ONLY if they represent the same workout
  const workoutIdsConflict = Boolean(localWid && remoteWid && localWid !== remoteWid);
  const customSwapConflict = Boolean(
    (localSwap && remoteSwap && localSwap !== remoteSwap) ||
      (localAiId && remoteAiId && localAiId !== remoteAiId) ||
      (Boolean(localAiId) !== Boolean(remoteAiId) && (localToday.completedExerciseIds.length > 0 || (remoteToday.completedExerciseIds?.length || 0) > 0))
  );

  if (workoutIdsConflict || customSwapConflict) {
    if (preferRemoteOnConflict) {
      const remoteTombstones = sanitizeTodayStateDeletionTombstones(remoteToday.deletionTombstones);
      const filteredRemote = filterTodayStateElementsByTombstones(remoteToday, remoteTombstones);
      const remoteSets = sanitizeExerciseSetsMap(filteredRemote.exerciseSets);
      const remoteFeedback = sanitizeExerciseFeedbackMap(filteredRemote.exerciseFeedback);
      const remoteStartedAt = normalizeSessionStartedAt(filteredRemote.sessionStartedAt);
      return {
        dateKey: currentZagrebDate,
        deletionTombstones: remoteTombstones,
        ...(mergedUpdatedAt ? { updatedAt: mergedUpdatedAt } : {}),
        workoutId: remoteWid,
        completedExerciseIds: Array.from(new Set(remoteToday.completedExerciseIds || [])),
        skippedExerciseIds: Array.from(new Set(remoteToday.skippedExerciseIds || [])),
        exerciseReps: { ...(remoteToday.exerciseReps || {}) },
        exerciseReplacements: { ...(remoteToday.exerciseReplacements || {}) },
        ...(Object.keys(remoteSets).length > 0 ? { exerciseSets: remoteSets } : {}),
        ...(Object.keys(remoteFeedback).length > 0 ? { exerciseFeedback: remoteFeedback } : {}),
        ...(remoteStartedAt !== null ? { sessionStartedAt: remoteStartedAt } : {}),
        customWorkoutSwap: remoteSwap,
        customAiWorkout: remoteToday.customAiWorkout || null,
        warmupCompleted: Boolean(remoteToday.warmupCompleted),
      };
    }
    const localTombstones = sanitizeTodayStateDeletionTombstones(localToday.deletionTombstones);
    const filteredLocal = filterTodayStateElementsByTombstones(localToday, localTombstones);
    const localSets = sanitizeExerciseSetsMap(filteredLocal.exerciseSets);
    const localFeedback = sanitizeExerciseFeedbackMap(filteredLocal.exerciseFeedback);
    const localStartedAt = normalizeSessionStartedAt(filteredLocal.sessionStartedAt);
    return {
      ...filteredLocal,
      deletionTombstones: localTombstones,
      dateKey: currentZagrebDate,
      ...(mergedUpdatedAt ? { updatedAt: mergedUpdatedAt } : {}),
      workoutId: localWid,
      skippedExerciseIds: localToday.skippedExerciseIds || [],
      ...(localToday.exerciseSets !== undefined || Object.keys(localSets).length > 0
        ? { exerciseSets: localSets }
        : {}),
      ...(localToday.exerciseFeedback !== undefined || Object.keys(localFeedback).length > 0
        ? { exerciseFeedback: localFeedback }
        : {}),
      ...(localToday.sessionStartedAt !== undefined || localStartedAt !== null
        ? { sessionStartedAt: localStartedAt }
        : {}),
    };
  }

  const mergedTombstones = sanitizeTodayStateDeletionTombstones([
    ...(localToday.deletionTombstones || []),
    ...(remoteToday.deletionTombstones || []),
  ]);
  const effectiveWorkoutId = localWid || remoteWid || null;
  const filteredLocal = filterTodayStateElementsByTombstones(
    { ...localToday, workoutId: effectiveWorkoutId },
    mergedTombstones
  );
  const filteredRemote = filterTodayStateElementsByTombstones(
    { ...remoteToday, workoutId: effectiveWorkoutId },
    mergedTombstones
  );

  const mergedCompleted = Array.from(
    new Set([
      ...(filteredLocal.completedExerciseIds || []),
      ...(filteredRemote.completedExerciseIds || []),
    ])
  );
  const completedSet = new Set(mergedCompleted);
  const mergedSkipped = Array.from(
    new Set([
      ...(filteredLocal.skippedExerciseIds || []),
      ...(filteredRemote.skippedExerciseIds || []),
    ])
  ).filter(id => !completedSet.has(id));

  const mergedSets = mergeExerciseSetsMaps(
    filteredLocal.exerciseSets,
    filteredRemote.exerciseSets,
    preferRemoteOnConflict
  );
  const mergedFeedback = mergeExerciseFeedbackMaps(
    filteredLocal.exerciseFeedback,
    filteredRemote.exerciseFeedback,
    preferRemoteOnConflict
  );
  const mergedStatusUpdatedAt = mergeExerciseStatusGenerationIdsMaps(
    filteredLocal.statusGenerationIds,
    filteredRemote.statusGenerationIds
  );
  const mergedStartedAt = pickEarlierSessionStartedAt(
    localToday.sessionStartedAt,
    remoteToday.sessionStartedAt
  );

  return {
    dateKey: currentZagrebDate,
    ...(mergedUpdatedAt ? { updatedAt: mergedUpdatedAt } : {}),
    deletionTombstones: mergedTombstones,
    statusGenerationIds: mergedStatusUpdatedAt,
    workoutId: localWid || remoteWid || null,
    completedExerciseIds: mergedCompleted,
    skippedExerciseIds: mergedSkipped,
    exerciseReps: preferRemoteOnConflict
      ? { ...(localToday.exerciseReps || {}), ...(remoteToday.exerciseReps || {}) }
      : { ...(remoteToday.exerciseReps || {}), ...(localToday.exerciseReps || {}) },
    exerciseReplacements: preferRemoteOnConflict
      ? { ...(localToday.exerciseReplacements || {}), ...(remoteToday.exerciseReplacements || {}) }
      : { ...(remoteToday.exerciseReplacements || {}), ...(localToday.exerciseReplacements || {}) },
    ...(Object.keys(mergedSets).length > 0 ? { exerciseSets: mergedSets } : {}),
    ...(Object.keys(mergedFeedback).length > 0 ? { exerciseFeedback: mergedFeedback } : {}),
    ...(mergedStartedAt !== null ? { sessionStartedAt: mergedStartedAt } : {}),
    customWorkoutSwap: localSwap || remoteSwap || null,
    customAiWorkout: localToday.customAiWorkout || remoteToday.customAiWorkout || null,
    warmupCompleted: Boolean(localToday.warmupCompleted || remoteToday.warmupCompleted),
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
  nextSets: PerformedSetRecord[]
): TodayState {
  const previousSets = state.exerciseSets?.[exerciseId] || [];
  const cleanSets = sanitizePerformedSetRecords(nextSets) || [];
  const timestamp = new Date().toISOString();
  const deletionOps: TodayStateDeletionTombstone[] = [];
  const previousBySetNumber = new Map(previousSets.map(item => [item.setNumber, item]));

  const identifiedSets = cleanSets.map(set => {
    const previous = previousBySetNumber.get(set.setNumber);
    if (previous && !previous.recordId) {
      // Upgrade a legacy element to a stable ID and block stale pre-ID clients for this slot.
      deletionOps.push(makeTodayStateDeletionTombstone(
        state, 'set', exerciseId, { legacyKey: `setNumber:${set.setNumber}` }, timestamp
      ));
    }
    return {
      ...set,
      recordId: set.recordId || previous?.recordId || generateWorkoutSessionId(state.dateKey, `set_${exerciseId}`),
      updatedAt: timestamp,
    };
  });

  const nextRecordIds = new Set(identifiedSets.map(item => item.recordId));
  const nextSetNumbers = new Set(identifiedSets.map(item => item.setNumber));
  for (const previous of previousSets) {
    if (previous.recordId) {
      if (!nextRecordIds.has(previous.recordId)) {
        deletionOps.push(makeTodayStateDeletionTombstone(
          state, 'set', exerciseId, { elementId: previous.recordId }, timestamp
        ));
      }
    } else if (!nextSetNumbers.has(previous.setNumber)) {
      deletionOps.push(makeTodayStateDeletionTombstone(
        state, 'set', exerciseId, { legacyKey: `setNumber:${previous.setNumber}` }, timestamp
      ));
    }
  }

  const nextExerciseSets: Record<string, PerformedSetRecord[]> = {
    ...(state.exerciseSets || {}),
  };

  if (identifiedSets.length > 0) {
    nextExerciseSets[exerciseId] = identifiedSets;
  } else {
    delete nextExerciseSets[exerciseId];
  }

  const existingFeedback = state.exerciseFeedback?.[exerciseId];
  const unlinkedFeedback = unlinkDeletedSetsFromFeedback(existingFeedback, previousSets, identifiedSets);
  if (unlinkedFeedback && unlinkedFeedback !== existingFeedback) {
    const updatedFeedbackMap: Record<string, ExerciseExecutionFeedback> = {
      ...(state.exerciseFeedback || {}),
      [exerciseId]: {
        ...unlinkedFeedback,
        updatedAt: timestamp,
      },
    };
    return {
      ...state,
      exerciseSets: nextExerciseSets,
      exerciseFeedback: updatedFeedbackMap,
      deletionTombstones: mergeTodayStateDeletionTombstones(state.deletionTombstones, deletionOps),
    };
  }

  return {
    ...state,
    exerciseSets: nextExerciseSets,
    deletionTombstones: mergeTodayStateDeletionTombstones(state.deletionTombstones, deletionOps),
  };
}

