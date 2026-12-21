export type WorkoutType =
  | 'calisthenics'
  | 'challenge'
  | 'running'
  | 'back_bulletproof'        // Spine & Hip Resilience
  | 'bjj_flow'
  | 'emom'
  | 'pyramid'
  | 'animal_flow'
  | 'tabata'
  | 'isometrics'
  | 'shadow_boxing'
  | 'walking_challenge'
  | 'recovery_choice'
  | 'core_challenge'
  | 'squat_challenge'
  | 'benchmark'               // Mjesečni Test Izdržljivosti (samo u Zelenoj zoni)
  // TataFit 2.0 Phase 3: Reconstructed Rolling Strength Program (A/B/C/D) & Split Mobility Pillars
  | 'strength_a'              // Trening A – Lower Body & Posterior Chain
  | 'strength_b'              // Trening B – Upper Body & Back Balance
  | 'strength_c'              // Trening C – Full Body & Movement
  | 'strength_d'              // Trening D – Optional Specialization
  | 'hip_mobility'            // Hip Mobility & Resilience (odvojeni program)
  | 'spine_thoracic';         // Spine & Thoracic Resilience (odvojeni program)

export type MuscleGroupKey =
  | 'chest'
  | 'shoulders'
  | 'arms'
  | 'upper_back'
  | 'lower_back'
  | 'core'
  | 'quads'
  | 'glutes_hams'
  | 'cardio'
  | 'mobility';

export type ActivityType = 'strength' | 'mobility' | 'cardio' | 'skill' | 'recovery';

export type DifficultyLevel = 'beginner' | 'intermediate' | 'advanced';

export type PullClassification = 'none' | 'scapular_control' | 'pulling_strength';

export type EquipmentId =
  | 'bodyweight'
  | 'yoga_mat'
  | 'yoga_blocks'
  | 'mini_parallettes'
  | 'light_open_band'
  | 'towel'
  | 'wall'
  | 'chair_couch'
  | 'heavy_band'
  | 'closed_loop_band'
  | 'kettlebell'
  | 'dumbbells'
  | 'pullup_bar'
  | 'bench'
  | 'gymnastic_rings'
  | 'band_anchor';

export type BalanceCategory =
  | 'horizontal_push'
  | 'vertical_push'
  | 'horizontal_pull'
  | 'vertical_pull'
  | 'shoulder_stability'
  | 'elbow_flexion'
  | 'elbow_extension'
  | 'knee_dominant'
  | 'hip_dominant'
  | 'unilateral_lower_body'
  | 'gluteus'
  | 'hamstrings'
  | 'calves'
  | 'tibialis'
  | 'foot_strength'
  | 'anti_extension'
  | 'anti_rotation'
  | 'lateral_trunk_stability'
  | 'hip_mobility'
  | 'spine_thoracic_mobility'
  | 'aerobic_conditioning'
  | 'conditioning_intervals'
  | 'movement_skills';

export type MovementPattern =
  | 'horizontal_push'
  | 'vertical_push'
  | 'horizontal_pull'
  | 'vertical_pull'
  | 'scapular_stabilization'
  | 'elbow_flexion'
  | 'elbow_extension'
  | 'knee_dominant'
  | 'hip_dominant'
  | 'unilateral_lower_body'
  | 'hamstring_work'
  | 'lower_leg_foot'
  | 'core_anti_extension'
  | 'core_anti_rotation'
  | 'core_lateral_stability'
  | 'hip_mobility'
  | 'spine_thoracic_mobility'
  | 'cardio_aerobic'
  | 'cardio_intervals'
  | 'movement_skill'
  | 'recovery_decompression';

export type DevelopmentDomain =
  | 'strength_muscular'
  | 'hip_mobility_resilience'
  | 'spine_thoracic_resilience'
  | 'cardiovascular_fitness'
  | 'movement_skills';

export interface CategoryContribution {
  category: BalanceCategory;
  /** Relative contribution weight (0.15 - 1.0). Primary is typically 1.0, secondary 0.25 - 0.6. */
  weight: number;
}

export interface ExerciseMetadata {
  id: string;
  canonicalFamily: string;
  primaryCategory: BalanceCategory;
  secondaryCategories: CategoryContribution[];
  developmentDomains: DevelopmentDomain[];
  movementPattern: MovementPattern;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  activityType: ActivityType;
  pullClassification: PullClassification;
  requiredEquipment: EquipmentId[];
  optionalEquipment?: EquipmentId[];
  difficultyLevel: DifficultyLevel;
  recommendedSets: string;
  recommendedRepsOrDuration: string;
  regressions: string[];
  progressions: string[];
  specialNotes?: string;
  limitations?: string[];
  /** True for sensitive/high-control exercises like Jefferson Curl that must never auto-progress aggressively. */
  conservativeProgression?: boolean;
  /** True when the exercise contributes to resilience/mobility without counting as primary strength hypertrophy work. */
  isResilienceSupport?: boolean;
  /** True when safe and biomechanically valid execution requires a fixed external band anchor (door anchor / sturdy post). */
  requiresAnchor?: boolean;
  /** Optional explicit laterality classification ('bilateral' | 'unilateral'). */
  laterality?: LateralityMode;
}

export interface ExerciseItem {
  id: string;
  name: string;             // e.g. "Shadow boxing 5x3 min", "10,000 Koraka s kolicima"
  croatianName?: string;    // e.g. "Shadow boxing u 5 borilačkih rundi"
  sets: number;
  reps: string;             // e.g. "25", "3x40 sekundi", "10,000 koraka", "100 ukupno"
  targetCount?: number;     // numeric target for counters (per set, unless isTotalDailyTarget is true)
  isTotalDailyTarget?: boolean; // true when targetCount already represents total daily volume across all sets
  tempo?: string;           // e.g. "2-0-2 kontrolirano", "Ritmično"
  restSeconds?: number;     // e.g. 60
  /** Optional explicit laterality classification ('bilateral' | 'unilateral'). */
  laterality?: LateralityMode;
  isTimed?: boolean;        // e.g. for timed rounds (180s = 3 min)
  durationSeconds?: number;
  description: string;      // Detaljan opis izvođenja
  backFriendlyTip: string;  // Specifičan savjet za spondiloartritis i zaštitu kralježnice
  targetMuscles: string[];  // npr. ["Kralježnica", "Kukovi", "Kardio"]
  progressionNote?: string; // Vidljiva oznaka progresije temeljena na Benchmarku
  rpe?: number;             // Subjektivni napor (1-10)
  rir?: number;             // Reps In Reserve (ponavljanja u rezervi)
  /** Phase 3 structured workout anatomy role */
  exerciseRole?: 'main' | 'accessory' | 'stabilization' | 'cooldown';
  /** Target intensity / RPE cue shown to the user (e.g. "RPE 7–8 (2–3 RIR)") */
  targetRpeRange?: string;
  /** Optional variant/elevation load metadata propagated into performed sets when not overridden by the user. */
  defaultLoadMetadata?: PerformedSetLoad;
  /** Canonical display-name-independent variant identifier (e.g. 'standard:floor_low', 'incline:counter_table:90cm'). */
  variantSignature?: string;
  metadata?: ExerciseMetadata; // TataFit 2.0 Phase 1 standardized classification & equipment metadata
}

export interface ExerciseReplacement {
  originalExerciseId: string;
  originalExerciseName: string;
  replacementExercise: ExerciseItem;
  reason: string;
}

export interface WorkoutSection {
  id: string;
  title: string;            // npr. "Runda 1 & 2", "Jutarnji hod"
  recommendedTime: string;  // npr. "Dok beba spava"
  exercises: ExerciseItem[];
}

export type TataWorkoutMode = 'micro' | 'standard' | 'full';

export interface WarmupStep {
  id: string;
  name: string;
  durationOrReps: string;
  durationSeconds?: number;
  cue: string;
}

export interface WorkoutWarmup {
  title: string;
  durationMinLabel: string;
  targetFocus: string;
  whyNote: string;
  steps: WarmupStep[];
}

export interface DailyWorkout {
  id: string;
  dateKey: string;          // YYYY-MM-DD u Europe/Zagreb vremenu
  title: string;
  type: WorkoutType;
  typeLabel: string;
  tagline: string;
  durationMin: number;
  intensity: 'Lagan' | 'Umjeren' | 'Visok';
  level: number;
  isSplitFriendly: boolean;
  isMandatoryBackRoutine: boolean;
  exercises: ExerciseItem[];
  sections?: WorkoutSection[];
  microExercises?: ExerciseItem[]; // 5-8 min brza verzija (1-2 vježbe)
  description: string;
  dadTip: string;           // Savjet za tate i organizaciju vremena
  progressionSummary?: string;     // Sažetak skaliranja prema zadnjem Benchmarku
  muscleGroups?: MuscleGroupKey[]; // Primarne mišićne skupine za pametnu rotaciju
  isCustomAiWorkout?: boolean;     // True kad je trening skrojen izravno u AI Treneru
  // TataFit 2.0 Phase 3: Structured program metadata
  primaryGoalHr?: string;
  targetCategories?: BalanceCategory[];
  cooldownSteps?: WarmupStep[];
  programSlot?: StrengthQueueSlot | 'hip_mobility' | 'spine_thoracic';
}

export interface WorkoutMetrics {
  plannedDistanceKm?: number;
  actualDistanceKm?: number;
  actualDurationSec?: number;       // Ukupno sekundi (za točan izračun pacea)
  paceSecPerKm?: number;            // Sekunde po kilometru (npr. 370 = 6:10 /km)
  avgHeartRate?: number;            // Opcionalno (sa sata), bpm
  plannedSteps?: number;
  actualSteps?: number;
  volumeVsPlan?: 'less' | 'as_planned' | 'exceeded';
  volumeDeltaPct?: number;          // npr. +54 za 2.0 km umjesto 1.3 km
  soreAreas?: string[];             // npr. ['Stopala/Ahilova', 'Desni kuk']
}

export type PerformedExerciseStatus = 'completed' | 'skipped' | 'replaced' | 'unconfirmed';

export type WorkoutLoggingCompleteness =
  | 'all_exercises_confirmed'
  | 'partial_exercises_confirmed'
  | 'session_confirmed_without_exercise_details'
  | 'no_confirmed_exercises'
  | 'legacy_unstructured';

// ============================================================================
// TATAFIT 2.0 – PHASE 5.1: PER-SET TRACKING, LATERALITY & STRUCTURED PAIN TYPES
// ============================================================================

export type SetStatus = 'pending' | 'completed' | 'partial' | 'skipped';

export type LoadType = 'bodyweight' | 'band' | 'weight_kg' | 'assisted';

export type LateralityMode = 'bilateral' | 'unilateral';

export interface PerformedSetLoad {
  type: LoadType;
  /** External weight/assistance in kilograms (> 0 and <= 500); required for 'weight_kg' and 'assisted', forbidden for 'bodyweight' and 'band'. */
  valueKg?: number;
  /** Optional short descriptor (e.g. band resistance or implement label, max 60 chars). */
  label?: string;
}

export interface PerformedSetRecord {
  /** 1-based set index (1–30, aligned with Firestore subcollection limits). */
  setNumber: number;
  status: SetStatus;
  /** Actual reps performed for bilateral rep-based sets (0–10000). */
  reps?: number;
  /** Actual duration in seconds for bilateral timed sets (0–86400). */
  durationSeconds?: number;
  /** Actual left-side reps for unilateral rep-based sets (0–10000). */
  leftReps?: number;
  /** Actual right-side reps for unilateral rep-based sets (0–10000). */
  rightReps?: number;
  /** Actual left-side duration in seconds for unilateral timed sets (0–86400). */
  leftDurationSeconds?: number;
  /** Actual right-side duration in seconds for unilateral timed sets (0–86400). */
  rightDurationSeconds?: number;
  /**
   * Explicitly entered Reps in Reserve (0–10).
   * Strictly separated from RPE — NEVER auto-converted to or stored as RPE, and NEVER prefilled.
   */
  rir?: number;
  /** Explicitly entered load for this set; NEVER prefilled. */
  load?: PerformedSetLoad;
  /** Optional ISO timestamp when this set was logged/updated. */
  completedAt?: string;
}

export type BodyLocationId =
  | 'neck_cervical'
  | 'upper_back_thoracic'
  | 'lower_back_lumbar'
  | 'si_joint_pelvis'
  | 'hip'
  | 'groin_adductor'
  | 'glute_piriformis'
  | 'knee'
  | 'hamstring'
  | 'quad'
  | 'calf_achilles'
  | 'ankle_foot'
  | 'shoulder'
  | 'elbow'
  | 'wrist_hand';

export type BodySide = 'left' | 'right' | 'bilateral' | 'midline';

export type PainOnset = 'before_exercise' | 'during_exercise' | 'after_exercise';

export interface ExercisePainEvent {
  location: BodyLocationId;
  side: BodySide;
  /** Original pain intensity on 0–10 scale preserved without precision loss. */
  intensity: number;
  onset: PainOnset;
  /** Optional 1-based set number when pain occurred (1–50). */
  setNumber?: number;
  /** Optional brief note (max 200 chars). */
  note?: string;
}

export type PainRatingSource = 'explicit_legacy' | 'projected_from_pain_events';

export interface ExerciseExecutionFeedback {
  /** Explicitly selected per-exercise RPE (1–10); undefined when user did not rate this exercise. NEVER derived from RIR. */
  rpe?: number;
  /** Explicitly selected execution quality; undefined when user did not rate this exercise. */
  executionQuality?: 'clean' | 'solid' | 'compromised';
  /** Explicitly confirmed per-exercise legacy pain/discomfort rating (1–5); undefined when not confirmed. */
  painRating?: number;
  /** Structured 0–10 pain events for this exercise; absence NEVER implies confirmed pain-free execution. */
  painEvents?: ExercisePainEvent[];
  /** True ONLY when the user explicitly confirms 0/10 pain-free execution; absence NEVER means pain-free. */
  explicitPainFreeConfirmed?: boolean;
  /** Optional ISO timestamp when live feedback was last updated (for deterministic multi-device merge). */
  updatedAt?: string;
}

export interface PerformedExerciseRecord {
  exerciseId: string;
  originalExerciseId?: string;
  name: string;
  status: PerformedExerciseStatus;
  plannedSets?: number;
  completedSets?: number;
  plannedReps?: string;
  actualCount?: number;
  /** Explicitly measured per-exercise RPE (1–10). Strictly separate from set-level RIR (NEVER converted from RIR). */
  rpe?: number;
  executionQuality?: 'clean' | 'solid' | 'compromised';
  /**
   * Legacy 1–5 per-exercise pain rating used by progression engine.
   * Either directly confirmed (`painRatingSource === 'explicit_legacy'`) or explicitly projected
   * from `painEvents` / `explicitPainFreeConfirmed` (`painRatingSource === 'projected_from_pain_events'`).
   * Absence of pain records NEVER produces a pain-free rating (1).
   */
  painRating?: number;
  /** Distinguishes direct legacy 1–5 input from a compatibility projection derived from 0–10 painEvents. */
  painRatingSource?: PainRatingSource;
  /** Optional explicit or resolved laterality for this exercise record. */
  laterality?: LateralityMode;
  /** Phase 5.1: Structured per-set execution records (reps/duration, L/R unilateral, RIR, load, status). */
  sets?: PerformedSetRecord[];
  /** Phase 5.1: Source-of-truth 0–10 pain events preserved without precision loss. */
  painEvents?: ExercisePainEvent[];
  isTimed?: boolean;
  wasReplaced?: boolean;
  activityType?: ActivityType;
  primaryCategory?: BalanceCategory;
  /** Canonical display-name-independent variant identifier persisted for safe progression matching. */
  variantSignature?: string;
}

export interface ReplacedExerciseLogEntry {
  originalExerciseId: string;
  originalExerciseName: string;
  replacementExerciseId: string;
  replacementExerciseName: string;
  reason?: string;
}

export interface WorkoutLog {
  /** Stable canonical execution identity generated once per newly logged session (preserved on edit/sync; omitted on legacy logs). */
  sessionId?: string;
  dateKey: string;          // YYYY-MM-DD
  workoutId: string;
  title: string;
  type: WorkoutType;
  status: 'completed' | 'skipped' | 'rest_day';
  completedAt: string;      // ISO timestamp
  durationMinutes: number;
  painRating?: number;       // 1: Bez boli, 2: Blaga ukočenost, 3: Umjerena nelagoda, 4: Jača bol, 5: Teška bol (nije obavezno za benchmark)
  difficultyFeedback?: 'too_easy' | 'just_right' | 'too_hard';
  userNotes: string;
  completedExerciseIds: string[];
  challengeRepsCompleted?: number;
  modeUsed?: TataWorkoutMode;
  rpe?: number;
  metrics?: WorkoutMetrics;
  // TataFit 2.0 Phase 1: Planned vs Actual structured logging (optional for full backward compatibility)
  schemaVersion?: number;
  plannedWorkoutId?: string;
  plannedTitle?: string;
  plannedType?: WorkoutType;
  plannedExerciseIds?: string[];
  performedExercises?: PerformedExerciseRecord[];
  replacedExercises?: ReplacedExerciseLogEntry[];
  skippedExerciseIds?: string[];
  /** True ONLY when the user explicitly confirms the session as a whole without per-exercise tracking. */
  sessionConfirmedWithoutExerciseTracking?: boolean;
}

export type ReadinessLevel = 'green' | 'yellow' | 'red';

export interface DailyReadiness {
  dateKey: string;
  sleepHours24h?: number;            // Ukupno sati sna u zadnja 24h (smjene uz bebu)
  sleepQuality: 'good' | 'normal' | 'poor' | 'terrible';
  energyLevel: 'good' | 'average' | 'tired' | 'exhausted';
  jointOrSpinePain: 'none' | 'mild' | 'moderate' | 'severe';
  muscleSoreness: 'none' | 'mild' | 'moderate' | 'severe';
  level: ReadinessLevel;
  recommendedMode?: TataWorkoutMode; // 'micro' | 'standard' | 'full'
  recommendedSplit?: boolean;        // preporučeno podijeliti u sekcije kroz dan
  recommendationReason?: string;     // objašnjenje zašto je sustav odabrao ovaj volumen
  isVolumeReduced?: boolean;         // smanjen volumen radi upale mišića / umora
  volumeReductionPercentage?: number; // npr. 35 (-35% serija/ponavljanja)
  timestamp: string;
}

export type BenchmarkTestId =
  | 'bench_wall_sit'
  | 'bench_plank'
  | 'bench_max_pushups'
  | 'bench_upper_back_hold';

export type BenchmarkTestQuality =
  | 'valid'
  | 'submaximal'
  | 'pain_stopped'
  | 'modified'
  | 'not_performed';

export type BenchmarkEffectiveQuality = BenchmarkTestQuality | 'legacy_unverified';

export type BenchmarkStopReason =
  | 'technical_limit'
  | 'voluntary_stop'
  | 'pain'
  | 'setup_problem'
  | 'other';

export interface BenchmarkTestAssessment {
  /**
   * Per-test quality assessment.
   * `'legacy_unverified'` is preserved ONLY for untouched pre-2.0 tests when a legacy
   * benchmark record is partially confirmed/edited; it is NEVER treated as `'valid'`.
   */
  quality: BenchmarkEffectiveQuality;
  stopReason?: BenchmarkStopReason;
  note?: string;
  painEvent?: ExercisePainEvent;
}

export interface BenchmarkResult {
  id: string;
  dateKey: string;
  wallSitSeconds: number;
  plankSeconds: number;
  maxPushups?: number;           // Maksimalni čisti sklekovi u 1 seriji
  upperBackHoldSeconds?: number; // Prone W-Hold izdržaj gornjih leđa (sekunde)
  hipMobilityScore?: number;     // Opcionalno za kompatibilnost sa starijim zapisima
  notes: string;
  testAssessments?: Partial<Record<BenchmarkTestId, BenchmarkTestAssessment>>;
}

export type InclineHeightPreset =
  | 'wall_high'
  | 'counter_table'
  | 'couch_bench'
  | 'low_step'
  | 'custom';

export type PushupCalibrationExecutionQuality = 'clean' | 'solid' | 'compromised';

export interface PushupRegressionCalibration {
  variant: 'incline_pushup';
  heightPreset: InclineHeightPreset;
  /** Optional measured surface height in cm (10..180) for repeatability. */
  heightCm?: number;
  /** Optional short label for the surface (required when heightPreset === 'custom'). */
  surfaceLabel?: string;
  /** Verified clean reps achieved in the incline calibration set (target 8..12). */
  calibratedWorkingReps: number;
  /** Confirmed RIR during the calibration set (target 2..3, accepted 2..4). */
  calibratedRir: number;
  /** Explicit execution quality during calibration ('clean' or 'solid' required; 'compromised' rejected). */
  executionQuality: PushupCalibrationExecutionQuality;
  /** Explicit confirmation whether exercise-attributed pain occurred during calibration (MUST be explicitly false). */
  hadExercisePain: boolean;
  /** YYYY-MM-DD date calibration was confirmed. */
  calibratedAt: string;
  /** Exact standard pushup benchmark dateKey (1..4) this calibration is bound to. */
  benchmarkDateKey: string;
  /** Exact standard pushup benchmark value (1..4) this calibration is bound to. */
  benchmarkMaxPushups: number;
  /** Canonical signature (e.g. "incline:counter_table:80cm") used to match same-variant challenge logs. */
  variantSignature: string;
}

export interface XpReward {
  id: string;
  title: string;
  description: string;
  xpCost: number;
  icon: string;
  category: 'recovery' | 'lifestyle' | 'dad';
  tag: string;
}

export interface UserProgression {
  calisthenicsLevel: number;    // 1 - 10
  runningLevel: number;         // 1 - 10
  runningDistanceKm: number;    // npr. 1.0 -> 1.2 -> 1.5 -> 2.0 km
  cardioEngineLevel: number;    // ZAJEDNIČKI kardio nivo (uvezano trčanje & shadow boxing!)
  challengePushups: number;     // npr. 100
  walkingStepsTarget: number;   // npr. 10000
  coreChallengeReps: number;    // npr. 100
  squatsChallengeReps: number;  // npr. 100
  shadowBoxingLevel: number;    // 1 - 5
  bjjFlowLevel: number;         // 1 - 5
  animalFlowLevel: number;      // 1 - 5
  backRehabCount: number;       // Spine & Hip Resilience odrađeno
  totalWorkoutsCompleted: number;
  restDaysCount?: number;       // Pametno evidentirani dani odmora
  skippedWorkoutsCount: number;
  currentStreak: number;
  bestStreak: number;
  lastCompletedDate: string | null;
  lastSkippedDate: string | null;
  xp: number;
  /** Preserved legacy XP balance before XP Engine Lite took over (never retroactively double-awards old logs). */
  xpBaseline?: number;
  /** Idempotent event ledger mapping unique eventId -> XP awarded (activities + ISO weekly bonuses). */
  xpLedger?: Record<string, number>;
  /** Event keys of historical logs on the legacy cutoff boundary (or pre-3B.1.1 migrated profiles) so they stay in history without retroactive XP. */
  xpLegacyLogKeys?: string[];
  /** Latest YYYY-MM-DD dateKey among pre-migration logs; all logs strictly before this date (unless completedAt > xpMigratedAt) are legacy regardless of history size. */
  xpLegacyCutoffDate?: string;
  /** ISO timestamp recorded once when XP Engine Lite migration initialized xpBaseline. */
  xpMigratedAt?: string;
  spentXp?: number;             // XP potrošen na nagrade
  streakFreezes: number;        // "Bebina noćna straža" zamrzavanja
  unlockedBadges: string[];
  redeemedRewardIds?: string[];
  readinessHistory?: Record<string, DailyReadiness>;
  benchmarkHistory?: BenchmarkResult[];
  /** Individual incline push-up regression calibration (active ONLY for benchmark 1–4 and bound to that benchmark). */
  pushupRegressionCalibration?: PushupRegressionCalibration;
  equipmentInventory?: EquipmentId[];
  /** TataFit 2.0 Step 3B.2: Active and historical short-term Challenges persisted in local & cloud sync. */
  challengeState?: UserChallengeState;
  preferences: {
    dadMode: boolean;           // Prikaz podijeljen u sekcije kroz dan
    soundEnabled: boolean;
    voiceCuesEnabled?: boolean; // Glasovni znakovi na hrvatskom
    backInjuryAwareness: boolean;
    activeTataMode?: TataWorkoutMode;
  };
}

export interface Badge {
  id: string;
  title: string;
  description: string;
  category: 'dad' | 'back' | 'strength' | 'bjj' | 'animal' | 'streak' | 'recovery';
  icon: string;
  unlockedAt?: string;
  progress?: number;
  maxProgress?: number;
}

export type ProfileId = 'joza';

export interface ProfileMeta {
  id: ProfileId;
  displayName: string;
  roleLabel: string;
  subtitle: string;
  hasHealthProfile: boolean;
  hasPin: boolean;
}

// ============================================================================
// TATAFIT 2.0 – PHASE 2: ROLLING TRAINING QUEUE & TRAINING BALANCE ENGINE TYPES
// ============================================================================

export type StrengthQueueSlot = 'A' | 'B' | 'C' | 'D';

export type SessionScale =
  | 'full_session'
  | 'abbreviated_session'
  | 'micro_session'
  | 'single_activity';

export type CategoryCoverageStatus =
  | 'neglected'
  | 'underrepresented'
  | 'balanced'
  | 'high_recent';

export type CategoryGroupKey =
  | 'upper_push'
  | 'upper_pull_scap'
  | 'arms'
  | 'lower_body'
  | 'trunk'
  | 'mobility'
  | 'cardio'
  | 'skill';

export type WorkoutProgramRole =
  | 'strength_A'
  | 'strength_B'
  | 'strength_C'
  | 'strength_D'
  | 'mobility_hip_spine'
  | 'mobility_hip'
  | 'mobility_spine'
  | 'cardio_aerobic'
  | 'cardio_intervals'
  | 'movement_skill'
  | 'recovery'
  | 'benchmark';

export interface CategoryBalanceRecord {
  category: BalanceCategory;
  labelHr: string;
  group: CategoryGroupKey;
  lastTrainedDate: string | null;
  daysSinceLastTrained: number | null;
  exposures7d: number;
  exposures28d: number;
  /** Program exposure units in rolling 7-day window (weighted by catalog role & session scale). */
  workUnits7d: number;
  /** Program exposure units in rolling 28-day window. */
  workUnits28d: number;
  /** Verified logged reps/seconds total in 7d ONLY when present in logs; null when unavailable (never invented). */
  knownVolume7d: number | null;
  avgRpe7d: number | null;
  avgPainRating7d: number | null;
  recentDifficulties7d: Array<'too_easy' | 'just_right' | 'too_hard'>;
  status: CategoryCoverageStatus;
  priorityScore: number;
  /** True pulling-strength units (pullClassification === 'pulling_strength') separated from scapular control. */
  truePullingStrengthUnits7d?: number;
  hasEquipmentLimitation?: boolean;
  limitationNoteHr?: string;
}

export interface DomainBalanceSummary {
  domain: DevelopmentDomain;
  labelHr: string;
  targetSessions7d: number;
  optionalBonusTarget7d?: number;
  /** Effective full-session equivalents in rolling 7-day window (Micro = 0.45, Abbreviated = 0.65, Full = 1.0). */
  sessions7d: number;
  sessions28d: number;
  rawCompletedCount7d: number;
  lastTrainedDate: string | null;
  daysSinceLastTrained: number | null;
  status: CategoryCoverageStatus;
  summaryHr: string;
}

export interface PullingAuditSummary {
  truePullingStrengthUnits7d: number;
  scapularControlUnits7d: number;
  isTruePullingUnderrepresented: boolean;
  isPullingEquipmentLimited: boolean;
  noteHr: string;
}

export interface EquipmentLimitationNotice {
  category: BalanceCategory;
  labelHr: string;
  noteHr: string;
}

export interface TrainingBalanceReport {
  asOfDate: string;
  categories: Record<BalanceCategory, CategoryBalanceRecord>;
  domains: Record<DevelopmentDomain, DomainBalanceSummary>;
  underrepresentedCategories: CategoryBalanceRecord[];
  highLoadCategories: CategoryBalanceRecord[];
  pullingAudit: PullingAuditSummary;
  equipmentLimitations: EquipmentLimitationNotice[];
  sessionBreakdown7d: {
    full: number;
    abbreviated: number;
    micro: number;
    singleActivity: number;
    restDays: number;
    skipped: number;
    unconfirmedSessions: number;
    legacyWithoutDetails: number;
  };
  recentPainAlerts: string[];
}

export interface StrengthQueueState {
  lastCompletedSlot: StrengthQueueSlot | null;
  lastCompletedDate: string | null;
  lastCompletedWorkoutType: WorkoutType | null;
  nextNaturalSlot: StrengthQueueSlot;
  /** Effective full-equivalent strength sessions in rolling 7d (target: 3, optional 4th). */
  strengthSessions7d: number;
  strengthCompletedCount7d: number;
  slotLastDates: Record<StrengthQueueSlot, string | null>;
  consecutiveRestDays: number;
  /** Structural invariant: TataFit 2.0 never creates training debt or forced catch-up. */
  hasTrainingDebt: false;
}

export interface WorkoutCandidateOption {
  workoutType: WorkoutType;
  title: string;
  typeLabel: string;
  mappedRole: WorkoutProgramRole;
  roleLabelHr: string;
  strengthSlot: StrengthQueueSlot | null;
  advancesStrengthQueue: boolean;
  score: number;
  isEquipmentFeasible: boolean;
  incompatibleExerciseNames: string[];
  shortReasonHr: string;
}

export interface UnderrepresentedAreaBadge {
  key: string;
  labelHr: string;
  daysSince: number | null;
  detailHr: string;
}

export interface AdaptiveRecommendation {
  dateKey: string;
  recommendedWorkoutType: WorkoutType;
  recommendedSlot: StrengthQueueSlot | null;
  recommendedRole: WorkoutProgramRole;
  recommendedMode: TataWorkoutMode;
  volumeAdjustedForRecovery: boolean;
  headlineHr: string;
  explanationHr: string;
  secondaryHintHr?: string;
  /** Phase 3 focused recommendation summary metadata */
  recommendedDurationMin?: number;
  recommendedGoalHr?: string;
  recommendedCategoriesHr?: string[];
  topUnderrepresentedAreas: UnderrepresentedAreaBadge[];
  alternativeOptions: WorkoutCandidateOption[];
  queueState: StrengthQueueState;
  balanceReport: TrainingBalanceReport;
}

// ============================================================================
// TATAFIT 2.0 – PHASE 3: TRANSPARENT EVIDENCE-BASED EXERCISE PROGRESSION
// ============================================================================

export type ExerciseProgressionAction =
  | 'small_progression'
  | 'maintain'
  | 'hold_or_regress'
  | 'maintain_insufficient_data';

export interface ExerciseProgressionRecommendation {
  exerciseId: string;
  action: ExerciseProgressionAction;
  isConservativeRule: boolean;
  evidenceSessionsCount: number;
  lastPerformedDate: string | null;
  lastRpe: number | null;
  lastPainRating: number | null;
  lastExecutionQuality: 'clean' | 'solid' | 'compromised' | null;
  lastActualCount: number | null;
  lastCompletedSets: number | null;
  suggestionHr: string;
  reasonHr: string;
}

// ============================================================================
// TATAFIT 2.0 – PHASE 4 (KORAK 2): TATA MODE MICRO-SESSIONS
// ============================================================================

export type TataModeCategoryId =
  | 'mobility_reset'
  | 'spine_hip_reset'
  | 'upper_micro'
  | 'lower_micro'
  | 'core_stability'
  | 'cardio_micro'
  | 'movement_skills_micro';

export type TataModeDurationMin = 3 | 5 | 8 | 10 | 15;

/**
 * Derived strictly via Option A from existing WorkoutLog v2 fields
 * (`performedExercises` statuses + `sessionConfirmedWithoutExerciseTracking`),
 * requiring ZERO new persisted fields in WorkoutLog or Firestore rules.
 */
export type MicroCompletionStatus = 'full' | 'partial' | 'interrupted' | 'unconfirmed';

export type TataModeFinishMode = 'complete' | 'interrupted';

export interface TataModeCategoryDefinition {
  id: TataModeCategoryId;
  titleHr: string;
  shortLabelHr: string;
  subtitleHr: string;
  mappedWorkoutType: WorkoutType;
  accentColor: 'emerald' | 'teal' | 'sky' | 'amber' | 'violet' | 'rose' | 'indigo';
  primaryBalanceFocus: string[];
  /** True when category is gentle/recovery-oriented (preferred under red readiness or pain) */
  isGentleCategory: boolean;
}

export interface TataModeSessionPlan {
  /** Unique workoutId starting with `tata_micro_`, guaranteed <= 128 chars */
  sessionId: string;
  dateKey: string;
  categoryId: TataModeCategoryId;
  categoryTitleHr: string;
  durationMin: TataModeDurationMin;
  mappedWorkoutType: WorkoutType;
  titleHr: string;
  descriptionHr: string;
  /** Short Croatian explanation of why these exercises were prioritized */
  selectionReasonHr: string;
  /** Optional safety note shown when readiness/pain regressed or guarded exercises */
  safetyNoteHr?: string;
  /** Whether conservative regressions were applied due to readiness or recent pain */
  conservativeGuardActive: boolean;
  /** Number of exercises requested by the chosen duration profile */
  requestedExerciseCount: number;
  /** False when 0 safe & equipment-compatible exercises exist for this category */
  canStart: boolean;
  /** Clear Croatian explanation shown whenever fewer safe exercises than requested exist (or 0) */
  insufficientSafeExercisesReasonHr?: string;
  /** Initial planned exercises before any user swap inside the modal */
  plannedExercises: ExerciseItem[];
  /** Currently active exercises (after any swaps) */
  activeExercises: ExerciseItem[];
  /** Map of originalExerciseId -> replacement ExerciseItem for honest replacement logging */
  exerciseReplacements: Record<string, ExerciseItem>;
  /** Recommended rest hint in Croatian */
  pacingHintHr: string;
}

// ============================================================================
// TATAFIT 2.0 – PHASE 4 (KORAK 3B.2): CHALLENGES
// ============================================================================

export type ChallengeId =
  | 'strength_base'
  | 'free_hips'
  | 'supple_spine'
  | 'cardio_base'
  | 'movement_explorer'
  | 'tata_mode_rhythm'
  | 'full_balance';

export type ChallengeStatus = 'active' | 'completed' | 'abandoned' | 'expired';

export interface ChallengeDefinition {
  id: ChallengeId;
  title: string;
  conditionHr: string;
  durationDays: number;
  target: number;
  unitLabelHr: string;
  xpReward: number;
}

export interface ChallengeInstance {
  /** Stable unique ID per challenge attempt, e.g. `ch_strength_base_2026-12-18` (<= 80 chars). */
  id: string;
  challengeId: ChallengeId;
  status: ChallengeStatus;
  /** Europe/Zagreb YYYY-MM-DD start date (inclusive). */
  startDateKey: string;
  /** Europe/Zagreb YYYY-MM-DD end date (inclusive). */
  endDateKey: string;
  /** ISO timestamp when accepted. */
  startedAt: string;
  /** Europe/Zagreb YYYY-MM-DD when finalized (completed / abandoned / expired). */
  endedDateKey?: string;
  /** Europe/Zagreb YYYY-MM-DD when completed. */
  completedDateKey?: string;
  /** Europe/Zagreb YYYY-MM-DD from which the challenge can be accepted again after cooldown. */
  cooldownUntilDateKey?: string;
  /** Current verified progress count (0..target). */
  progress: number;
  /** Target count needed to complete the challenge. */
  target: number;
  /** XP reward awarded once upon completion via XP Engine Lite. */
  xpReward: number;
  /** Unique WorkoutLog keys (`dateKey__workoutId`) or domain keys contributing to progress. */
  contributingLogKeys?: string[];
}

export interface UserChallengeState {
  active: ChallengeInstance[];
  history: ChallengeInstance[];
}





