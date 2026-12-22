import {
  DailyWorkout,
  EquipmentId,
  ExerciseItem,
  ExercisePainEvent,
  ExerciseStatusVersion,
  LateralityMode,
  PerformedSetRecord,
  TataWorkoutMode,
} from '../types/workout';
import { getExerciseMetadata, isExerciseCompatibleWithEquipment } from '../data/exerciseCatalog';
import { transformExerciseForMode } from './exerciseTarget';

import {
  MAX_SETS_PER_EXERCISE,
  sanitizePerformedSetRecord,
  sanitizePerformedSetRecords,
  validatePerformedSetLoad,
} from './workoutLogSanitizer';
import {
  getDefaultRestDurationForKind,
  RestTimerKind,
} from './restTimerEngine';

const UNILATERAL_REPS_REGEX =
  /po\s+(strani|nozi|ruci|stran|kuku|stopalu)|svak(a|u|o)\s+(stran|nog|ruk|kuk|stopal)|\/\s*(stran|nog|ruk|noga|strana|stopal)/i;

export function getFullBonusExerciseId(dateKey: string): string {
  return `full_bonus_${dateKey}`;
}

export function shouldIncludeFullBonusExercise(
  workout: DailyWorkout,
  mode: TataWorkoutMode
): boolean {
  return (
    mode === 'full' &&
    workout.type !== 'recovery_choice' &&
    workout.type !== 'walking_challenge' &&
    workout.type !== 'benchmark' &&
    Boolean(workout.dateKey)
  );
}

/**
 * Single canonical definition of the Full Mode bonus exercise shared across
 * Execution Order Resolver and Workout Logging.
 */
export function buildFullBonusExercise(dateKey: string): ExerciseItem {
  return {
    id: getFullBonusExerciseId(dateKey),
    name: 'Full Bonus: 2-minutna dekompresija kralježnice & disanje',
    croatianName: 'Bonus za kraj: opuštanje živčanog sustava i kralježnice (2 min)',
    sets: 1,
    reps: '2 minute (120s)',
    targetCount: 120,
    isTotalDailyTarget: true,
    isTimed: true,
    durationSeconds: 120,
    tempo: 'Polagani duboki izdisaji na nos',
    restSeconds: 0,
    laterality: 'bilateral',
    description: 'Lezi na leđa s nogama na kauču pod 90° i diši duboko u trbuh 2 minute.',
    backFriendlyTip:
      'Smiruje živčani sustav i rasterećuje donji dio leđa nakon pojačanog Full treninga.',
    targetMuscles: ['Kralježnica', 'Živčani sustav'],
  };
}

/**
 * Deterministically resolves exercise laterality without mutating exercise definitions.
 * Priority:
 * 1. Explicit `exercise.laterality`
 * 2. Explicit `ExerciseMetadata.laterality` from catalog
 * 3. Deterministic per-side prescription detection from `exercise.reps`
 * 4. Default `'bilateral'`
 */
export function resolveExerciseLaterality(exercise: ExerciseItem): LateralityMode {
  if (exercise.laterality === 'unilateral' || exercise.laterality === 'bilateral') {
    return exercise.laterality;
  }
  const meta = getExerciseMetadata(exercise);
  if (meta.laterality === 'unilateral' || meta.laterality === 'bilateral') {
    return meta.laterality;
  }
  if (typeof exercise.reps === 'string' && UNILATERAL_REPS_REGEX.test(exercise.reps)) {
    return 'unilateral';
  }
  return 'bilateral';
}

/**
 * Removes persisted manual replacements that are no longer compatible with current equipment.
 */
export function filterCompatibleExerciseReplacements(
  replacements: Record<string, ExerciseItem>,
  ownedEquipment: EquipmentId[]
): Record<string, ExerciseItem> {
  const safe: Record<string, ExerciseItem> = {};
  for (const [originalId, replacement] of Object.entries(replacements || {})) {
    if (replacement && replacement.id && isExerciseCompatibleWithEquipment(replacement, ownedEquipment)) {
      safe[originalId] = replacement;
    }
  }
  return safe;
}

export interface ResolveActiveWorkoutExercisesParams {
  workout: DailyWorkout;
  mode: TataWorkoutMode;
  isVolumeReduced: boolean;
  /** Replacement map keyed by originalExerciseId -> replacement ExerciseItem. */
  exerciseReplacements?: Record<string, ExerciseItem>;
  /** Completed exercise IDs (read-only metadata; never mutated). */
  completedExerciseIds?: string[];
  /** Skipped exercise IDs (read-only metadata; never mutated). */
  skippedExerciseIds?: string[];
  /**
   * When true (default), follows `workout.sections` order whenever sections are defined
   * and the workout is not using `microExercises`.
   */
  useSectionsOrder?: boolean;
  /** Optional explicit override for Full Mode bonus inclusion. */
  includeFullBonus?: boolean;
}

export interface ResolvedWorkoutExercise {
  /** 0-based index in strict execution order. */
  orderIndex: number;
  /** 1-based display position (1..totalCount). */
  position: number;
  /** Total number of exercises in this resolved execution sequence. */
  totalCount: number;
  /** Transformed active ExerciseItem (after replacement, mode, and volume reduction). */
  exercise: ExerciseItem;
  /** Stable ID of the active exercise. */
  exerciseId: string;
  /** Original planned exercise ID before replacement (equals exerciseId when not replaced). */
  originalExerciseId: string;
  /** Original planned exercise name before replacement. */
  originalExerciseName: string;
  /** True when this slot uses a replacement exercise. */
  isReplaced: boolean;
  /** True when the exercise is marked completed in TodayState. */
  isCompleted: boolean;
  /** True when the exercise is marked skipped (and not completed) in TodayState. */
  isSkipped: boolean;
  /** True when this item is the Full Mode bonus exercise. */
  isFullBonus: boolean;
  /** True when sourced from `workout.microExercises` in Micro mode. */
  isMicroExercise: boolean;
  /** Deterministic laterality classification (`bilateral` | `unilateral`). */
  laterality: LateralityMode;
  /** Section metadata when the workout is ordered by sections. */
  sectionId?: string;
  sectionTitle?: string;
  sectionOrderIndex?: number;
  /** Adjacent exercise IDs in strict execution order (null at boundaries). */
  previousExerciseId: string | null;
  nextExerciseId: string | null;
  /** Adjacent non-skipped exercise IDs in strict execution order (null if none). */
  previousActiveExerciseId: string | null;
  nextActiveExerciseId: string | null;
}

interface RawSlotCandidate {
  exercise: ExerciseItem;
  isMicroExercise: boolean;
  isFullBonus: boolean;
  sectionId?: string;
  sectionTitle?: string;
  sectionOrderIndex?: number;
}

/**
 * Deterministic Execution Order Resolver (Phase 5.1).
 *
 * Produces a single, stable, ordered sequence of exercises with navigation and status metadata:
 * - Respects `micro` / `standard` / `full` modes (with `benchmark` never entering micro/full-bonus).
 * - Applies `isVolumeReduced` and mode transforms consistently via `transformExerciseForMode`.
 * - Respects `workout.sections` order when sections exist (and appends any unsectioned exercises without dropping them).
 * - Applies `exerciseReplacements` across standard exercises, section exercises, `microExercises`, and `fullBonusExercise`,
 *   and stays idempotent even when passed an already-replaced `activeWorkout`.
 * - Preserves skipped exercises in their exact position with `isSkipped: true` and exposes both raw and active (non-skipped) neighbor IDs.
 * - Never mutates inputs and never marks any exercise completed.
 */
export function resolveActiveWorkoutExercises(
  params: ResolveActiveWorkoutExercisesParams
): ResolvedWorkoutExercise[] {
  const {
    workout,
    mode,
    isVolumeReduced,
    exerciseReplacements = {},
    completedExerciseIds = [],
    skippedExerciseIds = [],
    useSectionsOrder = true,
    includeFullBonus,
  } = params;

  const isBenchmark = workout.type === 'benchmark';
  const effectiveMode: TataWorkoutMode = isBenchmark ? 'standard' : mode;
  const usesMicroExercises =
    effectiveMode === 'micro' &&
    Array.isArray(workout.microExercises) &&
    workout.microExercises.length > 0;

  // Build reverse lookup for idempotency when caller passes an already-replaced workout
  const originalByReplacementId = new Map<string, string>();
  for (const [origId, rep] of Object.entries(exerciseReplacements)) {
    if (rep && typeof rep.id === 'string' && rep.id.length > 0 && rep.id !== origId) {
      originalByReplacementId.set(rep.id, origId);
    }
  }

  const rawSlots: RawSlotCandidate[] = [];
  const seenSourceIds = new Set<string>();

  if (usesMicroExercises && workout.microExercises) {
    for (const ex of workout.microExercises) {
      if (!ex || !ex.id || seenSourceIds.has(ex.id)) continue;
      seenSourceIds.add(ex.id);
      rawSlots.push({
        exercise: ex,
        isMicroExercise: true,
        isFullBonus: false,
      });
    }
  } else if (
    useSectionsOrder &&
    Array.isArray(workout.sections) &&
    workout.sections.length > 0
  ) {
    workout.sections.forEach((section, sectionIdx) => {
      if (!section || !Array.isArray(section.exercises)) return;
      for (const ex of section.exercises) {
        if (!ex || !ex.id || seenSourceIds.has(ex.id)) continue;
        seenSourceIds.add(ex.id);
        rawSlots.push({
          exercise: ex,
          isMicroExercise: false,
          isFullBonus: false,
          sectionId: section.id,
          sectionTitle: section.title,
          sectionOrderIndex: sectionIdx,
        });
      }
    });

    // Preserve any workout.exercises items not listed inside sections without dropping them
    for (const ex of workout.exercises || []) {
      if (!ex || !ex.id || seenSourceIds.has(ex.id)) continue;
      const mappedOrigId = originalByReplacementId.get(ex.id);
      if (mappedOrigId && seenSourceIds.has(mappedOrigId)) continue;
      seenSourceIds.add(ex.id);
      rawSlots.push({
        exercise: ex,
        isMicroExercise: false,
        isFullBonus: false,
      });
    }
  } else {
    for (const ex of workout.exercises || []) {
      if (!ex || !ex.id || seenSourceIds.has(ex.id)) continue;
      seenSourceIds.add(ex.id);
      rawSlots.push({
        exercise: ex,
        isMicroExercise: false,
        isFullBonus: false,
      });
    }
  }

  const shouldAddFullBonus =
    includeFullBonus !== undefined
      ? includeFullBonus && Boolean(workout.dateKey)
      : shouldIncludeFullBonusExercise(workout, effectiveMode);

  if (shouldAddFullBonus && workout.dateKey) {
    const bonusEx = buildFullBonusExercise(workout.dateKey);
    if (!seenSourceIds.has(bonusEx.id)) {
      seenSourceIds.add(bonusEx.id);
      const hasSections =
        !usesMicroExercises &&
        useSectionsOrder &&
        Array.isArray(workout.sections) &&
        workout.sections.length > 0;
      rawSlots.push({
        exercise: bonusEx,
        isMicroExercise: false,
        isFullBonus: true,
        ...(hasSections
          ? {
              sectionId: 'sec_full_bonus',
              sectionTitle: 'Full Bonus',
              sectionOrderIndex: workout.sections!.length,
            }
          : {}),
      });
    }
  }

  const completedSet = new Set(completedExerciseIds);
  const skippedSet = new Set(skippedExerciseIds);

  // Deduplicate by final resolved exerciseId (keeping first canonical slot) so replacements never create duplicate rows
  const seenResolvedIds = new Set<string>();
  const resolvedBase = rawSlots
    .map(slot => {
      const sourceEx = slot.exercise;
      const directReplacement = exerciseReplacements[sourceEx.id];
      const reverseOriginalId = originalByReplacementId.get(sourceEx.id);

      let chosenEx: ExerciseItem = sourceEx;
      let originalExerciseId = sourceEx.id;
      let originalExerciseName = sourceEx.name;
      let isReplaced = false;

      if (directReplacement && directReplacement.id && directReplacement.id !== sourceEx.id) {
        chosenEx = directReplacement;
        originalExerciseId = sourceEx.id;
        originalExerciseName = sourceEx.name;
        isReplaced = true;
      } else if (reverseOriginalId) {
        // Idempotent path when caller already substituted the replacement into workout.exercises/sections
        chosenEx = sourceEx;
        originalExerciseId = reverseOriginalId;
        originalExerciseName = sourceEx.name;
        isReplaced = true;
      }

      const transformedEx = slot.isFullBonus
        ? chosenEx
        : transformExerciseForMode(chosenEx, effectiveMode, isVolumeReduced, workout.type);

      const isCompleted = completedSet.has(transformedEx.id);
      const isSkipped = !isCompleted && skippedSet.has(transformedEx.id);

      return {
        exercise: transformedEx,
        exerciseId: transformedEx.id,
        originalExerciseId,
        originalExerciseName,
        isReplaced,
        isCompleted,
        isSkipped,
        isFullBonus: slot.isFullBonus,
        isMicroExercise: slot.isMicroExercise,
        laterality: resolveExerciseLaterality(transformedEx),
        ...(slot.sectionId !== undefined ? { sectionId: slot.sectionId } : {}),
        ...(slot.sectionTitle !== undefined ? { sectionTitle: slot.sectionTitle } : {}),
        ...(slot.sectionOrderIndex !== undefined
          ? { sectionOrderIndex: slot.sectionOrderIndex }
          : {}),
      };
    })
    .filter(item => {
      if (seenResolvedIds.has(item.exerciseId)) return false;
      seenResolvedIds.add(item.exerciseId);
      return true;
    });

  const totalCount = resolvedBase.length;

  return resolvedBase.map((item, idx) => {
    const previousExerciseId = idx > 0 ? resolvedBase[idx - 1].exerciseId : null;
    const nextExerciseId = idx < totalCount - 1 ? resolvedBase[idx + 1].exerciseId : null;

    let previousActiveExerciseId: string | null = null;
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (!resolvedBase[i].isSkipped) {
        previousActiveExerciseId = resolvedBase[i].exerciseId;
        break;
      }
    }

    let nextActiveExerciseId: string | null = null;
    for (let i = idx + 1; i < totalCount; i += 1) {
      if (!resolvedBase[i].isSkipped) {
        nextActiveExerciseId = resolvedBase[i].exerciseId;
        break;
      }
    }

    return {
      orderIndex: idx,
      position: idx + 1,
      totalCount,
      ...item,
      previousExerciseId,
      nextExerciseId,
      previousActiveExerciseId,
      nextActiveExerciseId,
    };
  });
}

/**
 * Pure compatibility projection from a single 0–10 pain intensity to the legacy 1–5 painRating scale
 * consumed by the existing progression engine.
 *
 * Mapping:
 * - 0       -> 1 (explicitly recorded 0/10 pain-free)
 * - (0, 3]  -> 2 (mild)
 * - (3, 5]  -> 3 (moderate discomfort)
 * - (5, 7]  -> 4 (stronger pain)
 * - (7, 10] -> 5 (severe pain)
 *
 * Always kept strictly separate from raw 0–10 `ExercisePainEvent.intensity`.
 */
export function projectPainIntensityToLegacyScale(intensity: number): number | undefined {
  if (typeof intensity !== 'number' || !Number.isFinite(intensity)) return undefined;
  if (intensity < 0 || intensity > 10) return undefined;
  if (intensity === 0) return 1;
  if (intensity <= 3) return 2;
  if (intensity <= 5) return 3;
  if (intensity <= 7) return 4;
  return 5;
}

/**
 * Projects structured 0–10 `ExercisePainEvent[]` (and optional explicit pain-free confirmation)
 * to the legacy 1–5 `painRating` scale WITHOUT modifying raw `painEvents`.
 *
 * Critical Integrity & Onset Rules (Phase 5.1.1):
 * - `before_exercise` events represent pre-existing baseline state and MUST NOT be projected as
 *   exercise-induced pain (raw `before_exercise` events remain preserved losslessly in `painEvents`).
 * - Only `during_exercise` and `after_exercise` events contribute to the legacy 1–5 projection.
 * - Absence of exercise-induced pain records (`undefined`, `[]`, or `before_exercise`-only) NEVER
 *   fabricates a value and returns `undefined` unless `explicitPainFreeConfirmed === true`.
 * - Returns `1` ONLY when either an exercise-induced event explicitly records `intensity === 0`
 *   (with no higher `during_exercise`/`after_exercise` intensity) or `explicitPainFreeConfirmed === true`.
 */
export function projectPainEventsToLegacyPainRating(
  painEvents?: ExercisePainEvent[],
  explicitPainFreeConfirmed?: boolean
): number | undefined {
  if (Array.isArray(painEvents) && painEvents.length > 0) {
    const exerciseInducedIntensities = painEvents
      .filter(e => e?.onset === 'during_exercise' || e?.onset === 'after_exercise')
      .map(e => e.intensity)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10);

    if (exerciseInducedIntensities.length > 0) {
      const maxIntensity = Math.max(...exerciseInducedIntensities);
      return projectPainIntensityToLegacyScale(maxIntensity);
    }
  }

  if (explicitPainFreeConfirmed === true) {
    return 1;
  }

  return undefined;
}

export interface PerformedSetsSummary {
  completedSetsCount: number;
  partialSetsCount: number;
  skippedSetsCount: number;
  /** Total bilateral reps across completed + partial sets (NEVER includes unilateral L/R). */
  bilateralReps: number;
  /** Total bilateral duration in seconds across completed + partial sets (NEVER includes unilateral L/R). */
  bilateralDurationSeconds: number;
  /** Total left-side reps across completed + partial unilateral sets. */
  leftReps: number;
  /** Total right-side reps across completed + partial unilateral sets. */
  rightReps: number;
  /** Total left-side duration in seconds across completed + partial unilateral sets. */
  leftDurationSeconds: number;
  /** Total right-side duration in seconds across completed + partial unilateral sets. */
  rightDurationSeconds: number;
  /** True when exercise is unilateral or any completed/partial set carries unilateral L/R metrics. */
  hasUnilateralMetrics: boolean;
  /**
   * Safe bilateral aggregate (`bilateralReps + bilateralDurationSeconds`).
   * ALWAYS 0 for unilateral data — NEVER adds `left + right` as a single per-side figure.
   */
  totalPerformedCount: number;
}

/**
 * Pure summary of actually performed per-set records (Phase 5.3).
 * - Strictly separates bilateral totals from unilateral left/right totals.
 * - NEVER adds `left + right` into `totalPerformedCount` or treats `L + R` as per-side reps.
 * - NEVER counts skipped or pending sets toward volume totals.
 * - NEVER converts set-level RIR into RPE.
 */
export function summarizePerformedSets(
  sets?: PerformedSetRecord[],
  laterality?: LateralityMode
): PerformedSetsSummary {
  const empty: PerformedSetsSummary = {
    completedSetsCount: 0,
    partialSetsCount: 0,
    skippedSetsCount: 0,
    bilateralReps: 0,
    bilateralDurationSeconds: 0,
    leftReps: 0,
    rightReps: 0,
    leftDurationSeconds: 0,
    rightDurationSeconds: 0,
    hasUnilateralMetrics: laterality === 'unilateral',
    totalPerformedCount: 0,
  };

  if (!Array.isArray(sets) || sets.length === 0) {
    return empty;
  }

  let completedSetsCount = 0;
  let partialSetsCount = 0;
  let skippedSetsCount = 0;
  let bilateralReps = 0;
  let bilateralDurationSeconds = 0;
  let leftReps = 0;
  let rightReps = 0;
  let leftDurationSeconds = 0;
  let rightDurationSeconds = 0;
  let hasUnilateralMetrics = laterality === 'unilateral';

  for (const s of sets) {
    if (!s) continue;
    if (s.status === 'completed') completedSetsCount += 1;
    else if (s.status === 'partial') partialSetsCount += 1;
    else if (s.status === 'skipped') skippedSetsCount += 1;

    if (s.status === 'completed' || s.status === 'partial') {
      const hasUnilateralReps =
        typeof s.leftReps === 'number' || typeof s.rightReps === 'number';
      const hasUnilateralDuration =
        typeof s.leftDurationSeconds === 'number' || typeof s.rightDurationSeconds === 'number';

      if (hasUnilateralReps || hasUnilateralDuration) {
        hasUnilateralMetrics = true;
        if (typeof s.leftReps === 'number' && Number.isFinite(s.leftReps) && s.leftReps > 0) {
          leftReps += s.leftReps;
        }
        if (typeof s.rightReps === 'number' && Number.isFinite(s.rightReps) && s.rightReps > 0) {
          rightReps += s.rightReps;
        }
        if (
          typeof s.leftDurationSeconds === 'number' &&
          Number.isFinite(s.leftDurationSeconds) &&
          s.leftDurationSeconds > 0
        ) {
          leftDurationSeconds += s.leftDurationSeconds;
        }
        if (
          typeof s.rightDurationSeconds === 'number' &&
          Number.isFinite(s.rightDurationSeconds) &&
          s.rightDurationSeconds > 0
        ) {
          rightDurationSeconds += s.rightDurationSeconds;
        }
      } else if (laterality !== 'unilateral') {
        if (typeof s.reps === 'number' && Number.isFinite(s.reps) && s.reps > 0) {
          bilateralReps += s.reps;
        }
        if (
          typeof s.durationSeconds === 'number' &&
          Number.isFinite(s.durationSeconds) &&
          s.durationSeconds > 0
        ) {
          bilateralDurationSeconds += s.durationSeconds;
        }
      }
    }
  }

  return {
    completedSetsCount,
    partialSetsCount,
    skippedSetsCount,
    bilateralReps,
    bilateralDurationSeconds,
    leftReps,
    rightReps,
    leftDurationSeconds,
    rightDurationSeconds,
    hasUnilateralMetrics,
    totalPerformedCount: hasUnilateralMetrics ? 0 : bilateralReps + bilateralDurationSeconds,
  };
}

// ============================================================================
// PHASE 5.2 – EXECUTION STATUS, CONTROLLED SELECTION & MODAL TIMER HELPERS
// ============================================================================

export type ExerciseExecutionStatus = 'completed' | 'skipped' | 'unconfirmed';

export function getResolvedExerciseStatus(
  item: Pick<ResolvedWorkoutExercise, 'isCompleted' | 'isSkipped'>
): ExerciseExecutionStatus {
  if (item.isCompleted) return 'completed';
  if (item.isSkipped) return 'skipped';
  return 'unconfirmed';
}

export interface WorkoutExecutionStatusSummary {
  completedCount: number;
  skippedCount: number;
  unconfirmedCount: number;
  totalCount: number;
  hasIndividualTracking: boolean;
  canConfirmWholeSessionWithoutTracking: boolean;
}

/**
 * Pure summary of canonical exercise execution statuses for the active workout.
 * Guarantees `completedCount + skippedCount + unconfirmedCount === totalCount`.
 * Whole-session confirmation without tracking is allowed ONLY when there is zero
 * individual tracking (0 completed, 0 skipped, and no individually recorded reps or sets).
 */
export function summarizeResolvedWorkoutExecution(
  resolvedExercises: readonly ResolvedWorkoutExercise[],
  trackingData?: {
    exerciseReps?: Record<string, number>;
    exerciseSets?: Record<string, unknown[]>;
  }
): WorkoutExecutionStatusSummary {
  let completedCount = 0;
  let skippedCount = 0;
  let unconfirmedCount = 0;
  let hasRecordedExerciseData = false;

  const repsMap = trackingData?.exerciseReps;
  const setsMap = trackingData?.exerciseSets;

  for (const item of resolvedExercises) {
    const status = getResolvedExerciseStatus(item);
    if (status === 'completed') completedCount += 1;
    else if (status === 'skipped') skippedCount += 1;
    else unconfirmedCount += 1;

    if (!hasRecordedExerciseData) {
      const recordedReps = repsMap?.[item.exerciseId];
      const recordedSets = setsMap?.[item.exerciseId];
      if (
        (typeof recordedReps === 'number' && Number.isFinite(recordedReps) && recordedReps > 0) ||
        (Array.isArray(recordedSets) && recordedSets.length > 0)
      ) {
        hasRecordedExerciseData = true;
      }
    }
  }

  const totalCount = resolvedExercises.length;
  const hasIndividualTracking =
    completedCount > 0 || skippedCount > 0 || hasRecordedExerciseData;

  return {
    completedCount,
    skippedCount,
    unconfirmedCount,
    totalCount,
    hasIndividualTracking,
    canConfirmWholeSessionWithoutTracking: totalCount > 0 && !hasIndividualTracking,
  };
}

export interface ExerciseStatusSelection {
  completedExerciseIds: string[];
  skippedExerciseIds: string[];
  exerciseStatusVersions?: Record<string, ExerciseStatusVersion>;
  deletionLedger?: Record<string, string>;
}

export function createExerciseStatusDeletionLedger(
  previousLedger: Record<string, string> = {},
  previousCompleted: readonly string[],
  previousSkipped: readonly string[],
  nextCompleted: readonly string[],
  nextSkipped: readonly string[],
  nowIso = new Date().toISOString()
): Record<string, string> {
  const next = new Set([...nextCompleted, ...nextSkipped]);
  const result = { ...previousLedger };
  for (const id of new Set([...previousCompleted, ...previousSkipped])) {
    if (!next.has(id)) result[`status::${id}::${nowIso}`] = nowIso;
  }
  return result;
}

export function createExerciseStatusVersions(
  completedExerciseIds: readonly string[],
  skippedExerciseIds: readonly string[],
  nowIso = new Date().toISOString(),
  previous: Record<string, ExerciseStatusVersion> = {}
): Record<string, ExerciseStatusVersion> {
  const completed = new Set(completedExerciseIds);
  const skipped = new Set(skippedExerciseIds);
  const result: Record<string, ExerciseStatusVersion> = { ...previous };
  for (const id of new Set([
    ...Object.keys(previous),
    ...completedExerciseIds,
    ...skippedExerciseIds,
  ])) {
    const status = completed.has(id)
      ? 'completed'
      : skipped.has(id)
        ? 'skipped'
        : 'unconfirmed';
    const existing = previous[id];
    result[id] =
      existing?.status === status
        ? existing
        : { status, updatedAt: nowIso };
  }
  return result;
}

/**
 * Mutually-exclusive toggle for marking/unmarking an exercise as completed.
 * - Marking completed removes the exercise from `skippedExerciseIds`.
 * - Unmarking completed removes it from `completedExerciseIds` -> becomes `unconfirmed` (never auto-skipped).
 */
export function toggleExerciseCompletedStatus(
  current: ExerciseStatusSelection,
  exerciseId: string,
  nowIso = new Date().toISOString()
): ExerciseStatusSelection {
  const prevCompleted = Array.from(new Set(current.completedExerciseIds || []));
  const prevSkipped = Array.from(new Set(current.skippedExerciseIds || []));
  const isCompleted = prevCompleted.includes(exerciseId);
  const completedExerciseIds = isCompleted
    ? prevCompleted.filter(id => id !== exerciseId)
    : [...prevCompleted, exerciseId];
  const skippedExerciseIds = prevSkipped.filter(id => id !== exerciseId);

  return {
    completedExerciseIds,
    skippedExerciseIds,
    exerciseStatusVersions: {
      ...(current.exerciseStatusVersions || {}),
      [exerciseId]: { status: isCompleted ? 'unconfirmed' : 'completed', updatedAt: nowIso },
    },
    deletionLedger: createExerciseStatusDeletionLedger(
      current.deletionLedger,
      prevCompleted,
      prevSkipped,
      completedExerciseIds,
      skippedExerciseIds,
      nowIso
    ),
  };
}

/**
 * Mutually-exclusive toggle for marking/unmarking an exercise as skipped.
 * - Marking skipped removes the exercise from `completedExerciseIds`.
 * - Unmarking skipped removes it from `skippedExerciseIds` -> becomes `unconfirmed` (never auto-completed).
 */
export function toggleExerciseSkippedStatus(
  current: ExerciseStatusSelection,
  exerciseId: string,
  nowIso = new Date().toISOString()
): ExerciseStatusSelection {
  const prevCompleted = Array.from(new Set(current.completedExerciseIds || []));
  const prevSkipped = Array.from(new Set(current.skippedExerciseIds || []));
  const isSkipped = prevSkipped.includes(exerciseId);

  const completedExerciseIds = prevCompleted.filter(id => id !== exerciseId);
  const skippedExerciseIds = isSkipped
    ? prevSkipped.filter(id => id !== exerciseId)
    : [...prevSkipped, exerciseId];

  return {
    completedExerciseIds,
    skippedExerciseIds,
    exerciseStatusVersions: {
      ...(current.exerciseStatusVersions || {}),
      [exerciseId]: { status: isSkipped ? 'unconfirmed' : 'skipped', updatedAt: nowIso },
    },
    deletionLedger: createExerciseStatusDeletionLedger(
      current.deletionLedger,
      prevCompleted,
      prevSkipped,
      completedExerciseIds,
      skippedExerciseIds,
      nowIso
    ),
  };
}

/**
 * Mutually-exclusive bulk section toggle.
 * - `targetCompleted === true`: marks every exercise in section completed and clears any skipped status on them.
 * - `targetCompleted === false`: removes section exercises from completed -> they become `unconfirmed` (never auto-skipped).
 */
export function setSectionCompletedStatus(
  current: ExerciseStatusSelection,
  exerciseIds: readonly string[],
  targetCompleted: boolean,
  nowIso = new Date().toISOString()
): ExerciseStatusSelection {
  const targetSet = new Set(exerciseIds);
  const prevCompleted = Array.from(new Set(current.completedExerciseIds || []));
  const prevSkipped = Array.from(new Set(current.skippedExerciseIds || []));

  if (targetCompleted) {
    const nextCompleted = [...prevCompleted];
    for (const id of exerciseIds) {
      if (!nextCompleted.includes(id)) {
        nextCompleted.push(id);
      }
    }
    const nextSkipped = prevSkipped.filter(id => !targetSet.has(id));
    const versions = { ...(current.exerciseStatusVersions || {}) };
    for (const id of exerciseIds) versions[id] = { status: 'completed', updatedAt: nowIso };
    return {
      completedExerciseIds: nextCompleted,
      skippedExerciseIds: nextSkipped,
      exerciseStatusVersions: versions,
      deletionLedger: createExerciseStatusDeletionLedger(
        current.deletionLedger, prevCompleted, prevSkipped, nextCompleted, nextSkipped, nowIso
      ),
    };
  }

  const versions = { ...(current.exerciseStatusVersions || {}) };
  for (const id of exerciseIds) {
    versions[id] = {
      status: prevSkipped.includes(id) ? 'skipped' : 'unconfirmed',
      updatedAt: nowIso,
    };
  }
  const nextCompleted = prevCompleted.filter(id => !targetSet.has(id));
  return {
    completedExerciseIds: nextCompleted,
    skippedExerciseIds: prevSkipped,
    exerciseStatusVersions: versions,
    deletionLedger: createExerciseStatusDeletionLedger(
      current.deletionLedger, prevCompleted, prevSkipped, nextCompleted, prevSkipped, nowIso
    ),
  };
}

/**
 * Controlled selection lookup strictly by exercise ID.
 * Keeps the exercise open if its ID still exists in the canonical sequence;
 * returns `null` if it disappeared (e.g. workout/mode/replacement changed) so the UI
 * closes safely instead of silently jumping to a different exercise by array index.
 */
export function resolveControlledSelectedExercise(
  resolvedExercises: readonly ResolvedWorkoutExercise[],
  selectedExerciseId: string | null
): ResolvedWorkoutExercise | null {
  if (!selectedExerciseId) return null;
  return resolvedExercises.find(item => item.exerciseId === selectedExerciseId) ?? null;
}

export interface ExerciseModalTimerSnapshot {
  secondsLeft: number;
  stopwatchElapsed: number;
  autoSavedSec: number | null;
  restKind: RestTimerKind;
  restDuration: number;
  restSecondsLeft: number;
  isRestOpen: boolean;
  restFinished: boolean;
  autoRestEnabled: boolean;
}

export function createDefaultExerciseTimerSnapshot(
  exercise: Pick<ExerciseItem, 'durationSeconds' | 'restSeconds'>,
  autoRestEnabled: boolean = true
): ExerciseModalTimerSnapshot {
  const defaultRest = getDefaultRestDurationForKind('between_sets', exercise.restSeconds);
  return {
    secondsLeft: exercise.durationSeconds || 30,
    stopwatchElapsed: 0,
    autoSavedSec: null,
    restKind: 'between_sets',
    restDuration: defaultRest,
    restSecondsLeft: defaultRest,
    isRestOpen: false,
    restFinished: false,
    autoRestEnabled,
  };
}

export interface ExerciseNavigationBlockState {
  isBlockedByRunningTimer: boolean;
  blockReasonHr: string | null;
  canGoPrevious: boolean;
  canGoNext: boolean;
}

export function getExerciseNavigationBlockState(params: {
  isWorkTimerRunning: boolean;
  isRestTimerRunning: boolean;
  previousActiveExerciseId: string | null;
  nextActiveExerciseId: string | null;
}): ExerciseNavigationBlockState {
  const isBlockedByRunningTimer = params.isWorkTimerRunning || params.isRestTimerRunning;
  return {
    isBlockedByRunningTimer,
    blockReasonHr: isBlockedByRunningTimer
      ? 'Pauziraj aktivni timer prije prelaska na drugu vježbu.'
      : null,
    canGoPrevious: !isBlockedByRunningTimer && Boolean(params.previousActiveExerciseId),
    canGoNext: !isBlockedByRunningTimer && Boolean(params.nextActiveExerciseId),
  };
}

// ============================================================================
// PHASE 5.3 – PER-SET, LOAD, RIR & LATERALITY TRACKING HELPERS
// ============================================================================

/**
 * Determines whether an exercise should use the structured per-set tracker UI (Phase 5.3).
 * Preserves specialized benchmark inputs, daily total accumulators (pyramids, 100-rep challenges),
 * walking/step counters, and pure rest-day entries untouched.
 */
export function shouldUsePerSetTracker(exercise: ExerciseItem): boolean {
  if (!exercise || !exercise.id) return false;
  if (exercise.id.startsWith('bench_')) return false;
  if (exercise.id === 'chal_pushups') return true;
  if (exercise.isTotalDailyTarget === true) return false;
  if (
    exercise.id.startsWith('walk_') ||
    exercise.id === 'run_main_distance' ||
    exercise.id === 'rec_stroll' ||
    exercise.id === 'rec_rest_day_log'
  ) {
    return false;
  }
  if (!exercise.isTimed && typeof exercise.targetCount === 'number' && exercise.targetCount >= 500) {
    return false;
  }
  return true;
}

/**
 * Determines whether per-set RIR (0–10) should be offered for an exercise.
 * Shown for rep-based strength exercises; hidden for timed holds, walking, cardio, and pure recovery/mobility.
 */
export function shouldShowRirForExercise(exercise: ExerciseItem): boolean {
  if (!exercise || exercise.isTimed) return false;
  const meta = getExerciseMetadata(exercise);
  return meta.activityType === 'strength';
}

/**
 * Returns true when an active session already has legacy `exerciseReps[exerciseId] > 0`
 * and NO structured `exerciseSets[exerciseId]`. In that case we keep legacy mode to prevent
 * fabricating sets or double counting.
 */
export function hasLegacyRepsWithoutSets(
  exerciseId: string,
  exerciseReps?: Record<string, number>,
  exerciseSets?: Record<string, PerformedSetRecord[]>
): boolean {
  const legacyReps = exerciseReps?.[exerciseId];
  const hasLegacy = typeof legacyReps === 'number' && Number.isFinite(legacyReps) && legacyReps > 0;
  const sets = exerciseSets?.[exerciseId];
  const hasSets = Array.isArray(sets) && sets.length > 0;
  return hasLegacy && !hasSets;
}

export interface UpsertSetResult {
  ok: boolean;
  sets?: PerformedSetRecord[];
  errorHr?: string;
}

/**
 * Pure helper to validate and upsert a single `PerformedSetRecord` into an exercise's set list.
 * Enforces:
 * - `setNumber` 1..30 (`MAX_SETS_PER_EXERCISE`)
 * - Strict load rules (`validatePerformedSetLoad`)
 * - Bilateral vs unilateral mutual exclusivity based on `laterality`
 * - Skipped sets NEVER store reps, duration, L/R values, or RIR
 * - `pending` removes any previously saved record for that `setNumber`
 */
export function upsertPerformedSetInList(params: {
  existingSets?: readonly PerformedSetRecord[];
  candidate: PerformedSetRecord;
  laterality: LateralityMode;
  isTimed: boolean;
}): UpsertSetResult {
  const { existingSets = [], candidate, laterality, isTimed } = params;

  if (
    !Number.isInteger(candidate.setNumber) ||
    candidate.setNumber < 1 ||
    candidate.setNumber > MAX_SETS_PER_EXERCISE
  ) {
    return {
      ok: false,
      errorHr: `Broj serije mora biti između 1 i ${MAX_SETS_PER_EXERCISE}.`,
    };
  }

  if (candidate.status === 'pending') {
    return {
      ok: true,
      sets: deletePerformedSetFromList(existingSets, candidate.setNumber),
    };
  }

  if (candidate.load !== undefined) {
    const loadCheck = validatePerformedSetLoad(candidate.load);
    if (!loadCheck.valid) {
      return {
        ok: false,
        errorHr: loadCheck.errorHr || 'Neispravno opterećenje.',
      };
    }
  }

  let normalizedCandidate: PerformedSetRecord;
  if (candidate.status === 'skipped') {
    normalizedCandidate = {
      setNumber: candidate.setNumber,
      status: 'skipped',
      ...(candidate.completedAt ? { completedAt: candidate.completedAt } : {}),
    };
  } else if (laterality === 'unilateral') {
    normalizedCandidate = {
      setNumber: candidate.setNumber,
      status: candidate.status,
      ...(isTimed
        ? {
            ...(candidate.leftDurationSeconds !== undefined
              ? { leftDurationSeconds: candidate.leftDurationSeconds }
              : {}),
            ...(candidate.rightDurationSeconds !== undefined
              ? { rightDurationSeconds: candidate.rightDurationSeconds }
              : {}),
          }
        : {
            ...(candidate.leftReps !== undefined ? { leftReps: candidate.leftReps } : {}),
            ...(candidate.rightReps !== undefined ? { rightReps: candidate.rightReps } : {}),
          }),
      ...(candidate.rir !== undefined ? { rir: candidate.rir } : {}),
      ...(candidate.load !== undefined ? { load: candidate.load } : {}),
      ...(candidate.completedAt ? { completedAt: candidate.completedAt } : {}),
    };
  } else {
    normalizedCandidate = {
      setNumber: candidate.setNumber,
      status: candidate.status,
      ...(isTimed
        ? {
            ...(candidate.durationSeconds !== undefined
              ? { durationSeconds: candidate.durationSeconds }
              : {}),
          }
        : {
            ...(candidate.reps !== undefined ? { reps: candidate.reps } : {}),
          }),
      ...(candidate.rir !== undefined ? { rir: candidate.rir } : {}),
      ...(candidate.load !== undefined ? { load: candidate.load } : {}),
      ...(candidate.completedAt ? { completedAt: candidate.completedAt } : {}),
    };
  }

  const sanitizedSingle = sanitizePerformedSetRecord(normalizedCandidate);
  if (!sanitizedSingle) {
    return {
      ok: false,
      errorHr: 'Podaci serije nisu valjani. Provjeri unesene brojeve.',
    };
  }

  const merged = [
    ...existingSets.filter(s => s && s.setNumber !== sanitizedSingle.setNumber),
    sanitizedSingle,
  ];
  const cleanList = sanitizePerformedSetRecords(merged) || [];
  return { ok: true, sets: cleanList };
}

/**
 * Removes a single saved set record by `setNumber` and returns the remaining sorted records.
 */
export function deletePerformedSetFromList(
  existingSets: readonly PerformedSetRecord[] | undefined,
  setNumber: number
): PerformedSetRecord[] {
  if (!Array.isArray(existingSets) || existingSets.length === 0) return [];
  const filtered = existingSets.filter(s => s && s.setNumber !== setNumber);
  return sanitizePerformedSetRecords(filtered) || [];
}

/**
 * Formats a concise Croatian summary of a single `PerformedSetRecord` for mobile rows.
 */
export function formatPerformedSetCompactHr(
  set: PerformedSetRecord,
  laterality: LateralityMode,
  isTimed: boolean
): string {
  if (set.status === 'skipped') return 'Preskočeno';

  const parts: string[] = [];

  if (laterality === 'unilateral') {
    const unit = isTimed ? 's' : 'pon.';
    const leftVal = isTimed ? set.leftDurationSeconds : set.leftReps;
    const rightVal = isTimed ? set.rightDurationSeconds : set.rightReps;
    if (leftVal !== undefined && rightVal !== undefined) {
      parts.push(`L ${leftVal}${isTimed ? 's' : ''} / D ${rightVal}${isTimed ? 's' : ''}${isTimed ? '' : ' pon.'}`);
    } else if (leftVal !== undefined) {
      parts.push(`L ${leftVal}${isTimed ? 's' : ` ${unit}`}`);
    } else if (rightVal !== undefined) {
      parts.push(`D ${rightVal}${isTimed ? 's' : ` ${unit}`}`);
    }
  } else if (isTimed) {
    if (set.durationSeconds !== undefined) {
      parts.push(`${set.durationSeconds}s`);
    }
  } else if (set.reps !== undefined) {
    parts.push(`${set.reps} pon.`);
  }

  if (set.rir !== undefined) {
    parts.push(`RIR ${set.rir}`);
  }

  if (set.load) {
    if (set.load.type === 'bodyweight') {
      parts.push(set.load.label ? `BW (${set.load.label})` : 'Vlastita težina');
    } else if (set.load.type === 'band') {
      parts.push(set.load.label ? `Traka: ${set.load.label}` : 'Traka');
    } else if (set.load.type === 'weight_kg' && set.load.valueKg !== undefined) {
      parts.push(`${set.load.valueKg} kg${set.load.label ? ` · ${set.load.label}` : ''}`);
    } else if (set.load.type === 'assisted' && set.load.valueKg !== undefined) {
      parts.push(`Potpora ${set.load.valueKg} kg${set.load.label ? ` · ${set.load.label}` : ''}`);
    }
  }

  return parts.length > 0 ? parts.join(' · ') : set.status === 'partial' ? 'Djelomično' : 'Odrađeno';
}


