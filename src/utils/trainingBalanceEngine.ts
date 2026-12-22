import {
  BalanceCategory,
  CategoryBalanceRecord,
  CategoryCoverageStatus,
  CategoryGroupKey,
  DevelopmentDomain,
  DomainBalanceSummary,
  ExercisePainEvent,
  EquipmentId,
  EquipmentLimitationNotice,
  ExerciseMetadata,
  PerformedExerciseRecord,
  PullingAuditSummary,
  SessionScale,
  TrainingBalanceReport,
  WorkoutLog,
} from '../types/workout';
import {
  DEFAULT_USER_EQUIPMENT,
  getAvailableCatalogMetadata,
  getExerciseMetadata,
  isPullingStrengthExercise,
  isScapularControlExercise,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { dedupeWorkoutLogsByCanonicalIdentity } from './workoutLogSanitizer';
import { getBalanceCategoriesForBodyLocation, mapPainIntensityToLegacyRating } from './anatomicalSafetyEngine';

export interface BalanceCategoryConfig {
  category: BalanceCategory;
  labelHr: string;
  group: CategoryGroupKey;
  /** Target weighted exposure units per rolling 7-day window (program guide, not physiological %). */
  targetUnits7d: number;
  /** High recent threshold above which extra volume is discouraged unless user chooses it. */
  highThreshold7d: number;
  /** Primary development domain this category anchors. */
  primaryDomain: DevelopmentDomain;
}

export const ALL_BALANCE_CATEGORIES: BalanceCategoryConfig[] = [
  { category: 'horizontal_push', labelHr: 'Horizontalni potisak (prsa)', group: 'upper_push', targetUnits7d: 1.5, highThreshold7d: 3.5, primaryDomain: 'strength_muscular' },
  { category: 'vertical_push', labelHr: 'Vertikalni potisak (ramena)', group: 'upper_push', targetUnits7d: 1.0, highThreshold7d: 2.8, primaryDomain: 'strength_muscular' },
  { category: 'horizontal_pull', labelHr: 'Horizontalno povlačenje (leđa)', group: 'upper_pull_scap', targetUnits7d: 1.5, highThreshold7d: 3.5, primaryDomain: 'strength_muscular' },
  { category: 'vertical_pull', labelHr: 'Vertikalno povlačenje (lat)', group: 'upper_pull_scap', targetUnits7d: 1.0, highThreshold7d: 2.8, primaryDomain: 'strength_muscular' },
  { category: 'shoulder_stability', labelHr: 'Stabilnost ramena i lopatica', group: 'upper_pull_scap', targetUnits7d: 1.5, highThreshold7d: 4.5, primaryDomain: 'spine_thoracic_resilience' },
  { category: 'elbow_flexion', labelHr: 'Pregib lakta (biceps)', group: 'arms', targetUnits7d: 1.0, highThreshold7d: 3.0, primaryDomain: 'strength_muscular' },
  { category: 'elbow_extension', labelHr: 'Ekstenzija lakta (triceps)', group: 'arms', targetUnits7d: 1.0, highThreshold7d: 3.2, primaryDomain: 'strength_muscular' },
  { category: 'knee_dominant', labelHr: 'Dominantno koljeno (kvadriceps)', group: 'lower_body', targetUnits7d: 1.4, highThreshold7d: 3.2, primaryDomain: 'strength_muscular' },
  { category: 'hip_dominant', labelHr: 'Dominantni kuk (stražnji lanac)', group: 'lower_body', targetUnits7d: 1.2, highThreshold7d: 3.0, primaryDomain: 'strength_muscular' },
  { category: 'unilateral_lower_body', labelHr: 'Jednonožna snaga i kontrola', group: 'lower_body', targetUnits7d: 1.2, highThreshold7d: 3.0, primaryDomain: 'strength_muscular' },
  { category: 'gluteus', labelHr: 'Gluteus', group: 'lower_body', targetUnits7d: 1.4, highThreshold7d: 3.4, primaryDomain: 'strength_muscular' },
  { category: 'hamstrings', labelHr: 'Stražnja loža', group: 'lower_body', targetUnits7d: 1.1, highThreshold7d: 2.8, primaryDomain: 'strength_muscular' },
  { category: 'calves', labelHr: 'Listovi i soleus', group: 'lower_body', targetUnits7d: 1.0, highThreshold7d: 2.8, primaryDomain: 'hip_mobility_resilience' },
  { category: 'tibialis', labelHr: 'Tibialis (prednja potkoljenica)', group: 'lower_body', targetUnits7d: 1.0, highThreshold7d: 2.8, primaryDomain: 'hip_mobility_resilience' },
  { category: 'foot_strength', labelHr: 'Snaga i kontrola stopala', group: 'lower_body', targetUnits7d: 0.9, highThreshold7d: 2.8, primaryDomain: 'hip_mobility_resilience' },
  { category: 'anti_extension', labelHr: 'Anti-ekstenzija trupa', group: 'trunk', targetUnits7d: 1.4, highThreshold7d: 3.5, primaryDomain: 'spine_thoracic_resilience' },
  { category: 'anti_rotation', labelHr: 'Anti-rotacija trupa', group: 'trunk', targetUnits7d: 1.0, highThreshold7d: 3.0, primaryDomain: 'spine_thoracic_resilience' },
  { category: 'lateral_trunk_stability', labelHr: 'Bočna stabilnost trupa', group: 'trunk', targetUnits7d: 1.0, highThreshold7d: 2.8, primaryDomain: 'spine_thoracic_resilience' },
  { category: 'hip_mobility', labelHr: 'Mobilnost kukova', group: 'mobility', targetUnits7d: 1.4, highThreshold7d: 4.5, primaryDomain: 'hip_mobility_resilience' },
  { category: 'spine_thoracic_mobility', labelHr: 'Mobilnost kralježnice i prsnog koša', group: 'mobility', targetUnits7d: 1.4, highThreshold7d: 4.5, primaryDomain: 'spine_thoracic_resilience' },
  { category: 'aerobic_conditioning', labelHr: 'Aerobna kondicija', group: 'cardio', targetUnits7d: 1.5, highThreshold7d: 5.0, primaryDomain: 'cardiovascular_fitness' },
  { category: 'conditioning_intervals', labelHr: 'Kondicijski intervali', group: 'cardio', targetUnits7d: 0.9, highThreshold7d: 3.0, primaryDomain: 'cardiovascular_fitness' },
  { category: 'movement_skills', labelHr: 'Vještine kretanja i koordinacija', group: 'skill', targetUnits7d: 1.0, highThreshold7d: 3.5, primaryDomain: 'movement_skills' },
];

export const BALANCE_CATEGORY_MAP: Record<BalanceCategory, BalanceCategoryConfig> = ALL_BALANCE_CATEGORIES.reduce(
  (acc, cfg) => {
    acc[cfg.category] = cfg;
    return acc;
  },
  {} as Record<BalanceCategory, BalanceCategoryConfig>
);

export interface DomainConfig {
  domain: DevelopmentDomain;
  labelHr: string;
  targetSessions7d: number;
  optionalBonusTarget7d?: number;
}

export const ALL_DEVELOPMENT_DOMAINS: DomainConfig[] = [
  {
    domain: 'strength_muscular',
    labelHr: 'Snaga i mišićni razvoj',
    targetSessions7d: 3,
    optionalBonusTarget7d: 4,
  },
  {
    domain: 'hip_mobility_resilience',
    labelHr: 'Mobilnost i otpornost kukova',
    targetSessions7d: 2,
  },
  {
    domain: 'spine_thoracic_resilience',
    labelHr: 'Mobilnost i kontrola kralježnice',
    targetSessions7d: 2,
  },
  {
    domain: 'cardiovascular_fitness',
    labelHr: 'Kardiovaskularna kondicija',
    targetSessions7d: 2,
  },
  {
    domain: 'movement_skills',
    labelHr: 'Vještine kretanja i koordinacija',
    targetSessions7d: 1,
  },
];

export function diffDaysBetweenDateKeys(laterDateKey: string, earlierDateKey: string): number {
  const [y1, m1, d1] = laterDateKey.split('-').map(Number);
  const [y2, m2, d2] = earlierDateKey.split('-').map(Number);
  const dt1 = new Date(Date.UTC(y1, m1 - 1, d1));
  const dt2 = new Date(Date.UTC(y2, m2 - 1, d2));
  return Math.floor((dt1.getTime() - dt2.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Conservative baseline sets-factor used when an exercise is explicitly confirmed as 'completed'
 * WITHOUT a user-entered `completedSets` value. Strictly independent of `plannedSets` so
 * planned sets are NEVER silently substituted or double-counted as performed sets.
 */
export const UNMEASURED_SETS_CONSERVATIVE_FACTOR = 0.8;

export interface ExtractedExerciseExecution {
  exerciseId: string;
  meta: ExerciseMetadata;
  doseFactor: number;
  actualCount: number | null;
  /** True ONLY when actual reps/duration OR user-entered completedSets were recorded (NEVER from plannedSets). */
  hasVerifiedVolume: boolean;
  /** True ONLY when user-entered completedSets > 0 was recorded. */
  hasVerifiedSets: boolean;
  /** Explicit exercise-level RPE when measured; null when absent (never invented). */
  measuredRpe: number | null;
  /** Explicit exercise-level pain rating (1–5); null when not entered. */
  measuredPainRating?: number | null;
  painEvents?: ExercisePainEvent[];
}

export interface AnalyzedLogExecution {
  log: WorkoutLog;
  daysAgo: number;
  sessionScale: SessionScale;
  sessionWeight: number;
  exercises: ExtractedExerciseExecution[];
  isLegacyWithoutDetails: boolean;
  /** True for v2 logs where zero individual exercises were confirmed (all unconfirmed/skipped). */
  isUnconfirmedSession: boolean;
  /** Distinct domains genuinely trained by the actual completed exercises in this log. */
  activeDomains: Set<DevelopmentDomain>;
  /** True only when actual completed strength exercises qualify as meaningful strength work. */
  hasStrengthWork: boolean;
  /** Total strength-exercise work units in this log (excluding walking/pure cardio/pure recovery). */
  strengthUnits: number;
  /** Per-domain share for this session (bounded 0..sessionCeiling). */
  domainCredits: Partial<Record<DevelopmentDomain, number>>;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Parses a conservative numeric reference per set from a plannedReps string (e.g. "10-12" -> 11, "30s" -> 30).
 * Returns null if not reliably numeric so we never guess/invent target reps.
 */
function parseReferencePerSet(plannedReps?: string): number | null {
  if (!plannedReps) return null;
  const cleaned = plannedReps.toLowerCase().trim();
  const rangeMatch = cleaned.match(/(\d+)\s*[-–]\s*(\d+)/);
  if (rangeMatch) {
    const lo = Number(rangeMatch[1]);
    const hi = Number(rangeMatch[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo && lo > 0) {
      return (lo + hi) / 2;
    }
  }
  const singleMatch = cleaned.match(/(\d+)/);
  if (singleMatch) {
    const val = Number(singleMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      return val;
    }
  }
  return null;
}

function getRpeIntensityModifier(rpe?: number): number {
  if (typeof rpe !== 'number' || Number.isNaN(rpe)) return 1.0;
  if (rpe >= 9) return 1.15;
  if (rpe >= 8) return 1.1;
  if (rpe >= 7) return 1.0;
  if (rpe >= 6) return 0.95;
  return 0.85;
}

function getExecutionQualityModifier(
  quality?: 'clean' | 'solid' | 'compromised',
  painRating?: number
): number {
  let mod = 1.0;
  if (quality === 'clean') mod = 1.08;
  else if (quality === 'compromised') mod = 0.82;
  if (typeof painRating === 'number' && painRating >= 4) {
    mod = Math.min(mod, 0.9);
  }
  return mod;
}

/**
 * Classifies a completed log's scale purely from ACTUALLY COMPLETED exercise count and mode —
 * NEVER from workout title or plannedExerciseIds.length.
 *
 * IMPORTANT (Phase 2.1): `sessionWeight` is used ONLY as a gentle upper ceiling on whole-domain
 * session equivalents (`domainCredits`), NOT as a multiplier that penalizes individual exercise doses.
 */
export function classifySessionScale(log: WorkoutLog): {
  scale: SessionScale;
  sessionWeight: number;
} {
  const performed = Array.isArray(log.performedExercises) ? log.performedExercises : null;
  const completedCount = performed
    ? performed.filter(p => p.status === 'completed').length
    : (log.completedExerciseIds || []).length;

  const hasVerifiedCardioMetrics =
    (log.type === 'walking_challenge' &&
      typeof log.metrics?.actualSteps === 'number' &&
      log.metrics.actualSteps > 0) ||
    (log.type === 'running' &&
      typeof log.metrics?.actualDistanceKm === 'number' &&
      log.metrics.actualDistanceKm > 0);

  if (completedCount === 0) {
    if (hasVerifiedCardioMetrics) {
      // Aggregate cardio metrics can verify an activity without exercise rows.
      // Preserve the micro-session ceiling instead of silently upgrading it to a full session.
      return log.modeUsed === 'micro'
        ? { scale: 'micro_session', sessionWeight: 0.65 }
        : { scale: 'full_session', sessionWeight: 1.0 };
    }
    return { scale: 'single_activity', sessionWeight: 0 };
  }

  if (log.modeUsed === 'micro') {
    // Gentle domain-session ceiling: 1 quality micro exercise <= 0.65, 2+ quality micro exercises <= 0.85
    return {
      scale: 'micro_session',
      sessionWeight: completedCount >= 2 ? 0.85 : 0.65,
    };
  }

  if (completedCount === 1) {
    if (
      log.type === 'walking_challenge' ||
      log.type === 'running' ||
      log.type === 'shadow_boxing'
    ) {
      return { scale: 'full_session', sessionWeight: 1.0 };
    }
    return { scale: 'single_activity', sessionWeight: 0.65 };
  }

  if (completedCount === 2) {
    return { scale: 'abbreviated_session', sessionWeight: 0.85 };
  }

  return { scale: 'full_session', sessionWeight: 1.0 };
}

/**
 * Computes the program exposure dose for a single ACTUALLY COMPLETED exercise record.
 * Primacy is given strictly to real performed data (ZERO silent copying of `plannedSets`
 * and ZERO double-counting of planned vs performed data):
 * - When `completedSets` is explicitly entered (> 0): sets factor is derived strictly from `completedSets`.
 * - When `completedSets` is absent: uses `UNMEASURED_SETS_CONSERVATIVE_FACTOR` (0.80), strictly
 *   independent of `plannedSets` (changing `plannedSets` NEVER alters the resulting dose).
 * - Actual reps or duration (`actualCount`) adjusts volume conservatively relative to measured sets
 *   (or a fixed neutral baseline when sets are unmeasured), never multiplying by `plannedSets`.
 * - Missing RPE (`pe.rpe` and `log.rpe` both absent) leaves `intensityMod = 1.0` (never treated as measured RPE).
 *
 * Skipped / unconfirmed / replaced rows ALWAYS return 0.
 * Program indicator only — NOT a validated physiological norm.
 */
export function computePerformedExerciseDose(
  pe: PerformedExerciseRecord,
  log: WorkoutLog,
  meta: ExerciseMetadata
): number {
  if (pe.status !== 'completed') return 0;

  const hasMeasuredSets =
    typeof pe.completedSets === 'number' &&
    Number.isFinite(pe.completedSets) &&
    pe.completedSets > 0;
  const measuredSets = hasMeasuredSets ? pe.completedSets! : undefined;

  let setsFactor: number;
  if (meta.activityType === 'cardio' && (measuredSets === 1 || measuredSets === undefined)) {
    if (
      pe.exerciseId === 'walk_morning' ||
      pe.exerciseId === 'walk_afternoon' ||
      pe.exerciseId === 'walk_evening'
    ) {
      setsFactor =
        typeof pe.actualCount === 'number' && pe.actualCount > 0
          ? clamp(pe.actualCount / 3500, 0.28, 0.85)
          : 0.42;
    } else if (pe.exerciseId === 'walk_micro_5min' || pe.exerciseId === 'run_micro_600m') {
      setsFactor =
        typeof pe.actualCount === 'number' && pe.actualCount > 0
          ? clamp(pe.actualCount / 600, 0.35, 0.85)
          : 0.45;
    } else if (pe.exerciseId === 'run_main_distance') {
      if (typeof log.metrics?.actualDistanceKm === 'number' && log.metrics.actualDistanceKm > 0) {
        setsFactor = clamp(log.metrics.actualDistanceKm / 1.3, 0.65, 1.35);
      } else if (typeof pe.actualCount === 'number' && pe.actualCount > 0) {
        setsFactor = clamp(pe.actualCount / 1300, 0.65, 1.35);
      } else {
        setsFactor = 1.0;
      }
    } else {
      setsFactor = 0.85;
    }
  } else {
    setsFactor =
      measuredSets !== undefined
        ? clamp(measuredSets / 3, 0.4, 1.35)
        : UNMEASURED_SETS_CONSERVATIVE_FACTOR;
  }

  // Conservative volume adjustment when actual reps/duration (`actualCount`) is explicitly logged.
  // Strictly NEVER uses `pe.plannedSets` so planned and performed data are never double-counted.
  let volumeMod = 1.0;
  if (
    meta.activityType !== 'cardio' &&
    typeof pe.actualCount === 'number' &&
    pe.actualCount > 0
  ) {
    const refPerSet = parseReferencePerSet(pe.plannedReps);
    if (hasMeasuredSets) {
      const setsForRef = measuredSets!;
      if (refPerSet !== null) {
        const expectedTotal = refPerSet * setsForRef;
        const ratio =
          pe.actualCount < refPerSet * 1.4 && setsForRef >= 2 && pe.actualCount >= refPerSet * 0.6
            ? pe.actualCount / refPerSet
            : pe.actualCount / expectedTotal;
        volumeMod = clamp(0.65 + ratio * 0.35, 0.72, 1.22);
      } else if (pe.isTimed) {
        volumeMod = clamp(0.75 + (pe.actualCount / 90) * 0.25, 0.75, 1.2);
      }
    } else {
      // Unmeasured sets + actual reps/duration entered: use fixed neutral reference (independent of plannedSets)
      if (pe.isTimed) {
        volumeMod = clamp(0.8 + (pe.actualCount / 90) * 0.2, 0.8, 1.15);
      } else if (refPerSet !== null) {
        const neutralExpectedTotal = refPerSet * 3;
        const ratio =
          pe.actualCount < refPerSet * 1.4 && pe.actualCount >= refPerSet * 0.6
            ? pe.actualCount / refPerSet
            : pe.actualCount / neutralExpectedTotal;
        volumeMod = clamp(0.78 + ratio * 0.22, 0.78, 1.15);
      } else {
        volumeMod = clamp(0.8 + (pe.actualCount / 30) * 0.2, 0.8, 1.15);
      }
    }
  }

  const intensityMod = getRpeIntensityModifier(pe.rpe ?? log.rpe);
  const qualityMod = getExecutionQualityModifier(
    pe.executionQuality,
    pe.painRating ?? log.painRating
  );

  return round2(clamp(setsFactor * volumeMod * intensityMod * qualityMod, 0.25, 1.65));
}

/**
 * Extracts strictly the ACTUALLY PERFORMED exercises from a completed WorkoutLog.
 * - Schema v2: uses performedExercises where status === 'completed' (skipped/unconfirmed/replaced -> 0;
 *   replaced exercises -> replacement exercise metadata!).
 * - Legacy v1: uses completedExerciseIds conservatively without fabricating rep counts or RPE.
 * - Empty/unconfirmed logs: NEVER invents muscle groups from the workout title or planned exercise list!
 */
export function analyzeCompletedLogExecution(
  log: WorkoutLog,
  asOfDate: string
): AnalyzedLogExecution | null {
  if (log.status !== 'completed') return null;
  const daysAgo = diffDaysBetweenDateKeys(asOfDate, log.dateKey);
  if (daysAgo < 0) return null; // Ignore any future-dated logs relative to asOfDate

  const { scale, sessionWeight } = classifySessionScale(log);
  const intensityFactor = getRpeIntensityModifier(log.rpe);

  const extracted: ExtractedExerciseExecution[] = [];
  let isLegacyWithoutDetails = false;
  let isUnconfirmedSession = false;

  const hasStructuredPerformed = Array.isArray(log.performedExercises) && log.performedExercises.length > 0;

  if (hasStructuredPerformed) {
    const completedRows = log.performedExercises!.filter(pe => pe.status === 'completed');
    if (completedRows.length === 0) {
      isUnconfirmedSession = true;
    }
    for (const pe of completedRows) {
      const meta = getExerciseMetadata(pe.exerciseId);
      const doseFactor = computePerformedExerciseDose(pe, log, meta);
      const actualCount =
        typeof pe.actualCount === 'number' && pe.actualCount > 0 ? pe.actualCount : null;
      const hasVerifiedSets =
        typeof pe.completedSets === 'number' &&
        Number.isFinite(pe.completedSets) &&
        pe.completedSets > 0;
      const measuredRpe =
        typeof pe.rpe === 'number' && !Number.isNaN(pe.rpe) ? pe.rpe : null;

      extracted.push({
        exerciseId: pe.exerciseId,
        meta,
        doseFactor,
        actualCount,
        hasVerifiedVolume: actualCount !== null || hasVerifiedSets,
        hasVerifiedSets,
        measuredRpe,
        measuredPainRating:
          typeof pe.painRating === 'number' && Number.isFinite(pe.painRating)
            ? pe.painRating
            : null,
        painEvents: Array.isArray(pe.painEvents) ? pe.painEvents : [],
      });
    }
  } else if (Array.isArray(log.completedExerciseIds) && log.completedExerciseIds.length > 0) {
    // Legacy v1 log without performedExercises: conservative dose independent of planned count,
    // never inventing rep/set numbers.
    const conservativeDose = 0.85;
    for (const exId of log.completedExerciseIds) {
      const meta = getExerciseMetadata(exId);
      extracted.push({
        exerciseId: exId,
        meta,
        doseFactor: round2(conservativeDose * intensityFactor),
        actualCount: null, // Never invent reps/seconds for legacy logs!
        hasVerifiedVolume: false,
        hasVerifiedSets: false,
        measuredRpe: null,
      });
    }
  } else {
    isLegacyWithoutDetails = log.schemaVersion !== 2;
    if (log.schemaVersion === 2) {
      isUnconfirmedSession = true;
    }
  }

  // Only if ZERO individual exercises were confirmed, allow verified cardio metrics (steps/distance)
  // to credit aerobic_conditioning honestly — NEVER fabricate strength/muscle volume from a title!
  if (extracted.length === 0) {
    const hasVerifiedWalking =
      log.type === 'walking_challenge' &&
      typeof log.metrics?.actualSteps === 'number' &&
      log.metrics.actualSteps > 0;
    const hasVerifiedRunning =
      log.type === 'running' &&
      typeof log.metrics?.actualDistanceKm === 'number' &&
      log.metrics.actualDistanceKm > 0;

    if (hasVerifiedWalking) {
      const meta = getExerciseMetadata('walk_morning');
      const stepFactor = clamp(log.metrics!.actualSteps! / 10000, 0.35, 1.25);
      extracted.push({
        exerciseId: 'walk_morning',
        meta,
        doseFactor: round2(stepFactor),
        actualCount: log.metrics!.actualSteps!,
        hasVerifiedVolume: true,
        hasVerifiedSets: false,
        measuredRpe: null,
      });
    } else if (hasVerifiedRunning) {
      const meta = getExerciseMetadata('run_main_distance');
      const distFactor = clamp(log.metrics!.actualDistanceKm! / 1.3, 0.55, 1.4);
      extracted.push({
        exerciseId: 'run_main_distance',
        meta,
        doseFactor: round2(distFactor),
        actualCount: Math.round(log.metrics!.actualDistanceKm! * 1000),
        hasVerifiedVolume: true,
        hasVerifiedSets: false,
        measuredRpe: null,
      });
    }
  }

  // Domain accounting (strictly separated; one activity never auto-counts as full workout for every domain)
  const domainUnitTotals: Record<DevelopmentDomain, number> = {
    strength_muscular: 0,
    hip_mobility_resilience: 0,
    spine_thoracic_resilience: 0,
    cardiovascular_fitness: 0,
    movement_skills: 0,
  };

  let strengthUnits = 0;

  for (const item of extracted) {
    const { meta, doseFactor } = item;
    const isCardioEx = meta.activityType === 'cardio';
    const isRecoveryEx = meta.activityType === 'recovery';

    // Strength & Muscular Development: ONLY strength exercises that are NOT pure resilience-support-only
    // and NEVER walking / cardio / recovery.
    if (
      meta.activityType === 'strength' &&
      meta.developmentDomains.includes('strength_muscular') &&
      !meta.isResilienceSupport
    ) {
      domainUnitTotals.strength_muscular += doseFactor;
      strengthUnits += doseFactor;
    } else if (
      meta.activityType === 'strength' &&
      meta.developmentDomains.includes('strength_muscular') &&
      meta.isResilienceSupport
    ) {
      // Resilience-support strength work (e.g. light scapular/glute bridge) gives small partial strength support only
      domainUnitTotals.strength_muscular += doseFactor * 0.3;
      strengthUnits += doseFactor * 0.3;
    }

    // Hip Mobility & Resilience: ONLY exercises whose metadata explicitly includes hip_mobility_resilience
    if (meta.developmentDomains.includes('hip_mobility_resilience')) {
      const hipWeight =
        meta.primaryCategory === 'hip_mobility' ||
        meta.primaryCategory === 'calves' ||
        meta.primaryCategory === 'tibialis' ||
        meta.primaryCategory === 'foot_strength' ||
        meta.isResilienceSupport
          ? 1.0
          : 0.45;
      domainUnitTotals.hip_mobility_resilience += doseFactor * hipWeight;
    }

    // Spine & Thoracic Resilience: ONLY exercises explicitly tagged for spine_thoracic_resilience
    if (meta.developmentDomains.includes('spine_thoracic_resilience')) {
      const spineWeight =
        meta.primaryCategory === 'spine_thoracic_mobility' ||
        meta.primaryCategory === 'shoulder_stability' ||
        meta.primaryCategory === 'anti_extension' ||
        meta.primaryCategory === 'anti_rotation' ||
        meta.primaryCategory === 'lateral_trunk_stability'
          ? 1.0
          : 0.4;
      domainUnitTotals.spine_thoracic_resilience += doseFactor * spineWeight;
    }

    // Cardiovascular Fitness: ONLY cardio exercises
    if (isCardioEx || meta.developmentDomains.includes('cardiovascular_fitness')) {
      domainUnitTotals.cardiovascular_fitness += doseFactor * (isCardioEx ? 1.0 : 0.4);
    }

    // Movement Skills: ONLY skill exercises or explicit movement_skills domain
    if (meta.activityType === 'skill' || meta.developmentDomains.includes('movement_skills')) {
      const skillWeight = meta.activityType === 'skill' ? 1.0 : 0.45;
      domainUnitTotals.movement_skills += doseFactor * skillWeight;
    }

    // Pure recovery decompression still gives gentle spine/hip resilience support when tagged
    if (isRecoveryEx && meta.developmentDomains.length === 0) {
      domainUnitTotals.spine_thoracic_resilience += doseFactor * 0.35;
    }
  }

  const activeDomains = new Set<DevelopmentDomain>();
  const domainCredits: Partial<Record<DevelopmentDomain, number>> = {};

  const domainThresholds: Record<DevelopmentDomain, number> = {
    strength_muscular: 2.2, // ~2-3 solid strength exercises = 1.0 full strength session
    hip_mobility_resilience: 1.5,
    spine_thoracic_resilience: 1.5,
    cardiovascular_fitness: 0.85,
    movement_skills: 1.2,
  };

  for (const cfg of ALL_DEVELOPMENT_DOMAINS) {
    const rawUnits = domainUnitTotals[cfg.domain];
    if (rawUnits > 0.05) {
      const rawSessionShare = clamp(rawUnits / domainThresholds[cfg.domain], 0.15, 1.0);
      const boundedCredit = round2(Math.min(rawSessionShare, sessionWeight));
      domainCredits[cfg.domain] = boundedCredit;
      if (boundedCredit >= 0.25) {
        activeDomains.add(cfg.domain);
      }
    }
  }

  return {
    log,
    daysAgo,
    sessionScale: scale,
    sessionWeight,
    exercises: extracted,
    isLegacyWithoutDetails,
    isUnconfirmedSession,
    activeDomains,
    hasStrengthWork: strengthUnits >= 0.75,
    strengthUnits: round2(strengthUnits),
    domainCredits,
  };
}

function getPullEquipmentLimitations(ownedEquipment: EquipmentId[]): {
  horizontalPullLimited: boolean;
  verticalPullLimited: boolean;
  notices: EquipmentLimitationNotice[];
} {
  const availableMeta = getAvailableCatalogMetadata(ownedEquipment);
  const hasHorizontalPullStrength = availableMeta.some(
    m =>
      isPullingStrengthExercise(m) &&
      (m.primaryCategory === 'horizontal_pull' ||
        m.secondaryCategories.some(s => s.category === 'horizontal_pull' && s.weight >= 0.5))
  );
  const hasVerticalPullStrength = availableMeta.some(
    m =>
      isPullingStrengthExercise(m) &&
      (m.primaryCategory === 'vertical_pull' ||
        m.secondaryCategories.some(s => s.category === 'vertical_pull' && s.weight >= 0.5))
  );

  const notices: EquipmentLimitationNotice[] = [];

  if (!hasHorizontalPullStrength) {
    notices.push({
      category: 'horizontal_pull',
      labelHr: 'Horizontalno povlačenje (leđa)',
      noteHr:
        'S trenutnom opremom nedostaje prava opcija za snagu horizontalnog povlačenja (npr. elastična traka, šipka, bučice ili karike). Sustav zato ne izmišlja neizvedive vježbe — ovo ostaje ograničenje opreme dok se traka/oprema ne doda ili ne riješi u Fazi 3.',
    });
  }

  if (!hasVerticalPullStrength) {
    notices.push({
      category: 'vertical_pull',
      labelHr: 'Vertikalno povlačenje (lat)',
      noteHr:
        'Bez šipke za zgibove, karika ili sigurnog gornjeg sidrišta za jaču traku, pravo vertikalno povlačenje snage nije dostupno kod kuće (otvorena lagana traka bez sidrišta služi za kontrolu lopatica, ne kao ekvivalent zgibova). Označeno kao ograničenje opreme.',
    });
  }

  return {
    horizontalPullLimited: !hasHorizontalPullStrength,
    verticalPullLimited: !hasVerticalPullStrength,
    notices,
  };
}

/**
 * Computes the complete Training Balance Report across all 23 movement/muscle categories
 * and all 5 separate Development Domains over rolling 7-day and 28-day windows.
 */
export function computeTrainingBalance(
  workoutLogs: WorkoutLog[],
  asOfDate: string,
  ownedEquipment?: EquipmentId[] | null
): TrainingBalanceReport {
  const normalizedEquipment = normalizeUserEquipmentInventory(
    ownedEquipment ?? DEFAULT_USER_EQUIPMENT
  );

  const relevantLogs = dedupeWorkoutLogsByCanonicalIdentity(workoutLogs).filter(
    l => l.dateKey <= asOfDate
  );

  // Session breakdown in rolling 7 days (daysAgo in [0..6])
  const sessionBreakdown7d = {
    full: 0,
    abbreviated: 0,
    micro: 0,
    singleActivity: 0,
    restDays: 0,
    skipped: 0,
    unconfirmedSessions: 0,
    legacyWithoutDetails: 0,
  };

  const analyzedCompleted: AnalyzedLogExecution[] = [];
  const completedDates = new Set(
    relevantLogs.filter(log => log.status === 'completed').map(log => log.dateKey)
  );
  const countedRestDates = new Set<string>();

  for (const log of relevantLogs) {
    const daysAgo = diffDaysBetweenDateKeys(asOfDate, log.dateKey);
    if (daysAgo < 0) continue;

    if (daysAgo <= 6) {
      if (log.status === 'rest_day') {
        if (!completedDates.has(log.dateKey) && !countedRestDates.has(log.dateKey)) {
          sessionBreakdown7d.restDays += 1;
          countedRestDates.add(log.dateKey);
        }
        continue;
      }
      if (log.status === 'skipped') {
        sessionBreakdown7d.skipped += 1;
        continue;
      }
    }

    if (log.status === 'completed') {
      const analyzed = analyzeCompletedLogExecution(log, asOfDate);
      if (analyzed) {
        analyzedCompleted.push(analyzed);
        if (daysAgo <= 6) {
          if (analyzed.isUnconfirmedSession && analyzed.exercises.length === 0) {
            sessionBreakdown7d.unconfirmedSessions += 1;
          } else if (analyzed.isLegacyWithoutDetails) {
            sessionBreakdown7d.legacyWithoutDetails += 1;
          } else if (analyzed.sessionScale === 'full_session') {
            sessionBreakdown7d.full += 1;
          } else if (analyzed.sessionScale === 'abbreviated_session') {
            sessionBreakdown7d.abbreviated += 1;
          } else if (analyzed.sessionScale === 'micro_session') {
            sessionBreakdown7d.micro += 1;
          } else {
            sessionBreakdown7d.singleActivity += 1;
          }
        }
      }
    }
  }

  // Per-category accumulators
  interface CatAccum {
    lastTrainedDate: string | null;
    exposures7dDates: Set<string>;
    exposures28dDates: Set<string>;
    workUnits7d: number;
    workUnits28d: number;
    nonPullingPullUnits7d: number; // Scapular-only support units toward horizontal/vertical pull (strictly capped!)
    truePullingUnits7d: number;
    knownVolume7dSum: number;
    hasAnyKnownVolume7d: boolean;
    rpeValues7d: number[];
    painValues7d: number[];
    difficulties7d: Array<'too_easy' | 'just_right' | 'too_hard'>;
  }

  const accMap = {} as Record<BalanceCategory, CatAccum>;
  for (const cfg of ALL_BALANCE_CATEGORIES) {
    accMap[cfg.category] = {
      lastTrainedDate: null,
      exposures7dDates: new Set<string>(),
      exposures28dDates: new Set<string>(),
      workUnits7d: 0,
      workUnits28d: 0,
      nonPullingPullUnits7d: 0,
      truePullingUnits7d: 0,
      knownVolume7dSum: 0,
      hasAnyKnownVolume7d: false,
      rpeValues7d: [],
      painValues7d: [],
      difficulties7d: [],
    };
  }

  let truePullingStrengthUnits7d = 0;
  let scapularControlUnits7d = 0;
  const recentPainAlerts: string[] = [];

  for (const session of analyzedCompleted) {
    const { log, daysAgo, exercises } = session;
    const in7d = daysAgo >= 0 && daysAgo <= 6;
    const in28d = daysAgo >= 0 && daysAgo <= 27;

    if (in7d && daysAgo <= 2 && typeof log.painRating === 'number' && log.painRating >= 3) {
      const sorePart =
        log.metrics?.soreAreas && log.metrics.soreAreas.length > 0
          ? ` (${log.metrics.soreAreas.join(', ')})`
          : '';
      recentPainAlerts.push(
        `${log.dateKey}: zabilježena nelagoda ${log.painRating}/5 nakon "${log.title}"${sorePart}`
      );
    }

    const touchedCategoriesInSession = new Set<BalanceCategory>();
    const exerciseRpeByCategory = new Map<BalanceCategory, number[]>();
    const exercisePainByCategory = new Map<BalanceCategory, number[]>();

    if (in7d) {
      // Pain reports remain safety-relevant even when the user stopped and marked the exercise skipped.
      for (const record of log.performedExercises || []) {
        for (const event of record.painEvents || []) {
          for (const category of getBalanceCategoriesForBodyLocation(event.location)) {
            const values = exercisePainByCategory.get(category) || [];
            values.push(mapPainIntensityToLegacyRating(event.intensity));
            exercisePainByCategory.set(category, values);
          }
        }
      }
    }

    for (const ex of exercises) {
      const { meta, doseFactor, actualCount, measuredRpe } = ex;
      const isTruePull = isPullingStrengthExercise(meta);
      const isScapular = isScapularControlExercise(meta);

      if (in7d) {
        if (isTruePull) {
          truePullingStrengthUnits7d += doseFactor;
        }
        if (isScapular) {
          scapularControlUnits7d += doseFactor;
        }
      }

      const contributions: Array<{ category: BalanceCategory; weight: number; isPrimary: boolean }> = [
        { category: meta.primaryCategory, weight: 1.0, isPrimary: true },
        ...meta.secondaryCategories.map(sc => ({
          category: sc.category,
          weight: clamp(sc.weight, 0.1, 0.75),
          isPrimary: false,
        })),
      ];

      for (const contrib of contributions) {
        const bucket = accMap[contrib.category];
        if (!bucket) continue;

        const isPullCat =
          contrib.category === 'horizontal_pull' || contrib.category === 'vertical_pull';

        // STRICT RULE: Scapular control (Y-T-W, Prone Cobra, Wall Angels, etc.)
        // NEVER counts as full Pulling Strength. Cap non-pulling-strength credit on pull categories.
        let effectiveUnits = doseFactor * contrib.weight;
        if (isPullCat && !isTruePull) {
          effectiveUnits = Math.min(effectiveUnits, 0.2);
          if (in7d) {
            const remainingCap = Math.max(0, 0.35 - bucket.nonPullingPullUnits7d);
            effectiveUnits = Math.min(effectiveUnits, remainingCap);
            bucket.nonPullingPullUnits7d += effectiveUnits;
          }
        } else if (isPullCat && isTruePull && in7d) {
          bucket.truePullingUnits7d += effectiveUnits;
        }

        // Only update lastTrainedDate if the exercise gave meaningful credit (not a tiny scapular trickle for pull)
        const qualifiesAsRealExposure =
          contrib.isPrimary || contrib.weight >= 0.45 || (!isPullCat && effectiveUnits >= 0.35);

        if (qualifiesAsRealExposure && (!isPullCat || isTruePull)) {
          if (!bucket.lastTrainedDate || log.dateKey > bucket.lastTrainedDate) {
            bucket.lastTrainedDate = log.dateKey;
          }
          if (in7d) bucket.exposures7dDates.add(log.dateKey);
          if (in28d) bucket.exposures28dDates.add(log.dateKey);
        }

        if (in7d) {
          bucket.workUnits7d += effectiveUnits;
          if (contrib.isPrimary && actualCount !== null) {
            bucket.knownVolume7dSum += actualCount;
            bucket.hasAnyKnownVolume7d = true;
          }
        }
        if (in28d) {
          bucket.workUnits28d += effectiveUnits;
        }

        if (in7d && qualifiesAsRealExposure && (!isPullCat || isTruePull)) {
          touchedCategoriesInSession.add(contrib.category);
          if (measuredRpe !== null) {
            const list = exerciseRpeByCategory.get(contrib.category) || [];
            list.push(measuredRpe);
            exerciseRpeByCategory.set(contrib.category, list);
          }
          if ((!ex.painEvents || ex.painEvents.length === 0) && ex.measuredPainRating !== null && ex.measuredPainRating !== undefined) {
            const list = exercisePainByCategory.get(contrib.category) || [];
            list.push(ex.measuredPainRating);
            exercisePainByCategory.set(contrib.category, list);
          }
        }
      }
    }

    if (in7d) {
      const painAwareCategories = new Set<BalanceCategory>([...touchedCategoriesInSession, ...exercisePainByCategory.keys()]);
      for (const cat of painAwareCategories) {
        const bucket = accMap[cat];
        const perExRpes = exerciseRpeByCategory.get(cat);
        if (perExRpes && perExRpes.length > 0) {
          bucket.rpeValues7d.push(...perExRpes);
        } else if (typeof log.rpe === 'number' && !Number.isNaN(log.rpe)) {
          bucket.rpeValues7d.push(log.rpe);
        }
        const perExercisePain = exercisePainByCategory.get(cat);
        if (perExercisePain && perExercisePain.length > 0) {
          bucket.painValues7d.push(...perExercisePain);
        } else if (touchedCategoriesInSession.has(cat) && typeof log.painRating === 'number') {
          bucket.painValues7d.push(log.painRating);
        }
        if (log.difficultyFeedback) {
          bucket.difficulties7d.push(log.difficultyFeedback);
        }
      }
    }
  }

  // Equipment feasibility limitations
  const pullEqAudit = getPullEquipmentLimitations(normalizedEquipment);
  const limitationByCategory = new Map<BalanceCategory, EquipmentLimitationNotice>();
  for (const notice of pullEqAudit.notices) {
    limitationByCategory.set(notice.category, notice);
  }

  // Build final CategoryBalanceRecord for every one of the 23 categories
  const categories = {} as Record<BalanceCategory, CategoryBalanceRecord>;

  for (const cfg of ALL_BALANCE_CATEGORIES) {
    const bucket = accMap[cfg.category];
    const daysSince =
      bucket.lastTrainedDate !== null
        ? diffDaysBetweenDateKeys(asOfDate, bucket.lastTrainedDate)
        : null;
    const workUnits7d = round2(bucket.workUnits7d);
    const workUnits28d = round2(bucket.workUnits28d);
    const exposures7d = bucket.exposures7dDates.size;
    const exposures28d = bucket.exposures28dDates.size;

    const avgRpe7d =
      bucket.rpeValues7d.length > 0
        ? round2(
            bucket.rpeValues7d.reduce((s, v) => s + v, 0) / bucket.rpeValues7d.length
          )
        : null;
    const avgPainRating7d =
      bucket.painValues7d.length > 0
        ? round2(
            bucket.painValues7d.reduce((s, v) => s + v, 0) / bucket.painValues7d.length
          )
        : null;

    const isPullCat =
      cfg.category === 'horizontal_pull' || cfg.category === 'vertical_pull';

    // Program management thresholds (program indicators, NOT scientific physiological norms).
    // For pulling categories (horizontal_pull / vertical_pull), status is evaluated strictly
    // against TRUE pulling strength (`truePullingUnits7d`) so scapular control can never inflate it to 'balanced'.
    const statusBasisUnits = isPullCat ? round2(bucket.truePullingUnits7d) : workUnits7d;

    let status: CategoryCoverageStatus;
    if (statusBasisUnits >= cfg.highThreshold7d) {
      status = 'high_recent';
    } else if (statusBasisUnits >= cfg.targetUnits7d * 0.7) {
      status = 'balanced';
    } else if (statusBasisUnits > 0.15 || (daysSince !== null && daysSince < 7)) {
      status = 'underrepresented';
    } else {
      status = 'neglected';
    }

    // Transparent priority score (higher = more underrepresented & ready to train)
    const recencyTerm = daysSince === null ? 14 : Math.min(18, daysSince);
    const shortfall7d = Math.max(0, cfg.targetUnits7d - workUnits7d) * 7.5;
    const target28d = cfg.targetUnits7d * 3.6;
    const shortfall28d = Math.max(0, (target28d - workUnits28d) / Math.max(1, target28d)) * 5;
    const recentFatiguePenalty =
      daysSince !== null && daysSince <= 1
        ? -14
        : status === 'high_recent'
        ? -12
        : 0;
    const painCautionPenalty =
      avgPainRating7d !== null && avgPainRating7d >= 3 && daysSince !== null && daysSince <= 3
        ? -6
        : 0;

    const eqLimit = limitationByCategory.get(cfg.category);
    const priorityScore = round2(
      Math.max(
        0,
        recencyTerm + shortfall7d + shortfall28d + recentFatiguePenalty + painCautionPenalty
      )
    );

    categories[cfg.category] = {
      category: cfg.category,
      labelHr: cfg.labelHr,
      group: cfg.group,
      lastTrainedDate: bucket.lastTrainedDate,
      daysSinceLastTrained: daysSince,
      exposures7d,
      exposures28d,
      workUnits7d,
      workUnits28d,
      knownVolume7d: bucket.hasAnyKnownVolume7d ? Math.round(bucket.knownVolume7dSum) : null,
      avgRpe7d,
      avgPainRating7d,
      recentDifficulties7d: bucket.difficulties7d,
      status,
      priorityScore,
      ...(isPullCat ? { truePullingStrengthUnits7d: round2(bucket.truePullingUnits7d) } : {}),
      ...(eqLimit ? { hasEquipmentLimitation: true, limitationNoteHr: eqLimit.noteHr } : {}),
    };
  }

  // Build 5 separate Development Domain summaries
  const domains = {} as Record<DevelopmentDomain, DomainBalanceSummary>;

  for (const dCfg of ALL_DEVELOPMENT_DOMAINS) {
    let sessions7d = 0;
    let sessions28d = 0;
    let rawCompletedCount7d = 0;
    let lastTrainedDate: string | null = null;

    for (const session of analyzedCompleted) {
      const credit = session.domainCredits[dCfg.domain] || 0;
      if (credit <= 0) continue;

      if (session.daysAgo >= 0 && session.daysAgo <= 6) {
        sessions7d += credit;
        rawCompletedCount7d += 1;
      }
      if (session.daysAgo >= 0 && session.daysAgo <= 27) {
        sessions28d += credit;
      }
      if (!lastTrainedDate || session.log.dateKey > lastTrainedDate) {
        lastTrainedDate = session.log.dateKey;
      }
    }

    sessions7d = round2(sessions7d);
    sessions28d = round2(sessions28d);
    const daysSince =
      lastTrainedDate !== null ? diffDaysBetweenDateKeys(asOfDate, lastTrainedDate) : null;

    let status: CategoryCoverageStatus;
    if (sessions7d >= dCfg.targetSessions7d * 1.45) {
      status = 'high_recent';
    } else if (sessions7d >= dCfg.targetSessions7d * 0.75) {
      status = 'balanced';
    } else if (sessions7d > 0.2) {
      status = 'underrepresented';
    } else {
      status = 'neglected';
    }

    const targetLabel = dCfg.optionalBonusTarget7d
      ? `${dCfg.targetSessions7d} (+${dCfg.optionalBonusTarget7d}. opc.)`
      : `${dCfg.targetSessions7d}`;

    const summaryHr =
      sessions7d === 0
        ? `Nije trenirano u zadnjih 7 dana (cilj: ${targetLabel} / 7d).`
        : `${sessions7d} ekv. sesija u 7 dana (cilj: ${targetLabel}).`;

    domains[dCfg.domain] = {
      domain: dCfg.domain,
      labelHr: dCfg.labelHr,
      targetSessions7d: dCfg.targetSessions7d,
      ...(dCfg.optionalBonusTarget7d ? { optionalBonusTarget7d: dCfg.optionalBonusTarget7d } : {}),
      sessions7d,
      sessions28d,
      rawCompletedCount7d,
      lastTrainedDate,
      daysSinceLastTrained: daysSince,
      status,
      summaryHr,
    };
  }

  // Underrepresented & high-load category lists
  const allCatRecords = Object.values(categories);
  const underrepresentedCategories = allCatRecords
    .filter(c => c.status === 'neglected' || c.status === 'underrepresented')
    .sort((a, b) => b.priorityScore - a.priorityScore);

  const highLoadCategories = allCatRecords
    .filter(c => c.status === 'high_recent')
    .sort((a, b) => b.workUnits7d - a.workUnits7d);

  // Pulling Audit summary (explicitly separates Scapular Control vs True Pulling Strength)
  const truePullRounded = round2(truePullingStrengthUnits7d);
  const scapularRounded = round2(scapularControlUnits7d);
  const isTruePullingUnderrepresented = truePullRounded < 0.9;
  const isPullingEquipmentLimited =
    pullEqAudit.horizontalPullLimited && pullEqAudit.verticalPullLimited;

  let pullingNoteHr: string;
  if (truePullRounded === 0 && scapularRounded > 0) {
    pullingNoteHr = isPullingEquipmentLimited
      ? 'Odrađena je kontrola lopatica (scapular control), ali nedostaje pravo povlačenje snage (ograničeno bez trake ili šipke).'
      : 'Odrađena je kontrola lopatica (Y-T-W / stabilizacija), ali pravo povlačenje snage još nije zastupljeno — preporuka ubaciti veslanje ili povlačenje elastičnom trakom.';
  } else if (isTruePullingUnderrepresented) {
    pullingNoteHr = isPullingEquipmentLimited
      ? 'Povlačenje snage je slabije zastupljeno i ograničeno dostupnom opremom kod kuće.'
      : 'Pravo povlačenje za leđa je slabije zastupljeno u zadnjih 7 dana u odnosu na potiske.';
  } else {
    pullingNoteHr = 'Pravo povlačenje za leđa i kontrola lopatica su dobro zastupljeni u zadnjih 7 dana.';
  }

  const pullingAudit: PullingAuditSummary = {
    truePullingStrengthUnits7d: truePullRounded,
    scapularControlUnits7d: scapularRounded,
    isTruePullingUnderrepresented,
    isPullingEquipmentLimited,
    noteHr: pullingNoteHr,
  };

  return {
    asOfDate,
    categories,
    domains,
    underrepresentedCategories,
    highLoadCategories,
    pullingAudit,
    equipmentLimitations: pullEqAudit.notices,
    sessionBreakdown7d,
    recentPainAlerts,
  };
}
