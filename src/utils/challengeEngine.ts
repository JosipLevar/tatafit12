import {
  ChallengeDefinition,
  ChallengeId,
  ChallengeInstance,
  DevelopmentDomain,
  UserChallengeState,
  UserProgression,
  WorkoutLog,
  WorkoutType,
} from '../types/workout';
import { getZagrebDateString } from './dateUtils';
import {
  isStandaloneTataModeLog,
  parseTataModeCategoryFromWorkoutId,
} from './tataModeEngine';
import {
  analyzeCompletedLogExecution,
  diffDaysBetweenDateKeys,
} from './trainingBalanceEngine';
import {
  applyXpReconciliation,
  CHALLENGE_XP_REWARDS,
  computeRawWorkoutXp,
  getWorkoutLogKey,
} from './xpEngine';

// ============================================================================
// TATAFIT 2.0 – KORAK 3B.2: CHALLENGE ENGINE
// Pure, deterministic evaluation using existing WorkoutLog & Training Balance Engine.
// Awards XP exclusively via XP Engine Lite (`ch:<instanceId>` in xpLedger).
// ============================================================================

export const MAX_ACTIVE_CHALLENGES = 2;
export const CHALLENGE_COOLDOWN_DAYS = 3;
export const MAX_STORED_CHALLENGE_HISTORY = 60;

export const CHALLENGE_CATALOG: readonly ChallengeDefinition[] = [
  {
    id: 'strength_base',
    title: 'Strength Base',
    conditionHr: '3 A/B/C treninga na različite dane',
    durationDays: 7,
    target: 3,
    unitLabelHr: 'dana snage',
    xpReward: CHALLENGE_XP_REWARDS.strength_base,
  },
  {
    id: 'free_hips',
    title: 'Free Hips',
    conditionHr: '2 potvrđene hip mobility aktivnosti',
    durationDays: 7,
    target: 2,
    unitLabelHr: 'aktivnosti',
    xpReward: CHALLENGE_XP_REWARDS.free_hips,
  },
  {
    id: 'supple_spine',
    title: 'Supple Spine',
    conditionHr: '2 potvrđene spine mobility aktivnosti',
    durationDays: 7,
    target: 2,
    unitLabelHr: 'aktivnosti',
    xpReward: CHALLENGE_XP_REWARDS.supple_spine,
  },
  {
    id: 'cardio_base',
    title: 'Cardio Base',
    conditionHr: '2 potvrđene cardio aktivnosti',
    durationDays: 7,
    target: 2,
    unitLabelHr: 'aktivnosti',
    xpReward: CHALLENGE_XP_REWARDS.cardio_base,
  },
  {
    id: 'movement_explorer',
    title: 'Movement Explorer',
    conditionHr: '2 potvrđene movement skills aktivnosti',
    durationDays: 10,
    target: 2,
    unitLabelHr: 'aktivnosti',
    xpReward: CHALLENGE_XP_REWARDS.movement_explorer,
  },
  {
    id: 'tata_mode_rhythm',
    title: 'Tata Mode Rhythm',
    conditionHr: '3 potvrđene Tata Mode aktivnosti',
    durationDays: 10,
    target: 3,
    unitLabelHr: 'sesije',
    xpReward: CHALLENGE_XP_REWARDS.tata_mode_rhythm,
  },
  {
    id: 'full_balance',
    title: 'Full Balance',
    conditionHr: 'Aktivnost u najmanje 4 od 5 razvojnih stupova',
    durationDays: 14,
    target: 4,
    unitLabelHr: 'stupova',
    xpReward: CHALLENGE_XP_REWARDS.full_balance,
  },
];

export const CHALLENGE_MAP: Record<ChallengeId, ChallengeDefinition> = CHALLENGE_CATALOG.reduce(
  (acc, def) => {
    acc[def.id] = def;
    return acc;
  },
  {} as Record<ChallengeId, ChallengeDefinition>
);

export const CHALLENGE_REWARD_XP_MAP = CHALLENGE_XP_REWARDS;

const STRENGTH_ABC_TYPES = new Set<WorkoutType>([
  'strength_a',
  'strength_b',
  'strength_c',
]);

const CARDIO_WORKOUT_TYPES = new Set<WorkoutType>([
  'running',
  'tabata',
  'walking_challenge',
]);

const MOVEMENT_SKILL_TYPES = new Set<WorkoutType>([
  'animal_flow',
  'bjj_flow',
  'shadow_boxing',
]);

const VALID_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function getEmptyChallengeState(): UserChallengeState {
  return { active: [], history: [] };
}

export function normalizeChallengeState(
  state?: Partial<UserChallengeState> | null
): UserChallengeState {
  const rawActive = Array.isArray(state?.active) ? state!.active : [];
  const rawHistory = Array.isArray(state?.history) ? state!.history : [];

  const validHistory = rawHistory
    .filter(
      (item): item is ChallengeInstance =>
        Boolean(
          item &&
            typeof item.id === 'string' &&
            item.id.length > 0 &&
            item.challengeId in CHALLENGE_MAP &&
            VALID_DATE_KEY_RE.test(item.startDateKey) &&
            VALID_DATE_KEY_RE.test(item.endDateKey) &&
            (item.status === 'completed' ||
              item.status === 'abandoned' ||
              item.status === 'expired')
        )
    )
    .map(item => ({
      ...item,
      target: CHALLENGE_MAP[item.challengeId].target,
      xpReward: CHALLENGE_MAP[item.challengeId].xpReward,
      progress: Math.max(0, Math.min(CHALLENGE_MAP[item.challengeId].target, Math.floor(item.progress || 0))),
    }));

  const historyById = new Map<string, ChallengeInstance>();
  for (const item of validHistory) {
    const existing = historyById.get(item.id);
    if (!existing) {
      historyById.set(item.id, item);
    } else if (existing.status !== 'completed' && item.status === 'completed') {
      historyById.set(item.id, item);
    }
  }

  const dedupedHistory = Array.from(historyById.values())
    .sort((a, b) =>
      (b.endedDateKey || b.completedDateKey || b.endDateKey).localeCompare(
        a.endedDateKey || a.completedDateKey || a.endDateKey
      )
    )
    .slice(0, MAX_STORED_CHALLENGE_HISTORY);

  const finalizedIds = new Set(dedupedHistory.map(h => h.id));
  const seenActiveChallengeIds = new Set<ChallengeId>();
  const validActive: ChallengeInstance[] = [];

  for (const item of rawActive) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      item.id.length === 0 ||
      !(item.challengeId in CHALLENGE_MAP) ||
      !VALID_DATE_KEY_RE.test(item.startDateKey) ||
      !VALID_DATE_KEY_RE.test(item.endDateKey) ||
      item.status !== 'active'
    ) {
      continue;
    }
    if (finalizedIds.has(item.id)) continue;
    if (seenActiveChallengeIds.has(item.challengeId)) continue;

    seenActiveChallengeIds.add(item.challengeId);
    const def = CHALLENGE_MAP[item.challengeId];
    validActive.push({
      ...item,
      target: def.target,
      xpReward: def.xpReward,
      progress: Math.max(0, Math.min(def.target, Math.floor(item.progress || 0))),
    });
    if (validActive.length >= MAX_ACTIVE_CHALLENGES) break;
  }

  return {
    active: validActive,
    history: dedupedHistory,
  };
}

/**
 * Returns remaining inclusive calendar days for an active challenge (>= 0).
 * Day of endDateKey returns 1 ("Zadnji dan"), past endDateKey returns 0.
 */
export function getRemainingChallengeDays(
  instance: Pick<ChallengeInstance, 'endDateKey'>,
  asOfDateKey: string = getZagrebDateString()
): number {
  const diff = diffDaysBetweenDateKeys(instance.endDateKey, asOfDateKey);
  return Math.max(0, diff + 1);
}

/**
 * Checks whether a challenge is currently under cooldown for `asOfDateKey`.
 * Returns `null` when available to accept, or the cooldown end dateKey & remaining days.
 */
export function getChallengeCooldownInfo(
  challengeId: ChallengeId,
  state: UserChallengeState,
  asOfDateKey: string = getZagrebDateString()
): { cooldownUntilDateKey: string; remainingDays: number } | null {
  let latestCooldownUntil = '';
  for (const item of state.history) {
    if (item.challengeId !== challengeId) continue;
    const until =
      item.cooldownUntilDateKey && VALID_DATE_KEY_RE.test(item.cooldownUntilDateKey)
        ? item.cooldownUntilDateKey
        : item.endedDateKey && VALID_DATE_KEY_RE.test(item.endedDateKey)
          ? addDaysToDateKey(item.endedDateKey, CHALLENGE_COOLDOWN_DAYS)
          : '';
    if (until && until > latestCooldownUntil) {
      latestCooldownUntil = until;
    }
  }

  if (!latestCooldownUntil || asOfDateKey >= latestCooldownUntil) {
    return null;
  }

  const remainingDays = Math.max(1, diffDaysBetweenDateKeys(latestCooldownUntil, asOfDateKey));
  return {
    cooldownUntilDateKey: latestCooldownUntil,
    remainingDays,
  };
}

export function canAcceptChallenge(
  challengeId: ChallengeId,
  state: UserChallengeState,
  asOfDateKey: string = getZagrebDateString()
): { allowed: boolean; reasonHr?: string; cooldownDaysRemaining?: number } {
  const normalized = normalizeChallengeState(state);

  if (!(challengeId in CHALLENGE_MAP)) {
    return { allowed: false, reasonHr: 'Nepoznat izazov.' };
  }

  if (normalized.active.some(c => c.challengeId === challengeId)) {
    return { allowed: false, reasonHr: 'Ovaj izazov je već aktivan.' };
  }

  if (normalized.active.length >= MAX_ACTIVE_CHALLENGES) {
    return {
      allowed: false,
      reasonHr: `Možeš imati najviše ${MAX_ACTIVE_CHALLENGES} aktivna izazova istovremeno.`,
    };
  }

  const cooldown = getChallengeCooldownInfo(challengeId, normalized, asOfDateKey);
  if (cooldown) {
    return {
      allowed: false,
      reasonHr: `Ponovno dostupno za ${cooldown.remainingDays} ${
        cooldown.remainingDays === 1 ? 'dan' : 'dana'
      }.`,
      cooldownDaysRemaining: cooldown.remainingDays,
    };
  }

  return { allowed: true };
}

/**
 * Checks whether a single WorkoutLog is explicitly confirmed (never skipped, rest_day, or unconfirmed).
 */
export function isConfirmedActivityLog(log: WorkoutLog): boolean {
  if (!log || log.status !== 'completed') return false;
  if (!log.dateKey || !VALID_DATE_KEY_RE.test(log.dateKey) || !log.workoutId) return false;
  const { isVerified } = computeRawWorkoutXp(log);
  return isVerified;
}

/**
 * Checks whether a confirmed WorkoutLog matches a specific single-activity Challenge condition,
 * mapping strictly onto existing WorkoutTypes, Tata Mode categories, and Training Balance Engine metadata.
 */
export function doesConfirmedLogMatchChallenge(
  challengeId: ChallengeId,
  log: WorkoutLog
): { matched: boolean; coveredDomains?: DevelopmentDomain[] } {
  if (!isConfirmedActivityLog(log)) {
    return { matched: false };
  }

  const isTata = isStandaloneTataModeLog(log);
  const tataCategory = isTata ? parseTataModeCategoryFromWorkoutId(log.workoutId) : null;
  const analyzed = analyzeCompletedLogExecution(log, log.dateKey);

  switch (challengeId) {
    case 'strength_base': {
      // 3 A/B/C main strength workouts on distinct days (excludes standalone Tata Mode micro-sessions)
      return { matched: !isTata && STRENGTH_ABC_TYPES.has(log.type) };
    }

    case 'free_hips': {
      // Confirmed hip mobility activities mapped onto existing hip_mobility / back_bulletproof /
      // Tata Mode mobility_reset & spine_hip_reset / primary hip_mobility exercises
      const hasPrimaryHipMobilityEx = Boolean(
        analyzed &&
          !analyzed.isUnconfirmedSession &&
          analyzed.exercises.some(ex => ex.meta.primaryCategory === 'hip_mobility')
      );
      const matched =
        log.type === 'hip_mobility' ||
        log.type === 'back_bulletproof' ||
        tataCategory === 'mobility_reset' ||
        tataCategory === 'spine_hip_reset' ||
        hasPrimaryHipMobilityEx;
      return { matched };
    }

    case 'supple_spine': {
      // Confirmed spine mobility activities mapped onto existing spine_thoracic / back_bulletproof /
      // Tata Mode spine_hip_reset / primary spine_thoracic_mobility exercises
      const hasPrimarySpineMobilityEx = Boolean(
        analyzed &&
          !analyzed.isUnconfirmedSession &&
          analyzed.exercises.some(ex => ex.meta.primaryCategory === 'spine_thoracic_mobility')
      );
      const matched =
        log.type === 'spine_thoracic' ||
        log.type === 'back_bulletproof' ||
        tataCategory === 'spine_hip_reset' ||
        hasPrimarySpineMobilityEx;
      return { matched };
    }

    case 'cardio_base': {
      // Confirmed cardio activities mapped onto running / tabata / walking_challenge /
      // Tata Mode cardio_micro / Training Balance cardiovascular_fitness domain
      const hasCardioDomain = Boolean(
        analyzed &&
          !analyzed.isUnconfirmedSession &&
          analyzed.activeDomains.has('cardiovascular_fitness')
      );
      const matched =
        CARDIO_WORKOUT_TYPES.has(log.type) ||
        tataCategory === 'cardio_micro' ||
        hasCardioDomain;
      return { matched };
    }

    case 'movement_explorer': {
      // Confirmed movement skills activities mapped onto animal_flow / bjj_flow / shadow_boxing /
      // Tata Mode movement_skills_micro / Training Balance movement_skills domain
      const hasMovementDomain = Boolean(
        analyzed &&
          !analyzed.isUnconfirmedSession &&
          analyzed.activeDomains.has('movement_skills')
      );
      const matched =
        MOVEMENT_SKILL_TYPES.has(log.type) ||
        tataCategory === 'movement_skills_micro' ||
        hasMovementDomain;
      return { matched };
    }

    case 'tata_mode_rhythm': {
      // Confirmed standalone Tata Mode micro-sessions
      return { matched: isTata };
    }

    case 'full_balance': {
      // Distinct development domains covered via Training Balance Engine (4 of 5 pillars)
      if (!analyzed || analyzed.isUnconfirmedSession || analyzed.activeDomains.size === 0) {
        return { matched: false, coveredDomains: [] };
      }
      return {
        matched: true,
        coveredDomains: Array.from(analyzed.activeDomains),
      };
    }

    default:
      return { matched: false };
  }
}

export interface ChallengeProgressEvaluation {
  progress: number;
  target: number;
  isCompleted: boolean;
  completedDateKey?: string;
  contributingLogKeys: string[];
  coveredDomains?: DevelopmentDomain[];
}

/**
 * Deterministically evaluates an active challenge instance strictly from deduplicated confirmed WorkoutLogs
 * within [instance.startDateKey, instance.endDateKey].
 */
export function evaluateChallengeProgress(
  instance: ChallengeInstance,
  workoutLogs: WorkoutLog[]
): ChallengeProgressEvaluation {
  const def = CHALLENGE_MAP[instance.challengeId];
  const target = def.target;

  // Deduplicate logs by stable WorkoutLog key and sort chronologically for deterministic completion date
  const uniqueMap = new Map<string, WorkoutLog>();
  for (const log of workoutLogs) {
    if (!log || !log.dateKey || !log.workoutId) continue;
    uniqueMap.set(getWorkoutLogKey(log), log);
  }

  const windowLogs = Array.from(uniqueMap.values())
    .filter(
      log =>
        log.dateKey >= instance.startDateKey &&
        log.dateKey <= instance.endDateKey &&
        isConfirmedActivityLog(log)
    )
    .sort((a, b) => {
      const dateCmp = a.dateKey.localeCompare(b.dateKey);
      if (dateCmp !== 0) return dateCmp;
      const timeCmp = (a.completedAt || '').localeCompare(b.completedAt || '');
      if (timeCmp !== 0) return timeCmp;
      return getWorkoutLogKey(a).localeCompare(getWorkoutLogKey(b));
    });

  if (instance.challengeId === 'strength_base') {
    const distinctDates = new Set<string>();
    const contributingLogKeys: string[] = [];
    let completedDateKey: string | undefined;

    for (const log of windowLogs) {
      const { matched } = doesConfirmedLogMatchChallenge('strength_base', log);
      if (!matched) continue;
      if (!distinctDates.has(log.dateKey)) {
        distinctDates.add(log.dateKey);
        contributingLogKeys.push(getWorkoutLogKey(log));
        if (distinctDates.size >= target && !completedDateKey) {
          completedDateKey = log.dateKey;
        }
      }
    }

    const progress = Math.min(target, distinctDates.size);
    return {
      progress,
      target,
      isCompleted: progress >= target,
      completedDateKey,
      contributingLogKeys,
    };
  }

  if (instance.challengeId === 'full_balance') {
    const coveredDomains = new Set<DevelopmentDomain>();
    const contributingLogKeys: string[] = [];
    let completedDateKey: string | undefined;

    for (const log of windowLogs) {
      const { matched, coveredDomains: domains } = doesConfirmedLogMatchChallenge('full_balance', log);
      if (!matched || !domains || domains.length === 0) continue;

      let addedNewDomain = false;
      for (const domain of domains) {
        if (!coveredDomains.has(domain)) {
          coveredDomains.add(domain);
          addedNewDomain = true;
        }
      }
      if (addedNewDomain) {
        contributingLogKeys.push(getWorkoutLogKey(log));
      }
      if (coveredDomains.size >= target && !completedDateKey) {
        completedDateKey = log.dateKey;
      }
    }

    const progress = Math.min(target, coveredDomains.size);
    return {
      progress,
      target,
      isCompleted: progress >= target,
      completedDateKey,
      contributingLogKeys,
      coveredDomains: Array.from(coveredDomains),
    };
  }

  // Activity-count challenges (free_hips, supple_spine, cardio_base, movement_explorer, tata_mode_rhythm)
  const contributingLogKeys: string[] = [];
  let completedDateKey: string | undefined;

  for (const log of windowLogs) {
    const { matched } = doesConfirmedLogMatchChallenge(instance.challengeId, log);
    if (!matched) continue;
    contributingLogKeys.push(getWorkoutLogKey(log));
    if (contributingLogKeys.length >= target && !completedDateKey) {
      completedDateKey = log.dateKey;
    }
  }

  const progress = Math.min(target, contributingLogKeys.length);
  return {
    progress,
    target,
    isCompleted: progress >= target,
    completedDateKey,
    contributingLogKeys,
  };
}

/**
 * Creates a unique stable attempt ID for a challenge starting on `startDateKey`.
 */
function createChallengeInstanceId(
  challengeId: ChallengeId,
  startDateKey: string,
  state: UserChallengeState
): string {
  const existingIds = new Set([
    ...state.active.map(c => c.id),
    ...state.history.map(c => c.id),
  ]);
  const base = `ch_${challengeId}_${startDateKey}`;
  if (!existingIds.has(base)) return base;
  let seq = 2;
  while (existingIds.has(`${base}_${seq}`)) {
    seq += 1;
  }
  return `${base}_${seq}`;
}

export interface ChallengeActionResult {
  accepted: boolean;
  reasonHr?: string;
  updatedProgression: UserProgression;
  instance?: ChallengeInstance;
  newlyCompletedChallenges: ChallengeInstance[];
}

/**
 * Accepts a challenge if active limit (<2) and cooldown rules allow it,
 * then immediately evaluates progress & reconciles XP via XP Engine Lite.
 */
export function acceptChallenge(
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  challengeId: ChallengeId,
  asOfDateKey: string = getZagrebDateString()
): ChallengeActionResult {
  const reconciledFirst = reconcileChallengesAndXp(progression, workoutLogs, asOfDateKey);
  const currentState = normalizeChallengeState(reconciledFirst.updatedProgression.challengeState);
  const check = canAcceptChallenge(challengeId, currentState, asOfDateKey);

  if (!check.allowed) {
    return {
      accepted: false,
      reasonHr: check.reasonHr,
      updatedProgression: reconciledFirst.updatedProgression,
      newlyCompletedChallenges: reconciledFirst.newlyCompletedChallenges,
    };
  }

  const def = CHALLENGE_MAP[challengeId];
  const endDateKey = addDaysToDateKey(asOfDateKey, def.durationDays - 1);
  const newInstance: ChallengeInstance = {
    id: createChallengeInstanceId(challengeId, asOfDateKey, currentState),
    challengeId,
    status: 'active',
    startDateKey: asOfDateKey,
    endDateKey,
    startedAt: new Date().toISOString(),
    progress: 0,
    target: def.target,
    xpReward: def.xpReward,
    contributingLogKeys: [],
  };

  const withAccepted: UserProgression = {
    ...reconciledFirst.updatedProgression,
    challengeState: {
      active: [...currentState.active, newInstance],
      history: currentState.history,
    },
  };

  const afterEval = reconcileChallengesAndXp(withAccepted, workoutLogs, asOfDateKey);
  const finalInstance =
    afterEval.updatedProgression.challengeState?.active.find(c => c.id === newInstance.id) ||
    afterEval.updatedProgression.challengeState?.history.find(c => c.id === newInstance.id) ||
    newInstance;

  return {
    accepted: true,
    updatedProgression: afterEval.updatedProgression,
    instance: finalInstance,
    newlyCompletedChallenges: [
      ...reconciledFirst.newlyCompletedChallenges,
      ...afterEval.newlyCompletedChallenges,
    ],
  };
}

/**
 * Abandons (leaves) an active challenge without any XP penalty or negative points.
 * Applies standard cooldown before the same challenge can be accepted again.
 */
export function abandonChallenge(
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  instanceId: string,
  asOfDateKey: string = getZagrebDateString()
): { abandoned: boolean; updatedProgression: UserProgression } {
  const currentState = normalizeChallengeState(progression.challengeState);
  const targetInstance = currentState.active.find(c => c.id === instanceId);
  if (!targetInstance) {
    return { abandoned: false, updatedProgression: progression };
  }

  const abandonedRecord: ChallengeInstance = {
    ...targetInstance,
    status: 'abandoned',
    endedDateKey: asOfDateKey,
    cooldownUntilDateKey: addDaysToDateKey(asOfDateKey, CHALLENGE_COOLDOWN_DAYS),
  };

  const nextState: UserChallengeState = {
    active: currentState.active.filter(c => c.id !== instanceId),
    history: [abandonedRecord, ...currentState.history].slice(0, MAX_STORED_CHALLENGE_HISTORY),
  };

  const nextProg: UserProgression = {
    ...progression,
    challengeState: nextState,
  };

  const { updatedProgression } = applyXpReconciliation(nextProg, workoutLogs);
  return { abandoned: true, updatedProgression };
}

/**
 * Evaluates all active challenges against confirmed WorkoutLogs, finalizes completed or expired
 * challenges, and reconciles total XP deterministically through XP Engine Lite.
 */
export function reconcileChallengesAndXp(
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  asOfDateKey: string = getZagrebDateString()
): {
  updatedProgression: UserProgression;
  newlyCompletedChallenges: ChallengeInstance[];
  newlyExpiredChallenges: ChallengeInstance[];
} {
  const currentState = normalizeChallengeState(progression.challengeState);
  const nextActive: ChallengeInstance[] = [];
  const newlyCompletedChallenges: ChallengeInstance[] = [];
  const newlyExpiredChallenges: ChallengeInstance[] = [];
  const nextHistory: ChallengeInstance[] = [...currentState.history];

  for (const activeItem of currentState.active) {
    const evaluation = evaluateChallengeProgress(activeItem, workoutLogs);

    if (evaluation.isCompleted) {
      const completedDateKey = evaluation.completedDateKey || asOfDateKey;
      const completedRecord: ChallengeInstance = {
        ...activeItem,
        status: 'completed',
        progress: evaluation.target,
        target: evaluation.target,
        completedDateKey,
        endedDateKey: completedDateKey,
        cooldownUntilDateKey: addDaysToDateKey(completedDateKey, CHALLENGE_COOLDOWN_DAYS),
        contributingLogKeys: evaluation.contributingLogKeys.slice(0, 20),
      };
      newlyCompletedChallenges.push(completedRecord);
      nextHistory.unshift(completedRecord);
      continue;
    }

    if (asOfDateKey > activeItem.endDateKey) {
      const expiredRecord: ChallengeInstance = {
        ...activeItem,
        status: 'expired',
        progress: evaluation.progress,
        target: evaluation.target,
        endedDateKey: activeItem.endDateKey,
        cooldownUntilDateKey: addDaysToDateKey(activeItem.endDateKey, CHALLENGE_COOLDOWN_DAYS),
        contributingLogKeys: evaluation.contributingLogKeys.slice(0, 20),
      };
      newlyExpiredChallenges.push(expiredRecord);
      nextHistory.unshift(expiredRecord);
      continue;
    }

    nextActive.push({
      ...activeItem,
      progress: evaluation.progress,
      target: evaluation.target,
      contributingLogKeys: evaluation.contributingLogKeys.slice(0, 20),
    });
  }

  const normalizedNext = normalizeChallengeState({
    active: nextActive,
    history: nextHistory,
  });

  const hasChallengeState =
    progression.challengeState !== undefined ||
    normalizedNext.active.length > 0 ||
    normalizedNext.history.length > 0;

  const progWithChallenges: UserProgression = hasChallengeState
    ? {
        ...progression,
        challengeState: normalizedNext,
      }
    : progression;

  const { updatedProgression } = applyXpReconciliation(progWithChallenges, workoutLogs);

  return {
    updatedProgression,
    newlyCompletedChallenges,
    newlyExpiredChallenges,
  };
}

/**
 * Deterministically merges local and remote (Firebase or Express) challenge states
 * so repeated syncs never duplicate progress, active slots, or completed rewards.
 */
export function mergeChallengeStates(
  localState?: Partial<UserChallengeState> | null,
  remoteState?: Partial<UserChallengeState> | null
): UserChallengeState | undefined {
  if (!localState && !remoteState) return undefined;

  const localNorm = normalizeChallengeState(localState);
  const remoteNorm = normalizeChallengeState(remoteState);

  // 1. Merge history by unique instance id (completed takes precedence over abandoned/expired)
  const historyMap = new Map<string, ChallengeInstance>();
  for (const item of [...localNorm.history, ...remoteNorm.history]) {
    const existing = historyMap.get(item.id);
    if (!existing) {
      historyMap.set(item.id, item);
    } else if (existing.status !== 'completed' && item.status === 'completed') {
      historyMap.set(item.id, item);
    } else if (
      existing.status === item.status &&
      (item.endedDateKey || '') > (existing.endedDateKey || '')
    ) {
      historyMap.set(item.id, item);
    }
  }

  const mergedHistory = Array.from(historyMap.values())
    .sort((a, b) =>
      (b.endedDateKey || b.completedDateKey || b.endDateKey).localeCompare(
        a.endedDateKey || a.completedDateKey || a.endDateKey
      )
    )
    .slice(0, MAX_STORED_CHALLENGE_HISTORY);

  const finalizedIds = new Set(mergedHistory.map(h => h.id));

  // 2. Merge active instances excluding anything already finalized in history
  const activeByChallengeId = new Map<ChallengeId, ChallengeInstance>();
  for (const item of [...remoteNorm.active, ...localNorm.active]) {
    if (finalizedIds.has(item.id)) continue;
    const existing = activeByChallengeId.get(item.challengeId);
    if (!existing) {
      activeByChallengeId.set(item.challengeId, item);
    } else if (
      item.startDateKey > existing.startDateKey ||
      (item.startDateKey === existing.startDateKey && item.progress > existing.progress)
    ) {
      activeByChallengeId.set(item.challengeId, item);
    }
  }

  const mergedActive = Array.from(activeByChallengeId.values())
    .sort((a, b) => a.startDateKey.localeCompare(b.startDateKey))
    .slice(0, MAX_ACTIVE_CHALLENGES);

  return {
    active: mergedActive,
    history: mergedHistory,
  };
}
