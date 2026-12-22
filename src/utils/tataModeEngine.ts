import {
  BalanceCategory,
  DailyReadiness,
  DailyWorkout,
  EquipmentId,
  ExerciseExecutionFeedback,
  ExerciseItem,
  MicroCompletionStatus,
  TataModeCategoryDefinition,
  TataModeCategoryId,
  TataModeDurationMin,
  TataModeFinishMode,
  TataModeSessionPlan,
  TrainingBalanceReport,
  UserProgression,
  WorkoutLog,
  ExercisePainEvent,
} from '../types/workout';
import {
  DEFAULT_USER_EQUIPMENT,
  enrichExerciseWithMetadata,
  getExerciseMetadata,
  isExerciseCompatibleWithEquipment,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { getWorkoutDatabase, RECOVERY_CHOICE_TEMPLATE } from '../data/workouts';
import { computeTrainingBalance, diffDaysBetweenDateKeys } from './trainingBalanceEngine';
import { buildReliableWorkoutLog, classifyWorkoutLogExecution } from './workoutLogging';
import type { TodayState } from './storage';
import {
  BenchmarkScaling,
  computeBenchmarkScaling,
  enforceBenchmarkPushupConstraintsOnExercise,
  isHorizontalPushupExercise,
} from './benchmarkProgression';
import { assessExerciseAnatomicalSafety } from './anatomicalSafetyEngine';

// ============================================================================
// TATAFIT 2.0 – PHASE 4 (KORAK 2): TATA MODE ENGINE
// ============================================================================
// Rules & Guarantees:
// 1. 5 fixed durations: 3, 5, 8, 10, 15 minutes.
// 2. 7 categories: mobility_reset, spine_hip_reset, upper_micro, lower_micro,
//    core_stability, cardio_micro, movement_skills_micro.
// 3. Uses ONLY existing catalog exercise IDs compatible with user's owned equipment
//    (defaults to home gear: yoga_mat, yoga_blocks, mini_parallettes, light_open_band
//    + implicit bodyweight/wall/towel/chair_couch).
// 4. Reads TrainingBalanceReport + optional DailyReadiness + recent 7-day pain logs
//    WITHOUT creating a new readiness engine or altering balance/queue/progression engines.
// 5. Strict Jefferson Curl guard: excluded in 3–5 min micro sessions, under yellow/red
//    readiness, or when any recent spine/back pain is detected.
// 6. Produces honest WorkoutLog v2 records (`modeUsed: 'micro'`, workoutId starting with
//    `tata_micro_`) with ZERO new persisted fields in WorkoutLog or Firestore rules.
// 7. NEVER advances A/B/C/D strength queue and NEVER unlocks Trening D.
// ============================================================================

export const TATA_MODE_WORKOUT_ID_PREFIX = 'tata_micro_';

export const TATA_MODE_DURATIONS: readonly TataModeDurationMin[] = [3, 5, 8, 10, 15];

export const TATA_MODE_CATEGORIES: readonly TataModeCategoryDefinition[] = [
  {
    id: 'mobility_reset',
    titleHr: 'Mobility Reset',
    shortLabelHr: 'Mobilnost',
    subtitleHr: 'Brzo otvaranje kukova, prsnog koša i zglobova bez opterećenja.',
    mappedWorkoutType: 'hip_mobility',
    accentColor: 'teal',
    primaryBalanceFocus: ['hip_mobility', 'spine_thoracic_mobility', 'foot_strength'],
    isGentleCategory: true,
  },
  {
    id: 'spine_hip_reset',
    titleHr: 'Spine & Hip Reset',
    shortLabelHr: 'Kralježnica & Kuk',
    subtitleHr: 'Rasterećenje donjih leđa, gluteusa i trupa nakon dugog sjedenja.',
    mappedWorkoutType: 'spine_thoracic',
    accentColor: 'emerald',
    primaryBalanceFocus: ['spine_thoracic_mobility', 'hip_mobility', 'anti_extension'],
    isGentleCategory: true,
  },
  {
    id: 'upper_micro',
    titleHr: 'Upper Body Micro',
    shortLabelHr: 'Gornji dio',
    subtitleHr: 'Kratki blok povlačenja, potisaka i kontrole lopatica kod kuće.',
    mappedWorkoutType: 'strength_b',
    accentColor: 'sky',
    primaryBalanceFocus: ['horizontal_pull', 'shoulder_stability', 'horizontal_push'],
    isGentleCategory: false,
  },
  {
    id: 'lower_micro',
    titleHr: 'Lower Body Micro',
    shortLabelHr: 'Donji dio',
    subtitleHr: 'Kontrolirane noge, gluteus i stopala bez opterećenja leđa.',
    mappedWorkoutType: 'strength_a',
    accentColor: 'amber',
    primaryBalanceFocus: ['knee_dominant', 'hip_dominant', 'unilateral_lower_body', 'gluteus'],
    isGentleCategory: false,
  },
  {
    id: 'core_stability',
    titleHr: 'Core & Stability',
    shortLabelHr: 'Core & Trup',
    subtitleHr: 'Antiekstenzija, bočna stabilnost i čvrst trup bez trzaja.',
    mappedWorkoutType: 'core_challenge',
    accentColor: 'indigo',
    primaryBalanceFocus: ['anti_extension', 'anti_rotation', 'lateral_trunk_stability'],
    isGentleCategory: false,
  },
  {
    id: 'cardio_micro',
    titleHr: 'Cardio Micro',
    shortLabelHr: 'Kardio mikro',
    subtitleHr: 'Podizanje pulsa, koraci u mjestu ili lagani shadowboxing kod kuće.',
    mappedWorkoutType: 'walking_challenge',
    accentColor: 'rose',
    primaryBalanceFocus: ['aerobic_conditioning', 'conditioning_intervals'],
    isGentleCategory: false,
  },
  {
    id: 'movement_skills_micro',
    titleHr: 'Movement Skills Micro',
    shortLabelHr: 'Vještine pokreta',
    subtitleHr: 'Koordinacija, Animal Flow prijelazi i svjesna kontrola tijela.',
    mappedWorkoutType: 'animal_flow',
    accentColor: 'violet',
    primaryBalanceFocus: ['movement_skills', 'spine_thoracic_mobility', 'shoulder_stability'],
    isGentleCategory: false,
  },
];

export const TATA_MODE_CATEGORY_MAP: Record<TataModeCategoryId, TataModeCategoryDefinition> =
  TATA_MODE_CATEGORIES.reduce(
    (acc, cat) => {
      acc[cat.id] = cat;
      return acc;
    },
    {} as Record<TataModeCategoryId, TataModeCategoryDefinition>
  );

/**
 * Curated candidate pools per category.
 * EVERY ID is verified in `src/data/exerciseCatalog.ts` and compatible with `DEFAULT_USER_EQUIPMENT`.
 */
export const TATA_MODE_CATEGORY_POOLS: Record<TataModeCategoryId, readonly string[]> = {
  mobility_reset: [
    'cat_cow',
    'hip_cars_controlled',
    'back_thoracic_open_book',
    'adductor_rockbacks',
    'hip_90_90_controlled_rotations',
    'core_wall_angels_pair',
    'short_foot_arch_control',
    'rec_floor_mobility_micro',
  ],
  spine_hip_reset: [
    'cat_cow',
    'back_thoracic_open_book',
    'hip_cars_controlled',
    'back_glute_bridge',
    'back_dead_bug',
    'back_bird_dog',
    'back_side_bend',
    'back_hip_flexor_kick_out',
    'back_jefferson_curl',
  ],
  upper_micro: [
    'band_seated_row',
    'band_split_stance_row',
    'upper_deep_pushups_handles',
    'incline_pushup',
    'band_pull_apart',
    'band_overhead_pull_apart',
    'upper_towel_biceps_curl',
    'band_biceps_curl',
    'upper_triceps_dips_couch',
    'upper_pike_shoulder_pushup',
    'back_trap_raise',
    'iso_yoga_block_chest_crush',
    'iso_supine_elbow_back_drive',
  ],
  lower_micro: [
    'legs_tempo_box_squat',
    'hip_hinge_b_stance_rdl',
    'back_glute_bridge',
    'legs_marching_glute_bridge',
    'back_adapted_split_squat',
    'legs_split_squat_block',
    'hamstring_walkouts',
    'back_reverse_step_up',
    'back_tibialis_raise',
    'bent_knee_soleus_raise',
    'hip_side_lying_glute_med_lift',
    'iso_wall_sit_40',
  ],
  core_stability: [
    'back_dead_bug',
    'back_bird_dog',
    'back_side_plank_knees',
    'tabata_yoga_block_hollow',
    'back_side_bend',
    'af_beast_hold',
    'core_wall_angels_pair',
    'back_trap_raise',
  ],
  cardio_micro: [
    'indoor_march',
    'walk_micro_5min',
    'tabata_fast_punches',
    'sb_round_1',
    'tabata_tempo_squat_reach',
    'tabata_mountain_climber_slow',
    'rec_stroll',
    'sb_round_2',
  ],
  movement_skills_micro: [
    'af_beast_hold',
    'af_crab_reach',
    'af_beast_wave',
    'af_scorpion_reach',
    'af_side_kick_through',
    'sb_round_2',
    'cat_cow',
    'hip_cars_controlled',
  ],
};

/**
 * High-demand or spine/knee/wrist-demanding exercises within Tata Mode pools
 * that are deprioritized or filtered out when conservative guard is active.
 */
const HIGH_DEMAND_EXERCISES = new Set<string>([
  'back_jefferson_curl',
  'upper_pike_shoulder_pushup',
  'upper_triceps_dips_couch',
  'upper_deep_pushups_handles',
  'legs_split_squat_block',
  'back_adapted_split_squat',
  'iso_wall_sit_40',
  'tabata_mountain_climber_slow',
  'af_side_kick_through',
  'af_scorpion_reach',
]);

/** Gentle regressions prioritized when readiness is yellow/red or recent pain is present */
const GENTLE_PREFERRED_EXERCISES = new Set<string>([
  'cat_cow',
  'back_thoracic_open_book',
  'hip_cars_controlled',
  'adductor_rockbacks',
  'back_glute_bridge',
  'back_dead_bug',
  'back_bird_dog',
  'core_wall_angels_pair',
  'short_foot_arch_control',
  'rec_floor_mobility_micro',
  'band_seated_row',
  'band_pull_apart',
  'incline_pushup',
  'iso_supine_elbow_back_drive',
  'iso_yoga_block_chest_crush',
  'legs_marching_glute_bridge',
  'hip_side_lying_glute_med_lift',
  'bent_knee_soleus_raise',
  'back_tibialis_raise',
  'back_side_plank_knees',
  'indoor_march',
  'walk_micro_5min',
  'rec_stroll',
  'af_beast_hold',
  'af_crab_reach',
]);

/**
 * Two catalog-verified exercises (`incline_pushup`, `indoor_march`) live in
 * `EXERCISE_METADATA_REGISTRY` without a full ExerciseItem in `workouts.ts`.
 * Provide clean Croatian ExerciseItem definitions using their exact catalog IDs.
 */
const CATALOG_SUPPLEMENTAL_ITEMS: Record<string, ExerciseItem> = {
  incline_pushup: {
    id: 'incline_pushup',
    name: 'Incline Push-Up (Kauč ili zid)',
    croatianName: 'Kosi sklekovi na povišenju (kauč/zid)',
    sets: 2,
    reps: '8–12 kontroliranih ponavljanja',
    targetCount: 10,
    tempo: '2-1-1 kontrolirano',
    restSeconds: 30,
    description:
      'Dlanovi na stabilnom rubu kauča ili zidu, tijelo u jednoj ravnoj liniji od pete do glave. Spuštaj prsa prema rubu bez propadanja donjih leđa.',
    backFriendlyTip:
      'Idealna zamjena za podne sklekove kada su zapešća, ramena ili donja leđa umorni.',
    targetMuscles: ['Prsa', 'Triceps', 'Prednje rame', 'Trup'],
  },
  indoor_march: {
    id: 'indoor_march',
    name: 'Indoor Brisk March (Hodanje u mjestu)',
    croatianName: 'Žustro hodanje u mjestu (bez udarca)',
    sets: 1,
    reps: '90 sekundi umjerenog ritma',
    targetCount: 90,
    isTimed: true,
    durationSeconds: 90,
    tempo: 'Lagani ritam, disanje na nos',
    restSeconds: 20,
    description:
      'Visoki ali mekani koraci u mjestu uz aktivni rad ruku. Ramena spuštena, trup uspravan, bez poskakivanja.',
    backFriendlyTip:
      'Nema udarnog opterećenja na zglobove i kralježnicu, a pouzdano podiže cirkulaciju.',
    targetMuscles: ['Srce i pluća', 'Kukovi', 'Listovi'],
  },
};

interface DurationScalingProfile {
  exerciseCount: number;
  defaultSets: number;
  leadExerciseSets: number;
  restSeconds: number;
  timedCapSeconds: number;
  pacingHintHr: string;
}

const DURATION_PROFILES: Record<TataModeDurationMin, DurationScalingProfile> = {
  3: {
    exerciseCount: 2,
    defaultSets: 1,
    leadExerciseSets: 1,
    restSeconds: 15,
    timedCapSeconds: 60,
    pacingHintHr: 'Brzi reset: 1 serija po vježbi, 15s prijelaz bez žurbe.',
  },
  5: {
    exerciseCount: 3,
    defaultSets: 1,
    leadExerciseSets: 1,
    restSeconds: 20,
    timedCapSeconds: 75,
    pacingHintHr: 'Mikro-krug: 1 serija po vježbi, 20s odmora između vježbi.',
  },
  8: {
    exerciseCount: 3,
    defaultSets: 2,
    leadExerciseSets: 2,
    restSeconds: 30,
    timedCapSeconds: 60,
    pacingHintHr: 'Kratki blok: 2 serije po vježbi (ili kružno), ~30s odmora.',
  },
  10: {
    exerciseCount: 4,
    defaultSets: 2,
    leadExerciseSets: 2,
    restSeconds: 30,
    timedCapSeconds: 60,
    pacingHintHr: 'Standardni Tata Mode: 2 serije po vježbi, ~30s odmora.',
  },
  15: {
    exerciseCount: 5,
    defaultSets: 2,
    leadExerciseSets: 3,
    restSeconds: 35,
    timedCapSeconds: 75,
    pacingHintHr: 'Prošireni mikro-trening: 2–3 serije, ~35s odmora između serija.',
  },
};

// ============================================================================
// IDENTIFICATION & OPTION A COMPLETION STATUS DERIVATION
// ============================================================================

/**
 * Returns true if a WorkoutLog represents a standalone Tata Mode micro-session.
 * Used to keep standalone Tata Mode logs cleanly isolated from main daily workout slots
 * (e.g., todayLog checks, move-to-yesterday, benchmark overwrite checks).
 */
export function isStandaloneTataModeLog(
  log: Pick<WorkoutLog, 'workoutId'> | null | undefined
): boolean {
  return Boolean(
    log && typeof log.workoutId === 'string' && log.workoutId.startsWith(TATA_MODE_WORKOUT_ID_PREFIX)
  );
}

/**
 * Extracts TataModeCategoryId from a standalone Tata Mode workoutId when possible.
 * Format: `tata_micro_<categoryId>_<duration>m_<dateKey>_<seq>`
 */
export function parseTataModeCategoryFromWorkoutId(workoutId: string): TataModeCategoryId | null {
  if (!workoutId.startsWith(TATA_MODE_WORKOUT_ID_PREFIX)) return null;
  const rest = workoutId.slice(TATA_MODE_WORKOUT_ID_PREFIX.length);
  for (const cat of TATA_MODE_CATEGORIES) {
    if (rest.startsWith(`${cat.id}_`)) {
      return cat.id;
    }
  }
  return null;
}

/**
 * Option A: Pure deterministic derivation of `MicroCompletionStatus` from existing
 * WorkoutLog v2 fields (`performedExercises` statuses + `sessionConfirmedWithoutExerciseTracking`)
 * WITHOUT adding any new persistent field to `WorkoutLog` or modifying `firestore.rules`.
 *
 * Mapping:
 * - `'full'`:
 *     - all actionable exercises confirmed (`all_exercises_confirmed`), OR
 *     - user explicitly confirmed the whole session (`session_confirmed_without_exercise_details`).
 * - `'partial'`:
 *     - >= 1 exercise confirmed (`partial_exercises_confirmed`) AND `unconfirmedCount === 0`
 *       (remaining exercises were explicitly skipped or finished as skipped in normal completion).
 * - `'interrupted'`:
 *     - >= 1 exercise confirmed (`partial_exercises_confirmed`) AND `unconfirmedCount > 0`
 *       (session ended early, leaving unreached exercises as `'unconfirmed'`).
 * - `'unconfirmed'`:
 *     - 0 confirmed exercises AND whole session NOT explicitly confirmed (`no_confirmed_exercises`),
 *       or non-completed status.
 */
export function deriveMicroCompletionStatus(log: WorkoutLog): MicroCompletionStatus {
  if (log.status !== 'completed') {
    return 'unconfirmed';
  }

  // An empty session (0 planned/performed exercises) can NEVER be 'full'
  if (Array.isArray(log.performedExercises) && log.performedExercises.length === 0) {
    return 'unconfirmed';
  }

  const summary = classifyWorkoutLogExecution(log);

  if (summary.completeness === 'all_exercises_confirmed') {
    return 'full';
  }

  if (summary.completeness === 'session_confirmed_without_exercise_details') {
    // Whole-session confirmation with any skipped exercise MUST NEVER result in 'full'
    const hasAnySkipped =
      summary.skippedCount > 0 || (Array.isArray(log.skippedExerciseIds) && log.skippedExerciseIds.length > 0);
    if (hasAnySkipped) {
      return 'unconfirmed';
    }
    return 'full';
  }

  if (summary.completeness === 'partial_exercises_confirmed') {
    return summary.unconfirmedCount > 0 ? 'interrupted' : 'partial';
  }

  return 'unconfirmed';
}

export function formatMicroCompletionStatusHr(status: MicroCompletionStatus): string {
  switch (status) {
    case 'full':
      return 'Potpuno odrađeno';
    case 'partial':
      return 'Djelomično odrađeno';
    case 'interrupted':
      return 'Prekinuto ranije';
    case 'unconfirmed':
      return 'Nepotvrđeno';
  }
}

// ============================================================================
// INTERNAL EXERCISE INDEX & PAIN / READINESS SIGNALS
// ============================================================================

const FALLBACK_PROGRESSION: UserProgression = {
  calisthenicsLevel: 1,
  runningLevel: 1,
  runningDistanceKm: 1.5,
  cardioEngineLevel: 1,
  challengePushups: 50,
  walkingStepsTarget: 7000,
  coreChallengeReps: 60,
  squatsChallengeReps: 60,
  shadowBoxingLevel: 1,
  bjjFlowLevel: 1,
  animalFlowLevel: 1,
  backRehabCount: 0,
  totalWorkoutsCompleted: 0,
  skippedWorkoutsCount: 0,
  currentStreak: 0,
  bestStreak: 0,
  lastCompletedDate: null,
  lastSkippedDate: null,
  xp: 0,
  streakFreezes: 0,
  unlockedBadges: [],
  equipmentInventory: [...DEFAULT_USER_EQUIPMENT],
  preferences: {
    dadMode: true,
    soundEnabled: false,
    backInjuryAwareness: true,
    activeTataMode: 'standard',
  },
};

function buildExerciseItemIndex(
  progression?: UserProgression,
  workoutLogs: WorkoutLog[] = [],
  dateKey?: string,
  precomputedScale?: BenchmarkScaling
): Map<string, ExerciseItem> {
  const index = new Map<string, ExerciseItem>();
  const effectiveProgression = progression || FALLBACK_PROGRESSION;
  const benchmarkScale =
    precomputedScale || computeBenchmarkScaling(effectiveProgression, workoutLogs, dateKey);
  const db = getWorkoutDatabase(effectiveProgression, workoutLogs, dateKey);

  for (const workout of [...db, RECOVERY_CHOICE_TEMPLATE]) {
    const allItems: ExerciseItem[] = [
      ...workout.exercises,
      ...(workout.microExercises || []),
      ...(workout.sections?.flatMap(s => s.exercises) || []),
    ];
    for (const item of allItems) {
      if (!index.has(item.id)) {
        index.set(
          item.id,
          enforceBenchmarkPushupConstraintsOnExercise(
            enrichExerciseWithMetadata(item),
            benchmarkScale
          )
        );
      }
    }
  }

  for (const [id, item] of Object.entries(CATALOG_SUPPLEMENTAL_ITEMS)) {
    if (!index.has(id)) {
      index.set(
        id,
        enforceBenchmarkPushupConstraintsOnExercise(
          enrichExerciseWithMetadata(item),
          benchmarkScale
        )
      );
    }
  }

  return index;
}

export interface TataModeSafetyContext {
  isRedReadiness: boolean;
  isYellowReadiness: boolean;
  hasSpineOrBackConcern: boolean;
  hasKneeOrLowerConcern: boolean;
  hasShoulderOrUpperConcern: boolean;
  painfulExerciseIds: Set<string>;
  anatomicalPainEvents: ExercisePainEvent[];
  conservativeGuardActive: boolean;
  safetyNoteHr?: string;
}

/**
 * Extracts conservative safety context ONLY from existing optional DailyReadiness
 * and recent 7-day WorkoutLog pain signals. Works cleanly when readiness is undefined.
 */
export function extractTataModeSafetyContext(
  dateKey: string,
  workoutLogs: WorkoutLog[],
  readiness?: DailyReadiness
): TataModeSafetyContext {
  const isRedReadiness = readiness?.level === 'red';
  const isYellowReadiness = readiness?.level === 'yellow';

  let hasSpineOrBackConcern = Boolean(
    readiness &&
      (readiness.jointOrSpinePain === 'moderate' ||
        readiness.jointOrSpinePain === 'severe' ||
        readiness.level === 'red')
  );
  let hasKneeOrLowerConcern = false;
  let hasShoulderOrUpperConcern = false;
  let recentHighSessionPain = false;
  const painfulExerciseIds = new Set<string>();
  const anatomicalPainEvents: ExercisePainEvent[] = [];

  for (const log of workoutLogs) {
    if (log.status !== 'completed') continue;
    const daysAgo = diffDaysBetweenDateKeys(dateKey, log.dateKey);
    if (daysAgo < 0 || daysAgo > 7) continue;

    if (typeof log.painRating === 'number' && log.painRating >= 3) {
      recentHighSessionPain = true;
      if (log.type === 'spine_thoracic' || log.type === 'hip_mobility' || log.type === 'back_bulletproof') {
        hasSpineOrBackConcern = true;
      }
    }

    const soreAreas = log.metrics?.soreAreas || [];
    for (const area of soreAreas) {
      const normalized = area.toLowerCase();
      if (
        normalized.includes('leđ') ||
        normalized.includes('led') ||
        normalized.includes('kralje') ||
        normalized.includes('back') ||
        normalized.includes('spine')
      ) {
        hasSpineOrBackConcern = true;
      }
      if (
        normalized.includes('koljen') ||
        normalized.includes('knee') ||
        normalized.includes('kuk') ||
        normalized.includes('glež') ||
        normalized.includes('stopal')
      ) {
        hasKneeOrLowerConcern = true;
      }
      if (
        normalized.includes('ramen') ||
        normalized.includes('shoulder') ||
        normalized.includes('zapeš') ||
        normalized.includes('lakt') ||
        normalized.includes('wrist')
      ) {
        hasShoulderOrUpperConcern = true;
      }
    }

    for (const rec of log.performedExercises || []) {
      if (rec.status !== 'completed') continue;
      if (Array.isArray(rec.painEvents)) anatomicalPainEvents.push(...rec.painEvents);
      if (typeof rec.painRating === 'number' && rec.painRating >= 2) {
        painfulExerciseIds.add(rec.exerciseId);
        const meta = getExerciseMetadata(rec.exerciseId);
        if (
          meta.primaryCategory === 'spine_thoracic_mobility' ||
          meta.conservativeProgression === true
        ) {
          hasSpineOrBackConcern = true;
        }
        if (
          meta.primaryCategory === 'knee_dominant' ||
          meta.primaryCategory === 'unilateral_lower_body'
        ) {
          hasKneeOrLowerConcern = true;
        }
        if (
          meta.primaryCategory === 'horizontal_push' ||
          meta.primaryCategory === 'vertical_push'
        ) {
          hasShoulderOrUpperConcern = true;
        }
      }
    }
  }

  for (const event of anatomicalPainEvents) {
    if (event.intensity <= 0) continue;
    if (['lower_back_lumbar', 'upper_back_thoracic', 'si_joint_pelvis', 'neck_cervical'].includes(event.location)) hasSpineOrBackConcern = true;
    if (['hip', 'groin_adductor', 'glute_piriformis', 'knee', 'hamstring', 'quad', 'calf_achilles', 'ankle_foot'].includes(event.location)) hasKneeOrLowerConcern = true;
    if (['shoulder', 'elbow', 'wrist_hand'].includes(event.location)) hasShoulderOrUpperConcern = true;
  }

  const conservativeGuardActive =
    isRedReadiness ||
    isYellowReadiness ||
    hasSpineOrBackConcern ||
    recentHighSessionPain ||
    painfulExerciseIds.size > 0 || anatomicalPainEvents.some(event => event.intensity >= 2);

  let safetyNoteHr: string | undefined;
  if (isRedReadiness) {
    safetyNoteHr =
      'Crvena spremnost: prioritet su nježnije vježbe bez opterećenja leđa i bez agresivnih varijanti.';
  } else if (hasSpineOrBackConcern) {
    safetyNoteHr =
      'Zabilježena je osjetljivost leđa/zglobova: isključene su zahtjevnije varijante (uključujući Jefferson Curl).';
  } else if (isYellowReadiness) {
    safetyNoteHr =
      'Žuta spremnost: odabrane su kontroliranije varijante s umjerenim opterećenjem.';
  } else if (painfulExerciseIds.size > 0 || recentHighSessionPain) {
    safetyNoteHr =
      'Nedavna nelagoda u zapisima: prednost imaju stabilne i nježnije alternative.';
  }

  return {
    isRedReadiness,
    isYellowReadiness,
    hasSpineOrBackConcern,
    hasKneeOrLowerConcern,
    hasShoulderOrUpperConcern,
    painfulExerciseIds,
    anatomicalPainEvents,
    conservativeGuardActive,
    safetyNoteHr,
  };
}

function isExerciseAllowedUnderSafety(
  exerciseId: string,
  durationMin: TataModeDurationMin,
  safety: TataModeSafetyContext
): boolean {
  // Strict Jefferson Curl guard:
  // Never in ultra-short 3–5 min micro-sessions, never when conservative guard or spine concern is active.
  if (exerciseId === 'back_jefferson_curl') {
    if (durationMin <= 5) return false;
    if (safety.conservativeGuardActive || safety.hasSpineOrBackConcern) return false;
  }

  // Under red readiness, exclude high-demand exercises completely
  if (safety.isRedReadiness && HIGH_DEMAND_EXERCISES.has(exerciseId)) {
    return false;
  }

  // If the specific exercise itself triggered recent pain >= 2, filter it out if alternatives exist
  if (safety.painfulExerciseIds.has(exerciseId)) {
    return false;
  }

  const meta = getExerciseMetadata(exerciseId);
  if (assessExerciseAnatomicalSafety(meta, safety.anatomicalPainEvents).blocked) return false;

  if (safety.hasSpineOrBackConcern && meta.conservativeProgression === true) {
    return false;
  }

  if (
    safety.hasShoulderOrUpperConcern &&
    (exerciseId === 'upper_pike_shoulder_pushup' ||
      exerciseId === 'upper_triceps_dips_couch' ||
      exerciseId === 'upper_deep_pushups_handles')
  ) {
    return false;
  }

  if (
    safety.hasKneeOrLowerConcern &&
    (exerciseId === 'legs_split_squat_block' ||
      exerciseId === 'back_adapted_split_squat' ||
      exerciseId === 'iso_wall_sit_40')
  ) {
    return false;
  }

  return true;
}

// ============================================================================
// TRAINING BALANCE PRIORITIZATION & CATEGORY RECOMMENDATION
// ============================================================================

const CATEGORY_LABELS_HR: Partial<Record<BalanceCategory, string>> = {
  horizontal_pull: 'povlačenje i gornja leđa',
  vertical_pull: 'povlačenje i gornja leđa',
  shoulder_stability: 'kontrola lopatica',
  horizontal_push: 'potisak gornjeg dijela',
  vertical_push: 'potisak ramena',
  knee_dominant: 'prednja strana nogu',
  hip_dominant: 'stražnji lanac i kukovi',
  unilateral_lower_body: 'jednostrana stabilnost nogu',
  gluteus: 'gluteus i stabilnost zdjelice',
  hamstrings: 'stražnja loža',
  calves: 'listovi i potkoljenica',
  tibialis: 'tibialis i gležnjevi',
  foot_strength: 'stopala i gležnjevi',
  anti_extension: 'stabilnost trupa',
  anti_rotation: 'antirotacijski trup',
  lateral_trunk_stability: 'bočna stabilnost trupa',
  hip_mobility: 'mobilnost kukova',
  spine_thoracic_mobility: 'kralježnica i prsni koš',
  aerobic_conditioning: 'aerobna kondicija',
  conditioning_intervals: 'kardio kondicija',
  movement_skills: 'vještine pokreta',
};

function getBalanceBoostForExercise(
  exerciseId: string,
  balanceReport: TrainingBalanceReport
): { boost: number; matchedAreaHr?: string } {
  const meta = getExerciseMetadata(exerciseId);
  let boost = 0;
  let matchedAreaHr: string | undefined;

  const primaryRec = balanceReport.categories[meta.primaryCategory];
  if (primaryRec) {
    if (primaryRec.status === 'neglected') {
      boost += 34;
      matchedAreaHr = CATEGORY_LABELS_HR[meta.primaryCategory] || primaryRec.labelHr;
    } else if (primaryRec.status === 'underrepresented') {
      boost += 20;
      matchedAreaHr = CATEGORY_LABELS_HR[meta.primaryCategory] || primaryRec.labelHr;
    } else if (primaryRec.status === 'high_recent') {
      boost -= 12;
    }
  }

  for (const sec of meta.secondaryCategories || []) {
    const secRec = balanceReport.categories[sec.category];
    if (!secRec) continue;
    if (secRec.status === 'neglected') {
      boost += Math.round(14 * sec.weight);
      if (!matchedAreaHr) {
        matchedAreaHr = CATEGORY_LABELS_HR[sec.category] || secRec.labelHr;
      }
    } else if (secRec.status === 'underrepresented') {
      boost += Math.round(8 * sec.weight);
    }
  }

  // Push vs Pull balance prioritization using real TrainingBalanceReport pullingAudit
  const pushUnits =
    (balanceReport.categories.horizontal_push?.workUnits7d || 0) +
    (balanceReport.categories.vertical_push?.workUnits7d || 0);
  const pullUnits = balanceReport.pullingAudit.truePullingStrengthUnits7d;
  const isPushDominant =
    balanceReport.pullingAudit.isTruePullingUnderrepresented ||
    (pushUnits > 0 && pushUnits > pullUnits * 1.35);

  if (meta.pullClassification === 'pulling_strength') {
    if (isPushDominant) {
      boost += 28;
      matchedAreaHr = 'povlačenje i gornja leđa';
    }
  } else if (meta.pullClassification === 'scapular_control') {
    if (balanceReport.categories.shoulder_stability?.status === 'neglected') {
      boost += 18;
      matchedAreaHr = matchedAreaHr || 'kontrola lopatica';
    }
  } else if (
    meta.primaryCategory === 'horizontal_push' ||
    meta.primaryCategory === 'vertical_push'
  ) {
    if (isPushDominant && pushUnits > pullUnits * 1.35) {
      boost -= 14;
    }
  }

  return { boost, matchedAreaHr };
}

export interface RecommendTataModeCategoryOptions {
  dateKey: string;
  workoutLogs: WorkoutLog[];
  balanceReport?: TrainingBalanceReport;
  readiness?: DailyReadiness;
}

export interface TataModeCategoryRecommendation {
  categoryId: TataModeCategoryId;
  reasonHr: string;
}

/**
 * Recommends the most helpful Tata Mode category for right now based on
 * optional DailyReadiness, recent pain, and TrainingBalanceReport.
 */
export function getRecommendedTataModeCategory(
  options: RecommendTataModeCategoryOptions
): TataModeCategoryRecommendation {
  const { dateKey, workoutLogs, readiness } = options;
  const balance = options.balanceReport || computeTrainingBalance(workoutLogs, dateKey);
  const safety = extractTataModeSafetyContext(dateKey, workoutLogs, readiness);

  if (safety.isRedReadiness || safety.hasSpineOrBackConcern) {
    return {
      categoryId: 'spine_hip_reset',
      reasonHr: safety.isRedReadiness
        ? 'Crvena spremnost: kratki Spine & Hip Reset nježno rasterećuje tijelo bez umora.'
        : 'Zabilježena je osjetljivost leđa: Spine & Hip Reset donosi sigurno rasterećenje.',
    };
  }

  if (safety.hasKneeOrLowerConcern) {
    return { categoryId: 'mobility_reset', reasonHr: 'Zabilježena je bol u području nogu/stopala: nećemo birati donji trening samo zato što je volumen tog područja nizak.' };
  }
  if (safety.hasShoulderOrUpperConcern) {
    return { categoryId: 'mobility_reset', reasonHr: 'Zabilježena je bol u gornjem dijelu tijela: prednost ima lagani reset, a ne dodatno opterećenje ramena i ruku.' };
  }

  const hipStatus = balance.categories.hip_mobility?.status;
  const spineStatus = balance.categories.spine_thoracic_mobility?.status;
  const coreNeglected =
    balance.categories.anti_extension?.status === 'neglected' &&
    balance.categories.anti_rotation?.status === 'neglected';
  const lowerNeglected =
    balance.categories.knee_dominant?.status === 'neglected' &&
    balance.categories.hip_dominant?.status === 'neglected';
  const cardioNeglected =
    balance.categories.aerobic_conditioning?.status === 'neglected' &&
    balance.categories.conditioning_intervals?.status === 'neglected';

  const pushUnits =
    (balance.categories.horizontal_push?.workUnits7d || 0) +
    (balance.categories.vertical_push?.workUnits7d || 0);
  const pullUnits = balance.pullingAudit.truePullingStrengthUnits7d;

  if (hipStatus === 'neglected' && spineStatus === 'neglected') {
    return {
      categoryId: 'spine_hip_reset',
      reasonHr: 'Kukovi i kralježnica su najmanje pokriveni zadnjih dana.',
    };
  }

  if (hipStatus === 'neglected') {
    return {
      categoryId: 'mobility_reset',
      reasonHr: 'Mobilnost kukova je zanemarena zadnjih 7 dana — brz reset donosi najveću korist.',
    };
  }

  if (spineStatus === 'neglected') {
    return {
      categoryId: 'spine_hip_reset',
      reasonHr: 'Kralježnica i prsni koš traže kratko rasterećenje i pokretljivost.',
    };
  }

  if (
    balance.pullingAudit.isTruePullingUnderrepresented ||
    (pushUnits > 0 && pushUnits > pullUnits * 1.35)
  ) {
    return {
      categoryId: 'upper_micro',
      reasonHr: 'Povlačenje i gornja leđa zaostaju — kratki Upper Micro s trakom uravnotežuje tjedan.',
    };
  }

  if (coreNeglected) {
    return {
      categoryId: 'core_stability',
      reasonHr: 'Stabilnost trupa je podzastupljena zadnjih 7 dana.',
    };
  }

  if (lowerNeglected) {
    return {
      categoryId: 'lower_micro',
      reasonHr: 'Donji dio tijela je najmanje radio zadnjih dana.',
    };
  }

  if (cardioNeglected) {
    return {
      categoryId: 'cardio_micro',
      reasonHr: 'Kratki Cardio Micro bez opterećenja zglobova diže cirkulaciju.',
    };
  }

  if (safety.isYellowReadiness) {
    return {
      categoryId: 'mobility_reset',
      reasonHr: 'Žuta spremnost: lagani Mobility Reset održava kontinuitet bez dodatnog zamora.',
    };
  }

  return {
    categoryId: 'mobility_reset',
    reasonHr: 'Ravnoteža tjedna je stabilna — brzi Mobility Reset je odličan dodatak danu.',
  };
}

// ============================================================================
// DURATION SCALING FOR MICRO EXERCISES
// ============================================================================

function scaleExerciseForTataModeDuration(
  exercise: ExerciseItem,
  durationMin: TataModeDurationMin,
  indexInSession: number,
  safety: TataModeSafetyContext,
  benchmarkScale?: BenchmarkScaling
): ExerciseItem {
  const profile = DURATION_PROFILES[durationMin];
  const baseSets = indexInSession < 2 ? profile.leadExerciseSets : profile.defaultSets;
  const anatomicalDoseMultiplier = assessExerciseAnatomicalSafety(
    getExerciseMetadata(exercise),
    safety.anatomicalPainEvents
  ).doseMultiplier;
  const sets = Math.max(1, Math.floor((safety.isRedReadiness ? 1 : baseSets) * anatomicalDoseMultiplier));
  const restSeconds = profile.restSeconds;

  if (
    exercise.isTimed ||
    (typeof exercise.durationSeconds === 'number' && exercise.durationSeconds > 0)
  ) {
    const rawSec = exercise.durationSeconds || exercise.targetCount || 45;
    const scaledSec = Math.max(
      25,
      Math.min(profile.timedCapSeconds, (safety.isRedReadiness ? Math.min(45, rawSec) : rawSec) * anatomicalDoseMultiplier)
    );
    const roundedSec = Math.round(scaledSec / 5) * 5;
    return {
      ...exercise,
      sets,
      isTimed: true,
      durationSeconds: roundedSec,
      targetCount: roundedSec,
      reps: `${roundedSec} sekundi kontrolirano`,
      restSeconds,
    };
  }

  const isLowZonePushup =
    Boolean(
      benchmarkScale &&
        (benchmarkScale.pushupSubZone === 'low_incline' ||
          benchmarkScale.pushupSubZone === 'low_floor')
    ) && isHorizontalPushupExercise(exercise);
  const repFloor = isLowZonePushup ? 1 : 6;
  const rawTarget = exercise.targetCount || (isLowZonePushup && benchmarkScale ? benchmarkScale.pushWorkingReps : 10);
  let scaledReps = rawTarget;
  if (durationMin <= 5) {
    scaledReps = Math.max(repFloor, Math.min(12, Math.round(rawTarget * 0.85)));
  } else if (safety.isRedReadiness || safety.isYellowReadiness) {
    scaledReps = Math.max(repFloor, Math.min(12, Math.round(rawTarget * 0.8)));
  } else {
    scaledReps = Math.max(repFloor, Math.min(15, rawTarget));
  }

  scaledReps = Math.max(repFloor, Math.round(scaledReps * anatomicalDoseMultiplier));

  const scaledExercise: ExerciseItem = {
    ...exercise,
    sets,
    targetCount: scaledReps,
    reps: `${scaledReps} kontroliranih ponavljanja`,
    restSeconds,
  };

  return benchmarkScale
    ? enforceBenchmarkPushupConstraintsOnExercise(scaledExercise, benchmarkScale)
    : scaledExercise;
}

// ============================================================================
// SESSION BUILDER + SWAP ENGINE
// ============================================================================

export interface BuildTataModeSessionOptions {
  categoryId: TataModeCategoryId;
  durationMin: TataModeDurationMin;
  dateKey: string;
  workoutLogs: WorkoutLog[];
  ownedEquipment?: EquipmentId[] | null;
  progression?: UserProgression;
  balanceReport?: TrainingBalanceReport;
  readiness?: DailyReadiness;
  /** Optional explicit sequence number (otherwise auto-incremented from today's Tata Mode logs) */
  sequenceNumber?: number;
}

function getNextTataModeSequence(
  workoutLogs: WorkoutLog[],
  dateKey: string,
  categoryId: TataModeCategoryId,
  durationMin: TataModeDurationMin
): number {
  const prefix = `${TATA_MODE_WORKOUT_ID_PREFIX}${categoryId}_${durationMin}m_${dateKey}_`;
  let maxSeq = 0;
  for (const log of workoutLogs) {
    if (log.dateKey !== dateKey) continue;
    if (log.workoutId.startsWith(prefix)) {
      const suffix = parseInt(log.workoutId.slice(prefix.length), 10);
      if (Number.isFinite(suffix) && suffix > maxSeq) {
        maxSeq = suffix;
      }
    }
  }
  return maxSeq + 1;
}

function getRecentlyPerformedExerciseIds(workoutLogs: WorkoutLog[], dateKey: string): Set<string> {
  const recent = new Set<string>();
  for (const log of workoutLogs) {
    if (log.status !== 'completed') continue;
    const daysAgo = diffDaysBetweenDateKeys(dateKey, log.dateKey);
    if (daysAgo < 0 || daysAgo > 1) continue;
    for (const rec of log.performedExercises || []) {
      if (rec.status === 'completed') {
        recent.add(rec.exerciseId);
      }
    }
  }
  return recent;
}

interface ScoredCandidate {
  item: ExerciseItem;
  score: number;
  familyKey: string;
  matchedAreaHr?: string;
}

function scoreCategoryCandidates(
  categoryId: TataModeCategoryId,
  durationMin: TataModeDurationMin,
  ownedEquipment: EquipmentId[],
  balanceReport: TrainingBalanceReport,
  safety: TataModeSafetyContext,
  recentlyPerformedIds: Set<string>,
  exerciseIndex: Map<string, ExerciseItem>
): ScoredCandidate[] {
  const pool = TATA_MODE_CATEGORY_POOLS[categoryId];
  const scored: ScoredCandidate[] = [];

  for (let idx = 0; idx < pool.length; idx++) {
    const id = pool[idx];
    const item = exerciseIndex.get(id);
    if (!item) continue;

    // 1. Strict owned equipment filter (NEVER allow unowned gear!)
    if (!isExerciseCompatibleWithEquipment(item, ownedEquipment)) {
      continue;
    }

    // 2. Strict safety filter (Jefferson Curl guard, red readiness, recent pain)
    if (!isExerciseAllowedUnderSafety(id, durationMin, safety)) {
      continue;
    }

    const meta = getExerciseMetadata(item);
    const { boost, matchedAreaHr } = getBalanceBoostForExercise(id, balanceReport);

    // Base order score keeps curated ergonomic flow while letting Balance & Safety steer
    let score = 50 - idx * 2 + boost;

    if (safety.conservativeGuardActive) {
      if (GENTLE_PREFERRED_EXERCISES.has(id)) {
        score += 24;
      }
      if (HIGH_DEMAND_EXERCISES.has(id)) {
        score -= 35;
      }
    }

    // Slight variety nudge if already performed today/yesterday (without blocking essential moves)
    if (recentlyPerformedIds.has(id)) {
      score -= 8;
    }

    // Prefer real home pulling moves in upper_micro when band is owned
    if (
      categoryId === 'upper_micro' &&
      (id === 'band_seated_row' || id === 'band_split_stance_row' || id === 'band_pull_apart')
    ) {
      score += 10;
    }

    scored.push({
      item,
      score,
      familyKey: meta.canonicalFamily || meta.primaryCategory || id,
      matchedAreaHr,
    });
  }

  // NEVER bypass safety filters or pull unrelated categories as an emergency fallback.
  // If 0 (or fewer than requested) safe exercises remain for this category,
  // buildTataModeSession handles it transparently via `canStart` and `insufficientSafeExercisesReasonHr`.
  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  return scored;
}

/**
 * Builds a complete, equipment-safe, balance-aware, readiness-respecting Tata Mode micro-session.
 */
export function buildTataModeSession(options: BuildTataModeSessionOptions): TataModeSessionPlan {
  const { categoryId, durationMin, dateKey, workoutLogs, progression, readiness } = options;

  const category = TATA_MODE_CATEGORY_MAP[categoryId];
  const ownedEquipment = normalizeUserEquipmentInventory(
    options.ownedEquipment ?? progression?.equipmentInventory ?? DEFAULT_USER_EQUIPMENT
  );
  const balanceReport = options.balanceReport || computeTrainingBalance(workoutLogs, dateKey);
  const safety = extractTataModeSafetyContext(dateKey, workoutLogs, readiness);
  const benchmarkScale = computeBenchmarkScaling(
    progression || FALLBACK_PROGRESSION,
    workoutLogs,
    dateKey
  );
  const exerciseIndex = buildExerciseItemIndex(progression, workoutLogs, dateKey, benchmarkScale);
  const recentlyPerformedIds = getRecentlyPerformedExerciseIds(workoutLogs, dateKey);

  const scored = scoreCategoryCandidates(
    categoryId,
    durationMin,
    ownedEquipment,
    balanceReport,
    safety,
    recentlyPerformedIds,
    exerciseIndex
  );

  const profile = DURATION_PROFILES[durationMin];
  const chosen: ScoredCandidate[] = [];
  const usedIds = new Set<string>();
  const usedFamilies = new Set<string>();

  // Pass 1: maximize movement pattern diversity (distinct canonical families)
  for (const cand of scored) {
    if (chosen.length >= profile.exerciseCount) break;
    if (usedIds.has(cand.item.id)) continue;
    if (usedFamilies.has(cand.familyKey)) continue;
    chosen.push(cand);
    usedIds.add(cand.item.id);
    usedFamilies.add(cand.familyKey);
  }

  // Pass 2: fill remaining slots if category has fewer distinct families than needed
  for (const cand of scored) {
    if (chosen.length >= profile.exerciseCount) break;
    if (usedIds.has(cand.item.id)) continue;
    chosen.push(cand);
    usedIds.add(cand.item.id);
  }

  const scaledExercises = chosen.map((c, idx) =>
    scaleExerciseForTataModeDuration(c.item, durationMin, idx, safety, benchmarkScale)
  );

  const requestedExerciseCount = profile.exerciseCount;
  const canStart = scaledExercises.length > 0;

  let insufficientSafeExercisesReasonHr: string | undefined;
  if (scaledExercises.length < requestedExerciseCount) {
    const filterReasons: string[] = [];
    if (safety.isRedReadiness) filterReasons.push('crvene spremnosti');
    if (safety.hasSpineOrBackConcern) filterReasons.push('osjetljivosti leđa/zglobova');
    if (safety.painfulExerciseIds.size > 0 || safety.anatomicalPainEvents.length > 0) filterReasons.push('nedavno prijavljene anatomske boli');
    if (safety.hasShoulderOrUpperConcern && categoryId === 'upper_micro') {
      filterReasons.push('osjetljivosti ramena/gornjeg dijela');
    }
    if (safety.hasKneeOrLowerConcern && categoryId === 'lower_micro') {
      filterReasons.push('osjetljivosti koljena/donjeg dijela');
    }
    const reasonText =
      filterReasons.length > 0
        ? `zbog ${filterReasons.join(', ')} i raspoložive opreme`
        : 'zbog trenutnih sigurnosnih uvjeta i raspoložive kućne opreme';

    if (!canStart) {
      insufficientSafeExercisesReasonHr = `Za kategoriju "${category.titleHr}" trenutno nema nijedne sigurne vježbe ${reasonText}. Sesija se ne može pokrenuti — odaberi blažu kategoriju (npr. Mobility Reset ili Spine & Hip Reset) ili odmor.`;
    } else {
      insufficientSafeExercisesReasonHr = `Dostupno je ${scaledExercises.length} od planiranih ${requestedExerciseCount} sigurnih vježbi ${reasonText}. Nesigurne zamjene nisu dodane.`;
    }
  }

  const topReasonAreas = Array.from(
    new Set(chosen.map(c => c.matchedAreaHr).filter((x): x is string => Boolean(x)))
  ).slice(0, 2);

  let selectionReasonHr: string;
  if (!canStart) {
    selectionReasonHr =
      insufficientSafeExercisesReasonHr ||
      'Trenutno nema sigurnih vježbi za ovu kategoriju.';
  } else if (topReasonAreas.length > 0) {
    selectionReasonHr = `Odabrano prema tvojoj opremi i ravnoteži tjedna (fokus: ${topReasonAreas.join(' + ')}).`;
  } else if (safety.conservativeGuardActive) {
    selectionReasonHr =
      'Odabrano prema tvojoj opremi uz nježniji intenzitet prilagođen trenutnoj spremnosti.';
  } else {
    selectionReasonHr = `Odabrano prema tvojoj kućnoj opremi za čist ${durationMin}-minutni ${category.titleHr} blok.`;
  }

  const seq =
    typeof options.sequenceNumber === 'number' && options.sequenceNumber >= 1
      ? Math.round(options.sequenceNumber)
      : getNextTataModeSequence(workoutLogs, dateKey, categoryId, durationMin);

  // Guaranteed <= 128 chars (longest: tata_micro_movement_skills_micro_15m_2026-12-31_99 = 52 chars)
  const sessionId = `${TATA_MODE_WORKOUT_ID_PREFIX}${categoryId}_${durationMin}m_${dateKey}_${seq}`;

  return {
    sessionId,
    dateKey,
    categoryId,
    categoryTitleHr: category.titleHr,
    durationMin,
    mappedWorkoutType: category.mappedWorkoutType,
    titleHr: `Tata Mode (${durationMin} min): ${category.titleHr}`,
    descriptionHr: category.subtitleHr,
    selectionReasonHr,
    safetyNoteHr: safety.safetyNoteHr,
    conservativeGuardActive: safety.conservativeGuardActive,
    requestedExerciseCount,
    canStart,
    insufficientSafeExercisesReasonHr,
    plannedExercises: scaledExercises,
    activeExercises: [...scaledExercises],
    exerciseReplacements: {},
    pacingHintHr: profile.pacingHintHr,
  };
}

/**
 * Returns valid, equipment-compatible, safety-filtered swap alternatives for an exercise
 * inside an active Tata Mode session.
 */
export function getTataModeSwapAlternatives(
  targetExerciseId: string,
  session: TataModeSessionPlan,
  options: {
    ownedEquipment?: EquipmentId[] | null;
    workoutLogs?: WorkoutLog[];
    progression?: UserProgression;
    readiness?: DailyReadiness;
  } = {}
): ExerciseItem[] {
  const ownedEquipment = normalizeUserEquipmentInventory(
    options.ownedEquipment ?? options.progression?.equipmentInventory ?? DEFAULT_USER_EQUIPMENT
  );
  const safety = extractTataModeSafetyContext(
    session.dateKey,
    options.workoutLogs || [],
    options.readiness
  );
  const benchmarkScale = computeBenchmarkScaling(
    options.progression || FALLBACK_PROGRESSION,
    options.workoutLogs || [],
    session.dateKey
  );
  const exerciseIndex = buildExerciseItemIndex(
    options.progression,
    options.workoutLogs || [],
    session.dateKey,
    benchmarkScale
  );

  const activeIdSet = new Set(session.activeExercises.map(e => e.id));
  const targetIndex = Math.max(
    0,
    session.activeExercises.findIndex(e => e.id === targetExerciseId)
  );

  // Strictly stay within the selected category pool (never inject unrelated categories)
  const candidateIds: readonly string[] = TATA_MODE_CATEGORY_POOLS[session.categoryId];

  const seen = new Set<string>();
  const alternatives: ExerciseItem[] = [];

  for (const id of candidateIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (id === targetExerciseId || activeIdSet.has(id)) continue;

    const item = exerciseIndex.get(id);
    if (!item) continue;
    if (!isExerciseCompatibleWithEquipment(item, ownedEquipment)) continue;
    if (!isExerciseAllowedUnderSafety(id, session.durationMin, safety)) continue;

    alternatives.push(
      scaleExerciseForTataModeDuration(item, session.durationMin, targetIndex, safety, benchmarkScale)
    );
    if (alternatives.length >= 6) break;
  }

  return alternatives;
}

/**
 * Immutably swaps an active exercise inside a Tata Mode session while preserving
 * honest original->replacement mapping against `session.plannedExercises`.
 */
export function applyTataModeExerciseSwap(
  session: TataModeSessionPlan,
  currentExerciseId: string,
  replacement: ExerciseItem,
  benchmarkScale?: BenchmarkScaling
): TataModeSessionPlan {
  const idx = session.activeExercises.findIndex(e => e.id === currentExerciseId);
  if (idx === -1) return session;
  if (replacement.id === currentExerciseId) return session;

  const plannedExerciseAtSlot = session.plannedExercises[idx];
  const nextActive = [...session.activeExercises];
  const enriched = enrichExerciseWithMetadata(replacement);
  nextActive[idx] = benchmarkScale
    ? enforceBenchmarkPushupConstraintsOnExercise(enriched, benchmarkScale)
    : enriched;

  const nextReplacements = { ...session.exerciseReplacements };
  if (plannedExerciseAtSlot) {
    if (replacement.id === plannedExerciseAtSlot.id) {
      delete nextReplacements[plannedExerciseAtSlot.id];
    } else {
      nextReplacements[plannedExerciseAtSlot.id] = nextActive[idx];
    }
  }

  return {
    ...session,
    activeExercises: nextActive,
    exerciseReplacements: nextReplacements,
  };
}

// ============================================================================
// MEASURED ELAPSED DURATION & UI CONFIRMATION STATE HELPERS
// ============================================================================

export interface MeasuredSessionDuration {
  /** Measured elapsed whole seconds, or null if timing could not be reliably determined */
  elapsedSeconds: number | null;
  /**
   * Measured duration in minutes (0 when unmeasurable — NEVER copied from planned duration).
   * Preserves 0.1 min precision for short/interrupted micro-sessions (e.g. 90s -> 1.5, 240s -> 4).
   */
  durationMinutes: number;
  /** True only when derived from a valid, non-negative measurement */
  isMeasured: boolean;
}

const MAX_RELIABLE_MICRO_DURATION_SECONDS = 180 * 60; // 3 hours upper sanity bound

/**
 * Computes actual measured session duration without EVER copying planned `session.durationMin`.
 * If measurement inputs are missing, negative, non-finite, or inverted (`endedAtMs < startedAtMs`),
 * returns `{ elapsedSeconds: null, durationMinutes: 0, isMeasured: false }`.
 */
export function measureTataModeElapsedDuration(params: {
  elapsedSeconds?: number | null;
  startedAtMs?: number | null;
  endedAtMs?: number | null;
  actualDurationMinutes?: number | null;
}): MeasuredSessionDuration {
  const { elapsedSeconds, startedAtMs, endedAtMs, actualDurationMinutes } = params;

  if (
    typeof elapsedSeconds === 'number' &&
    Number.isFinite(elapsedSeconds) &&
    elapsedSeconds >= 0 &&
    elapsedSeconds <= MAX_RELIABLE_MICRO_DURATION_SECONDS
  ) {
    const cleanSec = Math.round(elapsedSeconds);
    const durationMinutes = cleanSec === 0 ? 0 : Math.round((cleanSec / 60) * 10) / 10;
    return { elapsedSeconds: cleanSec, durationMinutes, isMeasured: true };
  }

  if (
    typeof startedAtMs === 'number' &&
    typeof endedAtMs === 'number' &&
    Number.isFinite(startedAtMs) &&
    Number.isFinite(endedAtMs) &&
    endedAtMs >= startedAtMs
  ) {
    const deltaSeconds = (endedAtMs - startedAtMs) / 1000;
    if (deltaSeconds <= MAX_RELIABLE_MICRO_DURATION_SECONDS) {
      const cleanSec = Math.round(deltaSeconds);
      const durationMinutes = cleanSec === 0 ? 0 : Math.round((cleanSec / 60) * 10) / 10;
      return { elapsedSeconds: cleanSec, durationMinutes, isMeasured: true };
    }
  }

  if (
    typeof actualDurationMinutes === 'number' &&
    Number.isFinite(actualDurationMinutes) &&
    actualDurationMinutes >= 0 &&
    actualDurationMinutes <= 180
  ) {
    const cleanMin = Math.round(actualDurationMinutes * 10) / 10;
    const cleanSec = Math.round(cleanMin * 60);
    return { elapsedSeconds: cleanSec, durationMinutes: cleanMin, isMeasured: true };
  }

  return {
    elapsedSeconds: null,
    durationMinutes: 0,
    isMeasured: false,
  };
}

export function formatElapsedTimeMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface TataModeExerciseTrackingState {
  completedIds: string[];
  skippedIds: string[];
  confirmWholeSessionWithoutTracking: boolean;
}

/**
 * Pure check for whether the whole-session confirmation checkbox may be shown/enabled in UI.
 * Allowed ONLY when session has >= 1 exercise AND 0 completed AND 0 skipped exercises.
 */
export function canConfirmWholeTataModeSession(
  activeExerciseCount: number,
  completedIds: readonly string[],
  skippedIds: readonly string[]
): boolean {
  return activeExerciseCount > 0 && completedIds.length === 0 && skippedIds.length === 0;
}

/**
 * Pure UI state reducer when toggling an exercise as completed.
 * Automatically clears `confirmWholeSessionWithoutTracking` and removes the exercise from `skippedIds`.
 */
export function applyTataModeToggleCompleted(
  state: TataModeExerciseTrackingState,
  exerciseId: string
): TataModeExerciseTrackingState {
  const exists = state.completedIds.includes(exerciseId);
  const completedIds = exists
    ? state.completedIds.filter(id => id !== exerciseId)
    : [...state.completedIds, exerciseId];
  const skippedIds = exists
    ? state.skippedIds
    : state.skippedIds.filter(id => id !== exerciseId);
  const confirmWholeSessionWithoutTracking =
    completedIds.length === 0 && skippedIds.length === 0
      ? state.confirmWholeSessionWithoutTracking
      : false;

  return { completedIds, skippedIds, confirmWholeSessionWithoutTracking };
}

/**
 * Pure UI state reducer when toggling an exercise as skipped.
 * Marking ANY exercise as skipped ALWAYS resets `confirmWholeSessionWithoutTracking` to `false`.
 */
export function applyTataModeToggleSkipped(
  state: TataModeExerciseTrackingState,
  exerciseId: string
): TataModeExerciseTrackingState {
  const exists = state.skippedIds.includes(exerciseId);
  const skippedIds = exists
    ? state.skippedIds.filter(id => id !== exerciseId)
    : [...state.skippedIds, exerciseId];
  const completedIds = exists
    ? state.completedIds
    : state.completedIds.filter(id => id !== exerciseId);
  const confirmWholeSessionWithoutTracking =
    skippedIds.length > 0 || completedIds.length > 0
      ? false
      : state.confirmWholeSessionWithoutTracking;

  return { completedIds, skippedIds, confirmWholeSessionWithoutTracking };
}

export type TataModeDifficultyFeedback = 'too_easy' | 'just_right' | 'too_hard';

export interface TataModeSessionFeedbackState {
  painRating: number | null;
  difficulty: TataModeDifficultyFeedback | null;
}

export const INITIAL_TATA_MODE_FEEDBACK_STATE: TataModeSessionFeedbackState = {
  painRating: null,
  difficulty: null,
};

export interface TataModeFeedbackValidation {
  canSubmit: boolean;
  isPainSelected: boolean;
  isDifficultySelected: boolean;
  missingFieldsHintHr: string | null;
}

const VALID_TATA_MODE_DIFFICULTIES = new Set<TataModeDifficultyFeedback>([
  'too_easy',
  'just_right',
  'too_hard',
]);

/**
 * Validates that the user has explicitly selected both painRating (1–5) and difficulty
 * before saving a Tata Mode session. NEVER supplies silent defaults.
 */
export function validateTataModeFeedback(
  feedback: TataModeSessionFeedbackState
): TataModeFeedbackValidation {
  const isPainSelected =
    typeof feedback.painRating === 'number' &&
    Number.isInteger(feedback.painRating) &&
    feedback.painRating >= 1 &&
    feedback.painRating <= 5;

  const isDifficultySelected =
    feedback.difficulty !== null && VALID_TATA_MODE_DIFFICULTIES.has(feedback.difficulty);

  let missingFieldsHintHr: string | null = null;
  if (!isPainSelected && !isDifficultySelected) {
    missingFieldsHintHr = 'Prije spremanja odaberi ocjenu boli i dojam napora.';
  } else if (!isPainSelected) {
    missingFieldsHintHr = 'Prije spremanja odaberi ocjenu boli.';
  } else if (!isDifficultySelected) {
    missingFieldsHintHr = 'Prije spremanja odaberi dojam napora.';
  }

  return {
    canSubmit: isPainSelected && isDifficultySelected,
    isPainSelected,
    isDifficultySelected,
    missingFieldsHintHr,
  };
}

/**
 * Pure UI preview of the Option A MicroCompletionStatus without needing pain/difficulty
 * or constructing a fake WorkoutLog.
 */
export function previewTataModeCompletionStatus(params: {
  activeExerciseIds: readonly string[];
  completedExerciseIds: readonly string[];
  skippedExerciseIds: readonly string[];
  finishMode: TataModeFinishMode;
  sessionConfirmedWithoutExerciseTracking: boolean;
}): MicroCompletionStatus {
  const {
    activeExerciseIds,
    completedExerciseIds,
    skippedExerciseIds,
    finishMode,
    sessionConfirmedWithoutExerciseTracking,
  } = params;

  if (activeExerciseIds.length === 0) {
    return 'unconfirmed';
  }

  const activeSet = new Set(activeExerciseIds);
  const validCompleted = Array.from(
    new Set(completedExerciseIds.filter(id => activeSet.has(id)))
  );
  const validSkipped = Array.from(
    new Set(skippedExerciseIds.filter(id => activeSet.has(id) && !validCompleted.includes(id)))
  );

  if (validCompleted.length === activeExerciseIds.length) {
    return 'full';
  }

  if (validCompleted.length > 0) {
    if (finishMode === 'interrupted') {
      const unreachedCount = activeExerciseIds.length - validCompleted.length - validSkipped.length;
      return unreachedCount > 0 ? 'interrupted' : 'partial';
    }
    return 'partial';
  }

  if (
    validSkipped.length === 0 &&
    finishMode === 'complete' &&
    sessionConfirmedWithoutExerciseTracking === true
  ) {
    return 'full';
  }

  return 'unconfirmed';
}

// ============================================================================
// HONEST WORKOUTLOG V2 INTEGRATION (OPTION A – ZERO NEW SCHEMA FIELDS)
// ============================================================================

export interface BuildTataModeWorkoutLogParams {
  session: TataModeSessionPlan;
  completedExerciseIds: string[];
  skippedExerciseIds: string[];
  finishMode: TataModeFinishMode;
  /**
   * Must be the result of an explicit user action (checkbox/toggle), NEVER auto-true.
   * Effective ONLY when:
   * - `session.activeExercises.length > 0`,
   * - `validCompleted.length === 0`,
   * - `validSkipped.length === 0`,
   * - `finishMode === 'complete'`,
   * - `sessionConfirmedWithoutExerciseTracking === true`.
   */
  sessionConfirmedWithoutExerciseTracking?: boolean;
  /** Explicitly chosen by the user — NEVER defaulted or inferred */
  difficulty: TataModeDifficultyFeedback;
  /** Explicitly chosen by the user (1–5) — NEVER defaulted or inferred */
  painRating: number;
  userNotes?: string;
  /** Measured elapsed seconds from session start to finish/interruption */
  elapsedSeconds?: number | null;
  /** Start timestamp in ms (monotonic or epoch) for elapsed calculation */
  startedAtMs?: number | null;
  /** End timestamp in ms (same clock as startedAtMs) for elapsed calculation */
  endedAtMs?: number | null;
  /** Optional explicit measured minutes (NEVER pass planned `session.durationMin`!) */
  actualDurationMinutes?: number | null;
  exerciseFeedback?: Record<string, ExerciseExecutionFeedback>;
  exerciseCompletedSets?: Record<string, number>;
}

/**
 * Converts a Tata Mode session into an honest, schemaVersion 2 `WorkoutLog` using
 * existing `buildReliableWorkoutLog()` with `modeUsed: 'micro'` and ZERO new fields.
 *
 * Guarantees:
 * - Requires explicit, valid `painRating` (integer 1–5) and `difficulty` — NEVER fabricates defaults.
 * - `modeUsed` is always `'micro'` -> NEVER advances A/B/C/D queue and NEVER unlocks Trening D.
 * - `effectiveWholeSessionConfirm` is true ONLY if activeExercises > 0, validCompleted === 0,
 *   validSkipped === 0, finishMode === 'complete', and explicit user confirmation === true.
 * - `durationMinutes` ALWAYS reflects actual measured elapsed time (0 when unmeasurable);
 *   planned `session.durationMin` is NEVER copied into `WorkoutLog.durationMinutes`.
 * - `finishMode === 'interrupted'` sets `preserveUnconfirmedOnPartial: true`, leaving unreached
 *   exercises as `'unconfirmed'` so `deriveMicroCompletionStatus(log) === 'interrupted'`.
 */
export function buildTataModeWorkoutLog(params: BuildTataModeWorkoutLogParams): WorkoutLog {
  const {
    session,
    completedExerciseIds,
    skippedExerciseIds,
    finishMode,
    sessionConfirmedWithoutExerciseTracking = false,
    difficulty,
    painRating,
    userNotes = '',
    elapsedSeconds,
    startedAtMs,
    endedAtMs,
    actualDurationMinutes,
    exerciseFeedback,
    exerciseCompletedSets,
  } = params;

  const feedbackCheck = validateTataModeFeedback({
    painRating: typeof painRating === 'number' ? painRating : null,
    difficulty: difficulty ?? null,
  });
  if (!feedbackCheck.canSubmit) {
    throw new Error(
      feedbackCheck.missingFieldsHintHr ||
        'Ocjena boli (1–5) i dojam napora moraju biti eksplicitno odabrani prije spremanja.'
    );
  }

  const activeIdSet = new Set(session.activeExercises.map(e => e.id));
  const validCompleted = Array.from(
    new Set(completedExerciseIds.filter(id => activeIdSet.has(id)))
  );
  const validSkipped = Array.from(
    new Set(
      skippedExerciseIds.filter(id => activeIdSet.has(id) && !validCompleted.includes(id))
    )
  );

  // Strict 5-condition whole-session confirmation guard:
  // NEVER allowed on empty sessions, NEVER allowed if any exercise was skipped or completed,
  // NEVER allowed on interrupted finish.
  const effectiveWholeSessionConfirm =
    session.activeExercises.length > 0 &&
    validCompleted.length === 0 &&
    validSkipped.length === 0 &&
    finishMode === 'complete' &&
    sessionConfirmedWithoutExerciseTracking === true;

  const plannedDailyWorkout: DailyWorkout = {
    id: session.sessionId,
    dateKey: session.dateKey,
    title: session.titleHr,
    type: session.mappedWorkoutType,
    typeLabel: `Tata Mode · ${session.categoryTitleHr}`,
    tagline: session.descriptionHr,
    durationMin: session.durationMin,
    intensity: session.conservativeGuardActive ? 'Lagan' : 'Umjeren',
    level: 1,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    exercises: session.plannedExercises,
    microExercises: session.plannedExercises,
    description: session.descriptionHr,
    dadTip: session.pacingHintHr,
  };

  const activeDailyWorkout: DailyWorkout = {
    ...plannedDailyWorkout,
    exercises: session.activeExercises,
    microExercises: session.activeExercises,
  };

  const syntheticTodayState: TodayState = {
    dateKey: session.dateKey,
    workoutId: session.sessionId,
    completedExerciseIds: validCompleted,
    skippedExerciseIds: validSkipped,
    exerciseReps: {},
    exerciseReplacements: session.exerciseReplacements,
  };

  // Measure real elapsed time — NEVER fall back to planned `session.durationMin`!
  const measuredDuration = measureTataModeElapsedDuration({
    elapsedSeconds,
    startedAtMs,
    endedAtMs,
    actualDurationMinutes,
  });

  const trimmedNote = userNotes.trim();
  const autoTag = `[Tata Mode • ${session.categoryTitleHr} • plan ${session.durationMin} min]`;
  const finalUserNotes = trimmedNote ? `${autoTag} ${trimmedNote}` : autoTag;

  return buildReliableWorkoutLog({
    dateKey: session.dateKey,
    plannedWorkout: plannedDailyWorkout,
    activeWorkout: activeDailyWorkout,
    modeUsed: 'micro',
    isVolumeReduced: session.conservativeGuardActive,
    isRetroactiveDate: false,
    todayState: syntheticTodayState,
    exerciseReplacements: session.exerciseReplacements,
    difficulty,
    painRating,
    userNotes: finalUserNotes,
    durationMinutes: measuredDuration.durationMinutes,
    ...(measuredDuration.isMeasured && measuredDuration.elapsedSeconds !== null
      ? { extras: { metrics: { actualDurationSec: measuredDuration.elapsedSeconds } } }
      : {}),
    exerciseCompletedSets,
    exerciseFeedback,
    sessionConfirmedWithoutExerciseTracking: effectiveWholeSessionConfirm,
    preserveUnconfirmedOnPartial: finishMode === 'interrupted',
  });
}

/**
 * Helper returning today's standalone Tata Mode logs sorted newest-first.
 */
export function getTodayTataModeLogs(workoutLogs: WorkoutLog[], dateKey: string): WorkoutLog[] {
  return workoutLogs
    .filter(l => l.dateKey === dateKey && isStandaloneTataModeLog(l))
    .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
}
