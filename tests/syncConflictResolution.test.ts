import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyWorkout, ExerciseItem, ExercisePainEvent, WorkoutLog } from '../src/types/workout';
import {
  getDefaultProgression,
  TodayState,
} from '../src/utils/storage';
import {
  applyExerciseFeedbackToTodayState,
  applyExerciseSetsToTodayState,
  buildReliableWorkoutLog,
  mergeTodayStatesSafely,
  scopeTodayStateToWorkout,
} from '../src/utils/workoutLogging';
import { toggleExerciseCompletedStatus } from '../src/utils/workoutExecution';
import {
  buildNormalizedTodayStateBundle,
  reassembleTodayStateFromSubcollections,
} from '../src/utils/normalizedFirestoreCodec';
import {
  mergeCloudAndLocalData,
  mergeTodayStateForCloudWrite,
  shouldReplaceTodayPainEventSlot,
  isTodayStateUpsertBlockedByDeletionLedger,
  sanitizeProgressionForFirestore,
  sanitizeTodayStateForFirestore,
} from '../src/utils/cloudSync';

const DATE = '2026-12-21';

function makeToday(updatedAt: string, workoutId: string): TodayState {
  return {
    dateKey: DATE,
    updatedAt,
    workoutId,
    completedExerciseIds: [`${workoutId}_done`],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    sessionStartedAt: updatedAt,
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: false,
  };
}

function makeProgression(updatedAt: string, overrides: Record<string, unknown> = {}) {
  return {
    ...getDefaultProgression('joza'),
    updatedAt,
    ...overrides,
  };
}

describe('P1.8 TodayState deletion integrity', () => {
  it('applies an explicit same-workout reset even when execution state is otherwise empty', () => {
    const workout = {
      id: 'same_workout',
      dateKey: DATE,
      exercises: [],
    } as unknown as DailyWorkout;
    const today = {
      ...makeToday('2026-12-21T15:00:00.000Z', 'same_workout'),
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: {},
      exerciseFeedback: {},
      warmupCompleted: true,
      sessionStartedAt: '2026-12-21T14:30:00.000Z',
    } as TodayState;

    const { scopedState } = scopeTodayStateToWorkout(
      today,
      workout,
      'standard',
      false,
      true
    );

    assert.notEqual(scopedState, today);
    assert.equal(scopedState.warmupCompleted, false);
    assert.equal(scopedState.sessionStartedAt, null);
    assert.ok(Object.keys(scopedState.deletionLedger || {}).some(key => key.startsWith('reset::')));
  });

  it('blocks stale child upserts when a matching deletion marker exists in the transaction ledger', () => {
    const ledger = {
      'set::squat::2': '2026-12-21T15:00:00.000Z',
      'feedback::squat': '2026-12-21T15:00:00.000Z',
      'pain::squat::knee|left|3|during_exercise|2|': '2026-12-21T15:00:00.000Z',
    };

    assert.equal(isTodayStateUpsertBlockedByDeletionLedger({
      ownerId: 'user-1', dateKey: DATE, exerciseId: 'squat', setNumber: 2,
      recordUpdatedAt: '2026-12-21T14:00:00.000Z',
    }, ledger), true);
    assert.equal(isTodayStateUpsertBlockedByDeletionLedger({
      ownerId: 'user-1', dateKey: DATE, exerciseId: 'squat',
      feedbackUpdatedAt: '2026-12-21T14:00:00.000Z',
    }, ledger), true);
    assert.equal(isTodayStateUpsertBlockedByDeletionLedger({
      ownerId: 'user-1', dateKey: DATE, exerciseId: 'squat',
      location: 'knee', side: 'left', intensity: 3, onset: 'during_exercise', setNumber: 2,
      recordUpdatedAt: '2026-12-21T14:00:00.000Z',
    }, ledger), true);
  });

  it('allows an explicit recreation only when its mutation version is newer than the tombstone', () => {
    const ledger = {
      'set::squat::2': '2026-12-21T15:00:00.000Z',
    };
    const base = {
      ownerId: 'user-1', dateKey: DATE, exerciseId: 'squat', setNumber: 2,
    };
    assert.equal(isTodayStateUpsertBlockedByDeletionLedger({
      ...base, recordUpdatedAt: '2026-12-21T15:00:00.001Z',
    }, ledger), false);
    assert.equal(isTodayStateUpsertBlockedByDeletionLedger({
      ...base, recordUpdatedAt: '2026-12-21T14:59:59.999Z',
    }, ledger), true);
  });

  it('blocks every stale child record after a date-wide reset marker', () => {
    const ledger = {
      'reset': '2026-12-21T15:00:00.000Z',
    };
    assert.equal(isTodayStateUpsertBlockedByDeletionLedger({
      ownerId: 'user-1', dateKey: DATE, exerciseId: 'plank', setNumber: 1,
      recordUpdatedAt: '2026-12-21T14:00:00.000Z',
    }, ledger), true);
  });

  it('does not resurrect a completed/skipped status removed on the newer device', () => {
    const uncompleted = toggleExerciseCompletedStatus(
      {
        completedExerciseIds: ['squat'],
        skippedExerciseIds: [],
        exerciseStatusVersions: {
          squat: { status: 'completed', updatedAt: '2026-12-21T14:00:00.000Z' },
        },
      },
      'squat',
      '2026-12-21T15:00:00.000Z'
    );
    const local = {
      ...makeToday('2026-12-21T15:00:00.000Z', 'same_workout'),
      ...uncompleted,
    } as TodayState;
    const remote = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      completedExerciseIds: ['squat'],
      skippedExerciseIds: [],
      exerciseStatusVersions: {
        squat: { status: 'completed', updatedAt: '2026-12-21T14:00:00.000Z' },
      },
    } as unknown as TodayState;

    const merged = mergeTodayStatesSafely(local, remote, DATE);
    assert.deepEqual(merged.completedExerciseIds, []);
    assert.deepEqual(merged.skippedExerciseIds, []);
  });

  it('keeps deleted set tombstones while preserving a different newer remote set', () => {
    const set = (setNumber: number, updatedAt: string) => ({
      setNumber,
      status: 'completed' as const,
      reps: 10,
      updatedAt,
    });
    const localBase = {
      ...makeToday('2026-12-21T15:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [set(1, '2026-12-21T12:00:00.000Z'), set(2, '2026-12-21T14:00:00.000Z')],
      },
    } as TodayState;
    const local = applyExerciseSetsToTodayState(
      localBase,
      'squat',
      [set(1, '2026-12-21T12:00:00.000Z')],
      '2026-12-21T15:00:00.000Z'
    );
    const remote = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [
          set(1, '2026-12-21T12:00:00.000Z'),
          set(2, '2026-12-21T14:00:00.000Z'),
          set(3, '2026-12-21T16:00:00.000Z'),
        ],
      },
    } as unknown as TodayState;

    const merged = mergeTodayStatesSafely(local, remote, DATE);
    assert.deepEqual(merged.exerciseSets?.squat.map(item => item.setNumber), [1, 3]);
    assert.equal((merged as TodayState & { deletedExerciseSets?: Record<string, Record<string, string>> })
      .deletedExerciseSets?.squat?.['2'], '2026-12-21T15:00:00.000Z');
  });

  it('does not resurrect a deleted pain event but preserves another independently recorded event', () => {
    const removed: ExercisePainEvent = {
      location: 'knee', side: 'left', intensity: 3, onset: 'during_exercise', setNumber: 1,
    };
    const kept: ExercisePainEvent = {
      location: 'hip', side: 'right', intensity: 2, onset: 'after_exercise', setNumber: 2,
    };
    const localBase = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseFeedback: {
        squat: {
          rpe: 6,
          updatedAt: '2026-12-21T14:00:00.000Z',
          painEvents: [
            { ...removed, updatedAt: '2026-12-21T14:00:00.000Z' },
            { ...kept, updatedAt: '2026-12-21T14:00:00.000Z' },
          ],
        },
      },
    } as unknown as TodayState;
    const local = applyExerciseFeedbackToTodayState(
      localBase,
      'squat',
      {
        rpe: 6,
        painEvents: [kept],
      },
      '2026-12-21T15:00:00.000Z'
    );
    const remote = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      exerciseFeedback: {
        squat: {
          rpe: 7,
          updatedAt: '2026-12-21T16:00:00.000Z',
          painEvents: [
            { ...removed, updatedAt: '2026-12-21T14:00:00.000Z' },
            { ...kept, updatedAt: '2026-12-21T16:00:00.000Z' },
          ],
        },
      },
    } as unknown as TodayState;

    const merged = mergeTodayStatesSafely(local, remote, DATE);
    assert.deepEqual(
      merged.exerciseFeedback?.squat.painEvents?.map(event => event.location),
      ['hip']
    );
  });

  it('does not resurrect an entire feedback entry after an explicit deletion', () => {
    const localBase = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseFeedback: { squat: { rpe: 6, updatedAt: '2026-12-21T14:00:00.000Z' } },
    } as TodayState;
    const local = applyExerciseFeedbackToTodayState(
      localBase,
      'squat',
      {},
      '2026-12-21T15:00:00.000Z'
    );
    const remote = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseFeedback: { squat: { rpe: 8, updatedAt: '2026-12-21T14:00:00.000Z' } },
    } as unknown as TodayState;

    const merged = mergeTodayStatesSafely(local, remote, DATE);
    assert.equal(merged.exerciseFeedback?.squat, undefined);
  });

  it('persists deletion ledgers and logical set/pain versions through normalized Firestore round-trip', () => {
    const setUpdatedAt = '2026-12-21T16:00:00.000Z';
    const painUpdatedAt = '2026-12-21T16:05:00.000Z';
    const today = {
      ...makeToday('2026-12-21T16:10:00.000Z', 'same_workout'),
      exerciseStatusVersions: {
        squat: { status: 'unconfirmed', updatedAt: '2026-12-21T15:00:00.000Z' },
      },
      deletionLedger: { 'status::squat::2026-12-21T15:00:00.000Z': '2026-12-21T15:00:00.000Z' },
      deletedExerciseSets: { squat: { '2': '2026-12-21T15:00:00.000Z' } },
      deletedExerciseFeedback: { lunge: '2026-12-21T15:10:00.000Z' },
      deletedPainEvents: {
        squat: { 'knee|left|3|during_exercise|1|': '2026-12-21T15:20:00.000Z' },
      },
      exerciseSets: {
        squat: [{ setNumber: 3, status: 'completed', reps: 8, updatedAt: setUpdatedAt }],
      },
      exerciseFeedback: {
        squat: {
          rpe: 6,
          updatedAt: painUpdatedAt,
          painEvents: [{
            location: 'hip',
            side: 'right',
            intensity: 2,
            onset: 'after_exercise',
            setNumber: 3,
            updatedAt: painUpdatedAt,
          }],
        },
      },
    } as unknown as TodayState;

    const root = sanitizeTodayStateForFirestore(today) as Partial<TodayState>;
    assert.deepEqual(root.exerciseStatusVersions, today.exerciseStatusVersions);
    assert.deepEqual(root.deletionLedger, today.deletionLedger);
    assert.deepEqual(root.deletedExerciseSets, today.deletedExerciseSets);
    assert.deepEqual(root.deletedExerciseFeedback, today.deletedExerciseFeedback);
    assert.deepEqual(root.deletedPainEvents, today.deletedPainEvents);

    const bundle = buildNormalizedTodayStateBundle(today, 'uid_test');
    assert.equal(bundle.sets[0].data.recordUpdatedAt, setUpdatedAt);
    assert.equal(bundle.painEvents[0].data.recordUpdatedAt, painUpdatedAt);

    const reassembled = reassembleTodayStateFromSubcollections(root, {
      sets: bundle.sets.map(item => item.data as unknown as Record<string, unknown>),
      feedback: bundle.feedback.map(item => item.data as unknown as Record<string, unknown>),
      painEvents: bundle.painEvents.map(item => item.data as unknown as Record<string, unknown>),
    });
    assert.equal(reassembled?.exerciseSets?.squat?.[0]?.updatedAt, setUpdatedAt);
    assert.equal(reassembled?.exerciseFeedback?.squat?.painEvents?.[0]?.updatedAt, painUpdatedAt);
    assert.deepEqual(reassembled?.deletedExerciseSets, today.deletedExerciseSets);
    assert.deepEqual(reassembled?.deletionLedger, today.deletionLedger);
  });

  it('merges mixed legacy inline and normalized child records per exercise, set and feedback field', () => {
    const legacyEvent = {
      location: 'hip',
      side: 'left',
      intensity: 2,
      onset: 'after_exercise',
      setNumber: 1,
      note: 'legacy event',
      updatedAt: '2026-12-21T14:00:00.000Z',
    };
    const normalizedEvent = {
      location: 'knee',
      side: 'right',
      intensity: 3,
      onset: 'during_exercise',
      setNumber: 2,
      note: 'normalized event',
      recordUpdatedAt: '2026-12-21T15:00:00.000Z',
    };
    const root = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [
          { setNumber: 1, status: 'completed', reps: 8, updatedAt: '2026-12-21T14:00:00.000Z' },
        ],
        lunge: [
          { setNumber: 1, status: 'completed', reps: 10, updatedAt: '2026-12-21T14:10:00.000Z' },
        ],
        dead_bug: [
          { setNumber: 1, status: 'completed', reps: 9, updatedAt: '2026-12-21T16:00:00.000Z' },
        ],
      },
      exerciseFeedback: {
        squat: {
          rpe: 7,
          executionQuality: 'solid',
          updatedAt: '2026-12-21T14:00:00.000Z',
          painEvents: [legacyEvent],
        },
        lunge: { painRating: 3, updatedAt: '2026-12-21T14:10:00.000Z' },
        dead_bug: { rpe: 9, updatedAt: '2026-12-21T16:00:00.000Z' },
      },
    } as unknown as TodayState;

    const reassembled = reassembleTodayStateFromSubcollections(root, {
      sets: [
        {
          exerciseId: 'squat',
          setNumber: 1,
          status: 'completed',
          reps: 12,
          recordUpdatedAt: '2026-12-21T15:00:00.000Z',
        },
        {
          exerciseId: 'squat',
          setNumber: 2,
          status: 'completed',
          reps: 10,
          recordUpdatedAt: '2026-12-21T15:05:00.000Z',
        },
        {
          exerciseId: 'dead_bug',
          setNumber: 1,
          status: 'completed',
          reps: 6,
          recordUpdatedAt: '2026-12-21T15:00:00.000Z',
        },
      ],
      feedback: [
        {
          exerciseId: 'squat',
          rpe: 8,
          feedbackUpdatedAt: '2026-12-21T15:00:00.000Z',
        },
        {
          exerciseId: 'dead_bug',
          rpe: 6,
          feedbackUpdatedAt: '2026-12-21T15:00:00.000Z',
        },
      ],
      painEvents: [{
        exerciseId: 'squat',
        eventIndex: 0,
        location: normalizedEvent.location,
        side: normalizedEvent.side,
        intensity: normalizedEvent.intensity,
        onset: normalizedEvent.onset,
        setNumber: normalizedEvent.setNumber,
        note: normalizedEvent.note,
        recordUpdatedAt: normalizedEvent.recordUpdatedAt,
      }],
    });

    assert.equal(reassembled?.exerciseSets?.squat?.find(set => set.setNumber === 1)?.reps, 12);
    assert.equal(reassembled?.exerciseSets?.squat?.find(set => set.setNumber === 2)?.reps, 10);
    assert.equal(reassembled?.exerciseSets?.lunge?.[0]?.reps, 10, 'legacy-only exercise sets must survive');
    assert.equal(reassembled?.exerciseSets?.dead_bug?.[0]?.reps, 9, 'newer legacy set mutation beats an older normalized child');
    assert.equal(reassembled?.exerciseFeedback?.dead_bug?.rpe, 9, 'newer legacy feedback mutation beats an older normalized child');
    assert.equal(reassembled?.exerciseFeedback?.squat?.rpe, 8, 'newer normalized scalar value wins');
    assert.equal(reassembled?.exerciseFeedback?.squat?.executionQuality, 'solid', 'legacy-only feedback fields survive');
    assert.equal(reassembled?.exerciseFeedback?.squat?.painEvents?.length, 2, 'legacy-only and normalized pain events merge');
    assert.equal(reassembled?.exerciseFeedback?.lunge?.painRating, 3, 'legacy-only exercise feedback survives');

    const merged = mergeTodayStatesSafely(root, reassembled, DATE);
    assert.equal(merged.exerciseSets?.lunge?.[0]?.reps, 10);
    assert.equal(merged.exerciseFeedback?.squat?.executionQuality, 'solid');
    assert.equal(merged.exerciseFeedback?.squat?.painEvents?.length, 2);
  });

  it('keeps normalized pain events inside the per-exercise cap when the legacy list is already full', () => {
    const legacyEvents = Array.from({ length: 20 }, (_, index) => ({
      location: 'hip',
      side: 'left',
      intensity: (index % 5) + 1,
      onset: 'after_exercise',
      setNumber: index + 1,
      note: `legacy-${index}`,
      updatedAt: `2026-12-21T14:${String(index).padStart(2, '0')}:00.000Z`,
    }));
    const root = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      exerciseFeedback: {
        squat: {
          painEvents: legacyEvents,
          updatedAt: '2026-12-21T14:20:00.000Z',
        },
      },
    } as unknown as TodayState;
    const reassembled = reassembleTodayStateFromSubcollections(root, {
      sets: [],
      feedback: [],
      painEvents: [{
        exerciseId: 'squat',
        eventIndex: 0,
        location: 'knee',
        side: 'right',
        intensity: 3,
        onset: 'during_exercise',
        setNumber: 21,
        note: 'normalized-new-event',
        recordUpdatedAt: '2026-12-21T15:00:00.000Z',
      }],
    });
    const events = reassembled?.exerciseFeedback?.squat?.painEvents || [];
    assert.equal(events.length, 20);
    assert.ok(events.some(event => event.note === 'normalized-new-event'));
    assert.equal(events.some(event => event.note === 'legacy-19'), false, 'oldest overflow event is trimmed after normalized event is retained');
  });

  it('preserves newer cloud child records when a stale device saves an unrelated profile change', () => {
    const local = {
      ...makeToday('2026-12-21T15:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [{ setNumber: 1, status: 'completed', reps: 8, updatedAt: '2026-12-21T14:00:00.000Z' }],
      },
    } as unknown as TodayState;
    const remoteRoot = makeToday('2026-12-21T16:00:00.000Z', 'same_workout');
    const merged = mergeTodayStateForCloudWrite(
      local,
      remoteRoot,
      {
        sets: [{
          exerciseId: 'squat',
          setNumber: 1,
          status: 'completed',
          reps: 10,
          recordUpdatedAt: '2026-12-21T16:00:00.000Z',
        }],
        feedback: [],
        painEvents: [],
      },
      {}
    );

    assert.equal(merged.exerciseSets?.squat?.[0]?.reps, 10);
    assert.equal(merged.exerciseSets?.squat?.[0]?.updatedAt, '2026-12-21T16:00:00.000Z');
  });

  it('applies cloud deletion markers before a stale device attempts to save', () => {
    const deletedAt = '2026-12-21T15:00:00.000Z';
    const local = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [{ setNumber: 1, status: 'completed', reps: 8, updatedAt: '2026-12-21T14:00:00.000Z' }],
      },
    } as unknown as TodayState;
    const remoteRoot = makeToday('2026-12-21T16:00:00.000Z', 'same_workout');
    const merged = mergeTodayStateForCloudWrite(
      local,
      remoteRoot,
      { sets: [], feedback: [], painEvents: [] },
      { 'set::squat::1::2026-12-21T15:00:00.000Z': deletedAt }
    );

    assert.equal(merged.exerciseSets?.squat?.length || 0, 0);
    assert.equal(
      merged.deletedExerciseSets?.squat?.['1'],
      deletedAt
    );
  });

  it('applies durable deletion markers even when the cloud root has moved to another date', () => {
    const deletedAt = '2026-12-21T15:00:00.000Z';
    const local = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [{ setNumber: 1, status: 'completed', reps: 8, updatedAt: '2026-12-21T14:00:00.000Z' }],
      },
    } as unknown as TodayState;
    const merged = mergeTodayStateForCloudWrite(
      local,
      makeToday('2026-12-20T20:00:00.000Z', 'yesterday_workout'),
      null,
      { 'set::squat::1::2026-12-21T15:00:00.000Z': deletedAt }
    );

    assert.equal(merged.exerciseSets?.squat?.length || 0, 0);
  });

  it('applies the local-date deletion ledger when the cloud root belongs to another date', () => {
    const deletedAt = '2026-12-21T15:00:00.000Z';
    const local = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [{
          setNumber: 1,
          status: 'completed' as const,
          reps: 8,
          updatedAt: '2026-12-21T14:00:00.000Z',
        }],
      },
      deletionLedger: {
        [`set::squat::1::${deletedAt}`]: deletedAt,
      },
    } as unknown as TodayState;
    const previousDateCloud = {
      ...makeToday('2026-12-20T20:00:00.000Z', 'yesterday_workout'),
      dateKey: '2026-12-20',
    } as unknown as TodayState;

    const merged = mergeCloudAndLocalData(
      getDefaultProgression('joza'),
      [],
      local,
      null,
      [],
      previousDateCloud,
      { asOfDateKey: DATE }
    );

    assert.equal(merged.todayState.exerciseSets?.squat?.length || 0, 0);
    assert.equal(
      merged.todayState.deletedExerciseSets?.squat?.['1'],
      deletedAt
    );
  });

  it('allows explicit exercise-status recreation after a newer deletion marker', () => {
    const markedCompleted = toggleExerciseCompletedStatus(
      {
        completedExerciseIds: ['squat'],
        skippedExerciseIds: [],
        exerciseStatusVersions: {
          squat: { status: 'completed', updatedAt: '2026-12-21T14:00:00.000Z' },
        },
      },
      'squat',
      '2026-12-21T15:00:00.000Z'
    );
    const completedAgain = toggleExerciseCompletedStatus(
      markedCompleted,
      'squat',
      '2026-12-21T16:00:00.000Z'
    );
    const local = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      ...completedAgain,
    } as TodayState;
    const remote = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      completedExerciseIds: ['squat'],
      skippedExerciseIds: [],
      exerciseStatusVersions: {
        squat: { status: 'completed', updatedAt: '2026-12-21T14:00:00.000Z' },
      },
    } as unknown as TodayState;

    const merged = mergeTodayStatesSafely(local, remote, DATE);
    assert.deepEqual(merged.completedExerciseIds, ['squat']);
    assert.equal(merged.exerciseStatusVersions?.squat?.updatedAt, '2026-12-21T16:00:00.000Z');
  });

  it('allows explicit pain-event recreation after a newer deletion marker', () => {
    const event: ExercisePainEvent = {
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
      setNumber: 1,
    };
    const previous = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseFeedback: {
        squat: {
          rpe: 6,
          updatedAt: '2026-12-21T14:00:00.000Z',
          painEvents: [{ ...event, updatedAt: '2026-12-21T14:00:00.000Z' }],
        },
      },
    } as unknown as TodayState;
    const afterDelete = applyExerciseFeedbackToTodayState(
      previous,
      'squat',
      { rpe: 6 },
      '2026-12-21T15:00:00.000Z'
    );
    const afterRecreate = applyExerciseFeedbackToTodayState(
      afterDelete,
      'squat',
      { rpe: 6, painEvents: [event] },
      '2026-12-21T16:00:00.000Z'
    );
    const remote = {
      ...previous,
      updatedAt: '2026-12-21T14:00:00.000Z',
    };

    const merged = mergeTodayStatesSafely(afterRecreate, remote, DATE);
    assert.equal(merged.exerciseFeedback?.squat?.painEvents?.length, 1);
    assert.equal(
      merged.exerciseFeedback?.squat?.painEvents?.[0]?.updatedAt,
      '2026-12-21T16:00:00.000Z'
    );
  });

  it('records deletions for the previous workout before clearing its live TodayState', () => {
    const painEvent: ExercisePainEvent = {
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
      setNumber: 1,
    };
    const previous = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'old_workout'),
      completedExerciseIds: ['squat'],
      skippedExerciseIds: [],
      exerciseSets: {
        squat: [{ setNumber: 1, status: 'completed', reps: 8, updatedAt: '2026-12-21T14:00:00.000Z' }],
      },
      exerciseFeedback: {
        squat: { rpe: 6, updatedAt: '2026-12-21T14:00:00.000Z', painEvents: [painEvent] },
      },
    } as unknown as TodayState;
    const nextWorkout = {
      id: 'new_workout',
      dateKey: DATE,
      type: 'calisthenics',
      exercises: [{ id: 'pushup', name: 'Push-up', sets: 1, reps: '10' }],
    } as unknown as DailyWorkout;

    const { scopedState } = scopeTodayStateToWorkout(previous, nextWorkout, 'standard', false);
    const eventKey = 'knee|left|3|during_exercise|1|';
    assert.deepEqual(scopedState.completedExerciseIds, []);
    assert.deepEqual(scopedState.exerciseSets, {});
    assert.deepEqual(scopedState.exerciseFeedback, {});
    assert.equal(scopedState.exerciseStatusVersions?.squat?.status, 'unconfirmed');
    assert.ok(scopedState.deletionLedger?.[`status::squat::${scopedState.updatedAt}`]);
    assert.ok(scopedState.deletedExerciseSets?.squat?.['1']);
    assert.ok(scopedState.deletedExerciseFeedback?.squat);
    assert.ok(scopedState.deletedPainEvents?.squat?.[eventKey]);
  });

  it('honors an explicit date-wide reset to null workoutId over a stale active session', () => {
    const resetAt = '2026-12-21T16:00:00.000Z';
    const local = {
      ...makeToday(resetAt, 'same_workout'),
      workoutId: null,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseSets: {},
      exerciseFeedback: {},
      deletionLedger: { [`reset::${resetAt}`]: resetAt },
    } as unknown as TodayState;
    const remote = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'old_workout'),
      exerciseSets: {
        squat: [{ setNumber: 1, status: 'completed', reps: 8, updatedAt: '2026-12-21T14:00:00.000Z' }],
      },
      exerciseFeedback: {
        squat: { rpe: 6, updatedAt: '2026-12-21T14:00:00.000Z' },
      },
    } as unknown as TodayState;

    const merged = mergeTodayStatesSafely(local, remote, DATE);
    assert.equal(merged.workoutId, null);
    assert.equal(merged.exerciseSets?.squat?.length || 0, 0);
    assert.equal(merged.exerciseFeedback?.squat, undefined);
  });

  it('reuses an index-based pain-event slot only when its previous occupant has a deletion marker', () => {
    const deletedAt = '2026-12-21T15:00:00.000Z';
    const deletedEvent = {
      exerciseId: 'squat',
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'before_exercise',
      recordUpdatedAt: '2026-12-21T14:00:00.000Z',
    };
    const deletionMap = {
      squat: {
        'knee|left|3|before_exercise||': deletedAt,
      },
    };

    // The surviving event shifts into this same index after the previous event is deleted.
    assert.equal(shouldReplaceTodayPainEventSlot(deletedEvent, deletionMap), true);
    assert.equal(shouldReplaceTodayPainEventSlot(deletedEvent, {}), false);
    assert.equal(
      shouldReplaceTodayPainEventSlot(
        deletedEvent,
        {},
        '2026-12-21T15:00:00.000Z'
      ),
      true
    );
  });

  it('preserves genuinely newer records created after a date-wide reset', () => {
    const resetAt = '2026-12-21T16:00:00.000Z';
    const local = {
      ...makeToday(resetAt, 'same_workout'),
      workoutId: null,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseSets: {},
      exerciseFeedback: {},
      deletionLedger: { [`reset::${resetAt}`]: resetAt },
    } as unknown as TodayState;
    const remote = {
      ...makeToday('2026-12-21T17:00:00.000Z', 'new_workout'),
      exerciseSets: {
        squat: [{ setNumber: 1, status: 'completed', reps: 10, updatedAt: '2026-12-21T17:00:00.000Z' }],
      },
    } as unknown as TodayState;

    const merged = mergeTodayStatesSafely(local, remote, DATE, true);
    assert.equal(merged.workoutId, 'new_workout');
    assert.equal(merged.exerciseSets?.squat?.[0]?.reps, 10);
  });

  it('records deletions when an explicit workout reset keeps the same workout ID', () => {
    const previous = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      completedExerciseIds: ['squat'],
      skippedExerciseIds: [],
      exerciseSets: {
        squat: [{ setNumber: 1, status: 'completed', reps: 8, updatedAt: '2026-12-21T14:00:00.000Z' }],
      },
      exerciseFeedback: {
        squat: { rpe: 6, updatedAt: '2026-12-21T14:00:00.000Z' },
      },
    } as unknown as TodayState;
    const sameWorkout = {
      id: 'same_workout',
      dateKey: DATE,
      type: 'calisthenics',
      exercises: [{ id: 'pushup', name: 'Push-up', sets: 1, reps: '10' }],
    } as unknown as DailyWorkout;

    const { scopedState } = scopeTodayStateToWorkout(
      previous,
      sameWorkout,
      'standard',
      false,
      true
    );

    assert.deepEqual(scopedState.completedExerciseIds, []);
    assert.ok(scopedState.deletionLedger?.['status::squat::' + scopedState.updatedAt]);
    assert.ok(scopedState.deletedExerciseSets?.squat?.['1']);
    assert.ok(scopedState.deletedExerciseFeedback?.squat);
  });

  it('does not treat server write timestamps as a newer pain-event mutation after deletion', () => {
    const deletedAt = '2026-12-21T15:00:00.000Z';
    const eventKey = 'knee|left|3|during_exercise|1|';
    const root = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      deletionLedger: {
        [`pain::squat::${eventKey}::${deletedAt}`]: deletedAt,
        [`set::squat::1::${deletedAt}`]: deletedAt,
      },
      deletedExerciseSets: { squat: { '1': deletedAt } },
      deletedPainEvents: { squat: { [eventKey]: deletedAt } },
    } as TodayState;
    const reassembled = reassembleTodayStateFromSubcollections(root, {
      sets: [{
        exerciseId: 'squat',
        setNumber: 1,
        status: 'completed',
        reps: 8,
        // A stale device can also generate fresh server timestamps for an old set.
        createdAt: '2026-12-22T10:00:00.000Z',
        updatedAt: '2026-12-22T10:00:00.000Z',
      }],
      feedback: [],
      painEvents: [{
        exerciseId: 'squat',
        eventIndex: 0,
        location: 'knee',
        side: 'left',
        intensity: 3,
        onset: 'during_exercise',
        setNumber: 1,
        // A stale device can generate fresh server timestamps while re-uploading old data.
        createdAt: '2026-12-22T10:00:00.000Z',
        updatedAt: '2026-12-22T10:00:00.000Z',
      }],
    });
    assert.equal(reassembled?.exerciseFeedback?.squat?.painEvents?.[0]?.updatedAt, undefined);
    assert.equal(reassembled?.exerciseSets?.squat?.[0]?.updatedAt, undefined);
    const merged = mergeTodayStatesSafely(root, reassembled, DATE);
    assert.equal(merged.exerciseFeedback?.squat?.painEvents?.length || 0, 0);
    assert.equal(merged.exerciseSets?.squat?.length || 0, 0);
  });

  it('retains the full supported 1,000-entry deletion ledger during Firestore sanitization', () => {
    const deletionLedger = Object.fromEntries(
      Array.from({ length: 350 }, (_, index) => {
        const updatedAt = new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString();
        return [`status::exercise_${index}::${updatedAt}`, updatedAt];
      })
    );
    const sanitized = sanitizeTodayStateForFirestore({
      ...makeToday('2026-12-21T16:10:00.000Z', 'same_workout'),
      deletionLedger,
    } as TodayState);

    assert.equal(Object.keys(sanitized.deletionLedger as Record<string, string>).length, 350);
    assert.deepEqual(sanitized.deletionLedger, deletionLedger);
  });

  it('allows an explicitly recreated set/event whose version is newer than its deletion marker', () => {
    const local = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      exerciseSets: {
        squat: [{ setNumber: 2, status: 'completed', reps: 8, updatedAt: '2026-12-21T16:00:00.000Z' }],
      },
      deletedExerciseSets: { squat: { '2': '2026-12-21T15:00:00.000Z' } },
    } as unknown as TodayState;
    const remote = {
      ...makeToday('2026-12-21T15:30:00.000Z', 'same_workout'),
      exerciseSets: {},
      deletedExerciseSets: { squat: { '2': '2026-12-21T15:00:00.000Z' } },
    } as unknown as TodayState;
    const merged = mergeTodayStatesSafely(local, remote, DATE);
    assert.deepEqual(merged.exerciseSets?.squat.map(item => item.setNumber), [2]);
  });
});

describe('C6.3 cross-device sync conflict resolution', () => {
  it('uses progression mutation timestamps instead of unrelated XP activity to resolve mutable fields', () => {
    const local = makeProgression('2026-12-21T15:00:00.000Z', {
      xp: 100,
      equipmentInventory: ['yoga_mat', 'mini_parallettes'],
      preferences: {
        dadMode: false,
        soundEnabled: false,
        backInjuryAwareness: true,
        activeTataMode: 'micro',
      },
      redeemedRewardIds: ['local_reward'],
    });
    const cloud = makeProgression('2026-12-21T14:00:00.000Z', {
      xp: 900,
      equipmentInventory: ['yoga_mat', 'heavy_band'],
      preferences: {
        dadMode: true,
        soundEnabled: true,
        backInjuryAwareness: true,
        activeTataMode: 'standard',
      },
      redeemedRewardIds: ['cloud_reward'],
    });

    const merged = mergeCloudAndLocalData(
      local,
      [],
      makeToday('2026-12-21T15:00:00.000Z', 'local_workout'),
      cloud,
      [],
      makeToday('2026-12-21T14:00:00.000Z', 'local_workout'),
      { asOfDateKey: DATE }
    );

    assert.deepEqual(merged.progression.equipmentInventory, ['yoga_mat', 'mini_parallettes']);
    assert.equal(merged.progression.preferences.dadMode, false);
    assert.equal(merged.progression.preferences.activeTataMode, 'micro');
    assert.deepEqual(
      new Set(merged.progression.redeemedRewardIds),
      new Set(['local_reward', 'cloud_reward'])
    );
    assert.equal(merged.progression.xp, 900);
  });

  it('uses TodayState timestamps independently when two devices selected different workouts', () => {
    const localToday = makeToday('2026-12-21T12:00:00.000Z', 'local_workout');
    const cloudToday = makeToday('2026-12-21T13:00:00.000Z', 'cloud_workout');
    const localProgression = makeProgression('2026-12-21T15:00:00.000Z');
    const cloudProgression = makeProgression('2026-12-21T10:00:00.000Z');

    const merged = mergeCloudAndLocalData(
      localProgression,
      [],
      localToday,
      cloudProgression,
      [],
      cloudToday,
      { asOfDateKey: DATE }
    );

    assert.equal(merged.todayState.workoutId, 'cloud_workout');
    assert.deepEqual(merged.todayState.completedExerciseIds, ['cloud_workout_done']);
    assert.equal(merged.todayState.updatedAt, '2026-12-21T13:00:00.000Z');
  });

  it('keeps the newer local TodayState even when the cloud progression is newer', () => {
    const localToday = makeToday('2026-12-21T16:00:00.000Z', 'local_workout');
    const cloudToday = makeToday('2026-12-21T11:00:00.000Z', 'cloud_workout');

    const merged = mergeCloudAndLocalData(
      makeProgression('2026-12-21T10:00:00.000Z'),
      [],
      localToday,
      makeProgression('2026-12-21T15:00:00.000Z'),
      [],
      cloudToday,
      { asOfDateKey: DATE }
    );

    assert.equal(merged.todayState.workoutId, 'local_workout');
    assert.equal(merged.todayState.updatedAt, '2026-12-21T16:00:00.000Z');
  });

  it('preserves timestamp metadata in Firestore-safe profile and TodayState payloads', () => {
    const updatedAt = '2026-12-21T17:00:00.000Z';
    const progression = sanitizeProgressionForFirestore(
      makeProgression(updatedAt) as ReturnType<typeof getDefaultProgression>
    );
    const today = sanitizeTodayStateForFirestore(makeToday(updatedAt, 'workout'));

    assert.equal(progression.updatedAt, updatedAt);
    assert.equal(today.updatedAt, updatedAt);
  });

  it('retains the legacy fallback when neither side has timestamp metadata', () => {
    const local = makeProgression(undefined as unknown as string, { xp: 100, equipmentInventory: ['yoga_mat'] });
    delete (local as { updatedAt?: string }).updatedAt;
    const cloud = makeProgression(undefined as unknown as string, { xp: 900, equipmentInventory: ['yoga_mat', 'heavy_band'] });
    delete (cloud as { updatedAt?: string }).updatedAt;

    const merged = mergeCloudAndLocalData(
      local,
      [],
      makeToday('2026-12-21T10:00:00.000Z', 'same_workout'),
      cloud,
      [],
      makeToday('2026-12-21T10:00:00.000Z', 'same_workout'),
      { asOfDateKey: DATE }
    );

    assert.deepEqual(merged.progression.equipmentInventory, cloud.equipmentInventory);
  });
  it('does not resurrect warmup or legacy reps from a stale same-workout session after reset', () => {
    const resetAt = '2026-12-21T15:00:00.000Z';
    const localReset = {
      ...makeToday(resetAt, 'same_workout'),
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: {},
      exerciseFeedback: {},
      sessionStartedAt: null,
      warmupCompleted: false,
      deletionLedger: { [`reset::${resetAt}`]: resetAt },
    } as TodayState;
    const staleRemote = {
      ...makeToday('2026-12-21T18:00:00.000Z', 'same_workout'),
      exerciseReps: { squat: 12 },
      sessionStartedAt: '2026-12-21T14:30:00.000Z',
      warmupCompleted: true,
    } as TodayState;

    const merged = mergeTodayStatesSafely(localReset, staleRemote, DATE, false);

    assert.deepEqual(merged.exerciseReps, {});
    assert.equal(merged.warmupCompleted, false);
    assert.equal(merged.sessionStartedAt, null);
  });

  it('preserves new same-workout execution state started after a date-wide reset', () => {
    const resetAt = '2026-12-21T15:00:00.000Z';
    const localReset = {
      ...makeToday(resetAt, 'same_workout'),
      completedExerciseIds: [],
      exerciseReps: {},
      sessionStartedAt: null,
      warmupCompleted: false,
      deletionLedger: { [`reset::${resetAt}`]: resetAt },
    } as TodayState;
    const newRemoteSession = {
      ...makeToday('2026-12-21T18:00:00.000Z', 'same_workout'),
      exerciseReps: { squat: 8 },
      sessionStartedAt: '2026-12-21T17:00:00.000Z',
      warmupCompleted: true,
    } as TodayState;

    const merged = mergeTodayStatesSafely(localReset, newRemoteSession, DATE, false);

    assert.deepEqual(merged.exerciseReps, { squat: 8 });
    assert.equal(merged.warmupCompleted, true);
    assert.equal(merged.sessionStartedAt, '2026-12-21T17:00:00.000Z');
  });

  it('applies set and pain-event deletions when editing an already-completed WorkoutLog', () => {
    const deletedAt = '2026-12-21T17:00:00.000Z';
    const painEvent: ExercisePainEvent = {
      location: 'knee',
      side: 'left',
      intensity: 4,
      onset: 'during_exercise',
      setNumber: 1,
      updatedAt: '2026-12-21T16:00:00.000Z',
    };
    const painKey = 'knee|left|4|during_exercise|1|';
    const existing = {
      dateKey: DATE,
      workoutId: 'same_workout',
      title: 'Strength A',
      type: 'strength_a',
      status: 'completed',
      completedAt: '2026-12-21T16:30:00.000Z',
      durationMinutes: 30,
      userNotes: '',
      completedExerciseIds: ['squat'],
      schemaVersion: 2,
      performedExercises: [{
        exerciseId: 'squat',
        name: 'Squat',
        status: 'completed',
        sets: [{
          setNumber: 1,
          status: 'completed',
          reps: 10,
          updatedAt: '2026-12-21T16:00:00.000Z',
        }],
        painEvents: [painEvent],
        rpe: 7,
        painRating: 4,
        painRatingSource: 'projected_from_pain_events',
      }],
    } as unknown as WorkoutLog;
    const workout = {
      id: 'same_workout',
      dateKey: DATE,
      title: 'Strength A',
      type: 'strength_a',
      exercises: [],
    } as unknown as DailyWorkout;
    const today = {
      ...makeToday('2026-12-21T17:30:00.000Z', 'same_workout'),
      exerciseSets: {},
      exerciseFeedback: {
        squat: { rpe: 6, updatedAt: '2026-12-21T16:30:00.000Z' },
      },
      deletedExerciseSets: { squat: { '1': deletedAt } },
      deletedPainEvents: { squat: { [painKey]: deletedAt } },
    } as TodayState;

    const updated = buildReliableWorkoutLog({
      dateKey: DATE,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: today,
      userNotes: 'Edited notes',
      existingCompletedLog: existing,
    });
    const row = updated.performedExercises?.[0];

    assert.ok(row);
    assert.equal(row.sets, undefined);
    assert.equal(row.painEvents, undefined);
    assert.equal(row.rpe, 6);
    assert.equal(row.painRating, undefined);
    assert.equal(row.painRatingSource, undefined);
  });

  it('removes stale exercise feedback from an edited WorkoutLog after whole-feedback deletion', () => {
    const deletedAt = '2026-12-21T17:00:00.000Z';
    const existing = {
      dateKey: DATE,
      workoutId: 'same_workout',
      title: 'Strength A',
      type: 'strength_a',
      status: 'completed',
      completedAt: '2026-12-21T16:30:00.000Z',
      durationMinutes: 30,
      userNotes: '',
      completedExerciseIds: ['squat'],
      schemaVersion: 2,
      performedExercises: [{
        exerciseId: 'squat',
        name: 'Squat',
        status: 'completed',
        rpe: 7,
        painRating: 4,
        painRatingSource: 'projected_from_pain_events',
        painEvents: [{
          location: 'knee',
          side: 'left',
          intensity: 4,
          onset: 'during_exercise',
          setNumber: 1,
          updatedAt: '2026-12-21T16:00:00.000Z',
        }],
      }],
    } as unknown as WorkoutLog;
    const workout = {
      id: 'same_workout',
      dateKey: DATE,
      title: 'Strength A',
      type: 'strength_a',
      exercises: [],
    } as unknown as DailyWorkout;
    const today = {
      ...makeToday('2026-12-21T17:30:00.000Z', 'same_workout'),
      exerciseFeedback: {},
      deletedExerciseFeedback: { squat: deletedAt },
    } as TodayState;

    const updated = buildReliableWorkoutLog({
      dateKey: DATE,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: today,
      userNotes: 'Edited notes',
      existingCompletedLog: existing,
    });
    const row = updated.performedExercises?.[0];

    assert.ok(row);
    assert.equal(row.rpe, undefined);
    assert.equal(row.painEvents, undefined);
    assert.equal(row.painRating, undefined);
    assert.equal(row.painRatingSource, undefined);
  });

  it('does not resurrect a manually removed exercise replacement from a stale device', () => {
    const replacement = {
      id: 'incline_pushup',
      name: 'Incline push-up',
      sets: 3,
      reps: '10',
      description: 'Controlled push-up variation',
      backFriendlyTip: 'Keep a neutral spine',
      targetMuscles: ['chest'],
    } as ExerciseItem;
    const staleDevice = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseReplacements: { pushup: replacement },
      deletionLedger: { 'replacement::pushup::active::2026-12-21T14:00:00.000Z': '2026-12-21T14:00:00.000Z' },
    } as TodayState;
    const deviceAfterRemoval = {
      ...makeToday('2026-12-21T15:00:00.000Z', 'same_workout'),
      exerciseReplacements: {},
      deletionLedger: { 'replacement::pushup::deleted::2026-12-21T15:00:00.000Z': '2026-12-21T15:00:00.000Z' },
    } as TodayState;

    const merged = mergeTodayStatesSafely(deviceAfterRemoval, staleDevice, DATE);

    assert.deepEqual(merged.exerciseReplacements, {});
    assert.equal(merged.deletionLedger?.['replacement::pushup::deleted::2026-12-21T15:00:00.000Z'], '2026-12-21T15:00:00.000Z');
  });

  it('allows a deliberate replacement recreation after its deletion tombstone', () => {
    const oldReplacement = {
      id: 'incline_pushup',
      name: 'Incline push-up',
      sets: 3,
      reps: '10',
      description: 'Controlled push-up variation',
      backFriendlyTip: 'Keep a neutral spine',
      targetMuscles: ['chest'],
    } as ExerciseItem;
    const newReplacement = {
      ...oldReplacement,
      id: 'wall_pushup',
      name: 'Wall push-up',
    } as ExerciseItem;
    const localRecreated = {
      ...makeToday('2026-12-21T16:00:00.000Z', 'same_workout'),
      exerciseReplacements: { pushup: newReplacement },
      deletionLedger: {
        'replacement::pushup::active::2026-12-21T16:00:00.000Z': '2026-12-21T16:00:00.000Z',
        'replacement::pushup::deleted::2026-12-21T15:00:00.000Z': '2026-12-21T15:00:00.000Z',
      },
    } as TodayState;
    const staleRemote = {
      ...makeToday('2026-12-21T14:00:00.000Z', 'same_workout'),
      exerciseReplacements: { pushup: oldReplacement },
      deletionLedger: { 'replacement::pushup::active::2026-12-21T14:00:00.000Z': '2026-12-21T14:00:00.000Z' },
    } as TodayState;

    const merged = mergeTodayStatesSafely(localRecreated, staleRemote, DATE);

    assert.equal(merged.exerciseReplacements?.pushup?.id, 'wall_pushup');
    assert.equal(merged.deletionLedger?.['replacement::pushup::active::2026-12-21T16:00:00.000Z'], '2026-12-21T16:00:00.000Z');
  });

});
