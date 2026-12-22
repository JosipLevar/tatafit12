import {
  AdaptiveRecommendation,
  BalanceCategory,
  DailyReadiness,
  DailyWorkout,
  EquipmentId,
  ExerciseItem,
  ReadinessLevel,
  StrengthQueueSlot,
  StrengthQueueState,
  TataWorkoutMode,
  TrainingBalanceReport,
  UnderrepresentedAreaBadge,
  UserProgression,
  WorkoutCandidateOption,
  WorkoutLog,
  WorkoutProgramRole,
  WorkoutType,
} from '../types/workout';
import {
  DEFAULT_USER_EQUIPMENT,
  getExerciseMetadata,
  isExerciseCompatibleWithEquipment,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import {
  BENCHMARK_WORKOUT_TEMPLATE,
  getExerciseAlternatives,
  getWorkoutDatabase,
} from '../data/workouts';
import { dedupeWorkoutLogsByCanonicalIdentity } from './workoutLogSanitizer';
import {
  BenchmarkScaling,
  enforceBenchmarkPushupConstraintsOnWorkout,
} from './benchmarkProgression';
import { assessExerciseAnatomicalSafety } from './anatomicalSafetyEngine';
import {
  AnalyzedLogExecution,
  analyzeCompletedLogExecution,
  computeTrainingBalance,
  diffDaysBetweenDateKeys,
} from './trainingBalanceEngine';

export interface WorkoutRoleMapping {
  workoutType: WorkoutType;
  mappedRole: WorkoutProgramRole;
  roleLabelHr: string;
  strengthSlot: StrengthQueueSlot | null;
  advancesStrengthQueue: boolean;
  /** Primary focus label in Croatian for human explanations. */
  focusAreaHr: string;
}

/**
 * Modular logical mapping of existing TataFit workouts onto the TataFit 2.0
 * Rolling Training Queue architecture (A / B / C / D + Mobility / Cardio / Skill).
 * Designed so Phase 3 reorganized templates plug in cleanly without changing queue rules.
 */
export const WORKOUT_ROLE_MAPPINGS: Record<WorkoutType, WorkoutRoleMapping> = {
  squat_challenge: {
    workoutType: 'squat_challenge',
    mappedRole: 'strength_A',
    roleLabelHr: 'A · Donji dio tijela & stražnji lanac',
    strengthSlot: 'A',
    advancesStrengthQueue: true,
    focusAreaHr: 'noge i stražnji lanac',
  },
  calisthenics: {
    workoutType: 'calisthenics',
    mappedRole: 'strength_B',
    roleLabelHr: 'B · Gornji dio tijela & balans leđa',
    strengthSlot: 'B',
    advancesStrengthQueue: true,
    focusAreaHr: 'gornji dio tijela',
  },
  pyramid: {
    workoutType: 'pyramid',
    mappedRole: 'strength_B',
    roleLabelHr: 'B · Gornji dio tijela (Piramida)',
    strengthSlot: 'B',
    advancesStrengthQueue: true,
    focusAreaHr: 'gornji dio tijela',
  },
  challenge: {
    workoutType: 'challenge',
    mappedRole: 'strength_B',
    roleLabelHr: 'B · Gornji dio (Izazov sklekova)',
    strengthSlot: 'B',
    advancesStrengthQueue: true,
    focusAreaHr: 'gornji dio tijela',
  },
  isometrics: {
    workoutType: 'isometrics',
    mappedRole: 'strength_C',
    roleLabelHr: 'C · Cijelo tijelo & kontrola (Izometrija)',
    strengthSlot: 'C',
    advancesStrengthQueue: true,
    focusAreaHr: 'snaga cijelog tijela',
  },
  emom: {
    workoutType: 'emom',
    mappedRole: 'strength_C',
    roleLabelHr: 'C · Cijelo tijelo & pokret (EMOM)',
    strengthSlot: 'C',
    advancesStrengthQueue: true,
    focusAreaHr: 'snaga cijelog tijela',
  },
  core_challenge: {
    workoutType: 'core_challenge',
    mappedRole: 'strength_D',
    roleLabelHr: 'D · Opcionalna specijalizacija (Trup & lopatice)',
    strengthSlot: 'D',
    advancesStrengthQueue: true,
    focusAreaHr: 'trup i kontrola lopatica',
  },
  back_bulletproof: {
    workoutType: 'back_bulletproof',
    mappedRole: 'mobility_hip_spine',
    roleLabelHr: 'Mobilnost · Kralježnica & kukovi',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'mobilnost kralježnice i kukova',
  },
  walking_challenge: {
    workoutType: 'walking_challenge',
    mappedRole: 'cardio_aerobic',
    roleLabelHr: 'Kardio · Aerobno hodanje',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'aerobna kondicija',
  },
  running: {
    workoutType: 'running',
    mappedRole: 'cardio_aerobic',
    roleLabelHr: 'Kardio · Trčanje',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'aerobna kondicija',
  },
  tabata: {
    workoutType: 'tabata',
    mappedRole: 'cardio_intervals',
    roleLabelHr: 'Kardio · Intervali (Tabata)',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'kondicijski intervali',
  },
  shadow_boxing: {
    workoutType: 'shadow_boxing',
    mappedRole: 'cardio_intervals',
    roleLabelHr: 'Kardio & Koordinacija · Shadow Boxing',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'kardio i koordinacija',
  },
  animal_flow: {
    workoutType: 'animal_flow',
    mappedRole: 'movement_skill',
    roleLabelHr: 'Movement Skills · Animal Flow',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'vještine kretanja i koordinacija',
  },
  bjj_flow: {
    workoutType: 'bjj_flow',
    mappedRole: 'movement_skill',
    roleLabelHr: 'Movement Skills · BJJ Solo Flow',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'vještine kretanja i koordinacija',
  },
  recovery_choice: {
    workoutType: 'recovery_choice',
    mappedRole: 'recovery',
    roleLabelHr: 'Oporavak · Lagana regeneracija',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'oporavak i regeneracija',
  },
  benchmark: {
    workoutType: 'benchmark',
    mappedRole: 'benchmark',
    roleLabelHr: 'Mjesečni Benchmark test',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'mjerenje napretka',
  },
  // TataFit 2.0 Phase 3: Reconstructed Rolling Strength Program (A/B/C/D) & Split Mobility Pillars
  strength_a: {
    workoutType: 'strength_a',
    mappedRole: 'strength_A',
    roleLabelHr: 'A · Donji dio tijela & stražnji lanac',
    strengthSlot: 'A',
    advancesStrengthQueue: true,
    focusAreaHr: 'noge, gluteus i stražnji lanac',
  },
  strength_b: {
    workoutType: 'strength_b',
    mappedRole: 'strength_B',
    roleLabelHr: 'B · Gornji dio tijela & balans leđa',
    strengthSlot: 'B',
    advancesStrengthQueue: true,
    focusAreaHr: 'gornji dio tijela i stvarno povlačenje leđa',
  },
  strength_c: {
    workoutType: 'strength_c',
    mappedRole: 'strength_C',
    roleLabelHr: 'C · Cijelo tijelo & pokret',
    strengthSlot: 'C',
    advancesStrengthQueue: true,
    focusAreaHr: 'cijelotjelesna snaga, unilateralni rad i pokret',
  },
  strength_d: {
    workoutType: 'strength_d',
    mappedRole: 'strength_D',
    roleLabelHr: 'D · Opcionalna specijalizacija',
    strengthSlot: 'D',
    advancesStrengthQueue: true,
    focusAreaHr: 'opcionalna specijalizacija slabijih područja',
  },
  hip_mobility: {
    workoutType: 'hip_mobility',
    mappedRole: 'mobility_hip',
    roleLabelHr: 'Mobilnost · Hip Mobility & Resilience',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'mobilnost i otpornost kukova',
  },
  spine_thoracic: {
    workoutType: 'spine_thoracic',
    mappedRole: 'mobility_spine',
    roleLabelHr: 'Mobilnost · Spine & Thoracic Resilience',
    strengthSlot: null,
    advancesStrengthQueue: false,
    focusAreaHr: 'mobilnost i kontrola kralježnice',
  },
};

export const SLOT_LABELS_HR: Record<StrengthQueueSlot, string> = {
  A: 'A · Donji dio tijela & stražnji lanac',
  B: 'B · Gornji dio tijela & balans leđa',
  C: 'C · Cijelo tijelo & pokret',
  D: 'D · Opcionalna specijalizacija',
};

const LOWER_CATS = new Set<BalanceCategory>([
  'knee_dominant',
  'hip_dominant',
  'unilateral_lower_body',
  'gluteus',
  'hamstrings',
  'calves',
  'tibialis',
  'foot_strength',
]);

const UPPER_CATS = new Set<BalanceCategory>([
  'horizontal_push',
  'vertical_push',
  'horizontal_pull',
  'vertical_pull',
  'elbow_flexion',
  'elbow_extension',
]);

const TRUNK_CATS = new Set<BalanceCategory>([
  'anti_extension',
  'anti_rotation',
  'lateral_trunk_stability',
]);

const NON_STRENGTH_WORKOUT_TYPES = new Set<WorkoutType>([
  'walking_challenge',
  'running',
  'tabata',
  'shadow_boxing',
  'back_bulletproof',
  'hip_mobility',
  'spine_thoracic',
  'recovery_choice',
  'animal_flow',
  'bjj_flow',
  'benchmark',
]);

/**
 * Determines which main Strength Queue slot (A / B / C / D) a completed log ACTUALLY
 * fulfilled, strictly based on the ACTUALLY PERFORMED exercises.
 *
 * Guarantees (Phase 2.1):
 * - Cardio (walking, running, tabata, shadow boxing), Mobility (Spine & Hip, recovery),
 *   Movement Skills, and Benchmark NEVER advance the main Strength Queue (returns null).
 * - Micro workouts (`modeUsed === 'micro'` or `sessionScale === 'micro_session'`) NEVER
 *   automatically advance a full main Strength Queue slot (their exercise work is still
 *   honestly credited in Training Balance Engine!).
 * - Unconfirmed sessions, single-exercise snippets, or logs with insufficient/ambiguous data
 *   NEVER fabricate a slot from `log.type` (no `WORKOUT_ROLE_MAPPINGS[log.type]` fallback!).
 * - If a user swapped Lower Body for Upper Body exercises, classification matches what was ACTUALLY done.
 */
export function classifyActualStrengthSlot(
  analyzed: AnalyzedLogExecution
): StrengthQueueSlot | null {
  const { log, exercises, sessionScale, strengthUnits } = analyzed;

  // 1. Cardio, mobility, recovery, movement skill, and benchmark logs do not advance strength queue
  if (NON_STRENGTH_WORKOUT_TYPES.has(log.type)) {
    return null;
  }

  // 2. Micro workouts never auto-advance a full main Strength Queue slot
  if (sessionScale === 'micro_session' || log.modeUsed === 'micro') {
    return null;
  }

  // 3. Unconfirmed, single-activity, or insufficient strength data must never invent a slot
  if (
    sessionScale === 'single_activity' ||
    exercises.length < 2 ||
    strengthUnits < 1.35
  ) {
    return null;
  }

  let lowerUnits = 0;
  let upperUnits = 0;
  let trunkUnits = 0;
  let nonStrengthUnits = 0;

  for (const ex of exercises) {
    const { meta, doseFactor } = ex;
    if (
      meta.activityType === 'cardio' ||
      meta.activityType === 'mobility' ||
      meta.activityType === 'recovery' ||
      meta.activityType === 'skill'
    ) {
      nonStrengthUnits += doseFactor;
      continue;
    }

    if (LOWER_CATS.has(meta.primaryCategory)) {
      lowerUnits += doseFactor;
    } else if (UPPER_CATS.has(meta.primaryCategory)) {
      upperUnits += doseFactor;
    } else if (TRUNK_CATS.has(meta.primaryCategory)) {
      trunkUnits += doseFactor;
    } else if (meta.primaryCategory === 'shoulder_stability') {
      upperUnits += doseFactor * 0.4;
    }

    for (const sec of meta.secondaryCategories) {
      if (LOWER_CATS.has(sec.category)) lowerUnits += doseFactor * sec.weight * 0.5;
      else if (UPPER_CATS.has(sec.category)) upperUnits += doseFactor * sec.weight * 0.5;
      else if (TRUNK_CATS.has(sec.category)) trunkUnits += doseFactor * sec.weight * 0.5;
    }
  }

  // 4. If actual completed exercises were mostly cardio/mobility/recovery/skill, do not advance strength queue
  if (nonStrengthUnits > lowerUnits + upperUnits + trunkUnits) {
    return null;
  }

  // 5. Classify strictly from actual performed work (NO fallback to planned log.type on unconfirmed/micro/insufficient logs!)
  // Optional Specialization D with verified strength work stays classified as D so it never disrupts A/B/C order
  if (log.type === 'strength_d') {
    return 'D';
  }
  if (lowerUnits >= 1.0 && upperUnits >= 1.0) {
    return 'C';
  }
  if (lowerUnits >= 1.2 && lowerUnits >= upperUnits * 1.25) {
    return 'A';
  }
  if (upperUnits >= 1.2 && upperUnits >= lowerUnits * 1.25) {
    return 'B';
  }
  if (trunkUnits >= 1.2 && lowerUnits < 0.8 && upperUnits < 0.8) {
    return 'D';
  }

  // Insufficient or ambiguous evidence -> do NOT invent a slot!
  return null;
}

/**
 * Computes the Rolling Training Queue state strictly from actual historical completed logs.
 *
 * Rules guaranteed by construction:
 * - Remembers last actually completed main strength workout slot (A/B/C/D).
 * - Rest Days NEVER shift, reset, or penalize the queue.
 * - Skipped workouts NEVER erase priorities or shift the queue.
 * - Cardio and Mobility NEVER advance the strength queue.
 * - Never creates training debt (`hasTrainingDebt` is always `false`).
 */
export function computeStrengthQueueState(
  workoutLogs: WorkoutLog[],
  asOfDate: string,
  _balanceReport?: TrainingBalanceReport
): StrengthQueueState {
  // Strictly prior logs for recommending what comes next on asOfDate
  const priorLogs = dedupeWorkoutLogsByCanonicalIdentity(workoutLogs).filter(
    l => l.dateKey < asOfDate
  );

  const slotLastDates: Record<StrengthQueueSlot, string | null> = {
    A: null,
    B: null,
    C: null,
    D: null,
  };
  const slotLastCompletedAt: Record<StrengthQueueSlot, string | null> = {
    A: null,
    B: null,
    C: null,
    D: null,
  };

  let lastCompletedSlot: StrengthQueueSlot | null = null;
  let lastCompletedDate: string | null = null;
  let lastCompletedWorkoutType: WorkoutType | null = null;
  let strengthCompletedCount7d = 0;

  for (const log of priorLogs) {
    if (log.status !== 'completed') continue;
    const analyzed = analyzeCompletedLogExecution(log, asOfDate);
    if (!analyzed) continue;

    const slot = classifyActualStrengthSlot(analyzed);
    if (!slot) continue;

    if (!lastCompletedSlot) {
      lastCompletedSlot = slot;
      lastCompletedDate = log.dateKey;
      lastCompletedWorkoutType = log.type;
    }

    if (!slotLastDates[slot]) {
      slotLastDates[slot] = log.dateKey;
      const completionTime =
        typeof log.completedAt === 'string'
          ? log.completedAt.match(/T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/)?.[1]
          : null;
      slotLastCompletedAt[slot] =
        `${log.dateKey}T${completionTime || '00:00:00.000'}`;
    }

    // Phase 3.1 (Korekcija B): Count ONLY verified main strength workouts classified as A, B, or C
    // within the rolling 7-day window. Mobility, cardio, micro, unconfirmed, and D itself NEVER
    // increment the core main-strength count used for optional D eligibility.
    const daysAgo = diffDaysBetweenDateKeys(asOfDate, log.dateKey);
    if ((slot === 'A' || slot === 'B' || slot === 'C') && daysAgo >= 1 && daysAgo <= 7) {
      strengthCompletedCount7d += 1;
    }
  }

  // Count consecutive recent rest days leading up to asOfDate (purely informational — zero penalty/debt)
  let consecutiveRestDays = 0;
  const completedDates = new Set(
    priorLogs.filter(log => log.status === 'completed').map(log => log.dateKey)
  );
  const restDates = new Set(
    priorLogs.filter(log => log.status === 'rest_day').map(log => log.dateKey)
  );
  const [y, m, d] = asOfDate.split('-').map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d));
  for (let i = 1; i <= 14; i++) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const key = cursor.toISOString().slice(0, 10);
    if (restDates.has(key) && !completedDates.has(key)) {
      consecutiveRestDays += 1;
    } else {
      break;
    }
  }

  // Phase 3.1 (Korekcija B): Strictly use verified A/B/C main strength session count in rolling 7d
  // (NEVER balanceReport.domains.strength_muscular.sessions7d, which includes partial credit from
  // mobility exercises such as back_adapted_split_squat).
  const verifiedMainStrengthCount7d = strengthCompletedCount7d;

  // Determine next natural slot in the rolling A -> B -> C cycle:
  // 1) After optional D, ALWAYS resume whichever core slot in A/B/C was trained longest ago (NEVER repeat D).
  // 2) Only when >= 3 verified A/B/C main strength workouts are completed in rolling 7d, D becomes eligible.
  // 3) Otherwise continue the natural A -> B -> C progression.
  let nextNaturalSlot: StrengthQueueSlot;
  if (lastCompletedSlot === 'D') {
    const coreSlots: StrengthQueueSlot[] = ['A', 'B', 'C'];
    nextNaturalSlot = coreSlots.sort((s1, s2) => {
      const d1 = slotLastCompletedAt[s1] || slotLastDates[s1] || '0000-00-00';
      const d2 = slotLastCompletedAt[s2] || slotLastDates[s2] || '0000-00-00';
      return d1.localeCompare(d2) || s1.localeCompare(s2);
    })[0];
  } else if (verifiedMainStrengthCount7d >= 3) {
    nextNaturalSlot = 'D';
  } else if (!lastCompletedSlot) {
    nextNaturalSlot = 'A';
  } else if (lastCompletedSlot === 'A') {
    nextNaturalSlot = 'B';
  } else if (lastCompletedSlot === 'B') {
    nextNaturalSlot = 'C';
  } else {
    nextNaturalSlot = 'A';
  }

  return {
    lastCompletedSlot,
    lastCompletedDate,
    lastCompletedWorkoutType,
    nextNaturalSlot,
    strengthSessions7d: verifiedMainStrengthCount7d,
    strengthCompletedCount7d: verifiedMainStrengthCount7d,
    slotLastDates,
    consecutiveRestDays,
    hasTrainingDebt: false,
  };
}

function collectWorkoutExerciseVariants(workout: DailyWorkout): ExerciseItem[] {
  const byId = new Map<string, ExerciseItem>();
  for (const exercise of workout.exercises || []) if (exercise?.id && !byId.has(exercise.id)) byId.set(exercise.id, exercise);
  for (const section of workout.sections || []) {
    for (const exercise of section.exercises || []) if (exercise?.id && !byId.has(exercise.id)) byId.set(exercise.id, exercise);
  }
  for (const exercise of workout.microExercises || []) if (exercise?.id && !byId.has(exercise.id)) byId.set(exercise.id, exercise);
  return Array.from(byId.values());
}

/** Audits all executable representations, not only the canonical exercises array. */
export function checkWorkoutEquipmentFeasibility(
  workout: DailyWorkout,
  ownedEquipment: EquipmentId[]
): {
  isEquipmentFeasible: boolean;
  incompatibleExerciseNames: string[];
  incompatibleExerciseIds: string[];
  compatibleCount: number;
  checkedExerciseCount: number;
} {
  const variants = collectWorkoutExerciseVariants(workout);
  const incompatible = variants.filter(ex => !isExerciseCompatibleWithEquipment(ex, ownedEquipment));
  const unresolvedIds = workout.equipmentAdaptation?.unresolvedExerciseIds || [];
  const unresolvedNames = workout.equipmentAdaptation?.unresolvedExerciseNames || [];
  const incompatibleIds = Array.from(new Set([...incompatible.map(ex => ex.id), ...unresolvedIds]));
  const namesById = new Map(variants.map(ex => [ex.id, ex.name]));
  const incompatibleNames = Array.from(new Set([
    ...incompatible.map(ex => ex.name),
    ...unresolvedNames,
    ...unresolvedIds.map(id => namesById.get(id) || id),
  ]));
  return {
    isEquipmentFeasible: incompatibleIds.length === 0 && workout.equipmentAdaptation?.isFeasible !== false,
    incompatibleExerciseNames: incompatibleNames,
    incompatibleExerciseIds: incompatibleIds,
    compatibleCount: variants.length - incompatible.length,
    checkedExerciseCount: variants.length,
  };
}

/**
 * Adapts all executable variants with one consistent replacement map.
 * If any required exercise has no compatible replacement, the source workout is retained
 * for retry but explicitly marked infeasible; callers must not display it as executable.
 */
export function adaptWorkoutForOwnedEquipment(
  workout: DailyWorkout,
  ownedEquipment: EquipmentId[],
  benchmarkScale?: BenchmarkScaling
): DailyWorkout {
  const variants = collectWorkoutExerciseVariants(workout);
  const incompatible = variants.filter(ex => !isExerciseCompatibleWithEquipment(ex, ownedEquipment));

  if (incompatible.length === 0) {
    const clean: DailyWorkout = {
      ...workout,
      equipmentAdaptation: { isFeasible: true, unresolvedExerciseIds: [], unresolvedExerciseNames: [] },
    };
    return benchmarkScale ? enforceBenchmarkPushupConstraintsOnWorkout(clean, benchmarkScale) : clean;
  }

  const existingExercises = variants.filter(ex => isExerciseCompatibleWithEquipment(ex, ownedEquipment));
  const replacementMap = new Map<string, ExerciseItem>();
  const unresolved: ExerciseItem[] = [];
  for (const exercise of incompatible) {
    const alternatives = getExerciseAlternatives(exercise, existingExercises, ownedEquipment, benchmarkScale);
    const replacement = alternatives.find(candidate => isExerciseCompatibleWithEquipment(candidate, ownedEquipment));
    if (!replacement) {
      unresolved.push(exercise);
      continue;
    }
    replacementMap.set(exercise.id, replacement);
    existingExercises.push(replacement);
  }

  if (unresolved.length > 0) {
    return {
      ...workout,
      equipmentAdaptation: {
        isFeasible: false,
        unresolvedExerciseIds: unresolved.map(ex => ex.id),
        unresolvedExerciseNames: unresolved.map(ex => ex.name),
      },
    };
  }

  const adaptSlot = (exercise: ExerciseItem): ExerciseItem => {
    if (isExerciseCompatibleWithEquipment(exercise, ownedEquipment)) return exercise;
    const replacement = replacementMap.get(exercise.id);
    if (!replacement) return exercise;
    return {
      ...replacement,
      sets: exercise.sets,
      reps: exercise.reps,
      ...(exercise.targetCount !== undefined ? { targetCount: exercise.targetCount } : {}),
      ...(exercise.durationSeconds !== undefined ? { durationSeconds: exercise.durationSeconds } : {}),
      ...(exercise.isTimed !== undefined ? { isTimed: exercise.isTimed } : {}),
      ...(exercise.tempo !== undefined ? { tempo: exercise.tempo } : {}),
      ...(exercise.restSeconds !== undefined ? { restSeconds: exercise.restSeconds } : {}),
    };
  };

  const adapted: DailyWorkout = {
    ...workout,
    exercises: (workout.exercises || []).map(adaptSlot),
    ...(workout.sections ? { sections: workout.sections.map(section => ({ ...section, exercises: (section.exercises || []).map(adaptSlot) })) } : {}),
    ...(workout.microExercises ? { microExercises: workout.microExercises.map(adaptSlot) } : {}),
    equipmentAdaptation: { isFeasible: true, unresolvedExerciseIds: [], unresolvedExerciseNames: [] },
  };
  const benchmarkAdapted = benchmarkScale ? enforceBenchmarkPushupConstraintsOnWorkout(adapted, benchmarkScale) : adapted;
  const finalIncompatible = collectWorkoutExerciseVariants(benchmarkAdapted).filter(
    ex => !isExerciseCompatibleWithEquipment(ex, ownedEquipment)
  );
  if (finalIncompatible.length > 0) {
    return {
      ...workout,
      equipmentAdaptation: {
        isFeasible: false,
        unresolvedExerciseIds: finalIncompatible.map(ex => ex.id),
        unresolvedExerciseNames: finalIncompatible.map(ex => ex.name),
      },
    };
  }
  return benchmarkAdapted;
}

function getWorkoutCategories(workout: DailyWorkout, ownedEquipment: EquipmentId[]): BalanceCategory[] {
  const cats = new Set<BalanceCategory>();
  for (const ex of collectWorkoutExerciseVariants(workout)) {
    if (!isExerciseCompatibleWithEquipment(ex, ownedEquipment)) continue;
    const meta = getExerciseMetadata(ex);
    cats.add(meta.primaryCategory);
    for (const sec of meta.secondaryCategories) {
      if (sec.weight >= 0.4) {
        cats.add(sec.category);
      }
    }
  }
  return Array.from(cats);
}

function buildTopUnderrepresentedSummary(
  balance: TrainingBalanceReport
): UnderrepresentedAreaBadge[] {
  const badges: UnderrepresentedAreaBadge[] = [];

  // Aggregate human-friendly regional checks so the UI stays crisp (max 4 concise items)
  const lowerCats: BalanceCategory[] = [
    'knee_dominant',
    'gluteus',
    'unilateral_lower_body',
    'hamstrings',
    'calves',
    'tibialis',
  ];
  const lowerUnits = lowerCats.reduce((s, c) => s + balance.categories[c].workUnits7d, 0);
  const lowerDays = lowerCats
    .map(c => balance.categories[c].daysSinceLastTrained)
    .filter((d): d is number => d !== null);
  const minLowerDays = lowerDays.length > 0 ? Math.min(...lowerDays) : null;

  if (lowerUnits < 2.2) {
    badges.push({
      key: 'lower_body',
      labelHr: 'Noge i stražnji lanac',
      daysSince: minLowerDays,
      detailHr:
        minLowerDays === null
          ? 'Bez snage nogu u zadnjih 7d'
          : `Zadnji put prije ${minLowerDays} d`,
    });
  }

  if (balance.pullingAudit.isTruePullingUnderrepresented) {
    const pullDays = [
      balance.categories.horizontal_pull.daysSinceLastTrained,
      balance.categories.vertical_pull.daysSinceLastTrained,
    ].filter((d): d is number => d !== null);
    const minPullDays = pullDays.length > 0 ? Math.min(...pullDays) : null;
    badges.push({
      key: 'pulling_strength',
      labelHr: 'Povlačenje leđa (snaga)',
      daysSince: minPullDays,
      detailHr: balance.pullingAudit.isPullingEquipmentLimited
        ? 'Ograničeno opremom'
        : balance.pullingAudit.scapularControlUnits7d > 0
        ? 'Samo kontrola lopatica u 7d'
        : 'Slabije zastupljeno u 7d',
    });
  }

  const hipMob = balance.categories.hip_mobility;
  if (hipMob.status === 'neglected' || hipMob.status === 'underrepresented') {
    badges.push({
      key: 'hip_mobility',
      labelHr: 'Mobilnost kukova',
      daysSince: hipMob.daysSinceLastTrained,
      detailHr:
        hipMob.daysSinceLastTrained === null
          ? 'Slabije zastupljeno u 7d'
          : `Prije ${hipMob.daysSinceLastTrained} d`,
    });
  }

  const spineMob = balance.categories.spine_thoracic_mobility;
  if (spineMob.status === 'neglected' || spineMob.status === 'underrepresented') {
    badges.push({
      key: 'spine_mobility',
      labelHr: 'Mobilnost kralježnice',
      daysSince: spineMob.daysSinceLastTrained,
      detailHr:
        spineMob.daysSinceLastTrained === null
          ? 'Slabije zastupljeno u 7d'
          : `Prije ${spineMob.daysSinceLastTrained} d`,
    });
  }

  const cardioDomain = balance.domains.cardiovascular_fitness;
  if (cardioDomain.status === 'neglected' || cardioDomain.status === 'underrepresented') {
    badges.push({
      key: 'cardio',
      labelHr: 'Kardio kondicija',
      daysSince: cardioDomain.daysSinceLastTrained,
      detailHr:
        cardioDomain.daysSinceLastTrained === null
          ? 'Bez kardio sesije u 7d'
          : `Prije ${cardioDomain.daysSinceLastTrained} d`,
    });
  }

  const pushCat = balance.categories.horizontal_push;
  if (pushCat.status === 'neglected') {
    badges.push({
      key: 'upper_push',
      labelHr: 'Potisak gornjeg dijela',
      daysSince: pushCat.daysSinceLastTrained,
      detailHr:
        pushCat.daysSinceLastTrained === null
          ? 'Slabije zastupljeno u 7d'
          : `Prije ${pushCat.daysSinceLastTrained} d`,
    });
  }

  const skillsDomain = balance.domains.movement_skills;
  if (skillsDomain.status === 'neglected' && badges.length < 4) {
    badges.push({
      key: 'movement_skills',
      labelHr: 'Vještine kretanja',
      daysSince: skillsDomain.daysSinceLastTrained,
      detailHr: 'Bez Animal/BJJ flowa u 7d',
    });
  }

  return badges.slice(0, 4);
}

export interface AdaptiveRecommendationOptions {
  dateKey: string;
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  readiness?: DailyReadiness;
  readinessLevel?: ReadinessLevel;
  preferredMode?: TataWorkoutMode;
  benchmarkShouldRunToday?: boolean;
  backDaysSince?: number | null;
}

/**
 * Joint Rolling Training Queue + Training Balance Engine recommendation engine.
 * Combines:
 * 1. Actual completed workouts & exercises (never planned titles)
 * 2. Underrepresented categories across all 23 tracked areas & 5 domains
 * 3. Rolling Strength Queue state (A -> B -> C, optional D; unaffected by Rest Days, Cardio, Mobility)
 * 4. Readiness & fatigue (scales volume/mode without erasing underlying priorities)
 * 5. Available home equipment (never recommends unavailable exercises)
 * 6. User mode/time preference & full freedom to pick any alternative or Rest Day
 */
export function computeAdaptiveRecommendation(
  opts: AdaptiveRecommendationOptions
): AdaptiveRecommendation {
  const {
    dateKey,
    progression,
    workoutLogs,
    readiness,
    preferredMode,
    benchmarkShouldRunToday = false,
    backDaysSince = null,
  } = opts;

  const effectiveReadinessLevel = readiness?.level ?? opts.readinessLevel;
  const ownedEquipment = normalizeUserEquipmentInventory(
    progression.equipmentInventory ?? DEFAULT_USER_EQUIPMENT
  );
  const isHealthProfile = progression.preferences?.backInjuryAwareness !== false;

  // Balance report & queue state strictly evaluate prior logs before `dateKey`
  const priorLogs = workoutLogs.filter(l => l.dateKey < dateKey);
  const balanceReport = computeTrainingBalance(priorLogs, dateKey, ownedEquipment);
  const queueState = computeStrengthQueueState(priorLogs, dateKey, balanceReport);
  const recentAnatomicalPainEvents = priorLogs
    .filter(log => log.status === 'completed' && diffDaysBetweenDateKeys(dateKey, log.dateKey) <= 7)
    .flatMap(log => (log.performedExercises || [])
      .flatMap(record => record.painEvents || []));
  const anatomicallySafeCandidateTypes = new Set<WorkoutType>();

  const database = getWorkoutDatabase(progression, priorLogs, dateKey);
  const topUnderrepresentedAreas = buildTopUnderrepresentedSummary(balanceReport);

  const isVolumeAdjustedForRecovery =
    effectiveReadinessLevel === 'red' ||
    effectiveReadinessLevel === 'yellow' ||
    Boolean(readiness?.isVolumeReduced);

  const recommendedMode: TataWorkoutMode =
    effectiveReadinessLevel === 'red'
      ? 'micro'
      : readiness?.recommendedMode
      ? readiness.recommendedMode
      : effectiveReadinessLevel === 'yellow'
      ? 'micro'
      : preferredMode || progression.preferences?.activeTataMode || 'standard';

  // Score primary Phase 3 programs + cardio/skills + compatible legacy templates transparently
  const PRIMARY_PHASE3_STRENGTH_TYPES = new Set<WorkoutType>([
    'strength_a',
    'strength_b',
    'strength_c',
    'strength_d',
  ]);
  const PRIMARY_PHASE3_MOBILITY_TYPES = new Set<WorkoutType>([
    'hip_mobility',
    'spine_thoracic',
  ]);

  const candidateTypes: WorkoutType[] = [
    'strength_a',
    'strength_b',
    'strength_c',
    'strength_d',
    'hip_mobility',
    'spine_thoracic',
    'animal_flow',
    'walking_challenge',
    'running',
    'tabata',
    'shadow_boxing',
    // Legacy templates kept for full backward compatibility & user flexibility
    'squat_challenge',
    'calisthenics',
    'pyramid',
    'challenge',
    'isometrics',
    'emom',
    'core_challenge',
    'back_bulletproof',
  ];

  const scoredCandidates: WorkoutCandidateOption[] = [];
  const pushLoadHigh =
    balanceReport.categories.horizontal_push.status === 'high_recent' ||
    balanceReport.categories.horizontal_push.workUnits7d >= 2.6;
  const lowerNeglected =
    balanceReport.categories.knee_dominant.workUnits7d < 0.6 &&
    balanceReport.categories.gluteus.workUnits7d < 0.8;
  const upperTrainedRecently =
    (balanceReport.categories.horizontal_push.daysSinceLastTrained !== null &&
      balanceReport.categories.horizontal_push.daysSinceLastTrained <= 2) ||
    queueState.lastCompletedSlot === 'B';

  const yesterdayCompletedTypes = new Set(
    priorLogs
      .filter(l => l.status === 'completed' && diffDaysBetweenDateKeys(dateKey, l.dateKey) === 1)
      .map(l => l.type)
  );

  for (const wType of candidateTypes) {
    const template = database.find(w => w.type === wType);
    if (!template) continue;

    const mapping = WORKOUT_ROLE_MAPPINGS[wType];
    const adaptedTemplate = adaptWorkoutForOwnedEquipment(template, ownedEquipment);
    const feasibility = checkWorkoutEquipmentFeasibility(adaptedTemplate, ownedEquipment);
    const candidateExercises = collectWorkoutExerciseVariants(adaptedTemplate);
    const hasAnatomicalConstraint = candidateExercises.some(ex =>
      assessExerciseAnatomicalSafety(getExerciseMetadata(ex), recentAnatomicalPainEvents).level !== 'clear'
    );
    if (!hasAnatomicalConstraint) anatomicallySafeCandidateTypes.add(wType);
    const cats = getWorkoutCategories(template, ownedEquipment);

    // 1. Category need alignment (average + top need of exercises that are equipment-feasible)
    const priorityValues = cats.map(c => balanceReport.categories[c]?.priorityScore || 0);
    const avgNeed =
      priorityValues.length > 0
        ? priorityValues.reduce((s, v) => s + v, 0) / priorityValues.length
        : 0;
    const maxNeed = priorityValues.length > 0 ? Math.max(...priorityValues) : 0;

    // 2. High-load & consecutive-day overlap penalty
    let highLoadPenalty = 0;
    for (const c of cats) {
      const rec = balanceReport.categories[c];
      if (!rec) continue;
      if (rec.status === 'high_recent') highLoadPenalty += 10;
      if (rec.daysSinceLastTrained !== null && rec.daysSinceLastTrained <= 1) {
        highLoadPenalty += 8;
      }
    }

    // Extra guard: if push volume is already high, strongly avoid recommending push-heavy sessions
    if (pushLoadHigh && (wType === 'calisthenics' || wType === 'pyramid' || wType === 'challenge')) {
      highLoadPenalty += 18;
    } else if (pushLoadHigh && wType === 'strength_b') {
      highLoadPenalty += 12;
    }

    // Avoid repeating identical workout type back-to-back
    const sameTypeYesterdayPenalty = yesterdayCompletedTypes.has(wType) ? 24 : 0;

    // 3. Rolling Queue slot alignment
    // Phase 3.1 (Korekcija B): Optional Trening D is eligible ONLY when >= 3 verified A/B/C main
    // strength workouts are completed in rolling 7d AND the previous completed slot was NOT D.
    const isCoreStrengthTargetMet = queueState.strengthCompletedCount7d >= 3;
    const isOptionalDEligible = isCoreStrengthTargetMet && queueState.lastCompletedSlot !== 'D';

    let queueBonus = 0;
    if (mapping.advancesStrengthQueue && mapping.strengthSlot) {
      // Prefer the reconstructed Phase 3 A/B/C/D templates over legacy templates of the same slot
      if (PRIMARY_PHASE3_STRENGTH_TYPES.has(wType)) {
        queueBonus += 6;
      }

      if (!isOptionalDEligible) {
        if (mapping.strengthSlot === queueState.nextNaturalSlot) {
          queueBonus += 14;
        } else if (mapping.strengthSlot === 'A' && lowerNeglected) {
          // Strong balance override when legs are genuinely neglected
          queueBonus += 18;
        } else if (mapping.strengthSlot === 'D') {
          // Hard guard: keep D strictly optional and NEVER auto-recommended until 3 verified A/B/C
          // main strength sessions are completed (and never immediately after D).
          queueBonus -= 22;
        }
      } else {
        // 3 verified A/B/C main strength sessions achieved in rolling 7d -> optional D or non-strength pillars shine
        if (wType === 'strength_d') queueBonus += 18;
        else if (mapping.strengthSlot === 'D') queueBonus += 10;
        else queueBonus -= 14;
      }

      // Within legacy Slot B/C templates, preserve prior tie-breakers
      if (mapping.strengthSlot === 'B' && wType === 'calisthenics') {
        queueBonus += 2;
      }
      if (mapping.strengthSlot === 'C' && wType === 'isometrics') {
        queueBonus += 1.5;
      }
    } else {
      // Non-strength modalities (Separated Hip/Spine Mobility, Cardio, Skills) — NEVER shift Strength Queue
      const hipLow = balanceReport.domains.hip_mobility_resilience.status === 'neglected';
      const spineLow = balanceReport.domains.spine_thoracic_resilience.status === 'neglected';

      if (PRIMARY_PHASE3_MOBILITY_TYPES.has(wType)) {
        queueBonus += 3;
      }

      if (wType === 'hip_mobility') {
        if (isCoreStrengthTargetMet && hipLow) {
          queueBonus += 13;
        } else if (hipLow && !lowerNeglected) {
          queueBonus += 7;
        }
      } else if (wType === 'spine_thoracic') {
        if (isHealthProfile && backDaysSince !== null && backDaysSince > 7) {
          queueBonus += 16;
        } else if (isCoreStrengthTargetMet && spineLow) {
          queueBonus += 13;
        } else if (spineLow && !lowerNeglected) {
          queueBonus += 7;
        }
      } else if (wType === 'back_bulletproof') {
        // Kept for legacy compatibility, slightly behind split hip_mobility / spine_thoracic pillars
        if (isHealthProfile && backDaysSince !== null && backDaysSince > 7) {
          queueBonus += 12;
        } else if (isCoreStrengthTargetMet && hipLow && spineLow) {
          queueBonus += 10;
        }
      } else if (wType === 'walking_challenge' || wType === 'running') {
        if (
          isCoreStrengthTargetMet &&
          balanceReport.domains.cardiovascular_fitness.sessions7d < 1.5
        ) {
          queueBonus += 10;
        }
      } else if (wType === 'animal_flow') {
        if (
          isCoreStrengthTargetMet &&
          balanceReport.domains.movement_skills.sessions7d < 0.8
        ) {
          queueBonus += 9;
        }
      }
    }

    // 4. Readiness alignment (yellow zone slightly favors joint-friendly/controlled work without breaking priority)
    let readinessMod = 0;
    if (effectiveReadinessLevel === 'yellow') {
      if (wType === 'tabata' || wType === 'running' || wType === 'emom') {
        readinessMod -= 10;
      } else if (
        wType === 'hip_mobility' ||
        wType === 'spine_thoracic' ||
        wType === 'back_bulletproof' ||
        wType === 'isometrics' ||
        wType === 'walking_challenge'
      ) {
        readinessMod += 3;
      }
    }

    // 5. Equipment feasibility penalty (never pick an infeasible template over a feasible one!)
    const equipmentPenalty = feasibility.isEquipmentFeasible
      ? 0
      : feasibility.compatibleCount === 0
      ? 100
      : 28;
    const anatomicalPenalty = hasAnatomicalConstraint ? 100 : 0;

    const totalScore = Math.round(
      (avgNeed * 1.1 + maxNeed * 0.45 + queueBonus + readinessMod - highLoadPenalty - sameTypeYesterdayPenalty - equipmentPenalty - anatomicalPenalty) *
        10
    ) / 10;

    let shortReasonHr = mapping.roleLabelHr;
    if (!feasibility.isEquipmentFeasible) {
      shortReasonHr = `Nema potpune kompatibilne prilagodbe (oprema: ${feasibility.incompatibleExerciseNames.length} vj.)`;
    } else if (mapping.strengthSlot === 'A' && lowerNeglected) {
      shortReasonHr = 'Noge i stražnji lanac su prioritet u 7d';
    } else if (mapping.strengthSlot === queueState.nextNaturalSlot && !isOptionalDEligible) {
      shortReasonHr = `Sljedeći u redu snage (${mapping.strengthSlot})`;
    } else if (mapping.strengthSlot === 'D') {
      shortReasonHr = 'Opcionalni 4. trening (nula duga ako preskočiš)';
    } else if (wType === 'hip_mobility') {
      shortReasonHr = 'Odvojena mobilnost kukova (ne pomiče red snage)';
    } else if (wType === 'spine_thoracic') {
      shortReasonHr = 'Odvojena mobilnost kralježnice (ne pomiče red snage)';
    } else if (wType === 'back_bulletproof') {
      shortReasonHr = 'Kombinirani Spine & Hip protokol (ne pomiče red snage)';
    } else if (wType === 'walking_challenge' || wType === 'running' || wType === 'tabata') {
      shortReasonHr = 'Kardio (ne pomiče red snage)';
    } else if (wType === 'animal_flow') {
      shortReasonHr = 'Vještine kretanja i koordinacija';
    }

    scoredCandidates.push({
      workoutType: wType,
      title: template.title,
      typeLabel: template.typeLabel,
      mappedRole: mapping.mappedRole,
      roleLabelHr: mapping.roleLabelHr,
      strengthSlot: mapping.strengthSlot,
      advancesStrengthQueue: mapping.advancesStrengthQueue,
      score: totalScore,
      isEquipmentFeasible: feasibility.isEquipmentFeasible,
      isAnatomicallySafe: !hasAnatomicalConstraint,
      incompatibleExerciseNames: feasibility.incompatibleExerciseNames,
      shortReasonHr,
    });
  }

  const benchmarkTemplate = database.find(w => w.type === 'benchmark') || BENCHMARK_WORKOUT_TEMPLATE;
  const adaptedBenchmark = adaptWorkoutForOwnedEquipment(benchmarkTemplate, ownedEquipment);
  const benchmarkEquipmentFeasible = checkWorkoutEquipmentFeasibility(adaptedBenchmark, ownedEquipment).isEquipmentFeasible;
  const benchmarkAnatomicallySafe = collectWorkoutExerciseVariants(adaptedBenchmark).every(ex =>
    assessExerciseAnatomicalSafety(getExerciseMetadata(ex), recentAnatomicalPainEvents).level === 'clear'
  );
  const canRunBenchmarkToday =
    benchmarkShouldRunToday && benchmarkEquipmentFeasible && benchmarkAnatomicallySafe;

  scoredCandidates.sort((a, b) => b.score - a.score);

  // Determine final winner (respecting Red Readiness and Monthly Benchmark)
  let winner: WorkoutCandidateOption;
  let headlineHr: string;
  let explanationHr: string;

  const hasSafeFeasibleCandidate = scoredCandidates.some(c =>
    c.isEquipmentFeasible && anatomicallySafeCandidateTypes.has(c.workoutType)
  );

  if (effectiveReadinessLevel === 'red' || !hasSafeFeasibleCandidate) {
    const recoveryTemplate = database.find(w => w.type === 'recovery_choice');
    const topPriority = scoredCandidates[0];
    winner = {
      workoutType: 'recovery_choice',
      title: recoveryTemplate?.title || 'Pametan Oporavak & Regeneracija',
      typeLabel: recoveryTemplate?.typeLabel || 'Oporavak',
      mappedRole: 'recovery',
      roleLabelHr: WORKOUT_ROLE_MAPPINGS.recovery_choice.roleLabelHr,
      strengthSlot: null,
      advancesStrengthQueue: false,
      score: 100,
      isEquipmentFeasible: true,
      isAnatomicallySafe: true,
      incompatibleExerciseNames: [],
      shortReasonHr: 'Prioritet oporavka zbog niske spremnosti',
    };
    const preservedFocus = topPriority
      ? WORKOUT_ROLE_MAPPINGS[topPriority.workoutType].focusAreaHr
      : 'sljedeći trening snage';
    const hasAnyEquipmentFeasibleCandidate = scoredCandidates.some(c => c.isEquipmentFeasible);
    headlineHr = effectiveReadinessLevel === 'red'
      ? 'Oporavak ili Dan odmora (niska spremnost)'
      : hasAnyEquipmentFeasibleCandidate
        ? 'Oporavak ili Dan odmora (anatomska sigurnost)'
        : 'Oporavak ili Dan odmora (nedostupna oprema)';
    explanationHr = effectiveReadinessLevel === 'red'
      ? `Predlažemo laganu regeneraciju ili Dan odmora zbog niske spremnosti i umora. Prioritet (${preservedFocus}) ostaje sačuvan u redu bez gubitka napretka.`
      : hasAnyEquipmentFeasibleCandidate
        ? 'Nijedan izvediv trening nije prošao anatomsku sigurnosnu provjeru prema nedavno prijavljenoj boli. Predlažemo oporavak ili odmor; red treninga ostaje sačuvan.'
        : 'Nijedan ponuđeni trening nema potpunu kompatibilnu varijantu s trenutačno dostupnom opremom. Predlažemo oporavak ili odmor; red treninga ostaje sačuvan.';
  } else if (canRunBenchmarkToday) {
    const benchTemplate = database.find(w => w.type === 'benchmark');
    winner = {
      workoutType: 'benchmark',
      title: benchTemplate?.title || 'Mjesečni Benchmark Test',
      typeLabel: benchTemplate?.typeLabel || 'Benchmark',
      mappedRole: 'benchmark',
      roleLabelHr: WORKOUT_ROLE_MAPPINGS.benchmark.roleLabelHr,
      strengthSlot: null,
      advancesStrengthQueue: false,
      score: 100,
      isEquipmentFeasible: true,
      isAnatomicallySafe: true,
      incompatibleExerciseNames: [],
      shortReasonHr: 'Mjesečno mjerenje u Zelenoj zoni',
    };
    headlineHr = 'Mjesečni Benchmark Test (Zelena zona)';
    explanationHr =
      'Zelena zona je aktivna i vrijeme je za mjesečnu provjeru snage i izdržljivosti. Redoslijed glavnih treninga snage ostaje sačuvan.';
  } else {
    // Pick top feasible candidate (fallback to highest scored if all require equipment adaptation)
    winner =
      scoredCandidates.find(c => c.isEquipmentFeasible && anatomicallySafeCandidateTypes.has(c.workoutType)) ||
      scoredCandidates.find(c => anatomicallySafeCandidateTypes.has(c.workoutType)) ||
      scoredCandidates[0];

    const winnerMapping = WORKOUT_ROLE_MAPPINGS[winner.workoutType];
    headlineHr = winner.title;

    if (effectiveReadinessLevel === 'yellow' || readiness?.isVolumeReduced) {
      explanationHr = `Predlažemo kraću sesiju zbog višeg umora. Prioritet (${winnerMapping.focusAreaHr}) ostaje, ali volumen je smanjen.`;
    } else if (winner.strengthSlot === 'A') {
      if (upperTrainedRecently || pushLoadHigh) {
        explanationHr =
          'Preporučujemo Donji lanac & Noge (A) jer je rad nogu slabije zastupljen u posljednjih sedam dana, dok je gornji dio tijela nedavno treniran.';
      } else {
        explanationHr =
          'Preporučujemo Donji lanac & Noge (A) jer su kvadricepsi, gluteus i stražnji lanac trenutno najprioritetniji u pokretnom 7-dnevnom prozoru.';
      }
    } else if (winner.strengthSlot === 'B') {
      explanationHr =
        queueState.lastCompletedSlot === 'A'
          ? 'Preporučujemo Gornji dio & Balans leđa (B) kao prirodan nastavak nakon treninga donjeg dijela tijela, uz rasterećenje nogu.'
          : 'Preporučujemo Gornji dio & Balans leđa (B) jer je gornji dio tijela svjež i slabije zastupljen u posljednjih 7 dana.';
    } else if (winner.strengthSlot === 'C') {
      explanationHr =
        'Preporučujemo Cijelo tijelo & Pokret (C) za spajanje snage, kontrole trupa i funkcionalnih obrazaca nakon prethodnih treninga.';
    } else if (winner.strengthSlot === 'D') {
      explanationHr =
        'Tri glavna treninga snage u zadnjih 7 dana su već ostvarena — ovaj opcionalni trening (D) usmjeren je na slabije zastupljene dijelove (dodatno povlačenje, lopatice, ruke, stopala i pokret) bez ikakve obveze.';
    } else if (winner.workoutType === 'hip_mobility') {
      explanationHr =
        'Preporučujemo zaseban program Hip Mobility & Resilience jer je mobilnost kukova slabije zastupljena u zadnjih 7 dana. Ovaj program ne pomiče redoslijed treninga snage.';
    } else if (winner.workoutType === 'spine_thoracic') {
      explanationHr =
        'Preporučujemo zaseban program Spine & Thoracic Resilience za torakalnu mobilnost, segmentnu kontrolu kralježnice i trup. Ovaj program ne pomiče redoslijed treninga snage.';
    } else if (winner.workoutType === 'back_bulletproof') {
      explanationHr =
        'Preporučujemo Spine & Hip protokol jer su mobilnost kukova i kralježnice slabije zastupljene u zadnjih 7 dana. Ovaj trening ne pomiče tvoj red treninga snage.';
    } else if (winner.workoutType === 'walking_challenge' || winner.workoutType === 'running') {
      explanationHr =
        'Preporučujemo aerobni kardio jer je kardiovaskularna kondicija slabije zastupljena u zadnjih 7 dana, dok red treninga snage ostaje sačuvan.';
    } else if (winner.workoutType === 'animal_flow') {
      explanationHr =
        'Preporučujemo Animal Flow jer su vještine kretanja i koordinacija slabije zastupljene u zadnjih 7 dana.';
    } else {
      explanationHr = `Odabrano prema stvarnoj ravnoteži treninga u zadnjih 7 dana (${winnerMapping.roleLabelHr}).`;
    }

    if (queueState.consecutiveRestDays >= 2) {
      explanationHr += ` Nakon ${queueState.consecutiveRestDays} dana odmora nastavljaš bez ikakvog duga ili nadoknađivanja.`;
    }
  }

  // Secondary gentle hint (Hip mobility or Spine reminder or pulling strength / equipment note)
  let secondaryHintHr: string | undefined;
  const hipLow =
    balanceReport.categories.hip_mobility.status === 'neglected' ||
    balanceReport.categories.hip_mobility.status === 'underrepresented';
  const spineLow =
    balanceReport.categories.spine_thoracic_mobility.status === 'neglected' ||
    balanceReport.categories.spine_thoracic_mobility.status === 'underrepresented';

  if (winner.workoutType !== 'hip_mobility' && winner.workoutType !== 'back_bulletproof' && hipLow) {
    secondaryHintHr =
      'Mobilnost kukova je slabije zastupljena u 7d — po želji možeš bilo kad pokrenuti zaseban Hip Mobility program.';
  } else if (winner.workoutType !== 'spine_thoracic' && winner.workoutType !== 'back_bulletproof' && spineLow) {
    secondaryHintHr =
      'Mobilnost kralježnice je slabije zastupljena u 7d — zaseban Spine & Thoracic program dostupan je jednim klikom.';
  } else if (balanceReport.pullingAudit.isTruePullingUnderrepresented) {
    secondaryHintHr = balanceReport.pullingAudit.noteHr;
  }

  // Build curated diverse alternative options for one-tap user freedom (A/B/C/D + Mobility + Cardio + Skills)
  const alternativeOptions: WorkoutCandidateOption[] = [];
  const desiredAlternativeTypes: WorkoutType[] = [
    'strength_a',
    'strength_b',
    'strength_c',
    'strength_d',
    'hip_mobility',
    'spine_thoracic',
    'walking_challenge',
    'running',
    'animal_flow',
  ];

  for (const altType of desiredAlternativeTypes) {
    if (altType === winner.workoutType) continue;
    const match = scoredCandidates.find(c => c.workoutType === altType);
    if (match && match.isEquipmentFeasible && match.isAnatomicallySafe) {
      alternativeOptions.push(match);
    }
    if (alternativeOptions.length >= 7) break;
  }

  if (alternativeOptions.length < 7) {
    for (const c of scoredCandidates) {
      if (c.workoutType === winner.workoutType) continue;
      if (alternativeOptions.some(a => a.workoutType === c.workoutType)) continue;
      if (!c.isEquipmentFeasible || !c.isAnatomicallySafe) continue;
      alternativeOptions.push(c);
      if (alternativeOptions.length >= 7) break;
    }
  }

  // Extract recommended workout duration, goal, and top developed category labels for clean UI summary
  const winnerTemplate = database.find(w => w.type === winner.workoutType);
  const recommendedDurationMin =
    recommendedMode === 'micro'
      ? 7
      : winnerTemplate?.durationMin;
  const recommendedGoalHr =
    winnerTemplate?.primaryGoalHr || winnerTemplate?.tagline;
  const winnerCats = winnerTemplate
    ? (winnerTemplate.targetCategories && winnerTemplate.targetCategories.length > 0
        ? winnerTemplate.targetCategories
        : getWorkoutCategories(winnerTemplate, ownedEquipment))
    : [];
  const recommendedCategoriesHr = winnerCats
    .slice(0, 5)
    .map(c => balanceReport.categories[c]?.labelHr || c);

  return {
    dateKey,
    recommendedWorkoutType: winner.workoutType,
    recommendedSlot: winner.strengthSlot,
    recommendedRole: winner.mappedRole,
    recommendedMode,
    volumeAdjustedForRecovery: isVolumeAdjustedForRecovery,
    headlineHr,
    explanationHr,
    ...(secondaryHintHr ? { secondaryHintHr } : {}),
    ...(recommendedDurationMin !== undefined ? { recommendedDurationMin } : {}),
    ...(recommendedGoalHr ? { recommendedGoalHr } : {}),
    ...(recommendedCategoriesHr.length > 0 ? { recommendedCategoriesHr } : {}),
    topUnderrepresentedAreas,
    alternativeOptions,
    queueState,
    balanceReport,
  };
}
