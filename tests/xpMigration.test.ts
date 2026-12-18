import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { terminate } from 'firebase/firestore';

import { db } from '../src/firebase';
import { UserProgression, WorkoutLog } from '../src/types/workout';
import {
  getDefaultProgression,
  loadProgression,
  loadWorkoutLogs,
  migrateLocalProfileXpLite,
  saveWorkoutLog,
  setCloudPrimaryActive,
} from '../src/utils/storage';
import {
  applyXpReconciliation,
  computeXpReconciliation,
  getWorkoutLogKey,
  isXpMigrationInitialized,
} from '../src/utils/xpEngine';
import { processWorkoutCompletion } from '../src/utils/progressionEngine';
import {
  mergeCloudAndLocalData,
  sanitizeProgressionForFirestore,
} from '../src/utils/cloudSync';

after(async () => {
  await terminate(db);
});

class MemoryStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  clear(): void {
    this.store.clear();
  }
}

function setupMockBrowserStorage(): MemoryStorage {
  const ls = new MemoryStorage();
  const ss = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: ls,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: ss,
    configurable: true,
    writable: true,
  });
  setCloudPrimaryActive(true); // avoid background fetch timers in tests
  return ls;
}

function addDays(baseIsoDate: string, days: number): string {
  const [y, m, d] = baseIsoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function makeCompletedLog(
  dateKey: string,
  workoutId: string,
  overrides: Partial<WorkoutLog> = {}
): WorkoutLog {
  return {
    schemaVersion: 2,
    dateKey,
    workoutId,
    title: 'Snaga A – Donji Dio',
    type: 'strength_a',
    status: 'completed',
    completedAt: `${dateKey}T17:00:00.000Z`,
    durationMinutes: 25,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    plannedExerciseIds: ['ex_1', 'ex_2', 'ex_3', 'ex_4'],
    completedExerciseIds: ['ex_1', 'ex_2', 'ex_3', 'ex_4'],
    modeUsed: 'standard',
    ...overrides,
  };
}

function seedRawLocalProfile(
  ls: MemoryStorage,
  progression: Partial<UserProgression>,
  logs: WorkoutLog[]
): void {
  ls.setItem('tatafit_joza_seed_v1', 'true');
  ls.setItem('tatafit_joza_back_2026_11_13_v1', 'true');
  ls.setItem('tatafit_joza_progression_v1', JSON.stringify(progression));
  ls.setItem('tatafit_joza_logs_v1', JSON.stringify(logs));
}

// ============================================================================
// 1. Postojeći profil s 2.500 XP i bez novih XP Lite polja
// ============================================================================

test('M1. Existing profile with 2,500 XP and no XP Lite fields preserves balance without retroactive XP', () => {
  const ls = setupMockBrowserStorage();

  // Default progression must NEVER pre-seed migration markers
  const def = getDefaultProgression('joza');
  assert.equal(def.xpBaseline, undefined);
  assert.equal(def.xpLedger, undefined);
  assert.equal(def.xpLegacyLogKeys, undefined);
  assert.equal(def.xpLegacyCutoffDate, undefined);

  const oldLogs = Array.from({ length: 15 }, (_, idx) => {
    const dk = addDays('2026-10-01', idx * 2);
    return makeCompletedLog(dk, `legacy_str_${idx}`);
  });

  seedRawLocalProfile(
    ls,
    {
      ...def,
      xp: 2500,
      totalWorkoutsCompleted: 15,
      lastCompletedDate: oldLogs[oldLogs.length - 1].dateKey,
    },
    oldLogs
  );

  // Loading before migration must NOT inject xpBaseline: 950 or overwrite xp
  const loadedBefore = loadProgression('joza');
  assert.equal(loadedBefore.xp, 2500);
  assert.equal(loadedBefore.xpBaseline, undefined);
  assert.equal(isXpMigrationInitialized(loadedBefore), false);

  // Controlled one-time migration
  const firstMigration = migrateLocalProfileXpLite('joza');
  assert.equal(firstMigration.migrated, true);
  assert.equal(firstMigration.progression.xp, 2500);
  assert.equal(firstMigration.progression.xpBaseline, 2500);
  assert.deepEqual(firstMigration.progression.xpLedger, {});

  // Re-loading from localStorage confirms persistence & zero retroactive XP
  const loadedAfter = loadProgression('joza');
  const recon = computeXpReconciliation(loadedAfter, loadWorkoutLogs('joza'));
  assert.equal(loadedAfter.xp, 2500);
  assert.equal(loadedAfter.xpBaseline, 2500);
  assert.equal(recon.earnedLedgerXp, 0);
  assert.equal(recon.totalXp, 2500);
});

// ============================================================================
// 2. Postojeći profil s 950 XP (ne smije se zamijeniti default vrijednostima)
// ============================================================================

test('M2. Existing user with 950 XP keeps their actual history and is not overwritten by generic defaults', () => {
  const ls = setupMockBrowserStorage();
  const def = getDefaultProgression('joza');

  const userOwnLogs = Array.from({ length: 8 }, (_, idx) => {
    const dk = addDays('2026-11-15', idx);
    return makeCompletedLog(dk, `real_user_workout_${idx}`);
  });

  seedRawLocalProfile(
    ls,
    {
      ...def,
      xp: 950,
      totalWorkoutsCompleted: 8,
      lastCompletedDate: '2026-11-22',
    },
    userOwnLogs
  );

  const loadedBefore = loadProgression('joza');
  assert.equal(loadedBefore.xp, 950);
  assert.equal(loadedBefore.xpBaseline, undefined);
  assert.equal(loadedBefore.xpLegacyLogKeys, undefined);

  const migrated = migrateLocalProfileXpLite('joza');
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.progression.xp, 950);
  assert.equal(migrated.progression.xpBaseline, 950);
  assert.equal(migrated.progression.xpLegacyCutoffDate, '2026-11-22');
  assert.deepEqual(migrated.progression.xpLegacyLogKeys, ['2026-11-22__real_user_workout_7']);
  // Zero retroactive XP on any of the user's 8 real logs
  assert.deepEqual(migrated.progression.xpLedger, {});
});

// ============================================================================
// 3. Profil koji već ima xpBaseline, xpLedger i xpLegacyLogKeys
// ============================================================================

test('M3. Already migrated profile with xpBaseline, xpLedger, and xpLegacyLogKeys does NOT re-migrate', () => {
  const ls = setupMockBrowserStorage();
  const def = getDefaultProgression('joza');

  const oldLog = makeCompletedLog('2026-11-20', 'old_strength_1');
  const postMigLog = makeCompletedLog('2026-12-10', 'post_mig_strength_1');
  const oldKey = getWorkoutLogKey(oldLog);

  seedRawLocalProfile(
    ls,
    {
      ...def,
      xp: 1920,
      xpBaseline: 1800,
      xpLedger: { [`act:${getWorkoutLogKey(postMigLog)}`]: 120 },
      xpLegacyLogKeys: [oldKey],
      lastCompletedDate: '2026-12-10',
    },
    [postMigLog, oldLog]
  );

  const res = migrateLocalProfileXpLite('joza');
  assert.equal(res.migrated, false);
  assert.equal(res.progression.xpBaseline, 1800);
  assert.equal(res.progression.xp, 1920);
  assert.deepEqual(res.progression.xpLegacyLogKeys, [oldKey]);

  // Re-running reconciliation preserves baseline and ledger intact
  const recon = applyXpReconciliation(res.progression, [postMigLog, oldLog]);
  assert.equal(recon.updatedProgression.xpBaseline, 1800);
  assert.equal(recon.updatedProgression.xp, 1920);
  assert.equal(recon.xpDelta, 0);
});

// ============================================================================
// 4. Profil s više od 500 starih WorkoutLog zapisa
// ============================================================================

test('M4. Profile with >500 legacy WorkoutLogs (650 logs) awards zero retroactive XP even after Firestore sanitization', () => {
  const ls = setupMockBrowserStorage();
  const def = getDefaultProgression('joza');

  const logs650: WorkoutLog[] = Array.from({ length: 650 }, (_, idx) => {
    const dk = addDays('2025-01-01', idx);
    return makeCompletedLog(dk, `hist_w_${idx}`);
  });
  const latestDate = logs650[logs650.length - 1].dateKey; // 2026-10-12

  seedRawLocalProfile(
    ls,
    {
      ...def,
      xp: 4200,
      totalWorkoutsCompleted: 650,
      lastCompletedDate: latestDate,
    },
    logs650
  );

  const mig = migrateLocalProfileXpLite('joza');
  assert.equal(mig.migrated, true);
  assert.equal(mig.progression.xp, 4200);
  assert.equal(mig.progression.xpBaseline, 4200);
  assert.equal(mig.progression.xpLegacyCutoffDate, latestDate);
  // Only boundary-day key stored -> tiny array, never truncated by 500 limit!
  assert.equal(mig.progression.xpLegacyLogKeys?.length, 1);
  assert.deepEqual(mig.progression.xpLedger, {});

  // Firestore sanitization round-trip + cloud merge with ALL 650 logs
  const sanitizedForCloud = sanitizeProgressionForFirestore(mig.progression) as Partial<UserProgression>;
  assert.equal(sanitizedForCloud.xpBaseline, 4200);
  assert.equal(sanitizedForCloud.xpLegacyCutoffDate, latestDate);

  const emptyToday = {
    dateKey: '2026-12-18',
    workoutId: null,
    completedExerciseIds: [],
    exerciseReps: {},
  };
  const synced = mergeCloudAndLocalData(
    mig.progression,
    logs650,
    emptyToday,
    sanitizedForCloud,
    logs650,
    emptyToday
  );
  assert.equal(synced.progression.xp, 4200);
  assert.equal(synced.progression.xpBaseline, 4200);
  assert.deepEqual(synced.progression.xpLedger, {});

  // Also test pre-3B.1.1 profile that already stored 600 keys in xpLegacyLogKeys without xpLegacyCutoffDate
  const legacyPreCompactProg: UserProgression = {
    ...def,
    xp: 3500,
    xpBaseline: 3500,
    xpLedger: {},
    xpLegacyLogKeys: logs650.slice(0, 600).map(getWorkoutLogKey),
  };
  const compactedCloud = sanitizeProgressionForFirestore(legacyPreCompactProg) as Partial<UserProgression>;
  assert.ok(typeof compactedCloud.xpLegacyCutoffDate === 'string');
  assert.ok((compactedCloud.xpLegacyLogKeys?.length || 0) <= 500);
  const afterCompactedSync = mergeCloudAndLocalData(
    { ...def, xp: 950 },
    [],
    emptyToday,
    compactedCloud,
    logs650.slice(0, 600),
    emptyToday
  );
  assert.equal(afterCompactedSync.progression.xp, 3500);
  assert.equal(afterCompactedSync.progression.xpBaseline, 3500);

  // Extreme synthetic edge case: 550 legacy logs all sharing the exact same dateKey
  const sameDay550: WorkoutLog[] = Array.from({ length: 550 }, (_, idx) =>
    makeCompletedLog('2026-10-12', `same_day_${idx}`, {
      completedAt: `2026-10-12T10:${String(Math.floor(idx / 60)).padStart(2, '0')}:${String(idx % 60).padStart(2, '0')}.000Z`,
    })
  );
  const sameDayUnmig: UserProgression = { ...def, xp: 3000 };
  const sameDayMig = applyXpReconciliation(sameDayUnmig, sameDay550).updatedProgression;
  assert.equal(sameDayMig.xp, 3000);
  assert.equal(sameDayMig.xpBaseline, 3000);
  assert.deepEqual(sameDayMig.xpLedger, {});
  const sameDaySanitized = sanitizeProgressionForFirestore(sameDayMig) as Partial<UserProgression>;
  const sameDayAfterSync = mergeCloudAndLocalData(
    sameDayMig,
    sameDay550,
    emptyToday,
    sameDaySanitized,
    sameDay550,
    emptyToday
  );
  assert.equal(sameDayAfterSync.progression.xp, 3000);
});

// ============================================================================
// 5. Ponovljena lokalna i cloud sinkronizacija
// ============================================================================

test('M5. Repeated local migrations and repeated cloud syncs keep XP balance and baseline stable', () => {
  const ls = setupMockBrowserStorage();
  const def = getDefaultProgression('joza');

  const oldLogs = [
    makeCompletedLog('2026-11-01', 'old_1'),
    makeCompletedLog('2026-11-03', 'old_2'),
    makeCompletedLog('2026-11-05', 'old_3'),
  ];
  seedRawLocalProfile(ls, { ...def, xp: 2100, lastCompletedDate: '2026-11-05' }, oldLogs);

  const m1 = migrateLocalProfileXpLite('joza');
  const m2 = migrateLocalProfileXpLite('joza');
  const m3 = migrateLocalProfileXpLite('joza');

  assert.equal(m1.migrated, true);
  assert.equal(m2.migrated, false);
  assert.equal(m3.migrated, false);
  assert.equal(m3.progression.xp, 2100);
  assert.equal(m3.progression.xpBaseline, 2100);

  const emptyToday = {
    dateKey: '2026-12-18',
    workoutId: null,
    completedExerciseIds: [],
    exerciseReps: {},
  };

  let curProg = m3.progression;
  let curLogs = oldLogs;
  for (let i = 0; i < 4; i++) {
    const cloudSnap = sanitizeProgressionForFirestore(curProg) as Partial<UserProgression>;
    const merged = mergeCloudAndLocalData(curProg, curLogs, emptyToday, cloudSnap, curLogs, emptyToday);
    curProg = merged.progression;
    curLogs = merged.workoutLogs;
    assert.equal(curProg.xpBaseline, 2100);
    assert.equal(curProg.xp, 2100);
  }
});

// ============================================================================
// 6. Novi trening nakon migracije dobiva ispravan XP
// ============================================================================

test('M6. New workouts after migration (future day, same cutoff day, and post-migration retroactive day) earn exact XP', () => {
  const ls = setupMockBrowserStorage();
  const def = getDefaultProgression('joza');

  const logs600: WorkoutLog[] = Array.from({ length: 600 }, (_, idx) => {
    const dk = addDays('2025-01-01', idx);
    return makeCompletedLog(dk, `old_${idx}`);
  });
  const cutoffDate = logs600[logs600.length - 1].dateKey; // 2026-08-23

  seedRawLocalProfile(
    ls,
    { ...def, xp: 2500, totalWorkoutsCompleted: 600, lastCompletedDate: cutoffDate },
    logs600
  );

  const migrated = migrateLocalProfileXpLite('joza').progression;
  assert.equal(migrated.xp, 2500);
  assert.equal(migrated.xpBaseline, 2500);

  // 6a. New full strength workout on a later date (+120 XP)
  const newStrength = makeCompletedLog('2026-12-18', 'strength_a_2026-12-18', {
    completedAt: new Date().toISOString(),
  });
  const logsAfter1 = saveWorkoutLog(newStrength, 'joza');
  const comp1 = processWorkoutCompletion(
    'strength_a',
    newStrength.workoutId,
    'just_right',
    1,
    migrated,
    logsAfter1,
    'standard',
    newStrength.completedExerciseIds,
    newStrength.dateKey
  );
  assert.equal(comp1.updatedProgression.xpBaseline, 2500);
  assert.equal(comp1.updatedProgression.xp, 2620);

  // 6b. New Tata Mode session logged on the EXACT same cutoffDate (different workoutId -> +30 XP for 5 min)
  const sameDayTata: WorkoutLog = {
    schemaVersion: 2,
    dateKey: cutoffDate,
    workoutId: `tata_micro_mobility_reset_5m_${cutoffDate}_1`,
    title: 'Tata Mode: Mobility Reset (5 min)',
    type: 'hip_mobility',
    status: 'completed',
    completedAt: new Date().toISOString(),
    durationMinutes: 5,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    modeUsed: 'micro',
    plannedExerciseIds: ['tm1', 'tm2', 'tm3'],
    completedExerciseIds: ['tm1', 'tm2', 'tm3'],
    performedExercises: [
      { exerciseId: 'tm1', name: 'T1', status: 'completed', plannedSets: 1, actualCount: 10 },
      { exerciseId: 'tm2', name: 'T2', status: 'completed', plannedSets: 1, actualCount: 10 },
      { exerciseId: 'tm3', name: 'T3', status: 'completed', plannedSets: 1, actualCount: 10 },
    ],
  };
  const afterTata = applyXpReconciliation(comp1.updatedProgression, [sameDayTata, ...logsAfter1]);
  assert.equal(afterTata.updatedProgression.xpBaseline, 2500);
  assert.equal(afterTata.updatedProgression.xp, 2650); // 2500 + 120 + 30

  // 6c. Retroactive calendar workout logged AFTER migration for an earlier date (completedAt > xpMigratedAt -> +65 XP mobility)
  const futureTimestamp = new Date(Date.now() + 5000).toISOString();
  const retroMobility = makeCompletedLog('2026-08-20', 'retro_mob_2026-08-20', {
    type: 'back_bulletproof',
    completedAt: futureTimestamp,
  });
  const afterRetro = applyXpReconciliation(afterTata.updatedProgression, [
    retroMobility,
    sameDayTata,
    ...logsAfter1,
  ]);
  assert.equal(afterRetro.updatedProgression.xpBaseline, 2500);
  assert.equal(afterRetro.updatedProgression.xp, 2715); // 2500 + 120 + 30 + 65
});

// ============================================================================
// 7. Profil koji postoji samo lokalno i profil koji koristi Firebase
// ============================================================================

test('M7. Local-only profile AND Firebase cloud profile (including fresh local seed vs 2500 XP cloud) both migrate safely', () => {
  const ls = setupMockBrowserStorage();
  const def = getDefaultProgression('joza');
  const emptyToday = {
    dateKey: '2026-12-18',
    workoutId: null,
    completedExerciseIds: [],
    exerciseReps: {},
  };

  // 7a. Local-only user (no Firebase): migrates cleanly and persists locally
  const localOnlyLogs = [
    makeCompletedLog('2026-12-01', 'local_1'),
    makeCompletedLog('2026-12-03', 'local_2'),
  ];
  seedRawLocalProfile(ls, { ...def, xp: 1400, lastCompletedDate: '2026-12-03' }, localOnlyLogs);
  const localMig = migrateLocalProfileXpLite('joza');
  assert.equal(localMig.migrated, true);
  assert.equal(localMig.progression.xp, 1400);
  assert.equal(localMig.progression.xpBaseline, 1400);

  // 7b. Firebase user signing in on a fresh device whose localStorage already migrated a 950 XP seed,
  // while Firebase has their real UNMIGRATED 2,500 XP profile and 40 old cloud logs!
  const freshSeedLocalMigrated: UserProgression = {
    ...def,
    xp: 950,
    xpBaseline: 950,
    xpLedger: {},
    xpLegacyCutoffDate: '2026-11-13',
    xpLegacyLogKeys: ['2026-11-13__workout_back_bulletproof_primary_2026-11-13'],
  };
  const cloudLogs40 = Array.from({ length: 40 }, (_, idx) => {
    const dk = addDays('2026-10-01', idx);
    return makeCompletedLog(dk, `cloud_old_${idx}`);
  });
  const unmigratedCloudProg: Partial<UserProgression> = {
    ...def,
    xp: 2500,
    totalWorkoutsCompleted: 40,
    lastCompletedDate: cloudLogs40[cloudLogs40.length - 1].dateKey,
  };

  const mergedCloudFirst = mergeCloudAndLocalData(
    freshSeedLocalMigrated,
    [],
    emptyToday,
    unmigratedCloudProg,
    cloudLogs40,
    emptyToday
  );
  // MUST preserve 2,500 XP (NOT drop to 950!) and give 0 retroactive XP to the 40 cloud logs!
  assert.equal(mergedCloudFirst.progression.xp, 2500);
  assert.equal(mergedCloudFirst.progression.xpBaseline, 2500);
  assert.deepEqual(mergedCloudFirst.progression.xpLedger, {});

  // 7c. Already-migrated Firebase profile syncing onto an unmigrated fresh device (950 XP local, no baseline)
  const postCloudWorkout = makeCompletedLog('2026-12-18', 'cloud_new_1', {
    completedAt: new Date(Date.now() + 2000).toISOString(),
  });
  const migratedCloudWithNew = applyXpReconciliation(mergedCloudFirst.progression, [
    postCloudWorkout,
    ...cloudLogs40,
  ]).updatedProgression;
  assert.equal(migratedCloudWithNew.xp, 2620);
  assert.equal(migratedCloudWithNew.xpBaseline, 2500);

  const unmigratedFreshLocal: UserProgression = { ...def, xp: 950 };
  const mergedNewDevice = mergeCloudAndLocalData(
    unmigratedFreshLocal,
    [],
    emptyToday,
    sanitizeProgressionForFirestore(migratedCloudWithNew) as Partial<UserProgression>,
    [postCloudWorkout, ...cloudLogs40],
    emptyToday
  );
  assert.equal(mergedNewDevice.progression.xpBaseline, 2500);
  assert.equal(mergedNewDevice.progression.xp, 2620);
});

// ============================================================================
// 8. Rubni slučaj: >500 starih treninga istog graničnog datuma bez xpMigratedAt
// ============================================================================

test('M8. >500 legacy logs on the exact same cutoff date without xpMigratedAt remain legacy with zero retroactive XP', () => {
  const def = getDefaultProgression('joza');
  const sameDay = '2026-08-23';

  const sameDayLogs: WorkoutLog[] = Array.from({ length: 550 }, (_, idx) =>
    makeCompletedLog(sameDay, `same_day_old_${idx}`, {
      completedAt: `${sameDay}T10:00:00.000Z`,
    })
  );

  // Pre-3B.1.1 profile with >500 same-day legacy keys and NO xpMigratedAt
  const preCompactProg: UserProgression = {
    ...def,
    xp: 2500,
    xpBaseline: 2500,
    xpLedger: {},
    xpLegacyLogKeys: sameDayLogs.map(getWorkoutLogKey),
    xpLegacyCutoffDate: undefined,
    xpMigratedAt: undefined,
  };

  // Sanitization triggers compactLegacyKeysForStorage (>500 keys on sameDay -> xpLegacyLogKeys: [], xpLegacyCutoffDate: sameDay)
  const sanitized = sanitizeProgressionForFirestore(preCompactProg);
  assert.equal((sanitized.xpLegacyLogKeys as string[]).length, 0);
  assert.equal(sanitized.xpLegacyCutoffDate, sameDay);
  assert.equal(sanitized.xpMigratedAt, undefined);

  const reloadedAfterCompact: UserProgression = {
    ...def,
    ...(sanitized as Partial<UserProgression>),
  };

  // All 550 same-day old logs MUST remain legacy and receive 0 retroactive XP
  const rec = applyXpReconciliation(reloadedAfterCompact, sameDayLogs);
  assert.equal(rec.updatedProgression.xpBaseline, 2500);
  assert.equal(rec.updatedProgression.xp, 2500);
  assert.deepEqual(rec.reconciliation.xpLedger, {});

  // A new workout on a later date still earns exact XP (+120 XP)
  const nextDayWorkout = makeCompletedLog('2026-08-24', 'new_after_cutoff_1', {
    completedAt: '2026-08-24T12:00:00.000Z',
  });
  const recWithNew = applyXpReconciliation(rec.updatedProgression, [
    nextDayWorkout,
    ...sameDayLogs,
  ]);
  assert.equal(recWithNew.updatedProgression.xpBaseline, 2500);
  assert.equal(recWithNew.updatedProgression.xp, 2620);
});

