import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { DailyWorkout, ExerciseItem } from '../src/types/workout';
import { TodayState } from '../src/utils/storage';
import {
  buildFullBonusExercise,
  createDefaultExerciseTimerSnapshot,
  getExerciseNavigationBlockState,
  getFullBonusExerciseId,
  getResolvedExerciseStatus,
  resolveActiveWorkoutExercises,
  resolveControlledSelectedExercise,
  setSectionCompletedStatus,
  summarizeResolvedWorkoutExecution,
  toggleExerciseCompletedStatus,
  toggleExerciseSkippedStatus,
} from '../src/utils/workoutExecution';
import {
  buildReliableWorkoutLog,
  classifyWorkoutLogExecution,
  getEffectiveWorkoutExercises,
} from '../src/utils/workoutLogging';
import { DailyWorkoutCard } from '../src/components/DailyWorkoutCard';
import { ExerciseModal } from '../src/components/ExerciseModal';
import {
  WorkoutCompletionModal,
  dispatchWorkoutCompletionSubmit,
} from '../src/components/WorkoutCompletionModal';

function makeExercise(
  overrides: Partial<ExerciseItem> & { id: string; name: string }
): ExerciseItem {
  return {
    sets: 3,
    reps: '10 ponavljanja',
    targetCount: 10,
    restSeconds: 60,
    description: 'Opis vježbe za siguran trening.',
    backFriendlyTip: 'Zadrži neutralnu kralježnicu.',
    targetMuscles: ['Noge', 'Trup'],
    ...overrides,
  };
}

function makeSectionedWorkout(overrides: Partial<DailyWorkout> = {}): DailyWorkout {
  const ex1 = makeExercise({
    id: 'ex_1_squat',
    name: 'Box Čučanj',
    croatianName: 'Box Čučanj',
    sets: 4,
    reps: '10 ponavljanja',
    targetCount: 10,
    restSeconds: 75,
  });
  const ex2 = makeExercise({
    id: 'ex_2_row',
    name: 'Sjedeće veslanje trakom',
    croatianName: 'Sjedeće veslanje trakom',
    sets: 3,
    reps: '12 ponavljanja',
    targetCount: 12,
    restSeconds: 60,
  });
  const ex3 = makeExercise({
    id: 'ex_3_plank',
    name: 'Bočni Plank',
    croatianName: 'Bočni Plank',
    sets: 3,
    reps: '30s po strani',
    targetCount: 30,
    isTimed: true,
    durationSeconds: 30,
    restSeconds: 45,
  });
  const ex4 = makeExercise({
    id: 'ex_4_unsectioned',
    name: 'Mobilnost stopala',
    croatianName: 'Mobilnost stopala',
    sets: 2,
    reps: '12 ponavljanja',
    targetCount: 12,
    restSeconds: 30,
  });
  const micro1 = makeExercise({
    id: 'micro_1_squat',
    name: 'Mikro Čučanj',
    croatianName: 'Mikro Čučanj',
    sets: 2,
    reps: '8 ponavljanja',
    targetCount: 8,
  });
  const micro2 = makeExercise({
    id: 'micro_2_row',
    name: 'Mikro Veslanje',
    croatianName: 'Mikro Veslanje',
    sets: 2,
    reps: '10 ponavljanja',
    targetCount: 10,
  });

  return {
    id: 'workout_phase52_2026-12-19',
    dateKey: '2026-12-19',
    title: 'Trening A – Snaga Donjeg Dijela',
    type: 'strength_a',
    typeLabel: 'Snaga A',
    tagline: 'Stabilan donji dio tijela',
    durationMin: 35,
    intensity: 'Umjeren',
    level: 2,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    description: 'Glavni trening snage za fazu 5.2 testove.',
    dadTip: 'Podijeli po sekcijama ako treba.',
    // Deliberately different array order vs sections order to verify canonical resolver priority
    exercises: [ex1, ex2, ex3, ex4],
    sections: [
      {
        id: 'sec_core',
        title: 'Sekcija 1: Trup',
        recommendedTime: 'Jutro',
        exercises: [ex3],
      },
      {
        id: 'sec_strength',
        title: 'Sekcija 2: Snaga',
        recommendedTime: 'Popodne',
        exercises: [ex1, ex2],
      },
    ],
    microExercises: [micro1, micro2],
    ...overrides,
  };
}

function makeTodayState(
  workout: DailyWorkout,
  overrides: Partial<TodayState> = {}
): TodayState {
  return {
    dateKey: workout.dateKey,
    workoutId: workout.id,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: true,
    ...overrides,
  };
}

// ============================================================================
// 1. RESOLVER & ORDERING (Tests 1–7)
// ============================================================================
describe('Phase 5.2 – Resolver & Ordering (Tests 1–7)', () => {
  it('Test 1: Standard workout with sections respects section order and keeps unsectioned exercises without dropping them', () => {
    const workout = makeSectionedWorkout();
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });

    assert.deepEqual(
      resolved.map(r => r.exerciseId),
      ['ex_3_plank', 'ex_1_squat', 'ex_2_row', 'ex_4_unsectioned']
    );
    assert.deepEqual(
      resolved.map(r => r.position),
      [1, 2, 3, 4]
    );
    assert.equal(resolved[0].sectionId, 'sec_core');
    assert.equal(resolved[1].sectionId, 'sec_strength');
    assert.equal(resolved[3].sectionId, undefined);

    // DailyWorkoutCard renders strictly in canonical resolver order (both flat & split views)
    const flatHtml = renderToStaticMarkup(
      React.createElement(DailyWorkoutCard, {
        workout,
        resolvedExercises: resolved,
        completedExerciseIds: [],
        skippedExerciseIds: [],
        exerciseReps: {},
        onSelectExercise: () => {},
        onToggleExercise: () => {},
        onCompleteWorkout: () => {},
        isDadMode: false,
        isWorkoutAlreadyLogged: false,
        isWarmupCompleted: true,
      })
    );
    const idxPlank = flatHtml.indexOf('Bočni Plank');
    const idxSquat = flatHtml.indexOf('Box Čučanj');
    const idxRow = flatHtml.indexOf('Sjedeće veslanje trakom');
    const idxFoot = flatHtml.indexOf('Mobilnost stopala');
    assert.ok(idxPlank > 0 && idxPlank < idxSquat && idxSquat < idxRow && idxRow < idxFoot);
  });

  it('Test 2: Standard workout without sections preserves workout.exercises order', () => {
    const workout = makeSectionedWorkout({ sections: undefined });
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });

    assert.deepEqual(
      resolved.map(r => r.exerciseId),
      ['ex_1_squat', 'ex_2_row', 'ex_3_plank', 'ex_4_unsectioned']
    );
  });

  it('Test 3: Micro mode uses microExercises and NEVER includes Full Bonus', () => {
    const workout = makeSectionedWorkout();
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'micro',
      isVolumeReduced: false,
    });

    assert.deepEqual(
      resolved.map(r => r.exerciseId),
      ['micro_1_squat', 'micro_2_row']
    );
    assert.ok(resolved.every(r => !r.isFullBonus));
    assert.ok(!resolved.some(r => r.exerciseId === getFullBonusExerciseId(workout.dateKey)));
  });

  it('Test 4: Full mode includes Full Bonus in canonical final position across resolver, DailyWorkoutCard, and log', () => {
    const workout = makeSectionedWorkout();
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'full',
      isVolumeReduced: false,
    });

    const expectedBonusId = getFullBonusExerciseId(workout.dateKey);
    const last = resolved[resolved.length - 1];
    assert.equal(last.exerciseId, expectedBonusId);
    assert.equal(last.isFullBonus, true);
    assert.equal(last.position, resolved.length);
    assert.equal(last.sectionId, 'sec_full_bonus');
    assert.equal(last.sectionTitle, 'Full Bonus');

    // Split sections mode renders Full Bonus block without duplicating it
    const splitHtml = renderToStaticMarkup(
      React.createElement(DailyWorkoutCard, {
        workout,
        resolvedExercises: resolved,
        completedExerciseIds: [],
        skippedExerciseIds: [],
        exerciseReps: {},
        onSelectExercise: () => {},
        onToggleExercise: () => {},
        onCompleteWorkout: () => {},
        isDadMode: true,
        tataWorkoutMode: 'full',
        isWorkoutAlreadyLogged: false,
        isWarmupCompleted: true,
      })
    );
    assert.ok(splitHtml.includes(buildFullBonusExercise(workout.dateKey).croatianName!));
  });

  it('Test 5: Benchmark workout ignores Micro and Full Bonus and retains canonical benchmark exercises', () => {
    const benchExercises = [
      makeExercise({
        id: 'bench_wall_sit',
        name: 'Wall Sit (Maksimalni izdržaj)',
        sets: 1,
        reps: 'Maksimalni izdržaj',
        isTimed: true,
        durationSeconds: 60,
      }),
      makeExercise({
        id: 'bench_plank',
        name: 'Plank (Maksimalni izdržaj)',
        sets: 1,
        reps: 'Maksimalni izdržaj',
        isTimed: true,
        durationSeconds: 60,
      }),
    ];
    const benchWorkout = makeSectionedWorkout({
      id: 'monthly_benchmark_test_2026-12-19',
      type: 'benchmark',
      exercises: benchExercises,
      sections: undefined,
      microExercises: [makeExercise({ id: 'should_not_appear', name: 'Wrong Micro' })],
    });

    const microResolved = resolveActiveWorkoutExercises({
      workout: benchWorkout,
      mode: 'micro',
      isVolumeReduced: false,
    });
    const fullResolved = resolveActiveWorkoutExercises({
      workout: benchWorkout,
      mode: 'full',
      isVolumeReduced: false,
    });

    assert.deepEqual(
      microResolved.map(r => r.exerciseId),
      ['bench_wall_sit', 'bench_plank']
    );
    assert.deepEqual(
      fullResolved.map(r => r.exerciseId),
      ['bench_wall_sit', 'bench_plank']
    );
    assert.ok(fullResolved.every(r => !r.isFullBonus));
  });

  it('Test 6: Volume reduction transforms sets consistently across resolver, effective list, and WorkoutLog', () => {
    const workout = makeSectionedWorkout();
    const normalResolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });
    const reducedResolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: true,
    });

    const normalSquat = normalResolved.find(r => r.exerciseId === 'ex_1_squat')!;
    const reducedSquat = reducedResolved.find(r => r.exerciseId === 'ex_1_squat')!;
    assert.ok(reducedSquat.exercise.sets < normalSquat.exercise.sets);

    const effectiveReduced = getEffectiveWorkoutExercises(workout, 'standard', true);
    assert.equal(
      effectiveReduced.find(e => e.id === 'ex_1_squat')?.sets,
      reducedSquat.exercise.sets
    );

    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: true,
      isRetroactiveDate: false,
      todayState: makeTodayState(workout, { completedExerciseIds: ['ex_1_squat'] }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 25,
    });
    assert.equal(
      log.performedExercises?.find(p => p.exerciseId === 'ex_1_squat')?.plannedSets,
      reducedSquat.exercise.sets
    );
  });

  it('Test 7: Exercise replacement keeps exact position, updates active ID, preserves originalExerciseId, and stays deduplicated', () => {
    const workout = makeSectionedWorkout();
    const replacement = makeExercise({
      id: 'ex_1_squat_alt_split',
      name: 'Split Čučanj Alternativa',
      croatianName: 'Split Čučanj Alternativa',
      sets: 3,
      reps: '8 po nozi',
    });

    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      exerciseReplacements: { ex_1_squat: replacement },
    });

    assert.deepEqual(
      resolved.map(r => r.exerciseId),
      ['ex_3_plank', 'ex_1_squat_alt_split', 'ex_2_row', 'ex_4_unsectioned']
    );
    const repSlot = resolved[1];
    assert.equal(repSlot.position, 2);
    assert.equal(repSlot.isReplaced, true);
    assert.equal(repSlot.originalExerciseId, 'ex_1_squat');

    // Idempotent even if workout.exercises already has the replacement substituted while sections still hold original
    const partiallyMutatedWorkout: DailyWorkout = {
      ...workout,
      exercises: [replacement, ...workout.exercises.slice(1)],
    };
    const resolvedIdempotent = resolveActiveWorkoutExercises({
      workout: partiallyMutatedWorkout,
      mode: 'standard',
      isVolumeReduced: false,
      exerciseReplacements: { ex_1_squat: replacement },
    });
    assert.deepEqual(
      resolvedIdempotent.map(r => r.exerciseId),
      ['ex_3_plank', 'ex_1_squat_alt_split', 'ex_2_row', 'ex_4_unsectioned']
    );
  });
});

// ============================================================================
// 2. NAVIGATION INSIDE EXERCISE MODAL (Tests 8–15)
// ============================================================================
describe('Phase 5.2 – ExerciseModal Navigation & Controlled Selection (Tests 8–15)', () => {
  const workout = makeSectionedWorkout();

  it('Test 8: Opening any exercise renders accurate position (position / totalCount), name, and visible status', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      completedExerciseIds: ['ex_1_squat'],
      skippedExerciseIds: ['ex_2_row'],
    });

    const second = resolved[1]; // ex_1_squat -> completed
    const htmlCompleted = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: second.exercise,
        resolvedExercise: second,
        isOpen: true,
        onClose: () => {},
        isCompleted: second.isCompleted,
        isSkipped: second.isSkipped,
        onToggleComplete: () => {},
        onToggleSkip: () => {},
        onNavigateExercise: () => {},
      })
    );
    assert.ok(htmlCompleted.includes('2 / 4'));
    assert.ok(htmlCompleted.includes('Box Čučanj'));
    assert.ok(htmlCompleted.includes('data-status="completed"'));
    assert.ok(htmlCompleted.includes('Odrađeno'));

    const third = resolved[2]; // ex_2_row -> skipped
    const htmlSkipped = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: third.exercise,
        resolvedExercise: third,
        isOpen: true,
        onClose: () => {},
        isCompleted: third.isCompleted,
        isSkipped: third.isSkipped,
        onToggleComplete: () => {},
        onToggleSkip: () => {},
        onNavigateExercise: () => {},
      })
    );
    assert.ok(htmlSkipped.includes('3 / 4'));
    assert.ok(htmlSkipped.includes('data-status="skipped"'));
    assert.ok(htmlSkipped.includes('Preskočeno'));

    const fourth = resolved[3]; // ex_4_unsectioned -> unconfirmed
    const htmlUnconfirmed = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: fourth.exercise,
        resolvedExercise: fourth,
        isOpen: true,
        onClose: () => {},
        isCompleted: fourth.isCompleted,
        isSkipped: fourth.isSkipped,
        onToggleComplete: () => {},
        onToggleSkip: () => {},
        onNavigateExercise: () => {},
      })
    );
    assert.ok(htmlUnconfirmed.includes('4 / 4'));
    assert.ok(htmlUnconfirmed.includes('data-status="unconfirmed"'));
    assert.ok(htmlUnconfirmed.includes('Nepotvrđeno'));
  });

  it('Test 9: Next navigation advances sequentially across canonical sequence without closing modal', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });

    let selectedId: string = resolved[0].exerciseId;
    const visited: string[] = [selectedId];
    for (let step = 0; step < resolved.length; step += 1) {
      const current = resolveControlledSelectedExercise(resolved, selectedId);
      assert.ok(current);
      if (!current.nextActiveExerciseId) break;
      selectedId = current.nextActiveExerciseId;
      visited.push(selectedId);
    }

    assert.deepEqual(visited, ['ex_3_plank', 'ex_1_squat', 'ex_2_row', 'ex_4_unsectioned']);
  });

  it('Test 10: Previous navigation moves backward sequentially without closing modal', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });

    let selectedId: string = resolved[resolved.length - 1].exerciseId;
    const visited: string[] = [selectedId];
    for (let step = 0; step < resolved.length; step += 1) {
      const current = resolveControlledSelectedExercise(resolved, selectedId);
      assert.ok(current);
      if (!current.previousActiveExerciseId) break;
      selectedId = current.previousActiveExerciseId;
      visited.push(selectedId);
    }

    assert.deepEqual(visited, ['ex_4_unsectioned', 'ex_2_row', 'ex_1_squat', 'ex_3_plank']);
  });

  it('Test 11: At first exercise Previous is disabled and does NOT wrap around', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });
    const first = resolved[0];
    assert.equal(first.previousActiveExerciseId, null);

    const html = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: first.exercise,
        resolvedExercise: first,
        isOpen: true,
        onClose: () => {},
        isCompleted: false,
        isSkipped: false,
        onToggleComplete: () => {},
        onToggleSkip: () => {},
        onNavigateExercise: () => {},
      })
    );
    const prevBtn = html.match(/<button[^>]*data-testid="exercise-nav-prev"[^>]*>/);
    const nextBtn = html.match(/<button[^>]*data-testid="exercise-nav-next"[^>]*>/);
    assert.ok(prevBtn && /\bdisabled\b/.test(prevBtn[0]));
    assert.ok(nextBtn && !/\bdisabled\b/.test(nextBtn[0]));
  });

  it('Test 12: At last exercise Next is disabled and does NOT wrap around', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });
    const last = resolved[resolved.length - 1];
    assert.equal(last.nextActiveExerciseId, null);

    const html = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: last.exercise,
        resolvedExercise: last,
        isOpen: true,
        onClose: () => {},
        isCompleted: false,
        isSkipped: false,
        onToggleComplete: () => {},
        onToggleSkip: () => {},
        onNavigateExercise: () => {},
      })
    );
    const prevBtn = html.match(/<button[^>]*data-testid="exercise-nav-prev"[^>]*>/);
    const nextBtn = html.match(/<button[^>]*data-testid="exercise-nav-next"[^>]*>/);
    assert.ok(prevBtn && !/\bdisabled\b/.test(prevBtn[0]));
    assert.ok(nextBtn && /\bdisabled\b/.test(nextBtn[0]));
  });

  it('Test 13: Completed exercise remains navigable via Previous and Next', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      completedExerciseIds: ['ex_1_squat'],
    });
    // ex_3_plank -> ex_1_squat (completed) -> ex_2_row
    assert.equal(resolved[0].nextActiveExerciseId, 'ex_1_squat');
    assert.equal(resolved[2].previousActiveExerciseId, 'ex_1_squat');
    assert.equal(resolved[1].previousActiveExerciseId, 'ex_3_plank');
    assert.equal(resolved[1].nextActiveExerciseId, 'ex_2_row');
  });

  it('Test 14: Explicitly skipped exercise is bypassed by Prev/Next, yet remains manually openable and navigates to nearest non-skipped neighbors', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      skippedExerciseIds: ['ex_1_squat'],
    });
    // Order: [ex_3_plank, ex_1_squat (SKIPPED), ex_2_row, ex_4_unsectioned]
    assert.equal(resolved[0].nextActiveExerciseId, 'ex_2_row');
    assert.equal(resolved[2].previousActiveExerciseId, 'ex_3_plank');

    // Manually opening skipped exercise still works and points to nearest non-skipped neighbors
    const skippedSlot = resolveControlledSelectedExercise(resolved, 'ex_1_squat');
    assert.ok(skippedSlot);
    assert.equal(skippedSlot!.isSkipped, true);
    assert.equal(skippedSlot!.position, 2);
    assert.equal(skippedSlot!.previousActiveExerciseId, 'ex_3_plank');
    assert.equal(skippedSlot!.nextActiveExerciseId, 'ex_2_row');
  });

  it('Test 15: Navigation never mutates statuses, and controlled ID lookup returns null (closes safely) when active exercise disappears on mode/replacement change', () => {
    const standardResolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      completedExerciseIds: ['ex_3_plank'],
      skippedExerciseIds: ['ex_2_row'],
    });

    // Navigate without mutating status arrays
    const statusBefore = standardResolved.map(r => getResolvedExerciseStatus(r));
    const current = resolveControlledSelectedExercise(standardResolved, 'ex_3_plank')!;
    const next = resolveControlledSelectedExercise(
      standardResolved,
      current.nextActiveExerciseId
    )!;
    assert.equal(next.exerciseId, 'ex_1_squat');
    assert.deepEqual(
      standardResolved.map(r => getResolvedExerciseStatus(r)),
      statusBefore
    );

    // Switching to Micro mode removes ex_1_squat -> controlled lookup returns null (never silently jumps to index 1!)
    const microResolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'micro',
      isVolumeReduced: false,
    });
    assert.equal(resolveControlledSelectedExercise(microResolved, 'ex_1_squat'), null);

    // Keeping an exercise whose ID still exists keeps it open
    assert.equal(
      resolveControlledSelectedExercise(microResolved, 'micro_2_row')?.exerciseId,
      'micro_2_row'
    );
  });
});

// ============================================================================
// 3. TIMERS & PER-MODAL-SESSION MEMORY (Tests 16–19)
// ============================================================================
describe('Phase 5.2 – ExerciseModal Timers & Local Session Memory (Tests 16–19)', () => {
  it('Test 16: Active work timer blocks Previous & Next navigation with clear Croatian notice', () => {
    const state = getExerciseNavigationBlockState({
      isWorkTimerRunning: true,
      isRestTimerRunning: false,
      previousActiveExerciseId: 'ex_1',
      nextActiveExerciseId: 'ex_3',
    });

    assert.equal(state.isBlockedByRunningTimer, true);
    assert.equal(state.canGoPrevious, false);
    assert.equal(state.canGoNext, false);
    assert.ok(state.blockReasonHr && state.blockReasonHr.toLowerCase().includes('pauziraj'));
  });

  it('Test 17: Active rest timer blocks Previous & Next navigation with clear Croatian notice', () => {
    const state = getExerciseNavigationBlockState({
      isWorkTimerRunning: false,
      isRestTimerRunning: true,
      previousActiveExerciseId: 'ex_1',
      nextActiveExerciseId: 'ex_3',
    });

    assert.equal(state.isBlockedByRunningTimer, true);
    assert.equal(state.canGoPrevious, false);
    assert.equal(state.canGoNext, false);
    assert.ok(state.blockReasonHr && state.blockReasonHr.toLowerCase().includes('pauziraj'));
  });

  it('Test 18: Pausing timers unblocks navigation; timer snapshots cache locally per exerciseId while modal is open and clear on close', () => {
    const unblocked = getExerciseNavigationBlockState({
      isWorkTimerRunning: false,
      isRestTimerRunning: false,
      previousActiveExerciseId: 'ex_1',
      nextActiveExerciseId: 'ex_3',
    });
    assert.equal(unblocked.isBlockedByRunningTimer, false);
    assert.equal(unblocked.canGoPrevious, true);
    assert.equal(unblocked.canGoNext, true);
    assert.equal(unblocked.blockReasonHr, null);

    const exA = makeExercise({
      id: 'ex_a',
      name: 'Plank',
      isTimed: true,
      durationSeconds: 45,
      restSeconds: 60,
    });
    const exB = makeExercise({
      id: 'ex_b',
      name: 'Wall Sit',
      isTimed: true,
      durationSeconds: 30,
      restSeconds: 90,
    });

    const defaultA = createDefaultExerciseTimerSnapshot(exA);
    assert.equal(defaultA.secondsLeft, 45);
    assert.equal(defaultA.restSecondsLeft, 60);

    // Verify ExerciseModal implements local per-modal Map cache cleared on !isOpen (no localStorage/cloud persistence)
    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ExerciseModal.tsx'),
      'utf-8'
    );
    assert.ok(
      modalSource.includes('timerCacheRef') && modalSource.includes('timerCacheRef.current.clear()'),
      'ExerciseModal must cache paused timers locally per open modal session and clear on close'
    );
    assert.equal(
      modalSource.includes('localStorage'),
      false,
      'Phase 5.2 timer memory must stay local to open modal session without localStorage persistence'
    );
    // Verify Ex B gets independent default snapshot
    const defaultB = createDefaultExerciseTimerSnapshot(exB);
    assert.equal(defaultB.secondsLeft, 30);
    assert.equal(defaultB.restSecondsLeft, 90);
  });

  it('Test 19: Max-hold stopwatch / benchmark result commit hook is preserved before navigation, close, and status toggles', () => {
    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ExerciseModal.tsx'),
      'utf-8'
    );
    assert.ok(modalSource.includes('commitStopwatchSeconds'));
    assert.ok(modalSource.includes('pauseActiveTimersAndCommitStopwatch'));
    // Ensure modal does NOT call onClose() inside complete or skip toggle handlers
    const footerStart = modalSource.indexOf('exercise-toggle-complete-btn');
    assert.ok(footerStart > 0);
    const footerSlice = modalSource.slice(footerStart);
    assert.equal(
      footerSlice.includes('onClose()'),
      false,
      'Marking completed or skipped in ExerciseModal MUST keep the modal open'
    );
  });
});

// ============================================================================
// 4. MUTUALLY-EXCLUSIVE STATUSES (Tests 20–24)
// ============================================================================
describe('Phase 5.2 – Mutually-Exclusive Execution Statuses (Tests 20–24)', () => {
  it('Test 20: Marking exercise completed adds it to completedExerciseIds and removes it from skippedExerciseIds', () => {
    const next = toggleExerciseCompletedStatus(
      { completedExerciseIds: ['ex_a'], skippedExerciseIds: ['ex_b'] },
      'ex_b'
    );
    assert.deepEqual(next.completedExerciseIds, ['ex_a', 'ex_b']);
    assert.deepEqual(next.skippedExerciseIds, []);
  });

  it('Test 21: Unmarking completed returns exercise to unconfirmed (NEVER auto-skipped)', () => {
    const next = toggleExerciseCompletedStatus(
      { completedExerciseIds: ['ex_a', 'ex_b'], skippedExerciseIds: ['ex_c'] },
      'ex_b'
    );
    assert.deepEqual(next.completedExerciseIds, ['ex_a']);
    assert.deepEqual(next.skippedExerciseIds, ['ex_c']);
    assert.equal(next.skippedExerciseIds.includes('ex_b'), false);
  });

  it('Test 22: Marking exercise skipped adds it to skippedExerciseIds and removes it from completedExerciseIds', () => {
    const next = toggleExerciseSkippedStatus(
      { completedExerciseIds: ['ex_a', 'ex_b'], skippedExerciseIds: [] },
      'ex_b'
    );
    assert.deepEqual(next.completedExerciseIds, ['ex_a']);
    assert.deepEqual(next.skippedExerciseIds, ['ex_b']);
  });

  it('Test 23: Unmarking skipped returns exercise to unconfirmed (NEVER auto-completed)', () => {
    const next = toggleExerciseSkippedStatus(
      { completedExerciseIds: ['ex_a'], skippedExerciseIds: ['ex_b', 'ex_c'] },
      'ex_b'
    );
    assert.deepEqual(next.completedExerciseIds, ['ex_a']);
    assert.deepEqual(next.skippedExerciseIds, ['ex_c']);
    assert.equal(next.completedExerciseIds.includes('ex_b'), false);
  });

  it('Test 24: Mutual exclusivity holds across repeated toggles and bulk section toggles', () => {
    let state = { completedExerciseIds: ['ex_1'], skippedExerciseIds: ['ex_1', 'ex_2'] };
    // Even if input had corrupt overlap, toggling resolves strictly to mutually exclusive sets
    state = toggleExerciseCompletedStatus(state, 'ex_1'); // unmarks ex_1 -> unconfirmed
    assert.equal(state.completedExerciseIds.includes('ex_1'), false);
    assert.equal(state.skippedExerciseIds.includes('ex_1'), false);

    // Bulk mark section completed clears skipped on those IDs
    state = setSectionCompletedStatus(state, ['ex_1', 'ex_2'], true);
    assert.deepEqual(state.completedExerciseIds, ['ex_1', 'ex_2']);
    assert.deepEqual(state.skippedExerciseIds, []);

    // Bulk unmark section returns to unconfirmed without auto-skipping
    state = setSectionCompletedStatus(state, ['ex_1', 'ex_2'], false);
    assert.deepEqual(state.completedExerciseIds, []);
    assert.deepEqual(state.skippedExerciseIds, []);
  });
});

// ============================================================================
// 5. WORKOUT LOGGING RELIABILITY (Tests 25–29)
// ============================================================================
describe('Phase 5.2 – WorkoutLog Partial Finish & Canonical Alignment (Tests 25–29)', () => {
  const workout = makeSectionedWorkout();

  it('Test 25: Partial finish (2 completed, 0 explicitly skipped) -> 2 completed, 2 unconfirmed, 0 skipped, skippedExerciseIds undefined', () => {
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(workout, {
        completedExerciseIds: ['ex_3_plank', 'ex_1_squat'],
        skippedExerciseIds: [],
      }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Djelomični trening',
      durationMinutes: 15,
    });

    assert.deepEqual(log.completedExerciseIds, ['ex_3_plank', 'ex_1_squat']);
    assert.equal(log.skippedExerciseIds, undefined);
    assert.deepEqual(
      log.performedExercises?.map(r => [r.exerciseId, r.status]),
      [
        ['ex_3_plank', 'completed'],
        ['ex_1_squat', 'completed'],
        ['ex_2_row', 'unconfirmed'],
        ['ex_4_unsectioned', 'unconfirmed'],
      ]
    );
    const summary = classifyWorkoutLogExecution(log);
    assert.equal(summary.completeness, 'partial_exercises_confirmed');
    assert.equal(summary.confirmedCount, 2);
    assert.equal(summary.skippedCount, 0);
    assert.equal(summary.unconfirmedCount, 2);
  });

  it('Test 26: Partial finish with explicit skip (1 completed, 1 skipped, 2 untouched) -> exact status mapping', () => {
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(workout, {
        completedExerciseIds: ['ex_3_plank'],
        skippedExerciseIds: ['ex_2_row'],
      }),
      difficulty: 'just_right',
      painRating: 2,
      userNotes: '',
      durationMinutes: 12,
    });

    assert.deepEqual(log.completedExerciseIds, ['ex_3_plank']);
    assert.deepEqual(log.skippedExerciseIds, ['ex_2_row']);
    assert.deepEqual(
      log.performedExercises?.map(r => [r.exerciseId, r.status]),
      [
        ['ex_3_plank', 'completed'],
        ['ex_1_squat', 'unconfirmed'],
        ['ex_2_row', 'skipped'],
        ['ex_4_unsectioned', 'unconfirmed'],
      ]
    );
  });

  it('Test 27: All exercises completed -> every row completed, skippedExerciseIds undefined', () => {
    const allIds = ['ex_3_plank', 'ex_1_squat', 'ex_2_row', 'ex_4_unsectioned'];
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(workout, { completedExerciseIds: allIds }),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 35,
    });

    assert.deepEqual(log.completedExerciseIds, allIds);
    assert.equal(log.skippedExerciseIds, undefined);
    assert.ok(log.performedExercises?.every(r => r.status === 'completed'));
    assert.equal(classifyWorkoutLogExecution(log).completeness, 'all_exercises_confirmed');
  });

  it('Test 28: Zero tracked exercises without whole-session confirmation -> all unconfirmed, flag undefined', () => {
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(workout),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 20,
    });

    assert.deepEqual(log.completedExerciseIds, []);
    assert.equal(log.skippedExerciseIds, undefined);
    assert.equal(log.sessionConfirmedWithoutExerciseTracking, undefined);
    assert.ok(log.performedExercises?.every(r => r.status === 'unconfirmed'));
    assert.equal(classifyWorkoutLogExecution(log).completeness, 'no_confirmed_exercises');
  });

  it('Test 29: buildReliableWorkoutLog ordering & replacements strictly match resolveActiveWorkoutExercises', () => {
    const rep = makeExercise({
      id: 'ex_2_row_alt_pull',
      name: 'Veslanje alternativno',
      sets: 3,
      reps: '12 ponavljanja',
    });
    const resolvedFull = resolveActiveWorkoutExercises({
      workout,
      mode: 'full',
      isVolumeReduced: false,
      exerciseReplacements: { ex_2_row: rep },
    });

    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'full',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeTodayState(workout, {
        completedExerciseIds: [rep.id],
        exerciseReplacements: { ex_2_row: rep },
      }),
      exerciseReplacements: { ex_2_row: rep },
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 40,
    });

    assert.deepEqual(
      log.performedExercises?.map(r => r.exerciseId),
      resolvedFull.map(r => r.exerciseId)
    );
    const repRow = log.performedExercises?.find(r => r.exerciseId === rep.id);
    assert.equal(repRow?.wasReplaced, true);
    assert.equal(repRow?.originalExerciseId, 'ex_2_row');
    assert.equal(repRow?.status, 'completed');
  });
});

// ============================================================================
// 6. COMPLETION MODAL SUMMARY & WHOLE-SESSION CONFIRMATION (Tests 30–32)
// ============================================================================
describe('Phase 5.2 – WorkoutCompletionModal Summary & Whole-Session Guard (Tests 30–32)', () => {
  const workout = makeSectionedWorkout();

  it('Test 30: Displays accurate completed, skipped, unconfirmed, and total counts from canonical resolver', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      completedExerciseIds: ['ex_3_plank', 'ex_1_squat'],
      skippedExerciseIds: ['ex_2_row'],
    });
    const summary = summarizeResolvedWorkoutExecution(resolved);
    assert.equal(summary.completedCount, 2);
    assert.equal(summary.skippedCount, 1);
    assert.equal(summary.unconfirmedCount, 1);
    assert.equal(summary.totalCount, 4);
    assert.equal(summary.hasIndividualTracking, true);
    assert.equal(summary.canConfirmWholeSessionWithoutTracking, false);

    const html = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout,
        targetDateKey: workout.dateKey,
        confirmedExercisesCount: summary.completedCount,
        skippedExercisesCount: summary.skippedCount,
        unconfirmedExercisesCount: summary.unconfirmedCount,
        totalExercisesCount: summary.totalCount,
        hasIndividualExerciseTracking: summary.hasIndividualTracking,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
      })
    );

    assert.ok(html.includes('data-testid="completion-status-summary"'));
    assert.ok(html.includes('2 / 4 odrađeno'));
    assert.ok(html.includes('data-testid="completion-summary-completed"'));
    assert.ok(html.includes('data-testid="completion-summary-skipped"'));
    assert.ok(html.includes('data-testid="completion-summary-unconfirmed"'));
  });

  it('Test 31: Whole-session confirmation checkbox renders UNCHECKED ONLY when 0 completed, 0 skipped, and no individual tracking', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });
    const summary = summarizeResolvedWorkoutExecution(resolved, {
      exerciseReps: {},
      exerciseSets: {},
    });
    assert.equal(summary.hasIndividualTracking, false);
    assert.equal(summary.canConfirmWholeSessionWithoutTracking, true);

    const html = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout,
        targetDateKey: workout.dateKey,
        confirmedExercisesCount: summary.completedCount,
        skippedExercisesCount: summary.skippedCount,
        unconfirmedExercisesCount: summary.unconfirmedCount,
        totalExercisesCount: summary.totalCount,
        hasIndividualExerciseTracking: summary.hasIndividualTracking,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
      })
    );

    const checkboxTag = html.match(/<input[^>]*data-testid="confirm-whole-session-checkbox"[^>]*>/);
    assert.ok(checkboxTag, 'Checkbox must be rendered when zero individual tracking exists');
    assert.equal(/\bchecked\b/.test(checkboxTag![0]), false, 'Checkbox must default to unchecked');

    // Explicit user check submits true without fabricating individual completed exercises
    let capturedFlag: boolean | undefined;
    dispatchWorkoutCompletionSubmit(
      {
        difficulty: 'just_right',
        painRating: 1,
        notes: 'Cijela sesija bez kvačenja',
        sessionConfirmedWithoutExerciseTracking: true,
      },
      (_d, _p, _n, extras) => {
        capturedFlag = extras?.sessionConfirmedWithoutExerciseTracking;
      }
    );
    assert.equal(capturedFlag, true);
  });

  it('Test 32: Whole-session confirmation checkbox is HIDDEN whenever any exercise is completed, skipped, or has recorded reps/sets', () => {
    const resolvedWithSkip = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      skippedExerciseIds: ['ex_1_squat'],
    });
    const skipSummary = summarizeResolvedWorkoutExecution(resolvedWithSkip);
    assert.equal(skipSummary.hasIndividualTracking, true);
    assert.equal(skipSummary.canConfirmWholeSessionWithoutTracking, false);

    const htmlWithSkip = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout,
        targetDateKey: workout.dateKey,
        confirmedExercisesCount: skipSummary.completedCount,
        skippedExercisesCount: skipSummary.skippedCount,
        unconfirmedExercisesCount: skipSummary.unconfirmedCount,
        totalExercisesCount: skipSummary.totalCount,
        hasIndividualExerciseTracking: skipSummary.hasIndividualTracking,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
      })
    );
    assert.equal(htmlWithSkip.includes('data-testid="confirm-whole-session-checkbox"'), false);

    // Also hidden when 0 completed & 0 skipped, but user recorded individual reps or sets
    const resolvedEmpty = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });
    const repsSummary = summarizeResolvedWorkoutExecution(resolvedEmpty, {
      exerciseReps: { ex_1_squat: 10 },
    });
    assert.equal(repsSummary.hasIndividualTracking, true);
    assert.equal(repsSummary.canConfirmWholeSessionWithoutTracking, false);

    const htmlWithReps = renderToStaticMarkup(
      React.createElement(WorkoutCompletionModal, {
        workout,
        targetDateKey: workout.dateKey,
        confirmedExercisesCount: 0,
        skippedExercisesCount: 0,
        unconfirmedExercisesCount: 4,
        totalExercisesCount: 4,
        hasIndividualExerciseTracking: repsSummary.hasIndividualTracking,
        isOpen: true,
        onClose: () => {},
        onSubmitLog: () => {},
      })
    );
    assert.equal(htmlWithReps.includes('data-testid="confirm-whole-session-checkbox"'), false);

    const setsSummary = summarizeResolvedWorkoutExecution(resolvedEmpty, {
      exerciseSets: {
        ex_1_squat: [{ setNumber: 1, status: 'completed', reps: 10 }],
      },
    });
    assert.equal(setsSummary.hasIndividualTracking, true);
    assert.equal(setsSummary.canConfirmWholeSessionWithoutTracking, false);
  });
});
