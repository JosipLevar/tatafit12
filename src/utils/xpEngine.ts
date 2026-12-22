import {
  DevelopmentDomain,
  UserProgression,
  WorkoutLog,
  WorkoutType,
} from '../types/workout';
import { getZagrebDateString, getZagrebWeekId, isValidDateKey } from './dateUtils';
import {
  deriveMicroCompletionStatus,
  isStandaloneTataModeLog,
  parseTataModeCategoryFromWorkoutId,
} from './tataModeEngine';
import { analyzeCompletedLogExecution } from './trainingBalanceEngine';
import { getCanonicalWorkoutLogIdentity } from './workoutLogSanitizer';

// ============================================================================
// TATAFIT 2.0 – XP ENGINE LITE (Phase 4, Step 3B.1)
// Pure, deterministic, idempotent motivational XP & Level calculation.
// ============================================================================

export type XpActivityBucket =
  | 'strength'
  | 'cardio'
  | 'movement_skills'
  | 'mobility'
  | 'walking'
  | 'active_recovery'
  | 'benchmark'
  | 'tata_mode'
  | 'none';

export const MAIN_ACTIVITY_BASE_XP: Record<Exclude<XpActivityBucket, 'tata_mode' | 'none'>, number> = {
  strength: 120,
  cardio: 80,
  movement_skills: 75,
  mobility: 65,
  walking: 60,
  active_recovery: 25,
  benchmark: 120,
};

export const TATA_MODE_DURATION_XP: Record<3 | 5 | 8 | 10 | 15, number> = {
  3: 20,
  5: 30,
  8: 45,
  10: 55,
  15: 75,
};

export const DAILY_MAIN_XP_CAP = 220;
export const DAILY_TATA_MODE_XP_CAP = 90;
export const DAILY_MAX_STRENGTH_WORKOUTS_FOR_XP = 1;

export const WEEKLY_CONSISTENCY_BONUS_XP = 80;
export const WEEKLY_BALANCE_BONUS_XP = 60;
export const WEEKLY_CONSISTENCY_REQUIRED_DAYS = 3;
export const WEEKLY_BALANCE_REQUIRED_DOMAINS = 3;

const CONSISTENCY_ELIGIBLE_TYPES = new Set<WorkoutType>([
  'strength_a',
  'strength_b',
  'strength_c',
]);

export interface XpLevelInfo {
  level: number;
  totalXp: number;
  currentLevelStartXp: number;
  nextLevelStartXp: number;
  xpIntoLevel: number;
  xpRequiredForNextLevel: number;
  progressPercent: number;
}

export interface XpEventBreakdown {
  eventId: string;
  kind: 'activity' | 'weekly_consistency' | 'weekly_balance';
  xp: number;
  dateKey?: string;
  weekId?: string;
  bucket?: XpActivityBucket;
}

export interface XpReconciliationResult {
  xpBaseline: number;
  xpLegacyLogKeys: string[];
  xpLegacyCutoffDate?: string;
  xpMigratedAt?: string;
  xpLedger: Record<string, number>;
  earnedLedgerXp: number;
  totalXp: number;
  levelInfo: XpLevelInfo;
  breakdown: XpEventBreakdown[];
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

// ----------------------------------------------------------------------------
// Level Progression Formulas
// ----------------------------------------------------------------------------

/**
 * XP required to advance from `level` to `level + 1`:
 * 300 + (level - 1) * 120
 */
export function getXpForNextLevel(level: number): number {
  const safeLevel = Math.max(1, Math.floor(level));
  return 300 + (safeLevel - 1) * 120;
}

/**
 * Cumulative total XP required to reach `level`:
 * 60 * (level - 1) * (level + 3)
 * L1 = 0, L2 = 300, L3 = 720, L4 = 1260, L5 = 1920 ...
 */
export function getTotalXpForLevel(level: number): number {
  const safeLevel = Math.max(1, Math.floor(level));
  return 60 * (safeLevel - 1) * (safeLevel + 3);
}

/**
 * Computes deterministic level progress strictly from total XP.
 */
export function getLevelInfo(totalXp: number): XpLevelInfo {
  const safeXp = Math.max(0, Math.floor(Number.isFinite(totalXp) ? totalXp : 0));
  let level = Math.floor((-2 + Math.sqrt(16 + (4 * safeXp) / 60)) / 2) + 1;
  if (level < 1) level = 1;

  while (getTotalXpForLevel(level + 1) <= safeXp) {
    level += 1;
  }
  while (level > 1 && getTotalXpForLevel(level) > safeXp) {
    level -= 1;
  }

  const currentLevelStartXp = getTotalXpForLevel(level);
  const xpRequiredForNextLevel = getXpForNextLevel(level);
  const nextLevelStartXp = currentLevelStartXp + xpRequiredForNextLevel;
  const xpIntoLevel = safeXp - currentLevelStartXp;
  const progressPercent = Math.min(
    100,
    Math.max(0, Math.round((xpIntoLevel / xpRequiredForNextLevel) * 100))
  );

  return {
    level,
    totalXp: safeXp,
    currentLevelStartXp,
    nextLevelStartXp,
    xpIntoLevel,
    xpRequiredForNextLevel,
    progressPercent,
  };
}

// ----------------------------------------------------------------------------
// Event Identity & Activity Classification
// ----------------------------------------------------------------------------

/**
 * Historical XP key. Intentionally remains dateKey + workoutId so existing
 * xpLegacyLogKeys and persisted activity event IDs remain compatible.
 */
export function getWorkoutLogKey(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId'>
): string {
  return `${log.dateKey}__${log.workoutId}`;
}

/** Canonical record identity, distinct from the backward-compatible XP key. */
export function getWorkoutLogIdentityKey(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): string {
  return getCanonicalWorkoutLogIdentity(log);
}

/**
 * Existing sessions retain their historical activity event ID. When multiple
 * sessions share the same date/workoutId, only additional sessions receive a
 * sessionId suffix so they cannot collide.
 */
export function getActivityXpEventId(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>,
  includeSessionDisambiguator = false
): string {
  const base = `act:${getWorkoutLogKey(log)}`;
  return includeSessionDisambiguator && log.sessionId
    ? `${base}::sid:${log.sessionId}`
    : base;
}

export function getWeeklyConsistencyEventId(weekId: string): string {
  return `wk_consistency:${weekId}`;
}

export function getWeeklyBalanceEventId(weekId: string): string {
  return `wk_balance:${weekId}`;
}

/**
 * Merges historical persisted `ch:*` XP ledger entries from local and remote ledgers idempotently
 * so previously earned historical XP from retired Challenges is never lost or reduced across syncs.
 */
export function mergePersistedChallengeLedgerEntries(
  localLedger?: Record<string, number> | null,
  remoteLedger?: Record<string, number> | null
): Record<string, number> {
  const merged: Record<string, number> = {};
  const addValid = (ledger?: Record<string, number> | null) => {
    if (!ledger || typeof ledger !== 'object') return;
    for (const [key, val] of Object.entries(ledger)) {
      if (!key.startsWith('ch:') || key.length <= 3 || key.length > 180) continue;
      if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0 || val > 1000) continue;
      merged[key] = Math.floor(val);
    }
  };
  addValid(localLedger);
  addValid(remoteLedger);
  return merged;
}

export function classifyWorkoutXpBucket(log: WorkoutLog): XpActivityBucket {
  if (log.status !== 'completed') return 'none';
  if (isStandaloneTataModeLog(log)) return 'tata_mode';

  switch (log.type) {
    case 'strength_a':
    case 'strength_b':
    case 'strength_c':
    case 'strength_d':
    case 'calisthenics':
    case 'challenge':
    case 'pyramid':
    case 'isometrics':
    case 'emom':
    case 'core_challenge':
    case 'squat_challenge':
      return 'strength';
    case 'running':
    case 'tabata':
      return 'cardio';
    case 'animal_flow':
    case 'shadow_boxing':
    case 'bjj_flow':
      return 'movement_skills';
    case 'back_bulletproof':
    case 'hip_mobility':
    case 'spine_thoracic':
      return 'mobility';
    case 'walking_challenge':
      return 'walking';
    case 'recovery_choice':
      return 'active_recovery';
    case 'benchmark':
      return 'benchmark';
    default:
      return 'none';
  }
}

function getEffectiveDurationMinutes(log: WorkoutLog): number {
  const sec = log.metrics?.actualDurationSec;
  if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) {
    return sec / 60;
  }
  if (typeof log.durationMinutes === 'number' && Number.isFinite(log.durationMinutes) && log.durationMinutes > 0) {
    return log.durationMinutes;
  }
  return 0;
}

/**
 * Counts explicitly confirmed completed exercises (C) against all active planned exercises (T).
 * Both skipped and unconfirmed exercises stay in T so partial completion is strictly proportional.
 */
export function getExerciseCompletionCounts(log: WorkoutLog): { completed: number; total: number } {
  const plannedLen = Array.isArray(log.plannedExerciseIds) ? log.plannedExerciseIds.length : 0;

  if (Array.isArray(log.performedExercises) && log.performedExercises.length > 0) {
    let completed = 0;
    let skipped = 0;
    let unconfirmed = 0;

    for (const row of log.performedExercises) {
      if (row.status === 'completed') completed += 1;
      else if (row.status === 'skipped') skipped += 1;
      else if (row.status === 'unconfirmed') unconfirmed += 1;
      // 'replaced' rows are superseded original slots and do not inflate T
    }

    const activeTotal = completed + skipped + unconfirmed;
    return {
      completed,
      total: Math.max(activeTotal, plannedLen),
    };
  }

  if (plannedLen > 0) {
    const plannedSet = new Set(log.plannedExerciseIds);
    const completedIds = Array.isArray(log.completedExerciseIds)
      ? Array.from(new Set(log.completedExerciseIds)).filter(id => plannedSet.has(id))
      : [];
    return {
      completed: completedIds.length,
      total: plannedLen,
    };
  }

  if (Array.isArray(log.completedExerciseIds) && log.completedExerciseIds.length > 0) {
    const completed = new Set(log.completedExerciseIds).size;
    const skipped = Array.isArray(log.skippedExerciseIds) ? new Set(log.skippedExerciseIds).size : 0;
    return {
      completed,
      total: completed + skipped,
    };
  }

  return { completed: 0, total: 0 };
}

/**
 * Extracts planned Tata Mode duration tier (3 / 5 / 8 / 10 / 15 min) from workoutId or durationMinutes.
 */
export function extractTataModeDurationTier(log: WorkoutLog): 3 | 5 | 8 | 10 | 15 {
  const match = (log.workoutId || '').match(/_(\d+)m_/);
  if (match) {
    const parsed = Number(match[1]);
    if (parsed === 3 || parsed === 5 || parsed === 8 || parsed === 10 || parsed === 15) {
      return parsed;
    }
  }
  const dur = Math.round(getEffectiveDurationMinutes(log));
  if (dur >= 14) return 15;
  if (dur >= 10) return 10;
  if (dur >= 8) return 8;
  if (dur >= 5) return 5;
  return 3;
}

// ----------------------------------------------------------------------------
// Per-Log Raw XP Calculation (before daily caps)
// ----------------------------------------------------------------------------

function computeRunningRawXp(log: WorkoutLog, effectiveBase: number): number {
  const isMicro = log.modeUsed === 'micro';
  const actualKm =
    typeof log.metrics?.actualDistanceKm === 'number' && log.metrics.actualDistanceKm > 0
      ? log.metrics.actualDistanceKm
      : 0;
  const effectiveMin = getEffectiveDurationMinutes(log);
  const fullKm = isMicro
    ? 1.0
    : clamp(
        typeof log.metrics?.plannedDistanceKm === 'number' && log.metrics.plannedDistanceKm > 0
          ? log.metrics.plannedDistanceKm
          : 2.0,
        1.5,
        5.0
      );
  const fullMin = isMicro ? 10 : 20;
  const minKm = 0.5;
  const minMin = isMicro ? 5 : 10;

  if (actualKm >= minKm || effectiveMin >= minMin) {
    const kmRatio = actualKm > 0 ? clamp(actualKm / fullKm, 0, 1) : 0;
    const timeRatio = effectiveMin > 0 ? clamp(effectiveMin / fullMin, 0, 1) : 0;
    return Math.round(effectiveBase * Math.max(kmRatio, timeRatio));
  }

  return 0;
}

function computeWalkingRawXp(log: WorkoutLog, effectiveBase: number): number {
  const isMicro = log.modeUsed === 'micro';
  const actualSteps =
    typeof log.metrics?.actualSteps === 'number' && log.metrics.actualSteps > 0
      ? log.metrics.actualSteps
      : 0;
  const actualKm =
    typeof log.metrics?.actualDistanceKm === 'number' && log.metrics.actualDistanceKm > 0
      ? log.metrics.actualDistanceKm
      : 0;
  const effectiveMin = getEffectiveDurationMinutes(log);

  const fullSteps = isMicro
    ? 2500
    : clamp(
        typeof log.metrics?.plannedSteps === 'number' && log.metrics.plannedSteps > 0
          ? log.metrics.plannedSteps
          : 7000,
        5000,
        10000
      );
  const fullKm = isMicro ? 1.8 : 5.0;
  const fullMin = isMicro ? 20 : 45;

  const minSteps = isMicro ? 1000 : 2000;
  const minKm = isMicro ? 0.7 : 1.5;
  const minMin = isMicro ? 8 : 15;

  if (actualSteps >= minSteps || actualKm >= minKm || effectiveMin >= minMin) {
    const stepsRatio = actualSteps > 0 ? clamp(actualSteps / fullSteps, 0, 1) : 0;
    const kmRatio = actualKm > 0 ? clamp(actualKm / fullKm, 0, 1) : 0;
    const timeRatio = effectiveMin > 0 ? clamp(effectiveMin / fullMin, 0, 1) : 0;
    return Math.round(effectiveBase * Math.max(stepsRatio, kmRatio, timeRatio));
  }

  return 0;
}

function computeActiveRecoveryRawXp(log: WorkoutLog, effectiveBase: number): number {
  const { completed, total } = getExerciseCompletionCounts(log);
  const effectiveMin = getEffectiveDurationMinutes(log);
  const minMin = 5;
  const fullMin = log.modeUsed === 'micro' ? 8 : 10;

  if (total > 0) {
    if (completed <= 0) return 0;
    const ratio = clamp(completed / total, 0, 1);
    return Math.round(effectiveBase * ratio);
  }

  if (effectiveMin < minMin) return 0;
  const timeRatio = clamp(effectiveMin / fullMin, 0, 1);
  return Math.round(effectiveBase * timeRatio);
}

/**
 * Computes raw XP for a single WorkoutLog BEFORE daily caps / repetition limits.
 * Returns `{ rawXp, isVerified, isPartialTata }`.
 */
export function computeRawWorkoutXp(log: WorkoutLog): {
  bucket: XpActivityBucket;
  rawXp: number;
  isVerified: boolean;
  isPartialTata: boolean;
} {
  // Rest days and skipped workouts always grant 0 XP
  if (log.status !== 'completed') {
    return { bucket: 'none', rawXp: 0, isVerified: false, isPartialTata: false };
  }

  const bucket = classifyWorkoutXpBucket(log);
  if (bucket === 'none') {
    return { bucket: 'none', rawXp: 0, isVerified: false, isPartialTata: false };
  }

  // Standalone Tata Mode session
  if (bucket === 'tata_mode') {
    const microStatus = deriveMicroCompletionStatus(log);
    if (microStatus === 'unconfirmed') {
      return { bucket, rawXp: 0, isVerified: false, isPartialTata: false };
    }

    const tier = extractTataModeDurationTier(log);
    const fullXp = TATA_MODE_DURATION_XP[tier];
    const { completed, total } = getExerciseCompletionCounts(log);

    if (microStatus === 'full') {
      return { bucket, rawXp: fullXp, isVerified: true, isPartialTata: false };
    }

    if (total <= 0 || completed <= 0) {
      return { bucket, rawXp: 0, isVerified: false, isPartialTata: false };
    }

    const proportional = Math.round(fullXp * clamp(completed / total, 0, 1));
    const cappedPartial = Math.min(Math.floor(fullXp * 0.5), proportional);
    return {
      bucket,
      rawXp: Math.max(0, cappedPartial),
      isVerified: cappedPartial > 0,
      isPartialTata: true,
    };
  }

  // Main workout (including inline modeUsed: 'micro' -> 50% of base category XP)
  const baseCategoryXp = MAIN_ACTIVITY_BASE_XP[bucket];
  const effectiveBase =
    log.modeUsed === 'micro' ? Math.floor(baseCategoryXp * 0.5) : baseCategoryXp;
  const { completed, total } = getExerciseCompletionCounts(log);

  // Activities that may not have an exercise checklist (running, walking, active recovery)
  if (log.type === 'running') {
    const metricXp = computeRunningRawXp(log, effectiveBase);
    if (metricXp > 0) {
      return { bucket, rawXp: metricXp, isVerified: true, isPartialTata: false };
    }
    if (total > 0 && completed > 0) {
      const exXp = Math.round(effectiveBase * clamp(completed / total, 0, 1));
      return { bucket, rawXp: exXp, isVerified: exXp > 0, isPartialTata: false };
    }
    return { bucket, rawXp: 0, isVerified: false, isPartialTata: false };
  }

  if (log.type === 'walking_challenge') {
    const metricXp = computeWalkingRawXp(log, effectiveBase);
    if (metricXp > 0) {
      return { bucket, rawXp: metricXp, isVerified: true, isPartialTata: false };
    }
    if (total > 0 && completed > 0) {
      const exXp = Math.round(effectiveBase * clamp(completed / total, 0, 1));
      return { bucket, rawXp: exXp, isVerified: exXp > 0, isPartialTata: false };
    }
    return { bucket, rawXp: 0, isVerified: false, isPartialTata: false };
  }

  if (log.type === 'recovery_choice') {
    const recXp = computeActiveRecoveryRawXp(log, effectiveBase);
    return { bucket, rawXp: recXp, isVerified: recXp > 0, isPartialTata: false };
  }

  if (log.type === 'benchmark') {
    if (total > 0) {
      if (completed <= 0) {
        return { bucket, rawXp: 0, isVerified: false, isPartialTata: false };
      }
      const exXp = Math.round(effectiveBase * clamp(completed / total, 0, 1));
      return { bucket, rawXp: exXp, isVerified: exXp > 0, isPartialTata: false };
    }
    const confirmedDuration = getEffectiveDurationMinutes(log) > 0 || log.sessionConfirmedWithoutExerciseTracking === true;
    return {
      bucket,
      rawXp: confirmedDuration ? effectiveBase : 0,
      isVerified: confirmedDuration,
      isPartialTata: false,
    };
  }

  // Exercise-based main workouts (strength, mobility, movement skills, tabata)
  if (total > 0) {
    if (completed <= 0) {
      // Unconfirmed or 0 completed exercises -> 0 XP
      return { bucket, rawXp: 0, isVerified: false, isPartialTata: false };
    }
    const xp = completed >= total ? effectiveBase : Math.round(effectiveBase * clamp(completed / total, 0, 1));
    return { bucket, rawXp: xp, isVerified: xp > 0, isPartialTata: false };
  }

  // Fallback for session explicitly confirmed without exercise list only when duration is recorded
  if (log.sessionConfirmedWithoutExerciseTracking === true && getEffectiveDurationMinutes(log) >= 5) {
    return { bucket, rawXp: effectiveBase, isVerified: true, isPartialTata: false };
  }

  return { bucket, rawXp: 0, isVerified: false, isPartialTata: false };
}

// ----------------------------------------------------------------------------
// Legacy Baseline Initialization & Full Deterministic Reconciliation
// ----------------------------------------------------------------------------

/**
 * Simple one-time baseline preservation for existing users:
 * - Preserves current `progression.xp` as `xpBaseline`
 * - Marks existing logs in `xpLegacyLogKeys` so they stay in history without retroactive XP
 * - Idempotent: calling again when `xpBaseline` is already defined is a no-op
 */
export interface XpReconcileOptions {
  /** Event keys (dateKey__workoutId) to exclude when lazily initializing legacy baseline on first run. */
  excludeLogKeysFromLegacyBaseline?: string[];
}

export interface XpMigrationState {
  xpBaseline: number;
  xpLegacyLogKeys: string[];
  xpLegacyCutoffDate?: string;
  xpMigratedAt?: string;
}

const VALID_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BOUNDARY_LEGACY_KEYS = 200;

export function isXpMigrationInitialized(
  progression: Partial<UserProgression> | null | undefined
): boolean {
  return Boolean(
    progression &&
      typeof progression.xpBaseline === 'number' &&
      Number.isFinite(progression.xpBaseline)
  );
}

/**
 * Checks whether a WorkoutLog belongs to pre-migration history covered by `xpBaseline`.
 * Supports arbitrarily large historical log counts (500, 1000, 10000+) without truncation risk:
 * 1. Explicit key match in `xpLegacyLogKeys` (covers cutoff-day logs & pre-3B.1.1 profiles).
 * 2. Date cutoff: `log.dateKey < xpLegacyCutoffDate` (unless `completedAt > xpMigratedAt`,
 *    which allows retroactive post-migration calendar entries to earn XP normally).
 * 3. Same-cutoff-day overflow fallback: if >200 legacy logs shared the exact cutoff date,
 *    `xpLegacyLogKeys` is kept empty and `completedAt <= xpMigratedAt` marks them legacy.
 */
export function isLegacyWorkoutLog(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'completedAt'>,
  legacyKeySet: Set<string>,
  legacyCutoffDate?: string | null,
  legacyMigratedAt?: string | null
): boolean {
  const key = getWorkoutLogKey(log);
  if (legacyKeySet.has(key)) {
    return true;
  }

  if (legacyCutoffDate && VALID_DATE_KEY_RE.test(legacyCutoffDate) && VALID_DATE_KEY_RE.test(log.dateKey)) {
    if (log.dateKey < legacyCutoffDate) {
      if (
        legacyMigratedAt &&
        typeof log.completedAt === 'string' &&
        log.completedAt.length >= 10 &&
        log.completedAt > legacyMigratedAt
      ) {
        return false;
      }
      return true;
    }

    if (log.dateKey === legacyCutoffDate && legacyKeySet.size === 0) {
      if (
        legacyMigratedAt &&
        typeof log.completedAt === 'string' &&
        log.completedAt.length >= 10
      ) {
        return log.completedAt <= legacyMigratedAt;
      }
      return true;
    }
  }

  return false;
}

/**
 * Compacts legacy key arrays that exceed Firestore array bounds without losing ANY legacy log.
 * Derives `xpLegacyCutoffDate` from the keys' `YYYY-MM-DD__` prefixes and retains only cutoff-day keys.
 */
export function compactLegacyKeysForStorage(
  keys: string[],
  existingCutoffDate?: string,
  maxKeys = 500
): { xpLegacyLogKeys: string[]; xpLegacyCutoffDate?: string } {
  const uniqueValid = Array.from(
    new Set(keys.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 160))
  );

  let cutoffDate =
    typeof existingCutoffDate === 'string' && VALID_DATE_KEY_RE.test(existingCutoffDate)
      ? existingCutoffDate
      : undefined;

  if (uniqueValid.length <= maxKeys) {
    return { xpLegacyLogKeys: uniqueValid, xpLegacyCutoffDate: cutoffDate };
  }

  // Derive cutoff date from YYYY-MM-DD__ prefix of legacy keys so zero older keys are lost
  let maxKeyDate = cutoffDate || '';
  for (const key of uniqueValid) {
    const prefix = key.slice(0, 10);
    if (VALID_DATE_KEY_RE.test(prefix) && prefix > maxKeyDate) {
      maxKeyDate = prefix;
    }
  }

  if (maxKeyDate) {
    cutoffDate = maxKeyDate;
    const boundaryOnly = uniqueValid.filter(key => {
      const prefix = key.slice(0, 10);
      return !VALID_DATE_KEY_RE.test(prefix) || prefix === maxKeyDate;
    });
    return {
      xpLegacyLogKeys: boundaryOnly.length <= maxKeys ? boundaryOnly : [],
      xpLegacyCutoffDate: cutoffDate,
    };
  }

  return { xpLegacyLogKeys: uniqueValid.slice(0, maxKeys), xpLegacyCutoffDate: cutoffDate };
}

/**
 * Resolves XP Lite migration fields safely when merging local and remote (Firebase or Express) profiles.
 * - Never re-migrates an already migrated authoritative profile.
 * - Never overwrites an unmigrated remote profile's higher XP or legacy logs with a smaller local seed baseline.
 */
export function resolveMergedXpMigrationState(
  localProg: UserProgression,
  remoteProg: Partial<UserProgression> | null,
  remoteLogs: WorkoutLog[],
  preferRemote: boolean
): {
  xp: number;
  xpBaseline?: number;
  xpLegacyLogKeys?: string[];
  xpLegacyCutoffDate?: string;
  xpMigratedAt?: string;
} {
  const localMigrated = isXpMigrationInitialized(localProg);
  const remoteMigrated = isXpMigrationInitialized(remoteProg);

  // Live subcollection-only update (no remote profile snapshot passed): preserve local migration state
  if (!remoteProg) {
    return {
      xp: Math.max(0, localProg.xp || 0),
      xpBaseline: localMigrated ? localProg.xpBaseline : undefined,
      xpLegacyLogKeys: localProg.xpLegacyLogKeys,
      xpLegacyCutoffDate: localProg.xpLegacyCutoffDate,
      xpMigratedAt: localProg.xpMigratedAt,
    };
  }

  // Both sides already migrated: trust primary side's migration anchor without re-migrating
  if (localMigrated && remoteMigrated) {
    const primary = preferRemote ? remoteProg : localProg;
    return {
      xp: Math.max(0, primary.xp ?? localProg.xp ?? 0),
      xpBaseline: primary.xpBaseline,
      xpLegacyLogKeys: primary.xpLegacyLogKeys,
      xpLegacyCutoffDate: primary.xpLegacyCutoffDate,
      xpMigratedAt: primary.xpMigratedAt,
    };
  }

  // Remote is already migrated, local is not: adopt remote migration anchor cleanly
  if (remoteMigrated) {
    return {
      xp: Math.max(0, remoteProg.xp ?? localProg.xp ?? 0),
      xpBaseline: remoteProg.xpBaseline,
      xpLegacyLogKeys: remoteProg.xpLegacyLogKeys,
      xpLegacyCutoffDate: remoteProg.xpLegacyCutoffDate,
      xpMigratedAt: remoteProg.xpMigratedAt,
    };
  }

  // Local is already migrated, remote is NOT migrated yet
  if (localMigrated) {
    const remoteHasUnmigratedData = (remoteProg.xp || 0) > 0 || remoteLogs.length > 0;
    if (!remoteHasUnmigratedData) {
      // Brand-new empty remote profile: preserve local migration anchor
      return {
        xp: Math.max(0, localProg.xp || 0),
        xpBaseline: localProg.xpBaseline,
        xpLegacyLogKeys: localProg.xpLegacyLogKeys,
        xpLegacyCutoffDate: localProg.xpLegacyCutoffDate,
        xpMigratedAt: localProg.xpMigratedAt,
      };
    }

    // Remote has real pre-XP-Lite data (e.g. 2500 XP + old cloud logs while local had a fresh 950 seed):
    // Run one-time migration on the combined data preserving Math.max(local.xp, remote.xp) so zero XP is lost
    // and zero unmigrated remote logs receive retroactive XP.
    return {
      xp: Math.max(localProg.xp || 0, remoteProg.xp || 0),
      xpBaseline: undefined,
      xpLegacyLogKeys: undefined,
      xpLegacyCutoffDate: undefined,
      xpMigratedAt: undefined,
    };
  }

  // Neither side migrated yet: preserve highest existing XP and migrate once across all merged logs
  return {
    xp: Math.max(localProg.xp || 0, remoteProg.xp || 0),
    xpBaseline: undefined,
    xpLegacyLogKeys: undefined,
    xpLegacyCutoffDate: undefined,
    xpMigratedAt: undefined,
  };
}

export function ensureXpBaselineInitialized(
  progression: UserProgression,
  existingLogs: WorkoutLog[],
  options?: XpReconcileOptions
): XpMigrationState {
  if (isXpMigrationInitialized(progression)) {
    return {
      xpBaseline: Math.max(0, Math.floor(progression.xpBaseline!)),
      xpLegacyLogKeys: Array.from(new Set(progression.xpLegacyLogKeys || [])),
      xpLegacyCutoffDate:
        typeof progression.xpLegacyCutoffDate === 'string' &&
        VALID_DATE_KEY_RE.test(progression.xpLegacyCutoffDate)
          ? progression.xpLegacyCutoffDate
          : undefined,
      xpMigratedAt:
        typeof progression.xpMigratedAt === 'string' && progression.xpMigratedAt.length >= 10
          ? progression.xpMigratedAt
          : undefined,
    };
  }

  const excluded = new Set(options?.excludeLogKeysFromLegacyBaseline || []);
  const baseline = Math.max(0, Math.floor(progression.xp || 0));
  const legacyCandidates = existingLogs.filter(
    log => log && log.dateKey && log.workoutId && !excluded.has(getWorkoutLogKey(log))
  );

  const nowIso = new Date().toISOString();

  if (legacyCandidates.length === 0) {
    return {
      xpBaseline: baseline,
      xpLegacyLogKeys: [],
      xpLegacyCutoffDate: undefined,
      xpMigratedAt: nowIso,
    };
  }

  let maxDateKey = '';
  let maxCompletedAt = '';
  for (const log of legacyCandidates) {
    if (VALID_DATE_KEY_RE.test(log.dateKey) && log.dateKey > maxDateKey) {
      maxDateKey = log.dateKey;
    }
    if (typeof log.completedAt === 'string' && log.completedAt.length >= 10 && log.completedAt > maxCompletedAt) {
      maxCompletedAt = log.completedAt;
    }
  }

  const xpMigratedAt = maxCompletedAt && maxCompletedAt > nowIso ? maxCompletedAt : nowIso;

  // Store ONLY boundary-day keys (plus any logs with non-standard dateKey) so 500+ / 10,000+
  // historical logs NEVER bloat Firestore documents or suffer array truncation.
  const boundaryKeys = Array.from(
    new Set(
      legacyCandidates
        .filter(log => !maxDateKey || !VALID_DATE_KEY_RE.test(log.dateKey) || log.dateKey === maxDateKey)
        .map(getWorkoutLogKey)
    )
  ).sort();

  return {
    xpBaseline: baseline,
    xpLegacyLogKeys: boundaryKeys.length <= MAX_BOUNDARY_LEGACY_KEYS ? boundaryKeys : [],
    xpLegacyCutoffDate: maxDateKey || undefined,
    xpMigratedAt,
  };
}

function getIsoWeekEndDateKey(weekId: string): string {
  // Parse YYYY-Www -> Sunday of that ISO week (UTC safe)
  const match = weekId.match(/^(\d{4})-W(\d{2})$/);
  if (!match) return '2099-12-31';
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = (jan4.getUTCDay() + 6) % 7; // 0 = Mon
  const week1Mon = new Date(jan4.getTime() - jan4Day * 86400000);
  const sunday = new Date(week1Mon.getTime() + ((week - 1) * 7 + 6) * 86400000);
  return sunday.toISOString().slice(0, 10);
}

/**
 * Deterministic, idempotent XP Engine Lite reconciliation.
 *
 * - Deduplicates records by canonical session identity; XP event IDs retain legacy keys and suffix additional same-day sessions.
 * - Never awards retroactive XP to pre-migration legacy logs (via `xpLegacyCutoffDate` + `xpLegacyLogKeys`).
 * - Enforces daily caps: max 1 main strength workout/day, max 220 XP/day main, max 90 XP/day Tata Mode.
 * - Enforces Tata Mode same-category diminishing returns (100% / 50% / 0%) & max 1 partial/category/day.
 * - Awards ISO weekly Consistency (+80 XP, >=3 A/B/C days) and Balance (+60 XP, >=3/5 domains) once per week.
 * - Re-saving, editing, moving, or deleting logs automatically recalculates the exact XP total.
 */
export function computeXpReconciliation(
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  options?: XpReconcileOptions
): XpReconciliationResult {
  // Future-dated and malformed records are not completed activity yet. Apply the same
  // Zagreb calendar boundary to activity XP and weekly bonuses.
  const todayDateKey = getZagrebDateString();
  const eligibleLogs = workoutLogs.filter(
    log => log && isValidDateKey(log.dateKey) && log.dateKey <= todayDateKey
  );
  const { xpBaseline, xpLegacyLogKeys, xpLegacyCutoffDate, xpMigratedAt } =
    ensureXpBaselineInitialized(progression, eligibleLogs, options);
  const legacyKeySet = new Set(xpLegacyLogKeys);

  // Deduplicate logs by unique log key (prevents duplicate saves/syncs from double-counting)
  const uniqueLogsMap = new Map<string, WorkoutLog>();
  for (const log of eligibleLogs) {
    if (!log || !log.dateKey || !log.workoutId) continue;
    const key = getWorkoutLogIdentityKey(log);
    const existing = uniqueLogsMap.get(key);
    if (!existing || (log.completedAt || '').localeCompare(existing.completedAt || '') >= 0) {
      uniqueLogsMap.set(key, log);
    }
  }
  const uniqueLogs = Array.from(uniqueLogsMap.values());

  // Group non-legacy logs by dateKey for daily caps
  const logsByDate = new Map<string, WorkoutLog[]>();
  for (const log of uniqueLogs) {
    if (isLegacyWorkoutLog(log, legacyKeySet, xpLegacyCutoffDate, xpMigratedAt)) continue;
    const list = logsByDate.get(log.dateKey) || [];
    list.push(log);
    logsByDate.set(log.dateKey, list);
  }

  const xpLedger: Record<string, number> = {};
  const breakdown: XpEventBreakdown[] = [];

  // Process each day deterministically
  const sortedDates = Array.from(logsByDate.keys()).sort();
  for (const dateKey of sortedDates) {
    const dayLogs = (logsByDate.get(dateKey) || []).slice().sort((a, b) => {
      const timeCmp = (a.completedAt || '').localeCompare(b.completedAt || '');
      if (timeCmp !== 0) return timeCmp;
      return getWorkoutLogIdentityKey(a).localeCompare(getWorkoutLogIdentityKey(b));
    });

    let remainingMainCap = DAILY_MAIN_XP_CAP;
    let strengthWorkoutsAwardedToday = 0;
    let remainingTataCap = DAILY_TATA_MODE_XP_CAP;
    const tataCategoryCount = new Map<string, number>();
    const tataCategoryPartialUsed = new Set<string>();
    const sessionCountByLegacyKey = new Map<string, number>();
    const firstIdentityByLegacyKey = new Map<string, string>();

    for (const log of dayLogs) {
      const legacyKey = getWorkoutLogKey(log);
      sessionCountByLegacyKey.set(legacyKey, (sessionCountByLegacyKey.get(legacyKey) || 0) + 1);
      if (!firstIdentityByLegacyKey.has(legacyKey)) {
        firstIdentityByLegacyKey.set(legacyKey, getWorkoutLogIdentityKey(log));
      }
    }

    for (const log of dayLogs) {
      const legacyKey = getWorkoutLogKey(log);
      const isAdditionalSameDaySession =
        (sessionCountByLegacyKey.get(legacyKey) || 0) > 1 &&
        firstIdentityByLegacyKey.get(legacyKey) !== getWorkoutLogIdentityKey(log);
      const eventId = getActivityXpEventId(log, isAdditionalSameDaySession);
      const { bucket, rawXp, isVerified, isPartialTata } = computeRawWorkoutXp(log);

      if (!isVerified || rawXp <= 0) {
        continue;
      }

      if (bucket === 'tata_mode') {
        const category = parseTataModeCategoryFromWorkoutId(log.workoutId) || log.type || 'general';
        const slotIndex = tataCategoryCount.get(category) || 0;
        tataCategoryCount.set(category, slotIndex + 1);

        let categoryMultiplier = 0;
        if (slotIndex === 0) categoryMultiplier = 1.0;
        else if (slotIndex === 1) categoryMultiplier = 0.5;
        else categoryMultiplier = 0;

        if (isPartialTata && tataCategoryPartialUsed.has(category)) {
          // Max 1 partial session per category per day gets XP; still consumed a slot above
          continue;
        }

        const afterRepeat = Math.floor(rawXp * categoryMultiplier);
        const awarded = Math.min(afterRepeat, remainingTataCap);

        if (awarded > 0) {
          remainingTataCap -= awarded;
          if (isPartialTata) {
            tataCategoryPartialUsed.add(category);
          }
          xpLedger[eventId] = awarded;
          breakdown.push({
            eventId,
            kind: 'activity',
            xp: awarded,
            dateKey,
            bucket,
          });
        }
        continue;
      }

      // Main workout daily caps
      if (bucket === 'strength') {
        if (strengthWorkoutsAwardedToday >= DAILY_MAX_STRENGTH_WORKOUTS_FOR_XP) {
          continue;
        }
      }

      const awarded = Math.min(rawXp, remainingMainCap);
      if (awarded > 0) {
        remainingMainCap -= awarded;
        if (bucket === 'strength') {
          strengthWorkoutsAwardedToday += 1;
        }
        xpLedger[eventId] = awarded;
        breakdown.push({
          eventId,
          kind: 'activity',
          xp: awarded,
          dateKey,
          bucket,
        });
      }
    }
  }

  // Weekly bonuses (ISO weeks in Europe/Zagreb)
  // Only evaluate non-legacy verified workouts so legacy pre-migration workouts
  // never retroactively trigger Consistency (+80) or Balance (+60) bonuses on top of xpBaseline.
  const activeNonLegacyWeeks = new Set<string>();
  const logsByWeek = new Map<string, WorkoutLog[]>();

  for (const log of uniqueLogs) {
    if (log.status !== 'completed') continue;
    if (isLegacyWorkoutLog(log, legacyKeySet, xpLegacyCutoffDate, xpMigratedAt)) continue;

    const weekId = getZagrebWeekId(log.dateKey);
    const list = logsByWeek.get(weekId) || [];
    list.push(log);
    logsByWeek.set(weekId, list);

    const { isVerified } = computeRawWorkoutXp(log);
    if (isVerified) {
      activeNonLegacyWeeks.add(weekId);
    }
  }

  const sortedWeeks = Array.from(activeNonLegacyWeeks).sort();
  for (const weekId of sortedWeeks) {
    const weekLogs = logsByWeek.get(weekId) || [];
    const weekEndDateKey = getIsoWeekEndDateKey(weekId);

    // 1. Consistency Bonus (+80 XP): >= 3 verified main A/B/C workouts on different days
    const abcDates = new Set<string>();
    const coveredDomains = new Set<DevelopmentDomain>();

    for (const log of weekLogs) {
      const { isVerified } = computeRawWorkoutXp(log);
      if (!isVerified) continue;

      if (!isStandaloneTataModeLog(log) && CONSISTENCY_ELIGIBLE_TYPES.has(log.type)) {
        abcDates.add(log.dateKey);
      }

      // 2. Balance Bonus (+60 XP): >= 3 of 5 development pillars via Training Balance Engine
      const analyzed = analyzeCompletedLogExecution(log, weekEndDateKey);
      if (analyzed) {
        for (const domain of analyzed.activeDomains) {
          coveredDomains.add(domain);
        }
      }
    }

    if (abcDates.size >= WEEKLY_CONSISTENCY_REQUIRED_DAYS) {
      const eventId = getWeeklyConsistencyEventId(weekId);
      xpLedger[eventId] = WEEKLY_CONSISTENCY_BONUS_XP;
      breakdown.push({
        eventId,
        kind: 'weekly_consistency',
        xp: WEEKLY_CONSISTENCY_BONUS_XP,
        weekId,
      });
    }

    if (coveredDomains.size >= WEEKLY_BALANCE_REQUIRED_DOMAINS) {
      const eventId = getWeeklyBalanceEventId(weekId);
      xpLedger[eventId] = WEEKLY_BALANCE_BONUS_XP;
      breakdown.push({
        eventId,
        kind: 'weekly_balance',
        xp: WEEKLY_BALANCE_BONUS_XP,
        weekId,
      });
    }
  }

  // Historical Challenge XP preservation (read-only):
  // Preserve already-awarded `ch:*` entries in progression.xpLedger so removing the
  // Challenges system NEVER reduces a user's previously earned total XP or level.
  // No new Challenge XP is ever generated or included in active Weekly Review breakdowns.
  if (progression.xpLedger && typeof progression.xpLedger === 'object') {
    for (const [eventId, rawVal] of Object.entries(progression.xpLedger)) {
      if (!eventId.startsWith('ch:') || eventId.length <= 3 || eventId.length > 180) continue;
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal) || rawVal <= 0 || rawVal > 1000) {
        continue;
      }
      xpLedger[eventId] = Math.floor(rawVal);
    }
  }

  const earnedLedgerXp = Object.values(xpLedger).reduce((sum, val) => sum + val, 0);
  const totalXp = Math.max(0, xpBaseline + earnedLedgerXp);
  const levelInfo = getLevelInfo(totalXp);

  return {
    xpBaseline,
    xpLegacyLogKeys,
    ...(xpLegacyCutoffDate ? { xpLegacyCutoffDate } : {}),
    ...(xpMigratedAt ? { xpMigratedAt } : {}),
    xpLedger,
    earnedLedgerXp,
    totalXp,
    levelInfo,
    breakdown,
  };
}

/**
 * Applies XP Engine Lite reconciliation to a UserProgression snapshot.
 * Returns the updated progression plus the exact XP delta caused by this reconciliation.
 */
export function applyXpReconciliation(
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  options?: XpReconcileOptions
): {
  updatedProgression: UserProgression;
  xpDelta: number;
  reconciliation: XpReconciliationResult;
} {
  const prevXp = Math.max(0, Math.floor(progression.xp || 0));
  const reconciliation = computeXpReconciliation(progression, workoutLogs, options);

  const updatedProgression: UserProgression = {
    ...progression,
    xp: reconciliation.totalXp,
    xpBaseline: reconciliation.xpBaseline,
    xpLedger: reconciliation.xpLedger,
    xpLegacyLogKeys: reconciliation.xpLegacyLogKeys,
    ...(reconciliation.xpLegacyCutoffDate
      ? { xpLegacyCutoffDate: reconciliation.xpLegacyCutoffDate }
      : {}),
    ...(reconciliation.xpMigratedAt ? { xpMigratedAt: reconciliation.xpMigratedAt } : {}),
  };

  return {
    updatedProgression,
    xpDelta: reconciliation.totalXp - prevXp,
    reconciliation,
  };
}
