import { DailyWorkout, ExerciseItem, TataWorkoutMode, WorkoutType } from '../types/workout';

function isPyramidOrDailyTotal(exercise: ExerciseItem): boolean {
  if (exercise.isTotalDailyTarget) return true;
  const reps = exercise.reps || '';
  return /piramid|1\s*[-–]\s*2\s*[-–]\s*3/i.test(reps);
}

function parsePerSetBounds(
  repsStr: string,
  isTimed?: boolean,
  durationSeconds?: number
): { min: number; max: number; isBilateral: boolean } | null {
  const isBilateral = /po\s+(strani|nozi|ruci|stran)|svak(a|u)\s+(stran|nog|ruk)/i.test(repsStr);

  if (isTimed && durationSeconds && durationSeconds > 0) {
    return { min: durationSeconds, max: durationSeconds, isBilateral };
  }

  // Explicit per-set total in parentheses, e.g. "10 po strani (20 ukupno)"
  const parenTotal = repsStr.match(/\((\d+)\s*ukupno\)/i);
  if (parenTotal) {
    const val = parseInt(parenTotal[1], 10);
    if (val > 0) return { min: val, max: val, isBilateral: false };
  }

  // Explicit "3x12" or "3 x 10-12" format inside reps string -> take the per-set part after x
  const setsTimesReps = repsStr.match(/\d+\s*[x×]\s*(\d+)(?:\s*[-–]\s*(\d+))?/i);
  if (setsTimesReps) {
    const lo = parseInt(setsTimesReps[1], 10);
    const hi = setsTimesReps[2] ? parseInt(setsTimesReps[2], 10) : lo;
    if (lo > 0) return { min: Math.min(lo, hi), max: Math.max(lo, hi), isBilateral };
  }

  // Standard rep/second range or single number, e.g. "12 ponavljanja", "10-12 pon."
  const rangeMatch = repsStr.match(/(\d+)(?:\s*[-–]\s*(\d+))?/);
  if (rangeMatch) {
    const lo = parseInt(rangeMatch[1], 10);
    const hi = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : lo;
    if (lo > 0) return { min: Math.min(lo, hi), max: Math.max(lo, hi), isBilateral };
  }

  return null;
}

/**
 * Returns the per-set numeric target (when an exercise has multiple sets and per-set targetCount).
 * Defensively normalizes cases where an AI-generated exercise stored sets*reps (e.g. 36 for 3x12) in targetCount.
 */
export function getPerSetTarget(exercise: ExerciseItem): number | undefined {
  if (!exercise.targetCount) return undefined;
  if (isPyramidOrDailyTotal(exercise) || exercise.sets <= 1) {
    return exercise.targetCount;
  }

  const parsed = parsePerSetBounds(exercise.reps || '', exercise.isTimed, exercise.durationSeconds);
  if (parsed && parsed.max > 0) {
    const divided = exercise.targetCount / exercise.sets;
    const isBilateralTwoSet =
      parsed.isBilateral &&
      exercise.sets === 2 &&
      Math.abs(exercise.targetCount - parsed.max * 2) <= 2;

    if (
      !isBilateralTwoSet &&
      exercise.targetCount > parsed.max * 1.5 &&
      divided >= parsed.min * 0.85 &&
      divided <= parsed.max * 1.15
    ) {
      return Math.round(divided);
    }
  }

  return exercise.targetCount;
}

/**
 * Computes the effective total daily target for an exercise:
 * - For daily accumulators / pyramids / single-set items (isTotalDailyTarget or sets <= 1): targetCount as-is
 * - For multi-set exercises (e.g. 2x10, 3x15, 3x35s, 4x12 EMOM): sets * perSetTarget
 */
export function getEffectiveDailyTarget(exercise: ExerciseItem): number | undefined {
  if (!exercise.targetCount) return undefined;
  if (isPyramidOrDailyTotal(exercise) || exercise.sets <= 1) {
    return exercise.targetCount;
  }
  const perSet = getPerSetTarget(exercise) ?? exercise.targetCount;
  return exercise.sets * perSet;
}

/**
 * True when daily accumulation is composed of multiple equal sets (e.g. 3 serije po 12 ponavljanja = 36 ukupno).
 */
export function isPerSetAccumulation(exercise: ExerciseItem): boolean {
  return !!exercise.targetCount && !isPyramidOrDailyTotal(exercise) && exercise.sets > 1;
}

/**
 * Applies active TataWorkoutMode (Micro / Standard / Full) & Readiness volume reduction consistently
 * across DailyWorkoutCard, ExerciseModal, IntervalTimerModal, and App auto-completion logic.
 */
export function transformExerciseForMode(
  ex: ExerciseItem,
  tataWorkoutMode: TataWorkoutMode,
  isVolumeReduced: boolean,
  workoutType?: WorkoutType
): ExerciseItem {
  // Normalize any AI-generated exercise that stored total reps (sets*reps) in targetCount before adjusting sets
  const normalizedPerSet = getPerSetTarget(ex);
  const normalizedEx =
    normalizedPerSet !== undefined && normalizedPerSet !== ex.targetCount
      ? { ...ex, targetCount: normalizedPerSet }
      : ex;

  if (tataWorkoutMode === 'micro' || workoutType === 'benchmark') return normalizedEx;

  if (isVolumeReduced) {
    if (normalizedEx.sets > 2 && !isPyramidOrDailyTotal(normalizedEx)) {
      const reducedSets = Math.max(2, Math.round(normalizedEx.sets * 0.65));
      return {
        ...normalizedEx,
        sets: reducedSets,
        reps: `${normalizedEx.reps} (RIR 2-3)`,
      };
    }
    if (
      isPyramidOrDailyTotal(normalizedEx) &&
      normalizedEx.targetCount &&
      normalizedEx.targetCount >= 20 &&
      workoutType !== 'walking_challenge' &&
      workoutType !== 'running'
    ) {
      const reducedTarget = Math.max(10, Math.round(normalizedEx.targetCount * 0.7));
      return {
        ...normalizedEx,
        targetCount: reducedTarget,
        reps: `~${reducedTarget} ukupno (RIR 2-3)`,
      };
    }
  }

  const shouldAddExtraSetInFull =
    tataWorkoutMode === 'full' &&
    workoutType !== 'recovery_choice' &&
    workoutType !== 'walking_challenge' &&
    workoutType !== 'running' &&
    !isPyramidOrDailyTotal(normalizedEx) &&
    !normalizedEx.id.startsWith('walk_') &&
    !normalizedEx.id.startsWith('run_') &&
    (!normalizedEx.isTimed || (normalizedEx.durationSeconds || 0) <= 180);

  if (shouldAddExtraSetInFull) {
    return {
      ...normalizedEx,
      sets: normalizedEx.sets + 1,
    };
  }

  return normalizedEx;
}

export interface WorkoutDurationInfo {
  minutes: number;
  label: string;
  microLabel: string;
  standardLabel: string;
  fullLabel: string;
  addsExtraSetsInFull: boolean;
}

/**
 * Jedinstven i realan izračun trajanja treninga za Micro / Standard / Full režime.
 */
export function getWorkoutDurationInfo(
  workout: DailyWorkout,
  mode: TataWorkoutMode,
  isVolumeReduced: boolean = false
): WorkoutDurationInfo {
  const baseMin = workout.durationMin || 20;

  if (workout.type === 'benchmark') {
    return {
      minutes: baseMin,
      label: `${baseMin} min`,
      microLabel: `${baseMin} min`,
      standardLabel: `${baseMin} min`,
      fullLabel: `${baseMin} min`,
      addsExtraSetsInFull: false,
    };
  }

  if (workout.type === 'recovery_choice') {
    const microMin = 5;
    const stdMin = baseMin;
    const fullMin = baseMin + 5;
    const minutes = mode === 'micro' ? microMin : mode === 'full' ? fullMin : stdMin;
    return {
      minutes,
      label: `${minutes} min`,
      microLabel: `${microMin}m`,
      standardLabel: `${stdMin}m`,
      fullLabel: `${fullMin}m`,
      addsExtraSetsInFull: false,
    };
  }

  if (workout.type === 'walking_challenge') {
    const microMin = 8;
    const stdMin = isVolumeReduced ? Math.round(baseMin * 0.7) : baseMin; // npr. 90 min kroz 3 šetnje
    const fullMin = stdMin + 10; // + 10 min Full Bonus blok (leđa, kuk, stopala)
    const minutes = mode === 'micro' ? microMin : mode === 'full' ? fullMin : stdMin;
    return {
      minutes,
      label: mode === 'micro' ? '~8 min (1.000 koraka)' : `~${minutes} min kroz dan`,
      microLabel: '~8m',
      standardLabel: `~${stdMin}m`,
      fullLabel: `~${fullMin}m`,
      addsExtraSetsInFull: false,
    };
  }

  if (workout.type === 'running') {
    const microMin = 7;
    const stdMin = isVolumeReduced ? Math.max(12, Math.round(baseMin * 0.75)) : baseMin;
    const fullMin = stdMin + 10;
    const minutes = mode === 'micro' ? microMin : mode === 'full' ? fullMin : stdMin;
    return {
      minutes,
      label: mode === 'micro' ? '7 min (~600m)' : `${minutes} min`,
      microLabel: '7m',
      standardLabel: `${stdMin}m`,
      fullLabel: `${fullMin}m`,
      addsExtraSetsInFull: false,
    };
  }

  const isDailyAccumulatorOnly =
    workout.type === 'pyramid' ||
    workout.type === 'challenge' ||
    workout.type === 'core_challenge';

  const microMin = 6;
  const stdMin = isVolumeReduced ? Math.max(12, Math.round(baseMin * 0.75)) : baseMin;
  const fullMin = isDailyAccumulatorOnly
    ? stdMin + 10
    : Math.round(stdMin * 1.3) + 8;

  const minutes = mode === 'micro' ? microMin : mode === 'full' ? fullMin : stdMin;
  return {
    minutes,
    label: mode === 'micro' ? '5-8 min' : `${minutes} min`,
    microLabel: '5-8m',
    standardLabel: `${stdMin}m`,
    fullLabel: `${fullMin}m`,
    addsExtraSetsInFull: !isDailyAccumulatorOnly,
  };
}
