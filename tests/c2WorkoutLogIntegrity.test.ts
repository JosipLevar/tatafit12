import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkoutLog } from '../src/types/workout';
import {
  clearPendingWorkoutLogDeletion,
  getDefaultProgression,
  loadPendingWorkoutLogDeletions,
  mergePendingWorkoutLogDeletions,
  queuePendingWorkoutLogDeletion,
} from '../src/utils/storage';
import type { TodayState } from '../src/utils/storage';
import { getWorkoutDatabase } from '../src/data/workouts';
import { buildReliableWorkoutLog } from '../src/utils/workoutLogging';
import {
  computeRawWorkoutXp,
  computeXpReconciliation,
  getActivityXpEventId,
  getWorkoutLogKey,
  getWorkoutLogIdentityKey,
} from '../src/utils/xpEngine';
import {
  createWorkoutLogEditTarget,
  evaluateMainWorkoutSaveGuard,
  resolveExistingLogForEditTarget,
} from '../src/utils/dailyActivityStatus';
import { getCanonicalWorkoutLogIdentity, sanitizeWorkoutLogForImport } from '../src/utils/workoutLogSanitizer';
import { deleteWorkoutLogWithAdapter } from '../src/utils/normalizedFirestoreCodec';
import { filterWorkoutLogsByDeletionTombstones, mergeCloudAndLocalData, sanitizeProgressionForFirestore } from '../src/utils/cloudSync';
import { computeWeeklyReview } from '../src/utils/weeklyReviewEngine';


const DATE = '2026-12-19';

function makeRunningLog(sessionId?: string, overrides: Partial<WorkoutLog> = {}): WorkoutLog {
  return {
    ...(sessionId ? { sessionId } : {}),
    dateKey: DATE,
    workoutId: 'running_progression_same_day',
    title: 'Trčanje – progresija',
    type: 'running',
    status: 'completed',
    completedAt: '2026-12-19T10:00:00.000Z',
    durationMinutes: 20,
    userNotes: '',
    completedExerciseIds: [],
    metrics: {
      plannedDistanceKm: 2.8,
      actualDistanceKm: 2.8,
      actualDurationSec: 1200,
    },
    ...overrides,
  };
}

function makeMigratedProgression() {
  const base = getDefaultProgression('joza');
  return {
    ...base,
    xp: 0,
    xpBaseline: 0,
    xpLedger: {},
    xpLegacyLogKeys: [],
    xpMigratedAt: '2026-12-01T00:00:00.000Z',
    xpLegacyCutoffDate: undefined,
    totalWorkoutsCompleted: 0,
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: null,
  };
}

describe('C2 WorkoutLog integrity', () => {
  it('keeps unreported feedback, duration and actual distance/steps unknown when saving', () => {
    const progression = getDefaultProgression('joza');
    const runningWorkout = getWorkoutDatabase(progression).find(workout => workout.type === 'running');
    assert.ok(runningWorkout);
    const todayState: TodayState = {
      dateKey: DATE,
      workoutId: runningWorkout.id,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseReplacements: {},
      exerciseSets: {},
      exerciseFeedback: {},
      warmupCompleted: false,
    };

    const log = buildReliableWorkoutLog({
      dateKey: DATE,
      plannedWorkout: runningWorkout,
      activeWorkout: runningWorkout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: undefined,
      painRating: undefined,
      userNotes: '',
      durationMinutes: undefined,
      extras: { metrics: { plannedDistanceKm: 2.8, plannedSteps: 10000 } },
      sessionConfirmedWithoutExerciseTracking: false,
    });

    assert.equal(log.painRating, undefined);
    assert.equal(log.difficultyFeedback, undefined);
    assert.equal(log.durationMinutes, 0);
    assert.equal(log.metrics?.plannedDistanceKm, 2.8);
    assert.equal(log.metrics?.plannedSteps, 10000);
    assert.equal(log.metrics?.actualDistanceKm, undefined);
    assert.equal(log.metrics?.actualSteps, undefined);
  });

  it('keeps two same-day executions of the same workout distinct by sessionId', () => {
    const first = makeRunningLog('session_first');
    const second = makeRunningLog('session_second', {
      completedAt: '2026-12-19T11:00:00.000Z',
      metrics: { plannedDistanceKm: 2.8, actualDistanceKm: 3.1, actualDurationSec: 1320 },
    });

    assert.notEqual(getWorkoutLogIdentityKey(first), getWorkoutLogIdentityKey(second));
    assert.notEqual(getActivityXpEventId(first), getActivityXpEventId(second, true));

    const reconciliation = computeXpReconciliation(makeMigratedProgression(), [first, second]);
    const activityEvents = reconciliation.breakdown.filter(event => event.kind === 'activity');
    assert.equal(activityEvents.length, 2);
    assert.equal(reconciliation.earnedLedgerXp, 160);
  });

  it('keeps same-day sessions separate when local and cloud logs are merged', () => {
    const first = makeRunningLog('session_local');
    const second = makeRunningLog('session_cloud', {
      completedAt: '2026-12-19T11:00:00.000Z',
    });
    const todayState = {
      dateKey: DATE,
      workoutId: null,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseReplacements: {},
      exerciseSets: {},
      exerciseFeedback: {},
      warmupCompleted: false,
    } as TodayState;

    const merged = mergeCloudAndLocalData(
      makeMigratedProgression(),
      [first],
      todayState,
      makeMigratedProgression(),
      [second],
      todayState,
      { asOfDateKey: DATE }
    );

    assert.equal(merged.workoutLogs.length, 2);
    assert.deepEqual(
      new Set(merged.workoutLogs.map(log => log.sessionId)),
      new Set(['session_local', 'session_cloud'])
    );
  });

  it('persists deletion markers before deleting parents and aborts destructive work if marker persistence fails', async () => {
    const log = makeRunningLog('tombstone_order_session');
    const events: string[] = [];
    const parents = [
      { id: 'legacy_path', data: { sessionId: log.sessionId, dateKey: log.dateKey } },
      { id: 'canonical_path', data: { sessionId: log.sessionId, dateKey: log.dateKey } },
    ];

    await deleteWorkoutLogWithAdapter({
      log,
      adapter: {
        getParentDoc: async () => null,
        listAllParentDocs: async () => parents,
        beforeDelete: async ids => {
          events.push(`tombstones:${ids.join(',')}`);
        },
        deleteDocAndChildren: async id => {
          events.push(`delete:${id}`);
          return { deletedChildCount: 0, deletedParent: true };
        },
      },
    });

    assert.equal(events[0], 'tombstones:canonical_path,legacy_path');
    assert.deepEqual(events.slice(1), ['delete:canonical_path', 'delete:legacy_path']);

    const deletedAfterFailure: string[] = [];
    await assert.rejects(() =>
      deleteWorkoutLogWithAdapter({
        log,
        adapter: {
          getParentDoc: async () => null,
          listAllParentDocs: async () => parents,
          beforeDelete: async () => {
            throw new Error('tombstone write failed');
          },
          deleteDocAndChildren: async id => {
            deletedAfterFailure.push(id);
            return { deletedChildCount: 0, deletedParent: true };
          },
        },
      })
    );
    assert.deepEqual(deletedAfterFailure, []);
  });

  it('re-scans parents after tombstone creation to catch a save that raced the first scan', async () => {
    const log = makeRunningLog('tombstone_race_session');
    const lateParent = {
      id: 'late_parent_path',
      data: { sessionId: log.sessionId, dateKey: log.dateKey },
    };
    let scanCount = 0;
    let beforeDeleteCount = 0;
    const events: string[] = [];

    const result = await deleteWorkoutLogWithAdapter({
      log,
      adapter: {
        getParentDoc: async () => null,
        listAllParentDocs: async () => {
          scanCount += 1;
          return scanCount === 1 ? [] : [lateParent];
        },
        beforeDelete: async ids => {
          beforeDeleteCount += 1;
          events.push(`tombstones:${ids.join(',')}`);
        },
        deleteDocAndChildren: async id => {
          events.push(`delete:${id}`);
          return { deletedChildCount: 0, deletedParent: true };
        },
      },
    });

    assert.equal(scanCount, 2);
    assert.equal(beforeDeleteCount, 2);
    assert.deepEqual(events, [
      'tombstones:',
      'tombstones:late_parent_path',
      'delete:late_parent_path',
    ]);
    assert.deepEqual(result.deletedDocIds, ['late_parent_path']);
  });

  it('keeps offline deletion outbox entries idempotent and date-move identities distinct', () => {
    const original = makeRunningLog('offline_move_session');
    const moved = { ...original, dateKey: '2026-12-20' };

    const once = mergePendingWorkoutLogDeletions([], original);
    const repeated = mergePendingWorkoutLogDeletions(once, original);
    assert.equal(repeated.length, 1);
    assert.equal(getCanonicalWorkoutLogIdentity(repeated[0]), getCanonicalWorkoutLogIdentity(original));

    // The moved log is a new date-bound identity; the old identity remains queued for deletion.
    const withMovedIdentity = mergePendingWorkoutLogDeletions(repeated, moved);
    assert.equal(withMovedIdentity.length, 2);
    assert.ok(withMovedIdentity.some(log => getCanonicalWorkoutLogIdentity(log) === getCanonicalWorkoutLogIdentity(original)));
    assert.ok(withMovedIdentity.some(log => getCanonicalWorkoutLogIdentity(log) === getCanonicalWorkoutLogIdentity(moved)));
  });

  it('persists the offline deletion outbox per account and fails closed on corrupt queue data', () => {
    const values = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
    const log = makeRunningLog('offline_outbox_persistence');
    const uid = 'firebase-user-a';

    queuePendingWorkoutLogDeletion(log, uid, 'joza', memoryStorage);
    queuePendingWorkoutLogDeletion(log, uid, 'joza', memoryStorage);
    assert.equal(loadPendingWorkoutLogDeletions(uid, 'joza', memoryStorage).length, 1);
    assert.equal(loadPendingWorkoutLogDeletions('firebase-user-b', 'joza', memoryStorage).length, 0);

    clearPendingWorkoutLogDeletion(log, uid, 'joza', memoryStorage);
    assert.equal(loadPendingWorkoutLogDeletions(uid, 'joza', memoryStorage).length, 0);

    values.set('tatafit_joza_firebase-user-a_pending_workout_log_deletions_v1', '{broken');
    assert.throws(
      () => loadPendingWorkoutLogDeletions(uid, 'joza', memoryStorage),
      /corrupt/
    );
  });

  it('does not reintroduce a deleted session from a stale local copy while preserving other sessions and legacy logs', () => {
    const deleted = makeRunningLog('tombstoned_session');
    const sameDayDifferentSession = makeRunningLog('surviving_session', {
      completedAt: '2026-12-19T12:00:00.000Z',
    });
    const legacy = makeRunningLog(undefined, { workoutId: 'legacy_distinct_workout' });
    const tombstones = [{
      id: 'old_legacy_path_copy',
      identityKey: getCanonicalWorkoutLogIdentity(deleted),
      dateKey: deleted.dateKey,
      workoutId: deleted.workoutId,
      sessionId: deleted.sessionId,
    }];

    const filtered = filterWorkoutLogsByDeletionTombstones(
      [deleted, sameDayDifferentSession, legacy],
      tombstones
    );

    assert.deepEqual(
      filtered.map(log => log.sessionId || log.workoutId).sort(),
      ['legacy_distinct_workout', 'surviving_session']
    );

    // Different legacy workoutIds can sanitize to the same historical Firestore path.
    // The local filter must use semantic identity, not a path collision.
    const slashId = makeRunningLog(undefined, { workoutId: 'legacy/a' });
    const underscoreId = makeRunningLog(undefined, { workoutId: 'legacy_a' });
    const collisionFiltered = filterWorkoutLogsByDeletionTombstones(
      [slashId, underscoreId],
      [{
        id: '2026-12-19__legacy_a',
        identityKey: getCanonicalWorkoutLogIdentity(slashId),
        dateKey: slashId.dateKey,
        workoutId: slashId.workoutId,
      }]
    );
    assert.deepEqual(collisionFiltered.map(log => log.workoutId), ['legacy_a']);
  });

  it('counts both verified same-day sessions independently in Weekly Review', () => {
    const first = makeRunningLog('weekly_session_one');
    const second = makeRunningLog('weekly_session_two', {
      completedAt: '2026-12-19T11:00:00.000Z',
      metrics: { plannedDistanceKm: 2.8, actualDistanceKm: 3.1, actualDurationSec: 1320 },
    });

    const report = computeWeeklyReview(makeMigratedProgression(), [first, second], DATE);
    assert.equal(report.activity.current.confirmedActivities, 2);
  });

  it('preserves the historical identity key for legacy logs without sessionId', () => {
    const legacy = makeRunningLog(undefined);
    assert.equal(getWorkoutLogKey(legacy), `${DATE}__running_progression_same_day`);
  });

  it('deletes every duplicate cloud parent for the same session identity', async () => {
    const log = makeRunningLog('session_duplicate_target');
    const parents = [
      { id: 'canonical_copy', data: { sessionId: 'session_duplicate_target', dateKey: DATE } },
      { id: 'legacy_path_copy', data: { sessionId: 'session_duplicate_target', dateKey: DATE } },
      { id: 'other_session', data: { sessionId: 'session_other', dateKey: DATE } },
      { id: 'same_session_other_day', data: { sessionId: 'session_duplicate_target', dateKey: '2026-12-18' } },
    ];
    const deleted: string[] = [];
    const result = await deleteWorkoutLogWithAdapter({
      log,
      adapter: {
        getParentDoc: async id => parents.find(parent => parent.id === id)?.data ?? null,
        listAllParentDocs: async () => parents,
        deleteDocAndChildren: async id => {
          deleted.push(id);
          return { deletedChildCount: 0, deletedParent: true };
        },
      },
    });

    assert.deepEqual(new Set(deleted), new Set(['canonical_copy', 'legacy_path_copy']));
    assert.equal(result.deletedDocIds.length, 2);
  });


  it('edits only the exact session when two matching workoutIds exist on one date', () => {
    const first = makeRunningLog('session_first');
    const second = makeRunningLog('session_second', {
      completedAt: '2026-12-19T11:00:00.000Z',
    });
    const target = createWorkoutLogEditTarget(first);

    assert.equal(resolveExistingLogForEditTarget([first, second], target)?.sessionId, 'session_first');
    const decision = evaluateMainWorkoutSaveGuard([first, second], DATE, { editTarget: target });
    assert.equal(decision.allowed, true);
    if (decision.allowed && decision.mode === 'update_existing') {
      assert.equal(decision.existingLog.sessionId, 'session_first');
    } else {
      assert.fail('Expected the exact session to be editable');
    }
  });

  it('does not award XP for rest-day or skipped records', () => {
    const rest = makeRunningLog('rest_session', { status: 'rest_day' });
    const skipped = makeRunningLog('skipped_session', { status: 'skipped' });
    assert.equal(computeRawWorkoutXp(rest).rawXp, 0);
    assert.equal(computeRawWorkoutXp(skipped).rawXp, 0);
    assert.equal(computeXpReconciliation(makeMigratedProgression(), [rest, skipped]).earnedLedgerXp, 0);
  });

  it('rejects invalid identity/status on backup import', () => {
    assert.equal(
      sanitizeWorkoutLogForImport({ ...makeRunningLog('bad'), type: 'not_a_workout' }),
      undefined
    );
  });

  it('drops invalid pain, RPE and actual metrics instead of clamping them into plausible values', () => {
    const imported = sanitizeWorkoutLogForImport(
      makeRunningLog('session_invalid_values', {
        painRating: 9,
        rpe: 11,
        durationMinutes: 9999,
        metrics: {
          plannedDistanceKm: 2.8,
          actualDistanceKm: 999,
          actualDurationSec: -10,
        },
      })
    );

    assert.ok(imported);
    assert.equal(imported.painRating, undefined);
    assert.equal(imported.rpe, undefined);
    assert.equal(imported.durationMinutes, 0);
    assert.equal(imported.metrics?.actualDistanceKm, undefined);
    assert.equal(imported.metrics?.actualDurationSec, undefined);
    assert.equal(imported.metrics?.plannedDistanceKm, 2.8);
  });

  it('preserves valid pain and RPE values through backup import', () => {
    const imported = sanitizeWorkoutLogForImport(
      makeRunningLog('session_valid_values', { painRating: 3, rpe: 10 })
    );
    assert.ok(imported);
    assert.equal(imported.painRating, 3);
    assert.equal(imported.rpe, 10);
  });
  it('unions completion event identities across devices and preserves them in Firestore-safe progression', () => {
    const localProgression = {
      ...makeMigratedProgression(),
      completionEventIds: [
        'session::2026-12-19::local_device_session',
        'session::2026-12-19::shared_session',
      ],
    };
    const cloudProgression = {
      ...makeMigratedProgression(),
      completionEventIds: [
        'session::2026-12-19::shared_session',
        'session::2026-12-19::cloud_device_session',
      ],
    };
    const todayState = {
      dateKey: DATE,
      workoutId: null,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseReplacements: {},
      exerciseSets: {},
      exerciseFeedback: {},
      warmupCompleted: false,
    } as TodayState;

    const merged = mergeCloudAndLocalData(
      localProgression,
      [],
      todayState,
      cloudProgression,
      [],
      todayState,
      { asOfDateKey: DATE }
    );
    assert.deepEqual(
      new Set(merged.progression.completionEventIds),
      new Set([
        'session::2026-12-19::local_device_session',
        'session::2026-12-19::shared_session',
        'session::2026-12-19::cloud_device_session',
      ])
    );

    const sanitized = sanitizeProgressionForFirestore({
      ...merged.progression,
      completionEventIds: Array.from({ length: 600 }, (_, i) => `session::2026-12-19::bounded_${i}`),
    });
    assert.equal((sanitized.completionEventIds as string[]).length, 500);
    assert.ok((sanitized.completionEventIds as string[]).includes('session::2026-12-19::bounded_599'));
    assert.equal(
      (sanitized.completionEventIds as string[]).some(id => id.length > 256),
      false
    );
  });

});
