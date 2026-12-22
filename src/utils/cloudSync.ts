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
  runTransaction,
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
  ProfileId,
} from '../types/workout';
import {
  ALL_VALID_EQUIPMENT_IDS,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import {
  clearPendingWorkoutLogDeletion,
  TodayState,
} from './storage';
import { getZagrebDateString } from './dateUtils';
import { mergeTodayStatesSafely } from './workoutLogging';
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
function sanitizeIsoVersionMap(raw: unknown, maxEntries = 60, maxKeyLength = 120): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, maxEntries)) {
    if (
      key.length > maxKeyLength ||
      typeof value !== 'string' ||
      value.length < 10 ||
      value.length > 40 ||
      !Number.isFinite(Date.parse(value))
    ) continue;
    result[key] = value;
  }
  return result;
}

function sanitizeNestedIsoVersionMap(
  raw: unknown,
  maxOuter = 60,
  maxInner = 30
): Record<string, Record<string, string>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, Record<string, string>> = {};
  for (const [outerKey, nested] of Object.entries(raw as Record<string, unknown>).slice(0, maxOuter)) {
    const clean = sanitizeIsoVersionMap(nested, maxInner);
    if (outerKey.length <= 120 && Object.keys(clean).length > 0) result[outerKey] = clean;
  }
  return result;
}

function sanitizeExerciseStatusVersionMap(
  raw: unknown
): Record<string, { status: 'completed' | 'skipped' | 'unconfirmed'; updatedAt: string }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, { status: 'completed' | 'skipped' | 'unconfirmed'; updatedAt: string }> = {};
  for (const [exerciseId, value] of Object.entries(raw as Record<string, unknown>).slice(0, 60)) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || exerciseId.length > 120) continue;
    const entry = value as Record<string, unknown>;
    if (
      (entry.status !== 'completed' && entry.status !== 'skipped' && entry.status !== 'unconfirmed') ||
      typeof entry.updatedAt !== 'string' ||
      entry.updatedAt.length < 10 ||
      entry.updatedAt.length > 40 ||
      !Number.isFinite(Date.parse(entry.updatedAt))
    ) continue;
    result[exerciseId] = { status: entry.status, updatedAt: entry.updatedAt };
  }
  return result;
}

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
    ...(typeof ts.updatedAt === 'string' &&
        ts.updatedAt.length >= 10 &&
        ts.updatedAt.length <= 40 &&
        Number.isFinite(Date.parse(ts.updatedAt))
      ? { updatedAt: ts.updatedAt }
      : {}),
    ...(Object.keys(sanitizeExerciseStatusVersionMap(ts.exerciseStatusVersions)).length > 0
      ? { exerciseStatusVersions: sanitizeExerciseStatusVersionMap(ts.exerciseStatusVersions) }
      : {}),
    ...(Object.keys(sanitizeIsoVersionMap(ts.deletionLedger, 1000, 512)).length > 0
      ? { deletionLedger: sanitizeIsoVersionMap(ts.deletionLedger, 1000, 512) }
      : {}),
    ...(Object.keys(sanitizeNestedIsoVersionMap(ts.deletedExerciseSets)).length > 0
      ? { deletedExerciseSets: sanitizeNestedIsoVersionMap(ts.deletedExerciseSets) }
      : {}),
    ...(Object.keys(sanitizeIsoVersionMap(ts.deletedExerciseFeedback)).length > 0
      ? { deletedExerciseFeedback: sanitizeIsoVersionMap(ts.deletedExerciseFeedback) }
      : {}),
    ...(Object.keys(sanitizeIsoVersionMap(ts.exerciseReplacementVersions, 30, 120)).length > 0
      ? { exerciseReplacementVersions: sanitizeIsoVersionMap(ts.exerciseReplacementVersions, 30, 120) }
      : {}),
    ...(Object.keys(sanitizeIsoVersionMap(ts.deletedExerciseReplacements, 30, 120)).length > 0
      ? { deletedExerciseReplacements: sanitizeIsoVersionMap(ts.deletedExerciseReplacements, 30, 120) }
      : {}),
    ...(Object.keys(sanitizeNestedIsoVersionMap(ts.deletedPainEvents, 60, 20)).length > 0
      ? { deletedPainEvents: sanitizeNestedIsoVersionMap(ts.deletedPainEvents, 60, 20) }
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

function shouldWriteTodayStateRecord(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined,
  versionField: 'recordUpdatedAt' | 'feedbackUpdatedAt'
): boolean {
  if (!existing) return true;
  const incomingMs = extractComparableTimestampMs(incoming[versionField]);
  const existingMs = extractComparableTimestampMs(existing[versionField]);

  // A stale or legacy unversioned write must never replace a record that already has
  // a mutation version. If neither side has one, preserve the existing cloud record.
  if (existingMs !== null && (incomingMs === null || incomingMs <= existingMs)) return false;
  if (existingMs === null && incomingMs === null) return false;
  return true;
}

type TodayStateVersionField = 'recordUpdatedAt' | 'feedbackUpdatedAt';

interface TodayStateVersionedUpsertOp {
  ref: ReturnType<typeof doc>;
  payload: Record<string, unknown>;
  versionField: TodayStateVersionField;
  allowReplaceIfDeleted?: (existing: Record<string, unknown>) => boolean;
}

function todayStateDeletionGuardKeys(payload: Record<string, unknown>): string[] {
  const exerciseId = typeof payload.exerciseId === 'string' ? payload.exerciseId : '';
  if (!exerciseId) return ['reset'];
  if (typeof payload.feedbackUpdatedAt === 'string') {
    return ['reset', `feedback::${exerciseId}`];
  }
  if (typeof payload.location === 'string' && typeof payload.intensity === 'number') {
    return ['reset', `pain::${exerciseId}::${todayPainEventDeletionKey(payload)}`];
  }
  if (typeof payload.setNumber === 'number') {
    return ['reset', `set::${exerciseId}::${payload.setNumber}`];
  }
  return ['reset', `feedback::${exerciseId}`];
}

/** Pure guard shared by the transaction and deterministic unit tests. */
export function isTodayStateUpsertBlockedByDeletionLedger(
  payload: Record<string, unknown>,
  ledger: Record<string, string>
): boolean {
  const versionField = typeof payload.feedbackUpdatedAt === 'string'
    ? 'feedbackUpdatedAt'
    : 'recordUpdatedAt';
  const incomingVersion = extractComparableTimestampMs(payload[versionField]) ?? 0;
  if (incomingVersion <= 0) return false;
  return todayStateDeletionGuardKeys(payload).some(key => {
    const deletedMs = extractComparableTimestampMs(ledger[key]) ?? 0;
    return deletedMs > 0 && deletedMs >= incomingVersion;
  });
}

function todayStateDeletionHeadRef(uid: string, dateKey: string, deletionKey: string) {
  const id = sha256Hex128(`${dateKey}|${deletionKey}`);
  return doc(db, 'users', uid, 'todayStateDeletionHeads', dateKey, 'items', id);
}

async function commitVersionAwareTodayStateUpserts(
  ops: TodayStateVersionedUpsertOp[]
): Promise<void> {
  for (let offset = 0; offset < ops.length; offset += MAX_FIRESTORE_BATCH_OPS) {
    const chunk = ops.slice(offset, offset + MAX_FIRESTORE_BATCH_OPS);
    if (chunk.length === 0) continue;
    const firstPayload = chunk[0].payload;
    const ownerId = typeof firstPayload.ownerId === 'string' ? firstPayload.ownerId : '';
    const dateKey = typeof firstPayload.dateKey === 'string' ? firstPayload.dateKey : '';
    if (!ownerId || !dateKey || chunk.some(op =>
      op.payload.ownerId !== ownerId || op.payload.dateKey !== dateKey
    )) {
      throw new Error('TodayState upsert transaction requires one ownerId/dateKey per chunk.');
    }

    await runTransaction(db, async transaction => {
      // Read exact deterministic deletion-head documents inside this transaction. Unlike a
      // preflight ledger fetch, these document reads participate in Firestore conflict detection.
      const guardKeys = Array.from(new Set([
        'reset',
        ...chunk.flatMap(op => todayStateDeletionGuardKeys(op.payload)),
      ]));
      const guardRefs = guardKeys.map(key => todayStateDeletionHeadRef(ownerId, dateKey, key));
      const guardSnapshots = await Promise.all(guardRefs.map(ref => transaction.get(ref)));
      const ledger: Record<string, string> = {};
      guardSnapshots.forEach((snapshot, index) => {
        if (!snapshot.exists()) return;
        const data = snapshot.data();
        if (typeof data.deletedAt === 'string') ledger[guardKeys[index]] = data.deletedAt;
      });

      const snapshots = await Promise.all(chunk.map(op => transaction.get(op.ref)));
      for (let index = 0; index < chunk.length; index += 1) {
        const op = chunk[index];
        const snapshot = snapshots[index];
        const existing = snapshot.exists()
          ? (snapshot.data() as Record<string, unknown>)
          : undefined;
        if (isTodayStateUpsertBlockedByDeletionLedger(op.payload, ledger)) continue;
        if (
          !shouldWriteTodayStateRecord(op.payload, existing, op.versionField) &&
          !(existing && op.allowReplaceIfDeleted?.(existing))
        ) continue;
        transaction.set(op.ref, {
          ...op.payload,
          ...(existing?.createdAt !== undefined ? { createdAt: existing.createdAt } : {}),
        });
      }
    });
  }
}
interface TodayStateConditionalDeleteOp {
  ref: ReturnType<typeof doc>;
  shouldDelete: (current: Record<string, unknown>) => boolean;
}

async function commitConditionalTodayStateDeletes(
  ops: TodayStateConditionalDeleteOp[]
): Promise<void> {
  for (let offset = 0; offset < ops.length; offset += MAX_FIRESTORE_BATCH_OPS) {
    const chunk = ops.slice(offset, offset + MAX_FIRESTORE_BATCH_OPS);
    await runTransaction(db, async transaction => {
      const snapshots = await Promise.all(chunk.map(op => transaction.get(op.ref)));
      for (let index = 0; index < chunk.length; index += 1) {
        const snapshot = snapshots[index];
        if (!snapshot.exists()) continue;
        const current = snapshot.data() as Record<string, unknown>;
        if (chunk[index].shouldDelete(current)) transaction.delete(chunk[index].ref);
      }
    });
  }
}

function todayPainEventDeletionKey(raw: Record<string, unknown>): string {
  const location = typeof raw.location === 'string' ? raw.location : '';
  const side = typeof raw.side === 'string' ? raw.side : '';
  const intensity = typeof raw.intensity === 'number' ? raw.intensity : '';
  const onset = typeof raw.onset === 'string' ? raw.onset : '';
  const setNumber = typeof raw.setNumber === 'number' ? raw.setNumber : '';
  const note = typeof raw.note === 'string' ? raw.note : '';
  return `${location}|${side}|${intensity}|${onset}|${setNumber}|${note}`;
}

export function shouldReplaceTodayPainEventSlot(
  existing: Record<string, unknown>,
  deletedPainEvents: Record<string, Record<string, string>>,
  globalResetAt?: string | null
): boolean {
  const exerciseId = typeof existing.exerciseId === 'string' ? existing.exerciseId : '';
  if (!exerciseId) return false;
  const eventKey = todayPainEventDeletionKey(existing);
  const specificDeletedAt = deletedPainEvents[exerciseId]?.[eventKey];
  const specificMs = extractComparableTimestampMs(specificDeletedAt) ?? 0;
  const resetMs = extractComparableTimestampMs(globalResetAt) ?? 0;
  const currentVersionMs = extractComparableTimestampMs(existing.recordUpdatedAt) ?? 0;
  return Math.max(specificMs, resetMs) > 0 &&
    Math.max(specificMs, resetMs) >= currentVersionMs;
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
  const displayName = (user.displayName || 'Joža').slice(0, 80);

  try {
    let snap = await getDoc(ref);

    if (!snap.exists()) {
      const safeToday = sanitizeTodayStateForFirestore(todayState);
      const bundle = buildNormalizedTodayStateBundle(todayState, user.uid);
      // Two devices can both observe a missing profile. Claim creation transactionally so
      // only one performs first-write initialization; the loser re-enters normal reconciliation.
      const created = await runTransaction(db, async transaction => {
        const current = await transaction.get(ref);
        if (current.exists()) return false;
        transaction.set(ref, {
          ownerId: user.uid,
          displayName,
          progression: safeProg,
          todayState: safeToday,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return true;
      });

      if (created) {
        await persistTodayStateDeletionLedger(
          user.uid,
          safeToday.dateKey as string,
          todayState.deletionLedger || {}
        );

        const initialOps: TodayStateVersionedUpsertOp[] = [
          ...bundle.sets.map(item => ({
            ref: doc(db, 'users', user.uid, 'todaySets', item.docId),
            payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
            versionField: 'recordUpdatedAt' as const,
          })),
          ...bundle.feedback.map(item => ({
            ref: doc(db, 'users', user.uid, 'todayExerciseFeedback', item.docId),
            payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
            versionField: 'feedbackUpdatedAt' as const,
          })),
          ...bundle.painEvents.map(item => ({
            ref: doc(db, 'users', user.uid, 'todayPainEvents', item.docId),
            payload: { ...item.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
            versionField: 'recordUpdatedAt' as const,
          })),
        ];
        await commitVersionAwareTodayStateUpserts(initialOps);
        return;
      }

      snap = await getDoc(ref);
      if (!snap.exists()) {
        throw new Error('Cloud profile creation race did not produce a readable profile.');
      }
    }

    // Read the cloud deletion ledger and the currently active cloud session before writing anything.
    // Profile saves are also triggered by unrelated progression changes, so incoming TodayState may
    // be stale. Merge first to prevent an old device from overwriting or diff-deleting newer cloud data.
    const existingRootToday =
      (snap.data()?.todayState as Partial<TodayState> | undefined) || undefined;
    const cloudDeletionLedger = await loadTodayStateDeletionLedger(user.uid, todayState.dateKey);
    const cloudProgression =
      (snap.data()?.progression as Partial<UserProgression> | undefined) || undefined;
    const cloudProgressionIsNewer = preferRemoteSyncState(progression, cloudProgression, false);
    let remoteSessionKey: string | null = null;
    let remoteSub: Awaited<ReturnType<typeof fetchAllActiveTodaySessionSubcollections>> | null = null;
    if (existingRootToday?.dateKey === todayState.dateKey) {
      remoteSessionKey = resolveSessionIdentity(existingRootToday.workoutId).sessionKey;
      remoteSub = await fetchAllActiveTodaySessionSubcollections(
        user.uid,
        todayState.dateKey,
        remoteSessionKey
      );
    }
    const mergedToday = mergeTodayStateForCloudWrite(
      todayState,
      existingRootToday,
      remoteSub
        ? {
            sets: remoteSub.sets.docs.map(d => d.data),
            feedback: remoteSub.feedback.docs.map(d => d.data),
            painEvents: remoteSub.painEvents.docs.map(d => d.data),
          }
        : null,
      cloudDeletionLedger,
      cloudProgressionIsNewer
    );
    const safeToday = sanitizeTodayStateForFirestore(mergedToday);
    const bundle = buildNormalizedTodayStateBundle(mergedToday, user.uid);

    // Persist the complete merged deletion ledger before any normalized child writes.
    await persistTodayStateDeletionLedger(
      user.uid,
      safeToday.dateKey as string,
      mergedToday.deletionLedger || {}
    );

    // Exhaustively read the destination session before diff-delete. Reuse the remote read
    // when it is already the active destination; otherwise fetch the destination independently.
    const existingSub =
      remoteSub && remoteSessionKey === bundle.sessionKey
        ? remoteSub
        : await fetchAllActiveTodaySessionSubcollections(
            user.uid,
            bundle.dateKey,
            bundle.sessionKey
          );

    const existingSetMap = new Map(existingSub.sets.docs.map(d => [d.id, d.data]));
    const existingFeedbackMap = new Map(existingSub.feedback.docs.map(d => [d.id, d.data]));
    const existingPainMap = new Map(existingSub.painEvents.docs.map(d => [d.id, d.data]));

    // The latest date-wide reset marker also permits safe reuse of an index-based pain-event
    // slot when its previous occupant has already been tombstoned.
    const globalResetAt = Object.entries(mergedToday.deletionLedger || {})
      .filter(([key]) => key.startsWith('reset::'))
      .map(([, value]) => value)
      .reduce<string | null>(
        (latest, value) =>
          !latest || (extractComparableTimestampMs(value) ?? 0) > (extractComparableTimestampMs(latest) ?? 0)
            ? value
            : latest,
        null
      );

    // Step 2: Write-first upsert of normalized subcollection documents
    const upsertOps: TodayStateVersionedUpsertOp[] = [
      ...bundle.sets.flatMap(item => {
        const prev = existingSetMap.get(item.docId);
        if (!shouldWriteTodayStateRecord(item.data as unknown as Record<string, unknown>, prev, 'recordUpdatedAt')) {
          return [];
        }
        return [{
          ref: doc(db, 'users', user.uid, 'todaySets', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          versionField: 'recordUpdatedAt' as const,
        }];
      }),
      ...bundle.feedback.flatMap(item => {
        const prev = existingFeedbackMap.get(item.docId);
        if (!shouldWriteTodayStateRecord(item.data as unknown as Record<string, unknown>, prev, 'feedbackUpdatedAt')) {
          return [];
        }
        return [{
          ref: doc(db, 'users', user.uid, 'todayExerciseFeedback', item.docId),
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          versionField: 'feedbackUpdatedAt' as const,
        }];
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
          versionField: 'recordUpdatedAt' as const,
          allowReplaceIfDeleted: (current: Record<string, unknown>) =>
            shouldReplaceTodayPainEventSlot(
              current,
              mergedToday.deletedPainEvents || {},
              globalResetAt
            ),
        };
      }),
    ];
    await commitVersionAwareTodayStateUpserts(upsertOps);

    // Step 3: Publish the new TodayState deletion/version metadata before destructive child diff-deletes.
    // If this root update fails, the function aborts before deleting any child documents.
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

    const transactionResult = await runTransaction(db, async transaction => {
      const latestProfile = await transaction.get(ref);
      if (!latestProfile.exists()) {
        throw new Error('Cloud profile disappeared during TodayState reconciliation.');
      }
      const latestData = latestProfile.data();
      const latestProgression =
        (latestData.progression as Partial<UserProgression> | undefined) || undefined;
      const cloudProgressionIsNewerNow = preferRemoteSyncState(
        progression,
        latestProgression,
        false
      );
      const mergedProgressionForWrite = cloudProgressionIsNewerNow
        ? { ...safeProgForUpdate, ...(latestProgression || {}) }
        : { ...(latestProgression || {}), ...safeProgForUpdate };
      const safeMergedProgression = sanitizeProgressionForFirestore(
        mergedProgressionForWrite as UserProgression
      );
      const latestLegacyCalibration = latestProgression?.pushupRegressionCalibration;
      if (
        !incomingHasConfirmedCal &&
        parseLegacyUnconfirmedPushupCalibration(latestLegacyCalibration)
      ) {
        safeMergedProgression.pushupRegressionCalibration = latestLegacyCalibration;
      }

      const latestRootToday =
        (latestData.todayState as Partial<TodayState> | undefined) || undefined;
      const cloudTodayIsNewerNow = preferRemoteSyncState(
        mergedToday,
        latestRootToday,
        cloudProgressionIsNewerNow
      );
      const transactionToday = mergeTodayStatesSafely(
        mergedToday,
        latestRootToday || null,
        bundle.dateKey,
        cloudTodayIsNewerNow
      );
      transaction.update(ref, {
        progression: safeMergedProgression,
        todayState: sanitizeTodayStateForFirestore(transactionToday),
        updatedAt: serverTimestamp(),
      });
      return { previousRootToday: latestRootToday };
    });
    const rootTodayAtWrite = transactionResult.previousRootToday;

    // Step 4: Targeted diff-delete ONLY within active (ownerId, dateKey, sessionKey),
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

    const conditionalDeleteOps: TodayStateConditionalDeleteOp[] = [];
    const globalResetAtMs = extractComparableTimestampMs(globalResetAt);

    for (const id of deleteSetIds) {
      const existing = existingSetMap.get(id);
      if (!existing) continue;
      const exerciseId = typeof existing.exerciseId === 'string' ? existing.exerciseId : '';
      const setNumber = typeof existing.setNumber === 'number' ? String(existing.setNumber) : '';
      const deletedAt = mergedToday.deletedExerciseSets?.[exerciseId]?.[setNumber];
      const deletedAtMs = Math.max(
        extractComparableTimestampMs(deletedAt) ?? 0,
        globalResetAtMs ?? 0
      );
      if (!exerciseId || !setNumber || (!deletedAt && globalResetAtMs === null)) continue;
      conditionalDeleteOps.push({
        ref: doc(db, 'users', user.uid, 'todaySets', id),
        shouldDelete: current =>
          (extractComparableTimestampMs(current.recordUpdatedAt) ?? 0) <= deletedAtMs,
      });
    }

    for (const id of deleteFeedbackIds) {
      const existing = existingFeedbackMap.get(id);
      if (!existing) continue;
      const exerciseId = typeof existing.exerciseId === 'string' ? existing.exerciseId : '';
      const deletedAt = mergedToday.deletedExerciseFeedback?.[exerciseId];
      const deletedAtMs = Math.max(
        extractComparableTimestampMs(deletedAt) ?? 0,
        globalResetAtMs ?? 0
      );
      if (!exerciseId || (!deletedAt && globalResetAtMs === null)) continue;
      conditionalDeleteOps.push({
        ref: doc(db, 'users', user.uid, 'todayExerciseFeedback', id),
        shouldDelete: current =>
          (extractComparableTimestampMs(current.feedbackUpdatedAt) ?? 0) <= deletedAtMs,
      });
    }

    const incomingPainVersions = new Map<string, number>();
    for (const item of bundle.painEvents) {
      const raw = item.data as unknown as Record<string, unknown>;
      const key = `${String(raw.exerciseId || '')}::${todayPainEventDeletionKey(raw)}`;
      const versionMs = extractComparableTimestampMs(raw.recordUpdatedAt) ?? 0;
      incomingPainVersions.set(key, Math.max(incomingPainVersions.get(key) ?? 0, versionMs));
    }
    for (const id of deletePainIds) {
      const existing = existingPainMap.get(id);
      if (!existing) continue;
      const exerciseId = typeof existing.exerciseId === 'string' ? existing.exerciseId : '';
      const eventKey = todayPainEventDeletionKey(existing);
      const identity = `${exerciseId}::${eventKey}`;
      const deletedAt = mergedToday.deletedPainEvents?.[exerciseId]?.[eventKey];
      const deletedAtMs = Math.max(
        extractComparableTimestampMs(deletedAt) ?? 0,
        globalResetAtMs ?? 0
      );
      const incomingVersionMs = incomingPainVersions.get(identity);
      if (!deletedAt && globalResetAtMs === null && incomingVersionMs === undefined) continue;
      conditionalDeleteOps.push({
        ref: doc(db, 'users', user.uid, 'todayPainEvents', id),
        shouldDelete: current => {
          // Pain-event content can change while its index-based document ID stays the same.
          // Re-check identity inside the transaction so a concurrent different event is never deleted.
          if (
            current.exerciseId !== exerciseId ||
            todayPainEventDeletionKey(current) !== eventKey
          ) {
            return false;
          }
          const currentVersionMs = extractComparableTimestampMs(current.recordUpdatedAt) ?? 0;
          if (incomingVersionMs !== undefined && currentVersionMs <= incomingVersionMs) return true;
          return deletedAtMs !== null && currentVersionMs <= deletedAtMs;
        },
      });
    }

    // Re-check each candidate in a transaction. A concurrent device may have recreated or
    // updated an element after our paginated read; never delete a version newer than its marker.
    await commitConditionalTodayStateDeletes(conditionalDeleteOps);

    // Step 5: Safe handoff cleanup if today's session transitioned from unassigned ('__unassigned__')
    // to a concrete workoutId (bound docs are already safely committed in Step 2).
    if (
      rootTodayAtWrite?.dateKey === bundle.dateKey &&
      normalizeWorkoutId(rootTodayAtWrite.workoutId) === null &&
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

interface TodayStateDeletionDocSnapshot {
  id: string;
  data: Record<string, unknown>;
}

async function fetchAllTodayStateDeletionDocs(
  uid: string,
  dateKey: string
): Promise<TodayStateDeletionDocSnapshot[]> {
  const collectionRef = collection(db, 'users', uid, 'todayStateDeletions', dateKey, 'items');
  const result = await readAllPagesWithCursor<
    TodayStateDeletionDocSnapshot,
    QueryDocumentSnapshot
  >(
    async (cursor, pageSize) => {
      const q = cursor
        ? query(
            collectionRef,
            where('ownerId', '==', uid),
            where('dateKey', '==', dateKey),
            orderBy(documentId(), 'asc'),
            startAfter(cursor),
            limit(pageSize)
          )
        : query(
            collectionRef,
            where('ownerId', '==', uid),
            where('dateKey', '==', dateKey),
            orderBy(documentId(), 'asc'),
            limit(pageSize)
          );
      const snap = await getDocs(q);
      const docs = snap.docs.map(d => ({
        id: d.id,
        data: d.data() as Record<string, unknown>,
      }));
      return {
        docs,
        lastCursor: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
      };
    },
    {
      pageSize: DEFAULT_SESSION_READ_PAGE_SIZE,
      maxPages: DEFAULT_SESSION_READ_MAX_PAGES,
      collectionName: `users/${uid}/todayStateDeletions/${dateKey}/items`,
    }
  );
  return result.docs;
}

function mergeDeletionLedgerEntries(
  local: Record<string, string> | undefined,
  remote: Record<string, string> | undefined
): Record<string, string> {
  const merged: Record<string, string> = { ...(local || {}) };
  for (const [key, remoteAt] of Object.entries(remote || {})) {
    const localAt = merged[key];
    if (!localAt || Date.parse(remoteAt) > Date.parse(localAt)) merged[key] = remoteAt;
  }
  return merged;
}

export function mergeTodayStateForCloudWrite(
  localToday: TodayState,
  remoteRootToday: Partial<TodayState> | null | undefined,
  remoteSubcollections: {
    sets: Array<Record<string, unknown>>;
    feedback: Array<Record<string, unknown>>;
    painEvents: Array<Record<string, unknown>>;
  } | null,
  cloudDeletionLedger: Record<string, string>,
  preferRemoteOnLegacyConflict = false
): TodayState {
  const localWithLedger: TodayState = {
    ...localToday,
    deletionLedger: mergeDeletionLedgerEntries(localToday.deletionLedger, cloudDeletionLedger),
  };
  if (
    !remoteRootToday ||
    remoteRootToday.dateKey !== localToday.dateKey ||
    !remoteSubcollections
  ) {
    // Even without a matching cloud root, apply any durable deletion markers already stored
    // for this date to the local elements before publishing them.
    return mergeTodayStatesSafely(
      localWithLedger,
      localWithLedger,
      localToday.dateKey,
      preferRemoteOnLegacyConflict
    );
  }

  const reassembledRemote = reassembleTodayStateFromSubcollections(
    remoteRootToday,
    remoteSubcollections
  );
  if (!reassembledRemote) return localWithLedger;

  const remoteWithLedger: Partial<TodayState> = {
    ...reassembledRemote,
    deletionLedger: mergeDeletionLedgerEntries(
      reassembledRemote.deletionLedger,
      cloudDeletionLedger
    ),
  };
  const preferRemote = preferRemoteSyncState(
    localWithLedger,
    remoteWithLedger,
    preferRemoteOnLegacyConflict
  );
  return mergeTodayStatesSafely(
    localWithLedger,
    remoteWithLedger,
    localToday.dateKey,
    preferRemote
  );
}

async function loadTodayStateDeletionLedger(
  uid: string,
  dateKey: string
): Promise<Record<string, string>> {
  const docs = await fetchAllTodayStateDeletionDocs(uid, dateKey);
  const ledger: Record<string, string> = {};
  for (const snapshot of docs) {
    const key = snapshot.data.deletionKey;
    const deletedAt = snapshot.data.deletedAt;
    if (typeof key !== 'string' || typeof deletedAt !== 'string' || !Number.isFinite(Date.parse(deletedAt))) {
      continue;
    }
    const previous = ledger[key];
    if (!previous || Date.parse(deletedAt) > Date.parse(previous)) ledger[key] = deletedAt;
  }
  return ledger;
}

async function persistTodayStateDeletionLedger(
  uid: string,
  dateKey: string,
  ledger: Record<string, string>
): Promise<void> {
  const entries = Object.entries(ledger);
  if (entries.length === 0) return;
  const existingDocs = await fetchAllTodayStateDeletionDocs(uid, dateKey);
  const existingIds = new Set(existingDocs.map(item => item.id));
  const pending = entries
    .filter(([key, deletedAt]) => typeof key === 'string' && typeof deletedAt === 'string' && Number.isFinite(Date.parse(deletedAt)))
    .map(([deletionKey, deletedAt]) => ({
      id: sha256Hex128(`${dateKey}|${deletionKey}|${deletedAt}`),
      payload: {
        ownerId: uid,
        dateKey,
        deletionKey,
        deletedAt,
        createdAt: serverTimestamp(),
      },
    }))
    .filter(item => !existingIds.has(item.id));

  for (let offset = 0; offset < pending.length; offset += 450) {
    const chunk = pending.slice(offset, offset + 450);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.set(
        doc(db, 'users', uid, 'todayStateDeletions', dateKey, 'items', item.id),
        item.payload
      );
    }
    try {
      await batch.commit();
    } catch (error) {
      // Concurrent devices may create the same deterministic immutable marker.
      const refreshed = await fetchAllTodayStateDeletionDocs(uid, dateKey);
      const refreshedIds = new Set(refreshed.map(item => item.id));
      if (chunk.some(item => !refreshedIds.has(item.id))) throw error;
    }
  }

  // Maintain one monotonic, deterministic head per logical deletion key. Upsert transactions
  // read these exact documents, so a deletion committed after a device's preflight fetch still
  // conflicts with and invalidates that device's stale child write.
  const latestByKey = new Map<string, string>();
  for (const [fullKey, deletedAt] of entries) {
    const separator = fullKey.lastIndexOf('::');
    if (separator <= 0) continue;
    const deletionKey = fullKey.slice(0, separator);
    const previous = latestByKey.get(deletionKey);
    if (!previous || Date.parse(deletedAt) > Date.parse(previous)) {
      latestByKey.set(deletionKey, deletedAt);
    }
  }
  const headEntries = Array.from(latestByKey.entries());
  for (let offset = 0; offset < headEntries.length; offset += 200) {
    const chunk = headEntries.slice(offset, offset + 200);
    await runTransaction(db, async transaction => {
      const refs = chunk.map(([key]) => todayStateDeletionHeadRef(uid, dateKey, key));
      const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
      chunk.forEach(([deletionKey, deletedAt], index) => {
        const snapshot = snapshots[index];
        const existingAt = snapshot.exists() && typeof snapshot.data().deletedAt === 'string'
          ? snapshot.data().deletedAt as string
          : null;
        if (existingAt && Date.parse(existingAt) >= Date.parse(deletedAt)) return;
        transaction.set(refs[index], {
          ownerId: uid,
          dateKey,
          deletionKey,
          deletedAt,
          updatedAt: serverTimestamp(),
        });
      });
    });
  }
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
  localToday: TodayState,
  localDeletionOutbox?: { profileId: ProfileId; pendingLogs: WorkoutLog[] }
): Promise<{
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  todayState: TodayState;
}> {
  if (!user.emailVerified) {
    return { progression: localProgression, workoutLogs: localLogs, todayState: localToday };
  }

  // Drain the local deletion outbox before reading/merging cloud history. This is required
  // for offline moves: the old identity must be tombstoned before a stale cloud copy is merged.
  for (const pendingLog of localDeletionOutbox?.pendingLogs || []) {
    await deleteWorkoutLogFromCloud(user, pendingLog);
    if (localDeletionOutbox?.profileId) {
      clearPendingWorkoutLogDeletion(pendingLog, user.uid, localDeletionOutbox.profileId);
    }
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
  let profileExists = false;
  let localTodayForMerge: TodayState = localToday;
  let cloudLogs: WorkoutLog[] = [];
  const existingCloudLogIds = new Set<string>();
  let incompleteWritingLogs: IncompleteWritingCloudLogInfo[] = [];
  let incompleteWritingLogKeys = new Set<string>();

  try {
    const profileSnap: DocumentSnapshot = await getDoc(userRef);
    if (profileSnap.exists()) {
      profileExists = true;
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

  if (profileExists) {
    try {
      const localDeletionLedger = await loadTodayStateDeletionLedger(user.uid, localToday.dateKey);
      localTodayForMerge = {
        ...localToday,
        deletionLedger: mergeDeletionLedgerEntries(localToday.deletionLedger, localDeletionLedger),
      };

      if (cloudToday && typeof cloudToday.dateKey === 'string') {
        const cloudDeletionLedger =
          cloudToday.dateKey === localToday.dateKey
            ? localDeletionLedger
            : await loadTodayStateDeletionLedger(user.uid, cloudToday.dateKey);
        cloudToday = {
          ...cloudToday,
          deletionLedger: mergeDeletionLedgerEntries(
            cloudToday.deletionLedger as Record<string, string> | undefined,
            cloudDeletionLedger
          ),
        };
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `${profilePath}/todayStateDeletions`);
      throw error;
    }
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
    localTodayForMerge,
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
  onLogsUpdate: (logs: WorkoutLog[]) => void,
  getPendingLocalDeletionLogs?: () => WorkoutLog[]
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
        void Promise.all([
          fetchAllActiveTodaySessionSubcollections(user.uid, rootToday.dateKey, sessionKey),
          loadTodayStateDeletionLedger(user.uid, rootToday.dateKey),
        ])
          .then(([sub, deletionLedger]) => {
            if (!active || currentSeq !== profileSeq) return;
            const hydratedToday =
              reassembleTodayStateFromSubcollections(rootToday, {
                sets: sub.sets.docs.map(d => d.data),
                feedback: sub.feedback.docs.map(d => d.data),
                painEvents: sub.painEvents.docs.map(d => d.data),
              }) || rootToday;
            onProfileUpdate(progression, {
              ...hydratedToday,
              deletionLedger: mergeDeletionLedgerEntries(
                hydratedToday.deletionLedger,
                deletionLedger
              ),
            });
          })
          .catch(error => {
            // Operational Rule #1: Never overwrite local TodayState without complete children and deletion markers.
            try {
              handleFirestoreError(error, OperationType.LIST, `${profilePath}/todayStateDeletions`);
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

  const emitFilteredCloudLogs = async (
    rawDocs: Array<{ id: string; data: Record<string, unknown> }>
  ): Promise<void> => {
    const currentSeq = ++logsSeq;
    const tombstones = await fetchAllWorkoutLogDeletionTombstones(user.uid);
    if (!active || currentSeq !== logsSeq) return;
    const deletedIdentities = new Set(tombstones.map(item => item.identityKey));
    const pendingLocalIdentities = new Set(
      (getPendingLocalDeletionLogs?.() || []).map(log => getCanonicalWorkoutLogIdentity(log))
    );
    const deletedDocIds = new Set(tombstones.map(item => item.id));
    const activeRawDocs = rawDocs.filter(snap => {
      if (deletedDocIds.has(snap.id)) return false;
      const identity = getCanonicalWorkoutLogIdentity({
        dateKey: typeof snap.data.dateKey === 'string' ? snap.data.dateKey : '',
        workoutId: typeof snap.data.workoutId === 'string' ? snap.data.workoutId : '',
        sessionId: typeof snap.data.sessionId === 'string' ? snap.data.sessionId : undefined,
      });
      return !deletedIdentities.has(identity) && !pendingLocalIdentities.has(identity);
    });
    const hydrated = await hydrateNormalizedWorkoutLogDocs(user.uid, activeRawDocs);
    if (!active || currentSeq !== logsSeq) return;
    const pendingIdentitiesAtEmit = new Set(
      (getPendingLocalDeletionLogs?.() || []).map(item => getCanonicalWorkoutLogIdentity(item))
    );
    const logsForMerge = filterWorkoutLogsByDeletionTombstones([
      ...hydrated.completeLogs,
      ...hydrated.incompleteWritingLogs.map(w => w.incompleteMarkerLog),
    ], tombstones).filter(
      log => !pendingIdentitiesAtEmit.has(getCanonicalWorkoutLogIdentity(log))
    );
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
    unsubLogs();
    unsubDeletions();
  };
}
