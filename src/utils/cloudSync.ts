import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  UserProgression,
  WorkoutLog,
} from '../types/workout';
import {
  ALL_VALID_EQUIPMENT_IDS,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { TodayState } from './storage';
import { getZagrebDateString } from './dateUtils';
import { mergeTodayStatesSafely } from './workoutLogging';
import {
  ALLOWED_MODES,
  ALLOWED_WORKOUT_TYPES,
  deserializeWorkoutLogFromFirestore,
  makeSafeLogDocId,
  sanitizeExerciseFeedbackMap,
  sanitizeExerciseSetsMap,
  sanitizeWorkoutLogForFirestore,
} from './workoutLogSanitizer';
import {
  compactLegacyKeysForStorage,
  mergePersistedChallengeLedgerEntries,
  resolveMergedXpMigrationState,
} from './xpEngine';
import {
  MAX_ACTIVE_CHALLENGES,
  MAX_STORED_CHALLENGE_HISTORY,
  mergeChallengeStates,
  normalizeChallengeState,
  reconcileChallengesAndXp,
} from './challengeEngine';
import type { ChallengeInstance } from '../types/workout';

export {
  deserializeWorkoutLogFromFirestore,
  makeSafeLogDocId,
  sanitizeWorkoutLogForFirestore,
};

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' && !Number.isNaN(val) ? val : fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeProgressionForFirestore(prog: UserProgression): Record<string, unknown> {
  const safeMode = prog.preferences?.activeTataMode && ALLOWED_MODES.has(prog.preferences.activeTataMode)
    ? prog.preferences.activeTataMode
    : 'standard';

  const preferences: Record<string, unknown> = {
    dadMode: Boolean(prog.preferences?.dadMode ?? true),
    soundEnabled: Boolean(prog.preferences?.soundEnabled ?? true),
    backInjuryAwareness: Boolean(prog.preferences?.backInjuryAwareness ?? true),
    activeTataMode: safeMode,
  };
  if (typeof prog.preferences?.voiceCuesEnabled === 'boolean') {
    preferences.voiceCuesEnabled = prog.preferences.voiceCuesEnabled;
  }

  const unlockedBadges = Array.from(
    new Set((prog.unlockedBadges || []).filter((b): b is string => typeof b === 'string' && b.length > 0))
  ).slice(0, 100);

  const redeemedRewardIds = (prog.redeemedRewardIds || [])
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .slice(0, 100);

  const benchmarkHistory = Array.isArray(prog.benchmarkHistory)
    ? prog.benchmarkHistory.slice(-100).map(b => stripUndefinedDeep(b))
    : [];

  const readinessEntries = Object.entries(prog.readinessHistory || {}).slice(-900);
  const readinessHistory = stripUndefinedDeep(Object.fromEntries(readinessEntries));

  const lastCompletedDate =
    typeof prog.lastCompletedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prog.lastCompletedDate)
      ? prog.lastCompletedDate
      : null;
  const lastSkippedDate =
    typeof prog.lastSkippedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prog.lastSkippedDate)
      ? prog.lastSkippedDate
      : null;

  const equipmentInventory = normalizeUserEquipmentInventory(prog.equipmentInventory)
    .filter(id => ALL_VALID_EQUIPMENT_IDS.has(id))
    .slice(0, 20);

  const { xpLegacyLogKeys, xpLegacyCutoffDate } = compactLegacyKeysForStorage(
    prog.xpLegacyLogKeys || [],
    prog.xpLegacyCutoffDate,
    500
  );

  const xpMigratedAt =
    typeof prog.xpMigratedAt === 'string' && prog.xpMigratedAt.length >= 10
      ? prog.xpMigratedAt.slice(0, 40)
      : undefined;

  const xpLedgerEntries = Object.entries(prog.xpLedger || {})
    .filter(([k, v]) => typeof k === 'string' && k.length > 0 && k.length <= 180 && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000)
    .slice(0, 1000);
  const xpLedger = Object.fromEntries(xpLedgerEntries);

  const sanitized: Record<string, unknown> = {
    calisthenicsLevel: clampNum(prog.calisthenicsLevel, 1, 100, 1),
    runningLevel: clampNum(prog.runningLevel, 1, 100, 1),
    runningDistanceKm: clampNum(prog.runningDistanceKm, 0, 100, 1),
    cardioEngineLevel: clampNum(prog.cardioEngineLevel, 1, 100, 1),
    challengePushups: clampNum(prog.challengePushups, 0, 10000, 100),
    walkingStepsTarget: clampNum(prog.walkingStepsTarget, 0, 100000, 10000),
    coreChallengeReps: clampNum(prog.coreChallengeReps, 0, 10000, 100),
    squatsChallengeReps: clampNum(prog.squatsChallengeReps, 0, 10000, 100),
    shadowBoxingLevel: clampNum(prog.shadowBoxingLevel, 1, 100, 1),
    bjjFlowLevel: clampNum(prog.bjjFlowLevel, 1, 100, 1),
    animalFlowLevel: clampNum(prog.animalFlowLevel, 1, 100, 1),
    backRehabCount: clampNum(prog.backRehabCount, 0, 10000, 0),
    totalWorkoutsCompleted: clampNum(prog.totalWorkoutsCompleted, 0, 100000, 0),
    restDaysCount: clampNum(prog.restDaysCount, 0, 100000, 0),
    skippedWorkoutsCount: clampNum(prog.skippedWorkoutsCount, 0, 100000, 0),
    currentStreak: clampNum(prog.currentStreak, 0, 10000, 0),
    bestStreak: clampNum(prog.bestStreak, 0, 10000, 0),
    lastCompletedDate,
    lastSkippedDate,
    xp: clampNum(prog.xp, 0, 10000000, 0),
    spentXp: clampNum(prog.spentXp, 0, 10000000, 0),
    streakFreezes: clampNum(prog.streakFreezes, 0, 100, 2),
    unlockedBadges,
    redeemedRewardIds,
    readinessHistory,
    benchmarkHistory,
    equipmentInventory,
    preferences,
  };

  if (typeof prog.xpBaseline === 'number' && Number.isFinite(prog.xpBaseline)) {
    sanitized.xpBaseline = clampNum(prog.xpBaseline, 0, 10000000, 0);
  }
  if (Object.keys(xpLedger).length > 0 || prog.xpLedger !== undefined) {
    sanitized.xpLedger = xpLedger;
  }
  if (xpLegacyLogKeys.length > 0 || prog.xpLegacyLogKeys !== undefined) {
    sanitized.xpLegacyLogKeys = xpLegacyLogKeys;
  }
  if (xpLegacyCutoffDate) {
    sanitized.xpLegacyCutoffDate = xpLegacyCutoffDate;
  }
  if (xpMigratedAt) {
    sanitized.xpMigratedAt = xpMigratedAt;
  }

  if (prog.challengeState !== undefined) {
    const norm = normalizeChallengeState(prog.challengeState);
    const sanitizeChallengeItem = (item: ChallengeInstance): Record<string, unknown> => {
      const out: Record<string, unknown> = {
        id: String(item.id).slice(0, 80),
        challengeId: item.challengeId,
        status: item.status,
        startDateKey: item.startDateKey,
        endDateKey: item.endDateKey,
        startedAt:
          typeof item.startedAt === 'string' && item.startedAt.length >= 10
            ? item.startedAt.slice(0, 40)
            : `${item.startDateKey}T00:00:00.000Z`,
        progress: clampNum(item.progress, 0, 100, 0),
        target: clampNum(item.target, 1, 100, 1),
        xpReward: clampNum(item.xpReward, 0, 1000, 0),
      };
      if (item.endedDateKey && /^\d{4}-\d{2}-\d{2}$/.test(item.endedDateKey)) {
        out.endedDateKey = item.endedDateKey;
      }
      if (item.completedDateKey && /^\d{4}-\d{2}-\d{2}$/.test(item.completedDateKey)) {
        out.completedDateKey = item.completedDateKey;
      }
      if (item.cooldownUntilDateKey && /^\d{4}-\d{2}-\d{2}$/.test(item.cooldownUntilDateKey)) {
        out.cooldownUntilDateKey = item.cooldownUntilDateKey;
      }
      if (Array.isArray(item.contributingLogKeys)) {
        out.contributingLogKeys = Array.from(
          new Set(
            item.contributingLogKeys
              .filter((k): k is string => typeof k === 'string' && k.length > 0)
              .map(k => k.slice(0, 160))
          )
        ).slice(0, 20);
      }
      return out;
    };

    sanitized.challengeState = {
      active: norm.active.slice(0, MAX_ACTIVE_CHALLENGES).map(sanitizeChallengeItem),
      history: norm.history.slice(0, MAX_STORED_CHALLENGE_HISTORY).map(sanitizeChallengeItem),
    };
  }

  return sanitized;
}

export function sanitizeTodayStateForFirestore(ts: TodayState): Record<string, unknown> {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(ts.dateKey) ? ts.dateKey : getZagrebDateString();
  const workoutId =
    typeof ts.workoutId === 'string' && ts.workoutId.trim().length > 0
      ? ts.workoutId.trim().slice(0, 128)
      : null;

  const completedExerciseIds = Array.from(
    new Set((ts.completedExerciseIds || []).filter((id): id is string => typeof id === 'string' && id.length > 0))
  ).slice(0, 60);

  const skippedExerciseIds = Array.from(
    new Set((ts.skippedExerciseIds || []).filter((id): id is string => typeof id === 'string' && id.length > 0))
  ).slice(0, 60);

  const exerciseRepsEntries = Object.entries(ts.exerciseReps || {})
    .filter(([, v]) => typeof v === 'number' && !Number.isNaN(v))
    .slice(0, 60);
  const exerciseReps = Object.fromEntries(exerciseRepsEntries);

  const replacementEntries = Object.entries(ts.exerciseReplacements || {}).slice(0, 30);
  const exerciseReplacements = stripUndefinedDeep(Object.fromEntries(replacementEntries));

  const customWorkoutSwap =
    typeof ts.customWorkoutSwap === 'string' && ts.customWorkoutSwap.length > 0
      ? ts.customWorkoutSwap.slice(0, 40)
      : null;

  let customAiWorkout: Record<string, unknown> | null = null;
  if (ts.customAiWorkout && typeof ts.customAiWorkout === 'object' && Array.isArray(ts.customAiWorkout.exercises)) {
    const cw = ts.customAiWorkout;
    const safeType = ALLOWED_WORKOUT_TYPES.has(cw.type) ? cw.type : 'calisthenics';
    customAiWorkout = stripUndefinedDeep({
      id: String(cw.id || `ai_custom_${dateKey}`).slice(0, 100),
      dateKey,
      title: String(cw.title || 'AI Prilagođeni Trening').slice(0, 140),
      type: safeType,
      typeLabel: String(cw.typeLabel || 'AI Trening').slice(0, 60),
      tagline: String(cw.tagline || '').slice(0, 160),
      durationMin: clampNum(cw.durationMin, 5, 120, 20),
      intensity: cw.intensity === 'Lagan' || cw.intensity === 'Visok' ? cw.intensity : 'Umjeren',
      level: clampNum(cw.level, 1, 10, 2),
      isSplitFriendly: Boolean(cw.isSplitFriendly),
      isMandatoryBackRoutine: Boolean(cw.isMandatoryBackRoutine),
      isCustomAiWorkout: true,
      description: String(cw.description || '').slice(0, 600),
      dadTip: String(cw.dadTip || '').slice(0, 300),
      progressionSummary: cw.progressionSummary ? String(cw.progressionSummary).slice(0, 200) : undefined,
      muscleGroups: Array.isArray(cw.muscleGroups) ? cw.muscleGroups.slice(0, 8) : undefined,
      exercises: cw.exercises.slice(0, 10),
    });
  }

  const exerciseSets = sanitizeExerciseSetsMap(ts.exerciseSets);
  const exerciseFeedback = sanitizeExerciseFeedbackMap(ts.exerciseFeedback);
  const sessionStartedAt =
    typeof ts.sessionStartedAt === 'string' &&
    ts.sessionStartedAt.trim().length >= 10 &&
    ts.sessionStartedAt.trim().length <= 40
      ? ts.sessionStartedAt.trim()
      : null;

  return {
    dateKey,
    workoutId,
    completedExerciseIds,
    skippedExerciseIds,
    exerciseReps,
    exerciseReplacements,
    ...(Object.keys(exerciseSets).length > 0 ? { exerciseSets } : {}),
    ...(Object.keys(exerciseFeedback).length > 0 ? { exerciseFeedback } : {}),
    ...(sessionStartedAt !== null ? { sessionStartedAt } : {}),
    customWorkoutSwap,
    customAiWorkout,
    warmupCompleted: Boolean(ts.warmupCompleted),
  };
}

function getPreviousDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

function countConsecutiveLogChain(logs: WorkoutLog[], endDateKey: string | null): number {
  if (!endDateKey) return 0;
  const activeDates = new Set(
    logs.filter(l => l.status === 'completed' || l.status === 'rest_day').map(l => l.dateKey)
  );
  if (!activeDates.has(endDateKey)) return 0;
  let count = 0;
  let cursor = endDateKey;
  while (activeDates.has(cursor)) {
    count += 1;
    cursor = getPreviousDateKey(cursor);
  }
  return count;
}

export function mergeCloudAndLocalData(
  localProgression: UserProgression,
  localLogs: WorkoutLog[],
  localToday: TodayState,
  cloudProgression: Partial<UserProgression> | null,
  cloudLogs: WorkoutLog[],
  cloudToday: Partial<TodayState> | null,
  options?: { authoritativeCloudLogs?: boolean; asOfDateKey?: string }
): {
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  todayState: TodayState;
} {
  const logMap = new Map<string, WorkoutLog>();
  if (options?.authoritativeCloudLogs) {
    cloudLogs.forEach(l => logMap.set(`${l.dateKey}_${l.workoutId}`, l));
  } else {
    localLogs.forEach(l => logMap.set(`${l.dateKey}_${l.workoutId}`, l));
    cloudLogs.forEach(l => logMap.set(`${l.dateKey}_${l.workoutId}`, l));
  }
  const mergedLogs = Array.from(logMap.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  const cp = cloudProgression || {};
  const benchMap = new Map<string, any>();
  (localProgression.benchmarkHistory || []).forEach(b => benchMap.set(b.dateKey || b.id, b));
  (cp.benchmarkHistory || []).forEach(b => benchMap.set(b.dateKey || b.id, b));

  const latestActiveLogDate =
    mergedLogs.find(l => l.status === 'completed' || l.status === 'rest_day')?.dateKey || '';
  const localLast = localProgression.lastCompletedDate || '';
  const cloudLast = cp.lastCompletedDate || '';
  const newestDateCandidates = [localLast, cloudLast, latestActiveLogDate].filter(Boolean).sort();
  const mergedLastCompletedDate =
    newestDateCandidates.length > 0 ? newestDateCandidates[newestDateCandidates.length - 1] : null;

  const cloudIsNewer =
    cloudLast > localLast ||
    (cloudLast === localLast &&
      (cloudLogs.length > localLogs.length || (cp.xp || 0) > (localProgression.xp || 0)));

  const completedLogsCount = mergedLogs.filter(l => l.status === 'completed').length;
  const restLogsCount = mergedLogs.filter(l => l.status === 'rest_day').length;
  const consecutiveChain = countConsecutiveLogChain(mergedLogs, mergedLastCompletedDate);

  const chosenStreak = cloudIsNewer
    ? (cp.currentStreak ?? localProgression.currentStreak ?? 0)
    : localProgression.currentStreak || 0;
  const reconciledCurrentStreak = Math.max(chosenStreak, consecutiveChain);
  const reconciledBestStreak = Math.max(
    localProgression.bestStreak || 0,
    cp.bestStreak || 0,
    reconciledCurrentStreak
  );

  const baseMerged = cloudIsNewer
    ? { ...localProgression, ...cp }
    : { ...cp, ...localProgression };

  const resolvedXp = resolveMergedXpMigrationState(
    localProgression,
    cloudProgression,
    cloudLogs,
    true
  );

  const rawMergedProg: UserProgression = {
    ...baseMerged,
    lastCompletedDate: mergedLastCompletedDate,
    totalWorkoutsCompleted: Math.max(
      localProgression.totalWorkoutsCompleted || 0,
      cp.totalWorkoutsCompleted || 0,
      completedLogsCount
    ),
    restDaysCount: Math.max(
      localProgression.restDaysCount || 0,
      cp.restDaysCount || 0,
      restLogsCount
    ),
    currentStreak: reconciledCurrentStreak,
    bestStreak: reconciledBestStreak,
    xp: resolvedXp.xp,
    xpBaseline: resolvedXp.xpBaseline,
    xpLedger: {
      ...(baseMerged.xpLedger || {}),
      ...mergePersistedChallengeLedgerEntries(localProgression.xpLedger, cp.xpLedger),
    },
    xpLegacyLogKeys: resolvedXp.xpLegacyLogKeys,
    xpLegacyCutoffDate: resolvedXp.xpLegacyCutoffDate,
    xpMigratedAt: resolvedXp.xpMigratedAt,
    spentXp: Math.max(localProgression.spentXp || 0, cp.spentXp || 0),
    backRehabCount: Math.max(
      localProgression.backRehabCount || 0,
      cp.backRehabCount || 0,
      mergedLogs.filter(
        l =>
          (l.type === 'back_bulletproof' ||
            l.type === 'hip_mobility' ||
            l.type === 'spine_thoracic') &&
          l.status === 'completed'
      ).length
    ),
    animalFlowLevel: Math.max(localProgression.animalFlowLevel || 1, cp.animalFlowLevel || 1),
    unlockedBadges: Array.from(
      new Set([...(localProgression.unlockedBadges || []), ...(cp.unlockedBadges || [])])
    ),
    redeemedRewardIds:
      (cp.redeemedRewardIds?.length || 0) >= (localProgression.redeemedRewardIds?.length || 0)
        ? cp.redeemedRewardIds || []
        : localProgression.redeemedRewardIds || [],
    readinessHistory: {
      ...(localProgression.readinessHistory || {}),
      ...(cp.readinessHistory || {}),
    },
    benchmarkHistory: Array.from(benchMap.values()).sort((a, b) =>
      String(a.dateKey || '').localeCompare(String(b.dateKey || ''))
    ),
    equipmentInventory: normalizeUserEquipmentInventory(
      cloudIsNewer
        ? (cp.equipmentInventory ?? localProgression.equipmentInventory)
        : (localProgression.equipmentInventory ?? cp.equipmentInventory)
    ),
    challengeState: mergeChallengeStates(localProgression.challengeState, cp.challengeState),
    preferences: cloudIsNewer
      ? {
          ...localProgression.preferences,
          ...(cp.preferences || {}),
          backInjuryAwareness: true,
        }
      : {
          ...(cp.preferences || {}),
          ...localProgression.preferences,
          backInjuryAwareness: true,
        },
  };

  const currentZagrebDate = options?.asOfDateKey || getZagrebDateString();

  // Reconcile Challenges + XP deterministically from merged workouts (prevents duplicate progress/XP on repeated sync)
  const { updatedProgression: mergedProg } = reconcileChallengesAndXp(
    rawMergedProg,
    mergedLogs,
    currentZagrebDate
  );

  const mergedToday = mergeTodayStatesSafely(
    localToday,
    cloudToday,
    currentZagrebDate,
    cloudIsNewer
  );

  return {
    progression: mergedProg,
    workoutLogs: mergedLogs,
    todayState: mergedToday,
  };
}

export async function saveProfileToCloud(
  user: User,
  progression: UserProgression,
  todayState: TodayState
): Promise<void> {
  if (!user.emailVerified) return;
  const profilePath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const safeProg = sanitizeProgressionForFirestore(progression);
  const safeToday = sanitizeTodayStateForFirestore(todayState);
  const displayName = (user.displayName || 'Joža').slice(0, 80);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: user.uid,
        displayName,
        progression: safeProg,
        todayState: safeToday,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        progression: safeProg,
        todayState: safeToday,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

export async function saveWorkoutLogToCloud(
  user: User,
  log: WorkoutLog,
  fallbackProgression?: UserProgression,
  fallbackTodayState?: TodayState
): Promise<void> {
  if (!user.emailVerified) return;
  const logId = makeSafeLogDocId(log);
  const logPath = `users/${user.uid}/workoutLogs/${logId}`;
  const userRef = doc(db, 'users', user.uid);
  const logRef = doc(db, 'users', user.uid, 'workoutLogs', logId);

  try {
    // Master Gate: ensure parent profile document exists before writing subcollection
    const parentSnap = await getDoc(userRef);
    if (!parentSnap.exists() && fallbackProgression && fallbackTodayState) {
      await saveProfileToCloud(user, fallbackProgression, fallbackTodayState);
    }

    const existingSnap = await getDoc(logRef);
    const safeLog = sanitizeWorkoutLogForFirestore(log, user.uid);

    if (!existingSnap.exists()) {
      await setDoc(logRef, {
        ...safeLog,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingData = existingSnap.data();
      // Pillar 6: Terminal state locking — allow 'skipped' -> 'completed' or non-destructive completed notes/metrics update
      if (existingData?.status === 'skipped' && safeLog.status === 'completed') {
        const { ownerId: _o, dateKey: _d, ...updatableFields } = safeLog;
        await updateDoc(logRef, {
          ...updatableFields,
          updatedAt: serverTimestamp(),
        });
      } else if (existingData?.status === 'completed' && safeLog.status === 'completed') {
        const patch: Record<string, unknown> = {
          durationMinutes: safeLog.durationMinutes,
          painRating: safeLog.painRating,
          difficultyFeedback: safeLog.difficultyFeedback,
          userNotes: safeLog.userNotes,
          completedExerciseIds: safeLog.completedExerciseIds,
          updatedAt: serverTimestamp(),
        };
        if (safeLog.challengeRepsCompleted !== undefined) {
          patch.challengeRepsCompleted = safeLog.challengeRepsCompleted;
        }
        if (safeLog.modeUsed !== undefined) {
          patch.modeUsed = safeLog.modeUsed;
        }
        if (safeLog.rpe !== undefined) {
          patch.rpe = safeLog.rpe;
        }
        if (safeLog.metrics !== undefined) {
          patch.metrics = safeLog.metrics;
        }
        if (safeLog.performedExercises !== undefined) {
          patch.performedExercises = safeLog.performedExercises;
        }
        if (safeLog.skippedExerciseIds !== undefined) {
          patch.skippedExerciseIds = safeLog.skippedExerciseIds;
        }
        if (safeLog.sessionConfirmedWithoutExerciseTracking !== undefined) {
          patch.sessionConfirmedWithoutExerciseTracking =
            safeLog.sessionConfirmedWithoutExerciseTracking;
        }
        await updateDoc(logRef, patch);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, logPath);
  }
}

export async function deleteWorkoutLogFromCloud(
  user: User,
  log: WorkoutLog
): Promise<void> {
  if (!user.emailVerified) return;
  const logId = makeSafeLogDocId(log);
  const logPath = `users/${user.uid}/workoutLogs/${logId}`;
  const logRef = doc(db, 'users', user.uid, 'workoutLogs', logId);
  try {
    await deleteDoc(logRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, logPath);
  }
}

export async function syncAllWithCloud(
  user: User,
  localProgression: UserProgression,
  localLogs: WorkoutLog[],
  localToday: TodayState
): Promise<{
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  todayState: TodayState;
}> {
  if (!user.emailVerified) {
    return { progression: localProgression, workoutLogs: localLogs, todayState: localToday };
  }

  const profilePath = `users/${user.uid}`;
  const logsPath = `users/${user.uid}/workoutLogs`;
  const userRef = doc(db, 'users', user.uid);

  let cloudProgression: Partial<UserProgression> | null = null;
  let cloudToday: Partial<TodayState> | null = null;
  let cloudLogs: WorkoutLog[] = [];
  const existingCloudLogIds = new Set<string>();

  try {
    const profileSnap = await getDoc(userRef);
    if (profileSnap.exists()) {
      const data = profileSnap.data();
      cloudProgression = (data.progression as Partial<UserProgression>) || null;
      cloudToday = (data.todayState as Partial<TodayState>) || null;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  try {
    const logsQuery = query(
      collection(db, 'users', user.uid, 'workoutLogs'),
      where('ownerId', '==', user.uid)
    );
    const logsSnap = await getDocs(logsQuery);
    logsSnap.forEach(docSnap => {
      existingCloudLogIds.add(docSnap.id);
      cloudLogs.push(deserializeWorkoutLogFromFirestore(docSnap.data()));
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, logsPath);
  }

  const merged = mergeCloudAndLocalData(
    localProgression,
    localLogs,
    localToday,
    cloudProgression,
    cloudLogs,
    cloudToday
  );

  // Ensure parent profile exists and is synced first (Master Gate!)
  await saveProfileToCloud(user, merged.progression, merged.todayState);

  // Push any merged logs not yet stored in cloud
  for (const log of merged.workoutLogs) {
    const docId = makeSafeLogDocId(log);
    if (!existingCloudLogIds.has(docId)) {
      await saveWorkoutLogToCloud(user, log, merged.progression, merged.todayState);
    }
  }

  return merged;
}

export function subscribeToCloudData(
  user: User,
  onProfileUpdate: (progression: Partial<UserProgression>, todayState: Partial<TodayState>) => void,
  onLogsUpdate: (logs: WorkoutLog[]) => void
): Unsubscribe {
  if (!user.emailVerified) {
    return () => {};
  }

  const profilePath = `users/${user.uid}`;
  const logsPath = `users/${user.uid}/workoutLogs`;

  const unsubProfile = onSnapshot(
    doc(db, 'users', user.uid),
    snapshot => {
      if (snapshot.exists()) {
        const data = snapshot.data();
        onProfileUpdate(
          (data.progression as Partial<UserProgression>) || {},
          (data.todayState as Partial<TodayState>) || {}
        );
      }
    },
    error => {
      handleFirestoreError(error, OperationType.GET, profilePath);
    }
  );

  const logsQuery = query(
    collection(db, 'users', user.uid, 'workoutLogs'),
    where('ownerId', '==', user.uid)
  );

  const unsubLogs = onSnapshot(
    logsQuery,
    snapshot => {
      const logs: WorkoutLog[] = [];
      snapshot.forEach(docSnap => {
        logs.push(deserializeWorkoutLogFromFirestore(docSnap.data()));
      });
      logs.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
      onLogsUpdate(logs);
    },
    error => {
      handleFirestoreError(error, OperationType.LIST, logsPath);
    }
  );

  return () => {
    unsubProfile();
    unsubLogs();
  };
}
