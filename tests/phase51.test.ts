import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DailyWorkout,
  ExerciseExecutionFeedback,
  ExerciseItem,
  ExercisePainEvent,
  PerformedExerciseRecord,
  PerformedSetRecord,
  WorkoutLog,
} from '../src/types/workout';
import {
  buildFullBonusExercise,
  getFullBonusExerciseId,
  projectPainEventsToLegacyPainRating,
  projectPainIntensityToLegacyScale,
  resolveActiveWorkoutExercises,
  resolveExerciseLaterality,
  summarizePerformedSets,
} from '../src/utils/workoutExecution';
import {
  buildReliableWorkoutLog,
  mergeTodayStatesSafely,
  normalizeWorkoutLog,
  scopeTodayStateToWorkout,
} from '../src/utils/workoutLogging';
import {
  deserializeWorkoutLogFromFirestore,
  sanitizeExerciseExecutionFeedback,
  sanitizeExercisePainEvent,
  sanitizeExercisePainEvents,
  sanitizeExerciseSetsMap,
  sanitizePerformedSetLoad,
  sanitizePerformedSetRecord,
  sanitizePerformedSetRecords,
  sanitizeWorkoutLogForFirestore,
} from '../src/utils/workoutLogSanitizer';
import {
  mergeCloudAndLocalData,
  sanitizeTodayStateForFirestore,
} from '../src/utils/cloudSync';
import {
  getDefaultProgression,
  loadTodayState,
  saveTodayState,
  TodayState,
} from '../src/utils/storage';

function makeExercise(overrides: Partial<ExerciseItem> & { id: string; name: string }): ExerciseItem {
  return {
    sets: 3,
    reps: '10 ponavljanja',
    targetCount: 10,
    restSeconds: 60,
    description: 'Opis vježbe',
    backFriendlyTip: 'Neutralna kralježnica',
    targetMuscles: ['Noge'],
    ...overrides,
  };
}

function makeSampleWorkout(overrides: Partial<DailyWorkout> = {}): DailyWorkout {
  const ex1 = makeExercise({ id: 'legs_box_squat', name: 'Box Čučanj', sets: 3, reps: '10 ponavljanja', targetCount: 10 });
  const ex2 = makeExercise({ id: 'legs_split_squat', name: 'Split Čučanj', sets: 3, reps: '8-10 po nozi', targetCount: 8 });
  const ex3 = makeExercise({ id: 'core_side_plank', name: 'Bočni Plank', sets: 2, reps: '30s po strani', targetCount: 30, isTimed: true, durationSeconds: 30 });
  const micro1 = makeExercise({ id: 'micro_squat', name: 'Mikro Čučanj', sets: 2, reps: '8 ponavljanja', targetCount: 8 });
  const micro2 = makeExercise({ id: 'micro_hinge', name: 'Mikro Hinge', sets: 2, reps: '8 po nozi', targetCount: 8 });

  return {
    id: 'workout_strength_a_2026-12-18',
    dateKey: '2026-12-18',
    title: 'Trening A – Donji dio tijela',
    type: 'strength_a',
    typeLabel: 'Snaga A',
    tagline: 'Donji dio tijela i stabilnost',
    durationMin: 40,
    intensity: 'Umjeren',
    level: 2,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    description: 'Glavni trening snage donjeg dijela tijela.',
    dadTip: 'Kratke pauze po potrebi.',
    exercises: [ex1, ex2, ex3],
    sections: [
      { id: 'sec_2', title: 'Sekcija 2: Trup', recommendedTime: 'Popodne', exercises: [ex3] },
      { id: 'sec_1', title: 'Sekcija 1: Noge', recommendedTime: 'Jutro', exercises: [ex1, ex2] },
    ],
    microExercises: [micro1, micro2],
    ...overrides,
  };
}

describe('Phase 5.1 – Model podataka, RIR/RPE odvojenost i 0–10 bol', () => {
  it('drži RIR i RPE strogo odvojenima i NIKAD ne pretvara RIR u RPE u buildReliableWorkoutLog', () => {
    const workout = makeSampleWorkout();
    const sets: PerformedSetRecord[] = [
      {
        setNumber: 1,
        status: 'completed',
        reps: 10,
        rir: 2,
        load: { type: 'weight_kg', valueKg: 12, label: 'ruksak' },
      },
      {
        setNumber: 2,
        status: 'completed',
        reps: 10,
        rir: 1.5,
      },
    ];

    const todayState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: { legs_box_squat: sets },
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

    const row = log.performedExercises!.find(r => r.exerciseId === 'legs_box_squat')!;
    assert.ok(row);
    assert.equal(row.completedSets, 2);
    assert.equal(row.actualCount, 20);
    // CRITICAL RULE: RIR on sets MUST NEVER be converted to RPE
    assert.equal(row.rpe, undefined);
    assert.equal(row.sets?.length, 2);
    assert.equal(row.sets?.[0].rir, 2);
    assert.equal(row.sets?.[1].rir, 1.5);
    assert.deepEqual(row.sets?.[0].load, { type: 'weight_kg', valueKg: 12, label: 'ruksak' });
    // Absence of pain records NEVER implies pain-free status (painRating must remain undefined)
    assert.equal(row.painEvents, undefined);
    assert.equal(row.painRating, undefined);
    assert.equal(row.painRatingSource, undefined);
  });

  it('čuva eksplicitni RPE i set-level RIR neovisno kada su oba unesena', () => {
    const workout = makeSampleWorkout();
    const todayState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: {
        legs_box_squat: [{ setNumber: 1, status: 'completed', reps: 10, rir: 3 }],
      },
      exerciseFeedback: {
        legs_box_squat: {
          rpe: 7.5,
          executionQuality: 'clean',
        },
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

    const row = log.performedExercises!.find(r => r.exerciseId === 'legs_box_squat')!;
    assert.equal(row.rpe, 7.5);
    assert.equal(row.sets?.[0].rir, 3);
    assert.equal(row.executionQuality, 'clean');
  });

  it('čuva izvorni 0–10 intenzitet boli bez gubitka preciznosti i odvaja 1–5 projekciju za progression engine', () => {
    assert.equal(projectPainIntensityToLegacyScale(0), 1);
    assert.equal(projectPainIntensityToLegacyScale(2.5), 2);
    assert.equal(projectPainIntensityToLegacyScale(3), 2);
    assert.equal(projectPainIntensityToLegacyScale(3.5), 3);
    assert.equal(projectPainIntensityToLegacyScale(5), 3);
    assert.equal(projectPainIntensityToLegacyScale(6.5), 4);
    assert.equal(projectPainIntensityToLegacyScale(7), 4);
    assert.equal(projectPainIntensityToLegacyScale(8.5), 5);
    assert.equal(projectPainIntensityToLegacyScale(10), 5);
    assert.equal(projectPainIntensityToLegacyScale(-1), undefined);
    assert.equal(projectPainIntensityToLegacyScale(11), undefined);

    // Absence of pain records NEVER confirms pain-free status
    assert.equal(projectPainEventsToLegacyPainRating(undefined), undefined);
    assert.equal(projectPainEventsToLegacyPainRating([]), undefined);
    assert.equal(projectPainEventsToLegacyPainRating([], false), undefined);
    // Only explicit confirmation or explicit 0/10 event maps to 1
    assert.equal(projectPainEventsToLegacyPainRating([], true), 1);
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'hip', side: 'right', intensity: 0, onset: 'during_exercise' },
      ]),
      1
    );

    const workout = makeSampleWorkout();
    const painEvents: ExercisePainEvent[] = [
      {
        location: 'hip',
        side: 'right',
        intensity: 3.5,
        onset: 'during_exercise',
        setNumber: 2,
        note: 'Blago zatezanje na dnu spusta',
      },
      {
        location: 'lower_back_lumbar',
        side: 'midline',
        intensity: 1.5,
        onset: 'after_exercise',
      },
    ];

    const todayState: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_split_squat'],
      skippedExerciseIds: [],
      exerciseReps: {},
      exerciseSets: {
        legs_split_squat: [
          { setNumber: 1, status: 'completed', leftReps: 8, rightReps: 8 },
          { setNumber: 2, status: 'partial', leftReps: 8, rightReps: 6 },
        ],
      },
      exerciseFeedback: {
        legs_split_squat: { painEvents },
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
      painRating: 2,
      userNotes: '',
      durationMinutes: 30,
    });

    const row = log.performedExercises!.find(r => r.exerciseId === 'legs_split_squat')!;
    assert.equal(row.laterality, 'unilateral');
    assert.equal(row.completedSets, 1); // only 'completed' sets count; 'partial' does not inflate completedSets
    // Phase 5.3: unilateral exercises NEVER write L+R sum into actualCount (sets remain source of truth)
    assert.equal(row.actualCount, undefined);
    // Source 0–10 data preserved losslessly
    assert.deepEqual(row.painEvents, painEvents);
    // Compatibility projection cleanly separated via painRatingSource
    assert.equal(row.painRating, 3); // max(3.5, 1.5) = 3.5 -> legacy 3
    assert.equal(row.painRatingSource, 'projected_from_pain_events');
  });

  it('nikada ne ispunjava unaprijed RIR, opterećenje ni bol na minimalnom zapisu serije', () => {
    const clean = sanitizePerformedSetRecord({
      setNumber: 1,
      status: 'completed',
      reps: 12,
    });
    assert.ok(clean);
    assert.equal(clean.rir, undefined);
    assert.equal(clean.load, undefined);
    assert.equal(clean.completedAt, undefined);
    assert.equal('rir' in clean, false);
    assert.equal('load' in clean, false);
  });
});

describe('Phase 5.1 – Execution Order Resolver (resolveActiveWorkoutExercises)', () => {
  it('poštuje redoslijed sekcija, zamijenjene vježbe, preskočene vježbe i navigacijske pokazivače', () => {
    const workout = makeSampleWorkout();
    const replacement = makeExercise({
      id: 'legs_glute_bridge_alt',
      name: 'Glute Bridge (zamjena)',
      sets: 3,
      reps: '12 ponavljanja',
      targetCount: 12,
    });

    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
      exerciseReplacements: { legs_box_squat: replacement },
      completedExerciseIds: ['core_side_plank'],
      skippedExerciseIds: ['legs_glute_bridge_alt'],
    });

    // Sections order in sample workout is sec_2 (core_side_plank) -> sec_1 (legs_box_squat -> replaced, legs_split_squat)
    assert.equal(resolved.length, 3);
    assert.deepEqual(
      resolved.map(r => r.exerciseId),
      ['core_side_plank', 'legs_glute_bridge_alt', 'legs_split_squat']
    );

    // Position & section metadata
    assert.equal(resolved[0].orderIndex, 0);
    assert.equal(resolved[0].position, 1);
    assert.equal(resolved[0].totalCount, 3);
    assert.equal(resolved[0].sectionId, 'sec_2');
    assert.equal(resolved[0].isCompleted, true);
    assert.equal(resolved[0].isSkipped, false);
    assert.equal(resolved[0].laterality, 'unilateral');

    // Replaced & skipped exercise stays in order with accurate originalExerciseId & active neighbor skipping
    assert.equal(resolved[1].isReplaced, true);
    assert.equal(resolved[1].originalExerciseId, 'legs_box_squat');
    assert.equal(resolved[1].originalExerciseName, 'Box Čučanj');
    assert.equal(resolved[1].isSkipped, true);
    assert.equal(resolved[1].sectionId, 'sec_1');

    // Linear vs active (non-skipped) navigation pointers
    assert.equal(resolved[0].nextExerciseId, 'legs_glute_bridge_alt');
    assert.equal(resolved[0].nextActiveExerciseId, 'legs_split_squat');
    assert.equal(resolved[2].previousExerciseId, 'legs_glute_bridge_alt');
    assert.equal(resolved[2].previousActiveExerciseId, 'core_side_plank');
    assert.equal(resolved[2].nextExerciseId, null);
    assert.equal(resolved[2].nextActiveExerciseId, null);
  });

  it('je idempotentan i prepoznaje isReplaced čak i kada dobije već zamijenjeni workout', () => {
    const workout = makeSampleWorkout();
    const replacement = makeExercise({ id: 'clean_catalog_swap_id', name: 'Kataloška zamjena' });
    const preSwappedWorkout: DailyWorkout = {
      ...workout,
      exercises: workout.exercises.map(e => (e.id === 'legs_box_squat' ? replacement : e)),
      sections: workout.sections!.map(sec => ({
        ...sec,
        exercises: sec.exercises.map(e => (e.id === 'legs_box_squat' ? replacement : e)),
      })),
    };

    const resolved = resolveActiveWorkoutExercises({
      workout: preSwappedWorkout,
      mode: 'standard',
      isVolumeReduced: false,
      exerciseReplacements: { legs_box_squat: replacement },
    });

    const swapped = resolved.find(r => r.exerciseId === 'clean_catalog_swap_id')!;
    assert.ok(swapped);
    assert.equal(swapped.isReplaced, true);
    assert.equal(swapped.originalExerciseId, 'legs_box_squat');
  });

  it('pravilno obrađuje micro režim (microExercises + zamjene na microExercises), smanjeni volumen i full režim (fullBonusExercise)', () => {
    const workout = makeSampleWorkout();
    const microSwap = makeExercise({ id: 'micro_squat_swap', name: 'Zamjenski Mikro Čučanj', sets: 2, reps: '10 ponavljanja', targetCount: 10 });

    // Micro mode with replacement on microExercises
    const microResolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'micro',
      isVolumeReduced: true,
      exerciseReplacements: { micro_squat: microSwap },
    });
    assert.equal(microResolved.length, 2);
    assert.deepEqual(
      microResolved.map(r => r.exerciseId),
      ['micro_squat_swap', 'micro_hinge']
    );
    assert.equal(microResolved[0].isMicroExercise, true);
    assert.equal(microResolved[0].isReplaced, true);
    assert.equal(microResolved[0].originalExerciseId, 'micro_squat');
    assert.equal(microResolved[1].laterality, 'unilateral');
    assert.equal(microResolved.some(r => r.isFullBonus), false);

    // Standard mode with volume reduction
    const reducedResolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: true,
    });
    const boxReduced = reducedResolved.find(r => r.exerciseId === 'legs_box_squat')!;
    assert.equal(boxReduced.exercise.sets, 2); // 3 * 0.65 -> 2

    // Full mode adds +1 set and appends canonical fullBonusExercise
    const fullResolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'full',
      isVolumeReduced: false,
    });
    assert.equal(fullResolved.length, 4);
    const boxFull = fullResolved.find(r => r.exerciseId === 'legs_box_squat')!;
    assert.equal(boxFull.exercise.sets, 4); // 3 + 1
    const bonus = fullResolved[3];
    assert.equal(bonus.isFullBonus, true);
    assert.equal(bonus.exerciseId, getFullBonusExerciseId(workout.dateKey));
    assert.equal(bonus.exercise.name, buildFullBonusExercise(workout.dateKey).name);
    assert.equal(bonus.sectionId, 'sec_full_bonus');

    // Benchmark never enters micro or full bonus
    const benchmarkWorkout = makeSampleWorkout({ type: 'benchmark' });
    const benchMicro = resolveActiveWorkoutExercises({
      workout: benchmarkWorkout,
      mode: 'micro',
      isVolumeReduced: true,
    });
    assert.equal(benchMicro.length, 3);
    assert.equal(benchMicro.every(r => !r.isMicroExercise && !r.isFullBonus), true);
  });

  it('ne gubi vježbe iz workout.exercises koje nisu u sections i čuva stabilnost laterality detekcije', () => {
    const extraEx = makeExercise({ id: 'extra_calf', name: 'Listovi', reps: '15 ponavljanja' });
    const workout = makeSampleWorkout({
      exercises: [...makeSampleWorkout().exercises, extraEx],
    });
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });
    assert.equal(resolved.length, 4);
    assert.equal(resolved[3].exerciseId, 'extra_calf');
    assert.equal(resolved[3].sectionId, undefined);
    assert.equal(resolveExerciseLaterality(extraEx), 'bilateral');
    assert.equal(
      resolveExerciseLaterality(makeExercise({ id: 'uni_explicit', name: 'Test', reps: '10', laterality: 'unilateral' })),
      'unilateral'
    );
  });
});

describe('Phase 5.1 – Stroga sanitizacija, validacija raspona i Firestore round-trip', () => {
  it('odbacuje nevaljane vrijednosti i raspone za serije, opterećenje, bol i feedback', () => {
    // Load validation (Phase 5.3 strict rules)
    assert.equal(sanitizePerformedSetLoad({ type: 'invalid_type', valueKg: 10 }), undefined);
    assert.equal(sanitizePerformedSetLoad({ type: 'weight_kg', valueKg: -5, label: '  ' }), undefined);
    assert.equal(sanitizePerformedSetLoad({ type: 'weight_kg', valueKg: 0 }), undefined);
    assert.equal(sanitizePerformedSetLoad({ type: 'weight_kg', valueKg: 999 }), undefined);
    assert.equal(sanitizePerformedSetLoad({ type: 'band', valueKg: 12.346, label: '  crvena guma  ' }), undefined);
    assert.deepEqual(sanitizePerformedSetLoad({ type: 'band', label: '  crvena guma  ' }), {
      type: 'band',
      label: 'crvena guma',
    });
    assert.deepEqual(sanitizePerformedSetLoad({ type: 'weight_kg', valueKg: 12.346, label: '  girja  ' }), {
      type: 'weight_kg',
      valueKg: 12.35,
      label: 'girja',
    });

    // Set validation (aligned with Firestore 1..30 limit)
    assert.equal(sanitizePerformedSetRecord({ setNumber: 0, status: 'completed' }), undefined);
    assert.equal(sanitizePerformedSetRecord({ setNumber: 1.5, status: 'completed' }), undefined);
    assert.equal(sanitizePerformedSetRecord({ setNumber: 31, status: 'completed' }), undefined);
    assert.equal(sanitizePerformedSetRecord({ setNumber: 51, status: 'completed' }), undefined);
    assert.equal(sanitizePerformedSetRecord({ setNumber: 1, status: 'unknown' }), undefined);

    const cleanedSets = sanitizePerformedSetRecords([
      { setNumber: 2, status: 'completed', reps: 10, rir: 15, durationSeconds: -5 },
      { setNumber: 1, status: 'completed', leftReps: 8, rightReps: 8, rir: 2.5 },
      { setNumber: 2, status: 'partial', reps: 6, rir: 0 }, // duplicate setNumber -> latest wins
      { setNumber: 99, status: 'completed', reps: 5 }, // dropped
    ]);
    assert.ok(cleanedSets);
    assert.equal(cleanedSets.length, 2);
    assert.equal(cleanedSets[0].setNumber, 1);
    assert.equal(cleanedSets[0].rir, 2.5);
    assert.equal(cleanedSets[1].setNumber, 2);
    assert.equal(cleanedSets[1].status, 'partial');
    assert.equal(cleanedSets[1].reps, 6);
    assert.equal(cleanedSets[1].rir, 0);

    // Pain event validation
    assert.equal(
      sanitizeExercisePainEvent({ location: 'invalid_loc', side: 'left', intensity: 4, onset: 'during_exercise' }),
      undefined
    );
    assert.equal(
      sanitizeExercisePainEvent({ location: 'hip', side: 'invalid_side', intensity: 4, onset: 'during_exercise' }),
      undefined
    );
    assert.equal(
      sanitizeExercisePainEvent({ location: 'hip', side: 'right', intensity: 10.5, onset: 'during_exercise' }),
      undefined
    );
    assert.equal(
      sanitizeExercisePainEvent({ location: 'hip', side: 'right', intensity: -1, onset: 'during_exercise' }),
      undefined
    );
    const validPain = sanitizeExercisePainEvent({
      location: 'hip',
      side: 'right',
      intensity: 4.5,
      onset: 'during_exercise',
      setNumber: 2,
      note: '  osjećaj zatezanja  ',
    });
    assert.deepEqual(validPain, {
      location: 'hip',
      side: 'right',
      intensity: 4.5,
      onset: 'during_exercise',
      setNumber: 2,
      note: 'osjećaj zatezanja',
    });

    // Empty/invalid feedback returns undefined
    assert.equal(sanitizeExerciseExecutionFeedback({ rpe: 99, painRating: 0 }), undefined);
    assert.equal(sanitizeExercisePainEvents([]), undefined);
  });

  it('čuva sve nove podatke kroz Firestore sanitize -> deserialize round-trip bez gubitka preciznosti', () => {
    const performed: PerformedExerciseRecord = {
      exerciseId: 'legs_split_squat',
      name: 'Split Čučanj',
      status: 'completed',
      plannedSets: 3,
      completedSets: 2,
      plannedReps: '8-10 po nozi',
      actualCount: 32,
      laterality: 'unilateral',
      sets: [
        {
          setNumber: 1,
          status: 'completed',
          leftReps: 8,
          rightReps: 8,
          rir: 2,
          load: { type: 'bodyweight' },
          completedAt: '2026-12-18T10:05:00.000Z',
        },
        {
          setNumber: 2,
          status: 'completed',
          leftReps: 8,
          rightReps: 8,
          rir: 1.5,
          load: { type: 'weight_kg', valueKg: 10, label: 'prsluk' },
          completedAt: '2026-12-18T10:07:30.000Z',
        },
      ],
      painEvents: [
        {
          location: 'hip',
          side: 'right',
          intensity: 2.5,
          onset: 'during_exercise',
          setNumber: 2,
        },
      ],
      painRating: 2,
      painRatingSource: 'projected_from_pain_events',
      activityType: 'strength',
      primaryCategory: 'unilateral_lower_body',
    };

    const log: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-12-18',
      workoutId: 'workout_strength_a_2026-12-18',
      title: 'Trening A',
      type: 'strength_a',
      status: 'completed',
      completedAt: '2026-12-18T10:30:00.000Z',
      durationMinutes: 30,
      painRating: 2,
      difficultyFeedback: 'just_right',
      userNotes: 'Stabilno',
      completedExerciseIds: ['legs_split_squat'],
      performedExercises: [performed],
    };

    const sanitized = sanitizeWorkoutLogForFirestore(log, 'user_123');
    const roundTripped = deserializeWorkoutLogFromFirestore(sanitized);

    const row = roundTripped.performedExercises![0];
    assert.equal(row.laterality, 'unilateral');
    assert.equal(row.rpe, undefined); // never invented from RIR
    assert.deepEqual(row.sets, performed.sets);
    assert.deepEqual(row.painEvents, performed.painEvents);
    assert.equal(row.painRating, 2);
    assert.equal(row.painRatingSource, 'projected_from_pain_events');

    const setsSummary = summarizePerformedSets(row.sets, row.laterality);
    assert.equal(setsSummary.completedSetsCount, 2);
    assert.equal(setsSummary.leftReps, 16);
    assert.equal(setsSummary.rightReps, 16);
    assert.equal(setsSummary.hasUnilateralMetrics, true);
    assert.equal(setsSummary.totalPerformedCount, 0);
  });
});

describe('Phase 5.1 – Očuvanje serija (zatvaranje/otvaranje), multi-device merge i stari zapisi', () => {
  it('čuva serije i feedback nakon zatvaranja i ponovnog otvaranja treninga (saveTodayState -> loadTodayState)', () => {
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
      const dateKey = '2026-12-18';
      const stateToSave: TodayState = {
        dateKey,
        workoutId: 'workout_strength_a_2026-12-18',
        completedExerciseIds: [],
        skippedExerciseIds: [],
        exerciseReps: { legs_box_squat: 20 },
        exerciseReplacements: {},
        exerciseSets: {
          legs_box_squat: [
            { setNumber: 1, status: 'completed', reps: 10, rir: 2, completedAt: '2026-12-18T09:05:00.000Z' },
            { setNumber: 2, status: 'completed', reps: 10, rir: 1, load: { type: 'band', label: 'lagana guma' } },
          ],
        },
        exerciseFeedback: {
          legs_box_squat: {
            executionQuality: 'solid',
            painEvents: [{ location: 'knee', side: 'left', intensity: 2, onset: 'during_exercise', setNumber: 2 }],
            updatedAt: '2026-12-18T09:08:00.000Z',
          },
        },
        sessionStartedAt: '2026-12-18T09:00:00.000Z',
        warmupCompleted: true,
      };

      saveTodayState(stateToSave, 'joza');
      const reloaded = loadTodayState(dateKey, 'joza');

      assert.deepEqual(reloaded.exerciseSets, stateToSave.exerciseSets);
      assert.deepEqual(reloaded.exerciseFeedback, stateToSave.exerciseFeedback);
      assert.equal(reloaded.sessionStartedAt, '2026-12-18T09:00:00.000Z');
      assert.equal(reloaded.warmupCompleted, true);
    } finally {
      if (prevStorage === undefined) {
        delete (globalThis as Record<string, unknown>).localStorage;
      } else {
        (globalThis as Record<string, unknown>).localStorage = prevStorage;
      }
    }
  });

  it('čuva TodayState podatke kroz sanitizeTodayStateForFirestore i scopeTodayStateToWorkout', () => {
    const workout = makeSampleWorkout();
    const ts: TodayState = {
      dateKey: workout.dateKey,
      workoutId: workout.id,
      completedExerciseIds: ['legs_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: { legs_box_squat: 10 },
      exerciseSets: {
        legs_box_squat: [{ setNumber: 1, status: 'completed', reps: 10, rir: 2 }],
        stale_other_ex: [{ setNumber: 1, status: 'completed', reps: 99 }],
      },
      exerciseFeedback: {
        legs_box_squat: {
          painEvents: [{ location: 'hip', side: 'right', intensity: 3, onset: 'during_exercise' }],
        },
        stale_other_ex: { rpe: 9 },
      },
      sessionStartedAt: '2026-12-18T08:30:00.000Z',
    };

    const { scopedState, didStripStaleIds } = scopeTodayStateToWorkout(ts, workout, 'standard', false);
    assert.equal(didStripStaleIds, true);
    assert.ok(scopedState.exerciseSets?.legs_box_squat);
    assert.equal(scopedState.exerciseSets?.stale_other_ex, undefined);
    assert.ok(scopedState.exerciseFeedback?.legs_box_squat);
    assert.equal(scopedState.exerciseFeedback?.stale_other_ex, undefined);

    const firestorePayload = sanitizeTodayStateForFirestore(scopedState);
    assert.equal('exerciseSets' in firestorePayload, false);
    assert.equal('exerciseFeedback' in firestorePayload, false);
    assert.equal(firestorePayload.sessionStartedAt, '2026-12-18T08:30:00.000Z');
    assert.equal(firestorePayload.workoutId, workout.id);

    // Switching to another workout clears sets, feedback, and sessionStartedAt
    const otherWorkout = makeSampleWorkout({ id: 'workout_strength_b_2026-12-18', type: 'strength_b' });
    const switched = scopeTodayStateToWorkout(scopedState, otherWorkout, 'standard', false);
    assert.equal(switched.didStripStaleIds, true);
    assert.deepEqual(switched.scopedState.exerciseSets, {});
    assert.deepEqual(switched.scopedState.exerciseFeedback, {});
    assert.equal(switched.scopedState.sessionStartedAt, null);
  });

  it('sigurno spaja serije i feedback s više uređaja bez gubitka podataka i bez miješanja različitih treninga', () => {
    const dateKey = '2026-12-18';
    const localDevice: TodayState = {
      dateKey,
      workoutId: 'workout_strength_a_2026-12-18',
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: { legs_box_squat: 20 },
      exerciseSets: {
        legs_box_squat: [
          { setNumber: 1, status: 'completed', reps: 10, rir: 2, completedAt: '2026-12-18T09:05:00.000Z' },
          { setNumber: 2, status: 'partial', reps: 6, completedAt: '2026-12-18T09:08:00.000Z' },
        ],
      },
      exerciseFeedback: {
        legs_box_squat: {
          rpe: 7,
          updatedAt: '2026-12-18T09:08:00.000Z',
        },
      },
      sessionStartedAt: '2026-12-18T09:00:00.000Z',
    };

    const remoteDevice: Partial<TodayState> = {
      dateKey,
      workoutId: 'workout_strength_a_2026-12-18',
      completedExerciseIds: ['legs_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: { legs_box_squat: 30 },
      exerciseSets: {
        legs_box_squat: [
          // Newer edit of set 2 + new set 3 from second device
          { setNumber: 2, status: 'completed', reps: 10, rir: 2, completedAt: '2026-12-18T09:10:00.000Z' },
          { setNumber: 3, status: 'completed', reps: 10, rir: 1, completedAt: '2026-12-18T09:13:00.000Z' },
        ],
      },
      exerciseFeedback: {
        legs_box_squat: {
          executionQuality: 'clean',
          painEvents: [{ location: 'hip', side: 'right', intensity: 2, onset: 'after_exercise' }],
          updatedAt: '2026-12-18T09:14:00.000Z',
        },
      },
      sessionStartedAt: '2026-12-18T09:09:00.000Z',
    };

    const merged = mergeTodayStatesSafely(localDevice, remoteDevice, dateKey, false);
    const mergedSets = merged.exerciseSets!.legs_box_squat;
    assert.equal(mergedSets.length, 3);
    assert.equal(mergedSets[0].setNumber, 1);
    assert.equal(mergedSets[0].reps, 10);
    // Set 2 picks newer timestamp from remote device
    assert.equal(mergedSets[1].setNumber, 2);
    assert.equal(mergedSets[1].status, 'completed');
    assert.equal(mergedSets[1].reps, 10);
    // Set 3 from remote preserved
    assert.equal(mergedSets[2].setNumber, 3);
    assert.equal(mergedSets[2].rir, 1);

    // Feedback preserves RPE from local AND quality + painEvents from remote
    const mergedFb = merged.exerciseFeedback!.legs_box_squat;
    assert.equal(mergedFb.rpe, 7);
    assert.equal(mergedFb.executionQuality, 'clean');
    assert.equal(mergedFb.painEvents?.length, 1);
    assert.equal(mergedFb.painEvents?.[0].intensity, 2);

    // Earlier sessionStartedAt wins
    assert.equal(merged.sessionStartedAt, '2026-12-18T09:00:00.000Z');

    // Conflicting workoutIds must NEVER cross-contaminate exerciseSets or feedback
    const conflictingRemote: Partial<TodayState> = {
      ...remoteDevice,
      workoutId: 'workout_strength_b_2026-12-18',
      exerciseSets: {
        upper_pushups: [{ setNumber: 1, status: 'completed', reps: 15 }],
      },
    };
    const conflictMergedLocalWins = mergeTodayStatesSafely(localDevice, conflictingRemote, dateKey, false);
    assert.equal(conflictMergedLocalWins.workoutId, 'workout_strength_a_2026-12-18');
    assert.equal(conflictMergedLocalWins.exerciseSets?.upper_pushups, undefined);
    assert.ok(conflictMergedLocalWins.exerciseSets?.legs_box_squat);

    // End-to-end mergeCloudAndLocalData preserves TodayState sets/feedback
    const cloudMerged = mergeCloudAndLocalData(
      getDefaultProgression('joza'),
      [],
      localDevice,
      getDefaultProgression('joza'),
      [],
      remoteDevice,
      { asOfDateKey: dateKey }
    );
    assert.equal(cloudMerged.todayState.exerciseSets?.legs_box_squat?.length, 3);
    assert.equal(cloudMerged.todayState.exerciseFeedback?.legs_box_squat?.painEvents?.length, 1);
  });

  it('zadržava potpunu kompatibilnost sa starim v1/v2 zapisima bez novih polja', () => {
    const legacyV1: WorkoutLog = {
      dateKey: '2026-11-12',
      workoutId: 'emom_16min_dad_engine_2026-11-12',
      title: 'EMOM 16 Min',
      type: 'emom',
      status: 'completed',
      completedAt: '2026-11-12T18:45:00.000Z',
      durationMinutes: 16,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Stari zapis',
      completedExerciseIds: ['emom_hollow_minute'],
    };

    const sanitizedV1 = sanitizeWorkoutLogForFirestore(legacyV1, 'user_123');
    const deserializedV1 = deserializeWorkoutLogFromFirestore(sanitizedV1);
    assert.equal(deserializedV1.performedExercises, undefined);

    const normalizedV1 = normalizeWorkoutLog(deserializedV1);
    assert.equal(normalizedV1.performedExercises?.[0].sets, undefined);
    assert.equal(normalizedV1.performedExercises?.[0].painEvents, undefined);
    assert.equal(normalizedV1.performedExercises?.[0].painRating, undefined);

    const legacyV2: WorkoutLog = {
      ...legacyV1,
      schemaVersion: 2,
      performedExercises: [
        {
          exerciseId: 'emom_hollow_minute',
          name: 'Hollow Hold',
          status: 'completed',
          plannedSets: 4,
          completedSets: 4,
        },
      ],
    };
    const roundTrippedV2 = deserializeWorkoutLogFromFirestore(
      sanitizeWorkoutLogForFirestore(legacyV2, 'user_123')
    );
    const pe = roundTrippedV2.performedExercises![0];
    assert.equal(pe.completedSets, 4);
    assert.equal(pe.sets, undefined);
    assert.equal(pe.painEvents, undefined);
    assert.equal(pe.laterality, undefined);
    assert.equal(pe.painRating, undefined);
    assert.equal(pe.painRatingSource, undefined);

    // Legacy TodayState without new keys
    const legacyToday: TodayState = {
      dateKey: '2026-12-18',
      completedExerciseIds: ['legs_box_squat'],
      exerciseReps: { legs_box_squat: 10 },
    };
    const mergedLegacy = mergeTodayStatesSafely(legacyToday, null, '2026-12-18');
    assert.deepEqual(mergedLegacy.completedExerciseIds, ['legs_box_squat']);
    assert.equal(mergedLegacy.exerciseSets, undefined);
    assert.equal(mergedLegacy.exerciseFeedback, undefined);
    assert.deepEqual(sanitizeExerciseSetsMap(undefined), {});
  });
});
