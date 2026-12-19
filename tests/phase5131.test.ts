import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNormalizedWorkoutLogBundle,
  canSafelyRecoverWritingWorkoutLog,
  ChildDocDeleteOp,
  ChildDocWriteOp,
  hydrateWorkoutLogSnapshotsWithAdapter,
  isCloudWorkoutLogIncompleteWriting,
  isIncompleteWritingCloudLog,
  isTrustedCompleteLocalWorkoutLog,
  persistWorkoutLogWithAdapter,
  planWorkoutLogDeletionBatches,
  planWritingLogRecoveries,
  WorkoutLogPersistenceAdapter,
} from '../src/utils/normalizedFirestoreCodec';
import { makeSafeLogDocId, mergeCloudAndLocalData } from '../src/utils/cloudSync';
import { PerformedExerciseRecord, UserProgression, WorkoutLog } from '../src/types/workout';
import { TodayState } from '../src/utils/storage';

// ============================================================================
// In-Memory Firestore Cloud Harness for Phase 5.1.3.1 Regression Tests
// ============================================================================

interface StoredLogEntry {
  parent: Record<string, unknown>;
  performedExercises: Map<string, Record<string, unknown>>;
  sets: Map<string, Record<string, unknown>>;
  painEvents: Map<string, Record<string, unknown>>;
}

class InMemoryWorkoutLogCloudStore {
  readonly logs = new Map<string, StoredLogEntry>();
  readonly opLog: string[] = [];
  fetchChildrenCalls: string[] = [];
  private tsCounter = 0;

  createTimestamp(): string {
    this.tsCounter += 1;
    return `TS_${String(this.tsCounter).padStart(4, '0')}`;
  }

  getEntry(logId: string): StoredLogEntry | undefined {
    return this.logs.get(logId);
  }

  listParentSnapshots(): Array<{ id: string; data: Record<string, unknown> }> {
    return Array.from(this.logs.entries()).map(([id, entry]) => ({
      id,
      data: { ...entry.parent },
    }));
  }

  async hydrateAll() {
    return hydrateWorkoutLogSnapshotsWithAdapter(this.listParentSnapshots(), async logId => {
      this.fetchChildrenCalls.push(logId);
      const entry = this.logs.get(logId);
      if (!entry) {
        return { performedExercises: [], sets: [], painEvents: [] };
      }
      return {
        performedExercises: Array.from(entry.performedExercises.entries()).map(([id, data]) => ({
          id,
          data: { ...data },
        })),
        sets: Array.from(entry.sets.entries()).map(([id, data]) => ({
          id,
          data: { ...data },
        })),
        painEvents: Array.from(entry.painEvents.entries()).map(([id, data]) => ({
          id,
          data: { ...data },
        })),
      };
    });
  }

  createAdapter(
    logId: string,
    faults?: { failOnUpsertBatchIndex?: number }
  ): WorkoutLogPersistenceAdapter {
    return {
      getExistingParent: async () => {
        this.opLog.push(`getExistingParent:${logId}`);
        const entry = this.logs.get(logId);
        return entry ? { ...entry.parent } : null;
      },
      createAtomicSingleBatch: async (parentPayload, childOps) => {
        this.opLog.push(`createAtomicSingleBatch:${logId}:children=${childOps.length}`);
        const entry: StoredLogEntry = {
          parent: { ...parentPayload },
          performedExercises: new Map(),
          sets: new Map(),
          painEvents: new Map(),
        };
        for (const op of childOps) {
          entry[op.subcollection].set(op.docId, { ...op.payload });
        }
        this.logs.set(logId, entry);
      },
      createParentDoc: async parentPayload => {
        this.opLog.push(
          `createParentDoc:${logId}:detailsStatus=${String(parentPayload.detailsStatus)}`
        );
        this.logs.set(logId, {
          parent: { ...parentPayload },
          performedExercises: new Map(),
          sets: new Map(),
          painEvents: new Map(),
        });
      },
      finalizeParentComplete: async () => {
        this.opLog.push(`finalizeParentComplete:${logId}`);
        const entry = this.logs.get(logId);
        if (!entry) throw new Error(`Missing parent log ${logId}`);
        entry.parent = {
          ...entry.parent,
          detailsStatus: 'complete',
          updatedAt: this.createTimestamp(),
        };
      },
      updateParentDoc: async parentPayload => {
        this.opLog.push(
          `updateParentDoc:${logId}:detailsStatus=${String(parentPayload.detailsStatus)}`
        );
        const entry = this.logs.get(logId);
        if (!entry) throw new Error(`Missing parent log ${logId}`);
        entry.parent = { ...parentPayload };
      },
      fetchAllExistingChildren: async () => {
        this.opLog.push(`fetchAllExistingChildren:${logId}`);
        const entry = this.logs.get(logId);
        if (!entry) {
          return {
            performedExercises: { docs: [], complete: true },
            sets: { docs: [], complete: true },
            painEvents: { docs: [], complete: true },
          };
        }
        return {
          performedExercises: {
            docs: Array.from(entry.performedExercises.entries()).map(([id, data]) => ({
              id,
              data: { ...data },
            })),
            complete: true,
          },
          sets: {
            docs: Array.from(entry.sets.entries()).map(([id, data]) => ({
              id,
              data: { ...data },
            })),
            complete: true,
          },
          painEvents: {
            docs: Array.from(entry.painEvents.entries()).map(([id, data]) => ({
              id,
              data: { ...data },
            })),
            complete: true,
          },
        };
      },
      commitChildUpsertBatches: async (batches: ChildDocWriteOp[][]) => {
        const entry = this.logs.get(logId);
        if (!entry) throw new Error(`Missing parent log ${logId}`);
        for (let i = 0; i < batches.length; i += 1) {
          if (faults?.failOnUpsertBatchIndex === i) {
            this.opLog.push(`upsertBatchFailed:${logId}:batch=${i}:ops=${batches[i].length}`);
            throw new Error(`Simulated Firestore interruption on child upsert batch ${i}`);
          }
          for (const op of batches[i]) {
            entry[op.subcollection].set(op.docId, { ...op.payload });
          }
          this.opLog.push(`upsertBatchCommitted:${logId}:batch=${i}:ops=${batches[i].length}`);
        }
      },
      commitChildDeleteBatches: async (batches: ChildDocDeleteOp[][]) => {
        const entry = this.logs.get(logId);
        if (!entry) throw new Error(`Missing parent log ${logId}`);
        for (let i = 0; i < batches.length; i += 1) {
          for (const op of batches[i]) {
            entry[op.subcollection].delete(op.docId);
          }
          this.opLog.push(`deleteBatchCommitted:${logId}:batch=${i}:ops=${batches[i].length}`);
        }
      },
      createServerTimestamp: () => this.createTimestamp(),
    };
  }

  deleteChildFirst(logId: string): string[] {
    const entry = this.logs.get(logId);
    if (!entry) return [];
    const batches = planWorkoutLogDeletionBatches({
      logId,
      painEventDocIds: Array.from(entry.painEvents.keys()),
      setDocIds: Array.from(entry.sets.keys()),
      performedExerciseDocIds: Array.from(entry.performedExercises.keys()),
    });
    const order: string[] = [];
    for (const batch of batches) {
      for (const target of batch) {
        order.push(`${target.kind}:${target.docId}`);
        if (target.kind === 'painEvent') {
          entry.painEvents.delete(target.docId);
        } else if (target.kind === 'set') {
          entry.sets.delete(target.docId);
        } else if (target.kind === 'performedExercise') {
          entry.performedExercises.delete(target.docId);
        } else {
          this.logs.delete(logId);
        }
      }
    }
    return order;
  }
}

function makeBaseProgression(): UserProgression {
  return {
    calisthenicsLevel: 3,
    runningLevel: 2,
    runningDistanceKm: 5,
    cardioEngineLevel: 2,
    challengePushups: 100,
    walkingStepsTarget: 10000,
    coreChallengeReps: 100,
    squatsChallengeReps: 100,
    shadowBoxingLevel: 1,
    bjjFlowLevel: 1,
    animalFlowLevel: 1,
    backRehabCount: 4,
    totalWorkoutsCompleted: 10,
    restDaysCount: 2,
    skippedWorkoutsCount: 0,
    currentStreak: 3,
    bestStreak: 5,
    lastCompletedDate: '2026-12-17',
    lastSkippedDate: null,
    xp: 450,
    spentXp: 0,
    streakFreezes: 2,
    unlockedBadges: [],
    redeemedRewardIds: [],
    readinessHistory: {},
    benchmarkHistory: [],
    equipmentInventory: [],
    preferences: {
      dadMode: true,
      soundEnabled: true,
      backInjuryAwareness: true,
      activeTataMode: 'standard',
    },
  };
}

function makeBaseTodayState(dateKey = '2026-12-18'): TodayState {
  return {
    dateKey,
    workoutId: null,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: false,
  };
}

/**
 * Builds a large WorkoutLog exceeding 499 child documents:
 * 20 exercises × (1 performedExercise + 25 sets + 1 painEvent) = 540 child docs.
 */
function makeLargeWorkoutLog(dateKey = '2026-12-18', workoutId = 'strength_large_recovery_test'): WorkoutLog {
  const performedExercises: PerformedExerciseRecord[] = [];
  const completedExerciseIds: string[] = [];

  for (let i = 0; i < 20; i += 1) {
    const exId = `ex_large_${String(i + 1).padStart(2, '0')}`;
    completedExerciseIds.push(exId);

    const sets = [];
    for (let s = 1; s <= 25; s += 1) {
      sets.push({
        setNumber: s,
        status: 'completed' as const,
        reps: 8 + (s % 4),
        rir: 2,
        load: { type: 'weight_kg' as const, valueKg: 20 + i },
        completedAt: `${dateKey}T09:${String(i).padStart(2, '0')}:${String(s).padStart(2, '0')}.000Z`,
      });
    }

    performedExercises.push({
      exerciseId: exId,
      name: `Velika Vježba ${i + 1}`,
      status: 'completed',
      plannedSets: 25,
      completedSets: 25,
      plannedReps: '8-12',
      actualCount: 240,
      rpe: 7.5,
      executionQuality: 'solid',
      painRating: 2,
      painRatingSource: 'projected_from_pain_events',
      laterality: 'bilateral',
      isTimed: false,
      sets,
      painEvents: [
        {
          location: 'lower_back_lumbar',
          side: 'midline',
          intensity: 2,
          onset: 'during_exercise',
          setNumber: 12,
          note: `Lagana zategnutost na vježbi ${i + 1}`,
        },
      ],
    });
  }

  return {
    dateKey,
    workoutId,
    title: 'Veliki Trening Snage (540 child dokumenata)',
    type: 'strength_a',
    status: 'completed',
    completedAt: `${dateKey}T10:30:00.000Z`,
    durationMinutes: 65,
    painRating: 2,
    difficultyFeedback: 'just_right',
    userNotes: 'Kompletan lokalni zapis za provjeru sigurnog oporavka.',
    completedExerciseIds,
    plannedExerciseIds: [...completedExerciseIds],
    schemaVersion: 2,
    performedExercises,
  };
}

function makeSmallWorkoutLog(dateKey = '2026-12-18', workoutId = 'strength_small_normal'): WorkoutLog {
  return {
    dateKey,
    workoutId,
    title: 'Standardni Trening Snage',
    type: 'strength_b',
    status: 'completed',
    completedAt: `${dateKey}T08:15:00.000Z`,
    durationMinutes: 35,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: 'Inicijalna bilješka',
    completedExerciseIds: ['ex_squat', 'ex_pushup'],
    plannedExerciseIds: ['ex_squat', 'ex_pushup'],
    schemaVersion: 2,
    performedExercises: [
      {
        exerciseId: 'ex_squat',
        name: 'Čučanj',
        status: 'completed',
        plannedSets: 3,
        completedSets: 3,
        sets: [
          { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
          { setNumber: 2, status: 'completed', reps: 10, rir: 2 },
          { setNumber: 3, status: 'completed', reps: 9, rir: 1 },
        ],
      },
      {
        exerciseId: 'ex_pushup',
        name: 'Sklekovi',
        status: 'completed',
        plannedSets: 2,
        completedSets: 2,
        sets: [
          { setNumber: 1, status: 'completed', reps: 12, rir: 2 },
          { setNumber: 2, status: 'completed', reps: 11, rir: 1 },
        ],
        painEvents: [
          {
            location: 'shoulder',
            side: 'left',
            intensity: 3,
            onset: 'during_exercise',
            setNumber: 2,
          },
        ],
      },
    ],
  };
}

// ============================================================================
// Phase 5.1.3.1 Regression Suite (All 6 Mandatory Scenarios)
// ============================================================================

describe('Phase 5.1.3.1 – Siguran oporavak nepotpunih (detailsStatus: writing) WorkoutLog zapisa', () => {
  it('1 & 2. Veliki WorkoutLog (> 499 child docova) kod prekida drugog child batcha ostavlja parent u detailsStatus: writing s prvim commitanim batchom', async () => {
    const store = new InMemoryWorkoutLogCloudStore();
    const largeLog = makeLargeWorkoutLog();
    const logId = makeSafeLogDocId(largeLog);
    const bundle = buildNormalizedWorkoutLogBundle(largeLog, 'user_1', logId);

    // Confirm > 499 child documents (20 pe + 500 sets + 20 painEvents = 540)
    assert.equal(bundle.totalChildCount, 540);
    assert.ok(bundle.totalChildCount > 499);

    // Simulate interruption on second child batch (batch index 1) after batch 0 (450 ops) commits
    await assert.rejects(
      () =>
        persistWorkoutLogWithAdapter({
          log: largeLog,
          ownerId: 'user_1',
          logId,
          sourceProvenance: 'local_authoritative',
          adapter: store.createAdapter(logId, { failOnUpsertBatchIndex: 1 }),
        }),
      /Simulated Firestore interruption on child upsert batch 1/
    );

    const stored = store.getEntry(logId);
    assert.ok(stored, 'Parent document must exist in cloud after step 1');
    assert.equal(stored.parent.detailsMode, 'normalized');
    assert.equal(stored.parent.detailsStatus, 'writing');
    assert.equal(isCloudWorkoutLogIncompleteWriting(stored.parent), true);

    const committedChildCount =
      stored.performedExercises.size + stored.sets.size + stored.painEvents.size;
    assert.equal(committedChildCount, 450, 'Only first batch (450 child docs) should be committed');
    assert.equal(stored.painEvents.size, 0, 'Remaining 90 docs (sets tail + painEvents) were not written');
    assert.ok(
      !store.opLog.some(op => op.startsWith('finalizeParentComplete')),
      'Parent must NOT be finalized as complete when batch 1 failed'
    );
  });

  it('3. Sync NE rekonstruira nepotpuni writing cloud zapis kao dovršen i NE prepisuje potpuni lokalni zapis (ni u standardnom ni u authoritativeCloudLogs mergeu)', async () => {
    const store = new InMemoryWorkoutLogCloudStore();
    const largeLog = makeLargeWorkoutLog();
    const logId = makeSafeLogDocId(largeLog);

    await assert.rejects(() =>
      persistWorkoutLogWithAdapter({
        log: largeLog,
        ownerId: 'user_1',
        logId,
        sourceProvenance: 'local_authoritative',
        adapter: store.createAdapter(logId, { failOnUpsertBatchIndex: 1 }),
      })
    );

    const hydrated = await store.hydrateAll();

    // Crucial: hydration MUST NOT fetch or reconstruct partial child docs for `writing` logs
    assert.equal(hydrated.completeLogs.length, 0);
    assert.equal(hydrated.incompleteWritingLogs.length, 1);
    assert.equal(store.fetchChildrenCalls.length, 0);

    const incompleteInfo = hydrated.incompleteWritingLogs[0];
    assert.equal(incompleteInfo.docId, logId);
    assert.equal(isIncompleteWritingCloudLog(incompleteInfo.incompleteMarkerLog), true);
    assert.equal(
      incompleteInfo.incompleteMarkerLog.performedExercises,
      undefined,
      'Incomplete marker stub must not fabricate partial performedExercises'
    );

    const prog = makeBaseProgression();
    const today = makeBaseTodayState();

    // Case A: Standard syncAllWithCloud merge WITH complete local log -> local log preserved intact
    const mergedStandard = mergeCloudAndLocalData(
      prog,
      [largeLog],
      today,
      prog,
      hydrated.completeLogs,
      null,
      { incompleteWritingLogKeys: hydrated.incompleteWritingLogKeys }
    );
    assert.equal(mergedStandard.workoutLogs.length, 1);
    assert.equal(mergedStandard.workoutLogs[0].performedExercises?.length, 20);
    assert.equal(
      mergedStandard.workoutLogs[0].performedExercises?.reduce((acc, ex) => acc + (ex.sets?.length || 0), 0),
      500
    );
    assert.equal(
      mergedStandard.workoutLogs[0].performedExercises?.reduce((acc, ex) => acc + (ex.painEvents?.length || 0), 0),
      20
    );

    // Case B: Even if a caller accidentally passes the marked stub inside cloudLogs, merge rejects it
    const mergedWithMarker = mergeCloudAndLocalData(
      prog,
      [largeLog],
      today,
      prog,
      [incompleteInfo.incompleteMarkerLog],
      null
    );
    assert.equal(mergedWithMarker.workoutLogs.length, 1);
    assert.equal(mergedWithMarker.workoutLogs[0].performedExercises?.length, 20);

    // Case C: Live listener mode (`authoritativeCloudLogs: true` as used by App.tsx) preserves complete local log
    const mergedLiveDevice1 = mergeCloudAndLocalData(
      prog,
      [largeLog],
      today,
      prog,
      [incompleteInfo.incompleteMarkerLog],
      null,
      { authoritativeCloudLogs: true }
    );
    assert.equal(mergedLiveDevice1.workoutLogs.length, 1);
    assert.equal(mergedLiveDevice1.workoutLogs[0].performedExercises?.length, 20);

    // Case D: Live listener on Device 2 (no local copy) does NOT materialize a partial cloud log
    const mergedLiveDevice2 = mergeCloudAndLocalData(
      prog,
      [],
      today,
      prog,
      [incompleteInfo.incompleteMarkerLog],
      null,
      { authoritativeCloudLogs: true }
    );
    assert.equal(mergedLiveDevice2.workoutLogs.length, 0);
  });

  it('4. Kada postoji potpuni lokalni WorkoutLog, oporavak čita postojeću djecu, upserta SVE child dokumente, radi siguran diff-delete tek nakon upserta i tek NA KRAJU postavlja detailsStatus: complete', async () => {
    const store = new InMemoryWorkoutLogCloudStore();
    const largeLog = makeLargeWorkoutLog();
    const logId = makeSafeLogDocId(largeLog);

    // Interruption leaving parent in `writing` with 450 child docs
    await assert.rejects(() =>
      persistWorkoutLogWithAdapter({
        log: largeLog,
        ownerId: 'user_1',
        logId,
        sourceProvenance: 'local_authoritative',
        adapter: store.createAdapter(logId, { failOnUpsertBatchIndex: 1 }),
      })
    );

    // Inject an obsolete extra set slot to verify diff-delete still works safely AFTER full read & upsert
    const entryBefore = store.getEntry(logId)!;
    entryBefore.sets.set('pe_00__s26', {
      ownerId: 'user_1',
      logId,
      dateKey: largeLog.dateKey,
      orderIndex: 0,
      exerciseId: 'ex_large_01',
      setNumber: 26,
      status: 'completed',
      reps: 5,
    });

    const hydratedBefore = await store.hydrateAll();
    const recoveryPlan = planWritingLogRecoveries([largeLog], hydratedBefore.incompleteWritingLogs);
    assert.equal(recoveryPlan.recoverable.length, 1);
    assert.equal(recoveryPlan.deferred.length, 0);
    assert.equal(recoveryPlan.recoverable[0].docId, logId);

    // Clear opLog to inspect exact recovery operation sequence
    store.opLog.length = 0;

    const recoveryResult = await persistWorkoutLogWithAdapter({
      log: recoveryPlan.recoverable[0].log,
      ownerId: 'user_1',
      logId,
      sourceProvenance: 'local_authoritative',
      adapter: store.createAdapter(logId),
    });

    assert.equal(recoveryResult.outcome, 'recovered_writing_complete');
    assert.equal(recoveryResult.upsertedChildCount, 540);
    assert.equal(recoveryResult.diffDeleteCount, 1);
    assert.equal(recoveryResult.finalizedComplete, true);

    // Verify exact ordering: getExistingParent -> fetchAllExistingChildren -> upsert batches -> delete batch -> updateParentDoc(complete)
    const idxFetch = store.opLog.findIndex(op => op.startsWith('fetchAllExistingChildren:'));
    const idxUpsert0 = store.opLog.findIndex(op => op.startsWith('upsertBatchCommitted:') && op.includes('batch=0'));
    const idxUpsert1 = store.opLog.findIndex(op => op.startsWith('upsertBatchCommitted:') && op.includes('batch=1'));
    const idxDelete = store.opLog.findIndex(op => op.startsWith('deleteBatchCommitted:'));
    const idxParentUpdate = store.opLog.findIndex(op => op.startsWith('updateParentDoc:'));

    assert.ok(idxFetch >= 0 && idxUpsert0 > idxFetch, 'Read must precede child upserts');
    assert.ok(idxUpsert1 > idxUpsert0, 'All child upsert batches must commit in order');
    assert.ok(idxDelete > idxUpsert1, 'Diff-delete must run ONLY after all child upserts commit');
    assert.ok(
      idxParentUpdate > idxDelete && idxParentUpdate === store.opLog.length - 1,
      'Marking parent detailsStatus: complete must be strictly LAST'
    );
    assert.ok(store.opLog[idxParentUpdate].includes('detailsStatus=complete'));

    // Verify cloud contents & lossless re-hydration
    const entryAfter = store.getEntry(logId)!;
    assert.equal(entryAfter.parent.detailsStatus, 'complete');
    assert.equal(entryAfter.performedExercises.size, 20);
    assert.equal(entryAfter.sets.size, 500);
    assert.equal(entryAfter.painEvents.size, 20);
    assert.equal(entryAfter.sets.has('pe_00__s26'), false);

    const hydratedAfter = await store.hydrateAll();
    assert.equal(hydratedAfter.incompleteWritingLogs.length, 0);
    assert.equal(hydratedAfter.completeLogs.length, 1);
    const reassembled = hydratedAfter.completeLogs[0];
    assert.equal(reassembled.performedExercises?.length, 20);
    assert.equal(
      reassembled.performedExercises?.reduce((acc, ex) => acc + (ex.sets?.length || 0), 0),
      500
    );
    assert.equal(
      reassembled.performedExercises?.reduce((acc, ex) => acc + (ex.painEvents?.length || 0), 0),
      20
    );
    assert.equal(reassembled.performedExercises?.[19].painEvents?.[0].note, 'Lagana zategnutost na vježbi 20');
  });

  it('5. Kada NE postoji potpuni lokalni WorkoutLog: nema diff-deletea, parent ostaje writing, postojeća djeca ostaju netaknuta i naknadni sync s uređaja s potpunim zapisom uspješno završava oporavak', async () => {
    const store = new InMemoryWorkoutLogCloudStore();
    const largeLog = makeLargeWorkoutLog();
    const logId = makeSafeLogDocId(largeLog);

    // Interruption on Device 1 leaves parent in `writing` with 450 child docs
    await assert.rejects(() =>
      persistWorkoutLogWithAdapter({
        log: largeLog,
        ownerId: 'user_1',
        logId,
        sourceProvenance: 'local_authoritative',
        adapter: store.createAdapter(logId, { failOnUpsertBatchIndex: 1 }),
      })
    );

    const snapshotChildCountBefore =
      store.getEntry(logId)!.performedExercises.size +
      store.getEntry(logId)!.sets.size +
      store.getEntry(logId)!.painEvents.size;
    assert.equal(snapshotChildCountBefore, 450);

    // --- Device 2 syncs with NO local copy of largeLog ---
    const hydratedOnDevice2 = await store.hydrateAll();
    const device2Plan = planWritingLogRecoveries([], hydratedOnDevice2.incompleteWritingLogs);
    assert.equal(device2Plan.recoverable.length, 0);
    assert.equal(device2Plan.deferred.length, 1);
    assert.equal(device2Plan.deferred[0].docId, logId);

    // Even if saveWorkoutLogToCloud / persistWorkoutLogWithAdapter is called directly with:
    // (a) the marked incomplete cloud stub,
    // (b) a partial/truncated local log missing exercises, or
    // (c) an explicit `cloud_partial_writing` provenance
    store.opLog.length = 0;

    const markerAttempt = await persistWorkoutLogWithAdapter({
      log: hydratedOnDevice2.incompleteWritingLogs[0].incompleteMarkerLog,
      ownerId: 'user_1',
      logId,
      adapter: store.createAdapter(logId),
    });
    assert.equal(markerAttempt.outcome, 'deferred_missing_trusted_source');
    assert.equal(markerAttempt.diffDeleteCount, 0);
    assert.equal(markerAttempt.upsertedChildCount, 0);
    assert.equal(markerAttempt.finalizedComplete, false);

    const truncatedLocalLog: WorkoutLog = {
      ...largeLog,
      performedExercises: largeLog.performedExercises!.slice(0, 5), // Missing exercises 6..20!
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(truncatedLocalLog, store.getEntry(logId)!.parent),
      false
    );
    const truncatedAttempt = await persistWorkoutLogWithAdapter({
      log: truncatedLocalLog,
      ownerId: 'user_1',
      logId,
      sourceProvenance: 'local_authoritative',
      adapter: store.createAdapter(logId),
    });
    assert.equal(truncatedAttempt.outcome, 'deferred_missing_trusted_source');
    assert.equal(truncatedAttempt.diffDeleteCount, 0);
    assert.equal(truncatedAttempt.finalizedComplete, false);

    const explicitPartialCheck = canSafelyRecoverWritingWorkoutLog(
      largeLog,
      store.getEntry(logId)!.parent,
      'cloud_partial_writing'
    );
    assert.equal(explicitPartialCheck.allowed, false);

    // Verify ZERO write/delete/finalize operations happened during Device 2's sync and direct guard tests
    assert.equal(
      store.opLog.filter(op => !op.startsWith('getExistingParent:')).length,
      0,
      'No child reads, upserts, diff-deletes, or parent updates may run when recovery is deferred'
    );

    const entryStillWriting = store.getEntry(logId)!;
    assert.equal(entryStillWriting.parent.detailsStatus, 'writing');
    assert.equal(
      entryStillWriting.performedExercises.size +
        entryStillWriting.sets.size +
        entryStillWriting.painEvents.size,
      450,
      'All 450 already-written cloud child documents must remain completely preserved'
    );

    // --- Later, Device 1 comes back online with the complete local log and retries sync ---
    const hydratedOnDevice1Retry = await store.hydrateAll();
    const device1RetryPlan = planWritingLogRecoveries(
      [largeLog],
      hydratedOnDevice1Retry.incompleteWritingLogs
    );
    assert.equal(device1RetryPlan.recoverable.length, 1);
    assert.equal(device1RetryPlan.deferred.length, 0);

    const retryResult = await persistWorkoutLogWithAdapter({
      log: device1RetryPlan.recoverable[0].log,
      ownerId: 'user_1',
      logId,
      sourceProvenance: 'local_authoritative',
      adapter: store.createAdapter(logId),
    });

    assert.equal(retryResult.outcome, 'recovered_writing_complete');
    assert.equal(retryResult.upsertedChildCount, 540);
    assert.equal(retryResult.finalizedComplete, true);
    assert.equal(store.getEntry(logId)!.parent.detailsStatus, 'complete');

    // Device 2 now sees the complete, fully recovered WorkoutLog
    const hydratedDevice2Final = await store.hydrateAll();
    assert.equal(hydratedDevice2Final.incompleteWritingLogs.length, 0);
    assert.equal(hydratedDevice2Final.completeLogs.length, 1);
    assert.equal(hydratedDevice2Final.completeLogs[0].performedExercises?.length, 20);
  });

  it('6. Postojeći normalni tokovi (atomic create <=499, two-phase create >499, completed->completed update, skipped->completed upgrade, rest_day immutability i child-first brisanje) ostaju nepromijenjeni', async () => {
    const store = new InMemoryWorkoutLogCloudStore();

    // 6a. Normal atomic create (<= 499 children)
    const smallLog = makeSmallWorkoutLog();
    const smallId = makeSafeLogDocId(smallLog);
    const createSmallRes = await persistWorkoutLogWithAdapter({
      log: smallLog,
      ownerId: 'user_1',
      logId: smallId,
      sourceProvenance: 'local_authoritative',
      adapter: store.createAdapter(smallId),
    });
    assert.equal(createSmallRes.outcome, 'created_atomic');
    assert.equal(createSmallRes.upsertedChildCount, 8); // 2 pe + 5 sets + 1 painEvent
    assert.equal(createSmallRes.finalizedComplete, true);
    assert.equal(store.getEntry(smallId)!.parent.detailsStatus, 'complete');

    // 6b. Normal edit (completed -> completed): edit notes + drop 3rd set of squat -> safe diff-delete of removed set
    const editedSmallLog: WorkoutLog = {
      ...smallLog,
      userNotes: 'Ažurirana bilješka nakon treninga',
      performedExercises: [
        {
          ...smallLog.performedExercises![0],
          completedSets: 2,
          sets: smallLog.performedExercises![0].sets!.slice(0, 2),
        },
        smallLog.performedExercises![1],
      ],
    };
    const editRes = await persistWorkoutLogWithAdapter({
      log: editedSmallLog,
      ownerId: 'user_1',
      logId: smallId,
      sourceProvenance: 'local_authoritative',
      adapter: store.createAdapter(smallId),
    });
    assert.equal(editRes.outcome, 'updated_complete');
    assert.equal(editRes.upsertedChildCount, 7);
    assert.equal(editRes.diffDeleteCount, 1);
    assert.equal(store.getEntry(smallId)!.parent.userNotes, 'Ažurirana bilješka nakon treninga');
    assert.equal(store.getEntry(smallId)!.sets.size, 4);

    // 6c. Normal two-phase create (> 499 children without network failure)
    const largeLog = makeLargeWorkoutLog('2026-12-19', 'strength_large_happy_path');
    const largeId = makeSafeLogDocId(largeLog);
    const createLargeRes = await persistWorkoutLogWithAdapter({
      log: largeLog,
      ownerId: 'user_1',
      logId: largeId,
      sourceProvenance: 'local_authoritative',
      adapter: store.createAdapter(largeId),
    });
    assert.equal(createLargeRes.outcome, 'created_two_phase');
    assert.equal(createLargeRes.upsertedChildCount, 540);
    assert.equal(createLargeRes.finalizedComplete, true);
    assert.equal(store.getEntry(largeId)!.parent.detailsStatus, 'complete');

    // 6d. Upgrade skipped -> completed
    const skippedLog: WorkoutLog = {
      dateKey: '2026-12-20',
      workoutId: 'strength_skipped_then_done',
      title: 'Preskočeni Trening',
      type: 'strength_a',
      status: 'skipped',
      completedAt: '2026-12-20T08:00:00.000Z',
      durationMinutes: 0,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Preskočeno ujutro',
      completedExerciseIds: [],
    };
    const skippedId = makeSafeLogDocId(skippedLog);
    const skipCreate = await persistWorkoutLogWithAdapter({
      log: skippedLog,
      ownerId: 'user_1',
      logId: skippedId,
      adapter: store.createAdapter(skippedId),
    });
    assert.equal(skipCreate.outcome, 'created_atomic');

    const upgradedLog: WorkoutLog = {
      ...smallLog,
      dateKey: '2026-12-20',
      workoutId: 'strength_skipped_then_done',
      title: 'Nadoknađeni Trening',
    };
    const upgradeRes = await persistWorkoutLogWithAdapter({
      log: upgradedLog,
      ownerId: 'user_1',
      logId: skippedId,
      adapter: store.createAdapter(skippedId),
    });
    assert.equal(upgradeRes.outcome, 'updated_complete');
    assert.equal(store.getEntry(skippedId)!.parent.status, 'completed');
    assert.equal(store.getEntry(skippedId)!.performedExercises.size, 2);

    // 6e. Terminal rest_day immutability preserved
    const restDayLog: WorkoutLog = {
      dateKey: '2026-12-21',
      workoutId: 'rest_day_2026-12-21',
      title: 'Dan odmora',
      type: 'recovery_choice',
      status: 'rest_day',
      completedAt: '2026-12-21T09:00:00.000Z',
      durationMinutes: 0,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [],
    };
    const restId = makeSafeLogDocId(restDayLog);
    await persistWorkoutLogWithAdapter({
      log: restDayLog,
      ownerId: 'user_1',
      logId: restId,
      adapter: store.createAdapter(restId),
    });
    const restOverwrite = await persistWorkoutLogWithAdapter({
      log: { ...smallLog, dateKey: '2026-12-21', workoutId: 'rest_day_2026-12-21' },
      ownerId: 'user_1',
      logId: restId,
      adapter: store.createAdapter(restId),
    });
    assert.equal(restOverwrite.outcome, 'skipped_immutable');
    assert.equal(store.getEntry(restId)!.parent.status, 'rest_day');

    // 6f. Child-first deletion for large log (> 500 ops): all children deleted strictly before parentLog
    const deleteOrder = store.deleteChildFirst(largeId);
    assert.equal(deleteOrder.length, 541); // 20 painEvents + 500 sets + 20 performedExercises + 1 parentLog
    assert.equal(deleteOrder[deleteOrder.length - 1], `parentLog:${largeId}`);
    assert.ok(deleteOrder[0].startsWith('painEvent:'));
    assert.equal(store.getEntry(largeId), undefined);
  });
});

// ============================================================================
// Phase 5.1.3.2 – Strict local/cloud recovery trust validation
// ============================================================================

describe('Phase 5.1.3.2 – Stroga provjera potpunosti lokalnog WorkoutLog izvora', () => {
  const parentBase = {
    dateKey: '2026-12-18',
    workoutId: 'strength_small_normal',
    status: 'completed',
    schemaVersion: 2,
    detailsMode: 'normalized',
    detailsStatus: 'writing',
    sessionConfirmedWithoutExerciseTracking: false,
    completedExerciseIds: ['ex_squat', 'ex_pushup'],
    plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
  };

  it('odbija lokalnu potvrdu bez praćenja ako cloud parent nije potvrdio isti način rada', () => {
    const local = {
      ...makeSmallWorkoutLog(),
      sessionConfirmedWithoutExerciseTracking: true,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...parentBase,
        sessionConfirmedWithoutExerciseTracking: false,
      }),
      false
    );
  });

  it('odbija cloud potvrdu bez praćenja ako lokalni zapis nema istu potvrdu', () => {
    const local = {
      ...makeSmallWorkoutLog(),
      sessionConfirmedWithoutExerciseTracking: false,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...parentBase,
        sessionConfirmedWithoutExerciseTracking: true,
      }),
      false
    );
  });

  it('prihvaća potvrdu cijele sesije bez praćenja samo kada je potvrda true na obje strane', () => {
    const local = {
      ...makeSmallWorkoutLog(),
      sessionConfirmedWithoutExerciseTracking: true,
      performedExercises: undefined,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...parentBase,
        sessionConfirmedWithoutExerciseTracking: true,
        completedExerciseIds: [],
        plannedExerciseIds: [],
      }),
      true
    );
  });

  it('odbija lokalni zapis kojem nedostaje planirana vježba iako su sve cloud-completed vježbe prisutne', () => {
    const base = makeSmallWorkoutLog();
    const local: WorkoutLog = {
      ...base,
      plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      performedExercises: [
        ...base.performedExercises!,
        {
          exerciseId: 'ex_lunge',
          name: 'Iskorak',
          status: 'skipped',
          plannedSets: 3,
          completedSets: 0,
        },
      ].filter(row => row.exerciseId !== 'ex_lunge'),
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...parentBase,
        completedExerciseIds: ['ex_squat', 'ex_pushup'],
      }),
      false
    );
  });

  it('prihvaća zamjensku vježbu kada originalExerciseId predstavlja planiranu vježbu', () => {
    const base = makeSmallWorkoutLog();
    const local: WorkoutLog = {
      ...base,
      completedExerciseIds: ['ex_squat', 'ex_pushup'],
      plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      performedExercises: [
        base.performedExercises![0],
        {
          ...base.performedExercises![1],
          exerciseId: 'ex_pushup_incline',
          originalExerciseId: 'ex_pushup',
          wasReplaced: true,
        },
      ],
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...parentBase,
        completedExerciseIds: ['ex_squat', 'ex_pushup'],
        plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      }),
      true
    );
  });

  it('prihvaća potpuni lokalni zapis kada su sve planned i completed vježbe zastupljene', () => {
    const base = makeSmallWorkoutLog();
    const local: WorkoutLog = {
      ...base,
      performedExercises: [
        ...base.performedExercises!,
        {
          exerciseId: 'ex_lunge',
          name: 'Iskorak',
          status: 'skipped',
          plannedSets: 3,
          completedSets: 0,
        },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(local, parentBase), true);
  });
});

