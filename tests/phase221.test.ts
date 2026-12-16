import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  WorkoutCompletionModal,
  WorkoutCompletionExtras,
  dispatchWorkoutCompletionSubmit,
} from '../src/components/WorkoutCompletionModal';
import { DEFAULT_USER_EQUIPMENT, EXERCISE_METADATA_REGISTRY } from '../src/data/exerciseCatalog';
import { getWorkoutDatabase } from '../src/data/workouts';
import {
  getDefaultProgression,
  loadWorkoutLogs,
  saveWorkoutLog,
} from '../src/utils/storage';
import type { TodayState } from '../src/utils/storage';
import {
  buildReliableWorkoutLog,
  classifyWorkoutLogExecution,
} from '../src/utils/workoutLogging';
import {
  analyzeCompletedLogExecution,
  computeTrainingBalance,
} from '../src/utils/trainingBalanceEngine';
import {
  classifyActualStrengthSlot,
  computeStrengthQueueState,
} from '../src/utils/trainingQueueEngine';
import {
  deserializeWorkoutLogFromFirestore,
  sanitizeWorkoutLogForFirestore,
} from '../src/utils/workoutLogSanitizer';
import type { DailyWorkout, WorkoutLog } from '../src/types/workout';

const defaultProgression = getDefaultProgression();
const workoutDb = getWorkoutDatabase(defaultProgression);

function getTemplate(type: DailyWorkout['type']): DailyWorkout {
  const tpl = workoutDb.find(w => w.type === type);
  assert.ok(tpl, `Workout template for type "${type}" must exist`);
  return { ...tpl, dateKey: '2026-12-16' };
}

function makeTodayState(
  dateKey: string,
  workoutId: string,
  overrides: Partial<TodayState> = {}
): TodayState {
  return {
    dateKey,
    workoutId,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: false,
    ...overrides,
  };
}

/**
 * Mirrors App.tsx's exact `handleSubmitLog` -> `buildReliableWorkoutLog` callback adapter
 * so tests exercise the real end-to-end callback signature emitted by WorkoutCompletionModal.
 */
function createAppSubmitHandler(params: {
  dateKey: string;
  workout: DailyWorkout;
  todayState: TodayState;
  durationMinutes: number;
  onLogBuilt: (log: WorkoutLog, receivedExtras?: WorkoutCompletionExtras) => void;
}) {
  return (
    difficulty: 'too_easy' | 'just_right' | 'too_hard',
    painRating: number,
    userNotes: string,
    extras?: WorkoutCompletionExtras
  ) => {
    const newLog = buildReliableWorkoutLog({
      dateKey: params.dateKey,
      plannedWorkout: params.workout,
      activeWorkout: params.workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: params.todayState,
      exerciseReplacements: {},
      difficulty,
      painRating,
      userNotes,
      durationMinutes: extras?.actualDurationMinutes ?? params.durationMinutes,
      extras,
      sessionConfirmedWithoutExerciseTracking:
        extras?.sessionConfirmedWithoutExerciseTracking === true,
    });
    params.onLogBuilt(newLog, extras);
  };
}

function withMockLocalStorage(fn: () => void): void {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };

  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  try {
    fn();
  } finally {
    if (prevLocalStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
    }
  }
}

// ============================================================================
// 1. WORKOUT COMPLETION MODAL UI CONTROL RENDERING TESTS
// ============================================================================
describe('Phase 2.2.1 — WorkoutCompletionModal UI Control', () => {
  const upperTpl = getTemplate('calisthenics');

  it('renders whole-session confirmation checkbox UNCHECKED by default when 0 exercises are ticked', () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout: upperTpl,
        targetDateKey: '2026-12-16',
        confirmedExercisesCount: 0,
        totalExercisesCount: upperTpl.exercises.length,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
      })
    );

    assert.ok(
      html.includes('data-testid="confirm-whole-session-checkbox"'),
      'Modal must render the explicit whole-session confirmation checkbox'
    );
    assert.ok(
      html.includes('Potvrđujem da sam odradio cijelu sesiju'),
      'Modal must render clear Croatian confirmation label'
    );
    assert.ok(
      html.includes(`0 / ${upperTpl.exercises.length}`),
      'Modal must inform user that 0 exercises were individually ticked'
    );

    const checkboxTagMatch = html.match(/<input[^>]*data-testid="confirm-whole-session-checkbox"[^>]*>/);
    assert.ok(checkboxTagMatch, 'Checkbox input tag must exist');
    assert.equal(
      /\bchecked\b/.test(checkboxTagMatch![0]),
      false,
      'Whole-session confirmation checkbox MUST NOT be checked by default'
    );
  });

  it('renders whole-session confirmation checkbox UNCHECKED by default when only partial exercises are ticked', () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout: upperTpl,
        targetDateKey: '2026-12-16',
        confirmedExercisesCount: 2,
        totalExercisesCount: upperTpl.exercises.length,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
      })
    );

    assert.ok(html.includes('data-testid="confirm-whole-session-checkbox"'));
    assert.ok(html.includes(`2 / ${upperTpl.exercises.length}`));
    const checkboxTagMatch = html.match(/<input[^>]*data-testid="confirm-whole-session-checkbox"[^>]*>/);
    assert.ok(checkboxTagMatch);
    assert.equal(/\bchecked\b/.test(checkboxTagMatch![0]), false);
  });

  it('hides whole-session confirmation checkbox when all individual exercises are already ticked', () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout: upperTpl,
        targetDateKey: '2026-12-16',
        confirmedExercisesCount: upperTpl.exercises.length,
        totalExercisesCount: upperTpl.exercises.length,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
      })
    );

    assert.equal(
      html.includes('data-testid="confirm-whole-session-checkbox"'),
      false,
      'Checkbox should not appear when every individual exercise is already confirmed'
    );
  });
});

// ============================================================================
// 2. END-TO-END UI CALLBACK -> buildReliableWorkoutLog -> BALANCE & QUEUE
// ============================================================================
describe('Phase 2.2.1 — UI Callback to buildReliableWorkoutLog Integration', () => {
  const upperTpl = getTemplate('calisthenics');
  const dateKey = '2026-12-15';
  const asOfDate = '2026-12-16';
  const workoutOnDate: DailyWorkout = { ...upperTpl, dateKey };

  it('Case A: UI checkbox checked + 0 ticked exercises -> sessionConfirmedWithoutExerciseTracking=true, 0 completed, 0 Balance volume, Queue unchanged', () => {
    const capture: { log: WorkoutLog | null; extras?: WorkoutCompletionExtras } = { log: null };

    const onSubmitLog = createAppSubmitHandler({
      dateKey,
      workout: workoutOnDate,
      todayState: makeTodayState(dateKey, workoutOnDate.id, { completedExerciseIds: [] }),
      durationMinutes: 20,
      onLogBuilt: (log, extras) => {
        capture.log = log;
        capture.extras = extras;
      },
    });

    // Real submission dispatch from WorkoutCompletionModal with user explicitly checking the box
    dispatchWorkoutCompletionSubmit(
      {
        difficulty: 'just_right',
        painRating: 1,
        notes: 'Odradio cijeli trening bez kvačenja svake vježbe',
        rpe: 7,
        sessionConfirmedWithoutExerciseTracking: true,
      },
      onSubmitLog
    );

    assert.equal(capture.extras?.sessionConfirmedWithoutExerciseTracking, true);
    assert.ok(capture.log);
    const builtLog = capture.log;
    assert.equal(builtLog.sessionConfirmedWithoutExerciseTracking, true);
    assert.equal(builtLog.completedExerciseIds.length, 0);
    assert.equal(
      builtLog.performedExercises!.filter(p => p.status === 'completed').length,
      0
    );
    assert.ok(builtLog.performedExercises!.every(p => p.status === 'unconfirmed'));

    const summary = classifyWorkoutLogExecution(builtLog);
    assert.equal(summary.completeness, 'session_confirmed_without_exercise_details');
    assert.equal(summary.isSessionExplicitlyConfirmed, true);

    // Balance Engine must NOT invent muscle volume
    const balance = computeTrainingBalance([builtLog], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.categories.horizontal_push.workUnits7d, 0);
    assert.equal(balance.domains.strength_muscular.sessions7d, 0);

    // Strength Queue must NOT advance
    const analyzed = analyzeCompletedLogExecution(builtLog, asOfDate);
    assert.ok(analyzed);
    assert.equal(classifyActualStrengthSlot(analyzed!), null);
    const queue = computeStrengthQueueState([builtLog], asOfDate, balance);
    assert.equal(queue.lastCompletedSlot, null);
    assert.equal(queue.nextNaturalSlot, 'A');
  });

  it('Case B: UI checkbox NOT checked + 0 ticked exercises -> session NOT explicitly confirmed, all unconfirmed, 0 volume, Queue unchanged', () => {
    const capture: { log: WorkoutLog | null; extras?: WorkoutCompletionExtras } = { log: null };

    const onSubmitLog = createAppSubmitHandler({
      dateKey,
      workout: workoutOnDate,
      todayState: makeTodayState(dateKey, workoutOnDate.id, { completedExerciseIds: [] }),
      durationMinutes: 20,
      onLogBuilt: (log, extras) => {
        capture.log = log;
        capture.extras = extras;
      },
    });

    // User submits modal WITHOUT checking the whole-session confirmation checkbox
    dispatchWorkoutCompletionSubmit(
      {
        difficulty: 'just_right',
        painRating: 1,
        notes: 'Završio bez kvačica i bez potvrde sesije',
        rpe: 7,
        sessionConfirmedWithoutExerciseTracking: false,
      },
      onSubmitLog
    );

    assert.equal(capture.extras?.sessionConfirmedWithoutExerciseTracking, false);
    assert.ok(capture.log);
    const builtLog = capture.log;
    assert.equal(builtLog.sessionConfirmedWithoutExerciseTracking, undefined);
    assert.equal(builtLog.completedExerciseIds.length, 0);
    assert.ok(builtLog.performedExercises!.every(p => p.status === 'unconfirmed'));

    const summary = classifyWorkoutLogExecution(builtLog);
    assert.equal(summary.completeness, 'no_confirmed_exercises');
    assert.equal(summary.isSessionExplicitlyConfirmed, false);

    const balance = computeTrainingBalance([builtLog], asOfDate, DEFAULT_USER_EQUIPMENT);
    assert.equal(balance.categories.horizontal_push.workUnits7d, 0);
    const queue = computeStrengthQueueState([builtLog], asOfDate, balance);
    assert.equal(queue.lastCompletedSlot, null);
  });

  it('Case C: UI checkbox checked + partial exercises ticked -> ticked stay completed, unticked stay unconfirmed (NEVER auto-completed)', () => {
    const tickedIds = workoutOnDate.exercises.slice(0, 2).map(e => e.id);
    const untickedIds = workoutOnDate.exercises.slice(2).map(e => e.id);
    const capture: { log: WorkoutLog | null } = { log: null };

    const onSubmitLog = createAppSubmitHandler({
      dateKey,
      workout: workoutOnDate,
      todayState: makeTodayState(dateKey, workoutOnDate.id, {
        completedExerciseIds: tickedIds,
      }),
      durationMinutes: 16,
      onLogBuilt: log => {
        capture.log = log;
      },
    });

    dispatchWorkoutCompletionSubmit(
      {
        difficulty: 'just_right',
        painRating: 1,
        notes: 'Označio 2 vježbe i potvrdio cijelu sesiju',
        rpe: 7,
        sessionConfirmedWithoutExerciseTracking: true,
      },
      onSubmitLog
    );

    assert.ok(capture.log);
    const builtLog = capture.log;
    assert.equal(builtLog.sessionConfirmedWithoutExerciseTracking, true);
    assert.deepEqual(builtLog.completedExerciseIds, tickedIds);

    const byId = new Map(builtLog.performedExercises!.map(p => [p.exerciseId, p]));
    for (const id of tickedIds) {
      assert.equal(byId.get(id)?.status, 'completed');
    }
    for (const id of untickedIds) {
      assert.equal(
        byId.get(id)?.status,
        'unconfirmed',
        `Unticked exercise ${id} must remain unconfirmed even when whole session is confirmed`
      );
      assert.ok(!builtLog.completedExerciseIds.includes(id));
    }

    const summary = classifyWorkoutLogExecution(builtLog);
    assert.equal(summary.completeness, 'partial_exercises_confirmed');
    assert.equal(summary.isSessionExplicitlyConfirmed, true);
  });

  it('Local storage and Firestore sync preserve sessionConfirmedWithoutExerciseTracking faithfully for both Case A and Case B', () => {
    const ownerId = 'uid_joza_phase221';

    withMockLocalStorage(() => {
      // Seed flag so loadWorkoutLogs reads strictly our test entries
      localStorage.setItem('tatafit_joza_seed_v1', 'true');
      localStorage.setItem('tatafit_joza_back_2026_11_13_v1', 'true');
      localStorage.setItem('tatafit_joza_logs_v1', '[]');

      const captureA: { log: WorkoutLog | null } = { log: null };
      dispatchWorkoutCompletionSubmit(
        {
          difficulty: 'just_right',
          painRating: 1,
          notes: 'Case A persistence check',
          sessionConfirmedWithoutExerciseTracking: true,
        },
        createAppSubmitHandler({
          dateKey: '2026-12-14',
          workout: { ...upperTpl, id: 'cal_case_a', dateKey: '2026-12-14' },
          todayState: makeTodayState('2026-12-14', 'cal_case_a'),
          durationMinutes: 20,
          onLogBuilt: log => {
            captureA.log = log;
          },
        })
      );

      const captureB: { log: WorkoutLog | null } = { log: null };
      dispatchWorkoutCompletionSubmit(
        {
          difficulty: 'just_right',
          painRating: 1,
          notes: 'Case B persistence check',
          sessionConfirmedWithoutExerciseTracking: false,
        },
        createAppSubmitHandler({
          dateKey: '2026-12-15',
          workout: { ...upperTpl, id: 'cal_case_b', dateKey: '2026-12-15' },
          todayState: makeTodayState('2026-12-15', 'cal_case_b'),
          durationMinutes: 20,
          onLogBuilt: log => {
            captureB.log = log;
          },
        })
      );

      assert.ok(captureA.log);
      assert.ok(captureB.log);
      saveWorkoutLog(captureA.log, 'joza');
      saveWorkoutLog(captureB.log, 'joza');

      // 1. Verify localStorage persistence
      const localReloaded = loadWorkoutLogs('joza');
      const reloadedA = localReloaded.find(l => l.workoutId === 'cal_case_a');
      const reloadedB = localReloaded.find(l => l.workoutId === 'cal_case_b');
      assert.equal(reloadedA?.sessionConfirmedWithoutExerciseTracking, true);
      assert.equal(reloadedB?.sessionConfirmedWithoutExerciseTracking, undefined);

      // 2. Verify Firestore sanitize + deserialize round-trip
      const sanitizedA = sanitizeWorkoutLogForFirestore(reloadedA!, ownerId);
      const sanitizedB = sanitizeWorkoutLogForFirestore(reloadedB!, ownerId);
      assert.equal(sanitizedA.sessionConfirmedWithoutExerciseTracking, true);
      assert.equal('sessionConfirmedWithoutExerciseTracking' in sanitizedB, false);

      const roundTrippedA = deserializeWorkoutLogFromFirestore(sanitizedA);
      const roundTrippedB = deserializeWorkoutLogFromFirestore(sanitizedB);
      assert.equal(roundTrippedA.sessionConfirmedWithoutExerciseTracking, true);
      assert.equal(roundTrippedB.sessionConfirmedWithoutExerciseTracking, undefined);
    });
  });

  it('App.tsx wires WorkoutCompletionModal extras.sessionConfirmedWithoutExerciseTracking into buildReliableWorkoutLog and preserves legacy logs & Jefferson Curl', () => {
    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
    assert.ok(
      appSource.includes('sessionConfirmedWithoutExerciseTracking:\n        extras?.sessionConfirmedWithoutExerciseTracking === true') ||
        appSource.includes('sessionConfirmedWithoutExerciseTracking: extras?.sessionConfirmedWithoutExerciseTracking === true'),
      'App.tsx must explicitly forward extras.sessionConfirmedWithoutExerciseTracking === true into buildReliableWorkoutLog'
    );
    assert.ok(
      appSource.includes('confirmedExercisesCount={modalConfirmedCount}'),
      'App.tsx must pass confirmedExercisesCount to WorkoutCompletionModal'
    );
    assert.ok(
      appSource.includes('totalExercisesCount={modalEffectiveExercises.length}'),
      'App.tsx must pass totalExercisesCount to WorkoutCompletionModal'
    );

    // Ensure Jefferson Curl & Spine & Hip Resilience remain untouched
    assert.ok(EXERCISE_METADATA_REGISTRY.back_jefferson_curl);
    const spineHip = workoutDb.find(w => w.type === 'back_bulletproof');
    assert.ok(spineHip?.exercises.some(e => e.id === 'back_jefferson_curl'));
  });
});
