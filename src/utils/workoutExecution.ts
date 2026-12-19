import {
  DailyWorkout,
  ExerciseItem,
  ExercisePainEvent,
  LateralityMode,
  PerformedSetRecord,
  TataWorkoutMode,
} from '../types/workout';
import { getExerciseMetadata } from '../data/exerciseCatalog';
import { transformExerciseForMode } from './exerciseTarget';

const UNILATERAL_REPS_REGEX =
  /po\s+(strani|nozi|ruci|stran|kuku)|svak(a|u)\s+(stran|nog|ruk|kuk)|\/\s*(stran|nog|ruk|noga|strana)/i;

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

  // Resolve replacements & apply mode/volume transforms
  const resolvedBase = rawSlots.map(slot => {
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
  totalPerformedCount: number;
}

/**
 * Pure summary of actually performed per-set records.
 * Strictly counts explicit set records and NEVER converts set-level RIR into RPE.
 */
export function summarizePerformedSets(sets?: PerformedSetRecord[]): PerformedSetsSummary {
  if (!Array.isArray(sets) || sets.length === 0) {
    return {
      completedSetsCount: 0,
      partialSetsCount: 0,
      skippedSetsCount: 0,
      totalPerformedCount: 0,
    };
  }

  let completedSetsCount = 0;
  let partialSetsCount = 0;
  let skippedSetsCount = 0;
  let totalPerformedCount = 0;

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

      if (hasUnilateralReps) {
        totalPerformedCount += (s.leftReps ?? 0) + (s.rightReps ?? 0);
      } else if (hasUnilateralDuration) {
        totalPerformedCount += (s.leftDurationSeconds ?? 0) + (s.rightDurationSeconds ?? 0);
      } else if (typeof s.reps === 'number' && Number.isFinite(s.reps) && s.reps > 0) {
        totalPerformedCount += s.reps;
      } else if (
        typeof s.durationSeconds === 'number' &&
        Number.isFinite(s.durationSeconds) &&
        s.durationSeconds > 0
      ) {
        totalPerformedCount += s.durationSeconds;
      }
    }
  }

  return {
    completedSetsCount,
    partialSetsCount,
    skippedSetsCount,
    totalPerformedCount,
  };
}
