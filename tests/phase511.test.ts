import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DailyWorkout,
  ExerciseExecutionFeedback,
  ExerciseItem,
  ExercisePainEvent,
  PerformedSetRecord,
} from '../src/types/workout';
import { projectPainEventsToLegacyPainRating } from '../src/utils/workoutExecution';
import {
  applyExerciseFeedbackToTodayState,
  buildReliableWorkoutLog,
  mergeTodayStatesSafely,
  scopeTodayStateToWorkout,
} from '../src/utils/workoutLogging';
import {
  ALLOWED_BODY_LOCATIONS,
  ALLOWED_BODY_SIDES,
  ALLOWED_LOAD_TYPES,
  ALLOWED_PAIN_ONSETS,
  ALLOWED_SET_STATUSES,
  sanitizeExerciseFeedbackMap,
  sanitizeExercisePainEvents,
  sanitizeExerciseSetsMap,
  sanitizePerformedSetRecords,
  sanitizeWorkoutLogForFirestore,
} from '../src/utils/workoutLogSanitizer';
import {
  buildNormalizedTodayStateBundle,
  reassembleTodayStateFromSubcollections,
  sanitizeTodayStateForFirestore,
} from '../src/utils/cloudSync';
import {
  getLegacyExerciseFeedbackStorageKey,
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
  const ex2 = makeExercise({ id: 'legs_split_squat', name: 'Split Čučanj', sets: 3, reps: '8 po nozi', targetCount: 8 });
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
    exercises: [ex1, ex2],
    ...overrides,
  };
}

function withMockLocalStorage(fn: (store: Map<string, string>) => void): void {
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
    fn(store);
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
  }
}

describe('Phase 5.1.1 – Fix 1: Integracija exerciseFeedback u TodayState i migracija starog localStorage ključa', () => {
  it('migrira postojeći legacy localStorage zapis u TodayState bez gubitka podataka kada je TodayState prazan ili ne postoji', () => {
    withMockLocalStorage(store => {
      const dateKey = '2026-12-18';
      const legacyKey = getLegacyExerciseFeedbackStorageKey('joza', dateKey);
      const legacyFeedback: Record<string, ExerciseExecutionFeedback> = {
        legs_box_squat: {
          rpe: 8,
          executionQuality: 'solid',
          painRating: 2,
          painEvents: [
            {
              location: 'knee',
              side: 'left',
              intensity: 2.5,
              onset: 'during_exercise',
              setNumber: 2,
              note: 'Blago zatezanje',
            },
          ],
          updatedAt: '2026-12-18T09:15:00.000Z',
        },
        legs_split_squat: {
          explicitPainFreeConfirmed: true,
          updatedAt: '2026-12-18T09:20:00.000Z',
        },
      };

      // Case A: empty TodayState already saved on disk — MUST NOT overwrite legacy feedback
      const emptyToday: TodayState = {
        dateKey,
        workoutId: 'workout_strength_a_2026-12-18',
        completedExerciseIds: ['legs_box_squat'],
        skippedExerciseIds: [],
        exerciseReps: { legs_box_squat: 30 },
        exerciseFeedback: {},
      };
      store.set('tatafit_joza_today_v1', JSON.stringify(emptyToday));
      store.set(legacyKey, JSON.stringify(legacyFeedback));

      const loaded = loadTodayState(dateKey, 'joza');
      assert.deepEqual(loaded.exerciseFeedback, legacyFeedback);
      assert.deepEqual(loaded.completedExerciseIds, ['legs_box_squat']);
      // Legacy key cleaned up after successful migration into TodayState
      assert.equal(store.has(legacyKey), false);

      // Subsequent reload still reads migrated feedback solely from TodayState
      const reloaded = loadTodayState(dateKey, 'joza');
      assert.deepEqual(reloaded.exerciseFeedback, legacyFeedback);
    });
  });

  it('spaja postojeći TodayState.exerciseFeedback i legacy zapis bez gubitka polja s bilo koje strane', () => {
    withMockLocalStorage(store => {
      const dateKey = '2026-12-18';
      const legacyKey = getLegacyExerciseFeedbackStorageKey('joza', dateKey);

      store.set(
        legacyKey,
        JSON.stringify({
          legs_box_squat: {
            rpe: 7,
            painEvents: [{ location: 'hip', side: 'right', intensity: 3, onset: 'before_exercise' }],
          },
          legs_split_squat: {
            executionQuality: 'clean',
          },
        })
      );
      store.set(
        'tatafit_joza_today_v1',
        JSON.stringify({
          dateKey,
          workoutId: 'workout_strength_a_2026-12-18',
          completedExerciseIds: [],
          skippedExerciseIds: [],
          exerciseReps: {},
          exerciseFeedback: {
            legs_box_squat: {
              executionQuality: 'solid',
              updatedAt: '2026-12-18T10:00:00.000Z',
            },
          },
        })
      );

      const loaded = loadTodayState(dateKey, 'joza');
      assert.equal(loaded.exerciseFeedback?.legs_box_squat?.rpe, 7);
      assert.equal(loaded.exerciseFeedback?.legs_box_squat?.executionQuality, 'solid');
      assert.equal(loaded.exerciseFeedback?.legs_box_squat?.painEvents?.length, 1);
      assert.equal(loaded.exerciseFeedback?.legs_box_squat?.updatedAt, '2026-12-18T10:00:00.000Z');
      assert.equal(loaded.exerciseFeedback?.legs_split_squat?.executionQuality, 'clean');
      assert.equal(store.has(legacyKey), false);
    });
  });

  it('applyExerciseFeedbackToTodayState čuva sva polja feedbacka, briše prazan unos i pravilno čisti pri promjeni datuma ili treninga', () => {
    withMockLocalStorage(() => {
      const dateKey = '2026-12-18';
      const workoutA = makeSampleWorkout();
      const workoutB = makeSampleWorkout({ id: 'workout_strength_b_2026-12-18', type: 'strength_b' });

      const initial: TodayState = {
        dateKey,
        workoutId: workoutA.id,
        completedExerciseIds: [],
        skippedExerciseIds: [],
        exerciseReps: {},
        exerciseFeedback: {},
      };

      const fullFeedback: ExerciseExecutionFeedback = {
        rpe: 7.5,
        executionQuality: 'clean',
        painRating: 2,
        painEvents: [
          {
            location: 'lower_back_lumbar',
            side: 'midline',
            intensity: 2,
            onset: 'during_exercise',
            setNumber: 1,
            note: 'Lagani pritisak',
            updatedAt: '2026-12-18T11:00:00.000Z',
          },
        ],
        explicitPainFreeConfirmed: true,
        updatedAt: '2026-12-18T11:00:00.000Z',
      };

      const updated = applyExerciseFeedbackToTodayState(initial, 'legs_box_squat', fullFeedback);
      assert.deepEqual(updated.exerciseFeedback?.legs_box_squat, fullFeedback);

      saveTodayState(updated, 'joza');
      const reloaded = loadTodayState(dateKey, 'joza');
      assert.deepEqual(reloaded.exerciseFeedback?.legs_box_squat, fullFeedback);

      // Cloud payload strips inline maps from root todayState and stores all feedback fields in normalized subcollections
      const cloudPayload = sanitizeTodayStateForFirestore(reloaded);
      assert.equal('exerciseFeedback' in cloudPayload, false);
      const bundle = buildNormalizedTodayStateBundle(reloaded, 'uid_test_user');
      const reassembled = reassembleTodayStateFromSubcollections(cloudPayload as Partial<TodayState>, {
        sets: bundle.sets.map(s => s.data as unknown as Record<string, unknown>),
        feedback: bundle.feedback.map(f => f.data as unknown as Record<string, unknown>),
        painEvents: bundle.painEvents.map(p => p.data as unknown as Record<string, unknown>),
      });
      assert.deepEqual(reassembled?.exerciseFeedback?.legs_box_squat, fullFeedback);

      // Clearing feedback removes the entry cleanly
      const cleared = applyExerciseFeedbackToTodayState(reloaded, 'legs_box_squat', {});
      assert.equal(cleared.exerciseFeedback?.legs_box_squat, undefined);

      // Switching workout resets exerciseFeedback cleanly
      const switched = scopeTodayStateToWorkout(reloaded, workoutB, 'standard', false);
      assert.deepEqual(switched.scopedState.exerciseFeedback, {});

      // Changing date loads clean TodayState without previous day's feedback
      const nextDay = loadTodayState('2026-12-19', 'joza');
      assert.deepEqual(nextDay.exerciseFeedback, {});
    });
  });

  it('App.tsx više ne koristi odvojeni localStorage helper za exerciseFeedback', () => {
    const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    assert.equal(appSource.includes('loadLocalExerciseFeedback'), false);
    assert.equal(appSource.includes('saveLocalExerciseFeedback'), false);
    assert.equal(appSource.includes('getExerciseFeedbackStorageKey'), false);
    assert.equal(appSource.includes('todayState.exerciseFeedback'), true);
    assert.equal(appSource.includes('applyExerciseFeedbackToTodayState'), true);
  });
});

describe('Phase 5.1.1 – Fix 2: Projekcija boli prema vremenu nastanka (onset)', () => {
  it('1) bol prije vježbe (before_exercise), bez boli tijekom vježbe -> vraća undefined i čuva izvorni 0–10 zapis', () => {
    const beforeOnly: ExercisePainEvent[] = [
      {
        location: 'lower_back_lumbar',
        side: 'midline',
        intensity: 5.5,
        onset: 'before_exercise',
        note: 'Ukočenost od jučer ujutro',
      },
    ];

    assert.equal(projectPainEventsToLegacyPainRating(beforeOnly), undefined);
    assert.equal(projectPainEventsToLegacyPainRating(beforeOnly, false), undefined);

    // End-to-end via buildReliableWorkoutLog: raw before_exercise preserved, legacy painRating NOT invented
    const workout = makeSampleWorkout();
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: {
        dateKey: workout.dateKey,
        workoutId: workout.id,
        completedExerciseIds: ['legs_box_squat'],
        skippedExerciseIds: [],
        exerciseReps: {},
        exerciseFeedback: {
          legs_box_squat: { painEvents: beforeOnly },
        },
      },
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 30,
    });

    const row = log.performedExercises!.find(r => r.exerciseId === 'legs_box_squat')!;
    assert.deepEqual(row.painEvents, beforeOnly);
    assert.equal(row.painRating, undefined);
    assert.equal(row.painRatingSource, undefined);
  });

  it('2) bol prije vježbe I bol tijekom vježbe -> projicira isključivo iz during_exercise bez napuhavanja baseline boli', () => {
    const mixedEvents: ExercisePainEvent[] = [
      {
        location: 'lower_back_lumbar',
        side: 'midline',
        intensity: 7.5, // would project to 5 if mistakenly included
        onset: 'before_exercise',
      },
      {
        location: 'knee',
        side: 'left',
        intensity: 2.5, // projects to 2
        onset: 'during_exercise',
        setNumber: 2,
      },
    ];

    assert.equal(projectPainEventsToLegacyPainRating(mixedEvents), 2);

    const workout = makeSampleWorkout();
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: {
        dateKey: workout.dateKey,
        workoutId: workout.id,
        completedExerciseIds: ['legs_box_squat'],
        skippedExerciseIds: [],
        exerciseReps: {},
        exerciseFeedback: {
          legs_box_squat: { painEvents: mixedEvents },
        },
      },
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 30,
    });

    const row = log.performedExercises!.find(r => r.exerciseId === 'legs_box_squat')!;
    // Both raw 0–10 events preserved losslessly
    assert.deepEqual(row.painEvents, mixedEvents);
    // Projected strictly from during_exercise (2.5 -> 2), NOT inflated by before_exercise (7.5 -> 5)
    assert.equal(row.painRating, 2);
    assert.equal(row.painRatingSource, 'projected_from_pain_events');
  });

  it('3) bol samo tijekom vježbe (during_exercise) -> projicira ispravno', () => {
    const duringOnly: ExercisePainEvent[] = [
      { location: 'hip', side: 'right', intensity: 4.5, onset: 'during_exercise', setNumber: 3 },
    ];
    assert.equal(projectPainEventsToLegacyPainRating(duringOnly), 3);
  });

  it('4) bol samo nakon vježbe (after_exercise) -> projicira ispravno', () => {
    const afterOnly: ExercisePainEvent[] = [
      { location: 'hamstring', side: 'left', intensity: 6.5, onset: 'after_exercise' },
    ];
    assert.equal(projectPainEventsToLegacyPainRating(afterOnly), 4);
  });

  it('5) bez zapisa o boli -> vraća undefined', () => {
    assert.equal(projectPainEventsToLegacyPainRating(undefined), undefined);
    assert.equal(projectPainEventsToLegacyPainRating([]), undefined);
    assert.equal(projectPainEventsToLegacyPainRating([], false), undefined);
  });

  it('6) eksplicitna potvrda 0/10 -> vraća 1 (uključujući uz baseline before_exercise zapis i kroz multi-device merge)', () => {
    assert.equal(projectPainEventsToLegacyPainRating([], true), 1);
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'knee', side: 'right', intensity: 0, onset: 'during_exercise' },
      ]),
      1
    );
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'knee', side: 'right', intensity: 0, onset: 'after_exercise' },
      ]),
      1
    );

    // Baseline before_exercise pain + explicit 0/10 during/after confirmation still projects to 1
    const baselineEvent: ExercisePainEvent = {
      location: 'lower_back_lumbar',
      side: 'midline',
      intensity: 4,
      onset: 'before_exercise',
    };
    assert.equal(projectPainEventsToLegacyPainRating([baselineEvent], true), 1);
    assert.equal(
      projectPainEventsToLegacyPainRating([
        baselineEvent,
        { location: 'lower_back_lumbar', side: 'midline', intensity: 0, onset: 'during_exercise' },
      ]),
      1
    );

    // Multi-device merge preserves explicitPainFreeConfirmed alongside baseline before_exercise event
    const merged = mergeTodayStatesSafely(
      {
        dateKey: '2026-12-18',
        workoutId: 'workout_strength_a_2026-12-18',
        completedExerciseIds: [],
        skippedExerciseIds: [],
        exerciseReps: {},
        exerciseFeedback: {
          legs_box_squat: {
            painEvents: [baselineEvent],
            updatedAt: '2026-12-18T09:00:00.000Z',
          },
        },
      },
      {
        dateKey: '2026-12-18',
        workoutId: 'workout_strength_a_2026-12-18',
        completedExerciseIds: ['legs_box_squat'],
        skippedExerciseIds: [],
        exerciseReps: {},
        exerciseFeedback: {
          legs_box_squat: {
            explicitPainFreeConfirmed: true,
            updatedAt: '2026-12-18T09:10:00.000Z',
          },
        },
      },
      '2026-12-18',
      false
    );
    assert.equal(merged.exerciseFeedback?.legs_box_squat?.explicitPainFreeConfirmed, true);
    assert.deepEqual(merged.exerciseFeedback?.legs_box_squat?.painEvents, [baselineEvent]);
  });
});

describe('Phase 5.1.1 – Fix 3: Ojačana Firestore validacija (Architecture 3B) i paritet sa sanitizerima', () => {
  it('firestore.rules sadrži O(1) validatore za normalizirane subcollections uz očuvanu kompatibilnost i bez map.keys() indeksiranja', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

    // Architecture 3B O(1) subcollection validator functions present (no map.keys() indexing)
    assert.equal(rules.includes('function isValidPerformedSetLoad(load)'), true);
    assert.equal(rules.includes('function isValidBodyLocation(loc)'), true);
    assert.equal(rules.includes('function isValidSetMetricFields(data)'), true);
    assert.equal(rules.includes('function isValidPainEventFields(data)'), true);
    assert.equal(rules.includes('function isValidTodaySetDoc(data)'), true);
    assert.equal(rules.includes('function isValidTodayFeedbackDoc(data)'), true);
    assert.equal(rules.includes('function isValidTodayPainEventDoc(data)'), true);
    assert.equal(rules.includes('function isValidWorkoutPerformedExerciseDoc(data, logId)'), true);
    assert.equal(rules.includes('function isValidWorkoutSetDoc(data, logId)'), true);
    assert.equal(rules.includes('function isValidWorkoutPainEventDoc(data, logId)'), true);
    assert.equal(rules.includes('function isValidCanonicalWorkoutId(wid)'), true);
    assert.equal(rules.includes('function isValidSessionIdentity(data)'), true);

    // No positional indexing of map.keys() anywhere in firestore.rules
    assert.equal(rules.includes('keys['), false);
    assert.equal(rules.includes('isValidExerciseSetsEntries'), false);
    assert.equal(rules.includes('isValidExerciseFeedbackEntries'), false);

    // All 6 normalized subcollection match blocks exist
    assert.equal(rules.includes('match /todaySets/{docId}'), true);
    assert.equal(rules.includes('match /todayExerciseFeedback/{docId}'), true);
    assert.equal(rules.includes('match /todayPainEvents/{docId}'), true);
    assert.equal(rules.includes('match /performedExercises/{docId}'), true);
    assert.equal(rules.includes('match /sets/{docId}'), true);
    assert.equal(rules.includes('match /painEvents/{docId}'), true);

    // Every allowlisted enum value in sanitizer is mirrored in firestore.rules
    for (const loc of ALLOWED_BODY_LOCATIONS) {
      assert.equal(rules.includes(`'${loc}'`), true, `Missing BodyLocationId in firestore.rules: ${loc}`);
    }
    for (const side of ALLOWED_BODY_SIDES) {
      assert.equal(rules.includes(`'${side}'`), true, `Missing BodySide in firestore.rules: ${side}`);
    }
    for (const onset of ALLOWED_PAIN_ONSETS) {
      assert.equal(rules.includes(`'${onset}'`), true, `Missing PainOnset in firestore.rules: ${onset}`);
    }
    for (const status of ALLOWED_SET_STATUSES) {
      assert.equal(rules.includes(`'${status}'`), true, `Missing SetStatus in firestore.rules: ${status}`);
    }
    for (const loadType of ALLOWED_LOAD_TYPES) {
      assert.equal(rules.includes(`'${loadType}'`), true, `Missing LoadType in firestore.rules: ${loadType}`);
    }

    // Critical structural limits enforced in O(1) rules
    assert.equal(rules.includes('data.setNumber >= 1 && data.setNumber <= 30'), true);
    assert.equal(rules.includes('data.eventIndex >= 0 && data.eventIndex <= 19'), true);
    assert.equal(rules.includes('data.orderIndex >= 0 && data.orderIndex <= 29'), true);
    assert.equal(rules.includes('data.intensity >= 0 && data.intensity <= 10'), true);
  });

  it('sanitizeri osiguravaju 100% paritet s Firestore ograničenjima (granice serija, boli, rasponi i stari dokumenti)', () => {
    // > 30 sets truncated to max 30
    const rawSets: PerformedSetRecord[] = Array.from({ length: 35 }, (_, i) => ({
      setNumber: i + 1,
      status: 'completed',
      reps: 10,
      rir: 2,
    }));
    const cleanSets = sanitizePerformedSetRecords(rawSets)!;
    assert.equal(cleanSets.length, 30);
    assert.equal(cleanSets[0].setNumber, 1);
    assert.equal(cleanSets[29].setNumber, 30);

    // > 20 pain events truncated to max 20
    const rawPain: ExercisePainEvent[] = Array.from({ length: 25 }, (_, i) => ({
      location: 'hip',
      side: 'right',
      intensity: i % 11,
      onset: 'during_exercise',
      setNumber: (i % 5) + 1,
    }));
    const cleanPain = sanitizeExercisePainEvents(rawPain)!;
    assert.equal(cleanPain.length, 20);

    // > 60 map keys truncated to max 60
    const oversizedSetsMap: Record<string, PerformedSetRecord[]> = {};
    const oversizedFeedbackMap: Record<string, ExerciseExecutionFeedback> = {};
    for (let i = 0; i < 70; i += 1) {
      oversizedSetsMap[`ex_${i}`] = [{ setNumber: 1, status: 'completed', reps: 5 }];
      oversizedFeedbackMap[`ex_${i}`] = { rpe: 7 };
    }
    assert.equal(Object.keys(sanitizeExerciseSetsMap(oversizedSetsMap)).length, 60);
    assert.equal(Object.keys(sanitizeExerciseFeedbackMap(oversizedFeedbackMap)).length, 60);

    // Legacy TodayState without optional Phase 5.1 fields stays minimal and valid
    const legacyToday: TodayState = {
      dateKey: '2026-12-18',
      completedExerciseIds: ['legs_box_squat'],
      exerciseReps: { legs_box_squat: 10 },
    };
    const firestoreLegacyToday = sanitizeTodayStateForFirestore(legacyToday);
    assert.equal('exerciseSets' in firestoreLegacyToday, false);
    assert.equal('exerciseFeedback' in firestoreLegacyToday, false);
    assert.equal(firestoreLegacyToday.dateKey, '2026-12-18');

    // Sanitized WorkoutLog performedExercises adheres strictly to firestore.rules bounds
    const workout = makeSampleWorkout();
    const log = buildReliableWorkoutLog({
      dateKey: workout.dateKey,
      plannedWorkout: workout,
      activeWorkout: workout,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: {
        dateKey: workout.dateKey,
        workoutId: workout.id,
        completedExerciseIds: ['legs_box_squat'],
        skippedExerciseIds: [],
        exerciseReps: {},
        exerciseSets: { legs_box_squat: cleanSets },
        exerciseFeedback: {
          legs_box_squat: {
            rpe: 8,
            executionQuality: 'solid',
            painEvents: cleanPain,
          },
        },
      },
      difficulty: 'just_right',
      painRating: 2,
      userNotes: '',
      durationMinutes: 35,
    });

    const sanitizedLog = sanitizeWorkoutLogForFirestore(log, 'uid_test_user');
    const performed = sanitizedLog.performedExercises as Array<Record<string, unknown>>;
    assert.equal(Array.isArray(performed), true);
    assert.equal(performed.length <= 30, true);
    const firstRow = performed[0];
    assert.equal((firstRow.sets as unknown[]).length, 30);
    assert.equal((firstRow.painEvents as unknown[]).length, 20);
  });
});
