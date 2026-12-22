import {
  ActivityType,
  BalanceCategory,
  DailyWorkout,
  DevelopmentDomain,
  EquipmentId,
  ExerciseItem,
  ExerciseMetadata,
  MovementPattern,
  PullClassification,
} from '../types/workout';

export interface EquipmentCatalogItem {
  id: EquipmentId;
  name: string;
  croatianName: string;
  description: string;
  defaultOwned: boolean;
  isHouseholdImplicit?: boolean;
}

/**
 * Household basics assumed available at home without needing explicit gym gear toggles.
 */
export const IMPLICIT_HOUSEHOLD_EQUIPMENT: EquipmentId[] = [
  'bodyweight',
  'wall',
  'towel',
  'chair_couch',
];

/**
 * Joža's verified default home equipment inventory (TataFit 2.0 Phase 1).
 * Never assumes dumbbells, kettlebells, pull-up bar, bench, or closed loop bands.
 */
export const DEFAULT_USER_EQUIPMENT: EquipmentId[] = [
  'yoga_mat',
  'yoga_blocks',
  'mini_parallettes',
  'light_open_band',
];

export const ALL_TOGGLEABLE_EQUIPMENT_IDS: EquipmentId[] = [
  'yoga_mat',
  'yoga_blocks',
  'mini_parallettes',
  'light_open_band',
  'heavy_band',
  'closed_loop_band',
  'kettlebell',
  'dumbbells',
  'pullup_bar',
  'bench',
  'gymnastic_rings',
  'band_anchor',
];

export const EQUIPMENT_CATALOG: EquipmentCatalogItem[] = [
  {
    id: 'yoga_mat',
    name: 'Yoga Mat',
    croatianName: 'Yoga prostirka (strunjača)',
    description: 'Podloga za podne vježbe trupa, mobilnosti, mostova i Animal Flowa.',
    defaultOwned: true,
  },
  {
    id: 'yoga_blocks',
    name: 'Two Yoga Blocks',
    croatianName: 'Dva yoga bloka',
    description: 'Kontrola dubine (split čučanj, Pike), izometrijski stisak i podupiranje.',
    defaultOwned: true,
  },
  {
    id: 'mini_parallettes',
    name: 'Mini Parallettes / Push-up Handles',
    croatianName: 'Mini parallette (ručke za sklekove)',
    description: 'Neutralna zapešća, dublji raspon pokreta za sklekove i potiske.',
    defaultOwned: true,
  },
  {
    id: 'light_open_band',
    name: 'Light Open Resistance Band',
    croatianName: 'Otvorena elastična traka (mali otpor)',
    description: 'Pull-apart, kontrolirano sjedeće veslanje preko stopala, biceps pregib i kontrola lopatica (bez sidrišta).',
    defaultOwned: true,
  },
  {
    id: 'heavy_band',
    name: 'Heavy Resistance Band',
    croatianName: 'Jača elastična traka (srednji/jači otpor)',
    description: 'Otključava jače horizontalno/vertikalno povlačenje i otpor za donji dio.',
    defaultOwned: false,
  },
  {
    id: 'closed_loop_band',
    name: 'Closed Loop Mini-Band',
    croatianName: 'Zatvorena kružna mini-traka',
    description: 'Otključava kružne aktivacije kuka, gluteus mediusa i monster walkove.',
    defaultOwned: false,
  },
  {
    id: 'pullup_bar',
    name: 'Pull-Up Bar',
    croatianName: 'Šipka za zgibove',
    description: 'Otključava dead hang, australsko veslanje i vertikalno povlačenje.',
    defaultOwned: false,
  },
  {
    id: 'gymnastic_rings',
    name: 'Gymnastic Rings',
    croatianName: 'Gimnastičke karike',
    description: 'Otključava ring rows, naprednu kontrolu lopatica i calisthenics povlačenje.',
    defaultOwned: false,
  },
  {
    id: 'kettlebell',
    name: 'Kettlebell',
    croatianName: 'Girja (Kettlebell)',
    description: 'Otključava goblet čučanj, rumunjsko mrtvo dizanje i nošenja za trup.',
    defaultOwned: false,
  },
  {
    id: 'dumbbells',
    name: 'Dumbbells',
    croatianName: 'Bučice',
    description: 'Otključava jednoručno veslanje, potiske i opterećene iskorake.',
    defaultOwned: false,
  },
  {
    id: 'bench',
    name: 'Training Bench',
    croatianName: 'Klupa za vježbanje',
    description: 'Otključava stabilno povišenje za veslanja, potiske i step-up varijante.',
    defaultOwned: false,
  },
  {
    id: 'band_anchor',
    name: 'Secure Band Anchor (Door Anchor / Sturdy Post)',
    croatianName: 'Sigurno sidrište za traku (door anchor / stabilni stup)',
    description: 'Otključava sigurni Face Pull i usidrena povlačenja bez rizika proklizavanja trake.',
    defaultOwned: false,
  },
];

export const ALL_VALID_EQUIPMENT_IDS = new Set<EquipmentId>([
  ...IMPLICIT_HOUSEHOLD_EQUIPMENT,
  ...ALL_TOGGLEABLE_EQUIPMENT_IDS,
]);

/**
 * Normalizes a user's stored equipment inventory, always falling back to DEFAULT_USER_EQUIPMENT
 * if missing/empty while preserving any explicitly added future items.
 */
export function normalizeUserEquipmentInventory(inventory?: EquipmentId[] | null): EquipmentId[] {
  if (!Array.isArray(inventory)) {
    return [...DEFAULT_USER_EQUIPMENT];
  }
  const clean = Array.from(
    new Set(inventory.filter((id): id is EquipmentId => ALL_VALID_EQUIPMENT_IDS.has(id)))
  );
  return clean;
}

/**
 * Returns the complete effective equipment set (explicitly owned gear + implicit household basics).
 */
export function getEffectiveEquipmentSet(ownedEquipment?: EquipmentId[] | null): Set<EquipmentId> {
  const owned = normalizeUserEquipmentInventory(ownedEquipment);
  return new Set<EquipmentId>([...IMPLICIT_HOUSEHOLD_EQUIPMENT, ...owned]);
}

function meta(
  id: string,
  spec: Omit<ExerciseMetadata, 'id'>
): ExerciseMetadata {
  return { id, ...spec };
}

/**
 * Standardized Exercise Metadata Registry for TataFit 2.0 (Phase 1).
 *
 * Rules enforced:
 * - 100% of existing exercise IDs preserved (active, micro, alternatives, and legacy historical log IDs).
 * - Explicit primaryCategory + weighted secondaryCategories aligned with all 23 Balance Engine categories.
 * - Strict separation between `pullClassification: 'scapular_control'` (Y-T-W, Prone Cobra, Wall Angels,
 *   W-Hold, Trap Raise, Band Pull-Apart, Isometric Towel Row) and true `pullClassification: 'pulling_strength'`
 *   (Band Seated Row, Inverted Row, Ring Row, Pull-Up, One-Arm DB Row).
 * - Jefferson Curl (`back_jefferson_curl`) preserved with `conservativeProgression: true`.
 * - Walking contributes to `aerobic_conditioning` (cardio), NEVER lower-body strength.
 * - Dead Bug contributes to `anti_extension` (spine/trunk control), NOT hip mobility.
 */
export const EXERCISE_METADATA_REGISTRY: Record<string, ExerciseMetadata> = {
  // =========================================================================
  // 1. SPINE & HIP RESILIENCE (ACTIVE + LEGACY HISTORICAL IDS)
  // =========================================================================
  back_dead_bug: meta('back_dead_bug', {
    canonicalFamily: 'dead_bug',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'anti_rotation', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis', 'Duboki stabilizatori trupa'],
    secondaryMuscles: ['Zdjelica', 'Pregibači kuka'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '8-12 po strani',
    laterality: 'unilateral',
    regressions: ['dead_bug_bent_knee'],
    progressions: ['core_deadbug_accumulator', 'tabata_yoga_block_hollow'],
    specialNotes: 'Doprinosi kontroli trupa i SI stabilnosti; ne računa se kao mobilnost kukova.',
    isResilienceSupport: true,
  }),

  back_bird_dog: meta('back_bird_dog', {
    canonicalFamily: 'bird_dog',
    primaryCategory: 'anti_rotation',
    secondaryCategories: [
      { category: 'anti_extension', weight: 0.4 },
      { category: 'gluteus', weight: 0.3 },
    ],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'core_anti_rotation',
    primaryMuscles: ['Erektori kralježnice', 'Duboki stabilizatori trupa', 'Gluteus'],
    secondaryMuscles: ['Stražnje rame', 'Zdjelica'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '8 po strani (2s zadrška)',
    laterality: 'unilateral',
    regressions: ['bird_dog_leg_only'],
    progressions: ['bird_dog_band_press', 'af_beast_hold'],
    specialNotes: 'Neutralna kralježnica bez lumbalne hiperekstenzije.',
    isResilienceSupport: true,
  }),

  back_glute_bridge: meta('back_glute_bridge', {
    canonicalFamily: 'glute_bridge',
    primaryCategory: 'gluteus',
    secondaryCategories: [
      { category: 'hip_dominant', weight: 0.6 },
      { category: 'hamstrings', weight: 0.4 },
    ],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'hip_dominant',
    primaryMuscles: ['Gluteus maximus', 'Zadnja loža'],
    secondaryMuscles: ['Zdjelica', 'Erektori kralježnice'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '12-15 ponavljanja (2s izometrija)',
    regressions: ['glute_bridge_short_hold'],
    progressions: ['legs_marching_glute_bridge', 'hamstring_walkouts'],
    specialNotes: 'Temeljna ekstenzija kuka i rasterećenje lumbalne kralježnice.',
    isResilienceSupport: true,
  }),

  back_side_plank_knees: meta('back_side_plank_knees', {
    canonicalFamily: 'side_plank',
    primaryCategory: 'lateral_trunk_stability',
    secondaryCategories: [
      { category: 'gluteus', weight: 0.35 },
      { category: 'shoulder_stability', weight: 0.25 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_lateral_stability',
    primaryMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići', 'Gluteus medius'],
    secondaryMuscles: ['Ramena', 'Duboki stabilizatori trupa'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '30-40s po strani',
    laterality: 'unilateral',
    regressions: ['side_plank_bent_knee'],
    progressions: ['side_plank_star'],
    specialNotes: 'ID zadržan zbog kompatibilnosti sa starijim zapisima; izvodi se kao puni bočni plank uz opciju savijenog koljena.',
    isResilienceSupport: true,
  }),

  back_thoracic_open_book: meta('back_thoracic_open_book', {
    canonicalFamily: 'open_book',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [{ category: 'shoulder_stability', weight: 0.2 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'spine_thoracic_mobility',
    primaryMuscles: ['Torakalna kralježnica', 'Prsni mišići'],
    secondaryMuscles: ['Gornja leđa', 'Rebra'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    optionalEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '8 po strani uz izdisaj',
    laterality: 'unilateral',
    regressions: ['cat_cow_segmental'],
    progressions: ['af_crab_reach'],
    specialNotes: 'Ključna torakalna rotacija za spondiloartritis uz miran lumbalni dio.',
    isResilienceSupport: true,
  }),

  back_jefferson_curl: meta('back_jefferson_curl', {
    canonicalFamily: 'jefferson_curl',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [
      { category: 'hamstrings', weight: 0.45 },
      { category: 'hip_mobility', weight: 0.3 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'hip_mobility_resilience'],
    movementPattern: 'spine_thoracic_mobility',
    primaryMuscles: ['Erektori kralježnice', 'Cijela kralježnica', 'Zadnja loža'],
    secondaryMuscles: ['Gornja leđa', 'Listovi'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['yoga_blocks'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '6-8 ultra-sporih ponavljanja (4-2-4)',
    regressions: ['cat_cow_segmental', 'back_thoracic_open_book'],
    progressions: ['jefferson_curl_elevated_low'],
    specialNotes: 'KONZERVATIVNA PROGRESIJA: Zadržati obavezno u programu, bez automatskog povećavanja tereta; samo bez boli i trzaja.',
    limitations: [
      'Ne izvoditi u akutnom pogoršanju ili uz oštru radikularnu bol.',
      'Nikad ne forsirati opseg pokreta niti dodavati veće opterećenje bez dugoročne tolerancije.',
    ],
    conservativeProgression: true,
    isResilienceSupport: true,
  }),

  back_side_bend: meta('back_side_bend', {
    canonicalFamily: 'side_bend',
    primaryCategory: 'lateral_trunk_stability',
    secondaryCategories: [{ category: 'spine_thoracic_mobility', weight: 0.5 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'core_lateral_stability',
    primaryMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići'],
    secondaryMuscles: ['Torakalna kralježnica', 'Bočni trup'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['yoga_blocks', 'yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '10-12 po strani',
    laterality: 'unilateral',
    regressions: ['side_bend_supported'],
    progressions: ['side_bend_overhead_block'],
    specialNotes: 'Strogo u frontalnoj (bočnoj) ravnini bez naginjanja naprijed.',
    isResilienceSupport: true,
  }),

  back_trap_raise: meta('back_trap_raise', {
    canonicalFamily: 'prone_scapular_raises',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Srednji i donji trapez', 'Romboidi'],
    secondaryMuscles: ['Stražnje rame', 'Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat'],
    optionalEquipment: ['towel'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '12-15 ponavljanja (2s stisak)',
    regressions: ['core_wall_angels_pair'],
    progressions: ['band_pull_apart', 'band_face_pull'],
    specialNotes: 'KONTROLA LOPATICA (Scapular Control / Back Endurance), NIJE puni ekvivalent veslanja ili povlačenja snage.',
    isResilienceSupport: true,
  }),

  back_tibialis_raise: meta('back_tibialis_raise', {
    canonicalFamily: 'tibialis_raise',
    primaryCategory: 'tibialis',
    secondaryCategories: [{ category: 'foot_strength', weight: 0.45 }],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'lower_leg_foot',
    primaryMuscles: ['Tibialis anterior'],
    secondaryMuscles: ['Skočni zglob', 'Kontrola stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '20-25 ponavljanja',
    regressions: ['tibialis_raise_close_wall'],
    progressions: ['tibialis_raise_single_leg'],
    specialNotes: 'Ključno za otpornost stopala, gležnja i kontrolu pri hodu/trčanju.',
    isResilienceSupport: true,
  }),

  back_adapted_split_squat: meta('back_adapted_split_squat', {
    canonicalFamily: 'split_squat',
    primaryCategory: 'unilateral_lower_body',
    secondaryCategories: [
      { category: 'knee_dominant', weight: 0.7 },
      { category: 'gluteus', weight: 0.5 },
      { category: 'hip_mobility', weight: 0.35 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'unilateral_lower_body',
    primaryMuscles: ['Kvadriceps', 'Gluteus'],
    secondaryMuscles: ['Pregibači kuka', 'Stabilnost kuka'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    optionalEquipment: ['yoga_blocks'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '8-10 po nozi',
    laterality: 'unilateral',
    regressions: ['legs_tempo_box_squat'],
    progressions: ['legs_split_squat_block'],
    limitations: ['Desno stopalo neutralno ili 5-10° prema van; ne forsirati unutarnju rotaciju desnog kuka.'],
  }),

  back_reverse_step_up: meta('back_reverse_step_up', {
    canonicalFamily: 'reverse_step_up',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [
      { category: 'unilateral_lower_body', weight: 0.65 },
      { category: 'foot_strength', weight: 0.35 },
    ],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'unilateral_lower_body',
    primaryMuscles: ['Kvadriceps (VMO)', 'Koljena'],
    secondaryMuscles: ['Gluteus medius', 'Kontrola stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_blocks'],
    optionalEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '12-15 po nozi',
    laterality: 'unilateral',
    regressions: ['reverse_step_up_low_5cm'],
    progressions: ['back_adapted_split_squat'],
    specialNotes: 'Kontrola patele, koljena i stopala uz minimalno zglobno opterećenje.',
    isResilienceSupport: true,
  }),

  // Legacy historical Spine & Hip IDs (found in 2026-11-08 & 2026-11-13 logs)
  back_deep_calf_raise: meta('back_deep_calf_raise', {
    canonicalFamily: 'calf_raise',
    primaryCategory: 'calves',
    secondaryCategories: [{ category: 'foot_strength', weight: 0.5 }],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'lower_leg_foot',
    primaryMuscles: ['Gastrocnemius', 'Soleus'],
    secondaryMuscles: ['Ahilova tetiva', 'Svod stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['yoga_blocks', 'wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '12-15 sporih ponavljanja',
    regressions: ['calf_raise_floor'],
    progressions: ['bent_knee_soleus_raise'],
    specialNotes: 'Sačuvani povijesni ID iz Spine & Hip protokola.',
    isResilienceSupport: true,
  }),

  back_full_range_split_squats: meta('back_full_range_split_squats', {
    canonicalFamily: 'split_squat',
    primaryCategory: 'unilateral_lower_body',
    secondaryCategories: [
      { category: 'knee_dominant', weight: 0.7 },
      { category: 'hip_mobility', weight: 0.45 },
      { category: 'gluteus', weight: 0.45 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'unilateral_lower_body',
    primaryMuscles: ['Kvadriceps', 'Gluteus', 'Pregibači kuka'],
    secondaryMuscles: ['Gležnjevi', 'Stabilnost kuka'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['yoga_blocks', 'wall'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '8-10 po nozi',
    laterality: 'unilateral',
    regressions: ['back_adapted_split_squat'],
    progressions: ['legs_split_squat_block'],
    limitations: ['Prilagoditi kut desnog kuka bez impingementa u preponi.'],
  }),

  back_back_extensions: meta('back_back_extensions', {
    canonicalFamily: 'back_extension',
    primaryCategory: 'hip_dominant',
    secondaryCategories: [
      { category: 'gluteus', weight: 0.5 },
      { category: 'spine_thoracic_mobility', weight: 0.3 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'hip_dominant',
    primaryMuscles: ['Erektori kralježnice', 'Gluteus'],
    secondaryMuscles: ['Zadnja loža'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '10-12 kontroliranih ponavljanja',
    regressions: ['back_bird_dog'],
    progressions: ['back_jefferson_curl'],
    specialNotes: 'Povijesni ID iz ranijeg Spine & Hip protokola.',
    isResilienceSupport: true,
  }),

  back_hip_flexor_kick_out: meta('back_hip_flexor_kick_out', {
    canonicalFamily: 'hip_flexor_kick_out',
    primaryCategory: 'hip_mobility',
    secondaryCategories: [{ category: 'anti_extension', weight: 0.35 }],
    developmentDomains: ['hip_mobility_resilience'],
    movementPattern: 'hip_mobility',
    primaryMuscles: ['Pregibači kuka (iliopsoas)', 'Kvadriceps'],
    secondaryMuscles: ['Duboki trup'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '8-10 po nozi',
    laterality: 'unilateral',
    regressions: ['hip_cars_controlled'],
    progressions: ['back_adapted_split_squat'],
    specialNotes: 'Sačuvani ID za aktivnu kontrolu pregibača kuka.',
    isResilienceSupport: true,
  }),

  // =========================================================================
  // 2. RECOVERY CHOICE
  // =========================================================================
  rec_stroll: meta('rec_stroll', {
    canonicalFamily: 'walking_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Listovi', 'Stopala'],
    activityType: 'recovery',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '15-20 min laganog hoda',
    regressions: ['rec_floor_mobility_micro'],
    progressions: ['walk_morning'],
    specialNotes: 'Doprinosi cirkulaciji i laganoj aerobnoj kondiciji; nije trening snage nogu.',
    isResilienceSupport: true,
  }),

  rec_floor_mobility: meta('rec_floor_mobility', {
    canonicalFamily: 'floor_decompression',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [{ category: 'hip_mobility', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'recovery_decompression',
    primaryMuscles: ['Kralježnica', 'Dijafragma', 'Zdjelica'],
    secondaryMuscles: ['Živčani sustav'],
    activityType: 'recovery',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '10 minuta',
    regressions: ['rec_floor_mobility_micro'],
    progressions: ['back_thoracic_open_book'],
    isResilienceSupport: true,
  }),

  rec_rest_day_log: meta('rec_rest_day_log', {
    canonicalFamily: 'rest_day',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'recovery_decompression',
    primaryMuscles: ['Regeneracija'],
    secondaryMuscles: [],
    activityType: 'recovery',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: 'Dan odmora',
    regressions: [],
    progressions: ['rec_floor_mobility_micro'],
    isResilienceSupport: true,
  }),

  rec_floor_mobility_micro: meta('rec_floor_mobility_micro', {
    canonicalFamily: 'floor_decompression',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'recovery_decompression',
    primaryMuscles: ['Kralježnica', 'Dijafragma'],
    secondaryMuscles: ['Živčani sustav'],
    activityType: 'recovery',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat', 'chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '5 minuta (90/90 na kauču)',
    regressions: [],
    progressions: ['rec_floor_mobility'],
    isResilienceSupport: true,
  }),

  // =========================================================================
  // 3. MONTHLY BENCHMARK TEST
  // =========================================================================
  bench_wall_sit: meta('bench_wall_sit', {
    canonicalFamily: 'wall_sit',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [{ category: 'gluteus', weight: 0.35 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'knee_dominant',
    primaryMuscles: ['Kvadriceps'],
    secondaryMuscles: ['Gluteus'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    difficultyLevel: 'intermediate',
    recommendedSets: '1',
    recommendedRepsOrDuration: 'Maksimalni čisti izdržaj (s)',
    regressions: ['iso_wall_sit_40'],
    progressions: ['legs_split_squat_block'],
  }),

  bench_plank: meta('bench_plank', {
    canonicalFamily: 'forearm_plank',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'shoulder_stability', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis', 'Duboki trup'],
    secondaryMuscles: ['Ramena', 'Gluteus'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '1',
    recommendedRepsOrDuration: 'Maksimalni čisti izdržaj (s)',
    regressions: ['back_dead_bug'],
    progressions: ['emom_plank_taps_minute'],
  }),

  bench_max_pushups: meta('bench_max_pushups', {
    canonicalFamily: 'pushup_horizontal',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [
      { category: 'elbow_extension', weight: 0.5 },
      { category: 'anti_extension', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps'],
    secondaryMuscles: ['Trup', 'Serratus anterior'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['mini_parallettes', 'yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '1',
    recommendedRepsOrDuration: 'AMRAP čista ponavljanja u 1 seriji',
    regressions: ['incline_pushup'],
    progressions: ['upper_deep_pushups_handles'],
  }),

  bench_upper_back_hold: meta('bench_upper_back_hold', {
    canonicalFamily: 'prone_scapular_raises',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Srednji i donji trapez', 'Stražnje rame'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat', 'towel'],
    difficultyLevel: 'intermediate',
    recommendedSets: '1',
    recommendedRepsOrDuration: 'Maksimalni čisti izdržaj (s)',
    regressions: ['back_trap_raise'],
    progressions: ['band_seated_row'],
    specialNotes: 'Test izdržljivosti lopatica (Scapular Control / Back Endurance), ne broji se kao puno povlačenje snage.',
  }),

  // =========================================================================
  // 4. UPPER BODY (CALISTHENICS)
  // =========================================================================
  upper_deep_pushups_handles: meta('upper_deep_pushups_handles', {
    canonicalFamily: 'pushup_horizontal',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [
      { category: 'elbow_extension', weight: 0.5 },
      { category: 'anti_extension', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps'],
    secondaryMuscles: ['Serratus anterior', 'Trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['mini_parallettes'],
    optionalEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '8-15 ponavljanja',
    regressions: ['incline_pushup'],
    progressions: ['upper_pike_shoulder_pushup'],
    specialNotes: 'Doprinosi potisku, prsima i tricepsu — ne doprinosi povlačenju.',
  }),

  upper_towel_biceps_curl: meta('upper_towel_biceps_curl', {
    canonicalFamily: 'biceps_towel',
    primaryCategory: 'elbow_flexion',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.2 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'elbow_flexion',
    primaryMuscles: ['Biceps brachii', 'Brachialis'],
    secondaryMuscles: ['Podlaktice', 'Stisak'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['towel'],
    optionalEquipment: ['chair_couch', 'yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '8-12 sporih ponavljanja uz otpor noge',
    regressions: ['band_biceps_curl'],
    progressions: ['equip_db_one_arm_row'],
  }),

  upper_pike_shoulder_pushup: meta('upper_pike_shoulder_pushup', {
    canonicalFamily: 'pike_pushup',
    primaryCategory: 'vertical_push',
    secondaryCategories: [
      { category: 'elbow_extension', weight: 0.55 },
      { category: 'shoulder_stability', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'vertical_push',
    primaryMuscles: ['Prednje i srednje rame (deltoidi)', 'Triceps'],
    secondaryMuscles: ['Gornja prsa', 'Serratus anterior'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['yoga_blocks', 'mini_parallettes', 'yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '6-10 ponavljanja',
    regressions: ['upper_deep_pushups_handles'],
    progressions: ['pike_pushup_elevated'],
    limitations: ['Blago saviti koljena ako zadnja loža zateže.'],
  }),

  upper_triceps_dips_couch: meta('upper_triceps_dips_couch', {
    canonicalFamily: 'triceps_dips',
    primaryCategory: 'elbow_extension',
    secondaryCategories: [{ category: 'horizontal_push', weight: 0.4 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'elbow_extension',
    primaryMuscles: ['Triceps'],
    secondaryMuscles: ['Prednje rame', 'Donja prsa'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '10-14 ponavljanja',
    regressions: ['triceps_dips_bent_knees'],
    progressions: ['close_grip_parallettes_pushup'],
    limitations: ['Zaustaviti spuštanje na 90° u laktovima radi zaštite prednjeg ramena.'],
  }),

  upper_towel_pull_balance: meta('upper_towel_pull_balance', {
    canonicalFamily: 'towel_row',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [
      { category: 'horizontal_pull', weight: 0.45 },
      { category: 'elbow_flexion', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular', 'spine_thoracic_resilience'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Romboidi', 'Gornja leđa', 'Stražnje rame'],
    secondaryMuscles: ['Biceps', 'Podlaktice', 'Latissimus'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['towel'],
    optionalEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '30-45s izometrijskog povlačenja',
    regressions: ['back_trap_raise'],
    progressions: ['band_seated_row', 'equip_pullup_bar_inverted_row'],
    specialNotes: 'Izometrijski rad bez koncentričnog opsega: primarno kontrola lopatica + djelomičan doprinos horizontalnom povlačenju.',
  }),

  // =========================================================================
  // 5. PYRAMID POWER
  // =========================================================================
  pyramid_pushups: meta('pyramid_pushups', {
    canonicalFamily: 'pushup_horizontal',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [
      { category: 'elbow_extension', weight: 0.5 },
      { category: 'anti_extension', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps'],
    secondaryMuscles: ['Trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['mini_parallettes'],
    optionalEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: 'Piramida (1-N-1)',
    recommendedRepsOrDuration: '25-49 ukupno',
    regressions: ['incline_pushup'],
    progressions: ['upper_pike_shoulder_pushup'],
  }),

  pyramid_upper_back_wt: meta('pyramid_upper_back_wt', {
    canonicalFamily: 'prone_scapular_raises',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Srednji i donji trapez', 'Stražnje rame'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat', 'towel'],
    difficultyLevel: 'beginner',
    recommendedSets: 'Piramida (1-N-1)',
    recommendedRepsOrDuration: '25-49 ukupno s 2s stiskom',
    regressions: ['back_trap_raise'],
    progressions: ['band_pull_apart', 'band_seated_row'],
    specialNotes: 'Kontrola lopatica i izdržljivost gornjih leđa; nije ekvivalent punog veslanja.',
  }),

  pyramid_triceps_dips: meta('pyramid_triceps_dips', {
    canonicalFamily: 'triceps_dips',
    primaryCategory: 'elbow_extension',
    secondaryCategories: [{ category: 'horizontal_push', weight: 0.4 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'elbow_extension',
    primaryMuscles: ['Triceps'],
    secondaryMuscles: ['Prednje rame', 'Prsa'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['chair_couch'],
    difficultyLevel: 'intermediate',
    recommendedSets: 'Piramida (1-N-1)',
    recommendedRepsOrDuration: '25-49 ukupno',
    regressions: ['upper_triceps_dips_couch'],
    progressions: ['close_grip_parallettes_pushup'],
  }),

  pyramid_towel_biceps: meta('pyramid_towel_biceps', {
    canonicalFamily: 'biceps_towel',
    primaryCategory: 'elbow_flexion',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.2 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'elbow_flexion',
    primaryMuscles: ['Biceps', 'Podlaktice'],
    secondaryMuscles: ['Stisak'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['towel'],
    optionalEquipment: ['chair_couch', 'yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: 'Piramida (1-N-1)',
    recommendedRepsOrDuration: '25-49 ukupno',
    regressions: ['band_biceps_curl'],
    progressions: ['upper_towel_biceps_curl'],
  }),

  // =========================================================================
  // 6. TABATA 16 MIN (LOW-IMPACT CONDITIONING)
  // =========================================================================
  tabata_fast_punches: meta('tabata_fast_punches', {
    canonicalFamily: 'shadow_boxing',
    primaryCategory: 'conditioning_intervals',
    secondaryCategories: [
      { category: 'movement_skills', weight: 0.35 },
      { category: 'shoulder_stability', weight: 0.2 },
    ],
    developmentDomains: ['cardiovascular_fitness', 'movement_skills'],
    movementPattern: 'cardio_intervals',
    primaryMuscles: ['Kardiovaskularni sustav', 'Ramena'],
    secondaryMuscles: ['Kosi trbušni mišići', 'Gornja leđa'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '4 runde',
    recommendedRepsOrDuration: '20s rad / 10s odmor',
    regressions: ['indoor_march'],
    progressions: ['sb_round_1'],
  }),

  tabata_tempo_squat_reach: meta('tabata_tempo_squat_reach', {
    canonicalFamily: 'box_squat',
    primaryCategory: 'conditioning_intervals',
    secondaryCategories: [
      { category: 'knee_dominant', weight: 0.4 },
      { category: 'gluteus', weight: 0.3 },
    ],
    developmentDomains: ['cardiovascular_fitness', 'strength_muscular'],
    movementPattern: 'cardio_intervals',
    primaryMuscles: ['Kardiovaskularni sustav', 'Kvadriceps', 'Gluteus'],
    secondaryMuscles: ['Ramena'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '4 runde',
    recommendedRepsOrDuration: '20s rad / 10s odmor',
    regressions: ['legs_tempo_box_squat'],
    progressions: ['emom_box_squat_minute'],
  }),

  tabata_mountain_climber_slow: meta('tabata_mountain_climber_slow', {
    canonicalFamily: 'mountain_climber',
    primaryCategory: 'conditioning_intervals',
    secondaryCategories: [
      { category: 'anti_extension', weight: 0.45 },
      { category: 'shoulder_stability', weight: 0.25 },
    ],
    developmentDomains: ['cardiovascular_fitness', 'spine_thoracic_resilience'],
    movementPattern: 'cardio_intervals',
    primaryMuscles: ['Duboki trup', 'Kardiovaskularni sustav'],
    secondaryMuscles: ['Ramena', 'Pregibači kuka'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['chair_couch'],
    optionalEquipment: ['mini_parallettes'],
    difficultyLevel: 'intermediate',
    recommendedSets: '4 runde',
    recommendedRepsOrDuration: '20s rad / 10s odmor',
    regressions: ['emom_plank_taps_minute'],
    progressions: ['mountain_climber_floor'],
  }),

  tabata_yoga_block_hollow: meta('tabata_yoga_block_hollow', {
    canonicalFamily: 'dead_bug',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'conditioning_intervals', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis', 'Duboki trup'],
    secondaryMuscles: ['Prsa', 'Pregibači kuka'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat', 'yoga_blocks'],
    difficultyLevel: 'intermediate',
    recommendedSets: '4 runde',
    recommendedRepsOrDuration: '20s rad / 10s odmor',
    regressions: ['back_dead_bug'],
    progressions: ['core_deadbug_accumulator'],
  }),

  // =========================================================================
  // 7. LOWER BODY & GLUTEUS (SQUAT CHALLENGE)
  // =========================================================================
  legs_tempo_box_squat: meta('legs_tempo_box_squat', {
    canonicalFamily: 'box_squat',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [
      { category: 'gluteus', weight: 0.55 },
      { category: 'hip_dominant', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'knee_dominant',
    primaryMuscles: ['Kvadriceps', 'Gluteus'],
    secondaryMuscles: ['Zadnja loža', 'Duboki trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '10-15 ponavljanja (tempo 3-1-1)',
    regressions: ['iso_wall_sit_40'],
    progressions: ['legs_split_squat_block', 'equip_kb_goblet_squat'],
    limitations: ['Desno stopalo blago vani (~10°) za zaštitu desnog kuka.'],
  }),

  legs_split_squat_block: meta('legs_split_squat_block', {
    canonicalFamily: 'split_squat',
    primaryCategory: 'unilateral_lower_body',
    secondaryCategories: [
      { category: 'knee_dominant', weight: 0.7 },
      { category: 'gluteus', weight: 0.55 },
      { category: 'hip_mobility', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'unilateral_lower_body',
    primaryMuscles: ['Kvadriceps', 'Gluteus'],
    secondaryMuscles: ['Stabilnost kuka', 'Zadnja loža'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_blocks'],
    optionalEquipment: ['wall'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '8-12 po nozi',
    laterality: 'unilateral',
    regressions: ['back_adapted_split_squat', 'legs_tempo_box_squat'],
    progressions: ['split_squat_rear_elevated'],
    limitations: ['Yoga blok služi kao sigurni graničnik dubine za desni kuk.'],
  }),

  legs_marching_glute_bridge: meta('legs_marching_glute_bridge', {
    canonicalFamily: 'glute_bridge',
    primaryCategory: 'gluteus',
    secondaryCategories: [
      { category: 'hip_dominant', weight: 0.6 },
      { category: 'hamstrings', weight: 0.5 },
      { category: 'unilateral_lower_body', weight: 0.45 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'hip_dominant',
    primaryMuscles: ['Gluteus maximus', 'Gluteus medius', 'Zadnja loža'],
    secondaryMuscles: ['Zdjelica', 'Duboki trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '6-8 po nozi (jednonožni) ili 12-16 izmjena (marching)',
    regressions: ['back_glute_bridge'],
    progressions: ['hamstring_walkouts'],
    limitations: ['Jednonožnu varijantu držati na 6-8 čistih ponavljanja po nozi bez uvijanja lumbalnog dijela.'],
  }),

  legs_calf_tibialis_superset: meta('legs_calf_tibialis_superset', {
    canonicalFamily: 'calf_tibialis_superset',
    primaryCategory: 'calves',
    secondaryCategories: [
      { category: 'tibialis', weight: 0.85 },
      { category: 'foot_strength', weight: 0.6 },
    ],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'lower_leg_foot',
    primaryMuscles: ['Listovi (gastrocnemius & soleus)', 'Tibialis anterior'],
    secondaryMuscles: ['Stopala i gležnjevi'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    optionalEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '15 listovi + 20 tibialis',
    regressions: ['back_tibialis_raise'],
    progressions: ['bent_knee_soleus_raise'],
  }),

  // =========================================================================
  // 8. SHADOW BOXING
  // =========================================================================
  sb_round_1: meta('sb_round_1', {
    canonicalFamily: 'shadow_boxing',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [
      { category: 'movement_skills', weight: 0.55 },
      { category: 'anti_rotation', weight: 0.25 },
    ],
    developmentDomains: ['cardiovascular_fitness', 'movement_skills'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav', 'Deltoidi', 'Kosi trbušni mišići'],
    secondaryMuscles: ['Gležnjevi', 'Listovi'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1 runda',
    recommendedRepsOrDuration: '3 minute',
    regressions: ['tabata_fast_punches'],
    progressions: ['sb_round_4_5'],
  }),

  sb_round_2: meta('sb_round_2', {
    canonicalFamily: 'shadow_boxing',
    primaryCategory: 'movement_skills',
    secondaryCategories: [
      { category: 'aerobic_conditioning', weight: 0.65 },
      { category: 'knee_dominant', weight: 0.2 },
    ],
    developmentDomains: ['cardiovascular_fitness', 'movement_skills'],
    movementPattern: 'movement_skill',
    primaryMuscles: ['Kardiovaskularni sustav', 'Kvadriceps', 'Trup'],
    secondaryMuscles: ['Kukovi'],
    activityType: 'skill',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1 runda',
    recommendedRepsOrDuration: '3 minute',
    regressions: ['sb_round_1'],
    progressions: ['sb_round_4_5'],
  }),

  sb_round_3: meta('sb_round_3', {
    canonicalFamily: 'shadow_boxing',
    primaryCategory: 'conditioning_intervals',
    secondaryCategories: [
      { category: 'movement_skills', weight: 0.6 },
      { category: 'hip_dominant', weight: 0.25 },
    ],
    developmentDomains: ['cardiovascular_fitness', 'movement_skills'],
    movementPattern: 'cardio_intervals',
    primaryMuscles: ['Kardiovaskularni sustav', 'Gluteus', 'Pregibači kuka'],
    secondaryMuscles: ['Trup'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'intermediate',
    recommendedSets: '1 runda',
    recommendedRepsOrDuration: '3 minute',
    regressions: ['sb_round_1'],
    progressions: ['sb_round_4_5'],
  }),

  sb_round_4_5: meta('sb_round_4_5', {
    canonicalFamily: 'shadow_boxing',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [
      { category: 'movement_skills', weight: 0.65 },
      { category: 'conditioning_intervals', weight: 0.4 },
    ],
    developmentDomains: ['cardiovascular_fitness', 'movement_skills'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav', 'Ramena', 'Trup'],
    secondaryMuscles: ['Gornja leđa', 'Listovi'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2 runde',
    recommendedRepsOrDuration: '2x 3 minute',
    regressions: ['sb_round_1'],
    progressions: ['run_main_distance'],
  }),

  // =========================================================================
  // 9. EMOM 16 MIN (ACTIVE + LEGACY HISTORICAL IDS)
  // =========================================================================
  emom_pushups_minute: meta('emom_pushups_minute', {
    canonicalFamily: 'pushup_horizontal',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [
      { category: 'elbow_extension', weight: 0.45 },
      { category: 'conditioning_intervals', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular', 'cardiovascular_fitness'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsa', 'Triceps', 'Prednje rame'],
    secondaryMuscles: ['Trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['mini_parallettes'],
    optionalEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '4 kruga',
    recommendedRepsOrDuration: '8-12 ponavljanja / min',
    regressions: ['incline_pushup'],
    progressions: ['upper_deep_pushups_handles'],
  }),

  emom_box_squat_minute: meta('emom_box_squat_minute', {
    canonicalFamily: 'box_squat',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [
      { category: 'gluteus', weight: 0.5 },
      { category: 'conditioning_intervals', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular', 'cardiovascular_fitness'],
    movementPattern: 'knee_dominant',
    primaryMuscles: ['Kvadriceps', 'Gluteus'],
    secondaryMuscles: ['Zadnja loža'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '4 kruga',
    recommendedRepsOrDuration: '10-14 ponavljanja / min',
    regressions: ['emom_wallsit_minute'],
    progressions: ['legs_tempo_box_squat'],
  }),

  emom_plank_taps_minute: meta('emom_plank_taps_minute', {
    canonicalFamily: 'forearm_plank',
    primaryCategory: 'anti_rotation',
    secondaryCategories: [
      { category: 'anti_extension', weight: 0.65 },
      { category: 'shoulder_stability', weight: 0.35 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_rotation',
    primaryMuscles: ['Transversus abdominis', 'Duboki trup', 'Kosi trbušni mišići'],
    secondaryMuscles: ['Ramena'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '4 kruga',
    recommendedRepsOrDuration: '25-40s / min',
    regressions: ['bench_plank'],
    progressions: ['af_beast_hold'],
  }),

  emom_wallsit_minute: meta('emom_wallsit_minute', {
    canonicalFamily: 'wall_sit',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [
      { category: 'gluteus', weight: 0.3 },
      { category: 'conditioning_intervals', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'knee_dominant',
    primaryMuscles: ['Kvadriceps'],
    secondaryMuscles: ['Gluteus'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '4 kruga',
    recommendedRepsOrDuration: '30-45s / min',
    regressions: ['legs_tempo_box_squat'],
    progressions: ['legs_split_squat_block'],
  }),

  // Legacy EMOM IDs from 2026-11-12 log
  emom_hollow_minute: meta('emom_hollow_minute', {
    canonicalFamily: 'dead_bug',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'conditioning_intervals', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis', 'Duboki trup'],
    secondaryMuscles: ['Pregibači kuka'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '4 kruga',
    recommendedRepsOrDuration: '30-40s / min',
    regressions: ['back_dead_bug'],
    progressions: ['tabata_yoga_block_hollow'],
    specialNotes: 'Povijesni ID iz EMOM zapisa.',
  }),

  emom_atg_step_minute: meta('emom_atg_step_minute', {
    canonicalFamily: 'reverse_step_up',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [
      { category: 'unilateral_lower_body', weight: 0.65 },
      { category: 'foot_strength', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'unilateral_lower_body',
    primaryMuscles: ['Kvadriceps', 'Koljena'],
    secondaryMuscles: ['Gluteus', 'Stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '4 kruga',
    recommendedRepsOrDuration: '12 po nozi / min',
    laterality: 'unilateral',
    regressions: ['back_reverse_step_up'],
    progressions: ['legs_split_squat_block'],
    specialNotes: 'Povijesni ID iz EMOM zapisa.',
  }),

  // =========================================================================
  // 10. ISOMETRICS
  // =========================================================================
  iso_wall_sit_40: meta('iso_wall_sit_40', {
    canonicalFamily: 'wall_sit',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [{ category: 'gluteus', weight: 0.35 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'knee_dominant',
    primaryMuscles: ['Kvadriceps'],
    secondaryMuscles: ['Gluteus'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35-60s',
    regressions: ['legs_tempo_box_squat'],
    progressions: ['bench_wall_sit'],
  }),

  iso_towel_row_upper_back: meta('iso_towel_row_upper_back', {
    canonicalFamily: 'towel_row',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [
      { category: 'horizontal_pull', weight: 0.45 },
      { category: 'elbow_flexion', weight: 0.35 },
    ],
    developmentDomains: ['strength_muscular', 'spine_thoracic_resilience'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Romboidi', 'Gornja leđa', 'Latissimus'],
    secondaryMuscles: ['Biceps', 'Podlaktice', 'Stražnje rame'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['towel'],
    optionalEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '30-45s izometrija',
    regressions: ['back_trap_raise'],
    progressions: ['band_seated_row', 'equip_pullup_bar_inverted_row'],
    specialNotes: 'Izometrijski pull: snažna kontrola lopatica + djelomičan horizontalni pull (nije zamjena za puno dinamičko veslanje).',
  }),

  iso_yoga_block_chest_crush: meta('iso_yoga_block_chest_crush', {
    canonicalFamily: 'chest_squeeze',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [{ category: 'elbow_extension', weight: 0.25 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsni mišići', 'Prednje rame'],
    secondaryMuscles: ['Triceps'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '30-45s izometrija',
    regressions: ['incline_pushup'],
    progressions: ['upper_deep_pushups_handles'],
  }),

  iso_supine_elbow_back_drive: meta('iso_supine_elbow_back_drive', {
    canonicalFamily: 'elbow_row',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Srednji trapez', 'Stražnje rame'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '30-45s izometrija',
    regressions: ['core_wall_angels_pair'],
    progressions: ['band_seated_row'],
    specialNotes: 'Kontrola lopatica i retrakcija; ne računa se kao puno veslanje snage.',
  }),

  // =========================================================================
  // 11. ANIMAL FLOW & BJJ PRIMAL FLOW
  // =========================================================================
  af_beast_hold: meta('af_beast_hold', {
    canonicalFamily: 'beast_hold',
    primaryCategory: 'movement_skills',
    secondaryCategories: [
      { category: 'anti_extension', weight: 0.6 },
      { category: 'shoulder_stability', weight: 0.4 },
      { category: 'knee_dominant', weight: 0.25 },
    ],
    developmentDomains: ['movement_skills', 'spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'movement_skill',
    primaryMuscles: ['Transversus abdominis', 'Ramena', 'Kvadriceps'],
    secondaryMuscles: ['Serratus anterior', 'Zapešća'],
    activityType: 'skill',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '25-45s',
    regressions: ['back_bird_dog'],
    progressions: ['af_side_kick_through'],
  }),

  af_crab_reach: meta('af_crab_reach', {
    canonicalFamily: 'crab_reach',
    primaryCategory: 'movement_skills',
    secondaryCategories: [
      { category: 'spine_thoracic_mobility', weight: 0.55 },
      { category: 'shoulder_stability', weight: 0.4 },
      { category: 'gluteus', weight: 0.35 },
    ],
    developmentDomains: ['movement_skills', 'spine_thoracic_resilience'],
    movementPattern: 'movement_skill',
    primaryMuscles: ['Torakalna kralježnica', 'Gluteus', 'Ramena'],
    secondaryMuscles: ['Gornja leđa', 'Kukovi'],
    activityType: 'skill',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '6-8 po strani',
    laterality: 'unilateral',
    regressions: ['back_thoracic_open_book'],
    progressions: ['af_scorpion_reach'],
  }),

  af_side_kick_through: meta('af_side_kick_through', {
    canonicalFamily: 'side_kick_through',
    primaryCategory: 'movement_skills',
    secondaryCategories: [
      { category: 'anti_rotation', weight: 0.5 },
      { category: 'shoulder_stability', weight: 0.4 },
      { category: 'hip_mobility', weight: 0.35 },
    ],
    developmentDomains: ['movement_skills', 'spine_thoracic_resilience'],
    movementPattern: 'movement_skill',
    primaryMuscles: ['Kosi trbušni mišići', 'Ramena', 'Kukovi'],
    secondaryMuscles: ['Gornja leđa', 'Kvadriceps'],
    activityType: 'skill',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '8-10 po strani',
    laterality: 'unilateral',
    regressions: ['af_beast_hold'],
    progressions: ['af_scorpion_reach'],
  }),

  af_scorpion_reach: meta('af_scorpion_reach', {
    canonicalFamily: 'scorpion_reach',
    primaryCategory: 'hip_mobility',
    secondaryCategories: [
      { category: 'movement_skills', weight: 0.65 },
      { category: 'spine_thoracic_mobility', weight: 0.45 },
    ],
    developmentDomains: ['hip_mobility_resilience', 'movement_skills', 'spine_thoracic_resilience'],
    movementPattern: 'hip_mobility',
    primaryMuscles: ['Pregibači kuka', 'SI zglob', 'Torakalna kralježnica'],
    secondaryMuscles: ['Latissimus', 'Ramena'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '5-7 po strani',
    laterality: 'unilateral',
    regressions: ['hip_cars_controlled'],
    progressions: ['af_beast_wave'],
  }),

  af_beast_wave: meta('af_beast_wave', {
    canonicalFamily: 'beast_wave',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [
      { category: 'movement_skills', weight: 0.6 },
      { category: 'anti_extension', weight: 0.3 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'movement_skills'],
    movementPattern: 'spine_thoracic_mobility',
    primaryMuscles: ['Cijela kralježnica', 'Duboki trup'],
    secondaryMuscles: ['Ramena', 'Kukovi'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '6-8 sporih valova',
    regressions: ['cat_cow_segmental'],
    progressions: ['back_jefferson_curl'],
  }),

  // =========================================================================
  // 12. WALKING CHALLENGE
  // =========================================================================
  walk_morning: meta('walk_morning', {
    canonicalFamily: 'walking_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Listovi', 'Gluteus', 'Stopala'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '3.500-4.500 koraka',
    regressions: ['walk_micro_5min'],
    progressions: ['run_main_distance'],
    specialNotes: 'Hodanje doprinosi kondiciji i dekompresiji kralježnice, ali se NE računa kao trening snage nogu.',
  }),

  walk_afternoon: meta('walk_afternoon', {
    canonicalFamily: 'walking_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Listovi', 'Kukovi'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '3.500-4.500 koraka',
    regressions: ['walk_micro_5min'],
    progressions: ['run_main_distance'],
    specialNotes: 'Hodanje doprinosi kondiciji, ne snazi nogu.',
  }),

  walk_evening: meta('walk_evening', {
    canonicalFamily: 'walking_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Listovi'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '2.000 koraka',
    regressions: ['rec_stroll'],
    progressions: ['walk_morning'],
  }),

  walk_micro_5min: meta('walk_micro_5min', {
    canonicalFamily: 'walking_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Listovi'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '1.000 koraka (~8 min)',
    regressions: ['rec_stroll'],
    progressions: ['walk_morning'],
  }),

  // =========================================================================
  // 13. CORE CHALLENGE
  // =========================================================================
  core_deadbug_accumulator: meta('core_deadbug_accumulator', {
    canonicalFamily: 'dead_bug',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'anti_rotation', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis', 'Duboki trbušni mišići'],
    secondaryMuscles: ['Prsa (izometrija bloka)', 'Zdjelica'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat', 'yoga_blocks'],
    difficultyLevel: 'intermediate',
    recommendedSets: '5',
    recommendedRepsOrDuration: '100 ukupno kroz dan',
    regressions: ['core_deadbug_micro', 'back_dead_bug'],
    progressions: ['tabata_yoga_block_hollow'],
    specialNotes: 'Doprinosi kontroli trupa; nije mobilnost kukova.',
  }),

  core_deadbug_micro: meta('core_deadbug_micro', {
    canonicalFamily: 'dead_bug',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'anti_rotation', weight: 0.3 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis'],
    secondaryMuscles: ['Duboki trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat', 'yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '3x12 (36 ukupno)',
    regressions: ['back_dead_bug'],
    progressions: ['core_deadbug_accumulator'],
  }),

  core_wall_angels_pair: meta('core_wall_angels_pair', {
    canonicalFamily: 'wall_angels',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'spine_thoracic_mobility', weight: 0.55 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Donji trapez'],
    secondaryMuscles: ['Torakalna kralježnica', 'Vanjski rotatori ramena'],
    activityType: 'mobility',
    pullClassification: 'scapular_control',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '4',
    recommendedRepsOrDuration: '4x10 (40 ukupno)',
    regressions: ['core_wall_angels_micro'],
    progressions: ['band_pull_apart', 'band_overhead_pull_apart'],
    specialNotes: 'Kontrola lopatica i torakalna mobilnost; NIJE ekvivalent povlačenju snage.',
    isResilienceSupport: true,
  }),

  core_wall_angels_micro: meta('core_wall_angels_micro', {
    canonicalFamily: 'wall_angels',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'spine_thoracic_mobility', weight: 0.55 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Donji trapez'],
    secondaryMuscles: ['Torakalna kralježnica'],
    activityType: 'mobility',
    pullClassification: 'scapular_control',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '2x10',
    regressions: [],
    progressions: ['core_wall_angels_pair'],
    isResilienceSupport: true,
  }),

  // =========================================================================
  // 14. RUNNING
  // =========================================================================
  run_warmup_mobility: meta('run_warmup_mobility', {
    canonicalFamily: 'running_warmup',
    primaryCategory: 'tibialis',
    secondaryCategories: [
      { category: 'hip_mobility', weight: 0.5 },
      { category: 'foot_strength', weight: 0.5 },
    ],
    developmentDomains: ['hip_mobility_resilience'],
    movementPattern: 'lower_leg_foot',
    primaryMuscles: ['Tibialis anterior', 'Gležnjevi', 'Kukovi'],
    secondaryMuscles: ['Listovi', 'Stopala'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '5 minuta',
    regressions: ['back_tibialis_raise'],
    progressions: ['hip_cars_controlled'],
    isResilienceSupport: true,
  }),

  run_main_distance: meta('run_main_distance', {
    canonicalFamily: 'running_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [
      { category: 'calves', weight: 0.2 },
      { category: 'foot_strength', weight: 0.15 },
    ],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Listovi', 'Kvadriceps', 'Gluteus'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'intermediate',
    recommendedSets: '1',
    recommendedRepsOrDuration: '1.0-5.0 km konverzacijski tempo',
    regressions: ['run_micro_600m', 'walk_morning'],
    progressions: ['run_intervals_controlled'],
    limitations: ['Pratiti reakciju stopala, Ahilove tetive i desnog kuka 24-72h nakon povećanja distance.'],
  }),

  run_micro_600m: meta('run_micro_600m', {
    canonicalFamily: 'running_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [{ category: 'tibialis', weight: 0.2 }],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Tibialis anterior', 'Listovi'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1',
    recommendedRepsOrDuration: '7 min (~600 m)',
    regressions: ['walk_micro_5min'],
    progressions: ['run_main_distance'],
  }),

  // =========================================================================
  // 15. PUSHUP CHALLENGE
  // =========================================================================
  chal_pushups: meta('chal_pushups', {
    canonicalFamily: 'pushup_horizontal',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [
      { category: 'elbow_extension', weight: 0.5 },
      { category: 'anti_extension', weight: 0.2 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsni mišići', 'Triceps', 'Prednje rame'],
    secondaryMuscles: ['Trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['mini_parallettes'],
    optionalEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: 'Više serija kroz dan',
    recommendedRepsOrDuration: '100+ ukupno',
    regressions: ['chal_pushups_micro', 'incline_pushup'],
    progressions: ['upper_deep_pushups_handles'],
    specialNotes: 'Visoki volumen potiska — uvijek pratiti balansom povlačenja i lopatica.',
  }),

  chal_pushups_micro: meta('chal_pushups_micro', {
    canonicalFamily: 'pushup_horizontal',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [{ category: 'elbow_extension', weight: 0.45 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsa', 'Triceps'],
    secondaryMuscles: ['Trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['mini_parallettes'],
    optionalEquipment: ['chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '2x10-12',
    regressions: ['incline_pushup'],
    progressions: ['chal_pushups'],
  }),

  chal_scapular_balance: meta('chal_scapular_balance', {
    canonicalFamily: 'prone_scapular_raises',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Srednji trapez', 'Stražnje rame'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '5',
    recommendedRepsOrDuration: '5x10 (50 ukupno)',
    regressions: ['chal_scapular_micro'],
    progressions: ['band_pull_apart', 'band_seated_row'],
    specialNotes: 'Protuteža sklekovima za zdravlje lopatica; nije zamjena za povlačenje snage.',
    isResilienceSupport: true,
  }),

  chal_scapular_micro: meta('chal_scapular_micro', {
    canonicalFamily: 'prone_scapular_raises',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.2 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Srednji trapez'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '2x10',
    regressions: [],
    progressions: ['chal_scapular_balance'],
    isResilienceSupport: true,
  }),

  // =========================================================================
  // 16. STANDARDIZED ALTERNATIVES + LIGHT OPEN BAND EXERCISES (ANCHOR-AUDITED)
  // =========================================================================
  band_seated_row: meta('band_seated_row', {
    canonicalFamily: 'band_row',
    primaryCategory: 'horizontal_pull',
    secondaryCategories: [
      { category: 'shoulder_stability', weight: 0.5 },
      { category: 'elbow_flexion', weight: 0.4 },
    ],
    developmentDomains: ['strength_muscular', 'spine_thoracic_resilience'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez'],
    secondaryMuscles: ['Biceps', 'Stražnje rame', 'Podlaktice'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['light_open_band'],
    optionalEquipment: ['yoga_mat'],
    requiresAnchor: false,
    difficultyLevel: 'beginner',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '15-20 sporih ponavljanja (2s pauza na kraju)',
    regressions: ['band_pull_apart', 'iso_towel_row_upper_back'],
    progressions: ['equip_heavy_band_row', 'equip_pullup_bar_inverted_row'],
    specialNotes:
      'Izvedivo bez vanjskog sidrišta: u sjedu prebaci sredinu otvorene trake preko sredine stopala (svod stopala / tenisice) i povlači laktove uz rebra. Broji se kao pravo horizontalno povlačenje snage.',
    limitations: [
      'Držati stopala u dorzifleksiji (prsti prema sebi) ili u tenisicama i namotati traku preko sredine stopala da ne sklizne.',
      'Lagana otvorena traka ima gornju granicu otpora — za jaču progresiju snage povlačenja koristi kraći hvat, spor tempo i pauzu u kontrakciji ili jaču opremu u budućnosti.',
    ],
  }),

  band_pull_apart: meta('band_pull_apart', {
    canonicalFamily: 'band_pull_apart',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Stražnje rame', 'Romboidi', 'Srednji i donji trapez'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['light_open_band'],
    requiresAnchor: false,
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '15-20 kontroliranih ponavljanja',
    regressions: ['core_wall_angels_pair'],
    progressions: ['band_seated_row'],
    specialNotes:
      'Potpuno sigurno bez sidrišta (drži se izravno u obje ruke ispred prsa). Primarno kontrola lopatica i stražnje rame — ne broji se kao puna snaga povlačenja.',
    isResilienceSupport: true,
  }),

  band_face_pull: meta('band_face_pull', {
    canonicalFamily: 'band_face_pull',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [
      { category: 'horizontal_pull', weight: 0.35 },
      { category: 'elbow_flexion', weight: 0.2 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Stražnje rame', 'Vanjski rotatori ramena', 'Srednji trapez'],
    secondaryMuscles: ['Romboidi', 'Biceps'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['light_open_band', 'band_anchor'],
    requiresAnchor: true,
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '15-18 ponavljanja',
    regressions: ['band_pull_apart', 'back_trap_raise'],
    progressions: ['band_seated_row'],
    specialNotes:
      'ZAHTIJEVA SIGURNO SIDRIŠTE (door anchor / stabilni stup) u visini prsa/lica. Bez sidrišta se ne preporučuje; sigurna alternativa bez sidrišta je Band Pull-Apart. Broji se kao kontrola lopatica i vanjska rotacija.',
    limitations: [
      'Zahtijeva fiksno, provjereno sidrište (door anchor ili stabilni stup) — nikada ne kačiti na nesigurne kvake zbog rizika proklizavanja trake prema licu.',
    ],
    isResilienceSupport: true,
  }),

  band_overhead_pull_apart: meta('band_overhead_pull_apart', {
    canonicalFamily: 'band_overhead_pull_apart',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [
      { category: 'vertical_pull', weight: 0.45 },
      { category: 'spine_thoracic_mobility', weight: 0.25 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Donji trapez', 'Stražnje rame', 'Romboidi'],
    secondaryMuscles: ['Latissimus dorsi', 'Torakalni ekstenzori'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['light_open_band'],
    requiresAnchor: false,
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '12-16 sporih ponavljanja (spuštanje trake prema prsima)',
    regressions: ['core_wall_angels_pair', 'band_pull_apart'],
    progressions: ['equip_pullup_bar_pullup'],
    specialNotes:
      'Izvedivo bez sidrišta (otvorena traka se drži u obje ruke iznad glave). Budući da bez gornjeg sidrišta nema pravog vertikalnog otpora prema gore, ova vježba pripada kontroli lopatica (scapular_control), a NE punoj snazi vertikalnog povlačenja.',
    limitations: [
      'Bez gornjeg sidrišta ili šipke za zgibove služi za aktivaciju donjeg trapeza i položaj lopatica, ne kao puna zamjena za vertikalno povlačenje snage.',
    ],
    isResilienceSupport: true,
  }),

  band_biceps_curl: meta('band_biceps_curl', {
    canonicalFamily: 'band_biceps_curl',
    primaryCategory: 'elbow_flexion',
    secondaryCategories: [],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'elbow_flexion',
    primaryMuscles: ['Biceps brachii', 'Brachialis'],
    secondaryMuscles: ['Podlaktice'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['light_open_band'],
    requiresAnchor: false,
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '15-20 sporih ponavljanja (3s spuštanje)',
    regressions: ['upper_towel_biceps_curl'],
    progressions: ['equip_db_one_arm_row'],
    specialNotes:
      'Izvedivo bez vanjskog sidrišta: stani punim stopalima čvrsto na sredinu otvorene trake na podlozi/podu i pregibaj podlaktice. Broji se kao izolacija pregiba lakta (elbow_flexion), ne kao povlačenje leđa.',
  }),

  // =========================================================================
  // 17. ADDITIONAL RESILIENCE & MOBILITY CATALOG EXERCISES (READY FOR PHASE 2/3)
  // =========================================================================
  hip_cars_controlled: meta('hip_cars_controlled', {
    canonicalFamily: 'hip_cars',
    primaryCategory: 'hip_mobility',
    secondaryCategories: [{ category: 'gluteus', weight: 0.2 }],
    developmentDomains: ['hip_mobility_resilience'],
    movementPattern: 'hip_mobility',
    primaryMuscles: ['Kapsula kuka', 'Rotatori kuka', 'Gluteus medius'],
    secondaryMuscles: ['Pregibači kuka'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '4-5 ultra-sporih krugova po kuku',
    laterality: 'unilateral',
    regressions: ['adductor_rockbacks'],
    progressions: ['af_scorpion_reach'],
    limitations: ['Na desnom kuku ostati u bezbolnom opsegu bez forsiranja unutarnje rotacije.'],
    isResilienceSupport: true,
  }),

  adductor_rockbacks: meta('adductor_rockbacks', {
    canonicalFamily: 'adductor_rockbacks',
    primaryCategory: 'hip_mobility',
    secondaryCategories: [{ category: 'spine_thoracic_mobility', weight: 0.25 }],
    developmentDomains: ['hip_mobility_resilience'],
    movementPattern: 'hip_mobility',
    primaryMuscles: ['Aduktori (unutarnja strana bedra)', 'Kukovi'],
    secondaryMuscles: ['Zdjelica'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '8-10 po strani',
    laterality: 'unilateral',
    regressions: [],
    progressions: ['hip_cars_controlled'],
    isResilienceSupport: true,
  }),

  bent_knee_soleus_raise: meta('bent_knee_soleus_raise', {
    canonicalFamily: 'soleus_raise',
    primaryCategory: 'calves',
    secondaryCategories: [{ category: 'foot_strength', weight: 0.55 }],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'lower_leg_foot',
    primaryMuscles: ['Soleus'],
    secondaryMuscles: ['Ahilova tetiva', 'Svod stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    optionalEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '15-20 sporih ponavljanja',
    regressions: ['back_deep_calf_raise'],
    progressions: ['legs_calf_tibialis_superset'],
    isResilienceSupport: true,
  }),

  hamstring_walkouts: meta('hamstring_walkouts', {
    canonicalFamily: 'hamstring_walkouts',
    primaryCategory: 'hamstrings',
    secondaryCategories: [
      { category: 'hip_dominant', weight: 0.65 },
      { category: 'gluteus', weight: 0.45 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'hamstring_work',
    primaryMuscles: ['Zadnja loža (hamstrings)'],
    secondaryMuscles: ['Gluteus maximus', 'Duboki trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '6-8 kontroliranih iskoraka petama',
    regressions: ['back_glute_bridge'],
    progressions: ['legs_marching_glute_bridge'],
  }),

  short_foot_arch_control: meta('short_foot_arch_control', {
    canonicalFamily: 'foot_strength',
    primaryCategory: 'foot_strength',
    secondaryCategories: [{ category: 'tibialis', weight: 0.3 }],
    developmentDomains: ['hip_mobility_resilience'],
    movementPattern: 'lower_leg_foot',
    primaryMuscles: ['Intrinzični mišići stopala', 'Svod stopala'],
    secondaryMuscles: ['Tibialis posterior', 'Gležanj'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '8-10x 5s aktivacije po stopalu',
    laterality: 'unilateral',
    regressions: [],
    progressions: ['back_tibialis_raise'],
    isResilienceSupport: true,
  }),

  // =========================================================================
  // 17B. TATAFIT 2.0 PHASE 3 – OWNED-EQUIPMENT GAP-FILLERS (ZERO ANCHOR / ZERO UNAVAILABLE GEAR)
  // =========================================================================
  band_split_stance_row: meta('band_split_stance_row', {
    canonicalFamily: 'band_row',
    primaryCategory: 'horizontal_pull',
    secondaryCategories: [
      { category: 'elbow_flexion', weight: 0.45 },
      { category: 'shoulder_stability', weight: 0.4 },
      { category: 'anti_rotation', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular', 'spine_thoracic_resilience'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez'],
    secondaryMuscles: ['Biceps', 'Stražnje rame', 'Duboki trup'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['light_open_band', 'chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '12-15 po ruci (2s pauza u vrhu)',
    laterality: 'unilateral',
    regressions: ['band_seated_row'],
    progressions: ['band_hinge_row', 'equip_heavy_band_row', 'equip_pullup_bar_inverted_row'],
    specialNotes:
      'STVARNO HORIZONTALNO POVLAČENJE bez vanjskog sidrišta: traka je sigurno učvršćena ispod vlastitog prednjeg stopala, a druga ruka oslonjena na kauč/stolicu radi zaštite lumbalne kralježnice.',
    requiresAnchor: false,
  }),

  band_hinge_row: meta('band_hinge_row', {
    canonicalFamily: 'band_row',
    primaryCategory: 'horizontal_pull',
    secondaryCategories: [
      { category: 'elbow_flexion', weight: 0.4 },
      { category: 'shoulder_stability', weight: 0.45 },
      { category: 'hip_dominant', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular', 'spine_thoracic_resilience'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez'],
    secondaryMuscles: ['Biceps', 'Stražnje rame', 'Erektori kralježnice'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['light_open_band'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '14-16 sporih ponavljanja (2s stisak)',
    regressions: ['band_seated_row', 'band_split_stance_row'],
    progressions: ['equip_heavy_band_row', 'equip_pullup_bar_inverted_row'],
    specialNotes:
      'Bilateralno koncentrično veslanje u blagom hip-hinge položaju s otvorenom trakom ispod oba stopala (bez vanjskog sidrišta). Skrati hvat bliže stopalima za veći otpor.',
    limitations: ['Držati neutralnu kralježnicu; ako osjetiš zamor u donjim leđima, prijeđi na band_seated_row ili band_split_stance_row s osloncem na kauč.'],
    requiresAnchor: false,
  }),

  hip_hinge_b_stance_rdl: meta('hip_hinge_b_stance_rdl', {
    canonicalFamily: 'hip_hinge_rdl',
    primaryCategory: 'hip_dominant',
    secondaryCategories: [
      { category: 'hamstrings', weight: 0.75 },
      { category: 'gluteus', weight: 0.65 },
      { category: 'unilateral_lower_body', weight: 0.55 },
    ],
    developmentDomains: ['strength_muscular', 'hip_mobility_resilience'],
    movementPattern: 'hip_dominant',
    primaryMuscles: ['Zadnja loža (hamstrings)', 'Gluteus maximus'],
    secondaryMuscles: ['Gluteus medius', 'Erektori kralježnice', 'Stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['light_open_band', 'wall'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '8-10 po nozi (tempo 3-1-1)',
    laterality: 'unilateral',
    regressions: ['back_glute_bridge'],
    progressions: ['hamstring_walkouts', 'equip_kb_goblet_squat'],
    specialNotes:
      'Asimetrični B-stance pretklon kukom (80% težine na prednjoj nozi, stražnji prsti lagano za ravnotežu). Otvorena traka ispod prednjeg stopala pojačava otpor bez dodatne opreme.',
    limitations: ['Kretanje isključivo iz zgloba kuka s ravnim leđima; na desnom kuku ostati u potpuno bezbolnom kutu bez rotacije zdjelice.'],
    requiresAnchor: false,
  }),

  hip_90_90_controlled_rotations: meta('hip_90_90_controlled_rotations', {
    canonicalFamily: 'hip_90_90',
    primaryCategory: 'hip_mobility',
    secondaryCategories: [{ category: 'gluteus', weight: 0.25 }],
    developmentDomains: ['hip_mobility_resilience'],
    movementPattern: 'hip_mobility',
    primaryMuscles: ['Unutarnji i vanjski rotatori kuka', 'Gluteus medius'],
    secondaryMuscles: ['Aduktori', 'Kapsula kuka'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    optionalEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '6-8 sporih prijelaza po strani',
    laterality: 'unilateral',
    regressions: ['adductor_rockbacks'],
    progressions: ['hip_cars_controlled'],
    specialNotes:
      'Aktivna kontrola unutarnje i vanjske rotacije kuka na strunjači uz opciju oslonca rukama iza leđa ili sjedenja na yoga bloku.',
    limitations: ['Za desni kuk ostati strogo unutar bezbolnog raspona bez forsiranja duboke unutarnje rotacije ili štipanja u preponi.'],
    isResilienceSupport: true,
  }),

  hip_side_lying_glute_med_lift: meta('hip_side_lying_glute_med_lift', {
    canonicalFamily: 'glute_medius_control',
    primaryCategory: 'gluteus',
    secondaryCategories: [
      { category: 'hip_mobility', weight: 0.4 },
      { category: 'lateral_trunk_stability', weight: 0.3 },
    ],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'hip_dominant',
    primaryMuscles: ['Gluteus medius', 'Stabilizatori zdjelice'],
    secondaryMuscles: ['Kosi trbušni mišići'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    optionalEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '12-15 sporih ponavljanja po strani (2s vrh)',
    laterality: 'unilateral',
    regressions: ['back_glute_bridge'],
    progressions: ['legs_marching_glute_bridge'],
    specialNotes:
      'Izolirana kontrola bočne stabilnosti kuka i zdjelice uz neutralan položaj zdjelice (peta blago iza linije kuka, prsti ravno naprijed).',
    isResilienceSupport: true,
  }),

  // =========================================================================
  // 18. FUTURE-EQUIPMENT UNLOCKABLE EXERCISES (FILTERED OUT BY DEFAULT!)
  // =========================================================================
  equip_heavy_band_row: meta('equip_heavy_band_row', {
    canonicalFamily: 'band_row',
    primaryCategory: 'horizontal_pull',
    secondaryCategories: [
      { category: 'elbow_flexion', weight: 0.45 },
      { category: 'shoulder_stability', weight: 0.4 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez'],
    secondaryMuscles: ['Biceps', 'Stražnje rame'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['heavy_band'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '10-15 ponavljanja',
    regressions: ['band_seated_row'],
    progressions: ['equip_pullup_bar_inverted_row'],
  }),

  equip_pullup_bar_inverted_row: meta('equip_pullup_bar_inverted_row', {
    canonicalFamily: 'inverted_row',
    primaryCategory: 'horizontal_pull',
    secondaryCategories: [
      { category: 'elbow_flexion', weight: 0.5 },
      { category: 'shoulder_stability', weight: 0.45 },
      { category: 'anti_extension', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez'],
    secondaryMuscles: ['Biceps', 'Stražnje rame', 'Trup'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['pullup_bar'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '8-12 ponavljanja',
    regressions: ['band_seated_row'],
    progressions: ['equip_pullup_bar_pullup'],
  }),

  equip_pullup_bar_pullup: meta('equip_pullup_bar_pullup', {
    canonicalFamily: 'pullup',
    primaryCategory: 'vertical_pull',
    secondaryCategories: [
      { category: 'elbow_flexion', weight: 0.55 },
      { category: 'shoulder_stability', weight: 0.4 },
      { category: 'anti_extension', weight: 0.25 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'vertical_pull',
    primaryMuscles: ['Latissimus dorsi', 'Teres major', 'Biceps'],
    secondaryMuscles: ['Donji trapez', 'Podlaktice', 'Trup'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['pullup_bar'],
    difficultyLevel: 'advanced',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '4-8 čistih ponavljanja',
    regressions: ['band_overhead_pull_apart', 'equip_pullup_bar_inverted_row'],
    progressions: [],
  }),

  equip_rings_row: meta('equip_rings_row', {
    canonicalFamily: 'inverted_row',
    primaryCategory: 'horizontal_pull',
    secondaryCategories: [
      { category: 'elbow_flexion', weight: 0.5 },
      { category: 'shoulder_stability', weight: 0.5 },
    ],
    developmentDomains: ['strength_muscular', 'movement_skills'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Latissimus dorsi', 'Romboidi', 'Stražnje rame'],
    secondaryMuscles: ['Biceps', 'Trup'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['gymnastic_rings'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '8-12 ponavljanja',
    regressions: ['band_seated_row'],
    progressions: ['equip_pullup_bar_pullup'],
  }),

  equip_kb_goblet_squat: meta('equip_kb_goblet_squat', {
    canonicalFamily: 'goblet_squat',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [
      { category: 'gluteus', weight: 0.55 },
      { category: 'anti_extension', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'knee_dominant',
    primaryMuscles: ['Kvadriceps', 'Gluteus'],
    secondaryMuscles: ['Duboki trup', 'Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['kettlebell'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '8-12 ponavljanja',
    regressions: ['legs_tempo_box_squat'],
    progressions: [],
  }),

  equip_db_one_arm_row: meta('equip_db_one_arm_row', {
    canonicalFamily: 'dumbbell_row',
    primaryCategory: 'horizontal_pull',
    secondaryCategories: [
      { category: 'elbow_flexion', weight: 0.45 },
      { category: 'anti_rotation', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez'],
    secondaryMuscles: ['Biceps', 'Stražnje rame'],
    activityType: 'strength',
    pullClassification: 'pulling_strength',
    requiredEquipment: ['dumbbells'],
    optionalEquipment: ['bench', 'chair_couch'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3-4',
    recommendedRepsOrDuration: '8-12 po ruci',
    laterality: 'unilateral',
    regressions: ['band_seated_row'],
    progressions: ['equip_pullup_bar_pullup'],
  }),

  // =========================================================================
  // 19. CANONICAL ALTERNATIVE FAMILY KEYS (USED BY _alt_ SUFFIX RESOLUTION)
  // =========================================================================
  towel_row: meta('towel_row', {
    canonicalFamily: 'towel_row',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [
      { category: 'horizontal_pull', weight: 0.45 },
      { category: 'elbow_flexion', weight: 0.3 },
    ],
    developmentDomains: ['strength_muscular', 'spine_thoracic_resilience'],
    movementPattern: 'horizontal_pull',
    primaryMuscles: ['Gornja leđa', 'Romboidi', 'Latissimus'],
    secondaryMuscles: ['Stražnje rame', 'Biceps'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['towel'],
    optionalEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35-40s izometrija',
    regressions: ['back_trap_raise'],
    progressions: ['band_seated_row'],
  }),

  elbow_row: meta('elbow_row', {
    canonicalFamily: 'elbow_row',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Srednji trapez', 'Stražnje rame'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35s izometrija',
    regressions: ['core_wall_angels_pair'],
    progressions: ['band_seated_row'],
  }),

  prone_wt: meta('prone_wt', {
    canonicalFamily: 'prone_scapular_raises',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Srednji i donji trapez', 'Romboidi'],
    secondaryMuscles: ['Stražnje rame', 'Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat', 'towel'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '12 ponavljanja',
    regressions: ['core_wall_angels_pair'],
    progressions: ['band_pull_apart'],
  }),

  wall_angels: meta('wall_angels', {
    canonicalFamily: 'wall_angels',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'spine_thoracic_mobility', weight: 0.55 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Donji trapez'],
    secondaryMuscles: ['Torakalna kralježnica'],
    activityType: 'mobility',
    pullClassification: 'scapular_control',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-4',
    recommendedRepsOrDuration: '10 ponavljanja',
    regressions: [],
    progressions: ['band_pull_apart'],
  }),

  wall_overhead: meta('wall_overhead', {
    canonicalFamily: 'wall_overhead_push',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [{ category: 'vertical_push', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Donji trapez', 'Serratus anterior'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'scapular_control',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35s izometrija',
    regressions: ['core_wall_angels_pair'],
    progressions: ['band_overhead_pull_apart'],
  }),

  incline_pushup: meta('incline_pushup', {
    canonicalFamily: 'pushup_horizontal',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [{ category: 'elbow_extension', weight: 0.45 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsa', 'Triceps', 'Prednje rame'],
    secondaryMuscles: ['Trup'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '10-12 ponavljanja',
    regressions: ['iso_yoga_block_chest_crush'],
    progressions: ['upper_deep_pushups_handles'],
  }),

  chest_squeeze: meta('chest_squeeze', {
    canonicalFamily: 'chest_squeeze',
    primaryCategory: 'horizontal_push',
    secondaryCategories: [{ category: 'elbow_extension', weight: 0.25 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'horizontal_push',
    primaryMuscles: ['Prsni mišići', 'Prednje rame'],
    secondaryMuscles: ['Triceps'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35s izometrija',
    regressions: [],
    progressions: ['incline_pushup'],
  }),

  triceps_dips: meta('triceps_dips', {
    canonicalFamily: 'triceps_dips',
    primaryCategory: 'elbow_extension',
    secondaryCategories: [{ category: 'horizontal_push', weight: 0.4 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'elbow_extension',
    primaryMuscles: ['Triceps'],
    secondaryMuscles: ['Prednje rame', 'Prsa'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '10-12 ponavljanja',
    regressions: [],
    progressions: ['upper_triceps_dips_couch'],
  }),

  biceps_towel: meta('biceps_towel', {
    canonicalFamily: 'biceps_towel',
    primaryCategory: 'elbow_flexion',
    secondaryCategories: [{ category: 'horizontal_pull', weight: 0.2 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'elbow_flexion',
    primaryMuscles: ['Biceps', 'Podlaktice'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['towel'],
    optionalEquipment: ['chair_couch'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '10 ponavljanja',
    regressions: ['band_biceps_curl'],
    progressions: ['upper_towel_biceps_curl'],
  }),

  side_bend: meta('side_bend', {
    canonicalFamily: 'side_bend',
    primaryCategory: 'lateral_trunk_stability',
    secondaryCategories: [{ category: 'spine_thoracic_mobility', weight: 0.5 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'core_lateral_stability',
    primaryMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići'],
    secondaryMuscles: ['Torakalna kralježnica'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    optionalEquipment: ['yoga_blocks'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '10 po strani',
    laterality: 'unilateral',
    regressions: [],
    progressions: ['back_side_bend'],
  }),

  bird_dog: meta('bird_dog', {
    canonicalFamily: 'bird_dog',
    primaryCategory: 'anti_rotation',
    secondaryCategories: [
      { category: 'anti_extension', weight: 0.4 },
      { category: 'gluteus', weight: 0.3 },
    ],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'core_anti_rotation',
    primaryMuscles: ['Transversus abdominis', 'Erektori kralježnice', 'Gluteus'],
    secondaryMuscles: ['Stražnje rame'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '8 po strani',
    laterality: 'unilateral',
    regressions: [],
    progressions: ['af_beast_hold'],
  }),

  plank: meta('plank', {
    canonicalFamily: 'forearm_plank',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'shoulder_stability', weight: 0.25 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis', 'Duboki trup'],
    secondaryMuscles: ['Ramena', 'Gluteus'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35-40s',
    regressions: ['back_dead_bug'],
    progressions: ['emom_plank_taps_minute'],
  }),

  side_plank: meta('side_plank', {
    canonicalFamily: 'side_plank',
    primaryCategory: 'lateral_trunk_stability',
    secondaryCategories: [{ category: 'gluteus', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_lateral_stability',
    primaryMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići', 'Gluteus medius'],
    secondaryMuscles: ['Ramena'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2',
    recommendedRepsOrDuration: '30s po strani',
    laterality: 'unilateral',
    regressions: ['side_plank_bent_knee'],
    progressions: ['back_side_plank_knees'],
  }),

  deadbug: meta('deadbug', {
    canonicalFamily: 'dead_bug',
    primaryCategory: 'anti_extension',
    secondaryCategories: [{ category: 'anti_rotation', weight: 0.35 }],
    developmentDomains: ['spine_thoracic_resilience', 'strength_muscular'],
    movementPattern: 'core_anti_extension',
    primaryMuscles: ['Transversus abdominis', 'Duboki trup'],
    secondaryMuscles: ['Zdjelica'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '12 ponavljanja',
    regressions: [],
    progressions: ['core_deadbug_accumulator'],
  }),

  beast_hold: meta('beast_hold', {
    canonicalFamily: 'beast_hold',
    primaryCategory: 'movement_skills',
    secondaryCategories: [
      { category: 'anti_extension', weight: 0.6 },
      { category: 'shoulder_stability', weight: 0.35 },
    ],
    developmentDomains: ['movement_skills', 'spine_thoracic_resilience'],
    movementPattern: 'movement_skill',
    primaryMuscles: ['Transversus abdominis', 'Ramena', 'Kvadriceps'],
    secondaryMuscles: ['Serratus anterior'],
    activityType: 'skill',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35s',
    regressions: ['bird_dog'],
    progressions: ['af_side_kick_through'],
  }),

  glute_bridge: meta('glute_bridge', {
    canonicalFamily: 'glute_bridge',
    primaryCategory: 'gluteus',
    secondaryCategories: [
      { category: 'hip_dominant', weight: 0.6 },
      { category: 'hamstrings', weight: 0.4 },
    ],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'hip_dominant',
    primaryMuscles: ['Gluteus', 'Zadnja loža'],
    secondaryMuscles: ['Zdjelica'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '15 ponavljanja',
    regressions: [],
    progressions: ['legs_marching_glute_bridge'],
  }),

  wall_sit: meta('wall_sit', {
    canonicalFamily: 'wall_sit',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [{ category: 'gluteus', weight: 0.35 }],
    developmentDomains: ['strength_muscular'],
    movementPattern: 'knee_dominant',
    primaryMuscles: ['Kvadriceps'],
    secondaryMuscles: ['Gluteus'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '3',
    recommendedRepsOrDuration: '35-40s',
    regressions: [],
    progressions: ['bench_wall_sit'],
  }),

  tibialis: meta('tibialis', {
    canonicalFamily: 'tibialis_raise',
    primaryCategory: 'tibialis',
    secondaryCategories: [{ category: 'foot_strength', weight: 0.45 }],
    developmentDomains: ['hip_mobility_resilience'],
    movementPattern: 'lower_leg_foot',
    primaryMuscles: ['Tibialis anterior'],
    secondaryMuscles: ['Gležnjevi', 'Kontrola stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '20 ponavljanja',
    regressions: [],
    progressions: ['back_tibialis_raise'],
  }),

  step_up: meta('step_up', {
    canonicalFamily: 'reverse_step_up',
    primaryCategory: 'knee_dominant',
    secondaryCategories: [
      { category: 'unilateral_lower_body', weight: 0.65 },
      { category: 'foot_strength', weight: 0.35 },
    ],
    developmentDomains: ['hip_mobility_resilience', 'strength_muscular'],
    movementPattern: 'unilateral_lower_body',
    primaryMuscles: ['Kvadriceps', 'Koljena'],
    secondaryMuscles: ['Kontrola stopala'],
    activityType: 'strength',
    pullClassification: 'none',
    requiredEquipment: ['yoga_blocks'],
    optionalEquipment: ['wall'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '12 po nozi',
    laterality: 'unilateral',
    regressions: [],
    progressions: ['back_adapted_split_squat'],
  }),

  indoor_march: meta('indoor_march', {
    canonicalFamily: 'walking_aerobic',
    primaryCategory: 'aerobic_conditioning',
    secondaryCategories: [],
    developmentDomains: ['cardiovascular_fitness'],
    movementPattern: 'cardio_aerobic',
    primaryMuscles: ['Kardiovaskularni sustav'],
    secondaryMuscles: ['Listovi', 'Cirkulacija'],
    activityType: 'cardio',
    pullClassification: 'none',
    requiredEquipment: ['bodyweight'],
    difficultyLevel: 'beginner',
    recommendedSets: '1-2',
    recommendedRepsOrDuration: '3 minute',
    regressions: [],
    progressions: ['walk_morning'],
  }),

  open_book: meta('open_book', {
    canonicalFamily: 'open_book',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [{ category: 'shoulder_stability', weight: 0.2 }],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'spine_thoracic_mobility',
    primaryMuscles: ['Torakalna kralježnica', 'Prsni mišići'],
    secondaryMuscles: ['Gornja leđa'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '8 po strani',
    laterality: 'unilateral',
    regressions: ['cat_cow'],
    progressions: ['af_crab_reach'],
  }),

  crab_reach: meta('crab_reach', {
    canonicalFamily: 'crab_reach',
    primaryCategory: 'movement_skills',
    secondaryCategories: [
      { category: 'spine_thoracic_mobility', weight: 0.55 },
      { category: 'gluteus', weight: 0.35 },
    ],
    developmentDomains: ['movement_skills', 'spine_thoracic_resilience'],
    movementPattern: 'movement_skill',
    primaryMuscles: ['Gornja leđa', 'Torakalna kralježnica', 'Gluteus'],
    secondaryMuscles: ['Ramena'],
    activityType: 'skill',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'intermediate',
    recommendedSets: '2-3',
    recommendedRepsOrDuration: '6 po strani',
    laterality: 'unilateral',
    regressions: ['open_book'],
    progressions: ['af_scorpion_reach'],
  }),

  cat_cow: meta('cat_cow', {
    canonicalFamily: 'cat_cow_segmental',
    primaryCategory: 'spine_thoracic_mobility',
    secondaryCategories: [],
    developmentDomains: ['spine_thoracic_resilience'],
    movementPattern: 'spine_thoracic_mobility',
    primaryMuscles: ['Cijela kralježnica', 'Torakalna kralježnica'],
    secondaryMuscles: ['Lumbalni dio'],
    activityType: 'mobility',
    pullClassification: 'none',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '10 ultra-sporih ponavljanja',
    regressions: ['rec_floor_mobility'],
    progressions: ['back_jefferson_curl'],
    specialNotes: 'Sigurna regresija za Jefferson Curl kad postoji jutarnja ukočenost.',
    isResilienceSupport: true,
  }),

  full_bonus: meta('full_bonus', {
    canonicalFamily: 'full_bonus_resilience',
    primaryCategory: 'shoulder_stability',
    secondaryCategories: [
      { category: 'hip_mobility', weight: 0.4 },
      { category: 'foot_strength', weight: 0.4 },
    ],
    developmentDomains: ['spine_thoracic_resilience', 'hip_mobility_resilience'],
    movementPattern: 'scapular_stabilization',
    primaryMuscles: ['Romboidi', 'Gornja leđa', 'Desni kuk', 'Kontrola stopala'],
    secondaryMuscles: ['Srednji trapez'],
    activityType: 'mobility',
    pullClassification: 'scapular_control',
    requiredEquipment: ['yoga_mat'],
    difficultyLevel: 'beginner',
    recommendedSets: '2',
    recommendedRepsOrDuration: '60s po bloku',
    regressions: [],
    progressions: [],
    isResilienceSupport: true,
  }),
};

/**
 * Infers safe standardized metadata for dynamic/AI-generated exercises that are not in the static registry.
 */
function inferFallbackMetadata(exercise: ExerciseItem | string): ExerciseMetadata {
  const id = typeof exercise === 'string' ? exercise : exercise.id;
  const text =
    typeof exercise === 'string'
      ? id.toLowerCase()
      : `${exercise.id} ${exercise.name} ${exercise.croatianName || ''} ${(exercise.targetMuscles || []).join(' ')}`.toLowerCase();

  const makeFallback = (
    primaryCategory: BalanceCategory,
    movementPattern: MovementPattern,
    activityType: ActivityType,
    developmentDomains: DevelopmentDomain[],
    pullClassification: PullClassification = 'none',
    requiredEquipment: EquipmentId[] = ['bodyweight']
  ): ExerciseMetadata => ({
    id,
    canonicalFamily: id,
    primaryCategory,
    secondaryCategories: [],
    developmentDomains,
    movementPattern,
    primaryMuscles: typeof exercise === 'string' ? ['Opće'] : exercise.targetMuscles || ['Opće'],
    secondaryMuscles: [],
    activityType,
    pullClassification,
    requiredEquipment,
    difficultyLevel: 'intermediate',
    recommendedSets: typeof exercise === 'string' ? '3' : String(exercise.sets || 3),
    recommendedRepsOrDuration: typeof exercise === 'string' ? '10-12' : exercise.reps || '10-12',
    regressions: [],
    progressions: [],
  });

  if (text.includes('jefferson')) {
    return { ...EXERCISE_METADATA_REGISTRY.back_jefferson_curl, id };
  }
  if (text.includes('band') && (text.includes('row') || text.includes('veslanj'))) {
    return { ...EXERCISE_METADATA_REGISTRY.band_seated_row, id };
  }
  if (text.includes('face pull') || text.includes('face_pull')) {
    return { ...EXERCISE_METADATA_REGISTRY.band_face_pull, id };
  }
  if (text.includes('overhead') && (text.includes('pull-apart') || text.includes('pull apart') || text.includes('band'))) {
    return { ...EXERCISE_METADATA_REGISTRY.band_overhead_pull_apart, id };
  }
  if (text.includes('pull-apart') || text.includes('pull apart')) {
    return { ...EXERCISE_METADATA_REGISTRY.band_pull_apart, id };
  }
  if (text.includes('y-t-w') || text.includes('ytw') || text.includes('y_t_w') || text.includes('y-w') || text.includes('w-t') || text.includes('cobra') || text.includes('wall angel') || text.includes('lopatic')) {
    return makeFallback('shoulder_stability', 'scapular_stabilization', 'strength', ['spine_thoracic_resilience'], 'scapular_control', ['yoga_mat']);
  }
  if (text.includes('zgib') || text.includes('pull-up') || text.includes('pullup')) {
    return makeFallback('vertical_pull', 'vertical_pull', 'strength', ['strength_muscular'], 'pulling_strength', ['pullup_bar']);
  }
  if (text.includes('veslanj') || text.includes('row')) {
    const isTowel = text.includes('ručnik') || text.includes('towel') || text.includes('izometr');
    return makeFallback(
      isTowel ? 'shoulder_stability' : 'horizontal_pull',
      'horizontal_pull',
      'strength',
      ['strength_muscular'],
      isTowel ? 'scapular_control' : 'pulling_strength',
      isTowel ? ['towel'] : ['light_open_band']
    );
  }
  if (text.includes('pike') || text.includes('ramen')) {
    return makeFallback('vertical_push', 'vertical_push', 'strength', ['strength_muscular']);
  }
  if (text.includes('triceps') || text.includes('propadanj') || text.includes('dip')) {
    return makeFallback('elbow_extension', 'elbow_extension', 'strength', ['strength_muscular'], 'none', ['chair_couch']);
  }
  if (text.includes('biceps') || text.includes('pregib')) {
    return makeFallback('elbow_flexion', 'elbow_flexion', 'strength', ['strength_muscular'], 'none', ['towel']);
  }
  if (text.includes('sklek') || text.includes('pushup') || text.includes('push-up') || text.includes('prsa')) {
    return makeFallback('horizontal_push', 'horizontal_push', 'strength', ['strength_muscular']);
  }
  if (text.includes('split') || text.includes('iskorak') || text.includes('step-up') || text.includes('step up')) {
    return makeFallback('unilateral_lower_body', 'unilateral_lower_body', 'strength', ['strength_muscular', 'hip_mobility_resilience']);
  }
  if (text.includes('čučanj') || text.includes('squat') || text.includes('wall sit')) {
    return makeFallback('knee_dominant', 'knee_dominant', 'strength', ['strength_muscular']);
  }
  if (text.includes('bridge') || text.includes('most') || text.includes('glute')) {
    return makeFallback('gluteus', 'hip_dominant', 'strength', ['strength_muscular', 'hip_mobility_resilience'], 'none', ['yoga_mat']);
  }
  if (text.includes('zadnj') && text.includes('lož') || text.includes('hamstring')) {
    return makeFallback('hamstrings', 'hamstring_work', 'strength', ['strength_muscular', 'hip_mobility_resilience'], 'none', ['yoga_mat']);
  }
  if (text.includes('tibialis')) {
    return makeFallback('tibialis', 'lower_leg_foot', 'strength', ['hip_mobility_resilience'], 'none', ['wall']);
  }
  if (text.includes('list') || text.includes('calf') || text.includes('soleus')) {
    return makeFallback('calves', 'lower_leg_foot', 'strength', ['hip_mobility_resilience']);
  }
  if (text.includes('bočni') || text.includes('side plank') || text.includes('side bend')) {
    return makeFallback('lateral_trunk_stability', 'core_lateral_stability', 'strength', ['spine_thoracic_resilience'], 'none', ['yoga_mat']);
  }
  if (text.includes('bird dog') || text.includes('rotacij') || text.includes('shoulder tap')) {
    return makeFallback('anti_rotation', 'core_anti_rotation', 'strength', ['spine_thoracic_resilience'], 'none', ['yoga_mat']);
  }
  if (text.includes('plank') || text.includes('dead bug') || text.includes('hollow') || text.includes('trup')) {
    return makeFallback('anti_extension', 'core_anti_extension', 'strength', ['spine_thoracic_resilience'], 'none', ['yoga_mat']);
  }
  if (text.includes('trčanj') || text.includes('hod') || text.includes('šetnj') || text.includes('korak') || text.includes('walk') || text.includes('run')) {
    return makeFallback('aerobic_conditioning', 'cardio_aerobic', 'cardio', ['cardiovascular_fitness']);
  }
  if (text.includes('tabata') || text.includes('shadow') || text.includes('kardio') || text.includes('planinar')) {
    return makeFallback('conditioning_intervals', 'cardio_intervals', 'cardio', ['cardiovascular_fitness']);
  }
  if (text.includes('kuk') || text.includes('hip')) {
    return makeFallback('hip_mobility', 'hip_mobility', 'mobility', ['hip_mobility_resilience'], 'none', ['yoga_mat']);
  }
  if (text.includes('torakal') || text.includes('open book') || text.includes('mačka') || text.includes('kralježnic')) {
    return makeFallback('spine_thoracic_mobility', 'spine_thoracic_mobility', 'mobility', ['spine_thoracic_resilience'], 'none', ['yoga_mat']);
  }

  return makeFallback('movement_skills', 'movement_skill', 'skill', ['movement_skills']);
}

/**
 * Resolves verified ExerciseMetadata for any exercise object or ID (including `_alt_*`, `_replaced_*`,
 * `full_bonus_*`, legacy seed IDs, and AI-generated exercises).
 */
export function getExerciseMetadata(exerciseOrId: ExerciseItem | string): ExerciseMetadata {
  if (typeof exerciseOrId !== 'string' && exerciseOrId.metadata) {
    return exerciseOrId.metadata;
  }

  const rawId = typeof exerciseOrId === 'string' ? exerciseOrId : exerciseOrId.id;

  // 1. Direct exact ID lookup
  if (EXERCISE_METADATA_REGISTRY[rawId]) {
    return EXERCISE_METADATA_REGISTRY[rawId];
  }

  // 2. Full Bonus dynamic date IDs (`full_bonus_YYYY-MM-DD`)
  if (rawId.startsWith('full_bonus_')) {
    return { ...EXERCISE_METADATA_REGISTRY.full_bonus, id: rawId };
  }

  // 3. Built-in alternative suffix IDs (`<orig>_alt_<familyKey>`)
  const altIdx = rawId.indexOf('_alt_');
  if (altIdx !== -1) {
    const suffixKey = rawId.slice(altIdx + '_alt_'.length);
    if (EXERCISE_METADATA_REGISTRY[suffixKey]) {
      return { ...EXERCISE_METADATA_REGISTRY[suffixKey], id: rawId };
    }
  }

  // 4. Legacy/AI replaced suffix (`<orig>_replaced_plank` etc.)
  const repIdx = rawId.indexOf('_replaced_');
  if (repIdx !== -1) {
    const suffixKey = rawId.slice(repIdx + '_replaced_'.length);
    if (EXERCISE_METADATA_REGISTRY[suffixKey]) {
      return { ...EXERCISE_METADATA_REGISTRY[suffixKey], id: rawId };
    }
  }

  // 5. Safe inferred metadata for custom AI exercises or unknown legacy IDs
  return inferFallbackMetadata(exerciseOrId);
}

/**
 * Attaches standardized Phase 1 metadata to an ExerciseItem without mutating the original object.
 */
export function enrichExerciseWithMetadata(exercise: ExerciseItem): ExerciseItem {
  if (exercise.metadata && exercise.metadata.id === exercise.id) {
    return exercise;
  }
  return {
    ...exercise,
    metadata: getExerciseMetadata(exercise),
  };
}

/**
 * Enriches all exercises, sections, and microExercises inside a DailyWorkout with verified metadata.
 */
export function enrichWorkoutWithMetadata(workout: DailyWorkout): DailyWorkout {
  return {
    ...workout,
    exercises: workout.exercises.map(enrichExerciseWithMetadata),
    microExercises: workout.microExercises?.map(enrichExerciseWithMetadata),
    sections: workout.sections?.map(sec => ({
      ...sec,
      exercises: sec.exercises.map(enrichExerciseWithMetadata),
    })),
  };
}

/**
 * Checks whether an exercise (or its metadata) can be performed with the user's current equipment inventory.
 * Household basics (`bodyweight`, `wall`, `towel`, `chair_couch`) are always considered available.
 */
export function isExerciseCompatibleWithEquipment(
  exerciseOrMeta: ExerciseItem | ExerciseMetadata | string,
  ownedEquipment?: EquipmentId[] | null
): boolean {
  const effectiveSet = getEffectiveEquipmentSet(ownedEquipment);
  const metaObj =
    typeof exerciseOrMeta === 'string'
      ? getExerciseMetadata(exerciseOrMeta)
      : 'requiredEquipment' in exerciseOrMeta
      ? exerciseOrMeta
      : getExerciseMetadata(exerciseOrMeta);

  if (metaObj.requiresAnchor && !effectiveSet.has('band_anchor')) {
    return false;
  }

  return metaObj.requiredEquipment.every(eq => effectiveSet.has(eq));
}

/**
 * Filters a list of exercises to only those executable with the user's active equipment inventory.
 */
export function filterExercisesByEquipment<T extends ExerciseItem | ExerciseMetadata>(
  items: T[],
  ownedEquipment?: EquipmentId[] | null
): T[] {
  return items.filter(item => isExerciseCompatibleWithEquipment(item, ownedEquipment));
}

/**
 * Returns all standardized ExerciseMetadata entries compatible with the user's active equipment inventory.
 */
export function getAvailableCatalogMetadata(
  ownedEquipment?: EquipmentId[] | null
): ExerciseMetadata[] {
  return Object.values(EXERCISE_METADATA_REGISTRY).filter(m =>
    isExerciseCompatibleWithEquipment(m, ownedEquipment)
  );
}

/**
 * Explicit guard distinguishing true Pulling Strength from Scapular Control / Back Endurance.
 */
export function isPullingStrengthExercise(exerciseOrId: ExerciseItem | ExerciseMetadata | string): boolean {
  const m =
    typeof exerciseOrId === 'string'
      ? getExerciseMetadata(exerciseOrId)
      : 'pullClassification' in exerciseOrId
      ? exerciseOrId
      : getExerciseMetadata(exerciseOrId);
  return m.pullClassification === 'pulling_strength';
}

export function isScapularControlExercise(exerciseOrId: ExerciseItem | ExerciseMetadata | string): boolean {
  const m =
    typeof exerciseOrId === 'string'
      ? getExerciseMetadata(exerciseOrId)
      : 'pullClassification' in exerciseOrId
      ? exerciseOrId
      : getExerciseMetadata(exerciseOrId);
  return m.pullClassification === 'scapular_control';
}

/**
 * Formats a concise Croatian summary of user's active equipment inventory (for AI Coach & UI).
 */
export function formatEquipmentSummaryCroatian(ownedEquipment?: EquipmentId[] | null): string {
  const ownedSet = new Set(normalizeUserEquipmentInventory(ownedEquipment));
  const labels = EQUIPMENT_CATALOG.filter(item => ownedSet.has(item.id)).map(
    item => item.croatianName
  );
  if (labels.length === 0) {
    return 'Samo vlastita težina (bodyweight), ručnik, zid i kauč/stolica.';
  }
  return `${labels.join(', ')} (+ osnovne kućne površine: zid, ručnik, kauč/stolica).`;
}

export interface ExerciseDatabaseAuditReport {
  totalWorkoutTemplates: number;
  totalExerciseInstances: number;
  uniqueExerciseIds: number;
  missingRegistryIds: string[];
  duplicateIdsWithinWorkouts: Array<{ workoutId: string; duplicateId: string }>;
  scapularControlCount: number;
  pullingStrengthCount: number;
  hasJeffersonCurlWithConservativeFlag: boolean;
  incompatibleWithDefaultEquipmentIds: string[];
}

/**
 * Runs a structural Phase 1 integrity audit over a workout database.
 */
export function auditExerciseDatabase(
  workouts: DailyWorkout[],
  ownedEquipment: EquipmentId[] = DEFAULT_USER_EQUIPMENT
): ExerciseDatabaseAuditReport {
  const uniqueIds = new Set<string>();
  const missingRegistryIds: string[] = [];
  const duplicateIdsWithinWorkouts: Array<{ workoutId: string; duplicateId: string }> = [];
  const incompatibleWithDefaultEquipmentIds: string[] = [];
  let totalExerciseInstances = 0;

  const auditExercise = (ex: ExerciseItem) => {
    totalExerciseInstances += 1;
    uniqueIds.add(ex.id);
    if (!EXERCISE_METADATA_REGISTRY[ex.id]) missingRegistryIds.push(ex.id);
    if (!isExerciseCompatibleWithEquipment(ex, ownedEquipment)) incompatibleWithDefaultEquipmentIds.push(ex.id);
  };

  for (const workout of workouts) {
    const seenMainIds = new Set<string>();
    for (const ex of workout.exercises || []) {
      if (seenMainIds.has(ex.id)) duplicateIdsWithinWorkouts.push({ workoutId: workout.id, duplicateId: ex.id });
      seenMainIds.add(ex.id);
      auditExercise(ex);
    }
    for (const section of workout.sections || []) {
      for (const ex of section.exercises || []) auditExercise(ex);
    }
    const seenMicroIds = new Set<string>();
    for (const ex of workout.microExercises || []) {
      if (seenMicroIds.has(ex.id)) duplicateIdsWithinWorkouts.push({ workoutId: workout.id, duplicateId: ex.id });
      seenMicroIds.add(ex.id);
      auditExercise(ex);
    }
  }

  const allMeta = Object.values(EXERCISE_METADATA_REGISTRY);
  const scapularControlCount = allMeta.filter(m => m.pullClassification === 'scapular_control').length;
  const pullingStrengthCount = allMeta.filter(m => m.pullClassification === 'pulling_strength').length;
  const jeff = EXERCISE_METADATA_REGISTRY.back_jefferson_curl;
  const hasJeffersonCurlWithConservativeFlag = Boolean(jeff && jeff.conservativeProgression === true);

  return {
    totalWorkoutTemplates: workouts.length,
    totalExerciseInstances,
    uniqueExerciseIds: uniqueIds.size,
    missingRegistryIds: Array.from(new Set(missingRegistryIds)),
    duplicateIdsWithinWorkouts,
    scapularControlCount,
    pullingStrengthCount,
    hasJeffersonCurlWithConservativeFlag,
    incompatibleWithDefaultEquipmentIds: Array.from(new Set(incompatibleWithDefaultEquipmentIds)),
  };
}
