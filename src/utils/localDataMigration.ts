import { ProfileId, UserProgression, WorkoutLog } from '../types/workout';
import { DEFAULT_USER_EQUIPMENT, normalizeUserEquipmentInventory } from '../data/exerciseCatalog';
import type { TodayState } from './storage';
import { getZagrebDateString } from './dateUtils';
import { sanitizeExerciseFeedbackMap } from './workoutLogSanitizer';

export const BOUND_OWNER_STORAGE_KEY = 'tatafit_bound_owner_uid_v1';
export const PRE_MIGRATION_BACKUP_PREFIX = 'tatafit_pre_migration_backup_';
export const FOREIGN_CACHE_ARCHIVE_PREFIX = 'tatafit_archived_cache_';

export interface BoundOwnerRecord {
  uid: string;
  email: string;
  boundAt: string;
}

export interface LocalDataInspection {
  profileId: ProfileId;
  workoutLogsCount: number;
  benchmarksCount: number;
  readinessCount: number;
  todayActiveItemsCount: number;
  hasCalibration: boolean;
  otherRecordsCount: number;
  legacyFeedbackRecordsCount: number;
  hasAnyLocalData: boolean;
  boundOwner: BoundOwnerRecord | null;
}

export type LocalMigrationDecision =
  | 'matched_uid'
  | 'no_local_data'
  | 'needs_confirmation_unbound'
  | 'needs_confirmation_different_uid';

export interface LocalMigrationEvaluation {
  decision: LocalMigrationDecision;
  inspection: LocalDataInspection;
  targetUid: string;
  targetEmail: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Optional Storage enumeration support; available on browser localStorage. */
  readonly length?: number;
  key?(index: number): string | null;
}

function getLegacyFeedbackStorageKeys(profileId: ProfileId, storage: StorageLike): string[] {
  if (typeof storage.length !== 'number' || typeof storage.key !== 'function') return [];
  const prefix = `tatafit_${profileId}_ex_feedback_`;
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys.sort();
}

function hasMeaningfulProgressionData(prog: Partial<UserProgression>): boolean {
  const numericDefaults: Partial<Record<keyof UserProgression, number>> = {
    calisthenicsLevel: 1,
    runningLevel: 1,
    runningDistanceKm: 1,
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
    xp: 0,
    spentXp: 0,
    restDaysCount: 0,
    streakFreezes: 2,
  };
  const changedNumeric = Object.entries(numericDefaults).some(([key, defaultValue]) => {
    const value = prog[key as keyof UserProgression];
    return typeof value === 'number' && Number.isFinite(value) && value !== defaultValue;
  });
  const equipment = normalizeUserEquipmentInventory(prog.equipmentInventory);
  const defaultEquipment = normalizeUserEquipmentInventory(DEFAULT_USER_EQUIPMENT);
  const equipmentChanged =
    Array.isArray(prog.equipmentInventory) &&
    [...equipment].sort().join('|') !== [...defaultEquipment].sort().join('|');
  const prefs = prog.preferences;
  const preferencesChanged = Boolean(
    prefs && (
      prefs.dadMode !== true ||
      prefs.soundEnabled !== true ||
      prefs.backInjuryAwareness !== true ||
      (prefs.activeTataMode !== undefined && prefs.activeTataMode !== 'standard') ||
      prefs.voiceCuesEnabled !== undefined
    )
  );
  return Boolean(
    changedNumeric ||
    equipmentChanged ||
    preferencesChanged ||
    prog.lastCompletedDate ||
    prog.lastSkippedDate ||
    (prog.xpBaseline ?? 0) > 0 ||
    Object.keys(prog.xpLedger || {}).length > 0 ||
    (prog.xpLegacyLogKeys?.length || 0) > 0 ||
    prog.xpLegacyCutoffDate ||
    prog.xpMigratedAt ||
    (prog.completionEventIds?.length || 0) > 0 ||
    (prog.redeemedRewardIds?.length || 0) > 0 ||
    (prog.unlockedBadges?.length || 0) > 0
  );
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // ignore
  }
  return null;
}

export function getProfileStorageKeysForMigration(profileId: ProfileId = 'joza') {
  return {
    PROGRESSION: `tatafit_${profileId}_progression_v1`,
    LOGS: `tatafit_${profileId}_logs_v1`,
    TODAY: `tatafit_${profileId}_today_v1`,
    SEED_FLAG: `tatafit_${profileId}_seed_v1`,
    NOV13_BACK_MIGRATION: `tatafit_${profileId}_back_2026_11_13_v1`,
  };
}

export function getBoundLocalOwner(storage: StorageLike | null = getDefaultStorage()): BoundOwnerRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BOUND_OWNER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BoundOwnerRecord>;
    if (typeof parsed?.uid === 'string' && parsed.uid.trim()) {
      return {
        uid: parsed.uid.trim(),
        email: typeof parsed.email === 'string' ? parsed.email.trim() : '',
        boundAt: typeof parsed.boundAt === 'string' ? parsed.boundAt : new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function bindLocalCacheToUid(
  uid: string,
  email: string,
  storage: StorageLike | null = getDefaultStorage()
): BoundOwnerRecord | null {
  if (!storage || !uid.trim()) return null;
  const record: BoundOwnerRecord = {
    uid: uid.trim(),
    email: (email || '').trim(),
    boundAt: new Date().toISOString(),
  };
  try {
    storage.setItem(BOUND_OWNER_STORAGE_KEY, JSON.stringify(record));
    return record;
  } catch {
    return null;
  }
}

export function clearBoundLocalOwner(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(BOUND_OWNER_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Inspects RAW localStorage WITHOUT triggering `ensureSeedData()`, so a fresh browser
 * with empty localStorage is accurately reported as `hasAnyLocalData: false`.
 */
export function inspectLocalProfileData(
  profileId: ProfileId = 'joza',
  storage: StorageLike | null = getDefaultStorage()
): LocalDataInspection {
  const boundOwner = getBoundLocalOwner(storage);
  if (!storage) {
    return {
      profileId,
      workoutLogsCount: 0,
      benchmarksCount: 0,
      readinessCount: 0,
      todayActiveItemsCount: 0,
      hasCalibration: false,
      otherRecordsCount: 0,
      legacyFeedbackRecordsCount: 0,
      hasAnyLocalData: false,
      boundOwner,
    };
  }

  const keys = getProfileStorageKeysForMigration(profileId);
  let workoutLogsCount = 0;
  let benchmarksCount = 0;
  let readinessCount = 0;
  let todayActiveItemsCount = 0;
  let hasCalibration = false;
  let hasCustomProgressionProgress = false;
  const legacyFeedbackKeys = getLegacyFeedbackStorageKeys(profileId, storage);

  try {
    const rawLogs = storage.getItem(keys.LOGS) || storage.getItem('ossdaily_logs_v1');
    if (rawLogs) {
      const parsed = JSON.parse(rawLogs);
      if (Array.isArray(parsed)) {
        workoutLogsCount = parsed.length;
      }
    }
  } catch {
    // ignore malformed local logs
  }

  try {
    const rawProg = storage.getItem(keys.PROGRESSION) || storage.getItem('ossdaily_progression_v1');
    if (rawProg) {
      const prog = JSON.parse(rawProg) as Partial<UserProgression>;
      if (Array.isArray(prog?.benchmarkHistory)) {
        benchmarksCount = prog.benchmarkHistory.length;
      }
      if (prog?.readinessHistory && typeof prog.readinessHistory === 'object') {
        readinessCount = Object.keys(prog.readinessHistory).length;
      }
      if (prog?.pushupRegressionCalibration && typeof prog.pushupRegressionCalibration === 'object') {
        hasCalibration = true;
      }
      hasCustomProgressionProgress = hasMeaningfulProgressionData(prog || {});
    }
  } catch {
    // ignore malformed progression
  }

  try {
    const rawToday = storage.getItem(keys.TODAY) || storage.getItem('ossdaily_today_exercises_v1');
    if (rawToday) {
      const ts = JSON.parse(rawToday) as Partial<TodayState>;
      const completed = Array.isArray(ts?.completedExerciseIds) ? ts.completedExerciseIds.length : 0;
      const reps = ts?.exerciseReps ? Object.keys(ts.exerciseReps).length : 0;
      const sets = ts?.exerciseSets ? Object.keys(ts.exerciseSets).length : 0;
      const fb = ts?.exerciseFeedback ? Object.keys(ts.exerciseFeedback).length : 0;
      const skipped = Array.isArray(ts?.skippedExerciseIds) ? ts.skippedExerciseIds.length : 0;
      const replacements = ts?.exerciseReplacements ? Object.keys(ts.exerciseReplacements).length : 0;
      const swaps = ts?.customWorkoutSwap || ts?.customAiWorkout ? 1 : 0;
      const session = ts?.sessionStartedAt ? 1 : 0;
      const warmup = ts?.warmupCompleted ? 1 : 0;
      const workout = ts?.workoutId ? 1 : 0;
      todayActiveItemsCount = completed + skipped + reps + sets + fb + replacements + swaps + session + warmup + workout;
    }
  } catch {
    // ignore malformed today state
  }

  const legacyFeedbackRecordsCount = legacyFeedbackKeys.length;
  const otherRecordsCount =
    benchmarksCount + readinessCount + todayActiveItemsCount + (hasCalibration ? 1 : 0) + legacyFeedbackRecordsCount;
  const hasAnyLocalData =
    workoutLogsCount > 0 || otherRecordsCount > 0 || hasCustomProgressionProgress;

  return {
    profileId,
    workoutLogsCount,
    benchmarksCount,
    readinessCount,
    todayActiveItemsCount,
    hasCalibration,
    otherRecordsCount,
    legacyFeedbackRecordsCount,
    hasAnyLocalData,
    boundOwner,
  };
}

/**
 * Evaluates whether local browser data may be synced directly or requires explicit user confirmation.
 * NEVER allows silent auto-merge of unbound local data or cross-UID account contamination.
 */
export function evaluateLocalMigrationState(
  profileId: ProfileId,
  targetUser: { uid: string; email?: string | null },
  storage: StorageLike | null = getDefaultStorage()
): LocalMigrationEvaluation {
  const inspection = inspectLocalProfileData(profileId, storage);
  const targetUid = targetUser.uid;
  const targetEmail = (targetUser.email || '').trim();

  if (inspection.boundOwner && inspection.boundOwner.uid === targetUid) {
    return {
      decision: 'matched_uid',
      inspection,
      targetUid,
      targetEmail,
    };
  }

  if (inspection.boundOwner && inspection.boundOwner.uid !== targetUid) {
    // Even if local counts happen to be 0, if cache was bound to another UID and has any data,
    // require explicit user decision (blocking any cross-account merge).
    if (inspection.hasAnyLocalData) {
      return {
        decision: 'needs_confirmation_different_uid',
        inspection,
        targetUid,
        targetEmail,
      };
    }
    return {
      decision: 'no_local_data',
      inspection,
      targetUid,
      targetEmail,
    };
  }

  if (!inspection.hasAnyLocalData) {
    return {
      decision: 'no_local_data',
      inspection,
      targetUid,
      targetEmail,
    };
  }

  return {
    decision: 'needs_confirmation_unbound',
    inspection,
    targetUid,
    targetEmail,
  };
}

/**
 * Creates a non-destructive pre-migration backup snapshot in localStorage before any cloud sync or archive.
 */
export function createPreMigrationLocalBackup(
  profileId: ProfileId,
  reason: string,
  storage: StorageLike | null = getDefaultStorage()
): string | null {
  if (!storage) return null;
  const keys = getProfileStorageKeysForMigration(profileId);
  const snapshot = {
    profileId,
    reason,
    createdAt: new Date().toISOString(),
    boundOwner: getBoundLocalOwner(storage),
    progressionRaw: storage.getItem(keys.PROGRESSION),
    logsRaw: storage.getItem(keys.LOGS),
    todayRaw: storage.getItem(keys.TODAY),
    legacyFeedbackEntries: getLegacyFeedbackStorageKeys(profileId, storage).map(key => ({ key, value: storage.getItem(key) })),
  };
  const backupKey = `${PRE_MIGRATION_BACKUP_PREFIX}${profileId}_${Date.now()}`;
  try {
    storage.setItem(backupKey, JSON.stringify(snapshot));
    storage.setItem(`${PRE_MIGRATION_BACKUP_PREFIX}${profileId}_latest`, JSON.stringify(snapshot));
    return backupKey;
  } catch {
    return null;
  }
}

/**
 * Non-destructively archives active local cache under a tagged archive key and clears active
 * profile keys so a newly signed-in Google account starts clean from Firestore without merging
 * another account's or rejected local data.
 */
export function archiveAndClearActiveLocalCache(
  profileId: ProfileId,
  archiveTag: string,
  storage: StorageLike | null = getDefaultStorage()
): string | null {
  if (!storage) return null;
  const keys = getProfileStorageKeysForMigration(profileId);
  const safeTag = archiveTag.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'local';
  const archiveKey = `${FOREIGN_CACHE_ARCHIVE_PREFIX}${profileId}_${safeTag}_${Date.now()}`;

  const snapshot = {
    profileId,
    archiveTag: safeTag,
    archivedAt: new Date().toISOString(),
    boundOwner: getBoundLocalOwner(storage),
    progressionRaw: storage.getItem(keys.PROGRESSION),
    logsRaw: storage.getItem(keys.LOGS),
    todayRaw: storage.getItem(keys.TODAY),
    legacyProgressionRaw: storage.getItem('ossdaily_progression_v1'),
    legacyLogsRaw: storage.getItem('ossdaily_logs_v1'),
    legacyTodayRaw: storage.getItem('ossdaily_today_exercises_v1'),
    legacyFeedbackEntries: getLegacyFeedbackStorageKeys(profileId, storage).map(key => ({ key, value: storage.getItem(key) })),
  };

  const serializedSnapshot = JSON.stringify(snapshot);

  try {
    storage.setItem(archiveKey, serializedSnapshot);
    if (storage.getItem(archiveKey) !== serializedSnapshot) {
      return null;
    }
  } catch {
    // Clear active cache only if full archive write succeeded; never wipe silently on storage failure
    return null;
  }

  try {
    storage.removeItem(keys.PROGRESSION);
    storage.removeItem(keys.LOGS);
    storage.removeItem(keys.TODAY);
    storage.removeItem(keys.SEED_FLAG);
    storage.removeItem(keys.NOV13_BACK_MIGRATION);
    storage.removeItem('ossdaily_progression_v1');
    storage.removeItem('ossdaily_logs_v1');
    storage.removeItem('ossdaily_today_exercises_v1');
    for (const key of getLegacyFeedbackStorageKeys(profileId, storage)) {
      storage.removeItem(key);
    }
    storage.removeItem(BOUND_OWNER_STORAGE_KEY);
    const remainingKeys = [
      keys.PROGRESSION, keys.LOGS, keys.TODAY, keys.SEED_FLAG, keys.NOV13_BACK_MIGRATION,
      'ossdaily_progression_v1', 'ossdaily_logs_v1', 'ossdaily_today_exercises_v1',
      ...getLegacyFeedbackStorageKeys(profileId, storage), BOUND_OWNER_STORAGE_KEY,
    ];
    if (remainingKeys.some(key => storage.getItem(key) !== null)) return null;
  } catch {
    // The verified archive remains available; block cloud-only switching if active-key cleanup was incomplete.
    return null;
  }

  return archiveKey;
}

/**
 * Reads raw local records (without triggering demo seed data) for explicit user-confirmed migration.
 */
export function readRawLocalDataForMigration(
  profileId: ProfileId,
  storage: StorageLike | null = getDefaultStorage(),
  targetDateKey: string = getZagrebDateString()
): {
  progression: Partial<UserProgression> | null;
  workoutLogs: WorkoutLog[];
  todayState: Partial<TodayState> | null;
} {
  if (!storage) {
    return { progression: null, workoutLogs: [], todayState: null };
  }
  const keys = getProfileStorageKeysForMigration(profileId);
  let progression: Partial<UserProgression> | null = null;
  let workoutLogs: WorkoutLog[] = [];
  let todayState: Partial<TodayState> | null = null;

  try {
    const rawProg = storage.getItem(keys.PROGRESSION) || storage.getItem('ossdaily_progression_v1');
    if (rawProg) progression = JSON.parse(rawProg);
  } catch {}

  try {
    const rawLogs = storage.getItem(keys.LOGS) || storage.getItem('ossdaily_logs_v1');
    if (rawLogs) {
      const parsed = JSON.parse(rawLogs);
      if (Array.isArray(parsed)) workoutLogs = parsed;
    }
  } catch {}

  try {
    const rawToday = storage.getItem(keys.TODAY) || storage.getItem('ossdaily_today_exercises_v1');
    if (rawToday) {
      const parsed = JSON.parse(rawToday);
      if (parsed && typeof parsed === 'object' && parsed.dateKey === targetDateKey) {
        todayState = parsed;
      }
    }
  } catch {}

  // Older releases stored today's exercise feedback in a separate per-date key.
  // Bring only the target date into the active migration payload; older dates belong in WorkoutLogs.
  try {
    const legacyFeedbackRaw = storage.getItem(`tatafit_${profileId}_ex_feedback_${targetDateKey}`);
    if (legacyFeedbackRaw) {
      const legacyFeedback = sanitizeExerciseFeedbackMap(JSON.parse(legacyFeedbackRaw));
      if (Object.keys(legacyFeedback).length > 0) {
        const currentFeedback = sanitizeExerciseFeedbackMap(todayState?.exerciseFeedback);
        todayState = {
          ...(todayState || {}),
          dateKey: targetDateKey,
          exerciseFeedback: { ...legacyFeedback, ...currentFeedback },
        };
      }
    }
  } catch {}

  return { progression, workoutLogs, todayState };
}
