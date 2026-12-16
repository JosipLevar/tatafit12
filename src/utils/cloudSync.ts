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
  PerformedExerciseRecord,
  ReplacedExerciseLogEntry,
  UserProgression,
  WorkoutLog,
  WorkoutType,
} from '../types/workout';
import {
  ALL_VALID_EQUIPMENT_IDS,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { TodayState } from './storage';
import { getZagrebDateString } from './dateUtils';
import { mergeTodayStatesSafely } from './workoutLogging';

const ALLOWED_WORKOUT_TYPES = new Set<string>([
  'back_bulletproof',
  'calisthenics',
  'running',
  'challenge',
  'walking_challenge',
  'core_challenge',
  'squat_challenge',
  'shadow_boxing',
  'bjj_flow',
  'animal_flow',
  'emom',
  'pyramid',
  'tabata',
  'isometrics',
  'recovery_choice',
  'benchmark',
]);

const ALLOWED_MODES = new Set<string>(['micro', 'standard', 'full']);
const ALLOWED_STATUSES = new Set<string>(['completed', 'skipped', 'rest_day']);
const ALLOWED_DIFFICULTIES = new Set<string>(['too_easy', 'just_right', 'too_hard']);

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

export function makeSafeLogDocId(log: WorkoutLog): string {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(log.dateKey) ? log.dateKey : getZagrebDateString();
  const cleanWorkout = (log.workoutId || 'workout')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 100);
  return `${cleanDate}__${cleanWorkout || 'session'}`.slice(0, 128);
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

  return {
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

  return {
    dateKey,
    workoutId,
    completedExerciseIds,
    skippedExerciseIds,
    exerciseReps,
    exerciseReplacements,
    customWorkoutSwap,
    customAiWorkout,
    warmupCompleted: Boolean(ts.warmupCompleted),
  };
}

export function sanitizeWorkoutLogForFirestore(
  log: WorkoutLog,
  ownerId: string
): Record<string, unknown> {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(log.dateKey) ? log.dateKey : getZagrebDateString();
  const type = ALLOWED_WORKOUT_TYPES.has(log.type) ? log.type : ('calisthenics' as WorkoutType);
  const status = ALLOWED_STATUSES.has(log.status) ? log.status : 'completed';
  const difficultyFeedback = ALLOWED_DIFFICULTIES.has(log.difficultyFeedback)
    ? log.difficultyFeedback
    : 'just_right';

  const completedExerciseIds = Array.from(
    new Set((log.completedExerciseIds || []).filter((id): id is string => typeof id === 'string' && id.length > 0))
  ).slice(0, 60);

  const docData: Record<string, unknown> = {
    ownerId,
    dateKey,
    workoutId: (log.workoutId || `workout_${dateKey}`).slice(0, 128),
    title: (log.title || 'Dnevni trening').slice(0, 160),
    type,
    status,
    completedAt: (log.completedAt || new Date().toISOString()).slice(0, 40),
    durationMinutes: clampNum(log.durationMinutes, 0, 600, 0),
    painRating: clampNum(log.painRating, 0, 10, 1),
    difficultyFeedback,
    userNotes: (log.userNotes || '').slice(0, 1000),
    completedExerciseIds,
  };

  if (typeof log.challengeRepsCompleted === 'number' && !Number.isNaN(log.challengeRepsCompleted)) {
    docData.challengeRepsCompleted = clampNum(log.challengeRepsCompleted, 0, 100000, 0);
  }
  if (log.modeUsed && ALLOWED_MODES.has(log.modeUsed)) {
    docData.modeUsed = log.modeUsed;
  }
  if (typeof log.rpe === 'number' && !Number.isNaN(log.rpe)) {
    docData.rpe = clampNum(log.rpe, 1, 10, 6);
  }
  if (log.metrics && typeof log.metrics === 'object') {
    const m = log.metrics;
    const cleanMetrics: Record<string, unknown> = {};
    if (typeof m.plannedDistanceKm === 'number' && !Number.isNaN(m.plannedDistanceKm)) {
      cleanMetrics.plannedDistanceKm = Math.round(clampNum(m.plannedDistanceKm, 0, 100, 0) * 100) / 100;
    }
    if (typeof m.actualDistanceKm === 'number' && !Number.isNaN(m.actualDistanceKm)) {
      cleanMetrics.actualDistanceKm = Math.round(clampNum(m.actualDistanceKm, 0, 100, 0) * 100) / 100;
    }
    if (typeof m.actualDurationSec === 'number' && !Number.isNaN(m.actualDurationSec)) {
      cleanMetrics.actualDurationSec = Math.round(clampNum(m.actualDurationSec, 0, 86400, 0));
    }
    if (typeof m.paceSecPerKm === 'number' && !Number.isNaN(m.paceSecPerKm) && m.paceSecPerKm >= 120 && m.paceSecPerKm <= 2000) {
      cleanMetrics.paceSecPerKm = Math.round(m.paceSecPerKm);
    }
    if (typeof m.avgHeartRate === 'number' && !Number.isNaN(m.avgHeartRate) && m.avgHeartRate >= 40 && m.avgHeartRate <= 230) {
      cleanMetrics.avgHeartRate = Math.round(m.avgHeartRate);
    }
    if (typeof m.plannedSteps === 'number' && !Number.isNaN(m.plannedSteps)) {
      cleanMetrics.plannedSteps = Math.round(clampNum(m.plannedSteps, 0, 100000, 0));
    }
    if (typeof m.actualSteps === 'number' && !Number.isNaN(m.actualSteps)) {
      cleanMetrics.actualSteps = Math.round(clampNum(m.actualSteps, 0, 100000, 0));
    }
    if (m.volumeVsPlan === 'less' || m.volumeVsPlan === 'as_planned' || m.volumeVsPlan === 'exceeded') {
      cleanMetrics.volumeVsPlan = m.volumeVsPlan;
    }
    if (typeof m.volumeDeltaPct === 'number' && !Number.isNaN(m.volumeDeltaPct)) {
      cleanMetrics.volumeDeltaPct = Math.round(clampNum(m.volumeDeltaPct, -100, 500, 0));
    }
    if (Array.isArray(m.soreAreas) && m.soreAreas.length > 0) {
      const cleanAreas = Array.from(
        new Set(m.soreAreas.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map(a => a.trim().slice(0, 40)))
      ).slice(0, 8);
      if (cleanAreas.length > 0) {
        cleanMetrics.soreAreas = cleanAreas;
      }
    }
    if (Object.keys(cleanMetrics).length > 0) {
      docData.metrics = cleanMetrics;
    }
  }

  // Phase 1: Planned vs Actual structured fields (optional for backward compatibility with legacy logs)
  if (log.schemaVersion === 2) {
    docData.schemaVersion = 2;
  }
  if (typeof log.plannedWorkoutId === 'string' && log.plannedWorkoutId.trim().length > 0) {
    docData.plannedWorkoutId = log.plannedWorkoutId.trim().slice(0, 128);
  }
  if (typeof log.plannedTitle === 'string' && log.plannedTitle.trim().length > 0) {
    docData.plannedTitle = log.plannedTitle.trim().slice(0, 160);
  }
  if (log.plannedType && ALLOWED_WORKOUT_TYPES.has(log.plannedType)) {
    docData.plannedType = log.plannedType;
  }
  if (Array.isArray(log.plannedExerciseIds)) {
    const cleanPlannedIds = Array.from(
      new Set(log.plannedExerciseIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
    ).slice(0, 60);
    docData.plannedExerciseIds = cleanPlannedIds;
  }
  if (Array.isArray(log.skippedExerciseIds)) {
    const cleanSkippedIds = Array.from(
      new Set(log.skippedExerciseIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
    ).slice(0, 60);
    docData.skippedExerciseIds = cleanSkippedIds;
  }
  if (Array.isArray(log.performedExercises)) {
    const cleanPerformed = log.performedExercises.slice(0, 30).map((item: PerformedExerciseRecord) => {
      const safeStatus =
        item.status === 'completed' ||
        item.status === 'skipped' ||
        item.status === 'replaced' ||
        item.status === 'unconfirmed'
          ? item.status
          : 'unconfirmed';
      const safeQuality =
        item.executionQuality === 'clean' ||
        item.executionQuality === 'solid' ||
        item.executionQuality === 'compromised'
          ? item.executionQuality
          : undefined;
      return stripUndefinedDeep({
        exerciseId: String(item.exerciseId || '').slice(0, 120),
        originalExerciseId: item.originalExerciseId ? String(item.originalExerciseId).slice(0, 120) : undefined,
        name: String(item.name || '').slice(0, 140),
        status: safeStatus,
        plannedSets: typeof item.plannedSets === 'number' ? clampNum(item.plannedSets, 0, 50, 1) : undefined,
        completedSets: typeof item.completedSets === 'number' ? clampNum(item.completedSets, 0, 50, 0) : undefined,
        plannedReps: item.plannedReps ? String(item.plannedReps).slice(0, 80) : undefined,
        actualCount: typeof item.actualCount === 'number' ? clampNum(item.actualCount, 0, 100000, 0) : undefined,
        rpe: typeof item.rpe === 'number' ? clampNum(item.rpe, 1, 10, 7) : undefined,
        executionQuality: safeQuality,
        isTimed: typeof item.isTimed === 'boolean' ? item.isTimed : undefined,
        wasReplaced: typeof item.wasReplaced === 'boolean' ? item.wasReplaced : undefined,
        activityType: item.activityType ? String(item.activityType).slice(0, 24) : undefined,
        primaryCategory: item.primaryCategory ? String(item.primaryCategory).slice(0, 40) : undefined,
      });
    });
    docData.performedExercises = cleanPerformed;
  }
  if (Array.isArray(log.replacedExercises) && log.replacedExercises.length > 0) {
    const cleanReplaced = log.replacedExercises.slice(0, 20).map((r: ReplacedExerciseLogEntry) => ({
      originalExerciseId: String(r.originalExerciseId || '').slice(0, 120),
      originalExerciseName: String(r.originalExerciseName || '').slice(0, 140),
      replacementExerciseId: String(r.replacementExerciseId || '').slice(0, 120),
      replacementExerciseName: String(r.replacementExerciseName || '').slice(0, 140),
    }));
    docData.replacedExercises = cleanReplaced;
  }

  return docData;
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
  cloudToday: Partial<TodayState> | null
): {
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  todayState: TodayState;
} {
  const logMap = new Map<string, WorkoutLog>();
  localLogs.forEach(l => logMap.set(`${l.dateKey}_${l.workoutId}`, l));
  cloudLogs.forEach(l => logMap.set(`${l.dateKey}_${l.workoutId}`, l));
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

  const mergedProg: UserProgression = {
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
    xp: Math.max(localProgression.xp || 0, cp.xp || 0),
    spentXp: Math.max(localProgression.spentXp || 0, cp.spentXp || 0),
    backRehabCount: Math.max(
      localProgression.backRehabCount || 0,
      cp.backRehabCount || 0,
      mergedLogs.filter(l => l.type === 'back_bulletproof' && l.status === 'completed').length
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

  const currentZagrebDate = getZagrebDateString();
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
          updatedAt: serverTimestamp(),
        };
        if (safeLog.challengeRepsCompleted !== undefined) {
          patch.challengeRepsCompleted = safeLog.challengeRepsCompleted;
        }
        if (safeLog.rpe !== undefined) {
          patch.rpe = safeLog.rpe;
        }
        if (safeLog.metrics !== undefined) {
          patch.metrics = safeLog.metrics;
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
      const d = docSnap.data();
      cloudLogs.push({
        dateKey: d.dateKey,
        workoutId: d.workoutId,
        title: d.title,
        type: d.type,
        status: d.status,
        completedAt: d.completedAt,
        durationMinutes: d.durationMinutes,
        painRating: d.painRating,
        difficultyFeedback: d.difficultyFeedback,
        userNotes: d.userNotes || '',
        completedExerciseIds: Array.isArray(d.completedExerciseIds) ? d.completedExerciseIds : [],
        ...(typeof d.challengeRepsCompleted === 'number'
          ? { challengeRepsCompleted: d.challengeRepsCompleted }
          : {}),
        ...(d.modeUsed ? { modeUsed: d.modeUsed } : {}),
        ...(typeof d.rpe === 'number' ? { rpe: d.rpe } : {}),
        ...(d.metrics && typeof d.metrics === 'object' ? { metrics: d.metrics } : {}),
        ...(d.schemaVersion === 2 ? { schemaVersion: 2 as const } : {}),
        ...(typeof d.plannedWorkoutId === 'string' ? { plannedWorkoutId: d.plannedWorkoutId } : {}),
        ...(typeof d.plannedTitle === 'string' ? { plannedTitle: d.plannedTitle } : {}),
        ...(d.plannedType ? { plannedType: d.plannedType } : {}),
        ...(Array.isArray(d.plannedExerciseIds) ? { plannedExerciseIds: d.plannedExerciseIds } : {}),
        ...(Array.isArray(d.performedExercises) ? { performedExercises: d.performedExercises } : {}),
        ...(Array.isArray(d.replacedExercises) ? { replacedExercises: d.replacedExercises } : {}),
        ...(Array.isArray(d.skippedExerciseIds) ? { skippedExerciseIds: d.skippedExerciseIds } : {}),
      });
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
        const d = docSnap.data();
        logs.push({
          dateKey: d.dateKey,
          workoutId: d.workoutId,
          title: d.title,
          type: d.type,
          status: d.status,
          completedAt: d.completedAt,
          durationMinutes: d.durationMinutes,
          painRating: d.painRating,
          difficultyFeedback: d.difficultyFeedback,
          userNotes: d.userNotes || '',
          completedExerciseIds: Array.isArray(d.completedExerciseIds) ? d.completedExerciseIds : [],
          ...(typeof d.challengeRepsCompleted === 'number'
            ? { challengeRepsCompleted: d.challengeRepsCompleted }
            : {}),
          ...(d.modeUsed ? { modeUsed: d.modeUsed } : {}),
          ...(typeof d.rpe === 'number' ? { rpe: d.rpe } : {}),
          ...(d.metrics && typeof d.metrics === 'object' ? { metrics: d.metrics } : {}),
          ...(d.schemaVersion === 2 ? { schemaVersion: 2 as const } : {}),
          ...(typeof d.plannedWorkoutId === 'string' ? { plannedWorkoutId: d.plannedWorkoutId } : {}),
          ...(typeof d.plannedTitle === 'string' ? { plannedTitle: d.plannedTitle } : {}),
          ...(d.plannedType ? { plannedType: d.plannedType } : {}),
          ...(Array.isArray(d.plannedExerciseIds) ? { plannedExerciseIds: d.plannedExerciseIds } : {}),
          ...(Array.isArray(d.performedExercises) ? { performedExercises: d.performedExercises } : {}),
          ...(Array.isArray(d.replacedExercises) ? { replacedExercises: d.replacedExercises } : {}),
          ...(Array.isArray(d.skippedExerciseIds) ? { skippedExerciseIds: d.skippedExerciseIds } : {}),
        });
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
