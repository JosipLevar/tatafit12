import {
  BalanceCategory,
  CategoryBalanceRecord,
  CategoryCoverageStatus,
  CategoryGroupKey,
  DevelopmentDomain,
  DomainBalanceSummary,
  EquipmentId,
  EquipmentLimitationNotice,
  ExerciseMetadata,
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

export interface ExtractedExerciseExecution {
  exerciseId: string;
  meta: ExerciseMetadata;
  doseFactor: number;
  actualCount: number | null;
  hasVerifiedVolume: boolean;
}

export interface AnalyzedLogExecution {
  log: WorkoutLog;
  daysAgo: number;
  sessionScale: SessionScale;
  sessionWeight: number;
  exercises: ExtractedExerciseExecution[];
  isLegacyWithoutDetails: boolean;
  /** Distinct domains genuinely trained by the actual completed exercises in this log. */
  activeDomains: Set<DevelopmentDomain>;
  /** True only when actual completed strength exercises qualify as meaningful strength work. */
  hasStrengthWork: boolean;
  /** Total strength-exercise work units in this log (excluding walking/pure cardio/pure recovery). */
  strengthUnits: number;
  /** Per-domain share for this session (bounded 0..sessionWeight). */
  domainCredits: Partial<Record<DevelopmentDomain, number>>;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Classifies a completed log's scale (full, abbreviated, micro, single_activity) strictly
 * from actual performed/completed data — never blindly from the planned title.
 */
export function classifySessionScale(log: WorkoutLog): {
  scale: SessionScale;
  sessionWeight: number;
} {
  const performed = Array.isArray(log.performedExercises) ? log.performedExercises : null;
  const completedCount = performed
    ? performed.filter(p => p.status === 'completed').length
    : (log.completedExerciseIds || []).length;

  const plannedCount =
    (log.plannedExerciseIds && log.plannedExerciseIds.length > 0
      ? log.plannedExerciseIds.length
      : performed
      ? performed.length
      : completedCount) || 0;

  if (log.modeUsed === 'micro') {
    return { scale: 'micro_session', sessionWeight: 0.45 };
  }

  if (plannedCount >= 3 && completedCount === 1) {
    return { scale: 'single_activity', sessionWeight: 0.35 };
  }

  if (plannedCount >= 2 && completedCount > 0) {
    const ratio = completedCount / plannedCount;
    if (ratio < 0.35) {
      return { scale: 'single_activity', sessionWeight: 0.35 };
    }
    if (ratio < 0.75) {
      return { scale: 'abbreviated_session', sessionWeight: 0.65 };
    }
  }

  if (completedCount === 1 && log.durationMinutes > 0 && log.durationMinutes <= 8) {
    return { scale: 'micro_session', sessionWeight: 0.45 };
  }

  if (
    completedCount === 1 &&
    log.type !== 'walking_challenge' &&
    log.type !== 'running' &&
    log.type !== 'shadow_boxing'
  ) {
    return { scale: 'single_activity', sessionWeight: 0.45 };
  }

  if (log.durationMinutes > 0 && log.durationMinutes <= 8 && completedCount <= 2) {
    return { scale: 'micro_session', sessionWeight: 0.45 };
  }

  return { scale: 'full_session', sessionWeight: 1.0 };
}

/**
 * Extracts strictly the ACTUALLY PERFORMED exercises from a completed WorkoutLog.
 * - Schema v2: uses performedExercises where status === 'completed' (skipped exercises -> 0;
 *   replaced exercises -> replacement exercise metadata!).
 * - Legacy v1: uses completedExerciseIds conservatively without fabricating rep counts.
 * - Empty legacy logs: never invents muscle groups from the workout title!
 */
export function analyzeCompletedLogExecution(
  log: WorkoutLog,
  asOfDate: string
): AnalyzedLogExecution | null {
  if (log.status !== 'completed') return null;
  const daysAgo = diffDaysBetweenDateKeys(asOfDate, log.dateKey);
  if (daysAgo < 0) return null; // Ignore any future-dated logs relative to asOfDate

  const { scale, sessionWeight } = classifySessionScale(log);
  const intensityFactor =
    typeof log.rpe === 'number'
      ? log.rpe >= 8
        ? 1.12
        : log.rpe <= 5
        ? 0.85
        : 1.0
      : 1.0;

  const extracted: ExtractedExerciseExecution[] = [];
  let isLegacyWithoutDetails = false;

  if (Array.isArray(log.performedExercises) && log.performedExercises.length > 0) {
    const completedRows = log.performedExercises.filter(pe => pe.status === 'completed');
    for (const pe of completedRows) {
      const meta = getExerciseMetadata(pe.exerciseId);
      let baseSetFactor: number;
      if (meta.activityType === 'cardio' && (pe.plannedSets === 1 || pe.plannedSets === undefined)) {
        if (scale === 'micro_session') {
          baseSetFactor = 0.45;
        } else if (
          pe.exerciseId === 'walk_morning' ||
          pe.exerciseId === 'walk_afternoon' ||
          pe.exerciseId === 'walk_evening'
        ) {
          baseSetFactor = 0.42;
        } else if (
          pe.exerciseId === 'run_main_distance' &&
          typeof log.metrics?.actualDistanceKm === 'number' &&
          log.metrics.actualDistanceKm > 0
        ) {
          baseSetFactor = clamp(log.metrics.actualDistanceKm / 1.3, 0.75, 1.35);
        } else {
          baseSetFactor = 1.0;
        }
      } else {
        baseSetFactor =
          typeof pe.plannedSets === 'number' && pe.plannedSets > 0
            ? clamp(pe.plannedSets / 3, 0.35, 1.45)
            : scale === 'micro_session'
            ? 0.5
            : 1.0;
      }

      if (scale === 'micro_session') {
        baseSetFactor = Math.min(baseSetFactor, 0.55);
      }

      const doseFactor = round2(baseSetFactor * intensityFactor);
      const actualCount =
        typeof pe.actualCount === 'number' && pe.actualCount > 0 ? pe.actualCount : null;

      extracted.push({
        exerciseId: pe.exerciseId,
        meta,
        doseFactor,
        actualCount,
        hasVerifiedVolume: actualCount !== null || typeof pe.plannedSets === 'number',
      });
    }
  } else if (Array.isArray(log.completedExerciseIds) && log.completedExerciseIds.length > 0) {
    const conservativeDose =
      scale === 'micro_session' ? 0.5 : scale === 'single_activity' ? 0.65 : 0.85;
    for (const exId of log.completedExerciseIds) {
      const meta = getExerciseMetadata(exId);
      extracted.push({
        exerciseId: exId,
        meta,
        doseFactor: round2(conservativeDose * intensityFactor),
        actualCount: null, // Never invent reps/seconds for legacy logs!
        hasVerifiedVolume: false,
      });
    }
  } else {
    isLegacyWithoutDetails = true;
    // Only if verified cardio metrics (steps or distance) exist on an old cardio log,
    // credit aerobic_conditioning conservatively; NEVER fabricate strength muscle volume from a title!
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
      const stepFactor = clamp((log.metrics!.actualSteps! / 10000), 0.35, 1.25);
      extracted.push({
        exerciseId: 'walk_morning',
        meta,
        doseFactor: round2(stepFactor),
        actualCount: log.metrics!.actualSteps!,
        hasVerifiedVolume: true,
      });
    } else if (hasVerifiedRunning) {
      const meta = getExerciseMetadata('run_main_distance');
      const distFactor = clamp(log.metrics!.actualDistanceKm! / 1.5, 0.45, 1.4);
      extracted.push({
        exerciseId: 'run_main_distance',
        meta,
        doseFactor: round2(distFactor),
        actualCount: Math.round(log.metrics!.actualDistanceKm! * 1000),
        hasVerifiedVolume: true,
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
        'Bez šipke za zgibove, karika ili otvorene elastične trake vertikalno povlačenje snage nije potpuno dostupno kod kuće. Označeno kao ograničenje opreme (ne predlažu se neizvedivi zgibovi).',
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

  const relevantLogs = workoutLogs.filter(l => l.dateKey <= asOfDate);

  // Session breakdown in rolling 7 days (daysAgo in [0..6])
  const sessionBreakdown7d = {
    full: 0,
    abbreviated: 0,
    micro: 0,
    singleActivity: 0,
    restDays: 0,
    skipped: 0,
    legacyWithoutDetails: 0,
  };

  const analyzedCompleted: AnalyzedLogExecution[] = [];

  for (const log of relevantLogs) {
    const daysAgo = diffDaysBetweenDateKeys(asOfDate, log.dateKey);
    if (daysAgo < 0) continue;

    if (daysAgo <= 6) {
      if (log.status === 'rest_day') {
        sessionBreakdown7d.restDays += 1;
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
          if (analyzed.isLegacyWithoutDetails) {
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

    if (in7d && daysAgo <= 2 && log.painRating >= 3) {
      const sorePart =
        log.metrics?.soreAreas && log.metrics.soreAreas.length > 0
          ? ` (${log.metrics.soreAreas.join(', ')})`
          : '';
      recentPainAlerts.push(
        `${log.dateKey}: zabilježena nelagoda ${log.painRating}/5 nakon "${log.title}"${sorePart}`
      );
    }

    const touchedCategoriesInSession = new Set<BalanceCategory>();

    for (const ex of exercises) {
      const { meta, doseFactor, actualCount } = ex;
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
        }
      }
    }

    if (in7d) {
      for (const cat of touchedCategoriesInSession) {
        const bucket = accMap[cat];
        if (typeof log.rpe === 'number') {
          bucket.rpeValues7d.push(log.rpe);
        }
        if (typeof log.painRating === 'number') {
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

    let status: CategoryCoverageStatus;
    if (isPullCat && bucket.truePullingUnits7d < 0.45) {
      status = bucket.truePullingUnits7d === 0 && daysSince === null ? 'neglected' : 'underrepresented';
      if (daysSince === null || daysSince >= 7) {
        status = 'neglected';
      }
    } else if (workUnits7d >= cfg.highThreshold7d) {
      status = 'high_recent';
    } else if (workUnits7d >= cfg.targetUnits7d * 0.7) {
      status = 'balanced';
    } else if (workUnits7d > 0.15 || (daysSince !== null && daysSince < 7)) {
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
