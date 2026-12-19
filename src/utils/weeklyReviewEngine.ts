import {
  CategoryCoverageStatus,
  ChallengeId,
  DevelopmentDomain,
  StrengthQueueSlot,
  StrengthQueueState,
  TrainingBalanceReport,
  UserProgression,
  WorkoutLog,
  WorkoutType,
} from '../types/workout';
import {
  getExerciseMetadata,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { getZagrebDateString, getZagrebWeekId } from './dateUtils';
import {
  addDaysToDateKey,
  CHALLENGE_MAP,
  evaluateChallengeProgress,
  isConfirmedActivityLog,
  normalizeChallengeState,
} from './challengeEngine';
import {
  evaluateExerciseProgression,
  extractVerifiedExerciseExposures,
  VerifiedExerciseExposure,
} from './exerciseProgression';
import { isStandaloneTataModeLog } from './tataModeEngine';
import {
  ALL_DEVELOPMENT_DOMAINS,
  analyzeCompletedLogExecution,
  computeTrainingBalance,
  diffDaysBetweenDateKeys,
} from './trainingBalanceEngine';
import {
  computeStrengthQueueState,
  SLOT_LABELS_HR,
} from './trainingQueueEngine';
import {
  computeRawWorkoutXp,
  computeXpReconciliation,
  getWorkoutLogKey,
  WEEKLY_BALANCE_REQUIRED_DOMAINS,
  WEEKLY_CONSISTENCY_REQUIRED_DAYS,
  XpLevelInfo,
} from './xpEngine';

// ============================================================================
// TATAFIT 2.0 – KORAK 3B.3: WEEKLY REVIEW ENGINE
// Pure, deterministic, read-only weekly review built directly on top of
// existing WorkoutLog, Training Balance Engine, Rolling Training Queue,
// Exercise Progression, XP Engine Lite, and Challenge Engine.
// Zero extra storage, zero duplicated balance/XP formulas.
// ============================================================================

export type TrendDirection = 'up' | 'down' | 'same' | 'no_activity';

export interface WeeklyReviewWindow {
  weekOffset: number;
  startDateKey: string;
  endDateKey: string;
  prevStartDateKey: string;
  prevEndDateKey: string;
  labelHr: string;
}

export interface ActivityPeriodMetrics {
  confirmedActivities: number;
  activeDays: number;
  totalDurationMinutes: number | null;
  reliableDurationCount: number;
  hasReliableDuration: boolean;
  isDurationPartial: boolean;
}

export interface WeeklyActivitySummary {
  current: ActivityPeriodMetrics;
  previous: ActivityPeriodMetrics;
  activitiesDelta: number;
  activeDaysDelta: number;
  durationMinutesDelta: number | null;
  trend: TrendDirection;
}

export interface WeeklyPillarComparison {
  domain: DevelopmentDomain;
  labelEn: string;
  labelHr: string;
  currentSessions7d: number;
  previousSessions7d: number;
  deltaSessions7d: number;
  currentCompletedCount7d: number;
  previousCompletedCount7d: number;
  status: CategoryCoverageStatus;
  direction: TrendDirection;
  daysSinceLastTrained: number | null;
}

export interface WeeklyPillarsSummary {
  pillars: WeeklyPillarComparison[];
  coveredPillarsCount: number;
  previousCoveredPillarsCount: number;
  mostRepresented: WeeklyPillarComparison | null;
  leastRepresented: WeeklyPillarComparison | null;
  underrepresentedDomains: DevelopmentDomain[];
}

export type WeeklyExerciseProgressStatus = 'improved' | 'maintained' | 'caution';

export interface WeeklyExerciseProgressItem {
  exerciseId: string;
  exerciseName: string;
  status: WeeklyExerciseProgressStatus;
  latestDateKey: string;
  previousDateKey: string;
  exposuresCount: number;
  latestCount?: number;
  previousCount?: number;
  latestSets?: number;
  previousSets?: number;
  latestRpe?: number;
  previousRpe?: number;
  latestPainRating?: number;
  evidenceSummaryHr: string;
}

export interface WeeklyExerciseProgressionSummary {
  hasComparableData: boolean;
  items: WeeklyExerciseProgressItem[];
  totalEvaluatedCount: number;
  unavailableReasonHr: string | null;
}

export interface WeeklyCompletedChallengeItem {
  id: string;
  challengeId: ChallengeId;
  title: string;
  completedDateKey: string;
  xpReward: number;
}

export interface WeeklyActiveChallengeItem {
  id: string;
  challengeId: ChallengeId;
  title: string;
  conditionHr: string;
  progress: number;
  target: number;
  unitLabelHr: string;
  remainingDays: number;
  xpReward: number;
}

export interface WeeklyXpAndChallengesSummary {
  xpEarned7d: number;
  previousXpEarned7d: number;
  xpDelta7d: number;
  activityXp7d: number;
  bonusXp7d: number;
  challengeXp7d: number;
  levelInfo: XpLevelInfo;
  completedChallengesInWindow: WeeklyCompletedChallengeItem[];
  activeChallenges: WeeklyActiveChallengeItem[];
}

export interface WeeklyNextWeekRecommendation {
  headlineHr: string;
  actionStepsHr: string[];
  rationaleHr: string;
  focusPillar: DevelopmentDomain | null;
  nextStrengthSlot: StrengthQueueSlot;
  nextStrengthSlotLabelHr: string;
  hasPainCaution: boolean;
}

export interface WeeklyReviewReport {
  window: WeeklyReviewWindow;
  activity: WeeklyActivitySummary;
  pillars: WeeklyPillarsSummary;
  exerciseProgression: WeeklyExerciseProgressionSummary;
  xpAndChallenges: WeeklyXpAndChallengesSummary;
  recommendation: WeeklyNextWeekRecommendation;
}

export interface WeeklyReviewOptions {
  /** 0 = last 7 days ending on asOfDateKey, 1 = previous 7 days, etc. */
  weekOffset?: number;
}

interface PillarMeta {
  labelEn: string;
  labelHr: string;
  actionHintHr: string;
}

const PILLAR_META: Record<DevelopmentDomain, PillarMeta> = {
  strength_muscular: {
    labelEn: 'Strength & Muscular Development',
    labelHr: 'Snaga i mišićni razvoj',
    actionHintHr: 'glavni trening snage iz A/B/C rasporeda',
  },
  hip_mobility_resilience: {
    labelEn: 'Hip Mobility & Resilience',
    labelHr: 'Mobilnost i otpornost kukova',
    actionHintHr: '1–2× Hip Mobility ili Tata Mode Mobility Reset',
  },
  spine_thoracic_resilience: {
    labelEn: 'Spine & Thoracic Resilience',
    labelHr: 'Kralježnica i torakalna otpornost',
    actionHintHr: '1–2× Spine & Thoracic ili Tata Mode Spine & Hip Reset',
  },
  cardiovascular_fitness: {
    labelEn: 'Cardiovascular Fitness',
    labelHr: 'Kardiovaskularna kondicija',
    actionHintHr: '1–2× strukturirani cardio (hodanje, trčanje ili Tabata)',
  },
  movement_skills: {
    labelEn: 'Movement Skills',
    labelHr: 'Vještine pokreta',
    actionHintHr: '1× Animal Flow, Shadow Boxing ili BJJ Flow',
  },
};

const PILLAR_PRIORITY_ORDER: readonly DevelopmentDomain[] = [
  'strength_muscular',
  'hip_mobility_resilience',
  'spine_thoracic_resilience',
  'cardiovascular_fitness',
  'movement_skills',
];

const CONSISTENCY_ELIGIBLE_TYPES = new Set<WorkoutType>([
  'strength_a',
  'strength_b',
  'strength_c',
]);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatShortCroatianDate(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  const [, m, d] = parts;
  return `${Number(d)}.${Number(m)}.`;
}

function formatWindowLabelHr(startDateKey: string, endDateKey: string): string {
  const startYear = startDateKey.slice(0, 4);
  const endYear = endDateKey.slice(0, 4);
  if (startYear !== endYear) {
    return `${formatShortCroatianDate(startDateKey)}${startYear}. – ${formatShortCroatianDate(endDateKey)}${endYear}.`;
  }
  return `${formatShortCroatianDate(startDateKey)} – ${formatShortCroatianDate(endDateKey)}${endYear}.`;
}

/**
 * Computes deterministic, UTC-safe 7-day rolling windows (current 7d vs previous 7d).
 * Handles month boundaries, leap years, and year transitions cleanly.
 */
export function getWeeklyReviewWindow(
  asOfDateKey: string = getZagrebDateString(),
  weekOffset: number = 0
): WeeklyReviewWindow {
  const safeOffset = Math.max(0, Math.floor(Number.isFinite(weekOffset) ? weekOffset : 0));
  const endDateKey = addDaysToDateKey(asOfDateKey, -safeOffset * 7);
  const startDateKey = addDaysToDateKey(endDateKey, -6);
  const prevEndDateKey = addDaysToDateKey(startDateKey, -1);
  const prevStartDateKey = addDaysToDateKey(prevEndDateKey, -6);

  return {
    weekOffset: safeOffset,
    startDateKey,
    endDateKey,
    prevStartDateKey,
    prevEndDateKey,
    labelHr: formatWindowLabelHr(startDateKey, endDateKey),
  };
}

/**
 * Deduplicates WorkoutLogs by stable (dateKey__workoutId) key, preferring completed
 * and most recently timestamped entries.
 */
function deduplicateLogs(workoutLogs: WorkoutLog[]): WorkoutLog[] {
  const map = new Map<string, WorkoutLog>();
  for (const log of workoutLogs) {
    if (!log || !log.dateKey || !log.workoutId) continue;
    const key = getWorkoutLogKey(log);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, log);
      continue;
    }
    const existingCompleted = existing.status === 'completed';
    const nextCompleted = log.status === 'completed';
    if (!existingCompleted && nextCompleted) {
      map.set(key, log);
    } else if (existingCompleted === nextCompleted) {
      if ((log.completedAt || '') >= (existing.completedAt || '')) {
        map.set(key, log);
      }
    }
  }
  return Array.from(map.values());
}

/**
 * Extracts reliable duration in minutes strictly from recorded actual duration metrics
 * or positive durationMinutes. Returns null when no reliable duration was logged.
 */
function getReliableDurationMinutes(log: WorkoutLog): number | null {
  const sec = log.metrics?.actualDurationSec;
  if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) {
    return sec / 60;
  }
  if (
    typeof log.durationMinutes === 'number' &&
    Number.isFinite(log.durationMinutes) &&
    log.durationMinutes > 0
  ) {
    return log.durationMinutes;
  }
  return null;
}

function summarizeActivityPeriod(
  uniqueLogs: WorkoutLog[],
  startDateKey: string,
  endDateKey: string
): ActivityPeriodMetrics {
  const confirmedLogs = uniqueLogs.filter(
    log =>
      log.dateKey >= startDateKey &&
      log.dateKey <= endDateKey &&
      isConfirmedActivityLog(log)
  );

  const activeDaySet = new Set<string>();
  let durationSum = 0;
  let reliableDurationCount = 0;

  for (const log of confirmedLogs) {
    activeDaySet.add(log.dateKey);
    const dur = getReliableDurationMinutes(log);
    if (dur !== null) {
      durationSum += dur;
      reliableDurationCount += 1;
    }
  }

  const confirmedActivities = confirmedLogs.length;
  const hasReliableDuration = confirmedActivities > 0 && reliableDurationCount > 0;

  return {
    confirmedActivities,
    activeDays: activeDaySet.size,
    totalDurationMinutes: hasReliableDuration ? Math.round(durationSum) : null,
    reliableDurationCount,
    hasReliableDuration,
    isDurationPartial: hasReliableDuration && reliableDurationCount < confirmedActivities,
  };
}

function computeActivitySummary(
  uniqueLogs: WorkoutLog[],
  window: WeeklyReviewWindow
): WeeklyActivitySummary {
  const current = summarizeActivityPeriod(uniqueLogs, window.startDateKey, window.endDateKey);
  const previous = summarizeActivityPeriod(
    uniqueLogs,
    window.prevStartDateKey,
    window.prevEndDateKey
  );

  const activitiesDelta = current.confirmedActivities - previous.confirmedActivities;
  const activeDaysDelta = current.activeDays - previous.activeDays;
  const durationMinutesDelta =
    current.totalDurationMinutes !== null && previous.totalDurationMinutes !== null
      ? current.totalDurationMinutes - previous.totalDurationMinutes
      : null;

  let trend: TrendDirection = 'same';
  if (current.confirmedActivities === 0 && previous.confirmedActivities === 0) {
    trend = 'no_activity';
  } else if (activitiesDelta > 0 || (activitiesDelta === 0 && activeDaysDelta > 0)) {
    trend = 'up';
  } else if (activitiesDelta < 0 || (activitiesDelta === 0 && activeDaysDelta < 0)) {
    trend = 'down';
  }

  return {
    current,
    previous,
    activitiesDelta,
    activeDaysDelta,
    durationMinutesDelta,
    trend,
  };
}

function computePillarsSummary(
  currentBalance: TrainingBalanceReport,
  previousBalance: TrainingBalanceReport
): WeeklyPillarsSummary {
  const pillars: WeeklyPillarComparison[] = ALL_DEVELOPMENT_DOMAINS.map(cfg => {
    const domain = cfg.domain;
    const curr = currentBalance.domains[domain];
    const prev = previousBalance.domains[domain];
    const currentSessions7d = round2(curr.sessions7d);
    const previousSessions7d = round2(prev.sessions7d);
    const deltaSessions7d = round2(currentSessions7d - previousSessions7d);

    let direction: TrendDirection = 'same';
    if (currentSessions7d === 0 && previousSessions7d === 0) {
      direction = 'no_activity';
    } else if (deltaSessions7d >= 0.05) {
      direction = 'up';
    } else if (deltaSessions7d <= -0.05) {
      direction = 'down';
    }

    return {
      domain,
      labelEn: PILLAR_META[domain].labelEn,
      labelHr: PILLAR_META[domain].labelHr,
      currentSessions7d,
      previousSessions7d,
      deltaSessions7d,
      currentCompletedCount7d: curr.rawCompletedCount7d,
      previousCompletedCount7d: prev.rawCompletedCount7d,
      status: curr.status,
      direction,
      daysSinceLastTrained: curr.daysSinceLastTrained,
    };
  });

  const coveredPillarsCount = pillars.filter(p => p.currentSessions7d > 0).length;
  const previousCoveredPillarsCount = pillars.filter(p => p.previousSessions7d > 0).length;

  let mostRepresented: WeeklyPillarComparison | null = null;
  for (const p of pillars) {
    if (p.currentSessions7d <= 0) continue;
    if (
      !mostRepresented ||
      p.currentSessions7d > mostRepresented.currentSessions7d ||
      (p.currentSessions7d === mostRepresented.currentSessions7d &&
        p.currentCompletedCount7d > mostRepresented.currentCompletedCount7d)
    ) {
      mostRepresented = p;
    }
  }

  let leastRepresented: WeeklyPillarComparison | null = null;
  if (pillars.length > 0) {
    const sortedAsc = [...pillars].sort((a, b) => {
      if (a.currentSessions7d !== b.currentSessions7d) {
        return a.currentSessions7d - b.currentSessions7d;
      }
      const daysA = a.daysSinceLastTrained ?? 999;
      const daysB = b.daysSinceLastTrained ?? 999;
      if (daysA !== daysB) return daysB - daysA;
      return (
        PILLAR_PRIORITY_ORDER.indexOf(a.domain) -
        PILLAR_PRIORITY_ORDER.indexOf(b.domain)
      );
    });
    leastRepresented = sortedAsc[0];
  }

  const underrepresentedDomains = pillars
    .filter(p => p.status === 'neglected' || p.status === 'underrepresented')
    .sort((a, b) => {
      if (a.currentSessions7d !== b.currentSessions7d) {
        return a.currentSessions7d - b.currentSessions7d;
      }
      return (
        PILLAR_PRIORITY_ORDER.indexOf(a.domain) -
        PILLAR_PRIORITY_ORDER.indexOf(b.domain)
      );
    })
    .map(p => p.domain);

  return {
    pillars,
    coveredPillarsCount,
    previousCoveredPillarsCount,
    mostRepresented,
    leastRepresented,
    underrepresentedDomains,
  };
}

function qualityRank(quality?: 'clean' | 'solid' | 'compromised' | null): number {
  if (quality === 'clean') return 3;
  if (quality === 'solid') return 2;
  if (quality === 'compromised') return 1;
  return 0;
}

function formatQualityHr(quality?: 'clean' | 'solid' | 'compromised' | null): string {
  if (quality === 'clean') return 'čista izvedba';
  if (quality === 'solid') return 'solidna izvedba';
  if (quality === 'compromised') return 'kompromitirana tehnika';
  return '';
}

function hasStrictComparableEvidence(
  latest: VerifiedExerciseExposure,
  previous: VerifiedExerciseExposure
): {
  comparable: boolean;
  hasCount: boolean;
  hasSets: boolean;
  hasRpe: boolean;
  hasQuality: boolean;
  hasPainWarning: boolean;
} {
  const hasCount =
    typeof latest.actualCount === 'number' &&
    latest.actualCount > 0 &&
    typeof previous.actualCount === 'number' &&
    previous.actualCount > 0;
  const hasSets =
    typeof latest.completedSets === 'number' &&
    latest.completedSets > 0 &&
    typeof previous.completedSets === 'number' &&
    previous.completedSets > 0;
  const hasRpe =
    typeof latest.rpe === 'number' &&
    typeof previous.rpe === 'number';
  const hasQuality =
    Boolean(latest.executionQuality) && Boolean(previous.executionQuality);
  const hasPainWarning =
    (typeof latest.exercisePainRating === 'number' && latest.exercisePainRating >= 3) ||
    (typeof latest.sessionPainRating === 'number' && latest.sessionPainRating >= 3) ||
    latest.executionQuality === 'compromised';

  return {
    comparable: hasCount || hasSets || hasRpe || hasQuality || hasPainWarning,
    hasCount,
    hasSets,
    hasRpe,
    hasQuality,
    hasPainWarning,
  };
}

function resolveExerciseDisplayName(
  exerciseId: string,
  nameFromLogs: Map<string, string>
): string {
  const fromLog = nameFromLogs.get(exerciseId);
  if (fromLog && fromLog.trim().length > 0) return fromLog.trim();
  const meta = getExerciseMetadata(exerciseId);
  if (meta?.canonicalFamily) return meta.canonicalFamily.replace(/_/g, ' ');
  return exerciseId.replace(/_/g, ' ');
}

function computeExerciseProgressionSummary(
  uniqueLogs: WorkoutLog[],
  window: WeeklyReviewWindow
): WeeklyExerciseProgressionSummary {
  const windowConfirmedLogs = uniqueLogs.filter(
    log =>
      log.dateKey >= window.startDateKey &&
      log.dateKey <= window.endDateKey &&
      isConfirmedActivityLog(log) &&
      log.sessionConfirmedWithoutExerciseTracking !== true &&
      Array.isArray(log.performedExercises) &&
      log.performedExercises.length > 0
  );

  const candidateIds = new Set<string>();
  const nameFromLogs = new Map<string, string>();

  for (const log of windowConfirmedLogs) {
    for (const row of log.performedExercises || []) {
      if (row.status !== 'completed') continue;
      const exId = row.exerciseId;
      if (!exId) continue;
      candidateIds.add(exId);
      if (row.name && !nameFromLogs.has(exId)) {
        nameFromLogs.set(exId, row.name);
      }
    }
  }

  const items: WeeklyExerciseProgressItem[] = [];

  for (const exerciseId of candidateIds) {
    const exposures = extractVerifiedExerciseExposures(
      exerciseId,
      uniqueLogs,
      window.endDateKey
    );

    if (exposures.length < 2) continue;

    const latest = exposures[0];
    // Latest exposure must be inside the reviewed 7-day window
    if (latest.dateKey < window.startDateKey || latest.dateKey > window.endDateKey) {
      continue;
    }

    // Prefer the most recent earlier exposure that has comparable metrics
    const earlierExposures = exposures.slice(1);
    const previous =
      earlierExposures.find(ex => hasStrictComparableEvidence(latest, ex).comparable) ||
      earlierExposures[0];
    if (!previous) continue;

    const evidence = hasStrictComparableEvidence(latest, previous);
    // Strict guard: never conclude progression merely because a workout was repeated
    // or checkboxes were ticked without recorded sets, reps, RPE, quality, or pain feedback.
    if (!evidence.comparable) continue;

    const evalResult = evaluateExerciseProgression(
      exerciseId,
      uniqueLogs,
      window.endDateKey
    );

    const countDelta = evidence.hasCount
      ? latest.actualCount! - previous.actualCount!
      : 0;
    const setsDelta = evidence.hasSets
      ? latest.completedSets! - previous.completedSets!
      : 0;
    const rpeDelta = evidence.hasRpe
      ? round2(latest.rpe! - previous.rpe!)
      : 0;
    const qualityImproved =
      evidence.hasQuality &&
      qualityRank(latest.executionQuality) > qualityRank(previous.executionQuality);
    const qualityDropped =
      evidence.hasQuality &&
      qualityRank(latest.executionQuality) < qualityRank(previous.executionQuality);

    const latestPain =
      typeof latest.exercisePainRating === 'number'
        ? latest.exercisePainRating
        : typeof latest.sessionPainRating === 'number'
        ? latest.sessionPainRating
        : undefined;

    let status: WeeklyExerciseProgressStatus = 'maintained';
    if (
      evidence.hasPainWarning ||
      evalResult.action === 'hold_or_regress' ||
      qualityDropped ||
      (evidence.hasCount && countDelta < 0 && evidence.hasRpe && rpeDelta > 0)
    ) {
      status = 'caution';
    } else if (
      (evidence.hasCount && countDelta > 0 && (!evidence.hasSets || setsDelta >= 0)) ||
      (evidence.hasSets && setsDelta > 0 && (!evidence.hasCount || countDelta >= 0)) ||
      (evidence.hasRpe &&
        rpeDelta <= -0.5 &&
        (!evidence.hasCount || countDelta >= 0) &&
        (!evidence.hasSets || setsDelta >= 0)) ||
      (qualityImproved &&
        (!evidence.hasCount || countDelta >= 0) &&
        (!evidence.hasSets || setsDelta >= 0))
    ) {
      status = 'improved';
    } else {
      status = 'maintained';
    }

    const parts: string[] = [];
    if (evidence.hasSets) {
      const sign = setsDelta > 0 ? `+${setsDelta}` : `${setsDelta}`;
      parts.push(
        setsDelta !== 0
          ? `Serije: ${previous.completedSets} → ${latest.completedSets} (${sign})`
          : `Serije: ${latest.completedSets}`
      );
    }
    if (evidence.hasCount) {
      const sign = countDelta > 0 ? `+${countDelta}` : `${countDelta}`;
      parts.push(
        countDelta !== 0
          ? `Rezultat: ${previous.actualCount} → ${latest.actualCount} (${sign})`
          : `Rezultat: ${latest.actualCount}`
      );
    }
    if (evidence.hasRpe) {
      const sign = rpeDelta > 0 ? `+${rpeDelta}` : `${rpeDelta}`;
      parts.push(
        rpeDelta !== 0
          ? `RPE: ${previous.rpe} → ${latest.rpe} (${sign})`
          : `RPE: ${latest.rpe}`
      );
    } else if (typeof latest.rpe === 'number') {
      parts.push(`RPE: ${latest.rpe}`);
    }
    if (evidence.hasQuality) {
      if (latest.executionQuality !== previous.executionQuality) {
        parts.push(
          `Izvedba: ${formatQualityHr(previous.executionQuality)} → ${formatQualityHr(latest.executionQuality)}`
        );
      } else if (latest.executionQuality) {
        parts.push(`Izvedba: ${formatQualityHr(latest.executionQuality)}`);
      }
    } else if (latest.executionQuality === 'compromised') {
      parts.push('Kompromitirana tehnika');
    }
    if (typeof latest.exercisePainRating === 'number' && latest.exercisePainRating >= 3) {
      parts.push(`Bol pri vježbi: ${latest.exercisePainRating}/5`);
    } else if (typeof latest.sessionPainRating === 'number' && latest.sessionPainRating >= 3) {
      parts.push(`Bol na treningu: ${latest.sessionPainRating}/5`);
    }

    items.push({
      exerciseId,
      exerciseName: resolveExerciseDisplayName(exerciseId, nameFromLogs),
      status,
      latestDateKey: latest.dateKey,
      previousDateKey: previous.dateKey,
      exposuresCount: exposures.length,
      latestCount: latest.actualCount ?? undefined,
      previousCount: previous.actualCount ?? undefined,
      latestSets: latest.completedSets ?? undefined,
      previousSets: previous.completedSets ?? undefined,
      latestRpe: latest.rpe ?? undefined,
      previousRpe: previous.rpe ?? undefined,
      latestPainRating: latestPain,
      evidenceSummaryHr: parts.join(' · '),
    });
  }

  const statusOrder: Record<WeeklyExerciseProgressStatus, number> = {
    caution: 0,
    improved: 1,
    maintained: 2,
  };

  items.sort((a, b) => {
    const s = statusOrder[a.status] - statusOrder[b.status];
    if (s !== 0) return s;
    const d = b.latestDateKey.localeCompare(a.latestDateKey);
    if (d !== 0) return d;
    return a.exerciseName.localeCompare(b.exerciseName);
  });

  if (items.length === 0) {
    return {
      hasComparableData: false,
      items: [],
      totalEvaluatedCount: 0,
      unavailableReasonHr:
        'Napredak vježbi još nije moguće procijeniti — potrebna su barem 2 usporediva zapisa iste vježbe sa zabilježenim serijama, ponavljanjima, RPE-om ili kvalitetom izvedbe.',
    };
  }

  return {
    hasComparableData: true,
    items: items.slice(0, 6),
    totalEvaluatedCount: items.length,
    unavailableReasonHr: null,
  };
}

/**
 * Computes the exact ISO week end date (Sunday YYYY-MM-DD) for a weekId like "2026-W45".
 */
function getIsoWeekEndDateKey(weekId: string): string {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekId);
  if (!match) return getZagrebDateString();
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4DayNr = (jan4.getUTCDay() + 6) % 7;
  const week1Monday = new Date(jan4.getTime() - jan4DayNr * 86400000);
  const targetSunday = new Date(
    week1Monday.getTime() + ((week - 1) * 7 + 6) * 86400000
  );
  return targetSunday.toISOString().slice(0, 10);
}

/**
 * Deterministically maps each ISO weekly bonus (`wk_consistency:YYYY-Www` / `wk_balance:YYYY-Www`)
 * to the exact single dateKey on which the qualifying threshold was achieved, guaranteeing that
 * every weekly bonus belongs to exactly ONE 7-day rolling window (never double-counted).
 */
function resolveWeeklyBonusEarnedDates(
  uniqueLogs: WorkoutLog[]
): Map<string, string> {
  const result = new Map<string, string>();
  const confirmedByWeek = new Map<string, WorkoutLog[]>();

  for (const log of uniqueLogs) {
    if (!isConfirmedActivityLog(log)) continue;
    const weekId = getZagrebWeekId(log.dateKey);
    const list = confirmedByWeek.get(weekId) || [];
    list.push(log);
    confirmedByWeek.set(weekId, list);
  }

  for (const [weekId, weekLogs] of confirmedByWeek.entries()) {
    const sorted = [...weekLogs].sort((a, b) => {
      const cmp = a.dateKey.localeCompare(b.dateKey);
      if (cmp !== 0) return cmp;
      return (a.completedAt || '').localeCompare(b.completedAt || '');
    });

    const abcDates = new Set<string>();
    const coveredDomains = new Set<DevelopmentDomain>();
    const weekEndDateKey = getIsoWeekEndDateKey(weekId);

    for (const log of sorted) {
      const { isVerified } = computeRawWorkoutXp(log);
      if (!isVerified) continue;

      if (!isStandaloneTataModeLog(log) && CONSISTENCY_ELIGIBLE_TYPES.has(log.type)) {
        abcDates.add(log.dateKey);
        if (
          abcDates.size >= WEEKLY_CONSISTENCY_REQUIRED_DAYS &&
          !result.has(`wk_consistency:${weekId}`)
        ) {
          result.set(`wk_consistency:${weekId}`, log.dateKey);
        }
      }

      const analyzed = analyzeCompletedLogExecution(log, weekEndDateKey);
      if (analyzed) {
        for (const domain of analyzed.activeDomains) {
          coveredDomains.add(domain);
        }
        if (
          coveredDomains.size >= WEEKLY_BALANCE_REQUIRED_DOMAINS &&
          !result.has(`wk_balance:${weekId}`)
        ) {
          result.set(`wk_balance:${weekId}`, log.dateKey);
        }
      }
    }
  }

  return result;
}

function sumXpInDateRange(
  breakdown: ReturnType<typeof computeXpReconciliation>['breakdown'],
  bonusEarnedDates: Map<string, string>,
  startDateKey: string,
  endDateKey: string
): {
  total: number;
  activity: number;
  bonus: number;
  challenge: number;
} {
  const seenEventIds = new Set<string>();
  let activity = 0;
  let bonus = 0;
  let challenge = 0;

  for (const item of breakdown) {
    if (!item || !item.eventId || item.xp <= 0) continue;
    if (seenEventIds.has(item.eventId)) continue;

    let attributedDateKey: string | undefined = item.dateKey;
    if (
      (item.kind === 'weekly_consistency' || item.kind === 'weekly_balance') &&
      item.weekId
    ) {
      attributedDateKey =
        bonusEarnedDates.get(item.eventId) || getIsoWeekEndDateKey(item.weekId);
    }

    if (!attributedDateKey) continue;
    if (attributedDateKey < startDateKey || attributedDateKey > endDateKey) continue;

    seenEventIds.add(item.eventId);
    if (item.kind === 'activity') {
      activity += item.xp;
    } else if (item.kind === 'challenge') {
      challenge += item.xp;
    } else {
      bonus += item.xp;
    }
  }

  return {
    total: activity + bonus + challenge,
    activity,
    bonus,
    challenge,
  };
}

function computeXpAndChallengesSummary(
  progression: UserProgression,
  uniqueLogs: WorkoutLog[],
  window: WeeklyReviewWindow
): WeeklyXpAndChallengesSummary {
  // Always read from existing XP Engine Lite (read-only) without mutating progression
  const reconciliation = computeXpReconciliation(progression, uniqueLogs);
  const bonusEarnedDates = resolveWeeklyBonusEarnedDates(uniqueLogs);

  const currXp = sumXpInDateRange(
    reconciliation.breakdown,
    bonusEarnedDates,
    window.startDateKey,
    window.endDateKey
  );
  const prevXp = sumXpInDateRange(
    reconciliation.breakdown,
    bonusEarnedDates,
    window.prevStartDateKey,
    window.prevEndDateKey
  );

  const challengeState = normalizeChallengeState(progression.challengeState);

  // Completed challenges within the reviewed 7-day window (deduplicated by instance ID)
  const completedSeen = new Set<string>();
  const completedChallengesInWindow: WeeklyCompletedChallengeItem[] = [];
  for (const record of challengeState.history) {
    if (record.status !== 'completed') continue;
    const doneDate = record.completedDateKey || record.endedDateKey;
    if (!doneDate || doneDate < window.startDateKey || doneDate > window.endDateKey) {
      continue;
    }
    if (completedSeen.has(record.id)) continue;
    completedSeen.add(record.id);

    const def = CHALLENGE_MAP[record.challengeId];
    completedChallengesInWindow.push({
      id: record.id,
      challengeId: record.challengeId,
      title: def.title,
      completedDateKey: doneDate,
      xpReward: def.xpReward,
    });
  }
  completedChallengesInWindow.sort((a, b) =>
    b.completedDateKey.localeCompare(a.completedDateKey)
  );

  // Active challenges evaluated strictly up to window.endDateKey
  const logsUpToEnd = uniqueLogs.filter(l => l.dateKey <= window.endDateKey);
  const activeChallenges: WeeklyActiveChallengeItem[] = challengeState.active
    .filter(item => item.startDateKey <= window.endDateKey)
    .map(item => {
      const def = CHALLENGE_MAP[item.challengeId];
      const evaluation = evaluateChallengeProgress(item, logsUpToEnd);
      const remainingDays = Math.max(
        0,
        diffDaysBetweenDateKeys(item.endDateKey, window.endDateKey) + 1
      );
      return {
        id: item.id,
        challengeId: item.challengeId,
        title: def.title,
        conditionHr: def.conditionHr,
        progress: evaluation.progress,
        target: evaluation.target,
        unitLabelHr: def.unitLabelHr,
        remainingDays,
        xpReward: def.xpReward,
      };
    });

  return {
    xpEarned7d: currXp.total,
    previousXpEarned7d: prevXp.total,
    xpDelta7d: currXp.total - prevXp.total,
    activityXp7d: currXp.activity,
    bonusXp7d: currXp.bonus,
    challengeXp7d: currXp.challenge,
    levelInfo: reconciliation.levelInfo,
    completedChallengesInWindow,
    activeChallenges,
  };
}

function buildNextWeekRecommendation(
  uniqueLogs: WorkoutLog[],
  window: WeeklyReviewWindow,
  activity: WeeklyActivitySummary,
  pillars: WeeklyPillarsSummary,
  exerciseProgression: WeeklyExerciseProgressionSummary,
  currentBalance: TrainingBalanceReport,
  queueState: StrengthQueueState
): WeeklyNextWeekRecommendation {
  const nextSlot = queueState.nextNaturalSlot;
  const nextSlotLabelHr = SLOT_LABELS_HR[nextSlot];

  const cautionExercises = exerciseProgression.items.filter(i => i.status === 'caution');
  const improvedExercises = exerciseProgression.items.filter(i => i.status === 'improved');

  // Inspect confirmed logs in the reviewed 7-day window for explicit pain signals
  const windowConfirmedLogs = uniqueLogs.filter(
    log =>
      log.dateKey >= window.startDateKey &&
      log.dateKey <= window.endDateKey &&
      isConfirmedActivityLog(log)
  );

  const highPainLogs = windowConfirmedLogs
    .filter(l => typeof l.painRating === 'number' && l.painRating >= 4)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  const moderatePainLogs = windowConfirmedLogs.filter(
    l => typeof l.painRating === 'number' && l.painRating === 3
  );

  const highPainSoreAreas = highPainLogs
    .flatMap(l => l.metrics?.soreAreas || [])
    .filter(Boolean);

  const hasPainCaution =
    highPainLogs.length > 0 ||
    cautionExercises.some(i => (i.latestPainRating ?? 0) >= 3);

  const primaryUnderrepresented =
    pillars.underrepresentedDomains[0] ?? pillars.leastRepresented?.domain ?? null;

  // Case 1: Pain / overload caution takes top priority
  if (hasPainCaution) {
    const focusPillar: DevelopmentDomain =
      pillars.underrepresentedDomains.includes('spine_thoracic_resilience')
        ? 'spine_thoracic_resilience'
        : pillars.underrepresentedDomains.includes('hip_mobility_resilience')
        ? 'hip_mobility_resilience'
        : 'spine_thoracic_resilience';

    const painAreaText =
      highPainSoreAreas.length > 0
        ? Array.from(new Set(highPainSoreAreas)).join(', ')
        : cautionExercises[0]?.exerciseName
        ? `vježba ${cautionExercises[0].exerciseName}`
        : currentBalance.recentPainAlerts[0] || 'osjetljiva područja iz prošlog tjedna';

    const actionStepsHr: string[] = [
      `Prioritetno rasterećenje: ubaci 2× ${PILLAR_META[focusPillar].labelHr} (${PILLAR_META[focusPillar].actionHintHr}) prije teže snage.`,
      `Kada bol padne na ≤2/5, nastavi Rolling Queue treningom ${nextSlotLabelHr} s umjerenim naporom (RPE ≤7) i bez forsiranja maksimuma.`,
    ];

    if (cautionExercises[0]) {
      actionStepsHr.push(
        `Kod vježbe „${cautionExercises[0].exerciseName}“ zadrži postojeći volumen ili privremeno koristi lakšu varijantu dok izvedba ponovno ne bude čista.`
      );
    }

    return {
      headlineHr: `Rastereti zglobove (${painAreaText}) i otvori tjedan mobilnošću prije treninga ${nextSlotLabelHr}.`,
      actionStepsHr,
      rationaleHr: `Zabilježeni su signali povišene boli ili pada kvalitete izvedbe (${painAreaText}), stoga je kontrola simptoma važnija od podizanja opterećenja.`,
      focusPillar,
      nextStrengthSlot: nextSlot,
      nextStrengthSlotLabelHr: nextSlotLabelHr,
      hasPainCaution: true,
    };
  }

  // Case 2: Empty week (0 confirmed activities in last 7 days)
  if (activity.current.confirmedActivities === 0) {
    const focusPillar: DevelopmentDomain = 'strength_muscular';
    return {
      headlineHr: `Pokreni tjedan bez pritiska treningom ${nextSlotLabelHr} ili 5–8 min Tata Mode sesijom.`,
      actionStepsHr: [
        `Odradi trening ${nextSlotLabelHr} kao prvi korak povratka u ritam (ako nemaš 30 min, odradi 5–8 min Tata Mode).`,
        `Dodaj barem 1× ${PILLAR_META.hip_mobility_resilience.labelHr} ili ${PILLAR_META.spine_thoracic_resilience.labelHr} za kukove i kralježnicu.`,
        `Ciljaj barem 2–3 aktivna dana u idućih 7 dana kako bi vratio stabilan tempo bez preopterećenja.`,
      ],
      rationaleHr:
        'U zadnjih 7 dana nema potvrđenih aktivnosti — najučinkovitiji povratak je kratak, ostvariv početak uz nastavak postojeće Rolling Queue rotacije bez ikakvog zaostatka.',
      focusPillar,
      nextStrengthSlot: nextSlot,
      nextStrengthSlotLabelHr: nextSlotLabelHr,
      hasPainCaution: false,
    };
  }

  // Case 3: One or more underrepresented development pillars exist
  if (pillars.underrepresentedDomains.length > 0 && primaryUnderrepresented) {
    const focusMeta = PILLAR_META[primaryUnderrepresented];
    const focusPillarObj = pillars.pillars.find(p => p.domain === primaryUnderrepresented);
    const secondUnder = pillars.underrepresentedDomains[1]
      ? PILLAR_META[pillars.underrepresentedDomains[1]]
      : null;

    const actionStepsHr: string[] = [];

    if (primaryUnderrepresented === 'strength_muscular') {
      actionStepsHr.push(
        `Otvori tjedan glavnim treningom snage ${nextSlotLabelHr} i ciljaj 2–3 A/B/C treninga u idućih 7 dana.`
      );
      if (secondUnder) {
        actionStepsHr.push(
          `Dopuni tjedan s ${secondUnder.actionHintHr} (${secondUnder.labelHr}).`
        );
      }
    } else {
      actionStepsHr.push(
        `Ubaci ${focusMeta.actionHintHr} kako bi pokrio stup ${focusMeta.labelHr}.`
      );
      actionStepsHr.push(
        `Nastavi snagu po Rolling Queue rasporedu treningom ${nextSlotLabelHr}.`
      );
    }

    if (improvedExercises[0]) {
      actionStepsHr.push(
        `Na vježbi „${improvedExercises[0].exerciseName}“ potvrđen je napredak (${improvedExercises[0].evidenceSummaryHr}) — zadrži čistu tehniku i postupno učvrsti novu razinu.`
      );
    } else if (moderatePainLogs.length > 0) {
      actionStepsHr.push(
        'Zabilježena je blaga osjetljivost (3/5) — održi stabilan volumen bez naglog skoka intenziteta.'
      );
    } else if (currentBalance.pullingAudit.isTruePullingUnderrepresented) {
      actionStepsHr.push(
        'Pripazi na balans gornjih leđa: daj prednost vježbama povlačenja (veslanje/W-Hold/zgibovi) u odnosu na potiske.'
      );
    }

    const currCountText =
      focusPillarObj && focusPillarObj.currentSessions7d === 0
        ? 'nije bio zastupljen u zadnjih 7 dana'
        : `imao je nizak udio (${focusPillarObj?.currentSessions7d ?? 0} jed.) u zadnjih 7 dana`;

    return {
      headlineHr:
        primaryUnderrepresented === 'strength_muscular'
          ? `Fokus sljedećeg tjedna: ${focusMeta.labelHr} — kreni s treningom ${nextSlotLabelHr}.`
          : `Fokus sljedećeg tjedna: pojačaj ${focusMeta.labelHr} uz nastavak snage (${nextSlotLabelHr}).`,
      actionStepsHr,
      rationaleHr: `Stup ${focusMeta.labelHr} ${currCountText}, dok je u Rolling Queue rotaciji sljedeći prirodni trening ${nextSlotLabelHr}.`,
      focusPillar: primaryUnderrepresented,
      nextStrengthSlot: nextSlot,
      nextStrengthSlotLabelHr: nextSlotLabelHr,
      hasPainCaution: false,
    };
  }

  // Case 4: All 5 pillars covered — still concrete and actionable (never generic!)
  const lowestPillar = pillars.leastRepresented;
  const focusPillar = lowestPillar?.domain ?? 'strength_muscular';
  const actionStepsHr: string[] = [
    `Nastavi Rolling Queue rotaciju treningom ${nextSlotLabelHr}.`,
  ];
  if (lowestPillar) {
    actionStepsHr.push(
      `Dodaj jedan fokusiran termin za ${lowestPillar.labelHr} (${PILLAR_META[lowestPillar.domain].actionHintHr}), jer je imao najmanji udio među pokrivenim stupovima.`
    );
  }
  if (improvedExercises[0]) {
    actionStepsHr.push(
      `Učvrsti napredak na vježbi „${improvedExercises[0].exerciseName}“ (${improvedExercises[0].evidenceSummaryHr}) uz čistu tehniku.`
    );
  } else {
    actionStepsHr.push(
      'Zabilježi serije, ponavljanja i RPE kod ključnih vježbi kako bi sljedeći tjedni pregled precizno pratio realnu progresiju.'
    );
  }

  return {
    headlineHr: `Zadrži uravnotežen raspored: otvori tjedan treningom ${nextSlotLabelHr} i podrži ${PILLAR_META[focusPillar].labelHr}.`,
    actionStepsHr,
    rationaleHr: `Svi razvojni stupovi (${pillars.coveredPillarsCount}/5) bili su aktivni u zadnjih 7 dana — sljedeći konkretan korak je ${nextSlotLabelHr} uz održavanje ravnoteže opterećenja.`,
    focusPillar,
    nextStrengthSlot: nextSlot,
    nextStrengthSlotLabelHr: nextSlotLabelHr,
    hasPainCaution: false,
  };
}

/**
 * Generates the complete, deterministic Weekly Review report for a 7-day rolling window
 * ending on `asOfDateKey` (or shifted backwards by `weekOffset * 7` days).
 *
 * Strictly read-only: never mutates `progression`, `workoutLogs`, or any engine state.
 */
export function computeWeeklyReview(
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  asOfDateKey: string = getZagrebDateString(),
  options: WeeklyReviewOptions = {}
): WeeklyReviewReport {
  const window = getWeeklyReviewWindow(asOfDateKey, options.weekOffset ?? 0);
  const uniqueLogs = deduplicateLogs(workoutLogs);
  const ownedEquipment = normalizeUserEquipmentInventory(progression.equipmentInventory);

  // 1. Activity analysis (current 7d vs previous 7d)
  const activity = computeActivitySummary(uniqueLogs, window);

  // 2. Five development pillars strictly from existing Training Balance Engine
  const currentBalance = computeTrainingBalance(
    uniqueLogs,
    window.endDateKey,
    ownedEquipment
  );
  const previousBalance = computeTrainingBalance(
    uniqueLogs,
    window.prevEndDateKey,
    ownedEquipment
  );
  const pillars = computePillarsSummary(currentBalance, previousBalance);

  // 3. Evidence-strict exercise progression
  const exerciseProgression = computeExerciseProgressionSummary(uniqueLogs, window);

  // 4. XP, Level, and Challenges strictly from XP Engine Lite & Challenge Engine
  const xpAndChallenges = computeXpAndChallengesSummary(
    progression,
    uniqueLogs,
    window
  );

  // 5. Rolling Queue state as of the day right after window.endDateKey so workouts
  // completed ON window.endDateKey are properly accounted for in next week's slot.
  const queueState = computeStrengthQueueState(
    uniqueLogs,
    addDaysToDateKey(window.endDateKey, 1),
    currentBalance
  );

  const recommendation = buildNextWeekRecommendation(
    uniqueLogs,
    window,
    activity,
    pillars,
    exerciseProgression,
    currentBalance,
    queueState
  );

  return {
    window,
    activity,
    pillars,
    exerciseProgression,
    xpAndChallenges,
    recommendation,
  };
}
