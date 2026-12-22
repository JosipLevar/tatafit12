import { BenchmarkResult, TataWorkoutMode, UserProgression, WorkoutLog, WorkoutMetrics, WorkoutType } from '../types/workout';
import {
  areAllBenchmarkTestsValid,
  getBenchmarkForDate,
  sanitizeBenchmarkResult,
  sortBenchmarkHistory,
} from './benchmarkProgression';
import { getZagrebDateString } from './dateUtils';
import { analyzeCompletedLogExecution } from './trainingBalanceEngine';
import { getExerciseMetadata } from '../data/exerciseCatalog';
import { assessExerciseAnatomicalSafety } from './anatomicalSafetyEngine';
import { classifyActualStrengthSlot } from './trainingQueueEngine';
import { dedupeWorkoutLogsByCanonicalIdentity, getCanonicalWorkoutLogIdentity } from './workoutLogSanitizer';
import { applyXpReconciliation, getActivityXpEventId, getWorkoutLogIdentityKey, getWorkoutLogKey } from './xpEngine';

export interface CompletionResult {
  updatedProgression: UserProgression;
  newlyUnlockedBadges: string[];
  xpGained: number;
}

const MAX_PROCESSED_WORKOUT_LOG_EVENTS = 500;

function hasProcessedWorkoutLogEvent(progression: UserProgression, identity: string): boolean {
  return Array.isArray(progression.completionEventIds) &&
    progression.completionEventIds.includes(identity);
}

function markWorkoutLogEventProcessed(progression: UserProgression, identity: string): void {
  const prior = Array.isArray(progression.completionEventIds)
    ? progression.completionEventIds.filter(id => typeof id === 'string' && id.length > 0)
    : [];
  progression.completionEventIds = Array.from(new Set([...prior, identity]))
    .slice(-MAX_PROCESSED_WORKOUT_LOG_EVENTS);
}

function getDaysBetweenDateKeys(fromDateKey: string, toDateKey: string): number {
  const [fy, fm, fd] = fromDateKey.split('-').map(Number);
  const [ty, tm, td] = toDateKey.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.max(0, Math.round((toUtc - fromUtc) / (1000 * 60 * 60 * 24)));
}

function getPrevDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

export function computeConsecutiveStreak(logs: WorkoutLog[], endDateKey: string | null): number {
  if (!endDateKey) return 0;
  const activeDates = new Set(
    logs.filter(l => l.status === 'completed' || l.status === 'rest_day').map(l => l.dateKey)
  );
  if (!activeDates.has(endDateKey)) return 0;
  let count = 0;
  let cursor = endDateKey;
  while (activeDates.has(cursor)) {
    count += 1;
    cursor = getPrevDateKey(cursor);
  }
  return count;
}

/**
 * Obrada završenog treninga:
 * XP se deterministički i idempotentno izračunava putem XP Engine Lite (`xpEngine.ts`),
 * dok progresija, niz (streak) i bedževi ostaju nepromijenjeni.
 */
export function processWorkoutCompletion(
  workoutType: WorkoutType,
  workoutId: string,
  difficultyFeedback: 'too_easy' | 'just_right' | 'too_hard' | undefined,
  painRating: number | undefined,
  currentProgression: UserProgression,
  allLogs: WorkoutLog[],
  modeUsed: TataWorkoutMode = 'standard',
  completedExerciseIds: string[] = [],
  targetDateKey?: string,
  metrics?: WorkoutMetrics,
  currentSessionIdentity?: string
): CompletionResult {
  const effectiveDateStr = targetDateKey || getZagrebDateString();
  const newlyUnlockedBadges: string[] = [];
  const updatedBase: UserProgression = JSON.parse(JSON.stringify(currentProgression));

  // Resolve the exact saved WorkoutLog using its canonical identity.
  const dedupedLogs = dedupeWorkoutLogsByCanonicalIdentity(allLogs);
  const currentSessionLog = currentSessionIdentity
    ? dedupedLogs.find(log => getCanonicalWorkoutLogIdentity(log) === currentSessionIdentity)
    : dedupedLogs.find(
        log =>
          log.status === 'completed' &&
          log.dateKey === effectiveDateStr &&
          log.workoutId === workoutId &&
          log.type === workoutType
      );
  const currentSessionIdentityResolved = currentSessionLog
    ? getCanonicalWorkoutLogIdentity(currentSessionLog)
    : currentSessionIdentity;
  const alreadyCountedSession =
    typeof currentSessionIdentityResolved === 'string' &&
    Array.isArray(currentProgression.completionEventIds) &&
    currentProgression.completionEventIds.includes(currentSessionIdentityResolved);

  // XP reconciliation always sees the full log set and keeps the legacy migration
  // exclusion. Completion side effects are guarded separately from the XP ledger.
  const { updatedProgression: updated, xpDelta: xpGained } = applyXpReconciliation(
    updatedBase,
    allLogs,
    {
      excludeLogKeysFromLegacyBaseline: [
        getWorkoutLogKey({ dateKey: effectiveDateStr, workoutId }),
      ],
    }
  );

  // Persist the completion-event identity alongside progression state. The bounded set
  // makes repeated save/sync processing idempotent without unbounded profile growth.
  if (!alreadyCountedSession) {
    updated.totalWorkoutsCompleted += 1;
    if (currentSessionIdentityResolved) {
      markWorkoutLogEventProcessed(updated, currentSessionIdentityResolved);
    }
  }

  if (!alreadyCountedSession) {
  // Streak logika (s podrškom za zamrzavanja niza i naknadni unos prošlih dana)
  const lastDate = updated.lastCompletedDate;
  if (!lastDate) {
    updated.currentStreak = Math.max(1, computeConsecutiveStreak(allLogs, effectiveDateStr));
    updated.lastCompletedDate = effectiveDateStr;
  } else if (effectiveDateStr > lastDate) {
    const diffDays = getDaysBetweenDateKeys(lastDate, effectiveDateStr);
    const missedDays = Math.max(0, diffDays - 1);

    if (diffDays <= 1) {
      updated.currentStreak += 1;
    } else if (missedDays >= 1 && (updated.streakFreezes || 0) >= missedDays) {
      updated.streakFreezes -= missedDays;
      updated.currentStreak += 1;
    } else {
      updated.currentStreak = 1;
    }
    updated.lastCompletedDate = effectiveDateStr;
    const chain = computeConsecutiveStreak(allLogs, updated.lastCompletedDate);
    updated.currentStreak = Math.max(updated.currentStreak, chain);
  } else if (effectiveDateStr < lastDate) {
    // Retroactive past date: keep newer lastCompletedDate, but extend streak if it bridges a gap!
    const chain = computeConsecutiveStreak(allLogs, lastDate);
    updated.currentStreak = Math.max(updated.currentStreak, chain);
  }

  if (updated.currentStreak > updated.bestStreak) {
    updated.bestStreak = updated.currentStreak;
  }

  }

  // Resolve the exact latest completed session for this workout/date. Strength A/B/C/D
  // global level progression must meet the same verified-execution threshold as the queue.
  const analyzedCurrentSession = currentSessionLog
    ? analyzeCompletedLogExecution(currentSessionLog, effectiveDateStr)
    : null;
  const verifiedStrengthSlot = analyzedCurrentSession
    ? classifyActualStrengthSlot(analyzedCurrentSession)
    : null;
  const isVerifiedStrengthSession = verifiedStrengthSlot !== null;
  const hasAnatomicalSafetyConstraint = Boolean(currentSessionLog?.performedExercises?.some(record =>
    record.status === 'completed' && record.painEvents?.length &&
    assessExerciseAnatomicalSafety(getExerciseMetadata(record.exerciseId), record.painEvents).level !== 'clear'
  ));

  if (!alreadyCountedSession) {
  // Global workout-level progression is reserved for standard/full sessions.
  // Micro sessions still earn XP and Training Balance credit, but must not scale the
  // next full program level from a deliberately abbreviated exposure.
  if (
    modeUsed !== 'micro' &&
    !hasAnatomicalSafetyConstraint &&
    typeof painRating === 'number' &&
    painRating >= 1 &&
    painRating <= 3
  ) {
    if (workoutType === 'shadow_boxing') {
      updated.shadowBoxingLevel = Math.min(5, (updated.shadowBoxingLevel || 1) + 1);
      updated.cardioEngineLevel = Math.min(10, (updated.cardioEngineLevel || 1) + 1);
      updated.runningDistanceKm = Math.min(3.5, Math.round((updated.runningDistanceKm + 0.3) * 10) / 10);
    } else if (workoutType === 'running') {
      updated.cardioEngineLevel = Math.min(10, (updated.cardioEngineLevel || 1) + 1);
      const hasActualDistance =
        typeof metrics?.actualDistanceKm === 'number' && metrics.actualDistanceKm > 0;
      if (painRating <= 2) {
        if (hasActualDistance && metrics!.actualDistanceKm! > updated.runningDistanceKm) {
          // Safe capped progression when actual distance exceeds the current target (max +0.4 km).
          const safeStepTarget = Math.min(metrics!.actualDistanceKm!, updated.runningDistanceKm + 0.4);
          updated.runningDistanceKm = Math.min(5.0, Math.round(safeStepTarget * 10) / 10);
        } else if (hasActualDistance && metrics!.actualDistanceKm! < updated.runningDistanceKm) {
          // Explicitly logged under-target distance is evidence to hold, not increase the next target.
        } else if (difficultyFeedback === 'too_easy') {
          updated.runningDistanceKm = Math.min(5.0, Math.round((updated.runningDistanceKm + 0.3) * 10) / 10);
        } else if (difficultyFeedback === 'just_right') {
          updated.runningDistanceKm = Math.min(5.0, Math.round((updated.runningDistanceKm + 0.2) * 10) / 10);
        }
      }
      updated.runningLevel = Math.min(10, updated.runningLevel + 1);
    } else if (workoutType === 'walking_challenge') {
      const currentStepsTarget = updated.walkingStepsTarget || 10000;
      if (
        painRating <= 2 &&
        typeof metrics?.actualSteps === 'number' &&
        metrics.actualSteps >= currentStepsTarget
      ) {
        updated.walkingStepsTarget = Math.min(15000, currentStepsTarget + 1000);
      }
    } else if (workoutType === 'challenge') {
      if (difficultyFeedback !== 'too_hard') {
        updated.challengePushups = Math.min(200, updated.challengePushups + 10);
      }
    } else if (workoutType === 'core_challenge') {
      if (difficultyFeedback !== 'too_hard') {
        updated.coreChallengeReps = Math.min(200, (updated.coreChallengeReps || 100) + 10);
      }
    } else if (
      workoutType === 'calisthenics' ||
      workoutType === 'isometrics' ||
      workoutType === 'squat_challenge' ||
      workoutType === 'strength_a' ||
      workoutType === 'strength_b' ||
      workoutType === 'strength_c' ||
      workoutType === 'strength_d'
    ) {
      if (
        difficultyFeedback !== 'too_hard' &&
        (!['strength_a', 'strength_b', 'strength_c', 'strength_d'].includes(workoutType) ||
          isVerifiedStrengthSession)
      ) {
        updated.calisthenicsLevel = Math.min(10, updated.calisthenicsLevel + 1);
      }
      if (workoutType === 'squat_challenge' && difficultyFeedback !== 'too_hard') {
        updated.squatsChallengeReps = Math.min(200, (updated.squatsChallengeReps || 100) + 10);
      }
    } else if (workoutType === 'emom' || workoutType === 'tabata') {
      updated.calisthenicsLevel = Math.min(10, updated.calisthenicsLevel + 1);
      updated.cardioEngineLevel = Math.min(10, (updated.cardioEngineLevel || 1) + 1);
      if (workoutType === 'tabata') {
        updated.runningDistanceKm = Math.min(3.5, Math.round((updated.runningDistanceKm + 0.2) * 10) / 10);
      }
    } else if (workoutType === 'pyramid') {
      updated.calisthenicsLevel = Math.min(10, updated.calisthenicsLevel + 1);
    } else if (workoutType === 'animal_flow') {
      updated.animalFlowLevel = Math.min(5, (updated.animalFlowLevel || 1) + 1);
      updated.bjjFlowLevel = Math.min(5, (updated.bjjFlowLevel || 1) + 1);
    } else if (
      workoutType === 'back_bulletproof' ||
      workoutType === 'hip_mobility' ||
      workoutType === 'spine_thoracic'
    ) {
      updated.backRehabCount += 1;
    } else if (workoutType === 'bjj_flow') {
      updated.bjjFlowLevel = Math.min(5, updated.bjjFlowLevel + 1);
    }
  }

  }

  if (!alreadyCountedSession) {
  // Provjera bedževa
  const existingBadges = new Set(updated.unlockedBadges);
  const checkAndUnlock = (badgeId: string, condition: boolean) => {
    if (condition && !existingBadges.has(badgeId)) {
      newlyUnlockedBadges.push(badgeId);
      updated.unlockedBadges.push(badgeId);
      existingBadges.add(badgeId);
    }
  };

  const todayReadiness = updated.readinessHistory?.[effectiveDateStr];
  const hadPoorSleep =
    todayReadiness?.sleepQuality === 'poor' || todayReadiness?.sleepQuality === 'terrible';

  const hasPlank =
    completedExerciseIds.some(id => id.includes('plank')) || workoutId.includes('plank');

  const hasUpperBackWork =
    workoutType === 'isometrics' ||
    workoutType === 'back_bulletproof' ||
    workoutType === 'spine_thoracic' ||
    workoutType === 'strength_b' ||
    workoutType === 'strength_c' ||
    workoutType === 'strength_d' ||
    workoutType === 'pyramid' ||
    workoutType === 'calisthenics' ||
    workoutType === 'challenge' ||
    completedExerciseIds.some(
      id =>
        id.includes('wall_angels') ||
        id.includes('trap_raise') ||
        id.includes('upper_back') ||
        id.includes('towel_row') ||
        id.includes('towel_pull') ||
        id.includes('band_seated_row') ||
        id.includes('band_split_stance_row') ||
        id.includes('band_hinge_row') ||
        id.includes('elbow_back') ||
        id.includes('scapular')
    );

  checkAndUnlock('badge_super_dad', updated.preferences.dadMode && updated.totalWorkoutsCompleted >= 1);
  checkAndUnlock('badge_night_shift', hadPoorSleep);
  checkAndUnlock('badge_incubator_hero', updated.totalWorkoutsCompleted >= 7);
  checkAndUnlock('badge_dad_micro_mode', modeUsed === 'micro');
  checkAndUnlock('badge_shadow_boxing_warrior', workoutType === 'shadow_boxing');
  checkAndUnlock('badge_steps_10k_walker', workoutType === 'walking_challenge');
  checkAndUnlock('badge_core_centurion', workoutType === 'core_challenge');
  checkAndUnlock('badge_animal_flow_master', workoutType === 'animal_flow');
  checkAndUnlock(
    'badge_crab_reach_king',
    workoutType === 'animal_flow' || completedExerciseIds.some(id => id.includes('crab_reach'))
  );
  checkAndUnlock(
    'badge_towel_bjj_grip',
    workoutType === 'isometrics' || completedExerciseIds.some(id => id.includes('towel'))
  );
  checkAndUnlock('badge_back_first_step', updated.backRehabCount >= 1);
  checkAndUnlock('badge_back_master_month', updated.backRehabCount >= 4);
  checkAndUnlock('badge_upper_back_armor', hasUpperBackWork);
  checkAndUnlock('badge_tibialis_beast', updated.backRehabCount >= 2);
  checkAndUnlock(
    'badge_pushup_centurion',
    workoutType === 'challenge' && updated.challengePushups >= 100
  );
  checkAndUnlock('badge_pyramid_master', workoutType === 'pyramid');
  checkAndUnlock('badge_first_run', workoutType === 'running' && typeof painRating === 'number' && painRating <= 2);
  checkAndUnlock('badge_streak_3', updated.currentStreak >= 3);
  checkAndUnlock('badge_streak_5', updated.currentStreak >= 5);
  checkAndUnlock('badge_streak_7', updated.currentStreak >= 7);
  checkAndUnlock('badge_streak_30', updated.currentStreak >= 30);
  checkAndUnlock('badge_plank_centurion', hasPlank);
  const matchingBenchmarkForDate =
    workoutType === 'benchmark'
      ? getBenchmarkForDate(updated.benchmarkHistory, effectiveDateStr)
      : null;
  checkAndUnlock(
    'badge_benchmark_champion',
    workoutType === 'benchmark' &&
      Boolean(matchingBenchmarkForDate && areAllBenchmarkTestsValid(matchingBenchmarkForDate))
  );

  }

  return {
    updatedProgression: updated,
    newlyUnlockedBadges,
    xpGained,
  };
}

/**
 * Obrada pametno evidentiranog DANA ODMORA (Recovery / Rest day):
 * - NEMA kazne!
 * - Rest Day uvijek daje 0 XP (čuva kontinuitet niza / streak)
 */
export function processRestDayLog(
  _reason: string,
  currentProgression: UserProgression,
  targetDateKey?: string,
  allLogs: WorkoutLog[] = []
): CompletionResult {
  const effectiveDateStr = targetDateKey || getZagrebDateString();
  const newlyUnlockedBadges: string[] = [];
  const updatedBase: UserProgression = JSON.parse(JSON.stringify(currentProgression));

  const { updatedProgression: updated } = applyXpReconciliation(updatedBase, allLogs);
  const xpGained = 0;
  const restDayLog = allLogs.find(
    log => log.dateKey === effectiveDateStr && log.status === 'rest_day'
  );
  const restDayIdentity = restDayLog
    ? getCanonicalWorkoutLogIdentity(restDayLog)
    : getCanonicalWorkoutLogIdentity({
        dateKey: effectiveDateStr,
        workoutId: `rest_${effectiveDateStr}`,
      });
  const alreadyCountedRestDay = hasProcessedWorkoutLogEvent(updated, restDayIdentity);

  if (!alreadyCountedRestDay) {
    updated.restDaysCount = (updated.restDaysCount || 0) + 1;
    markWorkoutLogEventProcessed(updated, restDayIdentity);

    // Dan odmora čuva i nastavlja kontinuitet (i za naknadni unos prošlih dana).
    const lastDate = updated.lastCompletedDate;
    if (!lastDate) {
      updated.currentStreak = Math.max(1, computeConsecutiveStreak(allLogs, effectiveDateStr));
      updated.lastCompletedDate = effectiveDateStr;
    } else if (effectiveDateStr > lastDate) {
      const diffDays = getDaysBetweenDateKeys(lastDate, effectiveDateStr);
      const missedDays = Math.max(0, diffDays - 1);

      if (diffDays <= 1) {
        updated.currentStreak += 1;
      } else if (missedDays >= 1 && (updated.streakFreezes || 0) >= missedDays) {
        updated.streakFreezes -= missedDays;
        updated.currentStreak += 1;
      } else {
        updated.currentStreak = 1;
      }
      updated.lastCompletedDate = effectiveDateStr;
      const chain = computeConsecutiveStreak(allLogs, updated.lastCompletedDate);
      updated.currentStreak = Math.max(updated.currentStreak, chain);
    } else if (effectiveDateStr < lastDate) {
      const chain = computeConsecutiveStreak(allLogs, lastDate);
      updated.currentStreak = Math.max(updated.currentStreak, chain);
    }

    if (updated.currentStreak > updated.bestStreak) {
      updated.bestStreak = updated.currentStreak;
    }
  }

  const existingBadges = new Set(updated.unlockedBadges);
  if (!existingBadges.has('badge_recovery_master')) {
    newlyUnlockedBadges.push('badge_recovery_master');
    updated.unlockedBadges.push('badge_recovery_master');
  }
  const todayReadiness = updated.readinessHistory?.[effectiveDateStr];
  const hadPoorSleep =
    todayReadiness?.sleepQuality === 'poor' || todayReadiness?.sleepQuality === 'terrible';
  if (hadPoorSleep && !existingBadges.has('badge_night_shift')) {
    newlyUnlockedBadges.push('badge_night_shift');
    updated.unlockedBadges.push('badge_night_shift');
  }
  if (updated.currentStreak >= 5 && !existingBadges.has('badge_streak_5')) {
    newlyUnlockedBadges.push('badge_streak_5');
    updated.unlockedBadges.push('badge_streak_5');
  }

  return {
    updatedProgression: updated,
    newlyUnlockedBadges,
    xpGained,
  };
}

/**
 * Obrada PRESKOČENOG treninga:
 * - Nema oduzimanja XP-a!
 * - Troši streak freeze ako postoji, ili resetira streak na 0.
 */
export function processWorkoutSkip(
  _workoutType: WorkoutType,
  currentProgression: UserProgression,
  currentSessionIdentity?: string,
  targetDateKey?: string
): UserProgression {
  const todayStr = targetDateKey || getZagrebDateString();
  const updated: UserProgression = JSON.parse(JSON.stringify(currentProgression));

  if (currentSessionIdentity && hasProcessedWorkoutLogEvent(updated, currentSessionIdentity)) {
    return updated;
  }
  if (currentSessionIdentity) {
    markWorkoutLogEventProcessed(updated, currentSessionIdentity);
  }

  updated.skippedWorkoutsCount += 1;
  updated.lastSkippedDate = todayStr;

  if (updated.streakFreezes > 0) {
    updated.streakFreezes -= 1;
  } else {
    updated.currentStreak = 0;
  }

  return updated;
}

/**
 * Kupnja nagrade iz XP trgovine
 */
export function redeemXpReward(
  rewardId: string,
  cost: number,
  currentProgression: UserProgression
): { success: boolean; updatedProgression: UserProgression; error?: string } {
  const availableXp = currentProgression.xp - (currentProgression.spentXp || 0);
  if (availableXp < cost) {
    return {
      success: false,
      updatedProgression: currentProgression,
      error: `Nemaš dovoljno bodova. Potrebno: ${cost} XP, imaš: ${availableXp} XP.`
    };
  }

  const updated: UserProgression = JSON.parse(JSON.stringify(currentProgression));
  updated.spentXp = (updated.spentXp || 0) + cost;
  if (!updated.redeemedRewardIds) {
    updated.redeemedRewardIds = [];
  }
  updated.redeemedRewardIds.push(rewardId);

  if (rewardId === 'reward_streak_freeze') {
    updated.streakFreezes = (updated.streakFreezes || 0) + 1;
  }

  return {
    success: true,
    updatedProgression: updated
  };
}

/**
 * Spremanje rezultata Benchmark testiranja (Wall Sit, Plank, Max Sklekovi, Prone W-Hold).
 * - Čuva stabilan `id` pri uređivanju postojećeg datuma.
 * - Uvijek deterministički sortira `benchmarkHistory` po `dateKey`.
 * - Bedž `badge_benchmark_champion` dodjeljuje ISKLJUČIVO ako su sva 4 testa strogo `valid`.
 */
export function recordBenchmarkResult(
  result: BenchmarkResult,
  currentProgression: UserProgression
): { updatedProgression: UserProgression; newlyUnlockedBadges: string[]; bonusXp: number } {
  const updated: UserProgression = JSON.parse(JSON.stringify(currentProgression));
  const newlyUnlockedBadges: string[] = [];

  if (!updated.benchmarkHistory) {
    updated.benchmarkHistory = [];
  }

  const existingSameDate = updated.benchmarkHistory.find(b => b.dateKey === result.dateKey);
  const sanitized = sanitizeBenchmarkResult({
    ...result,
    id: existingSameDate?.id || result.id || `bench_${result.dateKey}`,
  });
  const normalizedResult: BenchmarkResult = sanitized || {
    ...result,
    id: existingSameDate?.id || result.id || `bench_${result.dateKey}`,
  };

  updated.benchmarkHistory = sortBenchmarkHistory([
    ...updated.benchmarkHistory.filter(b => b.dateKey !== normalizedResult.dateKey),
    normalizedResult,
  ]);

  // Benchmark dobiva do 120 XP putem XP Engine Lite proporcionalno valjanim testovima (bez duplog +75 bonusa)
  const bonusXp = 0;

  const existingBadges = new Set(updated.unlockedBadges);
  if (areAllBenchmarkTestsValid(normalizedResult) && !existingBadges.has('badge_benchmark_champion')) {
    newlyUnlockedBadges.push('badge_benchmark_champion');
    updated.unlockedBadges.push('badge_benchmark_champion');
  }

  return {
    updatedProgression: updated,
    newlyUnlockedBadges,
    bonusXp,
  };
}

/**
 * Namjenska obrada završenog Benchmark testiranja (Benchmark 2.0).
 *
 * Razlike u odnosu na generički `processWorkoutCompletion`:
 * - Ne prima niti pretpostavlja `painRating: 1` niti `difficultyFeedback: 'just_right'`.
 * - Nikada ne mijenja `calisthenicsLevel`, `runningLevel`, `cardioEngineLevel`, `backRehabCount` ni druge levele.
 * - Ažurira `totalWorkoutsCompleted`, `lastCompletedDate`, `currentStreak` / `bestStreak` i pomiruje XP
 *   isključivo kroz `xpEngine.ts` (proporcionalno valjanim testovima, max 120 XP).
 * - Bedž `badge_benchmark_champion` dodjeljuje samo ako su sva 4/4 testa strogo `valid`.
 */
export function processBenchmarkCompletion(
  result: BenchmarkResult,
  benchmarkLog: WorkoutLog,
  currentProgression: UserProgression,
  allLogs: WorkoutLog[],
  targetDateKey?: string
): CompletionResult {
  const effectiveDateStr = targetDateKey || benchmarkLog.dateKey || getZagrebDateString();
  const newlyUnlockedBadges: string[] = [];
  const updatedBase: UserProgression = JSON.parse(JSON.stringify(currentProgression));

  const benchmarkIdentity = {
    dateKey: effectiveDateStr,
    workoutId: benchmarkLog.workoutId,
    sessionId: benchmarkLog.sessionId,
  };
  const benchmarkLogKey = getWorkoutLogKey(benchmarkIdentity);
  const sameWorkoutSessions = allLogs
    .filter(log => getWorkoutLogKey(log) === benchmarkLogKey)
    .slice()
    .sort((a, b) => {
      const byTime = (a.completedAt || '').localeCompare(b.completedAt || '');
      return byTime !== 0
        ? byTime
        : getWorkoutLogIdentityKey(a).localeCompare(getWorkoutLogIdentityKey(b));
    });
  const isAdditionalSameDaySession =
    sameWorkoutSessions.length > 1 &&
    getWorkoutLogIdentityKey(sameWorkoutSessions[0]) !== getWorkoutLogIdentityKey(benchmarkLog);
  const benchmarkEventId = getActivityXpEventId(benchmarkIdentity, isAdditionalSameDaySession);
  const benchmarkIdentityKey = getCanonicalWorkoutLogIdentity(benchmarkIdentity);
  // completionEventIds is authoritative for new data; XP history remains a compatibility
  // fallback for benchmarks already processed before the progression-event ledger existed.
  const wasAlreadyCounted =
    hasProcessedWorkoutLogEvent(currentProgression, benchmarkIdentityKey) ||
    currentProgression.xpLedger?.[benchmarkEventId] !== undefined ||
    currentProgression.xpLegacyLogKeys?.includes(benchmarkLogKey) === true;

  const { updatedProgression: updated, xpDelta: xpGained } = applyXpReconciliation(
    updatedBase,
    allLogs,
    {
      excludeLogKeysFromLegacyBaseline: [benchmarkLogKey],
    }
  );
  if (!wasAlreadyCounted) {
    updated.totalWorkoutsCompleted += 1;
    markWorkoutLogEventProcessed(updated, benchmarkIdentityKey);

    // Identična streak logika kao za redovnu trening aktivnost.
    const lastDate = updated.lastCompletedDate;
    if (!lastDate) {
      updated.currentStreak = Math.max(1, computeConsecutiveStreak(allLogs, effectiveDateStr));
      updated.lastCompletedDate = effectiveDateStr;
    } else if (effectiveDateStr > lastDate) {
      const diffDays = getDaysBetweenDateKeys(lastDate, effectiveDateStr);
      const missedDays = Math.max(0, diffDays - 1);

      if (diffDays <= 1) {
        updated.currentStreak += 1;
      } else if (missedDays >= 1 && (updated.streakFreezes || 0) >= missedDays) {
        updated.streakFreezes -= missedDays;
        updated.currentStreak += 1;
      } else {
        updated.currentStreak = 1;
      }
      updated.lastCompletedDate = effectiveDateStr;
      const chain = computeConsecutiveStreak(allLogs, updated.lastCompletedDate);
      updated.currentStreak = Math.max(updated.currentStreak, chain);
    } else if (effectiveDateStr < lastDate) {
      const chain = computeConsecutiveStreak(allLogs, lastDate);
      updated.currentStreak = Math.max(updated.currentStreak, chain);
    }

    if (updated.currentStreak > updated.bestStreak) {
      updated.bestStreak = updated.currentStreak;
    }
  }

  const existingBadges = new Set(updated.unlockedBadges);
  const checkAndUnlock = (badgeId: string, condition: boolean) => {
    if (condition && !existingBadges.has(badgeId)) {
      newlyUnlockedBadges.push(badgeId);
      updated.unlockedBadges.push(badgeId);
      existingBadges.add(badgeId);
    }
  };

  const todayReadiness = updated.readinessHistory?.[effectiveDateStr];
  const hadPoorSleep =
    todayReadiness?.sleepQuality === 'poor' || todayReadiness?.sleepQuality === 'terrible';

  checkAndUnlock('badge_super_dad', updated.preferences.dadMode && updated.totalWorkoutsCompleted >= 1);
  checkAndUnlock('badge_night_shift', hadPoorSleep);
  checkAndUnlock('badge_incubator_hero', updated.totalWorkoutsCompleted >= 7);
  checkAndUnlock('badge_streak_3', updated.currentStreak >= 3);
  checkAndUnlock('badge_streak_5', updated.currentStreak >= 5);
  checkAndUnlock('badge_streak_7', updated.currentStreak >= 7);
  checkAndUnlock('badge_streak_30', updated.currentStreak >= 30);
  checkAndUnlock('badge_benchmark_champion', areAllBenchmarkTestsValid(result));

  return {
    updatedProgression: updated,
    newlyUnlockedBadges,
    xpGained,
  };
}

/**
 * Reconciles lastCompletedDate, streak, and benchmark dateKey when moving an existing
 * workout log from one date (e.g., today 2 AM) to another date (e.g., yesterday).
 */
export function reconcileProgressionAfterLogMove(
  fromDateKey: string,
  toDateKey: string,
  movedLog: WorkoutLog,
  updatedLogs: WorkoutLog[],
  currentProgression: UserProgression
): UserProgression {
  const updated: UserProgression = JSON.parse(JSON.stringify(currentProgression));

  if (movedLog.type === 'benchmark' && Array.isArray(updated.benchmarkHistory)) {
    updated.benchmarkHistory = updated.benchmarkHistory.map(b =>
      b.dateKey === fromDateKey ? { ...b, dateKey: toDateKey } : b
    );
  }

  const activeDates = updatedLogs
    .filter(l => l.status === 'completed' || l.status === 'rest_day')
    .map(l => l.dateKey)
    .sort();
  const latestActiveDate = activeDates.length > 0 ? activeDates[activeDates.length - 1] : null;
  updated.lastCompletedDate = latestActiveDate;

  const chain = computeConsecutiveStreak(updatedLogs, latestActiveDate);
  updated.currentStreak = Math.max(chain, updated.currentStreak || 0);
  if (updated.currentStreak > updated.bestStreak) {
    updated.bestStreak = updated.currentStreak;
  }

  const { updatedProgression: xpReconciled } = applyXpReconciliation(updated, updatedLogs);
  return xpReconciled;
}
