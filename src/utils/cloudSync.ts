import { User } from 'firebase/auth';
import {
  collection,
  doc,
  documentId,
  DocumentSnapshot,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  QueryDocumentSnapshot,
  serverTimestamp,
  setDoc,
  startAfter,
  Unsubscribe,
  updateDoc,
  where,
  writeBatch,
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
import {
  buildNormalizedTodayStateBundle,
  buildNormalizedWorkoutLogBundle,
  chunkItems,
  computeSafeDiffDeleteIds,
  DEFAULT_SESSION_READ_MAX_PAGES,
  DEFAULT_SESSION_READ_PAGE_SIZE,
  DEFAULT_STALE_CLEANUP_MAX_PAGES,
  DEFAULT_STALE_CLEANUP_PAGE_SIZE,
  IncompleteSessionReadError,
  makeTodayFeedbackDocId,
  makeTodayPainEventDocId,
  makeTodaySetDocId,
  makeWorkoutPainEventDocId,
  makeWorkoutPerformedExerciseDocId,
  makeWorkoutSetDocId,
  MAX_FIRESTORE_BATCH_OPS,
  normalizeWorkoutId,
  planWorkoutLogDeletionBatches,
  readAllPagesWithCursor,
  reassembleTodayStateFromSubcollections,
  reassembleWorkoutLogFromSubcollections,
  resolveSessionIdentity,
  runPaginatedStaleCleanup,
  sha256Hex,
  sha256Hex128,
  UNASSIGNED_SESSION_KEY,
} from './normalizedFirestoreCodec';

export {
  buildNormalizedTodayStateBundle,
  buildNormalizedWorkoutLogBundle,
  computeSafeDiffDeleteIds,
  deserializeWorkoutLogFromFirestore,
  IncompleteSessionReadError,
  makeSafeLogDocId,
  makeTodayFeedbackDocId,
  makeTodayPainEventDocId,
  makeTodaySetDocId,
  makeWorkoutPainEventDocId,
  makeWorkoutPerformedExerciseDocId,
  makeWorkoutSetDocId,
  normalizeWorkoutId,
  planWorkoutLogDeletionBatches,
  readAllPagesWithCursor,
  reassembleTodayStateFromSubcollections,
  reassembleWorkoutLogFromSubcollections,
  resolveSessionIdentity,
  runPaginatedStaleCleanup,
  sanitizeWorkoutLogForFirestore,
  sha256Hex,
  sha256Hex128,
  UNASSIGNED_SESSION_KEY,
};

type TodaySubcollectionName = 'todaySets' | 'todayExerciseFeedback' | 'todayPainEvents';
type WorkoutLogDetailSubcollectionName = 'performedExercises' | 'sets' | 'painEvents';

interface ExistingSubcollectionDoc {
  id: string;
  data: Record<string, unknown>;
}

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

/**
 * Sanitizes root `/users/{userId}.todayState` payload for Architecture 3B:
 * - Uses canonical `normalizeWorkoutId(ts.workoutId)`
 * - Strictly omits `exerciseSets` and `exerciseFeedback` (persisted in normalized subcollections
 *   `todaySets`, `todayExerciseFeedback`, `todayPainEvents`)
 */
export function sanitizeTodayStateForFirestore(ts: TodayState): Record<string, unknown> {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(ts.dateKey) ? ts.dateKey : getZagrebDateString();
  const workoutId = normalizeWorkoutId(ts.workoutId);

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
    ...(sessionStartedAt !== null ? { sessionStartedAt } : {}),
    customWorkoutSwap,
    customAiWorkout,
    warmupCompleted: Boolean(ts.warmupCompleted),
  };
}

// ============================================================================
// Firestore Cursor-Paginated Subcollection Helpers
// ============================================================================

async function fetchAllSessionSubcollectionDocs(
  uid: string,
  subcollectionName: TodaySubcollectionName,
  dateKey: string,
  sessionKey: string
): Promise<{ docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number }> {
  const colRef = collection(db, 'users', uid, subcollectionName);
  return readAllPagesWithCursor<ExistingSubcollectionDoc, QueryDocumentSnapshot>(
    async (cursor, pageSize) => {
      const q = cursor
        ? query(
            colRef,
            where('ownerId', '==', uid),
            where('dateKey', '==', dateKey),
            where('sessionKey', '==', sessionKey),
            orderBy(documentId(), 'asc'),
            startAfter(cursor),
            limit(pageSize)
          )
        : query(
            colRef,
            where('ownerId', '==', uid),
            where('dateKey', '==', dateKey),
            where('sessionKey', '==', sessionKey),
            orderBy(documentId(), 'asc'),
            limit(pageSize)
          );
      const snap = await getDocs(q);
      const docs = snap.docs.map(d => ({
        id: d.id,
        data: d.data() as Record<string, unknown>,
      }));
      const lastCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      return { docs, lastCursor };
    },
    {
      pageSize: DEFAULT_SESSION_READ_PAGE_SIZE,
      maxPages: DEFAULT_SESSION_READ_MAX_PAGES,
      collectionName: `users/${uid}/${subcollectionName}`,
    }
  );
}

async function fetchAllActiveTodaySessionSubcollections(
  uid: string,
  dateKey: string,
  sessionKey: string
): Promise<{
  sets: { docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number };
  feedback: { docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number };
  painEvents: { docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number };
}> {
  const [sets, feedback, painEvents] = await Promise.all([
    fetchAllSessionSubcollectionDocs(uid, 'todaySets', dateKey, sessionKey),
    fetchAllSessionSubcollectionDocs(uid, 'todayExerciseFeedback', dateKey, sessionKey),
    fetchAllSessionSubcollectionDocs(uid, 'todayPainEvents', dateKey, sessionKey),
  ]);
  return { sets, feedback, painEvents };
}

async function fetchAllWorkoutLogDetailSubcollectionDocs(
  uid: string,
  logId: string,
  subcollectionName: WorkoutLogDetailSubcollectionName
): Promise<{ docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number }> {
  const colRef = collection(db, 'users', uid, 'workoutLogs', logId, subcollectionName);
  return readAllPagesWithCursor<ExistingSubcollectionDoc, QueryDocumentSnapshot>(
    async (cursor, pageSize) => {
      const q = cursor
        ? query(
            colRef,
            where('ownerId', '==', uid),
            orderBy(documentId(), 'asc'),
            startAfter(cursor),
            limit(pageSize)
          )
        : query(
            colRef,
            where('ownerId', '==', uid),
            orderBy(documentId(), 'asc'),
            limit(pageSize)
          );
      const snap = await getDocs(q);
      const docs = snap.docs.map(d => ({
        id: d.id,
        data: d.data() as Record<string, unknown>,
      }));
      const lastCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      return { docs, lastCursor };
    },
    {
      pageSize: DEFAULT_SESSION_READ_PAGE_SIZE,
      maxPages: DEFAULT_SESSION_READ_MAX_PAGES,
      collectionName: `users/${uid}/workoutLogs/${logId}/${subcollectionName}`,
    }
  );
}

async function fetchAllWorkoutLogDetailSubcollections(
  uid: string,
  logId: string
): Promise<{
  performedExercises: { docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number };
  sets: { docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number };
  painEvents: { docs: ExistingSubcollectionDoc[]; complete: true; pagesRead: number };
}> {
  const [performedExercises, sets, painEvents] = await Promise.all([
    fetchAllWorkoutLogDetailSubcollectionDocs(uid, logId, 'performedExercises'),
    fetchAllWorkoutLogDetailSubcollectionDocs(uid, logId, 'sets'),
    fetchAllWorkoutLogDetailSubcollectionDocs(uid, logId, 'painEvents'),
  ]);
  return { performedExercises, sets, painEvents };
}

async function commitUpsertOpsInBatches(
  ops: Array<{
    ref: ReturnType<typeof doc>;
    payload: Record<string, unknown>;
  }>
): Promise<void> {
  for (const chunk of chunkItems(ops, MAX_FIRESTORE_BATCH_OPS)) {
    const batch = writeBatch(db);
    for (const op of chunk) {
      batch.set(op.ref, op.payload);
    }
    await batch.commit();
  }
}

async function commitDeleteRefsInBatches(refs: Array<ReturnType<typeof doc>>): Promise<void> {
  for (const chunk of chunkItems(refs, MAX_FIRESTORE_BATCH_OPS)) {
    const batch = writeBatch(db);
    for (const ref of chunk) {
      batch.delete(ref);
    }
    await batch.commit();
  }
}

/**
 * Resumable cursor-paginated stale cleanup across `todaySets`, `todayExerciseFeedback`,
 * and `todayPainEvents` for strictly prior Zagreb calendar dates (`dateKey < currentZagrebDate`).
 */
export async function cleanupStaleTodaySubcollections(
  user: User,
  currentZagrebDate: string = getZagrebDateString()
): Promise<{ deletedCount: number; pagesProcessed: number }> {
  if (!user.emailVerified) {
    return { deletedCount: 0, pagesProcessed: 0 };
  }
  const subcollections: TodaySubcollectionName[] = [
    'todaySets',
    'todayExerciseFeedback',
    'todayPainEvents',
  ];

  let totalDeleted = 0;
  let totalPages = 0;

  for (const subName of subcollections) {
    const colRef = collection(db, 'users', user.uid, subName);
    const result = await runPaginatedStaleCleanup<
      { id: string; dateKey: string; snap: QueryDocumentSnapshot },
      QueryDocumentSnapshot
    >({
      currentZagrebDate,
      pageSize: DEFAULT_STALE_CLEANUP_PAGE_SIZE,
      maxPages: DEFAULT_STALE_CLEANUP_MAX_PAGES,
      fetchStalePage: async (cursor, pageSize) => {
        const q = cursor
          ? query(
              colRef,
              where('ownerId', '==', user.uid),
              where('dateKey', '<', currentZagrebDate),
              orderBy('dateKey', 'asc'),
              orderBy(documentId(), 'asc'),
              startAfter(cursor),
              limit(pageSize)
            )
          : query(
              colRef,
              where('ownerId', '==', user.uid),
              where('dateKey', '<', currentZagrebDate),
              orderBy('dateKey', 'asc'),
              orderBy(documentId(), 'asc'),
              limit(pageSize)
            );
        const snap = await getDocs(q);
        const docs = snap.docs.map(d => ({
          id: d.id,
          dateKey: String((d.data() as Record<string, unknown>).dateKey || ''),
          snap: d,
        }));
        const lastCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        return { docs, lastCursor };
      },
      deletePageDocs: async staleDocs => {
        const batch = writeBatch(db);
        for (const item of staleDocs) {
          batch.delete(item.snap.ref);
        }
        await batch.commit();
      },
    });
    totalDeleted += result.deletedCount;
    totalPages += result.pagesProcessed;
  }

  return { deletedCount: totalDeleted, pagesProcessed: totalPages };
}

// ============================================================================
// Pure Merge Logic (Unchanged Contract)
// ============================================================================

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

// ============================================================================
// Cloud Persistence Operations (Architecture 3B)
// ============================================================================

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
  const bundle = buildNormalizedTodayStateBundle(todayState, user.uid);
  const displayName = (user.displayName || 'Joža').slice(0, 80);

  try {
    const snap = await getDoc(ref);

    if (!snap.exists()) {
      // Master Gate: create parent user profile first (without inline exerciseSets/exerciseFeedback)
      await setDoc(ref, {
        ownerId: user.uid,
        displayName,
        progression: safeProg,
        todayState: safeToday,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const initialOps: Array<{ ref: ReturnType<typeof doc>; payload: Record<string, unknown> }> = [
        ...bundle.sets.map(item => ({
          ref: doc(db, 'users', user.uid, 'todaySets', item.docId),
          payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
        })),
        ...bundle.feedback.map(item => ({
          ref: doc(db, 'users', user.uid, 'todayExerciseFeedback', item.docId),
          payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
        })),
        ...bundle.painEvents.map(item => ({
          ref: doc(db, 'users', user.uid, 'todayPainEvents', item.docId),
          payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
        })),
      ];
      await commitUpsertOpsInBatches(initialOps);
      return;
    }

    // Existing profile:
    // Step 1: Exhaustive cursor-paginated read of ALL 3 active session subcollections scoped strictly to
    // (ownerId, dateKey, sessionKey). If ANY collection fails to complete reading, abort immediately:
    // NO diff-delete, NO stripping of legacy inline fields.
    const existingSub = await fetchAllActiveTodaySessionSubcollections(
      user.uid,
      bundle.dateKey,
      bundle.sessionKey
    );

    const existingSetMap = new Map(existingSub.sets.docs.map(d => [d.id, d.data]));
    const existingFeedbackMap = new Map(existingSub.feedback.docs.map(d => [d.id, d.data]));
    const existingPainMap = new Map(existingSub.painEvents.docs.map(d => [d.id, d.data]));

    // Step 2: Write-first upsert of normalized subcollection documents
    const upsertOps: Array<{ ref: ReturnType<typeof doc>; payload: Record<string, unknown> }> = [
      ...bundle.sets.map(item => {
        const prev = existingSetMap.get(item.docId);
        return {
          ref: doc(db, 'users', user.uid, 'todaySets', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        };
      }),
      ...bundle.feedback.map(item => {
        const prev = existingFeedbackMap.get(item.docId);
        return {
          ref: doc(db, 'users', user.uid, 'todayExerciseFeedback', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        };
      }),
      ...bundle.painEvents.map(item => {
        const prev = existingPainMap.get(item.docId);
        return {
          ref: doc(db, 'users', user.uid, 'todayPainEvents', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        };
      }),
    ];
    await commitUpsertOpsInBatches(upsertOps);

    // Step 3: Targeted diff-delete ONLY within active (ownerId, dateKey, sessionKey),
    // guarded strictly by `complete === true` from all 3 paginated reads.
    const deleteSetIds = computeSafeDiffDeleteIds(
      existingSub.sets.docs.map(d => d.id),
      new Set(bundle.sets.map(s => s.docId)),
      existingSub.sets.complete,
      'todaySets'
    );
    const deleteFeedbackIds = computeSafeDiffDeleteIds(
      existingSub.feedback.docs.map(d => d.id),
      new Set(bundle.feedback.map(f => f.docId)),
      existingSub.feedback.complete,
      'todayExerciseFeedback'
    );
    const deletePainIds = computeSafeDiffDeleteIds(
      existingSub.painEvents.docs.map(d => d.id),
      new Set(bundle.painEvents.map(p => p.docId)),
      existingSub.painEvents.complete,
      'todayPainEvents'
    );

    const deleteRefs: Array<ReturnType<typeof doc>> = [
      ...deleteSetIds.map(id => doc(db, 'users', user.uid, 'todaySets', id)),
      ...deleteFeedbackIds.map(id => doc(db, 'users', user.uid, 'todayExerciseFeedback', id)),
      ...deletePainIds.map(id => doc(db, 'users', user.uid, 'todayPainEvents', id)),
    ];
    await commitDeleteRefsInBatches(deleteRefs);

    // Step 4: Safe handoff cleanup if today's session transitioned from unassigned ('__unassigned__')
    // to a concrete workoutId (bound docs are already safely committed in Step 2).
    const existingRootToday = (snap.data()?.todayState as Partial<TodayState> | undefined) || undefined;
    if (
      existingRootToday?.dateKey === bundle.dateKey &&
      normalizeWorkoutId(existingRootToday.workoutId) === null &&
      bundle.workoutId !== null
    ) {
      const unassignedSub = await fetchAllActiveTodaySessionSubcollections(
        user.uid,
        bundle.dateKey,
        UNASSIGNED_SESSION_KEY
      );
      const handoffDeleteRefs: Array<ReturnType<typeof doc>> = [
        ...unassignedSub.sets.docs.map(d => doc(db, 'users', user.uid, 'todaySets', d.id)),
        ...unassignedSub.feedback.docs.map(d =>
          doc(db, 'users', user.uid, 'todayExerciseFeedback', d.id)
        ),
        ...unassignedSub.painEvents.docs.map(d =>
          doc(db, 'users', user.uid, 'todayPainEvents', d.id)
        ),
      ];
      await commitDeleteRefsInBatches(handoffDeleteRefs);
    }

    // Step 5: Update root `/users/{userId}` LAST (strips legacy inline maps only after subcollections succeed)
    await updateDoc(ref, {
      progression: safeProg,
      todayState: safeToday,
      updatedAt: serverTimestamp(),
    });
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
    const bundle = buildNormalizedWorkoutLogBundle(log, user.uid, logId);

    if (!existingSnap.exists()) {
      // Single atomic writeBatch when parent + all children fit within Firestore's 500-op batch limit
      if (bundle.totalChildCount <= 499) {
        const batch = writeBatch(db);
        batch.set(logRef, {
          ...bundle.parentDoc,
          detailsMode: 'normalized',
          detailsStatus: 'complete',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        for (const item of bundle.performedExercises) {
          batch.set(doc(db, 'users', user.uid, 'workoutLogs', logId, 'performedExercises', item.docId), {
            ...item.data,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        for (const item of bundle.sets) {
          batch.set(doc(db, 'users', user.uid, 'workoutLogs', logId, 'sets', item.docId), {
            ...item.data,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        for (const item of bundle.painEvents) {
          batch.set(doc(db, 'users', user.uid, 'workoutLogs', logId, 'painEvents', item.docId), {
            ...item.data,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        return;
      }

      // Two-phase write for very large logs (> 499 children): 'writing' -> chunked children -> 'complete'
      await setDoc(logRef, {
        ...bundle.parentDoc,
        detailsMode: 'normalized',
        detailsStatus: 'writing',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const childOps: Array<{ ref: ReturnType<typeof doc>; payload: Record<string, unknown> }> = [
        ...bundle.performedExercises.map(item => ({
          ref: doc(db, 'users', user.uid, 'workoutLogs', logId, 'performedExercises', item.docId),
          payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
        })),
        ...bundle.sets.map(item => ({
          ref: doc(db, 'users', user.uid, 'workoutLogs', logId, 'sets', item.docId),
          payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
        })),
        ...bundle.painEvents.map(item => ({
          ref: doc(db, 'users', user.uid, 'workoutLogs', logId, 'painEvents', item.docId),
          payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
        })),
      ];
      await commitUpsertOpsInBatches(childOps);

      await updateDoc(logRef, {
        detailsStatus: 'complete',
        updatedAt: serverTimestamp(),
      });
      return;
    }

    // Existing log update (Pillar 6: Terminal state locking)
    const existingData = existingSnap.data();
    const canUpgradeSkipped =
      existingData?.status === 'skipped' && bundle.parentDoc.status === 'completed';
    const canUpdateCompleted =
      existingData?.status === 'completed' && bundle.parentDoc.status === 'completed';

    if (!canUpgradeSkipped && !canUpdateCompleted) {
      return;
    }

    // Exhaustive cursor-paginated read of existing child subcollections before upsert + diff-delete
    const existingChildren = await fetchAllWorkoutLogDetailSubcollections(user.uid, logId);
    const existingPeMap = new Map(existingChildren.performedExercises.docs.map(d => [d.id, d.data]));
    const existingSetMap = new Map(existingChildren.sets.docs.map(d => [d.id, d.data]));
    const existingPainMap = new Map(existingChildren.painEvents.docs.map(d => [d.id, d.data]));

    // Write-first upsert of child detail documents
    const childUpserts: Array<{ ref: ReturnType<typeof doc>; payload: Record<string, unknown> }> = [
      ...bundle.performedExercises.map(item => {
        const prev = existingPeMap.get(item.docId);
        return {
          ref: doc(db, 'users', user.uid, 'workoutLogs', logId, 'performedExercises', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        };
      }),
      ...bundle.sets.map(item => {
        const prev = existingSetMap.get(item.docId);
        return {
          ref: doc(db, 'users', user.uid, 'workoutLogs', logId, 'sets', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        };
      }),
      ...bundle.painEvents.map(item => {
        const prev = existingPainMap.get(item.docId);
        return {
          ref: doc(db, 'users', user.uid, 'workoutLogs', logId, 'painEvents', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        };
      }),
    ];
    await commitUpsertOpsInBatches(childUpserts);

    // Safe diff-delete of removed child slots
    const deletePeIds = computeSafeDiffDeleteIds(
      existingChildren.performedExercises.docs.map(d => d.id),
      new Set(bundle.performedExercises.map(p => p.docId)),
      existingChildren.performedExercises.complete,
      'performedExercises'
    );
    const deleteSetIds = computeSafeDiffDeleteIds(
      existingChildren.sets.docs.map(d => d.id),
      new Set(bundle.sets.map(s => s.docId)),
      existingChildren.sets.complete,
      'sets'
    );
    const deletePainIds = computeSafeDiffDeleteIds(
      existingChildren.painEvents.docs.map(d => d.id),
      new Set(bundle.painEvents.map(p => p.docId)),
      existingChildren.painEvents.complete,
      'painEvents'
    );

    const childDeleteRefs: Array<ReturnType<typeof doc>> = [
      ...deletePainIds.map(id => doc(db, 'users', user.uid, 'workoutLogs', logId, 'painEvents', id)),
      ...deleteSetIds.map(id => doc(db, 'users', user.uid, 'workoutLogs', logId, 'sets', id)),
      ...deletePeIds.map(id =>
        doc(db, 'users', user.uid, 'workoutLogs', logId, 'performedExercises', id)
      ),
    ];
    await commitDeleteRefsInBatches(childDeleteRefs);

    // Update parent log document LAST (omits inline `performedExercises`, marks normalized/complete)
    if (canUpgradeSkipped) {
      const { ownerId: _o, dateKey: _d, ...updatableFields } = bundle.parentDoc;
      await setDoc(logRef, {
        ...updatableFields,
        ownerId: existingData.ownerId,
        dateKey: existingData.dateKey,
        detailsMode: 'normalized',
        detailsStatus: 'complete',
        createdAt: existingData.createdAt,
        updatedAt: serverTimestamp(),
      });
    } else if (canUpdateCompleted) {
      const nextParent: Record<string, unknown> = {
        ...existingData,
        durationMinutes: bundle.parentDoc.durationMinutes,
        painRating: bundle.parentDoc.painRating,
        difficultyFeedback: bundle.parentDoc.difficultyFeedback,
        userNotes: bundle.parentDoc.userNotes,
        completedExerciseIds: bundle.parentDoc.completedExerciseIds,
        detailsMode: 'normalized',
        detailsStatus: 'complete',
        updatedAt: serverTimestamp(),
      };
      delete nextParent.performedExercises;
      if (bundle.parentDoc.challengeRepsCompleted !== undefined) {
        nextParent.challengeRepsCompleted = bundle.parentDoc.challengeRepsCompleted;
      }
      if (bundle.parentDoc.modeUsed !== undefined) {
        nextParent.modeUsed = bundle.parentDoc.modeUsed;
      }
      if (bundle.parentDoc.rpe !== undefined) {
        nextParent.rpe = bundle.parentDoc.rpe;
      }
      if (bundle.parentDoc.metrics !== undefined) {
        nextParent.metrics = bundle.parentDoc.metrics;
      }
      if (bundle.parentDoc.skippedExerciseIds !== undefined) {
        nextParent.skippedExerciseIds = bundle.parentDoc.skippedExerciseIds;
      }
      if (bundle.parentDoc.sessionConfirmedWithoutExerciseTracking !== undefined) {
        nextParent.sessionConfirmedWithoutExerciseTracking =
          bundle.parentDoc.sessionConfirmedWithoutExerciseTracking;
      }
      await setDoc(logRef, nextParent);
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
    // Child-first deletion: exhaustively read all 3 child subcollections, then delete children before parent
    const children = await fetchAllWorkoutLogDetailSubcollections(user.uid, logId);
    const batches = planWorkoutLogDeletionBatches({
      logId,
      painEventDocIds: children.painEvents.docs.map(d => d.id),
      setDocIds: children.sets.docs.map(d => d.id),
      performedExerciseDocIds: children.performedExercises.docs.map(d => d.id),
    });

    for (const planBatch of batches) {
      const batch = writeBatch(db);
      for (const target of planBatch) {
        if (target.kind === 'painEvent') {
          batch.delete(doc(db, 'users', user.uid, 'workoutLogs', logId, 'painEvents', target.docId));
        } else if (target.kind === 'set') {
          batch.delete(doc(db, 'users', user.uid, 'workoutLogs', logId, 'sets', target.docId));
        } else if (target.kind === 'performedExercise') {
          batch.delete(
            doc(db, 'users', user.uid, 'workoutLogs', logId, 'performedExercises', target.docId)
          );
        } else {
          batch.delete(logRef);
        }
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, logPath);
  }
}

async function hydrateNormalizedWorkoutLogDocs(
  uid: string,
  logSnapshots: Array<{ id: string; data: Record<string, unknown> }>
): Promise<{ logs: WorkoutLog[]; stuckWritingLogIds: Set<string> }> {
  const logs: WorkoutLog[] = [];
  const stuckWritingLogIds = new Set<string>();

  for (const snap of logSnapshots) {
    const raw = snap.data;
    if (raw.detailsMode === 'normalized') {
      if (raw.detailsStatus === 'writing') {
        stuckWritingLogIds.add(snap.id);
      }
      const sub = await fetchAllWorkoutLogDetailSubcollections(uid, snap.id);
      logs.push(
        reassembleWorkoutLogFromSubcollections(raw, {
          performedExercises: sub.performedExercises.docs.map(d => d.data),
          sets: sub.sets.docs.map(d => d.data),
          painEvents: sub.painEvents.docs.map(d => d.data),
        })
      );
    } else {
      logs.push(deserializeWorkoutLogFromFirestore(raw));
    }
  }

  return { logs, stuckWritingLogIds };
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
  let stuckWritingLogIds = new Set<string>();

  try {
    const profileSnap: DocumentSnapshot = await getDoc(userRef);
    if (profileSnap.exists()) {
      const data = profileSnap.data();
      cloudProgression = (data.progression as Partial<UserProgression>) || null;
      const rootToday = (data.todayState as Partial<TodayState>) || null;

      if (rootToday && typeof rootToday.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rootToday.dateKey)) {
        const { sessionKey } = resolveSessionIdentity(rootToday.workoutId);
        // Full cursor-paginated read of ALL 3 active session subcollections; any failure aborts entire sync
        const sub = await fetchAllActiveTodaySessionSubcollections(
          user.uid,
          rootToday.dateKey,
          sessionKey
        );
        cloudToday = reassembleTodayStateFromSubcollections(rootToday, {
          sets: sub.sets.docs.map(d => d.data),
          feedback: sub.feedback.docs.map(d => d.data),
          painEvents: sub.painEvents.docs.map(d => d.data),
        });
      } else {
        cloudToday = rootToday;
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  try {
    const logsCol = collection(db, 'users', user.uid, 'workoutLogs');
    const allLogSnaps = await readAllPagesWithCursor<
      { id: string; data: Record<string, unknown> },
      QueryDocumentSnapshot
    >(
      async (cursor, pageSize) => {
        const q = cursor
          ? query(
              logsCol,
              where('ownerId', '==', user.uid),
              orderBy(documentId(), 'asc'),
              startAfter(cursor),
              limit(pageSize)
            )
          : query(
              logsCol,
              where('ownerId', '==', user.uid),
              orderBy(documentId(), 'asc'),
              limit(pageSize)
            );
        const snap = await getDocs(q);
        const docs = snap.docs.map(d => ({
          id: d.id,
          data: d.data() as Record<string, unknown>,
        }));
        const lastCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        return { docs, lastCursor };
      },
      {
        pageSize: DEFAULT_SESSION_READ_PAGE_SIZE,
        maxPages: DEFAULT_SESSION_READ_MAX_PAGES,
        collectionName: logsPath,
      }
    );

    allLogSnaps.docs.forEach(d => existingCloudLogIds.add(d.id));
    const hydrated = await hydrateNormalizedWorkoutLogDocs(user.uid, allLogSnaps.docs);
    cloudLogs = hydrated.logs;
    stuckWritingLogIds = hydrated.stuckWritingLogIds;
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

  // Ensure parent profile exists and active session subcollections are synced first (Master Gate!)
  await saveProfileToCloud(user, merged.progression, merged.todayState);

  // Push any merged logs not yet stored in cloud OR stuck in incomplete 'writing' phase
  for (const log of merged.workoutLogs) {
    const docId = makeSafeLogDocId(log);
    if (!existingCloudLogIds.has(docId) || stuckWritingLogIds.has(docId)) {
      await saveWorkoutLogToCloud(user, log, merged.progression, merged.todayState);
    }
  }

  // Resumable cursor-paginated cleanup of prior-day today* subcollection docs
  try {
    await cleanupStaleTodaySubcollections(user, getZagrebDateString());
  } catch (cleanupErr) {
    console.warn('Stale today* subcollection cleanup deferred to next sync:', cleanupErr);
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
  let active = true;
  let profileSeq = 0;
  let logsSeq = 0;

  const unsubProfile = onSnapshot(
    doc(db, 'users', user.uid),
    snapshot => {
      if (!snapshot.exists()) return;
      const currentSeq = ++profileSeq;
      const data = snapshot.data();
      const progression = (data.progression as Partial<UserProgression>) || {};
      const rootToday = (data.todayState as Partial<TodayState>) || {};

      if (
        typeof rootToday.dateKey === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(rootToday.dateKey)
      ) {
        const { sessionKey } = resolveSessionIdentity(rootToday.workoutId);
        void fetchAllActiveTodaySessionSubcollections(user.uid, rootToday.dateKey, sessionKey)
          .then(sub => {
            if (!active || currentSeq !== profileSeq) return;
            const hydratedToday =
              reassembleTodayStateFromSubcollections(rootToday, {
                sets: sub.sets.docs.map(d => d.data),
                feedback: sub.feedback.docs.map(d => d.data),
                painEvents: sub.painEvents.docs.map(d => d.data),
              }) || rootToday;
            onProfileUpdate(progression, hydratedToday);
          })
          .catch(error => {
            // Operational Rule #1: Never overwrite local TodayState with partial subcollection data
            try {
              handleFirestoreError(error, OperationType.LIST, `${profilePath}/todaySets`);
            } catch {
              // Logged structured error; aborted cleanly without emitting partial update
            }
          });
      } else {
        onProfileUpdate(progression, rootToday);
      }
    },
    error => {
      try {
        handleFirestoreError(error, OperationType.GET, profilePath);
      } catch {
        // Logged structured error
      }
    }
  );

  const logsQuery = query(
    collection(db, 'users', user.uid, 'workoutLogs'),
    where('ownerId', '==', user.uid)
  );

  const unsubLogs = onSnapshot(
    logsQuery,
    snapshot => {
      const currentSeq = ++logsSeq;
      const rawDocs = snapshot.docs.map(docSnap => ({
        id: docSnap.id,
        data: docSnap.data() as Record<string, unknown>,
      }));

      void hydrateNormalizedWorkoutLogDocs(user.uid, rawDocs)
        .then(({ logs }) => {
          if (!active || currentSeq !== logsSeq) return;
          logs.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
          onLogsUpdate(logs);
        })
        .catch(error => {
          // Operational Rule #1: Abort without emitting partial workout logs on read failure
          try {
            handleFirestoreError(error, OperationType.LIST, logsPath);
          } catch {
            // Logged structured error
          }
        });
    },
    error => {
      try {
        handleFirestoreError(error, OperationType.LIST, logsPath);
      } catch {
        // Logged structured error
      }
    }
  );

  return () => {
    active = false;
    unsubProfile();
    unsubLogs();
  };
}
