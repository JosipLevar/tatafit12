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
  MAX_CLOUD_EXERCISE_ID_LIST_LENGTH,
  MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION,
  persistWorkoutLogWithAdapter,
  planWorkoutLogDeletionBatches,
  planWritingLogRecoveries,
  readCloudExerciseIds,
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
// Phase 5.1.3.2 – Strict local/cloud recovery trust validation (TS2322 fixed)
// ============================================================================

describe('Phase 5.1.3.2 – Stroga provjera potpunosti lokalnog WorkoutLog izvora', () => {
  const parentBase = {
    dateKey: '2026-12-18',
    workoutId: 'strength_small_normal',
    plannedWorkoutId: 'strength_small_normal',
    status: 'completed',
    schemaVersion: 2,
    detailsMode: 'normalized',
    detailsStatus: 'writing',
    sessionConfirmedWithoutExerciseTracking: false,
    completedExerciseIds: ['ex_squat', 'ex_pushup'],
    plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
  };

  it('odbija lokalnu potvrdu bez praćenja ako cloud parent nije potvrdio isti način rada', () => {
    const local: WorkoutLog = {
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
    const local: WorkoutLog = {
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

  it('prihvaća potvrdu cijele sesije bez praćenja samo kada je potvrda true na obje strane i bez pojedinačnog praćenja', () => {
    const local: WorkoutLog = {
      ...makeSmallWorkoutLog(),
      sessionConfirmedWithoutExerciseTracking: true,
      completedExerciseIds: [],
      plannedExerciseIds: [],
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
    const fullRows: PerformedExerciseRecord[] = [
      ...base.performedExercises!,
      {
        exerciseId: 'ex_lunge',
        name: 'Iskorak',
        status: 'skipped',
        plannedSets: 3,
        completedSets: 0,
      },
    ];
    const local: WorkoutLog = {
      ...base,
      plannedWorkoutId: 'strength_small_normal',
      plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      performedExercises: fullRows.filter(row => row.exerciseId !== 'ex_lunge'),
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
      plannedWorkoutId: 'strength_small_normal',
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
      plannedWorkoutId: 'strength_small_normal',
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

// ============================================================================
// Phase 5.1.3.3 – Case C, Whole-Workout Swaps, skippedExerciseIds & readCloudExerciseIds
// ============================================================================

describe('Phase 5.1.3.3 – Case C (potvrđena sesija s djelomičnim praćenjem vježbi)', () => {
  const baseCloud = {
    dateKey: '2026-12-18',
    workoutId: 'strength_case_c',
    plannedWorkoutId: 'strength_case_c',
    status: 'completed',
    schemaVersion: 2,
    detailsMode: 'normalized',
    detailsStatus: 'writing',
    sessionConfirmedWithoutExerciseTracking: true,
  };

  it('1. Oba flaga true bez pojedinačnog praćenja – legitimni zapis se prihvaća', () => {
    const local: WorkoutLog = {
      ...makeSmallWorkoutLog('2026-12-18', 'strength_case_c'),
      plannedWorkoutId: 'strength_case_c',
      sessionConfirmedWithoutExerciseTracking: true,
      completedExerciseIds: [],
      plannedExerciseIds: [],
      performedExercises: undefined,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...baseCloud,
        completedExerciseIds: [],
        plannedExerciseIds: [],
      }),
      true
    );
  });

  it('2. Oba flaga true, ali postoje completedExerciseIds i lokalnom zapisu nedostaje performedExercises – zapis se odbija', () => {
    const localMissingDetails: WorkoutLog = {
      ...makeSmallWorkoutLog('2026-12-18', 'strength_case_c'),
      plannedWorkoutId: 'strength_case_c',
      sessionConfirmedWithoutExerciseTracking: true,
      completedExerciseIds: ['ex_squat'],
      plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      performedExercises: undefined,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(localMissingDetails, {
        ...baseCloud,
        completedExerciseIds: ['ex_squat'],
        plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      }),
      false
    );

    const localTruncatedDetails: WorkoutLog = {
      ...localMissingDetails,
      performedExercises: [
        {
          exerciseId: 'ex_pushup',
          name: 'Sklekovi',
          status: 'unconfirmed',
          plannedSets: 2,
        },
      ],
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(localTruncatedDetails, {
        ...baseCloud,
        completedExerciseIds: ['ex_squat'],
        plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      }),
      false
    );
  });

  it('3. Oba flaga true, postoje završene i preskočene vježbe i sve su pravilno zastupljene – zapis se prihvaća', () => {
    const base = makeSmallWorkoutLog('2026-12-18', 'strength_case_c');
    const local: WorkoutLog = {
      ...base,
      plannedWorkoutId: 'strength_case_c',
      sessionConfirmedWithoutExerciseTracking: true,
      completedExerciseIds: ['ex_squat'],
      skippedExerciseIds: ['ex_lunge'],
      plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      performedExercises: [
        base.performedExercises![0], // ex_squat: completed
        {
          exerciseId: 'ex_pushup',
          name: 'Sklekovi',
          status: 'unconfirmed',
          plannedSets: 2,
        },
        {
          exerciseId: 'ex_lunge',
          name: 'Iskorak',
          status: 'skipped',
          plannedSets: 3,
          completedSets: 0,
        },
      ],
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...baseCloud,
        completedExerciseIds: ['ex_squat'],
        skippedExerciseIds: ['ex_lunge'],
        plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      }),
      true
    );
  });

  it('4. Postoji skippedExerciseIds, ali nedostaje odgovarajuća lokalna evidencija – zapis se odbija', () => {
    const base = makeSmallWorkoutLog('2026-12-18', 'strength_case_c');
    const local: WorkoutLog = {
      ...base,
      plannedWorkoutId: 'strength_case_c',
      sessionConfirmedWithoutExerciseTracking: true,
      completedExerciseIds: ['ex_squat'],
      plannedExerciseIds: ['ex_squat', 'ex_lunge'],
      performedExercises: [base.performedExercises![0]],
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(local, {
        ...baseCloud,
        completedExerciseIds: ['ex_squat'],
        skippedExerciseIds: ['ex_lunge'],
        plannedExerciseIds: ['ex_squat', 'ex_lunge'],
      }),
      false
    );
  });
});

describe('Phase 5.1.3.3 – Zamjena cijelog treninga (customWorkoutSwap / customAiWorkout) i zamjena pojedinačne vježbe', () => {
  it('prihvaća customWorkoutSwap kada plannedWorkoutId !== workoutId i oporavlja cloud zapis iz potpunog lokalnog zapisa', async () => {
    const swappedLog: WorkoutLog = {
      ...makeLargeWorkoutLog('2026-12-18', 'back_bulletproof_2026-12-18'),
      title: 'Zamjenski trening za leđa',
      type: 'back_bulletproof',
      plannedWorkoutId: 'strength_a_2026-12-18',
      plannedTitle: 'Trening A – Snaga',
      plannedType: 'strength_a',
      // Original planned workout had completely different exercises
      plannedExerciseIds: ['orig_squat', 'orig_rdl', 'orig_calf_raise'],
    };

    const store = new InMemoryWorkoutLogCloudStore();
    const logId = makeSafeLogDocId(swappedLog);

    // Simulate interrupted two-phase write (> 499 children) leaving parent in `writing`
    await assert.rejects(() =>
      persistWorkoutLogWithAdapter({
        log: swappedLog,
        ownerId: 'user_1',
        logId,
        sourceProvenance: 'local_authoritative',
        adapter: store.createAdapter(logId, { failOnUpsertBatchIndex: 1 }),
      })
    );

    const cloudParent = store.getEntry(logId)!.parent;
    assert.equal(cloudParent.detailsStatus, 'writing');
    assert.equal(cloudParent.plannedWorkoutId, 'strength_a_2026-12-18');
    assert.equal(cloudParent.workoutId, 'back_bulletproof_2026-12-18');
    assert.equal(isTrustedCompleteLocalWorkoutLog(swappedLog, cloudParent), true);

    const recoveryRes = await persistWorkoutLogWithAdapter({
      log: swappedLog,
      ownerId: 'user_1',
      logId,
      sourceProvenance: 'local_authoritative',
      adapter: store.createAdapter(logId),
    });
    assert.equal(recoveryRes.outcome, 'recovered_writing_complete');
    assert.equal(recoveryRes.finalizedComplete, true);
    assert.equal(store.getEntry(logId)!.parent.detailsStatus, 'complete');
  });

  it('prihvaća customAiWorkout kada plannedWorkoutId !== workoutId i sve AI vježbe su u performedExercises', () => {
    const aiLog: WorkoutLog = {
      dateKey: '2026-12-18',
      workoutId: 'ai_custom_2026-12-18',
      title: 'AI Prilagođeni Trening',
      type: 'calisthenics',
      status: 'completed',
      completedAt: '2026-12-18T11:00:00.000Z',
      durationMinutes: 25,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'AI zamjenski trening',
      schemaVersion: 2,
      plannedWorkoutId: 'strength_b_2026-12-18',
      plannedExerciseIds: ['orig_pushup', 'orig_row', 'orig_plank'],
      completedExerciseIds: ['ai_ex_0_1734521899', 'ai_ex_1_1734521900'],
      performedExercises: [
        {
          exerciseId: 'ai_ex_0_1734521899',
          name: 'AI Bird Dog',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
        },
        {
          exerciseId: 'ai_ex_1_1734521900',
          name: 'AI Glute Bridge',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
        },
      ],
    };

    const cloudParent = {
      dateKey: '2026-12-18',
      workoutId: 'ai_custom_2026-12-18',
      plannedWorkoutId: 'strength_b_2026-12-18',
      status: 'completed',
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      plannedExerciseIds: ['orig_pushup', 'orig_row', 'orig_plank'],
      completedExerciseIds: ['ai_ex_0_1734521899', 'ai_ex_1_1734521900'],
    };

    assert.equal(isTrustedCompleteLocalWorkoutLog(aiLog, cloudParent), true);
  });

  it('prihvaća djelomično završeni zamjenski trening (završene + preskočene aktivne vježbe)', () => {
    const partialSwapLog: WorkoutLog = {
      dateKey: '2026-12-18',
      workoutId: 'hip_mobility_2026-12-18',
      title: 'Mobilnost kukova',
      type: 'hip_mobility',
      status: 'completed',
      completedAt: '2026-12-18T11:30:00.000Z',
      durationMinutes: 18,
      painRating: 2,
      difficultyFeedback: 'just_right',
      userNotes: 'Djelomično završen zamjenski trening',
      schemaVersion: 2,
      plannedWorkoutId: 'strength_c_2026-12-18',
      plannedExerciseIds: ['orig_c1', 'orig_c2', 'orig_c3'],
      completedExerciseIds: ['hip_90_90'],
      skippedExerciseIds: ['hip_cossack'],
      performedExercises: [
        {
          exerciseId: 'hip_90_90',
          name: '90/90 rotacija kuka',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
        },
        {
          exerciseId: 'hip_cossack',
          name: 'Cossack čučanj',
          status: 'skipped',
          plannedSets: 2,
          completedSets: 0,
        },
      ],
    };

    const cloudParent = {
      dateKey: '2026-12-18',
      workoutId: 'hip_mobility_2026-12-18',
      plannedWorkoutId: 'strength_c_2026-12-18',
      status: 'completed',
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      plannedExerciseIds: ['orig_c1', 'orig_c2', 'orig_c3'],
      completedExerciseIds: ['hip_90_90'],
      skippedExerciseIds: ['hip_cossack'],
    };

    assert.equal(isTrustedCompleteLocalWorkoutLog(partialSwapLog, cloudParent), true);
  });

  it('odbija nepotpun lokalni zapis zamjenskog treninga (nedostaje završena, preskočena ili prazni performedExercises)', () => {
    const cloudParent = {
      dateKey: '2026-12-18',
      workoutId: 'hip_mobility_2026-12-18',
      plannedWorkoutId: 'strength_c_2026-12-18',
      status: 'completed',
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      plannedExerciseIds: ['orig_c1', 'orig_c2'],
      completedExerciseIds: ['hip_90_90', 'hip_car'],
      skippedExerciseIds: ['hip_cossack'],
    };

    const baseSwap: WorkoutLog = {
      dateKey: '2026-12-18',
      workoutId: 'hip_mobility_2026-12-18',
      title: 'Mobilnost kukova',
      type: 'hip_mobility',
      status: 'completed',
      completedAt: '2026-12-18T11:30:00.000Z',
      durationMinutes: 18,
      painRating: 2,
      difficultyFeedback: 'just_right',
      userNotes: '',
      schemaVersion: 2,
      plannedWorkoutId: 'strength_c_2026-12-18',
      plannedExerciseIds: ['orig_c1', 'orig_c2'],
      completedExerciseIds: ['hip_90_90', 'hip_car'],
      skippedExerciseIds: ['hip_cossack'],
    };

    // Missing completed active exercise `hip_car`
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseSwap,
          performedExercises: [
            { exerciseId: 'hip_90_90', name: '90/90', status: 'completed' },
            { exerciseId: 'hip_cossack', name: 'Cossack', status: 'skipped' },
          ],
        },
        cloudParent
      ),
      false
    );

    // Missing skipped active exercise `hip_cossack`
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseSwap,
          performedExercises: [
            { exerciseId: 'hip_90_90', name: '90/90', status: 'completed' },
            { exerciseId: 'hip_car', name: 'Hip CAR', status: 'completed' },
          ],
        },
        cloudParent
      ),
      false
    );

    // Empty performedExercises on swapped workout
    assert.equal(
      isTrustedCompleteLocalWorkoutLog({ ...baseSwap, performedExercises: [] }, cloudParent),
      false
    );
  });

  it('prihvaća valjanu pojedinačnu zamjenu vježbe (preko exerciseId i originalExerciseId uz replacedExercises manifest)', () => {
    const base = makeSmallWorkoutLog();
    const localWithReplacement: WorkoutLog = {
      ...base,
      plannedWorkoutId: 'strength_small_normal',
      plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      completedExerciseIds: ['ex_squat', 'ex_pushup_incline'],
      replacedExercises: [
        {
          originalExerciseId: 'ex_pushup',
          originalExerciseName: 'Sklekovi',
          replacementExerciseId: 'ex_pushup_incline',
          replacementExerciseName: 'Kosi sklekovi',
        },
      ],
      performedExercises: [
        base.performedExercises![0],
        {
          ...base.performedExercises![1],
          exerciseId: 'ex_pushup_incline',
          originalExerciseId: 'ex_pushup',
          name: 'Kosi sklekovi',
          status: 'completed',
          wasReplaced: true,
        },
      ],
    };

    const cloudParent = {
      dateKey: '2026-12-18',
      workoutId: 'strength_small_normal',
      plannedWorkoutId: 'strength_small_normal',
      status: 'completed',
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      completedExerciseIds: ['ex_squat', 'ex_pushup_incline'],
      replacedExercises: [
        {
          originalExerciseId: 'ex_pushup',
          originalExerciseName: 'Sklekovi',
          replacementExerciseId: 'ex_pushup_incline',
          replacementExerciseName: 'Kosi sklekovi',
        },
      ],
    };

    assert.equal(isTrustedCompleteLocalWorkoutLog(localWithReplacement, cloudParent), true);

    // Reject if local log lost the replacement and still only has the original exercise
    const staleUnreplacedLocal: WorkoutLog = {
      ...base,
      plannedWorkoutId: 'strength_small_normal',
      plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      completedExerciseIds: ['ex_squat', 'ex_pushup'],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(staleUnreplacedLocal, cloudParent), false);
  });
});

describe('Phase 5.1.3.3 – Validacija skippedExerciseIds (običan trening, pojedinačna zamjena i zamjena cijelog treninga)', () => {
  it('običan trening: zahtijeva status skipped za preskočenu vježbu i odbija ako je zamijenjen statusom completed ili nedostaje', () => {
    const base = makeSmallWorkoutLog();
    const cloudParent = {
      dateKey: '2026-12-18',
      workoutId: 'strength_small_normal',
      plannedWorkoutId: 'strength_small_normal',
      status: 'completed',
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      completedExerciseIds: ['ex_squat', 'ex_pushup'],
      skippedExerciseIds: ['ex_lunge'],
    };

    // Valid: ex_lunge has status === 'skipped'
    const validLocal: WorkoutLog = {
      ...base,
      plannedWorkoutId: 'strength_small_normal',
      plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      skippedExerciseIds: ['ex_lunge'],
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
    assert.equal(isTrustedCompleteLocalWorkoutLog(validLocal, cloudParent), true);

    // Invalid: ex_lunge wrongly marked as 'completed' instead of 'skipped'
    const wrongStatusLocal: WorkoutLog = {
      ...validLocal,
      performedExercises: [
        ...base.performedExercises!,
        {
          exerciseId: 'ex_lunge',
          name: 'Iskorak',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
        },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(wrongStatusLocal, cloudParent), false);

    // Invalid: ex_lunge marked 'unconfirmed' instead of 'skipped'
    const unconfirmedLocal: WorkoutLog = {
      ...validLocal,
      performedExercises: [
        ...base.performedExercises!,
        {
          exerciseId: 'ex_lunge',
          name: 'Iskorak',
          status: 'unconfirmed',
          plannedSets: 3,
        },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(unconfirmedLocal, cloudParent), false);
  });

  it('pojedinačna zamjena: preskočena zamjenska vježba prihvaća se samo uz status skipped', () => {
    const base = makeSmallWorkoutLog();
    const cloudParent = {
      dateKey: '2026-12-18',
      workoutId: 'strength_small_normal',
      plannedWorkoutId: 'strength_small_normal',
      status: 'completed',
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      completedExerciseIds: ['ex_squat'],
      skippedExerciseIds: ['ex_pushup_incline'],
      replacedExercises: [
        {
          originalExerciseId: 'ex_pushup',
          originalExerciseName: 'Sklekovi',
          replacementExerciseId: 'ex_pushup_incline',
          replacementExerciseName: 'Kosi sklekovi',
        },
      ],
    };

    const validReplacedSkip: WorkoutLog = {
      ...base,
      plannedWorkoutId: 'strength_small_normal',
      plannedExerciseIds: ['ex_squat', 'ex_pushup'],
      completedExerciseIds: ['ex_squat'],
      skippedExerciseIds: ['ex_pushup_incline'],
      performedExercises: [
        base.performedExercises![0],
        {
          exerciseId: 'ex_pushup_incline',
          originalExerciseId: 'ex_pushup',
          name: 'Kosi sklekovi',
          status: 'skipped',
          wasReplaced: true,
        },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(validReplacedSkip, cloudParent), true);

    const completedInsteadOfSkipped: WorkoutLog = {
      ...validReplacedSkip,
      performedExercises: [
        base.performedExercises![0],
        {
          exerciseId: 'ex_pushup_incline',
          originalExerciseId: 'ex_pushup',
          name: 'Kosi sklekovi',
          status: 'completed',
          wasReplaced: true,
        },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(completedInsteadOfSkipped, cloudParent), false);
  });

  it('zamjena cijelog treninga: ne uspoređuje izvorne plannedExerciseIds s aktivnim treningom, ali strogo provjerava skippedExerciseIds aktivnog treninga', () => {
    const cloudParent = {
      dateKey: '2026-12-18',
      workoutId: 'spine_thoracic_2026-12-18',
      plannedWorkoutId: 'strength_a_2026-12-18',
      status: 'completed',
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      plannedExerciseIds: ['orig_squat', 'orig_hinge', 'orig_split_squat'],
      completedExerciseIds: ['thoracic_open_book'],
      skippedExerciseIds: ['thoracic_wall_slide'],
    };

    const validSwappedSkip: WorkoutLog = {
      dateKey: '2026-12-18',
      workoutId: 'spine_thoracic_2026-12-18',
      title: 'Torakalna mobilnost',
      type: 'spine_thoracic',
      status: 'completed',
      completedAt: '2026-12-18T12:00:00.000Z',
      durationMinutes: 15,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      schemaVersion: 2,
      plannedWorkoutId: 'strength_a_2026-12-18',
      plannedExerciseIds: ['orig_squat', 'orig_hinge', 'orig_split_squat'],
      completedExerciseIds: ['thoracic_open_book'],
      skippedExerciseIds: ['thoracic_wall_slide'],
      performedExercises: [
        { exerciseId: 'thoracic_open_book', name: 'Open Book', status: 'completed' },
        { exerciseId: 'thoracic_wall_slide', name: 'Wall Slide', status: 'skipped' },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(validSwappedSkip, cloudParent), true);

    // Substituting skipped -> completed in swapped workout MUST fail
    const swappedWrongStatus: WorkoutLog = {
      ...validSwappedSkip,
      performedExercises: [
        { exerciseId: 'thoracic_open_book', name: 'Open Book', status: 'completed' },
        { exerciseId: 'thoracic_wall_slide', name: 'Wall Slide', status: 'completed' },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(swappedWrongStatus, cloudParent), false);
  });
});

describe('Phase 5.1.3.3 – Ojačani readCloudExerciseIds (fail-closed validacija cloud podataka)', () => {
  const validLocal = makeSmallWorkoutLog();
  const validCloudBase = {
    dateKey: '2026-12-18',
    workoutId: 'strength_small_normal',
    plannedWorkoutId: 'strength_small_normal',
    status: 'completed',
    schemaVersion: 2,
    detailsMode: 'normalized',
    detailsStatus: 'writing',
    completedExerciseIds: ['ex_squat', 'ex_pushup'],
    plannedExerciseIds: ['ex_squat', 'ex_pushup'],
  };

  it('odbija prazan string, string sa samo razmacima i ne-trimmirani string', () => {
    assert.equal(readCloudExerciseIds({ completedExerciseIds: ['ex_squat', ''] }, 'completedExerciseIds', { required: true }), null);
    assert.equal(readCloudExerciseIds({ completedExerciseIds: ['   '] }, 'completedExerciseIds', { required: true }), null);
    assert.equal(readCloudExerciseIds({ completedExerciseIds: [' ex_squat '] }, 'completedExerciseIds', { required: true }), null);

    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, { ...validCloudBase, completedExerciseIds: ['ex_squat', ''] }),
      false
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, { ...validCloudBase, plannedExerciseIds: ['ex_squat', '   '] }),
      false
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, { ...validCloudBase, skippedExerciseIds: [' ex_pushup '] }),
      false
    );
  });

  it('odbija ne-string vrijednosti u listi ID-jeva', () => {
    const badValues: unknown[] = [123, null, undefined, true, { id: 'ex_squat' }, ['ex_squat']];
    for (const bad of badValues) {
      assert.equal(
        readCloudExerciseIds({ completedExerciseIds: ['ex_squat', bad] }, 'completedExerciseIds', { required: true }),
        null
      );
      assert.equal(
        isTrustedCompleteLocalWorkoutLog(validLocal, {
          ...validCloudBase,
          plannedExerciseIds: ['ex_squat', bad],
        }),
        false
      );
    }
  });

  it('odbija duplicirane ID-jeve i kontradiktorno preklapanje completed + skipped', () => {
    assert.equal(
      readCloudExerciseIds({ completedExerciseIds: ['ex_squat', 'ex_squat'] }, 'completedExerciseIds', { required: true }),
      null
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, {
        ...validCloudBase,
        completedExerciseIds: ['ex_squat', 'ex_squat'],
      }),
      false
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, {
        ...validCloudBase,
        plannedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_pushup'],
      }),
      false
    );
    // Same exercise simultaneously in completedExerciseIds and skippedExerciseIds
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, {
        ...validCloudBase,
        completedExerciseIds: ['ex_squat', 'ex_pushup'],
        skippedExerciseIds: ['ex_pushup'],
      }),
      false
    );
  });

  it('odbija neispravne strukture i nedostajuće obavezne liste', () => {
    // Missing required completedExerciseIds
    const withoutCompleted: Record<string, unknown> = { ...validCloudBase };
    delete withoutCompleted.completedExerciseIds;
    assert.equal(readCloudExerciseIds(withoutCompleted, 'completedExerciseIds', { required: true }), null);
    assert.equal(isTrustedCompleteLocalWorkoutLog(validLocal, withoutCompleted), false);

    // Optional plannedExerciseIds / skippedExerciseIds allowed when undefined
    assert.deepEqual(readCloudExerciseIds({}, 'plannedExerciseIds', { required: false }), []);
    assert.deepEqual(readCloudExerciseIds({}, 'skippedExerciseIds', { required: false }), []);

    // Non-array structures rejected
    for (const nonArray of [null, 'ex_squat', 42, { 0: 'ex_squat' }, true]) {
      assert.equal(
        readCloudExerciseIds({ completedExerciseIds: nonArray }, 'completedExerciseIds', { required: true }),
        null
      );
      assert.equal(
        isTrustedCompleteLocalWorkoutLog(validLocal, { ...validCloudBase, skippedExerciseIds: nonArray }),
        false
      );
    }

    // Malformed sessionConfirmedWithoutExerciseTracking, plannedWorkoutId, replacedExercises
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, {
        ...validCloudBase,
        sessionConfirmedWithoutExerciseTracking: 'true',
      }),
      false
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, {
        ...validCloudBase,
        plannedWorkoutId: '   ',
      }),
      false
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, {
        ...validCloudBase,
        replacedExercises: [{ originalExerciseId: '', replacementExerciseId: 'ex_pushup_incline' }],
      }),
      false
    );
  });

  it('odbija prevelike nizove i preduge ID-jeve usklađeno s Firestore granicama (30 za aktivne/performedExercises, 60 za swapped plannedExerciseIds, 120 znakova po ID-ju)', () => {
    const ids31 = Array.from({ length: MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION + 1 }, (_, i) => `ex_${i}`);
    assert.equal(
      readCloudExerciseIds({ completedExerciseIds: ids31 }, 'completedExerciseIds', {
        required: true,
        maxLen: MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION,
      }),
      null
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, { ...validCloudBase, completedExerciseIds: ids31 }),
      false
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, { ...validCloudBase, plannedExerciseIds: ids31 }),
      false
    );

    // Swapped workout plannedExerciseIds honors Firestore 60-item limit (accepts <= 60, rejects 61)
    const ids60 = Array.from({ length: MAX_CLOUD_EXERCISE_ID_LIST_LENGTH }, (_, i) => `orig_${i}`);
    const ids61 = Array.from({ length: MAX_CLOUD_EXERCISE_ID_LIST_LENGTH + 1 }, (_, i) => `orig_${i}`);
    const swappedCloud60 = {
      ...validCloudBase,
      plannedWorkoutId: 'other_planned_workout',
      plannedExerciseIds: ids60,
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(validLocal, swappedCloud60), true);
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, { ...swappedCloud60, plannedExerciseIds: ids61 }),
      false
    );

    // Overlong single exercise ID (> 120 chars, exceeding Firestore isValidExerciseKey)
    const tooLongId = 'e'.repeat(121);
    assert.equal(
      readCloudExerciseIds({ completedExerciseIds: [tooLongId] }, 'completedExerciseIds', { required: true }),
      null
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(validLocal, { ...validCloudBase, completedExerciseIds: [tooLongId] }),
      false
    );
  });
});

describe('Phase 5.1.3.3 – Case A lokalna konzistentnost (cloud bez pojedinačnog praćenja)', () => {
  const cloudCaseAParent: Record<string, unknown> = {
    dateKey: '2026-04-28',
    workoutId: 'session_confirm_case_a',
    status: 'completed',
    completedAt: '2026-04-28T07:30:00.000Z',
    sessionConfirmedWithoutExerciseTracking: true,
    completedExerciseIds: [],
    plannedExerciseIds: [],
    detailsMode: 'normalized',
    detailsStatus: 'writing',
  };

  const baseLocalCaseA: WorkoutLog = {
    dateKey: '2026-04-28',
    workoutId: 'session_confirm_case_a',
    title: 'Jutarnji trening bez pojedinačnog praćenja',
    type: 'strength_a',
    status: 'completed',
    completedAt: '2026-04-28T07:30:00.000Z',
    durationMinutes: 25,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    completedExerciseIds: [],
    sessionConfirmedWithoutExerciseTracking: true,
  };

  it('čuva legitimni čisti Case A kada ni cloud ni lokalni zapis nemaju pojedinačne podatke o vježbama', () => {
    assert.equal(isTrustedCompleteLocalWorkoutLog(baseLocalCaseA, cloudCaseAParent), true);
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        { ...baseLocalCaseA, completedExerciseIds: [], skippedExerciseIds: [], performedExercises: [] },
        cloudCaseAParent
      ),
      true
    );
  });

  it('odbija 1 lokalni completedExerciseId kada nedostaju performedExercises (undefined ili [])', () => {
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          completedExerciseIds: ['ex_squat'],
          performedExercises: undefined,
        },
        cloudCaseAParent
      ),
      false
    );
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          completedExerciseIds: ['ex_squat'],
          performedExercises: [],
        },
        cloudCaseAParent
      ),
      false
    );
  });

  it('odbija djelomično zastupljene lokalne completedExerciseIds (npr. 3 ID-ja, samo 1 performedExercises red)', () => {
    const partialLocal: WorkoutLog = {
      ...baseLocalCaseA,
      completedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      performedExercises: [
        { exerciseId: 'ex_squat', name: 'Čučanj', status: 'completed' },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(partialLocal, cloudCaseAParent), false);

    // Also reject when all 3 rows exist, but one does NOT have status === 'completed'
    const wrongStatusLocal: WorkoutLog = {
      ...baseLocalCaseA,
      completedExerciseIds: ['ex_squat', 'ex_pushup', 'ex_lunge'],
      performedExercises: [
        { exerciseId: 'ex_squat', name: 'Čučanj', status: 'completed' },
        { exerciseId: 'ex_pushup', name: 'Sklekovi', status: 'completed' },
        { exerciseId: 'ex_lunge', name: 'Iskorak', status: 'unconfirmed' },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(wrongStatusLocal, cloudCaseAParent), false);
  });

  it('odbija neispravan lokalni skipped status, nedostajući skipped red i preklapanje completed/skipped ID-jeva', () => {
    // skippedExerciseIds backed by status === 'completed' -> false
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          skippedExerciseIds: ['ex_lunge'],
          performedExercises: [
            { exerciseId: 'ex_lunge', name: 'Iskorak', status: 'completed' },
          ],
        },
        cloudCaseAParent
      ),
      false
    );

    // skippedExerciseIds backed by status === 'unconfirmed' -> false
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          skippedExerciseIds: ['ex_lunge'],
          performedExercises: [
            { exerciseId: 'ex_lunge', name: 'Iskorak', status: 'unconfirmed' },
          ],
        },
        cloudCaseAParent
      ),
      false
    );

    // skippedExerciseIds missing from performedExercises -> false
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          completedExerciseIds: ['ex_squat'],
          skippedExerciseIds: ['ex_lunge'],
          performedExercises: [
            { exerciseId: 'ex_squat', name: 'Čučanj', status: 'completed' },
          ],
        },
        cloudCaseAParent
      ),
      false
    );

    // Overlapping ID in both local completedExerciseIds and skippedExerciseIds -> false
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          completedExerciseIds: ['ex_squat'],
          skippedExerciseIds: ['ex_squat'],
          performedExercises: [
            { exerciseId: 'ex_squat', name: 'Čučanj', status: 'completed' },
            { exerciseId: 'ex_squat', name: 'Čučanj', status: 'skipped' },
          ],
        },
        cloudCaseAParent
      ),
      false
    );
  });

  it('odbija strukturno neispravan lokalni performedExercises red i prihvaća valjane unconfirmed redove kada cloud nema pojedinačne podatke', () => {
    const emptyExerciseIdRow = {
      exerciseId: '',
      name: 'Čučanj',
      status: 'unconfirmed',
    } as PerformedExerciseRecord;
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          performedExercises: [emptyExerciseIdRow],
        },
        cloudCaseAParent
      ),
      false
    );

    const invalidStatusRow = {
      exerciseId: 'ex_squat',
      name: 'Čučanj',
      status: 'bogus_status' as PerformedExerciseRecord['status'],
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          performedExercises: [invalidStatusRow],
        },
        cloudCaseAParent
      ),
      false
    );

    const invalidSetsRow: PerformedExerciseRecord = {
      exerciseId: 'ex_squat',
      name: 'Čučanj',
      status: 'unconfirmed',
      sets: 'not-an-array' as unknown as PerformedExerciseRecord['sets'],
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          performedExercises: [invalidSetsRow],
        },
        cloudCaseAParent
      ),
      false
    );

    // Valid unconfirmed performedExercises rows are structurally valid and accepted
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        {
          ...baseLocalCaseA,
          performedExercises: [
            { exerciseId: 'ex_squat', name: 'Čučanj', status: 'unconfirmed' },
            { exerciseId: 'ex_pushup', name: 'Sklekovi', status: 'unconfirmed' },
          ],
        },
        cloudCaseAParent
      ),
      true
    );
  });

  it('prihvaća potpuno zastupljene lokalne completedExerciseIds i skippedExerciseIds u performedExercises s odgovarajućim statusima', () => {
    const completeLocal: WorkoutLog = {
      ...baseLocalCaseA,
      completedExerciseIds: ['ex_squat', 'ex_pushup'],
      skippedExerciseIds: ['ex_lunge'],
      performedExercises: [
        { exerciseId: 'ex_squat', name: 'Čučanj', status: 'completed' },
        { exerciseId: 'ex_pushup', name: 'Sklekovi', status: 'completed' },
        { exerciseId: 'ex_lunge', name: 'Iskorak', status: 'skipped' },
      ],
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(completeLocal, cloudCaseAParent), true);
  });
});

describe('Phase 5.1.3.4 – Potpuna validacija ugniježđenih podataka u performedExercises', () => {
  const cloudParent: Record<string, unknown> = {
    dateKey: '2026-04-29',
    workoutId: 'strength_a_nested_5134',
    status: 'completed',
    completedAt: '2026-04-29T08:00:00.000Z',
    schemaVersion: 2,
    completedExerciseIds: ['ex_squat'],
    plannedExerciseIds: ['ex_squat'],
    detailsMode: 'normalized',
    detailsStatus: 'writing',
  };

  const makeLocalWithRow = (row: PerformedExerciseRecord): WorkoutLog => ({
    dateKey: '2026-04-29',
    workoutId: 'strength_a_nested_5134',
    title: 'Trening A – Snaga',
    type: 'strength_a',
    status: 'completed',
    completedAt: '2026-04-29T08:00:00.000Z',
    durationMinutes: 35,
    painRating: 2,
    difficultyFeedback: 'just_right',
    userNotes: '',
    schemaVersion: 2,
    completedExerciseIds: ['ex_squat'],
    plannedExerciseIds: ['ex_squat'],
    performedExercises: [row],
  });

  const validBaseRow: PerformedExerciseRecord = {
    exerciseId: 'ex_squat',
    name: 'Čučanj',
    status: 'completed',
  };

  it('prihvaća potpuno valjane ugniježđene podatke (sva opcionalna polja, sets s load-om i painEvents)', () => {
    const richRow: PerformedExerciseRecord = {
      exerciseId: 'ex_squat',
      originalExerciseId: 'ex_goblet_squat',
      name: 'Čučanj s girjom',
      status: 'completed',
      plannedSets: 3,
      completedSets: 3,
      plannedReps: '8-10',
      actualCount: 28,
      rpe: 7.5,
      executionQuality: 'solid',
      painRating: 2,
      painRatingSource: 'projected_from_pain_events',
      laterality: 'unilateral',
      isTimed: false,
      wasReplaced: true,
      activityType: 'strength',
      primaryCategory: 'knee_dominant',
      sets: [
        {
          setNumber: 1,
          status: 'completed',
          reps: 10,
          durationSeconds: 45,
          leftReps: 10,
          rightReps: 10,
          leftDurationSeconds: 22,
          rightDurationSeconds: 23,
          rir: 2.5,
          load: { type: 'weight_kg', valueKg: 16.5, label: 'Girja 16.5kg' },
          completedAt: '2026-04-29T07:45:00.000Z',
        },
        {
          setNumber: 2,
          status: 'partial',
          reps: 8,
          rir: 1,
          load: { type: 'band', label: 'Crvena guma' },
        },
        {
          setNumber: 3,
          status: 'skipped',
          load: { type: 'bodyweight' },
        },
      ],
      painEvents: [
        {
          location: 'knee',
          side: 'right',
          intensity: 2.5,
          onset: 'during_exercise',
          setNumber: 2,
          note: 'Blago zatezanje na dnu pokreta',
        },
        {
          location: 'lower_back_lumbar',
          side: 'midline',
          intensity: 0,
          onset: 'after_exercise',
        },
      ],
    };

    assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(richRow), cloudParent), true);
  });

  it('prihvaća stare zapise bez opcionalnih polja, sets i painEvents', () => {
    const legacyRow: PerformedExerciseRecord = {
      exerciseId: 'ex_squat',
      name: 'Čučanj',
      status: 'completed',
    };
    assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(legacyRow), cloudParent), true);
  });

  it('odbija neispravan set objekt unutar inače valjanog niza (ne izbacuje tiho neispravne elemente)', () => {
    const validSet = { setNumber: 1, status: 'completed' as const, reps: 10 };

    const invalidEntries: unknown[] = [
      null,
      'not-a-set',
      [1, 'completed'],
      { setNumber: 2, status: 'completed', reps: -1 },
      { setNumber: 2, status: 'completed', durationSeconds: 86401 },
      { setNumber: 2, status: 'completed', leftReps: 10001 },
      { setNumber: 2, status: 'completed', rightReps: 5.5 },
      { setNumber: 2, status: 'completed', leftDurationSeconds: -5 },
      { setNumber: 2, status: 'completed', rightDurationSeconds: Number.NaN },
      { setNumber: 2, status: 'completed', rir: 10.5 },
      { setNumber: 2, status: 'completed', rir: -0.5 },
      { setNumber: 2, status: 'completed', completedAt: 'short' },
      { setNumber: 2, status: 'completed', completedAt: ' 2026-04-29T07:45:00.000Z ' },
      { setNumber: 1, status: 'completed', reps: 10 }, // duplicate setNumber
    ];

    for (const badEntry of invalidEntries) {
      const row: PerformedExerciseRecord = {
        ...validBaseRow,
        sets: [validSet, badEntry] as unknown as PerformedExerciseRecord['sets'],
      };
      assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(row), cloudParent), false);
    }

    // Over max 30 sets per exercise
    const sets31 = Array.from({ length: 31 }, (_, i) => ({
      setNumber: i + 1,
      status: 'completed' as const,
      reps: 5,
    }));
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        makeLocalWithRow({ ...validBaseRow, sets: sets31 }),
        cloudParent
      ),
      false
    );
  });

  it('odbija neispravan setNumber i status u sets', () => {
    const badSets: unknown[] = [
      { setNumber: 0, status: 'completed' },
      { setNumber: -1, status: 'completed' },
      { setNumber: 1.5, status: 'completed' },
      { setNumber: 31, status: 'completed' },
      { setNumber: Number.NaN, status: 'completed' },
      { setNumber: '1', status: 'completed' },
      { setNumber: 1, status: 'done' },
      { setNumber: 1, status: '' },
      { setNumber: 1, status: 42 },
    ];

    for (const badSet of badSets) {
      const row: PerformedExerciseRecord = {
        ...validBaseRow,
        sets: [badSet] as unknown as PerformedExerciseRecord['sets'],
      };
      assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(row), cloudParent), false);
    }
  });

  it('odbija neispravan load na setu', () => {
    const badLoads: unknown[] = [
      null,
      'bodyweight',
      ['weight_kg'],
      {},
      { type: 'kettlebell' },
      { type: 'weight_kg', valueKg: -1 },
      { type: 'weight_kg', valueKg: 501 },
      { type: 'weight_kg', valueKg: Number.NaN },
      { type: 'weight_kg', valueKg: Number.POSITIVE_INFINITY },
      { type: 'weight_kg', valueKg: '20' },
      { type: 'band', label: '' },
      { type: 'band', label: '   ' },
      { type: 'band', label: 'x'.repeat(61) },
      { type: 'band', label: 123 },
      { type: 'bodyweight', unexpectedKey: true },
    ];

    for (const badLoad of badLoads) {
      const row: PerformedExerciseRecord = {
        ...validBaseRow,
        sets: [
          {
            setNumber: 1,
            status: 'completed',
            load: badLoad,
          },
        ] as unknown as PerformedExerciseRecord['sets'],
      };
      assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(row), cloudParent), false);
    }
  });

  it('odbija neispravan pain event (location, side, onset, intensity, setNumber, note i previše događaja)', () => {
    const validEvent = {
      location: 'knee' as const,
      side: 'left' as const,
      intensity: 3,
      onset: 'during_exercise' as const,
    };

    const badEvents: unknown[] = [
      null,
      'pain',
      ['knee'],
      { ...validEvent, location: 'unknown_body_part' },
      { ...validEvent, side: 'center' },
      { ...validEvent, onset: 'tomorrow' },
      { ...validEvent, intensity: -0.1 },
      { ...validEvent, intensity: 10.1 },
      { ...validEvent, intensity: Number.NaN },
      { ...validEvent, intensity: '3' },
      { ...validEvent, setNumber: 0 },
      { ...validEvent, setNumber: 51 },
      { ...validEvent, setNumber: 2.5 },
      { ...validEvent, note: '' },
      { ...validEvent, note: '   ' },
      { ...validEvent, note: 'n'.repeat(201) },
      { ...validEvent, note: 99 },
    ];

    // Also verify invalid element embedded AFTER a valid element fails closed
    for (const badEvent of badEvents) {
      const row: PerformedExerciseRecord = {
        ...validBaseRow,
        painEvents: [validEvent, badEvent] as unknown as PerformedExerciseRecord['painEvents'],
      };
      assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(row), cloudParent), false);
    }

    // Over max 20 pain events per exercise
    const events21 = Array.from({ length: 21 }, () => ({ ...validEvent }));
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        makeLocalWithRow({ ...validBaseRow, painEvents: events21 }),
        cloudParent
      ),
      false
    );
  });

  it('odbija neispravne opcionalne i obavezne vrijednosti na performedExercises redu', () => {
    const badRowMutations: Array<Record<string, unknown>> = [
      { name: '' },
      { name: '   ' },
      { name: 'a'.repeat(141) },
      { originalExerciseId: '' },
      { originalExerciseId: ' ex_orig ' },
      { plannedSets: -1 },
      { plannedSets: 51 },
      { plannedSets: 2.5 },
      { completedSets: -1 },
      { completedSets: 51 },
      { completedSets: Number.NaN },
      { plannedReps: 10 },
      { plannedReps: 'r'.repeat(81) },
      { actualCount: -1 },
      { actualCount: 100001 },
      { actualCount: Number.POSITIVE_INFINITY },
      { rpe: 0.5 },
      { rpe: 10.5 },
      { rpe: Number.NaN },
      { executionQuality: 'sloppy' },
      { painRating: 0 },
      { painRating: 5.5 },
      { painRating: '2' },
      { painRatingSource: 'guessed' },
      { laterality: 'trilateral' },
      { isTimed: 'true' },
      { wasReplaced: 1 },
      { activityType: 'crossfit' },
      { primaryCategory: 'unknown_pillar' },
    ];

    for (const mutation of badRowMutations) {
      const badRow = {
        ...validBaseRow,
        ...mutation,
      } as unknown as PerformedExerciseRecord;
      assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(badRow), cloudParent), false);
    }
  });
});

describe('Phase 5.1.3.5 – Stroga allowlist validacija nepoznatih ključeva', () => {
  const cloudParent: Record<string, unknown> = {
    dateKey: '2026-04-30',
    workoutId: 'strength_a_allowlist_5135',
    status: 'completed',
    completedAt: '2026-04-30T08:00:00.000Z',
    schemaVersion: 2,
    completedExerciseIds: ['ex_squat'],
    plannedExerciseIds: ['ex_squat'],
    detailsMode: 'normalized',
    detailsStatus: 'writing',
  };

  const makeLocalWithRow = (row: PerformedExerciseRecord): WorkoutLog => ({
    dateKey: '2026-04-30',
    workoutId: 'strength_a_allowlist_5135',
    title: 'Trening A – Allowlist',
    type: 'strength_a',
    status: 'completed',
    completedAt: '2026-04-30T08:00:00.000Z',
    durationMinutes: 30,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    schemaVersion: 2,
    completedExerciseIds: ['ex_squat'],
    plannedExerciseIds: ['ex_squat'],
    performedExercises: [row],
  });

  const validSet1 = {
    setNumber: 1,
    status: 'completed' as const,
    reps: 10,
    rir: 2,
    load: { type: 'weight_kg' as const, valueKg: 20, label: 'Girja 20kg' },
    completedAt: '2026-04-30T07:50:00.000Z',
  };

  const validPainEvent1 = {
    location: 'knee' as const,
    side: 'right' as const,
    intensity: 2,
    onset: 'during_exercise' as const,
    setNumber: 1,
    note: 'Blaga nelagoda',
  };

  const validRow: PerformedExerciseRecord = {
    exerciseId: 'ex_squat',
    name: 'Čučanj',
    status: 'completed',
    plannedSets: 3,
    completedSets: 3,
    plannedReps: '8-12',
    actualCount: 30,
    rpe: 7,
    executionQuality: 'clean',
    painRating: 2,
    painRatingSource: 'projected_from_pain_events',
    laterality: 'bilateral',
    isTimed: false,
    wasReplaced: false,
    activityType: 'strength',
    primaryCategory: 'knee_dominant',
    sets: [validSet1],
    painEvents: [validPainEvent1],
  };

  it('prihvaća valjani PerformedExerciseRecord, PerformedSetRecord i ExercisePainEvent sa svim dopuštenim ključevima', () => {
    assert.equal(isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(validRow), cloudParent), true);
  });

  it('odbija PerformedExerciseRecord s dodatnim nepoznatim ključem', () => {
    const rowWithUnknownKey = {
      ...validRow,
      unexpectedExerciseField: 'tampered',
    } as unknown as PerformedExerciseRecord;

    assert.equal(
      isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(rowWithUnknownKey), cloudParent),
      false
    );

    // Even an unknown key with value `undefined` must fail Object.keys() allowlist
    const rowWithUndefinedUnknownKey = {
      ...validRow,
      ghostField: undefined,
    } as unknown as PerformedExerciseRecord;

    assert.equal(
      isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(rowWithUndefinedUnknownKey), cloudParent),
      false
    );
  });

  it('odbija PerformedSetRecord s dodatnim nepoznatim ključem (uključujući drugi element nakon valjanog prvog)', () => {
    const badFirstSet = {
      ...validSet1,
      extraSetFlag: true,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        makeLocalWithRow({
          ...validRow,
          sets: [badFirstSet] as unknown as PerformedExerciseRecord['sets'],
        }),
        cloudParent
      ),
      false
    );

    const badSecondSet = {
      setNumber: 2,
      status: 'completed' as const,
      reps: 8,
      unexpectedMetric: 999,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        makeLocalWithRow({
          ...validRow,
          sets: [validSet1, badSecondSet] as unknown as PerformedExerciseRecord['sets'],
        }),
        cloudParent
      ),
      false
    );
  });

  it('odbija ExercisePainEvent s dodatnim nepoznatim ključem (uključujući drugi element nakon valjanog prvog)', () => {
    const badFirstEvent = {
      ...validPainEvent1,
      unexpectedPainMeta: 'x',
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        makeLocalWithRow({
          ...validRow,
          painEvents: [badFirstEvent] as unknown as PerformedExerciseRecord['painEvents'],
        }),
        cloudParent
      ),
      false
    );

    const badSecondEvent = {
      location: 'hip' as const,
      side: 'left' as const,
      intensity: 1,
      onset: 'after_exercise' as const,
      extraDebugInfo: 123,
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(
        makeLocalWithRow({
          ...validRow,
          painEvents: [validPainEvent1, badSecondEvent] as unknown as PerformedExerciseRecord['painEvents'],
        }),
        cloudParent
      ),
      false
    );
  });

  it('zadržava odbijanje nepoznatih ključeva na PerformedSetLoad i kompatibilnost starih zapisa bez opcionalnih polja', () => {
    const rowWithUnknownLoadKey: PerformedExerciseRecord = {
      exerciseId: 'ex_squat',
      name: 'Čučanj',
      status: 'completed',
      sets: [
        {
          setNumber: 1,
          status: 'completed',
          load: { type: 'weight_kg', valueKg: 16, unknownLoadProp: 'bad' },
        },
      ] as unknown as PerformedExerciseRecord['sets'],
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(rowWithUnknownLoadKey), cloudParent),
      false
    );

    const legacyMinimalRow: PerformedExerciseRecord = {
      exerciseId: 'ex_squat',
      name: 'Čučanj',
      status: 'completed',
    };
    assert.equal(
      isTrustedCompleteLocalWorkoutLog(makeLocalWithRow(legacyMinimalRow), cloudParent),
      true
    );
  });
});




