import {
  UserProgression,
  WorkoutLog,
  Badge,
  ExerciseItem,
  ExerciseExecutionFeedback,
  DailyWorkout,
  PerformedSetRecord,
  ExerciseStatusVersion,
  WorkoutType,
  ProfileId,
} from '../types/workout';
import { INITIAL_BADGES } from '../data/badges';
import { DEFAULT_USER_EQUIPMENT, normalizeUserEquipmentInventory } from '../data/exerciseCatalog';
import { getZagrebDateString } from './dateUtils';
import { mergeTodayStatesSafely } from './workoutLogging';
import {
  getCanonicalWorkoutLogIdentity,
  resolveAnyStoredWorkoutSessionId,
  sanitizeExerciseFeedbackMap,
  sanitizeExerciseSetsMap,
  sanitizeWorkoutLogForImport,
} from './workoutLogSanitizer';
import { getWorkoutLogEffectiveRecencyMs, getWorkoutLogKey } from './normalizedFirestoreCodec';
import {
  applyXpReconciliation,
  isXpMigrationInitialized,
  mergePersistedChallengeLedgerEntries,
  resolveMergedXpMigrationState,
} from './xpEngine';
import {
  mergePushupRegressionCalibrations,
  preserveStoredOrLegacyPushupCalibration,
  sanitizeBenchmarkHistory,
  sortBenchmarkHistory,
} from './benchmarkProgression';
import {
  authenticatedFetch,
  clearInMemoryProfileTokens,
  getInMemoryProfileToken,
  setInMemoryProfileToken,
} from './authClient';

const LEGACY_KEYS = {
  PROGRESSION: 'ossdaily_progression_v1',
  LOGS: 'ossdaily_logs_v1',
  DAY_EXERCISES_STATE: 'ossdaily_today_exercises_v1',
  SEED_FLAG: 'tatafit_seed_v10_fixed_dates',
};

const ACTIVE_PROFILE_KEY = 'tatafit_active_profile_v1';
const rememberedTokenKey = (profileId: ProfileId) => `tatafit_remember_token_${profileId}`;
const sessionTokenKey = (profileId: ProfileId) => `tatafit_session_token_${profileId}`;

const getProfileKeys = (profileId: ProfileId) => ({
  PROGRESSION: `tatafit_${profileId}_progression_v1`,
  LOGS: `tatafit_${profileId}_logs_v1`,
  DAY_EXERCISES_STATE: `tatafit_${profileId}_today_v1`,
  SEED_FLAG: `tatafit_${profileId}_seed_v1`,
  LOGS_QUARANTINE: `tatafit_${profileId}_logs_quarantine_v1`,
  NOV13_BACK_MIGRATION: `tatafit_${profileId}_back_2026_11_13_v1`,
});

interface BackupStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const getBackupImportJournalKey = (profileId: ProfileId) =>
  `tatafit_${profileId}_backup_import_journal_v1`;

export function recoverPendingBackupImport(
  profileId: ProfileId = 'joza',
  storage: BackupStorageLike = localStorage
): boolean {
  const journalKey = getBackupImportJournalKey(profileId);
  let rawJournal: string | null;
  try {
    rawJournal = storage.getItem(journalKey);
  } catch {
    return false;
  }
  if (rawJournal === null) return true;

  try {
    const journal: unknown = JSON.parse(rawJournal);
    const keys = getProfileKeys(profileId);
    const expectedKeys = [keys.PROGRESSION, keys.LOGS, keys.DAY_EXERCISES_STATE];
    if (
      !isPlainBackupRecord(journal) ||
      journal.version !== 1 ||
      !Array.isArray(journal.targetKeys) ||
      journal.targetKeys.length !== expectedKeys.length ||
      !journal.targetKeys.every((key, index) => key === expectedKeys[index]) ||
      !Array.isArray(journal.previousValues) ||
      journal.previousValues.length !== expectedKeys.length ||
      !journal.previousValues.every(value => value === null || typeof value === 'string')
    ) return false;

    for (let index = expectedKeys.length - 1; index >= 0; index -= 1) {
      const previousValue = journal.previousValues[index] as string | null;
      if (previousValue === null) storage.removeItem(expectedKeys[index]);
      else storage.setItem(expectedKeys[index], previousValue);
    }
    storage.removeItem(journalKey);
    return true;
  } catch {
    // Keep the journal intact; every reader remains fail-closed and retries recovery later.
    return false;
  }
}

export function getDefaultProgression(_profileId: ProfileId = 'joza'): UserProgression {
  return {
    calisthenicsLevel: 2,
    runningLevel: 1,
    runningDistanceKm: 1.0,
    cardioEngineLevel: 2,
    challengePushups: 100,
    walkingStepsTarget: 10000,
    coreChallengeReps: 100,
    squatsChallengeReps: 100,
    shadowBoxingLevel: 1,
    bjjFlowLevel: 2,
    animalFlowLevel: 2,
    backRehabCount: 2,
    totalWorkoutsCompleted: 6,
    skippedWorkoutsCount: 0,
    currentStreak: 6,
    bestStreak: 6,
    lastCompletedDate: '2026-11-13',
    lastSkippedDate: null,
    xp: 950,
    spentXp: 0,
    redeemedRewardIds: [],
    restDaysCount: 0,
    streakFreezes: 2,
    unlockedBadges: [
      'badge_back_first_step',
      'badge_steps_10k_walker',
      'badge_animal_flow_master',
      'badge_crab_reach_king',
      'badge_pushup_centurion',
      'badge_streak_3',
      'badge_streak_5',
      'badge_plank_centurion',
    ],
    readinessHistory: {},
    benchmarkHistory: [],
    equipmentInventory: [...DEFAULT_USER_EQUIPMENT],
    preferences: {
      dadMode: true,
      activeTataMode: 'standard',
      soundEnabled: true,
      backInjuryAwareness: true,
    },
  };
}

/**
 * Clean neutral starting progression for a newly signed-in Google account with no prior cloud data.
 * Never injects demo/seed workout counts, XP, badges, or historical dates.
 */
export function getCleanInitialProgression(): UserProgression {
  return {
    calisthenicsLevel: 1,
    runningLevel: 1,
    runningDistanceKm: 1.0,
    cardioEngineLevel: 1,
    challengePushups: 100,
    walkingStepsTarget: 10000,
    coreChallengeReps: 100,
    squatsChallengeReps: 100,
    shadowBoxingLevel: 1,
    bjjFlowLevel: 1,
    animalFlowLevel: 1,
    backRehabCount: 0,
    totalWorkoutsCompleted: 0,
    skippedWorkoutsCount: 0,
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: null,
    lastSkippedDate: null,
    xp: 0,
    spentXp: 0,
    redeemedRewardIds: [],
    restDaysCount: 0,
    streakFreezes: 2,
    unlockedBadges: [],
    readinessHistory: {},
    benchmarkHistory: [],
    equipmentInventory: [...DEFAULT_USER_EQUIPMENT],
    preferences: {
      dadMode: true,
      activeTataMode: 'standard',
      soundEnabled: true,
      backInjuryAwareness: true,
    },
  };
}

function scrubLegacyStoredAuthTokens(profileId: ProfileId = 'joza'): void {
  try {
    sessionStorage.removeItem(sessionTokenKey(profileId));
    sessionStorage.removeItem(rememberedTokenKey(profileId));
  } catch {}
  try {
    localStorage.removeItem(sessionTokenKey(profileId));
    localStorage.removeItem(rememberedTokenKey(profileId));
  } catch {}
}

export function getActiveProfileId(): ProfileId | null {
  scrubLegacyStoredAuthTokens('joza');
  try {
    const raw = sessionStorage.getItem(ACTIVE_PROFILE_KEY) || localStorage.getItem(ACTIVE_PROFILE_KEY);
    if (raw === 'joza') return 'joza';
    return null;
  } catch {
    return null;
  }
}

export function setActiveProfileSession(profileId: ProfileId, token: string, rememberDevice: boolean): void {
  // Never persist auth tokens in localStorage or sessionStorage; hold dev v2 tokens strictly in memory.
  scrubLegacyStoredAuthTokens(profileId);
  if (token) {
    setInMemoryProfileToken(profileId, token);
  }
  try {
    sessionStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
    if (rememberDevice) {
      localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
    } else {
      localStorage.removeItem(ACTIVE_PROFILE_KEY);
    }
  } catch {}
}

export function clearActiveProfileSession(): void {
  clearInMemoryProfileTokens();
  scrubLegacyStoredAuthTokens('joza');
  try {
    sessionStorage.removeItem(ACTIVE_PROFILE_KEY);
  } catch {}
  try {
    localStorage.removeItem(ACTIVE_PROFILE_KEY);
  } catch {}
}

export function getProfileToken(profileId: ProfileId): string {
  return getInMemoryProfileToken(profileId);
}

let syncTimeout: ReturnType<typeof setTimeout> | null = null;
let cloudPrimaryActive = false;
let serverLocalStoreDisabled = false;

export function setCloudPrimaryActive(active: boolean): void {
  cloudPrimaryActive = active;
}

export function triggerBackgroundServerSync(profileId: ProfileId = 'joza') {
  if (typeof window === 'undefined' || cloudPrimaryActive || serverLocalStoreDisabled ||
      !recoverPendingBackupImport(profileId)) return;
  if (syncTimeout) clearTimeout(syncTimeout);
  syncTimeout = setTimeout(() => {
    try {
      const progression = loadProgression(profileId);
      const workoutLogs = loadWorkoutLogs(profileId);
      const todayState = loadTodayState(getZagrebDateString(), profileId);
      authenticatedFetch(
        '/api/user-data',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId, progression, workoutLogs, todayState }),
        },
        { profileId, notifyOnUnauthorized: false }
      )
        .then(res => {
          if (res.status === 410) {
            serverLocalStoreDisabled = true;
          }
        })
        .catch(err => console.warn('Background sync warning:', err));
    } catch {}
  }, 1000);
}

export function loadProgression(profileId: ProfileId = 'joza'): UserProgression {
  const def = getDefaultProgression(profileId);
  try {
    if (!recoverPendingBackupImport(profileId)) return def;
    ensureSeedData(profileId);
    const keys = getProfileKeys(profileId);
    const raw = localStorage.getItem(keys.PROGRESSION);
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    const preservedCalibration = preserveStoredOrLegacyPushupCalibration(
      parsed.pushupRegressionCalibration
    );
    const mergedLoaded: UserProgression = {
      ...def,
      ...parsed,
      ...(Array.isArray(parsed.benchmarkHistory)
        ? { benchmarkHistory: sortBenchmarkHistory(parsed.benchmarkHistory) }
        : {}),
      equipmentInventory: normalizeUserEquipmentInventory(parsed.equipmentInventory),
      preferences: {
        ...def.preferences,
        ...(parsed.preferences || {}),
        backInjuryAwareness: true,
      },
    };
    if (preservedCalibration) {
      mergedLoaded.pushupRegressionCalibration =
        preservedCalibration as UserProgression['pushupRegressionCalibration'];
    } else {
      delete mergedLoaded.pushupRegressionCalibration;
    }
    return mergedLoaded;
  } catch {
    return def;
  }
}

export function saveProgression(progression: UserProgression, profileId: ProfileId = 'joza'): void {
  try {
    if (!recoverPendingBackupImport(profileId)) return;
    const keys = getProfileKeys(profileId);
    const preservedCalibration = preserveStoredOrLegacyPushupCalibration(
      progression.pushupRegressionCalibration
    );
    const toStore: UserProgression = {
      ...progression,
      updatedAt: new Date().toISOString(),
    };
    if (preservedCalibration) {
      toStore.pushupRegressionCalibration =
        preservedCalibration as UserProgression['pushupRegressionCalibration'];
    } else {
      delete toStore.pushupRegressionCalibration;
    }
    localStorage.setItem(keys.PROGRESSION, JSON.stringify(toStore));
    triggerBackgroundServerSync(profileId);
  } catch (e) {
    console.error('Failed to save progression:', e);
  }
}

/**
 * Controlled one-time XP Engine Lite migration for a local-only profile.
 * - If `xpBaseline` is already initialized, returns immediately without modifying baseline/ledger.
 * - Otherwise preserves the actual loaded `progression.xp` as `xpBaseline` and marks all
 *   existing local WorkoutLogs as legacy (0 retroactive XP).
 */
export function migrateLocalProfileXpLite(profileId: ProfileId = 'joza'): {
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  migrated: boolean;
} {
  if (!recoverPendingBackupImport(profileId)) {
    return { progression: getDefaultProgression(profileId), workoutLogs: [], migrated: false };
  }
  const progression = loadProgression(profileId);
  const workoutLogs = loadWorkoutLogs(profileId);

  if (isXpMigrationInitialized(progression)) {
    return { progression, workoutLogs, migrated: false };
  }

  const { updatedProgression } = applyXpReconciliation(progression, workoutLogs);
  try {
    const keys = getProfileKeys(profileId);
    localStorage.setItem(keys.PROGRESSION, JSON.stringify(updatedProgression));
  } catch (e) {
    console.error('Failed to persist migrated local progression:', e);
  }

  return { progression: updatedProgression, workoutLogs, migrated: true };
}

export function loadWorkoutLogs(profileId: ProfileId = 'joza'): WorkoutLog[] {
  try {
    if (!recoverPendingBackupImport(profileId)) return [];
    ensureSeedData(profileId);
    const keys = getProfileKeys(profileId);
    const raw = localStorage.getItem(keys.LOGS);
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      if (!localStorage.getItem(keys.LOGS_QUARANTINE)) {
        localStorage.setItem(keys.LOGS_QUARANTINE, raw);
      }
      return [];
    }
    if (!Array.isArray(parsed)) {
      // Preserve the exact source payload before any later save can replace it.
      if (!localStorage.getItem(keys.LOGS_QUARANTINE)) {
        localStorage.setItem(keys.LOGS_QUARANTINE, raw);
      }
      return [];
    }
    const sanitized = parsed.map(item => sanitizeWorkoutLogForImport(item));
    if (sanitized.some(item => !item)) {
      // Keep the original raw payload recoverable; never silently erase rejected records.
      if (!localStorage.getItem(keys.LOGS_QUARANTINE)) {
        localStorage.setItem(keys.LOGS_QUARANTINE, raw);
      }
    }
    return sanitized.filter((item): item is WorkoutLog => Boolean(item));
  } catch {
    return [];
  }
}

export function saveWorkoutLog(log: WorkoutLog, profileId: ProfileId = 'joza'): WorkoutLog[] {
  if (!recoverPendingBackupImport(profileId)) return [];
  const currentLogs = loadWorkoutLogs(profileId);
  const incomingSessionId = resolveAnyStoredWorkoutSessionId(log.sessionId)?.sessionId;

  // Deduplicate/update strictly by canonical or historical session identity:
  // - If incoming log has `sessionId` (1..64 or historical 65..128): replace matching `sessionId`
  //   (update/retry) or skipped placeholder on same dateKey, while preserving any other completed
  //   session with a distinct `sessionId` on the same dateKey + workoutId.
  // - If incoming log is legacy (no `sessionId`): replace matching legacy log on same (dateKey, workoutId) or skipped status.
  const filtered = currentLogs.filter(existing => {
    const existingSessionId = resolveAnyStoredWorkoutSessionId(existing.sessionId)?.sessionId;
    if (incomingSessionId) {
      if (
        existing.dateKey === log.dateKey &&
        existingSessionId &&
        existingSessionId === incomingSessionId
      ) {
        return false;
      }
      if (existing.dateKey === log.dateKey && existing.status === 'skipped') return false;
      return true;
    }
    return !(
      existing.dateKey === log.dateKey &&
      ((!existingSessionId && existing.workoutId === log.workoutId) || existing.status === 'skipped')
    );
  });

  const updated = [log, ...filtered].sort((a, b) => {
    const byDate = b.dateKey.localeCompare(a.dateKey);
    if (byDate !== 0) return byDate;
    return (b.completedAt || '').localeCompare(a.completedAt || '');
  });
  try {
    const keys = getProfileKeys(profileId);
    localStorage.setItem(keys.LOGS, JSON.stringify(updated));
    triggerBackgroundServerSync(profileId);
  } catch (e) {
    console.error('Failed to save workout log:', e);
  }
  return updated;
}

export function mergePendingWorkoutLogDeletions(
  existing: WorkoutLog[],
  incoming: WorkoutLog
): WorkoutLog[] {
  const identity = getCanonicalWorkoutLogIdentity(incoming);
  return [
    incoming,
    ...existing.filter(log => getCanonicalWorkoutLogIdentity(log) !== identity),
  ];
}

/**
 * Local durable outbox for deletions that must survive offline moves/restarts.
 * Invalid data is treated as an integrity error, never as an empty queue.
 */
const pendingWorkoutLogDeletionsKey = (profileId: ProfileId, uid: string) =>
  `tatafit_${profileId}_${uid}_pending_workout_log_deletions_v1`;

export function loadPendingWorkoutLogDeletions(
  uid: string,
  profileId: ProfileId = 'joza',
  storage: BackupStorageLike = localStorage
): WorkoutLog[] {
  if (!uid.trim()) throw new Error('A verified account UID is required to read pending WorkoutLog deletions.');
  const raw = storage.getItem(pendingWorkoutLogDeletionsKey(profileId, uid));
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Pending WorkoutLog deletion queue is corrupt; refusing cloud sync.');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Pending WorkoutLog deletion queue has an invalid shape; refusing cloud sync.');
  }
  const sanitized = parsed.map(item => sanitizeWorkoutLogForImport(item));
  if (sanitized.some(item => !item)) {
    throw new Error('Pending WorkoutLog deletion queue contains an invalid entry; refusing cloud sync.');
  }
  return sanitized as WorkoutLog[];
}

export function queuePendingWorkoutLogDeletion(
  log: WorkoutLog,
  uid: string,
  profileId: ProfileId = 'joza',
  storage: BackupStorageLike = localStorage
): WorkoutLog[] {
  if (!uid.trim()) throw new Error('A verified account UID is required to queue a WorkoutLog deletion.');
  const current = loadPendingWorkoutLogDeletions(uid, profileId, storage);
  const next = mergePendingWorkoutLogDeletions(current, log);
  storage.setItem(
    pendingWorkoutLogDeletionsKey(profileId, uid),
    JSON.stringify(next)
  );
  return next;
}

export function clearPendingWorkoutLogDeletion(
  log: WorkoutLog,
  uid: string,
  profileId: ProfileId = 'joza',
  storage: BackupStorageLike = localStorage
): WorkoutLog[] {
  if (!uid.trim()) throw new Error('A verified account UID is required to clear a WorkoutLog deletion.');
  const identity = getCanonicalWorkoutLogIdentity(log);
  const next = loadPendingWorkoutLogDeletions(uid, profileId, storage).filter(
    item => getCanonicalWorkoutLogIdentity(item) !== identity
  );
  const key = pendingWorkoutLogDeletionsKey(profileId, uid);
  if (next.length === 0) storage.removeItem(key);
  else storage.setItem(key, JSON.stringify(next));
  return next;
}

export function replaceWorkoutLogs(logs: WorkoutLog[], profileId: ProfileId = 'joza'): WorkoutLog[] {
  const sorted = [...logs].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  try {
    if (!recoverPendingBackupImport(profileId)) return sorted;
    const keys = getProfileKeys(profileId);
    localStorage.setItem(keys.LOGS, JSON.stringify(sorted));
  } catch (e) {
    console.error('Failed to replace workout logs:', e);
  }
  return sorted;
}

export function loadBadges(profileId: ProfileId = 'joza'): Badge[] {
  const progression = loadProgression(profileId);
  const unlockedIds = new Set(progression.unlockedBadges);

  return INITIAL_BADGES.map(badge => ({
    ...badge,
    unlockedAt: unlockedIds.has(badge.id) ? 'Otključano' : undefined,
  }));
}

export interface TodayState {
  dateKey: string;
  /** Local mutation timestamp used to resolve cross-device sync conflicts (ISO 8601). */
  updatedAt?: string;
  workoutId?: string | null;
  completedExerciseIds: string[];
  skippedExerciseIds?: string[];
  /** Immutable, monotonic deletion ledger. Keys are stable element identities; values are ISO timestamps. */
  deletionLedger?: Record<string, string>;
  /** Per-exercise status versions; `unconfirmed` is an explicit removal, not absence. */
  exerciseStatusVersions?: Record<string, ExerciseStatusVersion>;
  /** Per-set deletion versions keyed by exerciseId then setNumber. */
  deletedExerciseSets?: Record<string, Record<string, string>>;
  /** Whole-feedback deletion versions keyed by exerciseId. */
  deletedExerciseFeedback?: Record<string, string>;
  /** Pain-event deletion versions keyed by exerciseId then stable event fingerprint. */
  deletedPainEvents?: Record<string, Record<string, string>>;
  exerciseReps: Record<string, number>;
  exerciseReplacements?: Record<string, ExerciseItem>;
  /** Phase 5.1: Per-set execution records keyed by active exerciseId (survives modal close & sync). */
  exerciseSets?: Record<string, PerformedSetRecord[]>;
  /** Phase 5.1: Structured per-exercise live feedback (explicit RPE, quality, legacy pain, 0–10 painEvents). */
  exerciseFeedback?: Record<string, ExerciseExecutionFeedback>;
  /** Phase 5.1: Optional ISO timestamp when active workout execution started on this dateKey. */
  sessionStartedAt?: string | null;
  customWorkoutSwap?: WorkoutType | null;
  customAiWorkout?: DailyWorkout | null;
  warmupCompleted?: boolean;
}

export function getLegacyExerciseFeedbackStorageKey(
  profileId: ProfileId,
  dateKey: string
): string {
  return `tatafit_${profileId}_ex_feedback_${dateKey}`;
}

function loadLegacyExerciseFeedbackForMigration(
  profileId: ProfileId,
  dateKey: string
): Record<string, ExerciseExecutionFeedback> {
  try {
    const raw = localStorage.getItem(getLegacyExerciseFeedbackStorageKey(profileId, dateKey));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return sanitizeExerciseFeedbackMap(parsed);
  } catch {
    return {};
  }
}

function mergeMigratedExerciseFeedback(
  legacyFeedback: Record<string, ExerciseExecutionFeedback>,
  existingTodayFeedback: Record<string, ExerciseExecutionFeedback>
): Record<string, ExerciseExecutionFeedback> {
  const merged: Record<string, ExerciseExecutionFeedback> = { ...legacyFeedback };
  for (const [exId, existing] of Object.entries(existingTodayFeedback)) {
    const legacy = merged[exId];
    if (!legacy) {
      merged[exId] = existing;
    } else {
      merged[exId] = {
        ...legacy,
        ...existing,
        ...(existing.painEvents !== undefined
          ? { painEvents: existing.painEvents }
          : legacy.painEvents !== undefined
            ? { painEvents: legacy.painEvents }
            : {}),
      };
    }
  }
  return merged;
}

export function loadTodayState(
  dateKey: string = getZagrebDateString(),
  profileId: ProfileId = 'joza'
): TodayState {
  const emptyState: TodayState = {
    dateKey,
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
  try {
    if (!recoverPendingBackupImport(profileId)) return emptyState;
    const keys = getProfileKeys(profileId);
    const legacyFeedback = loadLegacyExerciseFeedbackForMigration(profileId, dateKey);
    const hasLegacyFeedback = Object.keys(legacyFeedback).length > 0;

    const raw = localStorage.getItem(keys.DAY_EXERCISES_STATE);
    let baseState: TodayState = emptyState;
    if (raw) {
      const parsed: TodayState = JSON.parse(raw);
      if (parsed.dateKey === dateKey) {
        const sessionStartedAt =
          typeof parsed.sessionStartedAt === 'string' &&
          parsed.sessionStartedAt.trim().length >= 10 &&
          parsed.sessionStartedAt.trim().length <= 40
            ? parsed.sessionStartedAt.trim()
            : null;
        baseState = {
          ...emptyState,
          ...parsed,
          workoutId: parsed.workoutId ?? null,
          completedExerciseIds: Array.isArray(parsed.completedExerciseIds)
            ? parsed.completedExerciseIds
            : [],
          skippedExerciseIds: Array.isArray(parsed.skippedExerciseIds)
            ? parsed.skippedExerciseIds
            : [],
          exerciseReps: parsed.exerciseReps || {},
          exerciseReplacements: parsed.exerciseReplacements || {},
          exerciseSets: sanitizeExerciseSetsMap(parsed.exerciseSets),
          exerciseFeedback: sanitizeExerciseFeedbackMap(parsed.exerciseFeedback),
          sessionStartedAt,
          customWorkoutSwap: parsed.customWorkoutSwap || null,
          customAiWorkout: parsed.customAiWorkout || null,
          warmupCompleted: Boolean(parsed.warmupCompleted),
        };
      }
    }

    if (hasLegacyFeedback) {
      const migratedFeedback = mergeMigratedExerciseFeedback(
        legacyFeedback,
        baseState.exerciseFeedback || {}
      );
      const migratedState: TodayState = {
        ...baseState,
        exerciseFeedback: migratedFeedback,
      };
      try {
        localStorage.setItem(keys.DAY_EXERCISES_STATE, JSON.stringify(migratedState));
        localStorage.removeItem(getLegacyExerciseFeedbackStorageKey(profileId, dateKey));
      } catch {
        // Ignore storage write errors during best-effort migration
      }
      return migratedState;
    }

    return baseState;
  } catch {
    return emptyState;
  }
}

export function saveTodayState(state: TodayState, profileId: ProfileId = 'joza'): void {
  try {
    if (!recoverPendingBackupImport(profileId)) return;
    const keys = getProfileKeys(profileId);
    const toStore: TodayState = {
      ...state,
      updatedAt: new Date().toISOString(),
    };
    localStorage.setItem(keys.DAY_EXERCISES_STATE, JSON.stringify(toStore));
    triggerBackgroundServerSync(profileId);
  } catch (e) {
    console.error('Failed to save today state:', e);
  }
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
    logs
      .filter(l => l.status === 'completed' || l.status === 'rest_day')
      .map(l => l.dateKey)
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

/**
 * Syncs user data for the active profile with the server endpoint /api/user-data.
 * Preserves the newest local progress (never lets stale server seed overwrite newer local dates/logs)
 * and pushes merged local progress back to the server.
 */
export async function syncUserDataWithServer(profileId: ProfileId = 'joza'): Promise<{
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  todayState: TodayState;
  synced: boolean;
  authInvalid?: boolean;
}> {
  const recoveryOk = recoverPendingBackupImport(profileId);
  const localProgression = loadProgression(profileId);
  const localLogs = loadWorkoutLogs(profileId);
  const localToday = loadTodayState(getZagrebDateString(), profileId);
  if (!recoveryOk) {
    return {
      progression: localProgression,
      workoutLogs: localLogs,
      todayState: localToday,
      synced: false,
    };
  }
  if (serverLocalStoreDisabled) {
    return {
      progression: localProgression,
      workoutLogs: localLogs,
      todayState: localToday,
      synced: false,
    };
  }

  try {
    const res = await authenticatedFetch(
      `/api/user-data?profileId=${encodeURIComponent(profileId)}`,
      {},
      { profileId, notifyOnUnauthorized: false }
    );
    if (res.status === 410) {
      serverLocalStoreDisabled = true;
      return {
        progression: localProgression,
        workoutLogs: localLogs,
        todayState: localToday,
        synced: false,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        progression: localProgression,
        workoutLogs: localLogs,
        todayState: localToday,
        synced: false,
        authInvalid: true,
      };
    }
    if (!res.ok) throw new Error('Server returned ' + res.status);
    const json = await res.json();
    const serverData = json?.data;

    if (!serverData) {
      const { progression: migratedLocal } = migrateLocalProfileXpLite(profileId);
      triggerBackgroundServerSync(profileId);
      return { progression: migratedLocal, workoutLogs: localLogs, todayState: localToday, synced: true };
    }

    const rawServerLogs: unknown[] = Array.isArray(serverData.workoutLogs) ? serverData.workoutLogs : [];
    const sanitizedServerLogs = rawServerLogs
      .map(log => sanitizeWorkoutLogForImport(log))
      .filter((log): log is WorkoutLog => Boolean(log));
    if (sanitizedServerLogs.length !== rawServerLogs.length) {
      console.warn(
        `Ignored ${rawServerLogs.length - sanitizedServerLogs.length} invalid WorkoutLog record(s) from legacy server sync.`
      );
    }
    const serverLogs: WorkoutLog[] = sanitizedServerLogs;
    const logMap = new Map<string, WorkoutLog>();
    serverLogs.forEach((l: WorkoutLog) => {
      logMap.set(getWorkoutLogKey(l), l);
    });
    localLogs.forEach(l => {
      const key = getWorkoutLogKey(l);
      const existingServer = logMap.get(key);
      if (!existingServer) {
        logMap.set(key, l);
      } else {
        const localMs = getWorkoutLogEffectiveRecencyMs(l);
        const serverMs = getWorkoutLogEffectiveRecencyMs(existingServer);
        // Preserve strictly newer server log; otherwise local wins (preserving existing behavior)
        if (serverMs !== null && localMs !== null && serverMs > localMs) {
          logMap.set(key, existingServer);
        } else {
          logMap.set(key, l);
        }
      }
    });
    const mergedLogs = Array.from(logMap.values()).sort((a, b) => {
      const byDate = b.dateKey.localeCompare(a.dateKey);
      if (byDate !== 0) return byDate;
      return (b.completedAt || '').localeCompare(a.completedAt || '');
    });

    const serverProg: Partial<UserProgression> = serverData.progression || {};
    const benchmarkMap = new Map<string, any>();
    (serverProg.benchmarkHistory || []).forEach(b => benchmarkMap.set(b.dateKey || b.id, b));
    (localProgression.benchmarkHistory || []).forEach(b => benchmarkMap.set(b.dateKey || b.id, b));

    // Determine newest lastCompletedDate across local, server, and merged logs
    const latestActiveLogDate =
      mergedLogs.find(l => l.status === 'completed' || l.status === 'rest_day')?.dateKey || '';
    const localLast = localProgression.lastCompletedDate || '';
    const serverLast = serverProg.lastCompletedDate || '';
    const newestDateCandidates = [localLast, serverLast, latestActiveLogDate].filter(Boolean).sort();
    const mergedLastCompletedDate =
      newestDateCandidates.length > 0 ? newestDateCandidates[newestDateCandidates.length - 1] : null;

    const localIsNewer =
      localLast > serverLast ||
      (localLast === serverLast &&
        (localLogs.length >= serverLogs.length || (localProgression.xp || 0) >= (serverProg.xp || 0)));

    const completedLogsCount = mergedLogs.filter(l => l.status === 'completed').length;
    const restLogsCount = mergedLogs.filter(l => l.status === 'rest_day').length;
    const consecutiveChain = countConsecutiveLogChain(mergedLogs, mergedLastCompletedDate);

    const chosenStreak = localIsNewer
      ? localProgression.currentStreak || 0
      : (serverProg.currentStreak ?? localProgression.currentStreak ?? 0);
    const reconciledCurrentStreak = Math.max(chosenStreak, consecutiveChain);
    const reconciledBestStreak = Math.max(
      localProgression.bestStreak || 0,
      serverProg.bestStreak || 0,
      reconciledCurrentStreak
    );

    const baseMerged = localIsNewer
      ? { ...serverProg, ...localProgression }
      : { ...localProgression, ...serverProg };

    const resolvedXp = resolveMergedXpMigrationState(
      localProgression,
      serverProg,
      serverLogs,
      !localIsNewer
    );

    const rawMergedProg: UserProgression = {
      ...baseMerged,
      completionEventIds: Array.from(
        new Set(
          [
            ...(localIsNewer
              ? (serverProg.completionEventIds || [])
              : (localProgression.completionEventIds || [])),
            ...(localIsNewer
              ? (localProgression.completionEventIds || [])
              : (serverProg.completionEventIds || [])),
          ].filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256)
        )
      ).slice(-500),
      lastCompletedDate: mergedLastCompletedDate,
      totalWorkoutsCompleted: Math.max(
        localProgression.totalWorkoutsCompleted || 0,
        serverProg.totalWorkoutsCompleted || 0,
        completedLogsCount
      ),
      restDaysCount: Math.max(
        localProgression.restDaysCount || 0,
        serverProg.restDaysCount || 0,
        restLogsCount
      ),
      currentStreak: reconciledCurrentStreak,
      bestStreak: reconciledBestStreak,
      xp: resolvedXp.xp,
      xpBaseline: resolvedXp.xpBaseline,
      xpLedger: {
        ...(baseMerged.xpLedger || {}),
        ...mergePersistedChallengeLedgerEntries(localProgression.xpLedger, serverProg.xpLedger),
      },
      xpLegacyLogKeys: resolvedXp.xpLegacyLogKeys,
      xpLegacyCutoffDate: resolvedXp.xpLegacyCutoffDate,
      xpMigratedAt: resolvedXp.xpMigratedAt,
      spentXp: Math.max(localProgression.spentXp || 0, serverProg.spentXp || 0),
      backRehabCount: Math.max(localProgression.backRehabCount || 0, serverProg.backRehabCount || 0),
      animalFlowLevel: Math.max(localProgression.animalFlowLevel || 1, serverProg.animalFlowLevel || 1),
      unlockedBadges: Array.from(new Set([
        ...(localProgression.unlockedBadges || []),
        ...(serverProg.unlockedBadges || []),
      ])),
      redeemedRewardIds: (localProgression.redeemedRewardIds?.length || 0) >= (serverProg.redeemedRewardIds?.length || 0)
        ? (localProgression.redeemedRewardIds || [])
        : (serverProg.redeemedRewardIds || []),
      readinessHistory: {
        ...(serverProg.readinessHistory || {}),
        ...(localProgression.readinessHistory || {}),
      },
      benchmarkHistory: sanitizeBenchmarkHistory(Array.from(benchmarkMap.values())),
      ...(() => {
        const chosen = mergePushupRegressionCalibrations(
          localProgression.pushupRegressionCalibration,
          serverProg.pushupRegressionCalibration,
          !localIsNewer
        );
        return chosen
          ? {
              pushupRegressionCalibration:
                chosen as UserProgression['pushupRegressionCalibration'],
            }
          : {};
      })(),
      equipmentInventory: normalizeUserEquipmentInventory(
        localIsNewer
          ? (localProgression.equipmentInventory ?? serverProg.equipmentInventory)
          : (serverProg.equipmentInventory ?? localProgression.equipmentInventory)
      ),
      preferences: localIsNewer
        ? {
            ...(serverProg.preferences || {}),
            ...localProgression.preferences,
            backInjuryAwareness: true,
          }
        : {
            ...localProgression.preferences,
            ...(serverProg.preferences || {}),
            backInjuryAwareness: true,
          },
    };
    delete (rawMergedProg as unknown as Record<string, unknown>).challengeState;
    if (
      !preserveStoredOrLegacyPushupCalibration(rawMergedProg.pushupRegressionCalibration)
    ) {
      delete rawMergedProg.pushupRegressionCalibration;
    }

    const currentZagrebDate = getZagrebDateString();
    const mergedProg = applyXpReconciliation(
      rawMergedProg,
      mergedLogs
    ).updatedProgression;

    const mergedToday = mergeTodayStatesSafely(
      localToday,
      serverData.todayState,
      currentZagrebDate,
      !localIsNewer
    );

    const keys = getProfileKeys(profileId);
    localStorage.setItem(keys.PROGRESSION, JSON.stringify(mergedProg));
    localStorage.setItem(keys.LOGS, JSON.stringify(mergedLogs));
    localStorage.setItem(keys.DAY_EXERCISES_STATE, JSON.stringify(mergedToday));

    // Push merged data back to server if local browser had newer workouts/XP/dates
    const needsPushToServer =
      mergedLogs.length > serverLogs.length ||
      (mergedProg.xp || 0) !== (serverProg.xp || 0) ||
      mergedProg.xpBaseline !== serverProg.xpBaseline ||
      (mergedProg.spentXp || 0) > (serverProg.spentXp || 0) ||
      (mergedProg.lastCompletedDate || '') > serverLast ||
      (mergedProg.totalWorkoutsCompleted || 0) > (serverProg.totalWorkoutsCompleted || 0) ||
      (mergedProg.currentStreak || 0) !== (serverProg.currentStreak || 0) ||
      Object.keys(mergedProg.readinessHistory || {}).length > Object.keys(serverProg.readinessHistory || {}).length ||
      (mergedProg.benchmarkHistory?.length || 0) > (serverProg.benchmarkHistory?.length || 0) ||
      JSON.stringify(mergedProg.pushupRegressionCalibration || null) !==
        JSON.stringify(serverProg.pushupRegressionCalibration || null);

    if (needsPushToServer && !serverLocalStoreDisabled) {
      authenticatedFetch(
        '/api/user-data',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            profileId,
            progression: mergedProg,
            workoutLogs: mergedLogs,
            todayState: mergedToday,
          }),
        },
        { profileId, notifyOnUnauthorized: false }
      ).catch(err => console.warn('Push merged sync warning:', err));
    }

    return { progression: mergedProg, workoutLogs: mergedLogs, todayState: mergedToday, synced: true };
  } catch (err) {
    console.warn('Could not sync with server, using local storage:', err);
    const { progression: migratedLocal } = migrateLocalProfileXpLite(profileId);
    return { progression: migratedLocal, workoutLogs: localLogs, todayState: localToday, synced: false };
  }
}

/**
 * Export full backup as JSON string for current profile
 */
function isPlainBackupRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isValidBackupDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isStringArray(value: unknown, maxItems = 10000): value is string[] {
  return Array.isArray(value) &&
    value.length <= maxItems &&
    value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 256);
}

function sanitizeBackupProgression(raw: unknown): UserProgression | null {
  if (!isPlainBackupRecord(raw) ||
      typeof raw.xp !== 'number' || !Number.isFinite(raw.xp) || raw.xp < 0 ||
      typeof raw.totalWorkoutsCompleted !== 'number' ||
      !Number.isFinite(raw.totalWorkoutsCompleted) || raw.totalWorkoutsCompleted < 0) return null;

  const defaults = getDefaultProgression();
  const numericKeys = [
    'calisthenicsLevel', 'runningLevel', 'runningDistanceKm', 'cardioEngineLevel',
    'challengePushups', 'walkingStepsTarget', 'coreChallengeReps', 'squatsChallengeReps',
    'shadowBoxingLevel', 'bjjFlowLevel', 'animalFlowLevel', 'backRehabCount',
    'totalWorkoutsCompleted', 'skippedWorkoutsCount', 'currentStreak', 'bestStreak',
    'xp', 'spentXp', 'streakFreezes', 'restDaysCount', 'xpBaseline',
  ];
  for (const key of numericKeys) {
    if (raw[key] !== undefined &&
        (typeof raw[key] !== 'number' || !Number.isFinite(raw[key]) || (raw[key] as number) < 0)) return null;
  }
  if (raw.unlockedBadges !== undefined && !isStringArray(raw.unlockedBadges, 1000)) return null;
  if (raw.equipmentInventory !== undefined && !isStringArray(raw.equipmentInventory, 100)) return null;
  if (raw.preferences !== undefined && !isPlainBackupRecord(raw.preferences)) return null;
  const preferences = isPlainBackupRecord(raw.preferences) ? raw.preferences : {};
  for (const key of ['dadMode', 'soundEnabled', 'backInjuryAwareness', 'voiceCuesEnabled'] as const) {
    if (preferences[key] !== undefined && typeof preferences[key] !== 'boolean') return null;
  }
  if (preferences.activeTataMode !== undefined &&
      !['standard', 'micro', 'full'].includes(String(preferences.activeTataMode))) return null;

  for (const key of ['lastCompletedDate', 'lastSkippedDate'] as const) {
    if (raw[key] !== undefined && raw[key] !== null && !isValidBackupDateKey(raw[key])) return null;
  }
  if (raw.completionEventIds !== undefined && !isStringArray(raw.completionEventIds)) return null;
  if (raw.xpLegacyLogKeys !== undefined && !isStringArray(raw.xpLegacyLogKeys)) return null;
  if (raw.redeemedRewardIds !== undefined && !isStringArray(raw.redeemedRewardIds, 5000)) return null;
  if (raw.xpLegacyCutoffDate !== undefined && raw.xpLegacyCutoffDate !== null &&
      !isValidBackupDateKey(raw.xpLegacyCutoffDate)) return null;
  if (raw.xpMigratedAt !== undefined &&
      (typeof raw.xpMigratedAt !== 'string' || !Number.isFinite(Date.parse(raw.xpMigratedAt)))) return null;
  if (raw.updatedAt !== undefined &&
      (typeof raw.updatedAt !== 'string' || raw.updatedAt.length < 10 ||
       raw.updatedAt.length > 40 || !Number.isFinite(Date.parse(raw.updatedAt)))) return null;
  if (raw.xpLedger !== undefined && !isPlainBackupRecord(raw.xpLedger)) return null;
  if (raw.readinessHistory !== undefined && !isPlainBackupRecord(raw.readinessHistory)) return null;
  if (raw.benchmarkHistory !== undefined && !Array.isArray(raw.benchmarkHistory)) return null;

  return {
    ...defaults,
    ...(raw as unknown as UserProgression),
    equipmentInventory: normalizeUserEquipmentInventory(
      raw.equipmentInventory as UserProgression['equipmentInventory']
    ),
    preferences: {
      ...defaults.preferences,
      ...(preferences as UserProgression['preferences']),
    },
  };
}

function sanitizeBackupTodayState(raw: unknown): TodayState | null {
  if (!isPlainBackupRecord(raw) || !isValidBackupDateKey(raw.dateKey)) return null;
  if (!isStringArray(raw.completedExerciseIds, 500) ||
      (raw.skippedExerciseIds !== undefined && !isStringArray(raw.skippedExerciseIds, 500)) ||
      !isPlainBackupRecord(raw.exerciseReps) ||
      !isPlainBackupRecord(raw.exerciseReplacements ?? {}) ||
      (raw.exerciseSets !== undefined && !isPlainBackupRecord(raw.exerciseSets)) ||
      (raw.exerciseFeedback !== undefined && !isPlainBackupRecord(raw.exerciseFeedback))) return null;
  const reps = Object.entries(raw.exerciseReps);
  if (reps.length > 500 || reps.some(([id, value]) =>
    !id || id.length > 120 || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100000
  )) return null;
  const replacements = raw.exerciseReplacements as Record<string, unknown> | undefined;
  if (replacements && Object.entries(replacements).some(([id, exercise]) =>
    !id || id.length > 120 || !isPlainBackupRecord(exercise) ||
    typeof exercise.id !== 'string' || typeof exercise.name !== 'string'
  )) return null;
  const sanitizedSets = sanitizeExerciseSetsMap(raw.exerciseSets);
  if (isPlainBackupRecord(raw.exerciseSets) && Object.entries(raw.exerciseSets).some(([id, records]) =>
    !Array.isArray(records) || (records.length > 0 && sanitizedSets[id]?.length !== records.length)
  )) return null;
  const sanitizedFeedback = sanitizeExerciseFeedbackMap(raw.exerciseFeedback);
  if (isPlainBackupRecord(raw.exerciseFeedback) &&
      Object.keys(sanitizedFeedback).length !== Object.keys(raw.exerciseFeedback).length) return null;
  if (raw.workoutId !== undefined && raw.workoutId !== null &&
      (typeof raw.workoutId !== 'string' || raw.workoutId.length > 256)) return null;
  if (raw.sessionStartedAt !== undefined && raw.sessionStartedAt !== null &&
      (typeof raw.sessionStartedAt !== 'string' || !Number.isFinite(Date.parse(raw.sessionStartedAt)))) return null;
  if (raw.updatedAt !== undefined &&
      (typeof raw.updatedAt !== 'string' || raw.updatedAt.length < 10 ||
       raw.updatedAt.length > 40 || !Number.isFinite(Date.parse(raw.updatedAt)))) return null;
  if (raw.customWorkoutSwap !== undefined && raw.customWorkoutSwap !== null &&
      typeof raw.customWorkoutSwap !== 'string') return null;
  if (raw.customAiWorkout !== undefined && raw.customAiWorkout !== null &&
      !isPlainBackupRecord(raw.customAiWorkout)) return null;
  if (raw.warmupCompleted !== undefined && typeof raw.warmupCompleted !== 'boolean') return null;

  return {
    ...(raw as unknown as TodayState),
    dateKey: raw.dateKey,
    workoutId: (raw.workoutId as string | null | undefined) ?? null,
    completedExerciseIds: [...raw.completedExerciseIds],
    skippedExerciseIds: isStringArray(raw.skippedExerciseIds, 500) ? [...raw.skippedExerciseIds] : [],
    exerciseReps: raw.exerciseReps as Record<string, number>,
    exerciseSets: sanitizedSets,
    exerciseFeedback: sanitizedFeedback,
  };
}

export function exportBackupJSON(profileId: ProfileId = 'joza'): string {
  if (!recoverPendingBackupImport(profileId)) {
    throw new Error('Prethodni uvoz nije moguće sigurno oporaviti. Izvoz je blokiran.');
  }
  const data = {
    version: 3,
    profileId,
    exportedAt: new Date().toISOString(),
    progression: loadProgression(profileId),
    workoutLogs: loadWorkoutLogs(profileId),
    todayState: loadTodayState(getZagrebDateString(), profileId),
  };
  return JSON.stringify(data, null, 2);
}

/**
 * Imports a complete backup as one guarded local-storage transaction.
 * If any write fails, all three target keys are restored to their previous raw values.
 */
export function importBackupJSON(
  jsonStr: string,
  profileId: ProfileId = 'joza',
  storage: BackupStorageLike = localStorage
): { success: boolean; message: string } {
  if (typeof jsonStr !== 'string' || jsonStr.length === 0 || jsonStr.length > 20_000_000) {
    return { success: false, message: 'Sigurnosna kopija je prazna ili premašuje dopuštenu veličinu.' };
  }
  if (!recoverPendingBackupImport(profileId, storage)) {
    return { success: false, message: 'Prethodni uvoz nije moguće sigurno oporaviti. Novi uvoz je blokiran.' };
  }

  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(jsonStr);
    if (!isPlainBackupRecord(parsed)) {
      return { success: false, message: 'Neispravan format sigurnosne kopije.' };
    }
    data = parsed;
  } catch {
    return { success: false, message: 'JSON sigurnosne kopije nije moguće pročitati.' };
  }

  if (
    (data.version !== undefined && data.version !== 2 && data.version !== 3) ||
    (data.profileId !== undefined && data.profileId !== profileId) ||
    (data.exportedAt !== undefined &&
      (typeof data.exportedAt !== 'string' || !Number.isFinite(Date.parse(data.exportedAt)))) ||
    !Array.isArray(data.workoutLogs) ||
    data.workoutLogs.length > 10000
  ) {
    return { success: false, message: 'Sigurnosna kopija ima nevažeću verziju, profil ili metapodatke.' };
  }

  const sanitizedProgression = sanitizeBackupProgression(data.progression);
  if (!sanitizedProgression) {
    return { success: false, message: 'Sigurnosna kopija sadrži neispravnu progresiju. Nijedan podatak nije promijenjen.' };
  }

  const sanitizedLogs = data.workoutLogs.map((raw: unknown) => sanitizeWorkoutLogForImport(raw));
  if (sanitizedLogs.some((log: WorkoutLog | undefined) => !log)) {
    return {
      success: false,
      message: 'Sigurnosna kopija sadrži neispravan zapis treninga. Nijedan podatak nije promijenjen.',
    };
  }

  let sanitizedToday: TodayState | null = null;
  if (data.todayState !== undefined && data.todayState !== null) {
    sanitizedToday = sanitizeBackupTodayState(data.todayState);
    if (!sanitizedToday) {
      return { success: false, message: 'Sigurnosna kopija sadrži neispravno dnevno stanje. Nijedan podatak nije promijenjen.' };
    }
  }

  const keys = getProfileKeys(profileId);
  const targetKeys = [keys.PROGRESSION, keys.LOGS, keys.DAY_EXERCISES_STATE];
  let previousValues: Array<string | null>;
  try {
    previousValues = targetKeys.map(key => storage.getItem(key));
  } catch {
    return { success: false, message: 'Trenutno nije moguće sigurno pročitati postojeće podatke. Uvoz nije pokrenut.' };
  }
  const nextValues = [
    JSON.stringify(sanitizedProgression),
    JSON.stringify(sanitizedLogs),
    sanitizedToday ? JSON.stringify(sanitizedToday) : null,
  ];
  const journalKey = getBackupImportJournalKey(profileId);
  const journalValue = JSON.stringify({
    version: 1,
    targetKeys,
    previousValues,
  });

  try {
    // Persist the rollback journal before the first active-data mutation.
    storage.setItem(journalKey, journalValue);
    if (storage.getItem(journalKey) !== journalValue) {
      throw new Error('Backup import journal could not be verified.');
    }
    for (let index = 0; index < targetKeys.length; index += 1) {
      const nextValue = nextValues[index];
      if (nextValue === null) storage.removeItem(targetKeys[index]);
      else storage.setItem(targetKeys[index], nextValue);
      const actualValue = storage.getItem(targetKeys[index]);
      if (actualValue !== nextValue) {
        throw new Error('Backup import write could not be verified.');
      }
    }
    // Removing the journal is the commit point. If the app closes earlier, next read rolls back.
    storage.removeItem(journalKey);
    if (storage.getItem(journalKey) !== null) {
      throw new Error('Backup import journal could not be cleared.');
    }
  } catch {
    let rollbackFailed = false;
    for (let index = targetKeys.length - 1; index >= 0; index -= 1) {
      try {
        const previousValue = previousValues[index];
        if (previousValue === null) storage.removeItem(targetKeys[index]);
        else storage.setItem(targetKeys[index], previousValue);
      } catch {
        rollbackFailed = true;
      }
    }
    if (!rollbackFailed) {
      try {
        storage.removeItem(journalKey);
      } catch {
        rollbackFailed = true;
      }
    }
    return {
      success: false,
      message: rollbackFailed
        ? 'Uvoz nije uspio i rollback nije dovršen. Sigurnosni zapis je sačuvan; aplikacija će pokušati oporavak pri sljedećem učitavanju. Nemoj brisati lokalne podatke.'
        : 'Uvoz nije uspio. Prethodni podaci uspješno su vraćeni.',
    };
  }

  if (typeof localStorage !== 'undefined' && storage === localStorage) {
    try {
      triggerBackgroundServerSync(profileId);
    } catch {
      // The local import is already committed; sync failure must not roll back valid local data.
    }
  }
  return { success: true, message: 'Sigurnosna kopija uspješno je uvezena.' };
}

const NOV13_BACK_LOG: WorkoutLog = {
  dateKey: '2026-11-13',
  workoutId: 'workout_back_bulletproof_primary_2026-11-13',
  title: 'Bulletproof Leđa & Donji Lanac',
  type: 'back_bulletproof',
  status: 'completed',
  completedAt: '2026-11-13T17:30:00.000Z',
  durationMinutes: 25,
  painRating: 1,
  difficultyFeedback: 'just_right',
  userNotes: 'Odrađen tjedni protokol za kralježnicu, gornja leđa i kukove (prije 6 dana).',
  completedExerciseIds: [
    'back_tibialis_raise',
    'back_deep_calf_raise',
    'back_reverse_step_up',
    'back_full_range_split_squats',
    'back_trap_raise',
    'back_back_extensions',
    'back_hip_flexor_kick_out',
    'back_side_bend',
  ],
  modeUsed: 'standard',
};

function ensureBackNov13LogPresent(profileId: ProfileId): void {
  try {
    const keys = getProfileKeys(profileId);
    if (localStorage.getItem(keys.NOV13_BACK_MIGRATION)) return;

    const rawLogs = localStorage.getItem(keys.LOGS);
    if (!rawLogs) return;
    const logs: WorkoutLog[] = JSON.parse(rawLogs);
    const hasRecentBack = logs.some(
      l => l.type === 'back_bulletproof' && l.status === 'completed' && l.dateKey >= '2026-11-13'
    );

    if (!hasRecentBack) {
      const merged = [NOV13_BACK_LOG, ...logs].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
      localStorage.setItem(keys.LOGS, JSON.stringify(merged));

      const rawProg = localStorage.getItem(keys.PROGRESSION);
      if (rawProg) {
        const prog: UserProgression = JSON.parse(rawProg);
        const completedCount = merged.filter(l => l.status === 'completed').length;
        const backCount = merged.filter(l => l.type === 'back_bulletproof' && l.status === 'completed').length;
        const updatedProg: UserProgression = {
          ...prog,
          backRehabCount: Math.max(prog.backRehabCount || 0, backCount),
          totalWorkoutsCompleted: Math.max(prog.totalWorkoutsCompleted || 0, completedCount),
          lastCompletedDate:
            !prog.lastCompletedDate || prog.lastCompletedDate < '2026-11-13'
              ? '2026-11-13'
              : prog.lastCompletedDate,
          xp: typeof prog.xpBaseline === 'number' ? prog.xp : Math.max(prog.xp || 0, 950),
        };
        localStorage.setItem(keys.PROGRESSION, JSON.stringify(updatedProg));
      }
    }

    localStorage.setItem(keys.NOV13_BACK_MIGRATION, 'true');
  } catch (err) {
    console.warn('Migration check warning:', err);
  }
}

/**
 * Migrates legacy unprefixed localStorage keys to Joža and seeds baseline workouts if empty.
 */
function ensureSeedData(profileId: ProfileId = 'joza'): void {
  try {
    const keys = getProfileKeys(profileId);
    const isSeeded = localStorage.getItem(keys.SEED_FLAG);
    if (isSeeded) {
      ensureBackNov13LogPresent(profileId);
      return;
    }

    // Migrate any existing legacy ossdaily_* localStorage keys first
    const legacyProg = localStorage.getItem(LEGACY_KEYS.PROGRESSION);
    const legacyLogs = localStorage.getItem(LEGACY_KEYS.LOGS);
    const legacyToday = localStorage.getItem(LEGACY_KEYS.DAY_EXERCISES_STATE);

    if (legacyProg && !localStorage.getItem(keys.PROGRESSION)) {
      localStorage.setItem(keys.PROGRESSION, legacyProg);
    }
    if (legacyLogs && !localStorage.getItem(keys.LOGS)) {
      localStorage.setItem(keys.LOGS, legacyLogs);
    }
    if (legacyToday && !localStorage.getItem(keys.DAY_EXERCISES_STATE)) {
      localStorage.setItem(keys.DAY_EXERCISES_STATE, legacyToday);
    }

    const rawExistingLogs = localStorage.getItem(keys.LOGS);
    if (rawExistingLogs) {
      const existing: WorkoutLog[] = JSON.parse(rawExistingLogs);
      if (existing.length > 0) {
        localStorage.setItem(keys.SEED_FLAG, 'true');
        ensureBackNov13LogPresent(profileId);
        return;
      }
    }

    const backLog: WorkoutLog = {
      dateKey: '2026-11-08',
      workoutId: 'workout_back_bulletproof_primary',
      title: 'Bulletproof Leđa & Donji Lanac',
      type: 'back_bulletproof',
      status: 'completed',
      completedAt: '2026-11-08T15:00:00.000Z',
      durationMinutes: 25,
      painRating: 2,
      difficultyFeedback: 'just_right',
      userNotes: 'Odrađen obavezni tjedni protokol za oporavak leđa, tibialis i donji lanac za kralježnicu.',
      completedExerciseIds: [
        'back_tibialis_raise',
        'back_deep_calf_raise',
        'back_reverse_step_up',
        'back_full_range_split_squats',
        'back_trap_raise',
        'back_back_extensions',
        'back_hip_flexor_kick_out',
        'back_side_bend'
      ],
    };

    const walkingLog: WorkoutLog = {
      dateKey: '2026-11-09',
      workoutId: 'walking_challenge_10k_steps_2026-11-09',
      title: 'Dnevni Izazov: 10.000 Koraka (Tata & Beba šetnja)',
      type: 'walking_challenge',
      status: 'completed',
      completedAt: '2026-11-09T18:00:00.000Z',
      durationMinutes: 60,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Uspješno odrađeno 10.000 koraka kroz dan uz kolica i bebu.',
      completedExerciseIds: ['walk_morning', 'walk_afternoon', 'walk_evening'],
    };

    const animalFlowLog: WorkoutLog = {
      dateKey: '2026-11-10',
      workoutId: 'animal_flow_primal_foundations_2026-11-10',
      title: 'Animal Flow: BJJ Primal Kretanje & Trup',
      type: 'animal_flow',
      status: 'completed',
      completedAt: '2026-11-10T17:15:00.000Z',
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Odrađen Animal Flow: medvjeđi stav, rakov most s otvaranjem prsnog koša i BJJ kretnje na tepihu.',
      completedExerciseIds: [
        'af_beast_hold',
        'af_crab_reach',
        'af_side_kick_through',
        'af_scorpion_reach',
        'af_beast_wave'
      ],
    };

    const pushupChallengeLog: WorkoutLog = {
      dateKey: '2026-11-11',
      workoutId: 'challenge_pushup_centurion_2026-11-11',
      title: 'Dnevni Izazov: 100 Sklekova Danas',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-11-11T16:30:00.000Z',
      durationMinutes: 22,
      painRating: 2,
      difficultyFeedback: 'just_right',
      userNotes: 'Uspješno završena stotka sklekova kroz dan! Ostavilo je poštenu upalu prsa i ramena.',
      completedExerciseIds: ['chal_pushups'],
      challengeRepsCompleted: 100,
    };

    const emomLog: WorkoutLog = {
      dateKey: '2026-11-12',
      workoutId: 'emom_16min_dad_engine_2026-11-12',
      title: 'EMOM 16 Min: Trup & Noge protiv Štoperice',
      type: 'emom',
      status: 'completed',
      completedAt: '2026-11-12T18:45:00.000Z',
      durationMinutes: 16,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Odrađen puni EMOM 16 min u 4 kruga! Sklekovi zamijenjeni s Plank izdržajem na podlakticama (40s). Niz od 5 dana!',
      completedExerciseIds: [
        'emom_pushups_minute_replaced_plank',
        'emom_hollow_minute',
        'emom_atg_step_minute',
        'emom_wallsit_minute'
      ],
    };

    localStorage.setItem(
      keys.LOGS,
      JSON.stringify([NOV13_BACK_LOG, emomLog, pushupChallengeLog, animalFlowLog, walkingLog, backLog])
    );
    localStorage.setItem(keys.PROGRESSION, JSON.stringify(getDefaultProgression('joza')));
    localStorage.setItem(keys.SEED_FLAG, 'true');
    localStorage.setItem(keys.NOV13_BACK_MIGRATION, 'true');
  } catch (err) {
    console.error('Error in ensureSeedData:', err);
  }
}
