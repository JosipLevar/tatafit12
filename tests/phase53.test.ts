import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { DailyWorkout, ExerciseItem, PerformedSetRecord, WorkoutLog } from '../src/types/workout';
import {
  getDefaultProgression,
  loadTodayState,
  saveTodayState,
  TodayState,
} from '../src/utils/storage';
import {
  deletePerformedSetFromList,
  formatPerformedSetCompactHr,
  hasLegacyRepsWithoutSets,
  resolveActiveWorkoutExercises,
  resolveExerciseLaterality,
  shouldShowRirForExercise,
  shouldUsePerSetTracker,
  summarizePerformedSets,
  upsertPerformedSetInList,
} from '../src/utils/workoutExecution';
import {
  applyExerciseSetsToTodayState,
  buildReliableWorkoutLog,
  mergeTodayStatesSafely,
  normalizeWorkoutLog,
} from '../src/utils/workoutLogging';
import {
  MAX_SETS_PER_EXERCISE,
  sanitizePerformedSetLoad,
  sanitizePerformedSetRecord,
  sanitizePerformedSetRecords,
  validatePerformedSetLoad,
} from '../src/utils/workoutLogSanitizer';
import {
  buildNormalizedTodayStateBundle,
  buildNormalizedWorkoutLogBundle,
  isTrustedCompleteLocalWorkoutLog,
  reassembleTodayStateFromSubcollections,
  reassembleWorkoutLogFromSubcollections,
} from '../src/utils/normalizedFirestoreCodec';
import { mergeCloudAndLocalData } from '../src/utils/cloudSync';
import { EXERCISE_METADATA_REGISTRY } from '../src/data/exerciseCatalog';
import { ExerciseSetTracker } from '../src/components/ExerciseSetTracker';
import { ExerciseModal } from '../src/components/ExerciseModal';
import { DailyWorkoutCard } from '../src/components/DailyWorkoutCard';

function makeExercise(
  overrides: Partial<ExerciseItem> & { id: string; name: string }
): ExerciseItem {
  return {
    sets: 3,
    reps: '10 ponavljanja',
    targetCount: 10,
    restSeconds: 60,
    description: 'Opis vježbe.',
    backFriendlyTip: 'Neutralna kralježnica.',
    targetMuscles: ['Noge'],
    ...overrides,
  };
}

function makeTestWorkout(): DailyWorkout {
  const ex1 = makeExercise({
    id: 'legs_tempo_box_squat',
    name: 'Tempo Box Čučanj',
    sets: 3,
    reps: '10 ponavljanja',
    targetCount: 10,
  });
  const ex2 = makeExercise({
    id: 'legs_split_squat_block',
    name: 'Split Čučanj do Yoga Bloka',
    sets: 3,
    reps: '8-10 po nozi',
    targetCount: 10,
  });
  const ex3 = makeExercise({
    id: 'iso_wall_sit_40',
    name: 'Wall Sit',
    sets: 3,
    reps: '40 sekundi',
    targetCount: 40,
    isTimed: true,
    durationSeconds: 40,
  });
  const ex4 = makeExercise({
    id: 'back_side_plank_knees',
    name: 'Bočni plank',
    sets: 2,
    reps: '30 sekundi po strani',
    targetCount: 30,
    isTimed: true,
    durationSeconds: 30,
  });

  return {
    id: 'workout_strength_a_2026-12-19',
    dateKey: '2026-12-19',
    title: 'Snaga A – Test',
    type: 'strength_a',
    typeLabel: 'Snaga A',
    tagline: 'Donji dio tijela',
    durationMin: 40,
    intensity: 'Umjeren',
    level: 2,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    description: 'Testni trening za Phase 5.3.',
    dadTip: 'Mirno disanje.',
    exercises: [ex1, ex2, ex3, ex4],
  };
}

function withMockLocalStorage<T>(fn: () => T): T {
  const store = new Map<string, string>();
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  try {
    return fn();
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
  }
}

describe('Phase 5.3 – Bilateral, Unilateral, RIR, Load & 30-Set Limits', () => {
  it('1-2. sprema bilateralnu rep seriju i bilateralnu vremensku (timed) seriju bez unilateralnih polja', () => {
    const repRes = upsertPerformedSetInList({
      existingSets: [],
      candidate: { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
      laterality: 'bilateral',
      isTimed: false,
    });
    assert.equal(repRes.ok, true);
    assert.equal(repRes.sets?.length, 1);
    assert.equal(repRes.sets?.[0].reps, 10);
    assert.equal(repRes.sets?.[0].leftReps, undefined);
    assert.equal(repRes.sets?.[0].rightReps, undefined);

    const timedRes = upsertPerformedSetInList({
      existingSets: [],
      candidate: { setNumber: 1, status: 'completed', durationSeconds: 45 },
      laterality: 'bilateral',
      isTimed: true,
    });
    assert.equal(timedRes.ok, true);
    assert.equal(timedRes.sets?.[0].durationSeconds, 45);
    assert.equal(timedRes.sets?.[0].reps, undefined);
    assert.equal(timedRes.sets?.[0].leftDurationSeconds, undefined);
  });

  it('3-5. sprema unilateralnu seriju s jednakim L/D, različitim L/D i samo jednom stranom (nikad ne miješa bilateralna i unilateralna polja)', () => {
    // 3. Jednaki L/D
    const equalRes = upsertPerformedSetInList({
      existingSets: [],
      candidate: { setNumber: 1, status: 'completed', leftReps: 10, rightReps: 10, rir: 2 },
      laterality: 'unilateral',
      isTimed: false,
    });
    assert.equal(equalRes.ok, true);
    assert.equal(equalRes.sets?.[0].leftReps, 10);
    assert.equal(equalRes.sets?.[0].rightReps, 10);
    assert.equal('reps' in equalRes.sets![0], false);

    // 4. Različiti L/D
    const unequalRes = upsertPerformedSetInList({
      existingSets: equalRes.sets,
      candidate: { setNumber: 2, status: 'completed', leftReps: 10, rightReps: 8, rir: 1 },
      laterality: 'unilateral',
      isTimed: false,
    });
    assert.equal(unequalRes.ok, true);
    assert.equal(unequalRes.sets?.[1].leftReps, 10);
    assert.equal(unequalRes.sets?.[1].rightReps, 8);

    // 5. Samo jedna strana (npr. samo lijeva)
    const oneSideRes = upsertPerformedSetInList({
      existingSets: unequalRes.sets,
      candidate: { setNumber: 3, status: 'partial', leftReps: 6 },
      laterality: 'unilateral',
      isTimed: false,
    });
    assert.equal(oneSideRes.ok, true);
    assert.equal(oneSideRes.sets?.[2].leftReps, 6);
    assert.equal(oneSideRes.sets?.[2].rightReps, undefined);

    // Kontradiktoran zapis s oba bilateralna i unilateralna polja mora biti odbijen u sanitizeru
    const mixed = sanitizePerformedSetRecord({
      setNumber: 1,
      status: 'completed',
      reps: 10,
      leftReps: 5,
      rightReps: 5,
    });
    assert.equal(mixed, undefined);
  });

  it('6-8. RIR prihvaća 0 i 10, nije unaprijed popunjen i NIKAD se ne pretvara u exercise-level RPE', () => {
    const rir0 = sanitizePerformedSetRecord({ setNumber: 1, status: 'completed', reps: 8, rir: 0 });
    const rir10 = sanitizePerformedSetRecord({ setNumber: 2, status: 'completed', reps: 8, rir: 10 });
    const noRir = sanitizePerformedSetRecord({ setNumber: 3, status: 'completed', reps: 8 });
    const outOfRange = sanitizePerformedSetRecord({ setNumber: 4, status: 'completed', reps: 8, rir: 11 });

    assert.equal(rir0?.rir, 0);
    assert.equal(rir10?.rir, 10);
    assert.equal(noRir?.rir, undefined);
    assert.equal('rir' in noRir!, false);
    assert.equal(outOfRange?.rir, undefined);

    const workout = makeTestWorkout();
    const todayState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_tempo_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: {
        legs_tempo_box_squat: [rir0!, rir10!],
      },
    };
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 35,
    });
    const row = log.performedExercises!.find(r => r.exerciseId === 'legs_tempo_box_squat')!;
    assert.equal(row.rpe, undefined);
    assert.equal(row.sets?.[0].rir, 0);
    assert.equal(row.sets?.[1].rir, 10);
  });

  it('9-10. podržava sve 4 vrste opterećenja i strogo odbija nevaljane load kombinacije', () => {
    // 9. Valjane kombinacije
    assert.deepEqual(sanitizePerformedSetLoad({ type: 'bodyweight' }), { type: 'bodyweight' });
    assert.deepEqual(sanitizePerformedSetLoad({ type: 'bodyweight', label: 'ručke' }), {
      type: 'bodyweight',
      label: 'ručke',
    });
    assert.deepEqual(sanitizePerformedSetLoad({ type: 'band', label: 'lagana otvorena traka' }), {
      type: 'band',
      label: 'lagana otvorena traka',
    });
    assert.deepEqual(sanitizePerformedSetLoad({ type: 'weight_kg', valueKg: 16, label: 'girja' }), {
      type: 'weight_kg',
      valueKg: 16,
      label: 'girja',
    });
    assert.deepEqual(sanitizePerformedSetLoad({ type: 'assisted', valueKg: 12.5 }), {
      type: 'assisted',
      valueKg: 12.5,
    });

    // 10. Nevaljane kombinacije se odbijaju
    const invalidLoads = [
      { type: 'weight_kg' }, // nedostaje valueKg
      { type: 'weight_kg', valueKg: 0 }, // nula zabranjena
      { type: 'weight_kg', valueKg: -5 },
      { type: 'weight_kg', valueKg: 501 },
      { type: 'assisted' }, // nedostaje valueKg
      { type: 'assisted', valueKg: 0 }, // nula zabranjena
      { type: 'bodyweight', valueKg: 10 }, // bodyweight ne prima valueKg
      { type: 'band', valueKg: 15 }, // band ne prima valueKg
    ];
    for (const bad of invalidLoads) {
      assert.equal(validatePerformedSetLoad(bad).valid, false, `Expected invalid load: ${JSON.stringify(bad)}`);
      assert.equal(sanitizePerformedSetLoad(bad), undefined);

      // Upsert također odbija nevaljani load
      const res = upsertPerformedSetInList({
        existingSets: [],
        candidate: {
          setNumber: 1,
          status: 'completed',
          reps: 10,
          load: bad as PerformedSetRecord['load'],
        },
        laterality: 'bilateral',
        isTimed: false,
      });
      assert.equal(res.ok, false);
    }

    // Recovery gate u normalizedFirestoreCodec također odbija weight_kg bez kg, weight_kg=0, bodyweight s kg, band s kg
    const baseCloudParent: Record<string, unknown> = {
      dateKey: '2026-12-19',
      workoutId: 'w1',
      title: 'T',
      type: 'strength_a',
      status: 'completed',
      completedAt: '2026-12-19T10:00:00.000Z',
      durationMinutes: 30,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['ex1'],
      plannedExerciseIds: ['ex1'],
      detailsMode: 'normalized',
      detailsStatus: 'writing',
    };
    for (const bad of invalidLoads) {
      const localLog: WorkoutLog = {
        dateKey: '2026-12-19',
        workoutId: 'w1',
        title: 'T',
        type: 'strength_a',
        status: 'completed',
        completedAt: '2026-12-19T10:00:00.000Z',
        durationMinutes: 30,
        painRating: 1,
        difficultyFeedback: 'just_right',
        userNotes: '',
        completedExerciseIds: ['ex1'],
        plannedExerciseIds: ['ex1'],
        performedExercises: [
          {
            exerciseId: 'ex1',
            name: 'Čučanj',
            status: 'completed',
            sets: [
              {
                setNumber: 1,
                status: 'completed',
                reps: 10,
                load: bad as PerformedSetRecord['load'],
              },
            ],
          },
        ],
      };
      assert.equal(isTrustedCompleteLocalWorkoutLog(localLog, baseCloudParent), false);
    }
  });

  it('11-13. dodavanje dodatne serije iznad plana, maksimalno 30 serija, i strogo odbijanje 31. serije', () => {
    assert.equal(MAX_SETS_PER_EXERCISE, 30);

    // 11. Dodavanje 4. serije na vježbu s planom od 3
    let list: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', reps: 10 },
      { setNumber: 2, status: 'completed', reps: 10 },
      { setNumber: 3, status: 'completed', reps: 9 },
    ];
    const add4 = upsertPerformedSetInList({
      existingSets: list,
      candidate: { setNumber: 4, status: 'completed', reps: 8 },
      laterality: 'bilateral',
      isTimed: false,
    });
    assert.equal(add4.ok, true);
    assert.equal(add4.sets?.length, 4);

    // 12. 30 serija prolazi kroz sanitizer i upsert
    const thirtySets: PerformedSetRecord[] = Array.from({ length: 30 }, (_, i) => ({
      setNumber: i + 1,
      status: 'completed',
      reps: 5,
    }));
    const clean30 = sanitizePerformedSetRecords(thirtySets);
    assert.equal(clean30?.length, 30);
    assert.equal(clean30?.[29].setNumber, 30);

    // 13. 31. serija se odbija svugdje (sanitizer i upsert)
    assert.equal(
      sanitizePerformedSetRecord({ setNumber: 31, status: 'completed', reps: 5 }),
      undefined
    );
    const reject31 = upsertPerformedSetInList({
      existingSets: clean30,
      candidate: { setNumber: 31, status: 'completed', reps: 5 },
      laterality: 'bilateral',
      isTimed: false,
    });
    assert.equal(reject31.ok, false);
  });

  it('14-17. statusi serija (completed s manje od plana, partial, skipped bez izmišljenih podataka, pending bez zapisivanja)', () => {
    // 14. Completed i kad je reps < plan (plan 10, stvarno 7 -> legitimno completed)
    const completedUnderPlan = upsertPerformedSetInList({
      existingSets: [],
      candidate: { setNumber: 1, status: 'completed', reps: 7, rir: 1 },
      laterality: 'bilateral',
      isTimed: false,
    });
    assert.equal(completedUnderPlan.ok, true);
    assert.equal(completedUnderPlan.sets?.[0].status, 'completed');
    assert.equal(completedUnderPlan.sets?.[0].reps, 7);

    // 15. Partial status
    const partialRes = upsertPerformedSetInList({
      existingSets: completedUnderPlan.sets,
      candidate: { setNumber: 2, status: 'partial', reps: 4 },
      laterality: 'bilateral',
      isTimed: false,
    });
    assert.equal(partialRes.ok, true);
    assert.equal(partialRes.sets?.[1].status, 'partial');

    // 16. Skipped NIKAD ne smije sadržavati izmišljene reps/duration/RIR
    const skippedSanitized = sanitizePerformedSetRecord({
      setNumber: 3,
      status: 'skipped',
      reps: 10,
      durationSeconds: 30,
      leftReps: 8,
      rightReps: 8,
      rir: 2,
    });
    assert.ok(skippedSanitized);
    assert.equal(skippedSanitized.status, 'skipped');
    assert.equal(skippedSanitized.reps, undefined);
    assert.equal(skippedSanitized.durationSeconds, undefined);
    assert.equal(skippedSanitized.leftReps, undefined);
    assert.equal(skippedSanitized.rightReps, undefined);
    assert.equal(skippedSanitized.rir, undefined);

    // 17. Pending uklanja zapis (prazne serije ne stvaraju lažne podatke)
    const backToPending = upsertPerformedSetInList({
      existingSets: partialRes.sets,
      candidate: { setNumber: 2, status: 'pending' },
      laterality: 'bilateral',
      isTimed: false,
    });
    assert.equal(backToPending.ok, true);
    assert.equal(backToPending.sets?.length, 1);
    assert.equal(backToPending.sets?.[0].setNumber, 1);
  });

  it('18-19. uređivanje već spremljene serije i brisanje serije', () => {
    const initial: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', reps: 10, rir: 3, load: { type: 'bodyweight' } },
      { setNumber: 2, status: 'completed', reps: 9, rir: 2 },
    ];

    // 18. Uređivanje serije 1
    const edited = upsertPerformedSetInList({
      existingSets: initial,
      candidate: {
        setNumber: 1,
        status: 'completed',
        reps: 12,
        rir: 2,
        load: { type: 'weight_kg', valueKg: 10, label: 'ruksak' },
      },
      laterality: 'bilateral',
      isTimed: false,
    });
    assert.equal(edited.ok, true);
    assert.equal(edited.sets?.length, 2);
    assert.equal(edited.sets?.[0].reps, 12);
    assert.equal(edited.sets?.[0].load?.valueKg, 10);

    // 19. Brisanje serije 2
    const afterDelete = deletePerformedSetFromList(edited.sets, 2);
    assert.equal(afterDelete.length, 1);
    assert.equal(afterDelete[0].setNumber, 1);
  });
});

describe('Phase 5.3 – Navigacija, zamjene, legacy exerciseReps, WorkoutLog & Sinkronizacija', () => {
  it('20-22. persistencija u TodayState, navigacija bez miješanja vježbi i zamjena vježbe pod novim exerciseId', () => {
    const workout = makeTestWorkout();
    let state: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
    };

    // 20. Spremanje serija ne označava vježbu automatski odrađenom i čuva se u localStorage
    state = applyExerciseSetsToTodayState(state, 'legs_tempo_box_squat', [
      { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
    ]);
    assert.deepEqual(state.completedExerciseIds, []); // Phase 5.2 manual status respected!
    assert.deepEqual(state.skippedExerciseIds, []);

    // 21. Druga vježba ima zaseban ključ i ne miješa se s prvom
    state = applyExerciseSetsToTodayState(state, 'legs_split_squat_block', [
      { setNumber: 1, status: 'completed', leftReps: 8, rightReps: 8, rir: 3 },
    ]);
    assert.equal(state.exerciseSets?.legs_tempo_box_squat?.length, 1);
    assert.equal(state.exerciseSets?.legs_tempo_box_squat?.[0].reps, 10);
    assert.equal(state.exerciseSets?.legs_split_squat_block?.length, 1);
    assert.equal(state.exerciseSets?.legs_split_squat_block?.[0].leftReps, 8);

    // 22. Zamijenjena vježba koristi isključivo vlastiti novi exerciseId
    const replacement = makeExercise({
      id: 'back_glute_bridge',
      name: 'Glute Bridge (zamjena)',
      sets: 3,
      reps: '15 ponavljanja',
    });
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      exerciseReplacements: { legs_tempo_box_squat: replacement },
    });
    assert.equal(resolved[0].exerciseId, 'back_glute_bridge');
    assert.equal(resolved[0].isReplaced, true);
    state = applyExerciseSetsToTodayState(state, 'back_glute_bridge', [
      { setNumber: 1, status: 'completed', reps: 15 },
    ]);
    assert.equal(state.exerciseSets?.back_glute_bridge?.[0].reps, 15);
    // Originalne serije se nisu prenijele na zamjenu
    assert.equal(state.exerciseSets?.back_glute_bridge?.length, 1);

    // 26. localStorage saveTodayState -> loadTodayState čuva serije nakon zatvaranja i otvaranja
    withMockLocalStorage(() => {
      saveTodayState(state, 'joza');
      const reloaded = loadTodayState(workout.dateKey, 'joza');
      assert.deepEqual(reloaded.exerciseSets?.legs_tempo_box_squat, state.exerciseSets?.legs_tempo_box_squat);
      assert.deepEqual(reloaded.exerciseSets?.legs_split_squat_block, state.exerciseSets?.legs_split_squat_block);
      assert.deepEqual(reloaded.exerciseSets?.back_glute_bridge, state.exerciseSets?.back_glute_bridge);
    });
  });

  it('23-24. čuva legacy exerciseReps kad nema exerciseSets, i NIKAD ne zbraja exerciseReps + exerciseSets (nema double countinga)', () => {
    const workout = makeTestWorkout();

    // 23. Postojeći TodayState samo s legacy exerciseReps (bez exerciseSets)
    assert.equal(
      hasLegacyRepsWithoutSets('legs_tempo_box_squat', { legs_tempo_box_squat: 20 }, {}),
      true
    );
    const legacyOnlyState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_tempo_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: { legs_tempo_box_squat: 30 },
    };
    const legacyLog = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: legacyOnlyState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 30,
    });
    const legacyRow = legacyLog.performedExercises!.find(r => r.exerciseId === 'legs_tempo_box_squat')!;
    assert.equal(legacyRow.actualCount, 30);
    assert.equal(legacyRow.sets, undefined);
    assert.equal(legacyRow.completedSets, undefined); // nikad ne kopira plannedSets

    // 24. Kad postoje i exerciseSets i legacy exerciseReps, exerciseSets je autoritativan (nema double countinga)
    assert.equal(
      hasLegacyRepsWithoutSets(
        'legs_tempo_box_squat',
        { legs_tempo_box_squat: 99 },
        { legs_tempo_box_squat: [{ setNumber: 1, status: 'completed', reps: 10 }] }
      ),
      false
    );
    const bothState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_tempo_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: { legs_tempo_box_squat: 99 },
      exerciseSets: {
        legs_tempo_box_squat: [
          { setNumber: 1, status: 'completed', reps: 10 },
          { setNumber: 2, status: 'completed', reps: 9 },
        ],
      },
    };
    const authLog = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: bothState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 30,
    });
    const authRow = authLog.performedExercises!.find(r => r.exerciseId === 'legs_tempo_box_squat')!;
    assert.equal(authRow.actualCount, 19); // 10 + 9, NIKAD 99 niti 118!
    assert.equal(authRow.completedSets, 2); // 2 stvarno odrađene serije, NIKAD plannedSets=3
  });

  it('25. unilateralni rezultati NIKAD ne koriste zbroj L+R kao per-side rezultat ni actualCount u WorkoutLogu', () => {
    const unilateralSets: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', leftReps: 8, rightReps: 8, rir: 2 },
      { setNumber: 2, status: 'completed', leftReps: 8, rightReps: 7, rir: 1 },
      { setNumber: 3, status: 'skipped' },
    ];
    const summary = summarizePerformedSets(unilateralSets, 'unilateral');
    assert.equal(summary.completedSetsCount, 2);
    assert.equal(summary.skippedSetsCount, 1);
    assert.equal(summary.leftReps, 16);
    assert.equal(summary.rightReps, 15);
    assert.equal(summary.hasUnilateralMetrics, true);
    assert.equal(summary.totalPerformedCount, 0); // NIKAD 31!

    const workout = makeTestWorkout();
    const todayState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_split_squat_block'],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: { legs_split_squat_block: unilateralSets },
    };
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 35,
    });
    const row = log.performedExercises!.find(r => r.exerciseId === 'legs_split_squat_block')!;
    assert.equal(row.laterality, 'unilateral');
    assert.equal(row.actualCount, undefined); // NIKAD 31 (L+R)!
    assert.equal(row.completedSets, 2);
    assert.equal(row.sets?.length, 3);
    assert.equal(row.sets?.[0].leftReps, 8);
    assert.equal(row.sets?.[1].rightReps, 7);
    assert.equal(row.sets?.[2].status, 'skipped');
  });

  it('26-28. WorkoutLog, legacy kompatibilnost, normalizedFirestoreCodec i višekratni sync bez duplikata', () => {
    const workout = makeTestWorkout();
    const todayState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_tempo_box_squat', 'back_side_plank_knees'],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: {
        legs_tempo_box_squat: [
          {
            setNumber: 1,
            status: 'completed',
            reps: 10,
            rir: 2,
            load: { type: 'weight_kg', valueKg: 14, label: 'ruksak' },
            completedAt: '2026-12-19T08:05:00.000Z',
          },
          {
            setNumber: 2,
            status: 'partial',
            reps: 7,
            rir: 0,
            load: { type: 'band', label: 'srednja traka' },
            completedAt: '2026-12-19T08:08:00.000Z',
          },
        ],
        back_side_plank_knees: [
          {
            setNumber: 1,
            status: 'completed',
            leftDurationSeconds: 32,
            rightDurationSeconds: 30,
            load: { type: 'bodyweight' },
            completedAt: '2026-12-19T08:15:00.000Z',
          },
        ],
      },
    };

    // 27. Normalized TodayState bundle round-trip čuva RIR, load i lateralnost
    const todayBundle = buildNormalizedTodayStateBundle(todayState, 'uid_1');
    assert.equal(todayBundle.sets.length, 3);
    const reassembledToday = reassembleTodayStateFromSubcollections(todayState, {
      sets: todayBundle.sets.map(d => d.data as unknown as Record<string, unknown>),
      feedback: todayBundle.feedback.map(d => d.data as unknown as Record<string, unknown>),
      painEvents: todayBundle.painEvents.map(d => d.data as unknown as Record<string, unknown>),
    });
    assert.ok(reassembledToday);
    assert.deepEqual(reassembledToday.exerciseSets, todayState.exerciseSets);

    // 26. WorkoutLog + Normalized WorkoutLog bundle round-trip čuva sva polja serija
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Odlično',
      durationMinutes: 35,
    });
    const logBundle = buildNormalizedWorkoutLogBundle(log, 'uid_1');
    const reassembledLog = reassembleWorkoutLogFromSubcollections(logBundle.parentDoc, {
      performedExercises: logBundle.performedExercises.map(
        d => d.data as unknown as Record<string, unknown>
      ),
      sets: logBundle.sets.map(d => d.data as unknown as Record<string, unknown>),
      painEvents: logBundle.painEvents.map(d => d.data as unknown as Record<string, unknown>),
    });
    const squatRow = reassembledLog.performedExercises!.find(
      r => r.exerciseId === 'legs_tempo_box_squat'
    )!;
    assert.deepEqual(squatRow.sets, todayState.exerciseSets!.legs_tempo_box_squat);
    const plankRow = reassembledLog.performedExercises!.find(
      r => r.exerciseId === 'back_side_plank_knees'
    )!;
    assert.equal(plankRow.laterality, 'unilateral');
    assert.equal(plankRow.actualCount, undefined);
    assert.deepEqual(plankRow.sets, todayState.exerciseSets!.back_side_plank_knees);

    // 26b. Stari WorkoutLog bez sets ostaje potpuno kompatibilan
    const legacyLog: WorkoutLog = {
      dateKey: '2026-11-01',
      workoutId: 'old_w1',
      title: 'Stari trening',
      type: 'back_bulletproof',
      status: 'completed',
      completedAt: '2026-11-01T10:00:00.000Z',
      durationMinutes: 25,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: ['back_glute_bridge'],
    };
    const normalizedOld = normalizeWorkoutLog(legacyLog);
    assert.equal(normalizedOld.performedExercises?.[0].sets, undefined);

    // 28. Višekratni cloud sync / merge NE duplicira serije
    const merged1 = mergeTodayStatesSafely(todayState, reassembledToday, workout.dateKey, false);
    const merged2 = mergeTodayStatesSafely(merged1, reassembledToday, workout.dateKey, true);
    assert.equal(merged2.exerciseSets?.legs_tempo_box_squat?.length, 2);
    assert.equal(merged2.exerciseSets?.back_side_plank_knees?.length, 1);

    const cloudSync1 = mergeCloudAndLocalData(
      getDefaultProgression('joza'),
      [log],
      todayState,
      getDefaultProgression('joza'),
      [reassembledLog],
      reassembledToday,
      { asOfDateKey: workout.dateKey }
    );
    const cloudSync2 = mergeCloudAndLocalData(
      cloudSync1.progression,
      cloudSync1.workoutLogs,
      cloudSync1.todayState,
      getDefaultProgression('joza'),
      [reassembledLog],
      reassembledToday,
      { asOfDateKey: workout.dateKey }
    );
    assert.equal(cloudSync2.todayState.exerciseSets?.legs_tempo_box_squat?.length, 2);
    assert.equal(cloudSync2.todayState.exerciseSets?.back_side_plank_knees?.length, 1);
  });
});

describe('Phase 5.3 – Katalog laterality audit & UI komponente (ExerciseSetTracker / ExerciseModal / DailyWorkoutCard)', () => {
  it('katalog ispravno klasificira unilateralne vježbe uključujući short_foot_arch_control (po stopalu)', () => {
    assert.equal(EXERCISE_METADATA_REGISTRY.short_foot_arch_control.laterality, 'unilateral');
    assert.equal(EXERCISE_METADATA_REGISTRY.legs_split_squat_block.laterality, 'unilateral');
    assert.equal(EXERCISE_METADATA_REGISTRY.back_side_plank_knees.laterality, 'unilateral');
    assert.equal(EXERCISE_METADATA_REGISTRY.band_split_stance_row.laterality, 'unilateral');

    const shortFoot = makeExercise({
      id: 'short_foot_arch_control',
      name: 'Short Foot',
      reps: '8x 5s aktivacije po stopalu',
    });
    assert.equal(resolveExerciseLaterality(shortFoot), 'unilateral');

    // Prilagođena vježba s "po stopalu" bez kataloga također postaje unilateral
    const customFoot = makeExercise({
      id: 'custom_foot_drill',
      name: 'Custom Foot',
      reps: '10 po stopalu',
    });
    assert.equal(resolveExerciseLaterality(customFoot), 'unilateral');
  });

  it('UI pravila: RIR se prikazuje samo za rep-based strength, skriva za timed/kardio; per-set tracker ne preuzima benchmark/daily-target', () => {
    const boxSquat = makeExercise({ id: 'legs_tempo_box_squat', name: 'Box Squat', sets: 3, reps: '10 ponavljanja' });
    const wallSit = makeExercise({ id: 'iso_wall_sit_40', name: 'Wall Sit', sets: 3, reps: '40s', isTimed: true, durationSeconds: 40 });
    const walk = makeExercise({ id: 'walk_morning', name: 'Hodanje', sets: 1, reps: '4000 koraka', targetCount: 4000 });
    const bench = makeExercise({ id: 'bench_max_pushups', name: 'Test sklekova', sets: 1, reps: 'AMRAP' });
    const pyramid = makeExercise({ id: 'pyramid_pushups', name: 'Piramida', sets: 11, reps: '1-6-1', targetCount: 36, isTotalDailyTarget: true });

    assert.equal(shouldUsePerSetTracker(boxSquat), true);
    assert.equal(shouldUsePerSetTracker(wallSit), true);
    assert.equal(shouldUsePerSetTracker(walk), false);
    assert.equal(shouldUsePerSetTracker(bench), false);
    assert.equal(shouldUsePerSetTracker(pyramid), false);

    assert.equal(shouldShowRirForExercise(boxSquat), true);
    assert.equal(shouldShowRirForExercise(wallSit), false);
    assert.equal(shouldShowRirForExercise(walk), false);
  });

  it('renderira ExerciseSetTracker za bilateralnu rep vježbu (1 polje + RIR) i unilateralnu timed vježbu (2 polja L/D bez RIR-a)', () => {
    const boxSquat = makeExercise({
      id: 'legs_tempo_box_squat',
      name: 'Tempo Box Čučanj',
      sets: 3,
      reps: '10 ponavljanja',
    });
    const bilateralHtml = renderToStaticMarkup(
      React.createElement(ExerciseSetTracker, {
        exercise: boxSquat,
        laterality: 'bilateral',
        sets: [],
        onUpdateSets: () => {},
        initialExpandedSetNumber: 1,
      })
    );
    assert.ok(bilateralHtml.includes('data-testid="exercise-set-tracker"'));
    assert.ok(bilateralHtml.includes('data-testid="set-input-reps"'));
    assert.equal(bilateralHtml.includes('set-input-left-reps'), false);
    assert.ok(bilateralHtml.includes('data-testid="set-rir-section"'));
    assert.ok(bilateralHtml.includes('data-testid="set-load-type-bodyweight"'));
    assert.ok(bilateralHtml.includes('data-testid="set-load-type-band"'));
    assert.ok(bilateralHtml.includes('data-testid="set-load-type-weight_kg"'));
    assert.ok(bilateralHtml.includes('data-testid="set-load-type-assisted"'));
    // Prazne serije prikazuju Nepotvrđeno
    assert.ok(bilateralHtml.includes('data-set-status="pending"'));
    assert.ok(bilateralHtml.includes('Nepotvrđeno'));

    const sidePlank = makeExercise({
      id: 'back_side_plank_knees',
      name: 'Bočni plank',
      sets: 2,
      reps: '30s po strani',
      isTimed: true,
      durationSeconds: 30,
    });
    const unilateralTimedHtml = renderToStaticMarkup(
      React.createElement(ExerciseSetTracker, {
        exercise: sidePlank,
        laterality: 'unilateral',
        sets: [{ setNumber: 1, status: 'completed', leftDurationSeconds: 30, rightDurationSeconds: 28 }],
        onUpdateSets: () => {},
        initialExpandedSetNumber: 1,
      })
    );
    assert.ok(unilateralTimedHtml.includes('data-testid="set-input-left-duration"'));
    assert.ok(unilateralTimedHtml.includes('data-testid="set-input-right-duration"'));
    assert.equal(unilateralTimedHtml.includes('set-rir-section'), false);
    // Prikazuje L 30s / D 28s, NIKAD zbroj 58s
    assert.ok(unilateralTimedHtml.includes('L 30s / D 28s'));
    assert.equal(unilateralTimedHtml.includes('58s'), false);
  });

  it('ExerciseModal prikazuje legacy upozorenje kad postoje stari exerciseReps bez exerciseSets, a inače prikazuje ExerciseSetTracker', () => {
    const workout = makeTestWorkout();
    const ex = workout.exercises[0];

    const cleanModalHtml = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: ex,
        isOpen: true,
        onClose: () => {},
        isCompleted: false,
        onToggleComplete: () => {},
        accumulatedReps: 0,
        onUpdateAccumulatedReps: () => {},
        sets: [],
        onUpdateSets: () => {},
        laterality: 'bilateral',
      })
    );
    assert.ok(cleanModalHtml.includes('data-testid="exercise-set-tracker"'));
    assert.equal(cleanModalHtml.includes('legacy-reps-mode-notice'), false);

    const legacyModalHtml = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: ex,
        isOpen: true,
        onClose: () => {},
        isCompleted: false,
        onToggleComplete: () => {},
        accumulatedReps: 20,
        onUpdateAccumulatedReps: () => {},
        sets: [],
        onUpdateSets: () => {},
        laterality: 'bilateral',
      })
    );
    assert.ok(legacyModalHtml.includes('data-testid="legacy-reps-mode-notice"'));
    assert.equal(legacyModalHtml.includes('data-testid="exercise-set-tracker"'), false);

    // DailyWorkoutCard prikazuje sažetak serija kada exerciseSets postoje (bez duplog prikaza exerciseReps)
    const cardHtml = renderToStaticMarkup(
      React.createElement(DailyWorkoutCard, {
        workout,
        completedExerciseIds: [],
        exerciseReps: { legs_tempo_box_squat: 99 },
        exerciseSets: {
          legs_tempo_box_squat: [
            { setNumber: 1, status: 'completed', reps: 10 },
            { setNumber: 2, status: 'completed', reps: 9 },
          ],
        },
        onSelectExercise: () => {},
        onToggleExercise: () => {},
        onCompleteWorkout: () => {},
        isDadMode: false,
        isWorkoutAlreadyLogged: false,
        isWarmupCompleted: true,
      })
    );
    assert.ok(cardHtml.includes('(2/3 ser.)'));
    assert.equal(cardHtml.includes('(99/30)'), false);

    // Compact set formatter sanity check
    assert.equal(
      formatPerformedSetCompactHr(
        { setNumber: 1, status: 'completed', leftReps: 10, rightReps: 9, rir: 2, load: { type: 'band', label: 'crvena' } },
        'unilateral',
        false
      ),
      'L 10 / D 9 pon. · RIR 2 · Traka: crvena'
    );
  });
});
