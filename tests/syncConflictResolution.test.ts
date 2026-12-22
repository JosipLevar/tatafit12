import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultProgression,
  TodayState,
} from '../src/utils/storage';
import {
  mergeCloudAndLocalData,
  sanitizeProgressionForFirestore,
  sanitizeTodayStateForFirestore,
} from '../src/utils/cloudSync';
import {
  applyExerciseFeedbackToTodayState,
  applyExerciseSetsToTodayState,
  trackTodayStateStatusChanges,
} from '../src/utils/workoutLogging';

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
    deletionTombstones: [],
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

  it('records stable-ID tombstones when a set is removed and assigns a new ID when the slot is re-added', () => {
    const initial = makeToday('2026-12-21T16:00:00.000Z', 'same_workout');
    initial.exerciseSets = {
      chal_pushups: [{
        recordId: 'set_generation_old',
        setNumber: 1,
        status: 'completed',
        reps: 8,
        completedAt: '2026-12-21T15:00:00.000Z',
      }],
    };

    const deleted = applyExerciseSetsToTodayState(initial, 'chal_pushups', []);
    assert.ok(deleted.deletionTombstones?.some(item =>
      item.kind === 'set' && item.elementId === 'set_generation_old'
    ));

    const reAdded = applyExerciseSetsToTodayState(deleted, 'chal_pushups', [{
      setNumber: 1,
      status: 'completed',
      reps: 6,
    }]);
    const newId = reAdded.exerciseSets?.chal_pushups?.[0]?.recordId;
    assert.ok(newId);
    assert.notEqual(newId, 'set_generation_old');
  });

  it('records independent tombstones for removed pain events and removed feedback records', () => {
    const initial = makeToday('2026-12-21T16:00:00.000Z', 'same_workout');
    initial.exerciseFeedback = {
      chal_pushups: {
        feedbackId: 'feedback_generation_old',
        rpe: 6,
        updatedAt: '2026-12-21T15:00:00.000Z',
        painEvents: [{
          eventId: 'pain_generation_old',
          eventIndex: 2,
          location: 'hip',
          side: 'left',
          intensity: 3,
          onset: 'during_exercise',
        }],
      },
    };

    const withoutPain = applyExerciseFeedbackToTodayState(initial, 'chal_pushups', {
      feedbackId: 'feedback_generation_old',
      rpe: 6,
      updatedAt: '2026-12-21T16:00:00.000Z',
      painEvents: [],
    });
    assert.ok(withoutPain.deletionTombstones?.some(item =>
      item.kind === 'pain_event' && item.elementId === 'pain_generation_old'
    ));

    const withoutFeedback = applyExerciseFeedbackToTodayState(withoutPain, 'chal_pushups', {});
    assert.ok(withoutFeedback.deletionTombstones?.some(item =>
      item.kind === 'feedback' && item.elementId === 'feedback_generation_old'
    ));
  });

  it('filters deleted completion states but allows a later explicit re-completion', () => {
    const initial = makeToday('2026-12-21T15:00:00.000Z', 'same_workout');
    initial.completedExerciseIds = ['chal_pushups'];
    initial.statusUpdatedAt = {
      chal_pushups: { completed: '2026-12-21T15:00:00.000Z' },
    };

    const deleted = trackTodayStateStatusChanges(
      initial,
      { ...initial, completedExerciseIds: [] },
      '2026-12-21T16:00:00.000Z'
    );
    const staleRemote = makeToday('2026-12-21T15:30:00.000Z', 'same_workout');
    staleRemote.completedExerciseIds = ['chal_pushups'];
    staleRemote.statusUpdatedAt = {
      chal_pushups: { completed: '2026-12-21T15:30:00.000Z' },
    };

    const mergedAfterDelete = mergeCloudAndLocalData(
      makeProgression('2026-12-21T16:00:00.000Z'),
      [],
      deleted,
      makeProgression('2026-12-21T15:30:00.000Z'),
      [],
      staleRemote,
      { asOfDateKey: DATE }
    );
    assert.deepEqual(mergedAfterDelete.todayState.completedExerciseIds, []);

    const reAdded = trackTodayStateStatusChanges(
      deleted,
      { ...deleted, completedExerciseIds: ['chal_pushups'] },
      '2026-12-21T17:00:00.000Z'
    );
    const mergedAfterReAdd = mergeCloudAndLocalData(
      makeProgression('2026-12-21T17:00:00.000Z'),
      [],
      reAdded,
      makeProgression('2026-12-21T15:30:00.000Z'),
      [],
      staleRemote,
      { asOfDateKey: DATE }
    );
    assert.deepEqual(mergedAfterReAdd.todayState.completedExerciseIds, ['chal_pushups']);
  });

  it('does not resurrect deleted sets, feedback, or pain events from a stale remote TodayState', () => {
    const localToday = makeToday('2026-12-21T16:00:00.000Z', 'same_workout');
    const cloudToday = makeToday('2026-12-21T15:00:00.000Z', 'same_workout');

    // Device A deleted the set and the entire feedback entry while offline.
    localToday.exerciseSets = {};
    localToday.exerciseFeedback = {};
    localToday.deletionTombstones = [
      {
        kind: 'set',
        exerciseId: 'chal_pushups',
        workoutId: 'same_workout',
        legacyKey: 'setNumber:1',
        deletedAt: '2026-12-21T16:00:00.000Z',
      },
      {
        kind: 'feedback',
        exerciseId: 'chal_pushups',
        workoutId: 'same_workout',
        legacyKey: 'feedback',
        deletedAt: '2026-12-21T16:00:00.000Z',
      },
      {
        kind: 'pain_event',
        exerciseId: 'plank',
        workoutId: 'same_workout',
        elementId: 'pain_event_001',
        deletedAt: '2026-12-21T16:00:00.000Z',
      },
    ];

    // Device B still has the old set, feedback and structured pain event.
    cloudToday.exerciseSets = {
      chal_pushups: [{
        setNumber: 1,
        status: 'completed',
        reps: 8,
        completedAt: '2026-12-21T14:00:00.000Z',
      }],
    };
    cloudToday.exerciseFeedback = {
      chal_pushups: {
        rpe: 7,
        updatedAt: '2026-12-21T14:00:00.000Z',
        painEvents: [{
          location: 'hip',
          side: 'left',
          intensity: 3,
          onset: 'during_exercise',
        }],
      },
      plank: {
        feedbackId: 'feedback_plank_001',
        rpe: 5,
        updatedAt: '2026-12-21T14:00:00.000Z',
        painEvents: [{
          eventId: 'pain_event_001',
          location: 'knee',
          side: 'right',
          intensity: 2,
          onset: 'after_exercise',
        }],
      },
    };

    const merged = mergeCloudAndLocalData(
      makeProgression('2026-12-21T16:00:00.000Z'),
      [],
      localToday,
      makeProgression('2026-12-21T15:00:00.000Z'),
      [],
      cloudToday,
      { asOfDateKey: DATE }
    );

    assert.deepEqual(merged.todayState.exerciseSets || {}, {});
    assert.equal(merged.todayState.exerciseFeedback?.chal_pushups, undefined);
    assert.equal(merged.todayState.exerciseFeedback?.plank?.rpe, 5);
    assert.equal(merged.todayState.exerciseFeedback?.plank?.painEvents, undefined);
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
});
