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
  TodayStateDeletionTombstone,
} from '../types/workout';
import {
  ALL_VALID_EQUIPMENT_IDS,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { TodayState } from './storage';
import { getZagrebDateString } from './dateUtils';
import { filterTodayStateElementsByTombstones, mergeTodayStatesSafely } from './workoutLogging';
import {
  ALLOWED_MODES,
  ALLOWED_WORKOUT_TYPES,
  deserializeWorkoutLogFromFirestore,
  generateWorkoutSessionId,
  getCanonicalWorkoutLogIdentity,
  isPreviousFormatSessionDocId,
  makePreviousSessionLogDocId,
  makeSafeLogDocId,
  MAX_HISTORICAL_WORKOUT_SESSION_ID_LENGTH,
  MAX_WORKOUT_SESSION_ID_LENGTH,
  MIN_WORKOUT_SESSION_ID_LENGTH,
  parseHistoricalWorkoutSessionId,
  resolveAnyStoredWorkoutSessionId,
  sanitizeExerciseStatusGenerationIdsMap,
  sanitizeTodayStateDeletionTombstones,
  sanitizeWorkoutLogForFirestore,
  sanitizeWorkoutSessionId,
} from './workoutLogSanitizer';
import {
  applyXpReconciliation,
  compactLegacyKeysForStorage,
  mergePersistedChallengeLedgerEntries,
  resolveMergedXpMigrationState,
} from './xpEngine';
import {
  mergePushupRegressionCalibrations,
  parseLegacyUnconfirmedPushupCalibration,
  preserveStoredOrLegacyPushupCalibration,
  sanitizeBenchmarkHistory,
  sanitizePushupRegressionCalibration,
} from './benchmarkProgression';
import {
  buildNormalizedTodayStateBundle,
  buildNormalizedWorkoutLogBundle,
  canSafelyRecoverWritingWorkoutLog,
  ChildDocDeleteOp,
  ChildDocWriteOp,
  chooseAuthoritativeWorkoutLogCandidate,
  chunkItems,
  computeSafeDiffDeleteIds,
  computeWorkoutLogRichnessScore,
  DEFAULT_SESSION_READ_MAX_PAGES,
  DEFAULT_SESSION_READ_PAGE_SIZE,
  DEFAULT_STALE_CLEANUP_MAX_PAGES,
  DEFAULT_STALE_CLEANUP_PAGE_SIZE,
  deleteWorkoutLogWithAdapter,
  extractComparableTimestampMs,
  getWorkoutLogEffectiveRecencyMs,
  getWorkoutLogKey,
  HydratedWorkoutLogsResult,
  hydrateWorkoutLogSnapshotsWithAdapter,
  IncompleteSessionReadError,
  IncompleteWritingCloudLogInfo,
  isCloudWorkoutLogIncompleteWriting,
  isIncompleteWritingCloudLog,
  isTrustedCompleteLocalWorkoutLog,
  makeTodayFeedbackDocId,
  makeTodayPainEventDocId,
  makeTodaySetDocId,
  makeWorkoutPainEventDocId,
  makeWorkoutPerformedExerciseDocId,
  makeWorkoutSetDocId,
  markIncompleteWritingCloudLog,
  MAX_FIRESTORE_BATCH_OPS,
  migratePreviousSessionWorkoutLogsWithAdapter,
  normalizeWorkoutId,
  persistWorkoutLogWithAdapter,
  planWorkoutLogDeletionBatches,
  planWritingLogRecoveries,
  PreservedMigrationTimestamps,
  readAllPagesWithCursor,
  readCloudExerciseIds,
  reassembleTodayStateFromSubcollections,
  reassembleWorkoutLogFromSubcollections,
  resolveSessionIdentity,
  runPaginatedStaleCleanup,
  sha256Hex,
  sha256Hex128,
  UNASSIGNED_SESSION_KEY,
  WorkoutLogPersistenceAdapter,
  WorkoutLogSourceProvenance,
} from './normalizedFirestoreCodec';

export {
  buildNormalizedTodayStateBundle,
  buildNormalizedWorkoutLogBundle,
  canSafelyRecoverWritingWorkoutLog,
  chooseAuthoritativeWorkoutLogCandidate,
  computeSafeDiffDeleteIds,
  computeWorkoutLogRichnessScore,
  deleteWorkoutLogWithAdapter,
  deserializeWorkoutLogFromFirestore,
  extractComparableTimestampMs,
  generateWorkoutSessionId,
  getCanonicalWorkoutLogIdentity,
  getWorkoutLogEffectiveRecencyMs,
  getWorkoutLogKey,
  hydrateWorkoutLogSnapshotsWithAdapter,
  IncompleteSessionReadError,
  isCloudWorkoutLogIncompleteWriting,
  isIncompleteWritingCloudLog,
  isPreviousFormatSessionDocId,
  isTrustedCompleteLocalWorkoutLog,
  makePreviousSessionLogDocId,
  makeSafeLogDocId,
  MAX_HISTORICAL_WORKOUT_SESSION_ID_LENGTH,
  MAX_WORKOUT_SESSION_ID_LENGTH,
  MIN_WORKOUT_SESSION_ID_LENGTH,
  makeTodayFeedbackDocId,
  makeTodayPainEventDocId,
  makeTodaySetDocId,
  makeWorkoutPainEventDocId,
  makeWorkoutPerformedExerciseDocId,
  makeWorkoutSetDocId,
  markIncompleteWritingCloudLog,
  migratePreviousSessionWorkoutLogsWithAdapter,
  normalizeWorkoutId,
  parseHistoricalWorkoutSessionId,
  persistWorkoutLogWithAdapter,
  planWorkoutLogDeletionBatches,
  planWritingLogRecoveries,
  readAllPagesWithCursor,
  readCloudExerciseIds,
  reassembleTodayStateFromSubcollections,
  reassembleWorkoutLogFromSubcollections,
  resolveAnyStoredWorkoutSessionId,
  resolveSessionIdentity,
  runPaginatedStaleCleanup,
  sanitizeWorkoutLogForFirestore,
  sanitizeWorkoutSessionId,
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

export function sanitizeProgressionForFirestore(
  prog: UserProgression,
  options?: { preserveLegacyCalibration?: boolean }
): Record<string, unknown> {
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

  const benchmarkHistory = sanitizeBenchmarkHistory(prog.benchmarkHistory)
    .slice(-100)
    .map(b => stripUndefinedDeep(b));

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

  const completionEventIds = Array.from(
    new Set(
      (Array.isArray(prog.completionEventIds) ? prog.completionEventIds : []).filter(
        (id): id is string =>
          typeof id === 'string' && id.length > 0 && id.length <= 256
      )
    )
  ).slice(-500);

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
    ...(typeof prog.updatedAt === 'string' &&
        prog.updatedAt.length >= 10 &&
        prog.updatedAt.length <= 40 &&
        Number.isFinite(Date.parse(prog.updatedAt))
      ? { updatedAt: prog.updatedAt }
      : {}),
  };

  const cleanPushupCalibration = sanitizePushupRegressionCalibration(
    prog.pushupRegressionCalibration
  );
  if (cleanPushupCalibration) {
    sanitized.pushupRegressionCalibration = stripUndefinedDeep(cleanPushupCalibration);
  } else if (options?.preserveLegacyCalibration === true) {
    const untouchedLegacy = parseLegacyUnconfirmedPushupCalibration(
      prog.pushupRegressionCalibration
    );
    if (untouchedLegacy) {
      sanitized.pushupRegressionCalibration = stripUndefinedDeep(untouchedLegacy);
    }
  }

  if (Array.isArray(prog.completionEventIds)) {
    sanitized.completionEventIds = completionEventIds;
  }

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
  const statusGenerationIds = sanitizeExerciseStatusGenerationIdsMap(ts.statusGenerationIds);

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
    ...(Object.keys(statusGenerationIds).length > 0 ? { statusGenerationIds } : {}),
    exerciseReps,
    exerciseReplacements,
    ...(sessionStartedAt !== null ? { sessionStartedAt } : {}),
    customWorkoutSwap,
    customAiWorkout,
    warmupCompleted: Boolean(ts.warmupCompleted),
    ...(typeof ts.updatedAt === 'string' &&
        ts.updatedAt.length >= 10 &&
        ts.updatedAt.length <= 40 &&
        Number.isFinite(Date.parse(ts.updatedAt))
      ? { updatedAt: ts.updatedAt }
      : {}),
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

function getSyncUpdatedAtMs(value: unknown): number | null {
  if (typeof value !== 'string' || value.length < 10 || value.length > 40) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Resolve a single mutable state domain independently from the other domains.
 * Explicit local mutation timestamps beat the old profile-wide activity heuristic.
 * If only one side has a timestamp, prefer that side; if neither does, preserve legacy behavior.
 */
function preferRemoteSyncState(
  localValue: { updatedAt?: string } | null | undefined,
  remoteValue: { updatedAt?: string } | null | undefined,
  legacyFallback: boolean
): boolean {
  const localMs = getSyncUpdatedAtMs(localValue?.updatedAt);
  const remoteMs = getSyncUpdatedAtMs(remoteValue?.updatedAt);
  if (localMs !== null && remoteMs !== null && localMs !== remoteMs) {
    return remoteMs > localMs;
  }
  if (localMs === null && remoteMs !== null) return true;
  if (remoteMs === null && localMs !== null) return false;
  return legacyFallback;
}

function latestSyncUpdatedAt(
  localValue: { updatedAt?: string } | null | undefined,
  remoteValue: { updatedAt?: string } | null | undefined
): string | undefined {
  const localMs = getSyncUpdatedAtMs(localValue?.updatedAt);
  const remoteMs = getSyncUpdatedAtMs(remoteValue?.updatedAt);
  if (localMs === null) return remoteMs === null ? undefined : remoteValue?.updatedAt;
  if (remoteMs === null || localMs >= remoteMs) return localValue?.updatedAt;
  return remoteValue?.updatedAt;
}

export function mergeCloudAndLocalData(
  localProgression: UserProgression,
  localLogs: WorkoutLog[],
  localToday: TodayState,
  cloudProgression: Partial<UserProgression> | null,
  cloudLogs: WorkoutLog[],
  cloudToday: Partial<TodayState> | null,
  options?: {
    authoritativeCloudLogs?: boolean;
    asOfDateKey?: string;
    incompleteWritingLogKeys?: Set<string>;
  }
): {
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  todayState: TodayState;
} {
  const localLogsByLegacyKey = new Map<string, WorkoutLog[]>();
  localLogs.forEach(log => {
    const legacyKey = getWorkoutLogKey(log);
    const matches = localLogsByLegacyKey.get(legacyKey) || [];
    matches.push(log);
    localLogsByLegacyKey.set(legacyKey, matches);
  });

  // Incomplete-write markers remain keyed by historical date+workoutId for compatibility.
  // Complete records are merged by canonical session identity so separate same-day sessions survive.
  const incompleteWritingKeys = new Set<string>(options?.incompleteWritingLogKeys || []);
  const discoveredIncompleteKeys = new Set<string>();
  const completeCloudLegacyKeys = new Set<string>();
  const completeCloudByIdentity = new Map<string, WorkoutLog>();
  for (const cl of cloudLogs) {
    const legacyKey = getWorkoutLogKey(cl);
    if (isIncompleteWritingCloudLog(cl)) {
      discoveredIncompleteKeys.add(legacyKey);
      continue;
    }
    if (options?.incompleteWritingLogKeys?.has(legacyKey)) {
      continue;
    }
    completeCloudLegacyKeys.add(legacyKey);
    const identity = getCanonicalWorkoutLogIdentity(cl);
    const existingCloud = completeCloudByIdentity.get(identity);
    if (!existingCloud) {
      completeCloudByIdentity.set(identity, cl);
    } else {
      const winner = chooseAuthoritativeWorkoutLogCandidate(
        { log: existingCloud, source: 'canonical_cloud', isComplete: true },
        { log: cl, source: 'previous_cloud', isComplete: true }
      );
      completeCloudByIdentity.set(identity, winner.log);
    }
  }
  for (const key of discoveredIncompleteKeys) {
    if (!completeCloudLegacyKeys.has(key) && !options?.incompleteWritingLogKeys?.has(key)) {
      incompleteWritingKeys.add(key);
    }
  }
  const completeCloudLogs = Array.from(completeCloudByIdentity.values());

  const logMap = new Map<string, WorkoutLog>();
  if (options?.authoritativeCloudLogs) {
    completeCloudLogs.forEach(log => logMap.set(getCanonicalWorkoutLogIdentity(log), log));
    for (const key of incompleteWritingKeys) {
      for (const localMatch of localLogsByLegacyKey.get(key) || []) {
        if (!isIncompleteWritingCloudLog(localMatch)) {
          logMap.set(getCanonicalWorkoutLogIdentity(localMatch), localMatch);
        }
      }
    }
  } else {
    localLogs.forEach(log => {
      if (!isIncompleteWritingCloudLog(log)) {
        const identity = getCanonicalWorkoutLogIdentity(log);
        const prev = logMap.get(identity);
        if (!prev) {
          logMap.set(identity, log);
        } else {
          logMap.set(
            identity,
            chooseAuthoritativeWorkoutLogCandidate(
              { log: prev, source: 'local', isComplete: true },
              { log, source: 'local', isComplete: true }
            ).log
          );
        }
      }
    });
    completeCloudLogs.forEach(cl => {
      const identity = getCanonicalWorkoutLogIdentity(cl);
      const localMatch = logMap.get(identity);
      if (!localMatch) {
        logMap.set(identity, cl);
      } else {
        const localMs = getWorkoutLogEffectiveRecencyMs(localMatch);
        const cloudMs = getWorkoutLogEffectiveRecencyMs(cl);
        if (localMs !== null && cloudMs !== null && localMs > cloudMs) {
          logMap.set(identity, localMatch);
        } else {
          logMap.set(identity, cl);
        }
      }
    });
  }
  const mergedLogs = Array.from(logMap.values()).sort((a, b) => {
    const byDate = b.dateKey.localeCompare(a.dateKey);
    if (byDate !== 0) return byDate;
    return (b.completedAt || '').localeCompare(a.completedAt || '');
  });

  const cp = cloudProgression || {};
  const latestActiveLogDate =
    mergedLogs.find(l => l.status === 'completed' || l.status === 'rest_day')?.dateKey || '';
  const localLast = localProgression.lastCompletedDate || '';
  const cloudLast = cp.lastCompletedDate || '';
  const newestDateCandidates = [localLast, cloudLast, latestActiveLogDate].filter(Boolean).sort();
  const mergedLastCompletedDate =
    newestDateCandidates.length > 0 ? newestDateCandidates[newestDateCandidates.length - 1] : null;

  const legacyCloudIsNewer =
    cloudLast > localLast ||
    (cloudLast === localLast &&
      (completeCloudLogs.length > localLogs.length || (cp.xp || 0) > (localProgression.xp || 0)));
  const cloudIsNewer = preferRemoteSyncState(localProgression, cp, legacyCloudIsNewer);
  const cloudTodayIsNewer = preferRemoteSyncState(localToday, cloudToday, cloudIsNewer);

  // Histories are keyed by their natural date/id; resolve same-key conflicts with the
  // progression timestamp winner instead of always allowing the cloud array to overwrite local.
  const benchMap = new Map<string, any>();
  (localProgression.benchmarkHistory || []).forEach(b => benchMap.set(b.dateKey || b.id, b));
  (cp.benchmarkHistory || []).forEach(b => {
    const key = b.dateKey || b.id;
    if (!benchMap.has(key) || cloudIsNewer) benchMap.set(key, b);
  });

  const completedLogsCount = mergedLogs.filter(l => l.status === 'completed').length;
  const restLogsCount = new Set(
    mergedLogs.filter(l => l.status === 'rest_day').map(l => l.dateKey)
  ).size;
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
    completeCloudLogs,
    true
  );

  const rawMergedProg: UserProgression = {
    ...baseMerged,
    completionEventIds: Array.from(
      new Set(
        [
          ...(cloudIsNewer
            ? (localProgression.completionEventIds || [])
            : (cp.completionEventIds || [])),
          ...(cloudIsNewer
            ? (cp.completionEventIds || [])
            : (localProgression.completionEventIds || [])),
        ].filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256)
      )
    ).slice(-500),
    lastCompletedDate: mergedLastCompletedDate,
    ...(latestSyncUpdatedAt(localProgression, cp)
      ? { updatedAt: latestSyncUpdatedAt(localProgression, cp) }
      : {}),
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
    skippedWorkoutsCount: Math.max(
      localProgression.skippedWorkoutsCount || 0,
      cp.skippedWorkoutsCount || 0,
      mergedLogs.filter(l => l.status === 'skipped').length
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
    redeemedRewardIds: Array.from(
      new Set([
        ...(localProgression.redeemedRewardIds || []),
        ...(cp.redeemedRewardIds || []),
      ].filter((id): id is string => typeof id === 'string' && id.length > 0))
    ).slice(-100),
    readinessHistory: cloudIsNewer
      ? {
          ...(localProgression.readinessHistory || {}),
          ...(cp.readinessHistory || {}),
        }
      : {
          ...(cp.readinessHistory || {}),
          ...(localProgression.readinessHistory || {}),
        },
    benchmarkHistory: sanitizeBenchmarkHistory(Array.from(benchMap.values())),
    ...(() => {
      const chosen = mergePushupRegressionCalibrations(
        localProgression.pushupRegressionCalibration,
        cp.pushupRegressionCalibration,
        cloudIsNewer
      );
      return chosen
        ? {
            pushupRegressionCalibration:
              chosen as UserProgression['pushupRegressionCalibration'],
          }
        : {};
    })(),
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
  delete (rawMergedProg as unknown as Record<string, unknown>).challengeState;
  if (!preserveStoredOrLegacyPushupCalibration(rawMergedProg.pushupRegressionCalibration)) {
    delete rawMergedProg.pushupRegressionCalibration;
  }

  const currentZagrebDate = options?.asOfDateKey || getZagrebDateString();

  // Reconcile XP deterministically from merged workouts (preserves historical ch:* XP ledger entries)
  const { updatedProgression: mergedProg } = applyXpReconciliation(
    rawMergedProg,
    mergedLogs
  );

  const mergedToday = mergeTodayStatesSafely(
    localToday,
    cloudToday,
    currentZagrebDate,
    cloudTodayIsNewer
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

interface StoredTodayStateDeletionTombstone extends TodayStateDeletionTombstone {
  id: string;
  dateKey: string;
  sessionKey: string;
  legacyDocId?: string;
}

function resolveLegacyTodayDeletionDocId(
  tombstone: TodayStateDeletionTombstone,
  dateKey: string,
  sessionKey: string
): string {
  if (tombstone.kind === 'set') {
    const match = /^setNumber:(\d{1,2})$/.exec(tombstone.legacyKey || '');
    if (!match) throw new Error('Invalid legacy TodayState set tombstone key.');
    return makeTodaySetDocId(dateKey, sessionKey, tombstone.exerciseId, Number(match[1]));
  }
  if (tombstone.kind === 'feedback' && tombstone.legacyKey === 'feedback') {
    return makeTodayFeedbackDocId(dateKey, sessionKey, tombstone.exerciseId);
  }
  if (tombstone.kind === 'pain_event') {
    const match = /^eventIndex:(\d{1,2})$/.exec(tombstone.legacyKey || '');
    if (!match) throw new Error('Invalid legacy TodayState pain-event tombstone key.');
    return makeTodayPainEventDocId(dateKey, sessionKey, tombstone.exerciseId, Number(match[1]));
  }
  throw new Error('Unsupported legacy TodayState deletion tombstone.');
}

async function fetchAllTodayStateDeletionTombstones(
  uid: string
): Promise<StoredTodayStateDeletionTombstone[]> {
  const path = `users/${uid}/todayStateDeletions`;
  const colRef = collection(db, 'users', uid, 'todayStateDeletions');
  const result = await readAllPagesWithCursor<
    { id: string; data: Record<string, unknown> },
    QueryDocumentSnapshot
  >(
    async (cursor, pageSize) => {
      const q = cursor
        ? query(colRef, where('ownerId', '==', uid), orderBy(documentId(), 'asc'), startAfter(cursor), limit(pageSize))
        : query(colRef, where('ownerId', '==', uid), orderBy(documentId(), 'asc'), limit(pageSize));
      const snap = await getDocs(q);
      const docs = snap.docs.map(d => ({ id: d.id, data: d.data() as Record<string, unknown> }));
      return { docs, lastCursor: snap.docs.length ? snap.docs[snap.docs.length - 1] : null };
    },
    {
      pageSize: DEFAULT_SESSION_READ_PAGE_SIZE,
      maxPages: DEFAULT_SESSION_READ_MAX_PAGES,
      collectionName: path,
    }
  );

  return result.docs.map(({ id, data }) => {
    if (
      data.ownerId !== uid ||
      typeof data.dateKey !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(data.dateKey) ||
      typeof data.sessionKey !== 'string' ||
      (data.workoutId !== null && typeof data.workoutId !== 'string') ||
      (data.kind !== 'set' && data.kind !== 'feedback' && data.kind !== 'pain_event' && data.kind !== 'exercise_status') ||
      typeof data.exerciseId !== 'string' ||
      data.exerciseId.length < 1 ||
      data.exerciseId.length > 120 ||
      data.deletedAt === undefined ||
      data.schemaVersion !== 1
    ) {
      throw new Error(`Invalid TodayState deletion tombstone at "${path}/${id}". Refusing sync.`);
    }
    const elementId = typeof data.elementId === 'string' ? data.elementId : undefined;
    const legacyKey = typeof data.legacyKey === 'string' ? data.legacyKey : undefined;
    const legacyDocId = typeof data.legacyDocId === 'string' ? data.legacyDocId : undefined;
    if ((!elementId && !legacyKey) || (elementId && legacyKey)) {
      throw new Error(`Malformed TodayState deletion identity at "${path}/${id}". Refusing sync.`);
    }
    if (elementId && id !== elementId) {
      throw new Error(`TodayState deletion ID mismatch at "${path}/${id}". Refusing sync.`);
    }
    if (!elementId && (!legacyDocId || id !== `legacy__${legacyDocId}`)) {
      throw new Error(`Legacy TodayState deletion ID mismatch at "${path}/${id}". Refusing sync.`);
    }
    const deletedAtMs = extractComparableTimestampMs(data.deletedAt);
    if (deletedAtMs === null) {
      throw new Error(`Invalid TodayState tombstone timestamp at "${path}/${id}". Refusing sync.`);
    }
    const workoutId = data.workoutId as string | null;
    if (resolveSessionIdentity(workoutId).sessionKey !== data.sessionKey) {
      throw new Error(`TodayState tombstone session identity mismatch at "${path}/${id}". Refusing sync.`);
    }
    if (!elementId && (!legacyDocId || id !== `legacy__${legacyDocId}`)) {
      throw new Error(`Legacy TodayState deletion ID mismatch at "${path}/${id}". Refusing sync.`);
    }
    return {
      id,
      kind: data.kind,
      exerciseId: data.exerciseId,
      workoutId,
      ...(elementId ? { elementId } : {}),
      ...(legacyKey ? { legacyKey } : {}),
      deletedAt: new Date(deletedAtMs).toISOString(),
      dateKey: data.dateKey,
      sessionKey: data.sessionKey,
      ...(legacyDocId ? { legacyDocId } : {}),
    };
  });
}

async function persistTodayStateDeletionTombstones(
  uid: string,
  state: TodayState,
  additions: TodayStateDeletionTombstone[] = []
): Promise<void> {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(state.dateKey) ? state.dateKey : getZagrebDateString();
  const { workoutId, sessionKey } = resolveSessionIdentity(state.workoutId);
  const tombstones = sanitizeTodayStateDeletionTombstones([
    ...(state.deletionTombstones || []),
    ...additions,
  ]);

  for (const tombstone of tombstones) {
    if (tombstone.workoutId !== (state.workoutId || null)) continue;
    const legacyDocId = tombstone.elementId
      ? undefined
      : resolveLegacyTodayDeletionDocId(tombstone, dateKey, sessionKey);
    const tombstoneId = tombstone.elementId || `legacy__${legacyDocId}`;
    const tombstoneRef = doc(db, 'users', uid, 'todayStateDeletions', tombstoneId);
    const identity = [
      tombstone.kind,
      tombstone.exerciseId,
      tombstone.elementId || '',
      tombstone.legacyKey || '',
      dateKey,
      sessionKey,
    ].join('|');
    const existing = await getDoc(tombstoneRef);
    if (existing.exists()) {
      const data = existing.data();
      const existingIdentity = [
        data.kind,
        data.exerciseId,
        data.elementId || '',
        data.legacyKey || '',
        data.dateKey,
        data.sessionKey,
      ].join('|');
      if (data.ownerId !== uid || existingIdentity !== identity) {
        throw new Error(`TodayState deletion tombstone identity conflict at "${tombstoneId}".`);
      }
      continue;
    }

    const payload: Record<string, unknown> = {
      ownerId: uid,
      dateKey,
      workoutId,
      sessionKey,
      kind: tombstone.kind,
      exerciseId: tombstone.exerciseId,
      deletedAt: serverTimestamp(),
      schemaVersion: 1,
    };
    if (tombstone.elementId) payload.elementId = tombstone.elementId;
    if (tombstone.legacyKey) payload.legacyKey = tombstone.legacyKey;
    if (legacyDocId) payload.legacyDocId = legacyDocId;

    try {
      await setDoc(tombstoneRef, payload);
    } catch (error) {
      const raced = await getDoc(tombstoneRef);
      if (!raced.exists()) throw error;
      const data = raced.data();
      const racedIdentity = [
        data.kind,
        data.exerciseId,
        data.elementId || '',
        data.legacyKey || '',
        data.dateKey,
        data.sessionKey,
      ].join('|');
      if (data.ownerId !== uid || racedIdentity !== identity) throw error;
    }
  }
}

function attachTodayStateDeletionTombstones(
  state: Partial<TodayState> | null | undefined,
  tombstones: StoredTodayStateDeletionTombstone[]
): Partial<TodayState> | null {
  if (!state) return null;
  const { sessionKey } = resolveSessionIdentity(state.workoutId);
  const relevant = tombstones.filter(item =>
    item.dateKey === state.dateKey && item.sessionKey === sessionKey
  );
  const merged = sanitizeTodayStateDeletionTombstones([
    ...(state.deletionTombstones || []),
    ...relevant.map(({ kind, exerciseId, workoutId, elementId, legacyKey, deletedAt }) => ({
      kind, exerciseId, workoutId, elementId, legacyKey, deletedAt,
    })),
  ]);
  return filterTodayStateElementsByTombstones(
    { ...state, deletionTombstones: merged },
    merged
  );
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
  let effectiveToday = filterTodayStateElementsByTombstones(
    todayState,
    sanitizeTodayStateDeletionTombstones(todayState.deletionTombstones)
  );
  let safeToday = sanitizeTodayStateForFirestore(effectiveToday);
  let bundle = buildNormalizedTodayStateBundle(effectiveToday, user.uid);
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

      // The parent must exist before Security Rules permit creation of deletion markers.
      await persistTodayStateDeletionTombstones(user.uid, effectiveToday);
      const initialLedger = await fetchAllTodayStateDeletionTombstones(user.uid);
      effectiveToday = attachTodayStateDeletionTombstones(effectiveToday, initialLedger) as TodayState;
      safeToday = sanitizeTodayStateForFirestore(effectiveToday);
      bundle = buildNormalizedTodayStateBundle(effectiveToday, user.uid);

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

    // Existing profile: publish pending deletion markers before any child upsert or diff-delete.
    await persistTodayStateDeletionTombstones(user.uid, effectiveToday);
    const deletionLedger = await fetchAllTodayStateDeletionTombstones(user.uid);
    effectiveToday = attachTodayStateDeletionTombstones(effectiveToday, deletionLedger) as TodayState;
    safeToday = sanitizeTodayStateForFirestore(effectiveToday);
    bundle = buildNormalizedTodayStateBundle(effectiveToday, user.uid);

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

    // Diff against the complete remote snapshot and publish deletion markers before any upsert/delete.
    const todayDeletionOps: TodayStateDeletionTombstone[] = [];
    const nextSetIds = new Set(bundle.sets.map(item => item.data.recordId).filter((id): id is string => typeof id === 'string'));
    const nextPainEventIds = new Set(bundle.painEvents.map(item => item.data.eventId).filter((id): id is string => typeof id === 'string'));

    for (const [docId, previous] of existingSetMap) {
      const next = bundle.sets.find(item => item.docId === docId)?.data;
      if (previous.recordId && nextSetIds.has(String(previous.recordId))) continue;
      if (!next || previous.recordId !== next.recordId) {
        todayDeletionOps.push({
          kind: 'set',
          exerciseId: String(previous.exerciseId),
          workoutId: bundle.workoutId,
          ...(typeof previous.recordId === 'string'
            ? { elementId: previous.recordId }
            : { legacyKey: `setNumber:${previous.setNumber}` }),
          deletedAt: new Date().toISOString(),
        });
      }
    }

    for (const [docId, previous] of existingFeedbackMap) {
      const next = bundle.feedback.find(item => item.docId === docId)?.data;
      if (!next || previous.feedbackId !== next.feedbackId) {
        todayDeletionOps.push({
          kind: 'feedback',
          exerciseId: String(previous.exerciseId),
          workoutId: bundle.workoutId,
          ...(typeof previous.feedbackId === 'string'
            ? { elementId: previous.feedbackId }
            : { legacyKey: 'feedback' }),
          deletedAt: new Date().toISOString(),
        });
      }
    }

    for (const [docId, previous] of existingPainMap) {
      const next = bundle.painEvents.find(item => item.docId === docId)?.data;
      if (previous.eventId && nextPainEventIds.has(String(previous.eventId))) continue;
      if (!next || previous.eventId !== next.eventId) {
        todayDeletionOps.push({
          kind: 'pain_event',
          exerciseId: String(previous.exerciseId),
          workoutId: bundle.workoutId,
          ...(typeof previous.eventId === 'string'
            ? { elementId: previous.eventId }
            : { legacyKey: `eventIndex:${previous.eventIndex}` }),
          deletedAt: new Date().toISOString(),
        });
      }
    }

    if (todayDeletionOps.length > 0) {
      await persistTodayStateDeletionTombstones(user.uid, effectiveToday, todayDeletionOps);
    }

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

    // Step 5: Update root `/users/{userId}` LAST (strips legacy inline maps only after subcollections succeed).
    // If existing cloud doc already holds an identical untouched legacy pushup calibration (and no new confirmed
    // calibration is replacing it), preserve it verbatim so unrelated profile updates never wipe historical data
    // while strictly honoring Firestore security rules (`incoming == existing && isLegacyPushupRegressionCalibration`).
    const existingCloudLegacyCal = (
      snap.data()?.progression as { pushupRegressionCalibration?: unknown } | undefined
    )?.pushupRegressionCalibration;
    const incomingHasConfirmedCal = Boolean(
      sanitizePushupRegressionCalibration(progression.pushupRegressionCalibration)
    );
    const shouldPreserveUntouchedCloudLegacy =
      !incomingHasConfirmedCal &&
      Boolean(parseLegacyUnconfirmedPushupCalibration(existingCloudLegacyCal)) &&
      Boolean(parseLegacyUnconfirmedPushupCalibration(progression.pushupRegressionCalibration));
    const safeProgForUpdate = shouldPreserveUntouchedCloudLegacy
      ? {
          ...safeProg,
          pushupRegressionCalibration: existingCloudLegacyCal,
        }
      : safeProg;

    await updateDoc(ref, {
      progression: safeProgForUpdate,
      todayState: safeToday,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

function createFirestorePersistenceAdapterForLog(
  uid: string,
  logId: string
): WorkoutLogPersistenceAdapter {
  const logRef = doc(db, 'users', uid, 'workoutLogs', logId);
  return {
    getExistingParent: async () => {
      const snap = await getDoc(logRef);
      return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    },
    createAtomicSingleBatch: async (parentPayload, childOps) => {
      const batch = writeBatch(db);
      batch.set(logRef, parentPayload);
      for (const op of childOps) {
        batch.set(
          doc(db, 'users', uid, 'workoutLogs', logId, op.subcollection, op.docId),
          op.payload
        );
      }
      await batch.commit();
    },
    createParentDoc: async parentPayload => {
      await setDoc(logRef, parentPayload);
    },
    finalizeParentComplete: async () => {
      await updateDoc(logRef, {
        detailsStatus: 'complete',
        updatedAt: serverTimestamp(),
      });
    },
    updateParentDoc: async parentPayload => {
      await setDoc(logRef, parentPayload);
    },
    fetchAllExistingChildren: async () => {
      const existing = await fetchAllWorkoutLogDetailSubcollections(uid, logId);
      return {
        performedExercises: { docs: existing.performedExercises.docs, complete: true },
        sets: { docs: existing.sets.docs, complete: true },
        painEvents: { docs: existing.painEvents.docs, complete: true },
      };
    },
    commitChildUpsertBatches: async (batches: ChildDocWriteOp[][]) => {
      for (const chunk of batches) {
        const batch = writeBatch(db);
        for (const op of chunk) {
          batch.set(
            doc(db, 'users', uid, 'workoutLogs', logId, op.subcollection, op.docId),
            op.payload
          );
        }
        await batch.commit();
      }
    },
    commitChildDeleteBatches: async (batches: ChildDocDeleteOp[][]) => {
      for (const chunk of batches) {
        const batch = writeBatch(db);
        for (const op of chunk) {
          batch.delete(
            doc(db, 'users', uid, 'workoutLogs', logId, op.subcollection, op.docId)
          );
        }
        await batch.commit();
      }
    },
    createServerTimestamp: () => serverTimestamp(),
  };
}

async function deleteWorkoutLogDocAndChildrenByDocId(
  uid: string,
  logId: string
): Promise<{ deletedChildCount: number; deletedParent: boolean }> {
  const logRef = doc(db, 'users', uid, 'workoutLogs', logId);
  // Child-first deletion: exhaustively read all 3 child subcollections, then delete children before parent
  const children = await fetchAllWorkoutLogDetailSubcollections(uid, logId);
  const childCount =
    children.painEvents.docs.length +
    children.sets.docs.length +
    children.performedExercises.docs.length;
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
        batch.delete(doc(db, 'users', uid, 'workoutLogs', logId, 'painEvents', target.docId));
      } else if (target.kind === 'set') {
        batch.delete(doc(db, 'users', uid, 'workoutLogs', logId, 'sets', target.docId));
      } else if (target.kind === 'performedExercise') {
        batch.delete(
          doc(db, 'users', uid, 'workoutLogs', logId, 'performedExercises', target.docId)
        );
      } else {
        batch.delete(logRef);
      }
    }
    await batch.commit();
  }

  return { deletedChildCount: childCount, deletedParent: true };
}

async function fetchAllUserWorkoutLogParentSnaps(
  uid: string
): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const logsPath = `users/${uid}/workoutLogs`;
  const logsCol = collection(db, 'users', uid, 'workoutLogs');
  const allLogSnaps = await readAllPagesWithCursor<
    { id: string; data: Record<string, unknown> },
    QueryDocumentSnapshot
  >(
    async (cursor, pageSize) => {
      const q = cursor
        ? query(
            logsCol,
            where('ownerId', '==', uid),
            orderBy(documentId(), 'asc'),
            startAfter(cursor),
            limit(pageSize)
          )
        : query(
            logsCol,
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
      collectionName: logsPath,
    }
  );
  return allLogSnaps.docs;
}

export interface SaveWorkoutLogOptions {
  sourceProvenance?: WorkoutLogSourceProvenance;
  preservedTimestamps?: PreservedMigrationTimestamps;
}

export async function saveWorkoutLogToCloud(
  user: User,
  log: WorkoutLog,
  fallbackProgression?: UserProgression,
  fallbackTodayState?: TodayState,
  options?: SaveWorkoutLogOptions
): Promise<void> {
  if (!user.emailVerified) return;
  const logId = makeSafeLogDocId(log);
  const logPath = `users/${user.uid}/workoutLogs/${logId}`;
  const userRef = doc(db, 'users', user.uid);

  try {
    // Durable deletion markers are authoritative across devices and block stale local re-uploads.
    await assertWorkoutLogNotDeleted(user.uid, log, logId);
    // Master Gate: ensure parent profile document exists before writing subcollection
    const parentSnap = await getDoc(userRef);
    if (!parentSnap.exists() && fallbackProgression && fallbackTodayState) {
      await saveProfileToCloud(user, fallbackProgression, fallbackTodayState);
    }

    const result = await persistWorkoutLogWithAdapter({
      log,
      ownerId: user.uid,
      logId,
      sourceProvenance: options?.sourceProvenance,
      preservedTimestamps: options?.preservedTimestamps,
      adapter: createFirestorePersistenceAdapterForLog(user.uid, logId),
    });

    if (result.outcome === 'deferred_missing_trusted_source') {
      console.warn(
        `Deferred recovery for incomplete WorkoutLog "${logId}" (detailsStatus: 'writing'): ${result.reason}`
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, logPath);
  }
}

export interface WorkoutLogDeletionTombstone {
  id: string;
  identityKey: string;
  dateKey: string;
  workoutId: string;
  sessionId?: string;
}

async function fetchAllWorkoutLogDeletionTombstones(
  uid: string
): Promise<WorkoutLogDeletionTombstone[]> {
  const path = `users/${uid}/workoutLogDeletions`;
  const colRef = collection(db, 'users', uid, 'workoutLogDeletions');
  const result = await readAllPagesWithCursor<
    { id: string; data: Record<string, unknown> },
    QueryDocumentSnapshot
  >(
    async (cursor, pageSize) => {
      const q = cursor
        ? query(colRef, where('ownerId', '==', uid), orderBy(documentId(), 'asc'), startAfter(cursor), limit(pageSize))
        : query(colRef, where('ownerId', '==', uid), orderBy(documentId(), 'asc'), limit(pageSize));
      const snap = await getDocs(q);
      const docs = snap.docs.map(d => ({ id: d.id, data: d.data() as Record<string, unknown> }));
      return { docs, lastCursor: snap.docs.length ? snap.docs[snap.docs.length - 1] : null };
    },
    {
      pageSize: DEFAULT_SESSION_READ_PAGE_SIZE,
      maxPages: DEFAULT_SESSION_READ_MAX_PAGES,
      collectionName: path,
    }
  );

  return result.docs.map(({ id, data }) => {
    if (
      data.ownerId !== uid ||
      typeof data.identityKey !== 'string' ||
      data.identityKey.length < 1 ||
      data.identityKey.length > 256 ||
      typeof data.dateKey !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(data.dateKey) ||
      typeof data.workoutId !== 'string' ||
      data.workoutId.length < 1 ||
      data.workoutId.length > 128 ||
      data.deletedAt === undefined ||
      data.schemaVersion !== 1 ||
      ('sessionId' in data && typeof data.sessionId !== 'string')
    ) {
      throw new Error(`Invalid WorkoutLog deletion tombstone at "${path}/${id}". Refusing sync to prevent resurrection.`);
    }
    const tombstone: WorkoutLogDeletionTombstone = {
      id,
      identityKey: data.identityKey,
      dateKey: data.dateKey,
      workoutId: data.workoutId,
      ...(typeof data.sessionId === 'string' ? { sessionId: data.sessionId } : {}),
    };
    const expectedIdentity = getCanonicalWorkoutLogIdentity(tombstone);
    if (expectedIdentity !== tombstone.identityKey) {
      throw new Error(`WorkoutLog deletion tombstone identity mismatch at "${path}/${id}". Refusing sync.`);
    }
    return tombstone;
  });
}

export function filterWorkoutLogsByDeletionTombstones(
  logs: WorkoutLog[],
  tombstones: WorkoutLogDeletionTombstone[]
): WorkoutLog[] {
  const deletedIdentities = new Set(tombstones.map(item => item.identityKey));
  // Local logs do not retain their original Firestore docId. Filter them only by stable
  // semantic identity; path-level filtering is applied to raw cloud snapshots before hydration.
  return logs.filter(log => !deletedIdentities.has(getCanonicalWorkoutLogIdentity(log)));
}

async function ensureWorkoutLogDeletionTombstone(
  uid: string,
  log: WorkoutLog,
  logId: string
): Promise<void> {
  const tombstoneRef = doc(db, 'users', uid, 'workoutLogDeletions', logId);
  const identityKey = getCanonicalWorkoutLogIdentity(log);
  const existing = await getDoc(tombstoneRef);
  if (existing.exists()) {
    if (existing.data().ownerId !== uid || existing.data().identityKey !== identityKey) {
      throw new Error(`WorkoutLog deletion tombstone identity conflict for "${logId}".`);
    }
    return;
  }

  const payload: Record<string, unknown> = {
    ownerId: uid,
    identityKey,
    dateKey: log.dateKey,
    workoutId: log.workoutId,
    deletedAt: serverTimestamp(),
    schemaVersion: 1,
  };
  if (typeof log.sessionId === 'string') payload.sessionId = log.sessionId;

  try {
    await setDoc(tombstoneRef, payload);
  } catch (error) {
    // A concurrent device may have created the same immutable marker first.
    const raced = await getDoc(tombstoneRef);
    if (!raced.exists() || raced.data().ownerId !== uid || raced.data().identityKey !== identityKey) {
      throw error;
    }
  }
}

async function assertWorkoutLogNotDeleted(uid: string, log: WorkoutLog, logId: string): Promise<void> {
  // The delete path always creates this canonical/current-path marker before deleting the parent.
  // A direct lookup avoids scanning the full permanent ledger for every individual log write.
  const tombstoneSnap = await getDoc(doc(db, 'users', uid, 'workoutLogDeletions', logId));
  if (!tombstoneSnap.exists()) return;
  if (
    tombstoneSnap.data().ownerId !== uid ||
    tombstoneSnap.data().identityKey !== getCanonicalWorkoutLogIdentity(log)
  ) {
    throw new Error(`WorkoutLog deletion tombstone identity conflict for "${logId}".`);
  }
  throw new Error('WorkoutLog is permanently deleted and cannot be uploaded again.');
}

export async function deleteWorkoutLogFromCloud(
  user: User,
  log: WorkoutLog
): Promise<void> {
  if (!user.emailVerified) return;
  const logId = makeSafeLogDocId(log);
  const logPath = `users/${user.uid}/workoutLogs/${logId}`;
  try {
    await deleteWorkoutLogWithAdapter({
      log,
      adapter: {
        getParentDoc: async docId => {
          const snap = await getDoc(doc(db, 'users', user.uid, 'workoutLogs', docId));
          return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        },
        listAllParentDocs: () => fetchAllUserWorkoutLogParentSnaps(user.uid),
        beforeDelete: async matchedDocIds => {
          // Include canonical and previous-format IDs even when no parent currently exists:
          // an offline device may still try to recreate either path after this deletion.
          const tombstoneIds = new Set<string>([
            ...matchedDocIds,
            makeSafeLogDocId(log),
          ]);
          const previousId = makePreviousSessionLogDocId(log);
          if (previousId) tombstoneIds.add(previousId);
          for (const tombstoneId of Array.from(tombstoneIds).sort()) {
            await ensureWorkoutLogDeletionTombstone(user.uid, log, tombstoneId);
          }
        },
        deleteDocAndChildren: docId => deleteWorkoutLogDocAndChildrenByDocId(user.uid, docId),
      },
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, logPath);
  }
}

async function hydrateNormalizedWorkoutLogDocs(
  uid: string,
  logSnapshots: Array<{ id: string; data: Record<string, unknown> }>
): Promise<HydratedWorkoutLogsResult> {
  return hydrateWorkoutLogSnapshotsWithAdapter(logSnapshots, async logId => {
    const sub = await fetchAllWorkoutLogDetailSubcollections(uid, logId);
    return {
      performedExercises: sub.performedExercises.docs,
      sets: sub.sets.docs,
      painEvents: sub.painEvents.docs,
    };
  });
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

  // Never proceed with a partial deletion-ledger read: doing so could resurrect a locally cached log.
  const deletionTombstones = await fetchAllWorkoutLogDeletionTombstones(user.uid);
  const deletedIdentityKeys = new Set(deletionTombstones.map(item => item.identityKey));
  const deletedDocIds = new Set(deletionTombstones.map(item => item.id));
  const protectedLocalLogs = filterWorkoutLogsByDeletionTombstones(localLogs, deletionTombstones);

  const profilePath = `users/${user.uid}`;
  const logsPath = `users/${user.uid}/workoutLogs`;
  const userRef = doc(db, 'users', user.uid);

  let cloudProgression: Partial<UserProgression> | null = null;
  let cloudToday: Partial<TodayState> | null = null;
  let cloudLogs: WorkoutLog[] = [];
  const existingCloudLogIds = new Set<string>();
  let incompleteWritingLogs: IncompleteWritingCloudLogInfo[] = [];
  let incompleteWritingLogKeys = new Set<string>();

  let protectedLocalToday = filterTodayStateElementsByTombstones(
    localToday,
    sanitizeTodayStateDeletionTombstones(localToday.deletionTombstones)
  );
  try {
    const profileSnap: DocumentSnapshot = await getDoc(userRef);
    if (profileSnap.exists()) {
      // Publish offline deletion intent before reading/merging remote child documents.
      await persistTodayStateDeletionTombstones(user.uid, localToday);
      const todayDeletionLedger = await fetchAllTodayStateDeletionTombstones(user.uid);
      protectedLocalToday = attachTodayStateDeletionTombstones(localToday, todayDeletionLedger) as TodayState;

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
        const reassembledToday = reassembleTodayStateFromSubcollections(rootToday, {
          sets: sub.sets.docs.map(d => d.data),
          feedback: sub.feedback.docs.map(d => d.data),
          painEvents: sub.painEvents.docs.map(d => d.data),
        });
        cloudToday = attachTodayStateDeletionTombstones(reassembledToday, todayDeletionLedger);
      } else {
        cloudToday = attachTodayStateDeletionTombstones(rootToday, todayDeletionLedger);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  try {
    const rawCloudLogSnaps = await fetchAllUserWorkoutLogParentSnaps(user.uid);
    const activeRawCloudLogSnaps = rawCloudLogSnaps.filter(snap => {
      if (deletedDocIds.has(snap.id)) return false;
      const identity = getCanonicalWorkoutLogIdentity({
        dateKey: typeof snap.data.dateKey === 'string' ? snap.data.dateKey : '',
        workoutId: typeof snap.data.workoutId === 'string' ? snap.data.workoutId : '',
        sessionId: typeof snap.data.sessionId === 'string' ? snap.data.sessionId : undefined,
      });
      return !deletedIdentityKeys.has(identity);
    });

    // Benchmark 2.0: Safe, idempotent, resumable migration of previous-format sessionId docs
    // (`${dateKey}__${cleanWorkout}__${sessionId}`) -> canonical (`${dateKey}__sid__${sessionId}`).
    // Never deletes an old doc unless the new canonical doc is verified complete (`detailsStatus: 'complete'`).
    const migrationReport = await migratePreviousSessionWorkoutLogsWithAdapter({
      ownerId: user.uid,
      allLogSnapshots: activeRawCloudLogSnaps,
      localLogs: protectedLocalLogs,
      adapter: {
        getParentDoc: async docId => {
          const snap = await getDoc(doc(db, 'users', user.uid, 'workoutLogs', docId));
          return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        },
        fetchAllChildren: async docId => {
          const sub = await fetchAllWorkoutLogDetailSubcollections(user.uid, docId);
          return {
            performedExercises: { docs: sub.performedExercises.docs, complete: true },
            sets: { docs: sub.sets.docs, complete: true },
            painEvents: { docs: sub.painEvents.docs, complete: true },
          };
        },
        persistToDocId: async ({ log, logId, sourceProvenance, preservedTimestamps }) =>
          persistWorkoutLogWithAdapter({
            log,
            ownerId: user.uid,
            logId,
            sourceProvenance,
            preservedTimestamps,
            adapter: createFirestorePersistenceAdapterForLog(user.uid, logId),
          }),
        deleteDocAndChildren: docId => deleteWorkoutLogDocAndChildrenByDocId(user.uid, docId),
      },
    });

    if (migrationReport.failedCount > 0 || migrationReport.deferredCount > 0) {
      console.warn(
        `Session docId migration summary: migrated=${migrationReport.migratedCount}, deduplicated=${migrationReport.deduplicatedCount}, deferred=${migrationReport.deferredCount}, failed=${migrationReport.failedCount}`
      );
    }

    const activeCloudSnaps = migrationReport.finalLogSnapshots;
    activeCloudSnaps.forEach(d => existingCloudLogIds.add(d.id));
    const hydrated = await hydrateNormalizedWorkoutLogDocs(user.uid, activeCloudSnaps);
    cloudLogs = hydrated.completeLogs;
    incompleteWritingLogs = hydrated.incompleteWritingLogs;
    incompleteWritingLogKeys = hydrated.incompleteWritingLogKeys;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, logsPath);
  }

  const merged = mergeCloudAndLocalData(
    localProgression,
    protectedLocalLogs,
    protectedLocalToday,
    cloudProgression,
    cloudLogs,
    cloudToday,
    { incompleteWritingLogKeys }
  );

  // Ensure parent profile exists and active session subcollections are synced first (Master Gate!)
  await saveProfileToCloud(user, merged.progression, merged.todayState);

  const cloudByIdentity = new Map<string, WorkoutLog>();
  for (const cl of cloudLogs) {
    cloudByIdentity.set(getCanonicalWorkoutLogIdentity(cl), cl);
  }

  // Push any merged logs not yet stored in cloud, or strictly newer offline local updates
  for (const log of merged.workoutLogs) {
    const docId = makeSafeLogDocId(log);
    const existingCloudLog = cloudByIdentity.get(getCanonicalWorkoutLogIdentity(log));
    const localMs = getWorkoutLogEffectiveRecencyMs(log);
    const cloudMs = existingCloudLog ? getWorkoutLogEffectiveRecencyMs(existingCloudLog) : null;
    const isStrictlyNewerLocalUpdate =
      existingCloudLog !== undefined &&
      localMs !== null &&
      cloudMs !== null &&
      localMs > cloudMs;

    if (!existingCloudLogIds.has(docId) || isStrictlyNewerLocalUpdate) {
      await saveWorkoutLogToCloud(user, log, merged.progression, merged.todayState, {
        sourceProvenance: 'local_authoritative',
      });
      existingCloudLogIds.add(docId);
    }
  }

  // Phase 5.1.3.1: Safe recovery of cloud logs stuck in `detailsStatus: 'writing'`.
  // Uses ONLY verified complete local logs; defers without destructive ops if none exists.
  const recoveryPlan = planWritingLogRecoveries(protectedLocalLogs, incompleteWritingLogs);
  for (const deferred of recoveryPlan.deferred) {
    console.warn(
      `Recovery deferred for incomplete WorkoutLog "${deferred.docId}" (${deferred.logKey}): ${deferred.reason}`
    );
  }
  for (const item of recoveryPlan.recoverable) {
    await saveWorkoutLogToCloud(user, item.log, merged.progression, merged.todayState, {
      sourceProvenance: 'local_authoritative',
    });
  }

  // Resumable cursor-paginated cleanup of prior-day today* subcollection docs
  try {
    await cleanupStaleTodaySubcollections(user, getZagrebDateString());
  } catch (cleanupErr) {
    console.warn('Stale today* subcollection cleanup deferred to next sync:', cleanupErr);
  }

  return merged;
}

/**
 * Loads ONLY the authenticated Google user's Firestore data without merging any local browser logs.
 * Used when starting on a clean browser or when switching Google accounts so foreign local data
 * is never written into another user's Firestore document/subcollections.
 */
export async function loadCloudOnlyForUser(
  user: User,
  cleanDefaultProgression: UserProgression
): Promise<{
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  todayState: TodayState;
}> {
  const emptyToday: TodayState = {
    dateKey: getZagrebDateString(),
    workoutId: null,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    sessionStartedAt: null,
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: false,
  };

  if (!user.emailVerified) {
    return {
      progression: cleanDefaultProgression,
      workoutLogs: [],
      todayState: emptyToday,
    };
  }

  return syncAllWithCloud(user, cleanDefaultProgression, [], emptyToday);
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

  const handleProfileReadError = (error: unknown) => {
    try {
      handleFirestoreError(error, OperationType.LIST, `${profilePath}/todaySets`);
    } catch {
      // Logged structured error; never emit a partial TodayState.
    }
  };

  const emitProfileState = async (
    progression: Partial<UserProgression>,
    rootToday: Partial<TodayState>,
    currentSeq: number
  ): Promise<void> => {
    const ledger = await fetchAllTodayStateDeletionTombstones(user.uid);
    let hydratedToday: Partial<TodayState> = rootToday;
    if (
      typeof rootToday.dateKey === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(rootToday.dateKey)
    ) {
      const { sessionKey } = resolveSessionIdentity(rootToday.workoutId);
      const sub = await fetchAllActiveTodaySessionSubcollections(
        user.uid,
        rootToday.dateKey,
        sessionKey
      );
      hydratedToday = reassembleTodayStateFromSubcollections(rootToday, {
        sets: sub.sets.docs.map(d => d.data),
        feedback: sub.feedback.docs.map(d => d.data),
        painEvents: sub.painEvents.docs.map(d => d.data),
      }) || rootToday;
    }
    if (!active || currentSeq !== profileSeq) return;
    const filteredToday = attachTodayStateDeletionTombstones(hydratedToday, ledger);
    onProfileUpdate(progression, filteredToday || hydratedToday);
  };

  const unsubProfile = onSnapshot(
    doc(db, 'users', user.uid),
    snapshot => {
      if (!snapshot.exists()) return;
      const currentSeq = ++profileSeq;
      const data = snapshot.data();
      const progression = (data.progression as Partial<UserProgression>) || {};
      const rootToday = (data.todayState as Partial<TodayState>) || {};
      void emitProfileState(progression, rootToday, currentSeq).catch(handleProfileReadError);
    },
    error => {
      try {
        handleFirestoreError(error, OperationType.GET, profilePath);
      } catch {
        // Logged structured error
      }
    }
  );

  // A deletion marker may commit even if a later child batch fails before the profile root
  // is updated. Listen to the ledger independently so stale local elements are filtered.
  const todayDeletionQuery = query(
    collection(db, 'users', user.uid, 'todayStateDeletions'),
    where('ownerId', '==', user.uid)
  );
  const unsubTodayDeletions = onSnapshot(
    todayDeletionQuery,
    () => {
      const currentSeq = ++profileSeq;
      void getDoc(doc(db, 'users', user.uid))
        .then(snapshot => {
          if (!snapshot.exists() || !active || currentSeq !== profileSeq) return;
          const data = snapshot.data();
          const progression = (data.progression as Partial<UserProgression>) || {};
          const rootToday = (data.todayState as Partial<TodayState>) || {};
          return emitProfileState(progression, rootToday, currentSeq);
        })
        .catch(handleProfileReadError);
    },
    handleProfileReadError
  );

  const emitFilteredCloudLogs = async (
    rawDocs: Array<{ id: string; data: Record<string, unknown> }>
  ): Promise<void> => {
    const currentSeq = ++logsSeq;
    const tombstones = await fetchAllWorkoutLogDeletionTombstones(user.uid);
    if (!active || currentSeq !== logsSeq) return;
    const deletedIdentities = new Set(tombstones.map(item => item.identityKey));
    const deletedDocIds = new Set(tombstones.map(item => item.id));
    const activeRawDocs = rawDocs.filter(snap => {
      if (deletedDocIds.has(snap.id)) return false;
      const identity = getCanonicalWorkoutLogIdentity({
        dateKey: typeof snap.data.dateKey === 'string' ? snap.data.dateKey : '',
        workoutId: typeof snap.data.workoutId === 'string' ? snap.data.workoutId : '',
        sessionId: typeof snap.data.sessionId === 'string' ? snap.data.sessionId : undefined,
      });
      return !deletedIdentities.has(identity);
    });
    const hydrated = await hydrateNormalizedWorkoutLogDocs(user.uid, activeRawDocs);
    if (!active || currentSeq !== logsSeq) return;
    const logsForMerge = filterWorkoutLogsByDeletionTombstones([
      ...hydrated.completeLogs,
      ...hydrated.incompleteWritingLogs.map(w => w.incompleteMarkerLog),
    ], tombstones);
    logsForMerge.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    onLogsUpdate(logsForMerge);
  };

  const handleLogReadError = (error: unknown) => {
    try {
      handleFirestoreError(error, OperationType.LIST, logsPath);
    } catch {
      // Logged structured error; never emit an unfiltered/partial history.
    }
  };

  const logsQuery = query(
    collection(db, 'users', user.uid, 'workoutLogs'),
    where('ownerId', '==', user.uid)
  );

  const unsubLogs = onSnapshot(
    logsQuery,
    snapshot => {
      const rawDocs = snapshot.docs.map(docSnap => ({
        id: docSnap.id,
        data: docSnap.data() as Record<string, unknown>,
      }));
      void emitFilteredCloudLogs(rawDocs).catch(handleLogReadError);
    },
    handleLogReadError
  );

  // Listen to the deletion ledger independently: a tombstone must remove a stale local
  // copy even when the deleted WorkoutLog had no cloud parent to trigger logsQuery.
  const deletionsQuery = query(
    collection(db, 'users', user.uid, 'workoutLogDeletions'),
    where('ownerId', '==', user.uid)
  );
  const unsubDeletions = onSnapshot(
    deletionsQuery,
    () => {
      void fetchAllUserWorkoutLogParentSnaps(user.uid)
        .then(rawDocs => emitFilteredCloudLogs(rawDocs))
        .catch(handleLogReadError);
    },
    handleLogReadError
  );

  return () => {
    active = false;
    unsubProfile();
    unsubTodayDeletions();
    unsubLogs();
    unsubDeletions();
  };
}
