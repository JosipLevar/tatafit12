import test from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultProgression, importBackupJSON, exportBackupJSON, recoverPendingBackupImport, loadWorkoutLogs } from '../src/utils/storage';
import { getZagrebDateString } from '../src/utils/dateUtils';

type Store = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  values: Map<string, string>;
};

function makeStorage(): Store {
  const values = new Map<string, string>();
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
  };
}

const keys = {
  progression: 'tatafit_joza_progression_v1',
  logs: 'tatafit_joza_logs_v1',
  quarantine: 'tatafit_joza_logs_quarantine_v1',
  today: 'tatafit_joza_today_v1',
};

function validLog() {
  return {
    schemaVersion: 2,
    dateKey: '2026-12-20',
    workoutId: 'strength_a_2026-12-20',
    title: 'Snaga A',
    type: 'strength_a',
    status: 'completed',
    completedAt: '2026-12-20T10:00:00.000Z',
    durationMinutes: 30,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    completedExerciseIds: ['legs_box_squat'],
    modeUsed: 'standard',
  };
}

function validTodayState() {
  return {
    dateKey: '2026-12-20',
    workoutId: 'strength_a_2026-12-20',
    completedExerciseIds: ['legs_box_squat'],
    skippedExerciseIds: [],
    exerciseReps: { legs_box_squat: 10 },
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    sessionStartedAt: null,
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: true,
  };
}

function validBackup(overrides: Record<string, unknown> = {}) {
  return {
    version: 3,
    profileId: 'joza',
    exportedAt: '2026-12-21T12:00:00.000Z',
    progression: getDefaultProgression('joza'),
    workoutLogs: [validLog()],
    todayState: validTodayState(),
    ...overrides,
  };
}

test('C6.2: valid backup import replaces progression, logs and TodayState together', () => {
  const storage = makeStorage();
  storage.setItem(keys.progression, JSON.stringify({ xp: 1 }));
  storage.setItem(keys.logs, JSON.stringify([]));
  storage.setItem(keys.today, JSON.stringify({ dateKey: '2026-12-19' }));

  const backup = validBackup({
    progression: { ...getDefaultProgression('joza'), xp: 4321 },
  });
  const result = importBackupJSON(JSON.stringify(backup), 'joza', storage);

  assert.equal(result.success, true);
  assert.equal(JSON.parse(storage.getItem(keys.progression)!).xp, 4321);
  assert.equal(JSON.parse(storage.getItem(keys.logs)!).length, 1);
  assert.equal(JSON.parse(storage.getItem(keys.today)!).dateKey, '2026-12-20');
});

test('C6.2: invalid JSON, version, profile, progression, logs and TodayState do not mutate storage', () => {
  const invalidCases = [
    '{',
    JSON.stringify(validBackup({ version: 99 })),
    JSON.stringify(validBackup({ profileId: 'another-profile' })),
    JSON.stringify(validBackup({ progression: { ...getDefaultProgression('joza'), xp: '999' } })),
    JSON.stringify(validBackup({ workoutLogs: [{ ...validLog(), workoutId: '' }] })),
    JSON.stringify(validBackup({ workoutLogs: [{ ...validLog(), dateKey: '2026-02-30' }] })),
    JSON.stringify(validBackup({ todayState: { ...validTodayState(), dateKey: '2026-02-31' } })),
  ];

  for (const json of invalidCases) {
    const storage = makeStorage();
    storage.setItem(keys.progression, 'old-progression');
    storage.setItem(keys.logs, 'old-logs');
    storage.setItem(keys.today, 'old-today');
    const before = new Map(storage.values);
    const result = importBackupJSON(json, 'joza', storage);
    assert.equal(result.success, false);
    assert.deepEqual(storage.values, before);
  }
});

test('C6.2: a write failure rolls every target key back to its exact previous raw value', () => {
  const storage = makeStorage();
  storage.setItem(keys.progression, 'old-progression-raw');
  storage.setItem(keys.logs, 'old-logs-raw');
  storage.setItem(keys.today, 'old-today-raw');
  const before = new Map(storage.values);
  let failOnce = true;
  const failingStorage = {
    getItem: storage.getItem,
    removeItem: storage.removeItem,
    setItem(key: string, value: string) {
      if (key === keys.logs && failOnce) {
        failOnce = false;
        throw new Error('simulated quota/write failure');
      }
      storage.setItem(key, value);
    },
  };

  const result = importBackupJSON(JSON.stringify(validBackup()), 'joza', failingStorage);
  assert.equal(result.success, false);
  assert.match(result.message, /Prethodni podaci uspješno su vraćeni/);
  assert.deepEqual(storage.values, before);
});

test('C6.2: backup without TodayState clears stale active TodayState rather than retaining unrelated data', () => {
  const storage = makeStorage();
  storage.setItem(keys.today, JSON.stringify({ dateKey: '2026-12-19', workoutId: 'stale' }));
  const result = importBackupJSON(JSON.stringify(validBackup({ todayState: undefined })), 'joza', storage);
  assert.equal(result.success, true);
  assert.equal(storage.getItem(keys.today), null);
});

test('C6.2: a pending write-ahead journal restores every prior key after an interrupted import', () => {
  const storage = makeStorage();
  const targetKeys = [keys.progression, keys.logs, keys.today];
  const previousValues = ['prior-progression', 'prior-logs', 'prior-today'];
  targetKeys.forEach((key, index) => storage.setItem(key, `partial-new-${index}`));
  const journalKey = 'tatafit_joza_backup_import_journal_v1';
  storage.setItem(journalKey, JSON.stringify({ version: 1, targetKeys, previousValues }));

  assert.equal(recoverPendingBackupImport('joza', storage), true);
  targetKeys.forEach((key, index) => assert.equal(storage.getItem(key), previousValues[index]));
  assert.equal(storage.getItem(journalKey), null);
});

test('C6.2: a malformed pending journal blocks reads instead of exposing partially imported state', () => {
  const storage = makeStorage();
  storage.setItem(keys.progression, 'possibly-partial');
  storage.setItem('tatafit_joza_backup_import_journal_v1', '{invalid');
  assert.equal(recoverPendingBackupImport('joza', storage), false);
  assert.equal(storage.getItem(keys.progression), 'possibly-partial');
  assert.notEqual(storage.getItem('tatafit_joza_backup_import_journal_v1'), null);
});

test('C6.2: export emits a versioned backup with the active profile and all three data domains', () => {
  const storage = makeStorage();
  const todayDate = getZagrebDateString();
  storage.setItem(keys.progression, JSON.stringify(getDefaultProgression('joza')));
  storage.setItem(keys.logs, JSON.stringify([validLog()]));
  storage.setItem(keys.today, JSON.stringify({ ...validTodayState(), dateKey: todayDate }));
  storage.setItem('tatafit_joza_seed_v1', 'true');
  storage.setItem('tatafit_joza_back_2026_11_13_v1', 'true');

  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    const parsed = JSON.parse(exportBackupJSON('joza'));
    assert.equal(parsed.version, 3);
    assert.equal(parsed.profileId, 'joza');
    assert.ok(parsed.exportedAt);
    assert.ok(parsed.progression);
    assert.ok(Array.isArray(parsed.workoutLogs));
    assert.equal(parsed.todayState.dateKey, todayDate);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});


test('C6.2: local log loading keeps valid history and quarantines the untouched mixed payload', () => {
  const storage = makeStorage();
  const valid = validLog();
  const invalid = { ...validLog(), dateKey: '2026-02-30', workoutId: 'invalid-date' };
  const raw = JSON.stringify([valid, invalid]);
  storage.setItem(keys.logs, raw);
  storage.setItem('tatafit_joza_seed_v1', 'true');
  storage.setItem('tatafit_joza_back_2026_11_13_v1', 'true');

  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    const logs = loadWorkoutLogs('joza');
    assert.equal(logs.length, 1);
    assert.equal(logs[0].workoutId, valid.workoutId);
    assert.equal(storage.getItem(keys.quarantine), raw);
    assert.equal(storage.getItem(keys.logs), raw);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('C6.2: corrupt local WorkoutLog JSON is quarantined byte-for-byte', () => {
  const storage = makeStorage();
  const raw = '[{"dateKey":';
  storage.setItem(keys.logs, raw);
  storage.setItem('tatafit_joza_seed_v1', 'true');
  storage.setItem('tatafit_joza_back_2026_11_13_v1', 'true');

  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    assert.deepEqual(loadWorkoutLogs('joza'), []);
    assert.equal(storage.getItem(keys.quarantine), raw);
    assert.equal(storage.getItem(keys.logs), raw);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
