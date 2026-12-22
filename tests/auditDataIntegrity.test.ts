import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidDateKey } from '../src/utils/dateUtils';
import { sanitizeWorkoutLogForImport } from '../src/utils/workoutLogSanitizer';
import { computeBenchmarkScaling, sanitizeBenchmarkResult } from '../src/utils/benchmarkProgression';
import { computeXpReconciliation } from '../src/utils/xpEngine';
import type { UserProgression, WorkoutLog } from '../src/types/workout';

test('isValidDateKey rejects impossible calendar dates', () => {
  assert.equal(isValidDateKey('2026-12-22'), true);
  assert.equal(isValidDateKey('2024-02-29'), true);
  assert.equal(isValidDateKey('2026-02-29'), false);
  assert.equal(isValidDateKey('2026-13-01'), false);
  assert.equal(isValidDateKey('2026-04-31'), false);
  assert.equal(isValidDateKey('not-a-date'), false);
});

test('WorkoutLog import rejects impossible calendar dates', () => {
  const malformed = {
    dateKey: '2026-99-99',
    workoutId: 'running',
    type: 'running',
    status: 'completed',
    completedAt: '2026-12-22T10:00:00.000Z',
  };
  assert.equal(sanitizeWorkoutLogForImport(malformed), undefined);
});

test('benchmark sanitizer rejects impossible calendar dates', () => {
  assert.equal(sanitizeBenchmarkResult({
    id: 'invalid-date',
    dateKey: '2026-02-30',
    wallSitSeconds: 30,
    plankSeconds: 30,
    notes: '',
  }), null);
});

test('benchmark scaling never uses a result dated after asOfDateKey', () => {
  const progression = {
    calisthenicsLevel: 1,
    animalFlowLevel: 1,
    shadowBoxingLevel: 1,
    challengePushups: 100,
    benchmarkHistory: [{
      id: 'future-benchmark',
      dateKey: '2999-01-01',
      wallSitSeconds: 300,
      plankSeconds: 300,
      maxPushups: 50,
      upperBackHoldSeconds: 100,
      notes: '',
    }],
  } as UserProgression;
  const scaling = computeBenchmarkScaling(progression, [], '2026-12-22');
  assert.equal(scaling.hasBenchmark, false);
  assert.equal(scaling.latestBenchmark, null);
});

test('XP reconciliation excludes future-dated completed activity', () => {
  const progression = {
    xp: 0,
    xpBaseline: 0,
    xpLegacyLogKeys: [],
    xpLedger: {},
  } as unknown as UserProgression;
  const futureLog = {
    dateKey: '2999-01-01',
    workoutId: 'running_2999-01-01',
    title: 'Future run',
    type: 'running',
    status: 'completed',
    completedAt: '2999-01-01T10:00:00.000Z',
    durationMinutes: 10,
    userNotes: '',
    completedExerciseIds: [],
    metrics: { actualDurationSec: 600 },
  } as WorkoutLog;
  const result = computeXpReconciliation(progression, [futureLog]);
  assert.equal(result.breakdown.length, 0);
  assert.equal(result.totalXp, 0);
});


test('benchmark scaling without an explicit date still excludes future measurements', () => {
  const progression = {
    calisthenicsLevel: 1,
    animalFlowLevel: 1,
    shadowBoxingLevel: 1,
    challengePushups: 100,
    benchmarkHistory: [{
      id: 'future-benchmark-default-cutoff',
      dateKey: '2999-01-01',
      wallSitSeconds: 300,
      plankSeconds: 300,
      maxPushups: 50,
      upperBackHoldSeconds: 100,
      notes: '',
    }],
  } as unknown as UserProgression;
  const scaling = computeBenchmarkScaling(progression, []);
  assert.equal(scaling.hasBenchmark, false);
  assert.equal(scaling.latestBenchmark, null);
});
