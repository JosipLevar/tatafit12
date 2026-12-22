import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BodyLocationId,
  BodySide,
  DailyWorkout,
  ExerciseExecutionFeedback,
  ExerciseItem,
  ExercisePainEvent,
  PainOnset,
  PerformedSetRecord,
  WorkoutLog,
} from '../src/types/workout';
import type { TodayState } from '../src/utils/storage';
import {
  addPainEventToFeedback,
  BODY_LOCATION_OPTIONS,
  BODY_SIDE_OPTIONS,
  clearAllPainEventsFromFeedback,
  clearLegacyPainRatingFromFeedback,
  deletePainEventFromFeedback,
  EXPLICIT_PAIN_FREE_CONFIRMATION_LABEL_HR,
  formatPainEventSummaryHr,
  getAvailableSetNumbersForPainLink,
  getBodyLocationLabelHr,
  getBodySideLabelHr,
  getPainOnsetLabelHr,
  hasExerciseInducedPositivePain,
  PAIN_ONSET_OPTIONS,
  setExplicitPainFreeConfirmedInFeedback,
  unlinkDeletedSetsFromFeedback,
  updatePainEventInFeedback,
  validateExercisePainEventInput,
} from '../src/utils/painTracking';
import {
  ALLOWED_BODY_LOCATIONS,
  ALLOWED_BODY_SIDES,
  ALLOWED_PAIN_ONSETS,
  MAX_PAIN_EVENTS_PER_EXERCISE,
  MAX_PAIN_NOTE_LENGTH,
  MAX_SETS_PER_EXERCISE,
  sanitizeExerciseExecutionFeedback,
  sanitizeExercisePainEvent,
  sanitizeExercisePainEvents,
} from '../src/utils/workoutLogSanitizer';
import {
  applyExerciseFeedbackToTodayState,
  applyExerciseSetsToTodayState,
  buildReliableWorkoutLog,
  mergeTodayStatesSafely,
} from '../src/utils/workoutLogging';
import {
  projectPainEventsToLegacyPainRating,
  resolveActiveWorkoutExercises,
  summarizePerformedSets,
} from '../src/utils/workoutExecution';
import { evaluateExerciseProgression } from '../src/utils/exerciseProgression';
import {
  buildNormalizedTodayStateBundle,
  buildNormalizedWorkoutLogBundle,
  reassembleTodayStateFromSubcollections,
  reassembleWorkoutLogFromSubcollections,
} from '../src/utils/normalizedFirestoreCodec';
import {
  createInitialModalTimersState,
  startRestTimer,
  tickModalTimers,
} from '../src/utils/restTimerEngine';
import { ExerciseModal } from '../src/components/ExerciseModal';
import { ExercisePainTracker } from '../src/components/ExercisePainTracker';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SQUAT_EX: ExerciseItem = {
  id: 'legs_box_squat',
  name: 'Box čučanj',
  sets: 3,
  reps: '10',
  restSeconds: 60,
  description: 'Kontrolirani box čučanj.',
  backFriendlyTip: 'Neutralna kralježnica bez trzaja.',
  targetMuscles: ['Kvadriceps', 'Gluteus'],
  laterality: 'bilateral',
};

const SPLIT_SQUAT_EX: ExerciseItem = {
  id: 'legs_split_squat',
  name: 'Split čučanj',
  sets: 3,
  reps: '8 po nozi',
  restSeconds: 60,
  description: 'Unilateralni iskorak u mjestu.',
  backFriendlyTip: 'Kukovi stabilni i uspravan trup.',
  targetMuscles: ['Kvadriceps', 'Gluteus'],
  laterality: 'unilateral',
};

const GLUTE_BRIDGE_REPLACEMENT: ExerciseItem = {
  id: 'legs_glute_bridge',
  name: 'Glute most',
  sets: 3,
  reps: '12',
  restSeconds: 45,
  description: 'Most iz ležećeg položaja.',
  backFriendlyTip: 'Ne hiperekstendirati donja leđa.',
  targetMuscles: ['Gluteus'],
  laterality: 'bilateral',
};

const SAMPLE_WORKOUT: DailyWorkout = {
  id: 'strength_a_test',
  dateKey: '2026-12-19',
  title: 'Snaga A (test)',
  type: 'strength_a',
  typeLabel: 'Snaga A',
  tagline: 'Testni trening',
  durationMin: 25,
  intensity: 'Umjeren',
  level: 1,
  isSplitFriendly: true,
  isMandatoryBackRoutine: false,
  description: 'Testni trening snage.',
  dadTip: 'Kratko i fokusirano.',
  exercises: [SQUAT_EX, SPLIT_SQUAT_EX],
};

function makeEmptyTodayState(dateKey = '2026-12-19'): TodayState {
  return {
    dateKey,
    workoutId: SAMPLE_WORKOUT.id,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    warmupCompleted: true,
  };
}

function makeCompletedLogWithPain(
  dateKey: string,
  opts: {
    painEvents?: ExercisePainEvent[];
    explicitPainFreeConfirmed?: boolean;
    rpe?: number;
    executionQuality?: 'clean' | 'solid' | 'compromised';
  }
): WorkoutLog {
  const ts = makeEmptyTodayState(dateKey);
  ts.completedExerciseIds = [SQUAT_EX.id];
  ts.exerciseSets = {
    [SQUAT_EX.id]: [
      { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
      { setNumber: 2, status: 'completed', reps: 10, rir: 2 },
      { setNumber: 3, status: 'completed', reps: 10, rir: 2 },
    ],
  };
  ts.exerciseFeedback = {
    [SQUAT_EX.id]: {
      rpe: opts.rpe ?? 7,
      executionQuality: opts.executionQuality ?? 'clean',
      ...(opts.painEvents ? { painEvents: opts.painEvents } : {}),
      ...(opts.explicitPainFreeConfirmed ? { explicitPainFreeConfirmed: true } : {}),
      updatedAt: `${dateKey}T10:00:00.000Z`,
    },
  };
  return buildReliableWorkoutLog({
    dateKey,
    plannedWorkout: SAMPLE_WORKOUT,
    activeWorkout: SAMPLE_WORKOUT,
    modeUsed: 'standard',
    isVolumeReduced: false,
    isRetroactiveDate: false,
    todayState: ts,
    difficulty: 'just_right',
    painRating: 1,
    userNotes: '',
    durationMinutes: 25,
  });
}

// ===========================================================================
// A. Unos, uređivanje i brisanje događaja boli (1–10)
// ===========================================================================

describe('Phase 5.5A – Unos, uređivanje, brisanje i validacija događaja boli', () => {
  it('1. Unos valjanog ExercisePainEvent sprema se u TodayState.exerciseFeedback[exerciseId].painEvents', () => {
    const res = addPainEventToFeedback(undefined, {
      location: 'lower_back_lumbar',
      side: 'midline',
      intensity: 4,
      onset: 'during_exercise',
      note: 'Blago zatezanje na dnu pokreta',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const nextState = applyExerciseFeedbackToTodayState(
      makeEmptyTodayState(),
      SQUAT_EX.id,
      res.feedback,
      '2026-12-19T10:00:00.000Z'
    );
    const saved = nextState.exerciseFeedback?.[SQUAT_EX.id]?.painEvents;
    assert.ok(saved);
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0], {
      location: 'lower_back_lumbar',
      side: 'midline',
      intensity: 4,
      onset: 'during_exercise',
      note: 'Blago zatezanje na dnu pokreta',
      updatedAt: '2026-12-19T10:00:00.000Z',
    });
  });

  it('assigns a fresh mutation timestamp to a new pain event instead of inheriting stale feedback.updatedAt', () => {
    const oldAt = '2026-12-19T10:00:00.000Z';
    const newAt = '2026-12-19T11:00:00.000Z';
    const previousFeedback: ExerciseExecutionFeedback = {
      rpe: 6,
      updatedAt: oldAt,
      painEvents: [{
        location: 'knee',
        side: 'left',
        intensity: 3,
        onset: 'before_exercise',
        updatedAt: oldAt,
      }],
    };
    const nextEntry: ExerciseExecutionFeedback = {
      ...previousFeedback,
      painEvents: [
        ...(previousFeedback.painEvents || []),
        {
          location: 'ankle_foot',
          side: 'right',
          intensity: 5,
          onset: 'during_exercise',
        },
      ],
    };

    const nextState = applyExerciseFeedbackToTodayState(
      {
        ...makeEmptyTodayState(),
        exerciseFeedback: { [SQUAT_EX.id]: previousFeedback },
      },
      SQUAT_EX.id,
      nextEntry,
      newAt
    );
    const saved = nextState.exerciseFeedback?.[SQUAT_EX.id]?.painEvents || [];
    assert.equal(saved.length, 2);
    assert.equal(saved[0].updatedAt, oldAt);
    assert.equal(saved[1].updatedAt, newAt);
    assert.equal(nextState.exerciseFeedback?.[SQUAT_EX.id]?.updatedAt, newAt);
  });

  it('2. Omogućava unos više događaja boli za istu vježbu (npr. before + during ili više lokacija)', () => {
    const r1 = addPainEventToFeedback(undefined, {
      location: 'si_joint_pelvis',
      side: 'left',
      intensity: 3,
      onset: 'before_exercise',
    });
    assert.equal(r1.ok, true);
    if (!r1.ok) return;

    const r2 = addPainEventToFeedback(r1.feedback, {
      location: 'knee',
      side: 'right',
      intensity: 5,
      onset: 'during_exercise',
      setNumber: 2,
    });
    assert.equal(r2.ok, true);
    if (!r2.ok) return;

    assert.equal(r2.feedback.painEvents?.length, 2);
    assert.equal(r2.feedback.painEvents?.[0].onset, 'before_exercise');
    assert.equal(r2.feedback.painEvents?.[1].onset, 'during_exercise');
    assert.equal(r2.feedback.painEvents?.[1].location, 'knee');
  });

  it('3. Uređivanje postojećeg događaja boli ažurira ga na istom indeksu bez dupliciranja', () => {
    const initial: ExerciseExecutionFeedback = {
      rpe: 7,
      executionQuality: 'solid',
      painEvents: [
        { location: 'hip', side: 'left', intensity: 3, onset: 'before_exercise' },
        { location: 'knee', side: 'right', intensity: 4, onset: 'during_exercise', setNumber: 2 },
      ],
    };

    const edited = updatePainEventInFeedback(initial, 1, {
      location: 'knee',
      side: 'right',
      intensity: 6,
      onset: 'after_exercise',
      note: 'Pojačano nakon serije',
    });
    assert.equal(edited.ok, true);
    if (!edited.ok) return;

    assert.equal(edited.feedback.painEvents?.length, 2);
    assert.deepEqual(edited.feedback.painEvents?.[0], initial.painEvents?.[0]);
    assert.deepEqual(edited.feedback.painEvents?.[1], {
      location: 'knee',
      side: 'right',
      intensity: 6,
      onset: 'after_exercise',
      note: 'Pojačano nakon serije',
    });
    assert.equal(edited.feedback.rpe, 7);
    assert.equal(edited.feedback.executionQuality, 'solid');
  });

  it('4. Brisanje jednog događaja boli čuva ostale događaje te rpe i executionQuality', () => {
    const initial: ExerciseExecutionFeedback = {
      rpe: 8,
      executionQuality: 'clean',
      painEvents: [
        { location: 'hip', side: 'left', intensity: 3, onset: 'before_exercise' },
        { location: 'knee', side: 'right', intensity: 4, onset: 'during_exercise' },
      ],
    };

    const afterDelete = deletePainEventFromFeedback(initial, 0);
    assert.equal(afterDelete.painEvents?.length, 1);
    assert.equal(afterDelete.painEvents?.[0].location, 'knee');
    assert.equal(afterDelete.rpe, 8);
    assert.equal(afterDelete.executionQuality, 'clean');
    assert.equal(afterDelete.explicitPainFreeConfirmed, undefined);
  });

  it('5. Brisanje svih događaja boli uklanja painEvents bez automatskog explicitPainFreeConfirmed: true', () => {
    const initial: ExerciseExecutionFeedback = {
      rpe: 7,
      executionQuality: 'solid',
      painEvents: [
        { location: 'hip', side: 'left', intensity: 3, onset: 'during_exercise' },
        { location: 'knee', side: 'right', intensity: 4, onset: 'after_exercise' },
      ],
    };

    const cleared = clearAllPainEventsFromFeedback(initial);
    assert.equal(cleared.painEvents, undefined);
    assert.equal(cleared.explicitPainFreeConfirmed, undefined);
    assert.equal(cleared.rpe, 7);
    assert.equal(cleared.executionQuality, 'solid');
  });

  it('6. Odbija nevaljane vrijednosti za location, side, onset i intensity', () => {
    const badInputs = [
      { location: 'invalid_part', side: 'left', intensity: 4, onset: 'during_exercise' },
      { location: 'hip', side: 'center', intensity: 4, onset: 'during_exercise' },
      { location: 'hip', side: 'left', intensity: 4, onset: 'later_today' },
      { location: 'hip', side: 'left', intensity: 0, onset: 'during_exercise' }, // UI requires 1..10 unless allowZeroIntensity
      { location: 'hip', side: 'left', intensity: -1, onset: 'during_exercise' },
      { location: 'hip', side: 'left', intensity: 10.5, onset: 'during_exercise' },
      { location: 'hip', side: 'left', intensity: Number.NaN, onset: 'during_exercise' },
      { location: undefined, side: 'left', intensity: 4, onset: 'during_exercise' },
      { location: 'hip', side: undefined, intensity: 4, onset: 'during_exercise' },
      { location: 'hip', side: 'left', intensity: undefined, onset: 'during_exercise' },
      { location: 'hip', side: 'left', intensity: 4, onset: undefined },
    ];

    for (const bad of badInputs) {
      const res = validateExercisePainEventInput(bad);
      assert.equal(res.ok, false, `Expected rejection for ${JSON.stringify(bad)}`);
    }
  });

  it('7. Provodi ograničenje na maksimalno 20 događaja boli po vježbi', () => {
    assert.equal(MAX_PAIN_EVENTS_PER_EXERCISE, 20);
    let fb: ExerciseExecutionFeedback | undefined;
    for (let i = 0; i < MAX_PAIN_EVENTS_PER_EXERCISE; i++) {
      const r = addPainEventToFeedback(fb, {
        location: 'hip',
        side: 'right',
        intensity: 2,
        onset: 'before_exercise',
      });
      assert.equal(r.ok, true);
      if (r.ok) fb = r.feedback;
    }
    assert.equal(fb?.painEvents?.length, 20);

    const overflow = addPainEventToFeedback(fb, {
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
    });
    assert.equal(overflow.ok, false);

    // Sanitizer also enforces max 20
    const raw25 = Array.from({ length: 25 }, () => ({
      location: 'hip',
      side: 'right',
      intensity: 2,
      onset: 'before_exercise',
    }));
    assert.equal(sanitizeExercisePainEvents(raw25)?.length, 20);
  });

  it('8. Provodi ograničenje napomene na 200 znakova i čisti prazne/whitespace napomene', () => {
    assert.equal(MAX_PAIN_NOTE_LENGTH, 200);

    const exact200 = 'a'.repeat(200);
    const okRes = validateExercisePainEventInput({
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
      note: `  ${exact200}  `,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.event.note?.length, 200);
    }

    const tooLong = validateExercisePainEventInput({
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
      note: 'a'.repeat(201),
    });
    assert.equal(tooLong.ok, false);

    const whitespaceOnly = validateExercisePainEventInput({
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
      note: '    ',
    });
    assert.equal(whitespaceOnly.ok, true);
    if (whitespaceOnly.ok) {
      assert.equal(whitespaceOnly.event.note, undefined);
    }
  });

  it('9. Svih 15 BodyLocationId lokacija, 4 BodySide strane i 3 PainOnset vrijednosti imaju hrvatske labele i prolaze validaciju', () => {
    assert.equal(BODY_LOCATION_OPTIONS.length, 15);
    assert.equal(ALLOWED_BODY_LOCATIONS.size, 15);
    for (const opt of BODY_LOCATION_OPTIONS) {
      assert.ok(ALLOWED_BODY_LOCATIONS.has(opt.value));
      assert.ok(getBodyLocationLabelHr(opt.value).length > 0);
      const v = validateExercisePainEventInput({
        location: opt.value,
        side: 'left',
        intensity: 3,
        onset: 'during_exercise',
      });
      assert.equal(v.ok, true);
    }

    assert.equal(BODY_SIDE_OPTIONS.length, 4);
    assert.equal(ALLOWED_BODY_SIDES.size, 4);
    for (const opt of BODY_SIDE_OPTIONS) {
      assert.ok(ALLOWED_BODY_SIDES.has(opt.value));
      assert.ok(getBodySideLabelHr(opt.value).length > 0);
    }

    assert.equal(PAIN_ONSET_OPTIONS.length, 3);
    assert.equal(ALLOWED_PAIN_ONSETS.size, 3);
    for (const opt of PAIN_ONSET_OPTIONS) {
      assert.ok(ALLOWED_PAIN_ONSETS.has(opt.value));
      assert.ok(getPainOnsetLabelHr(opt.value).length > 0);
    }
  });

  it('10. Odbija neispravne vrijednosti setNumber (<=0, >30, decimal, NaN)', () => {
    assert.equal(MAX_SETS_PER_EXERCISE, 30);
    const badSetNumbers = [0, -1, 31, 50, 2.5, Number.NaN];
    for (const sn of badSetNumbers) {
      const res = validateExercisePainEventInput({
        location: 'knee',
        side: 'left',
        intensity: 4,
        onset: 'during_exercise',
        setNumber: sn,
      });
      assert.equal(res.ok, false, `Expected validator rejection for setNumber=${sn}`);

      const sanitized = sanitizeExercisePainEvent({
        location: 'knee',
        side: 'left',
        intensity: 4,
        onset: 'during_exercise',
        setNumber: sn,
      });
      assert.ok(sanitized);
      assert.equal(sanitized.setNumber, undefined, `Sanitizer must drop invalid setNumber=${sn}`);
    }

    const ok30 = validateExercisePainEventInput({
      location: 'knee',
      side: 'left',
      intensity: 4,
      onset: 'during_exercise',
      setNumber: 30,
    });
    assert.equal(ok30.ok, true);
    if (ok30.ok) assert.equal(ok30.event.setNumber, 30);
  });
});

// ===========================================================================
// B. Razlikovanje onseta (before_exercise, during_exercise, after_exercise) (11–17)
// ===========================================================================

describe('Phase 5.5B – Razlikovanje onseta i zaštita progresije od before_exercise boli', () => {
  it('11. before_exercise bol (čak i 8/10) NE projicira se u legacy painRating', () => {
    const events: ExercisePainEvent[] = [
      { location: 'lower_back_lumbar', side: 'midline', intensity: 8, onset: 'before_exercise' },
    ];
    assert.equal(projectPainEventsToLegacyPainRating(events, undefined), undefined);
    assert.equal(hasExerciseInducedPositivePain(events), false);
  });

  it('12. before_exercise bol NE blokira i ne smanjuje progresiju vježbe', () => {
    const baselineBeforePain: ExercisePainEvent[] = [
      { location: 'si_joint_pelvis', side: 'left', intensity: 7, onset: 'before_exercise' },
    ];
    const logs = [
      makeCompletedLogWithPain('2026-12-10', {
        painEvents: baselineBeforePain,
        explicitPainFreeConfirmed: true,
        rpe: 6,
      }),
      makeCompletedLogWithPain('2026-12-14', {
        painEvents: baselineBeforePain,
        explicitPainFreeConfirmed: true,
        rpe: 6,
      }),
      makeCompletedLogWithPain('2026-12-18', {
        painEvents: baselineBeforePain,
        explicitPainFreeConfirmed: true,
        rpe: 6,
      }),
    ];

    const progWithBeforeOnly = evaluateExerciseProgression(SQUAT_EX.id, logs);
    assert.equal(progWithBeforeOnly.action, 'small_progression');
    assert.equal(progWithBeforeOnly.lastPainRating, 1);

    // Also verify when explicitPainFreeConfirmed is NOT set alongside before_exercise:
    // lastPainRating must be null and action MUST NOT be hold_or_regress.
    const logsUnconfirmed = [
      makeCompletedLogWithPain('2026-12-10', { painEvents: baselineBeforePain, rpe: 7 }),
      makeCompletedLogWithPain('2026-12-14', { painEvents: baselineBeforePain, rpe: 7 }),
    ];
    const progUnconfirmed = evaluateExerciseProgression(SQUAT_EX.id, logsUnconfirmed);
    assert.notEqual(progUnconfirmed.action, 'hold_or_regress');
    assert.equal(progUnconfirmed.lastPainRating, null);
  });

  it('13. during_exercise bol ispravno se projicira u legacy painRating (1–5) i utječe na progresiju', () => {
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'knee', side: 'left', intensity: 2, onset: 'during_exercise' },
      ]),
      2
    );
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'knee', side: 'left', intensity: 5, onset: 'during_exercise' },
      ]),
      3
    );
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'knee', side: 'left', intensity: 7, onset: 'during_exercise' },
      ]),
      4
    );
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'knee', side: 'left', intensity: 9, onset: 'during_exercise' },
      ]),
      5
    );

    const logWithDuringPain = makeCompletedLogWithPain('2026-12-18', {
      painEvents: [{ location: 'knee', side: 'left', intensity: 6, onset: 'during_exercise' }],
    });
    const prog = evaluateExerciseProgression(SQUAT_EX.id, [logWithDuringPain]);
    assert.equal(prog.action, 'hold_or_regress');
    assert.equal(prog.lastPainRating, 4);
  });

  it('14. after_exercise bol ispravno se projicira u legacy painRating (1–5) i utječe na progresiju', () => {
    assert.equal(
      projectPainEventsToLegacyPainRating([
        { location: 'hip', side: 'right', intensity: 6, onset: 'after_exercise' },
      ]),
      4
    );

    const logWithAfterPain = makeCompletedLogWithPain('2026-12-18', {
      painEvents: [{ location: 'hip', side: 'right', intensity: 6, onset: 'after_exercise' }],
    });
    const prog = evaluateExerciseProgression(SQUAT_EX.id, [logWithAfterPain]);
    assert.equal(prog.action, 'hold_or_regress');
    assert.equal(prog.lastPainRating, 4);
  });

  it('15. Jaki before_exercise (8/10) + blagi during_exercise (2/10) projicira isključivo iz during_exercise (2, ne 5)', () => {
    const events: ExercisePainEvent[] = [
      { location: 'lower_back_lumbar', side: 'midline', intensity: 8, onset: 'before_exercise' },
      { location: 'knee', side: 'left', intensity: 2, onset: 'during_exercise' },
    ];
    assert.equal(projectPainEventsToLegacyPainRating(events), 2);
  });

  it('16. Više during_exercise i after_exercise događaja uzima maksimum njihovog intenziteta i ignorira before_exercise', () => {
    const events: ExercisePainEvent[] = [
      { location: 'neck_cervical', side: 'midline', intensity: 9, onset: 'before_exercise' },
      { location: 'knee', side: 'left', intensity: 2, onset: 'during_exercise' },
      { location: 'hip', side: 'right', intensity: 5, onset: 'after_exercise' },
    ];
    // Max of (2, 5) = 5 -> legacy 3 (ignoring before_exercise 9)
    assert.equal(projectPainEventsToLegacyPainRating(events), 3);
  });

  it('17. Sva tri onseta čuvaju se izvorno bez gubitka preciznosti (0–10) u WorkoutLog.performedExercises[].painEvents', () => {
    const events: ExercisePainEvent[] = [
      { location: 'si_joint_pelvis', side: 'left', intensity: 4, onset: 'before_exercise' },
      { location: 'knee', side: 'right', intensity: 3, onset: 'during_exercise', setNumber: 2 },
      { location: 'hamstring', side: 'bilateral', intensity: 5, onset: 'after_exercise', note: 'Blagi umor' },
    ];
    const log = makeCompletedLogWithPain('2026-12-19', { painEvents: events });
    const row = log.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    assert.ok(row);
    assert.deepEqual(row.painEvents, events);
    assert.equal(row.painRating, 3);
    assert.equal(row.painRatingSource, 'projected_from_pain_events');
  });
});

// ===========================================================================
// C. Eksplicitna potvrda bezbolnog izvođenja (explicitPainFreeConfirmed) (18–24)
// ===========================================================================

describe('Phase 5.5C – Eksplicitna potvrda bezbolnog izvođenja (0/10)', () => {
  it('18. Odsutnost unosa nikad ne postavlja explicitPainFreeConfirmed niti legacy painRating: 1', () => {
    const log = makeCompletedLogWithPain('2026-12-19', {});
    const row = log.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    assert.ok(row);
    assert.equal(row.painEvents, undefined);
    assert.equal(row.painRating, undefined);
    assert.equal(row.painRatingSource, undefined);
  });

  it('19. Uključivanje explicitPainFreeConfirmed: true ne kreira lažni painEvent i projicira painRating: 1', () => {
    const res = setExplicitPainFreeConfirmedInFeedback({ rpe: 7 }, true);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.feedback.explicitPainFreeConfirmed, true);
    assert.equal(res.feedback.painEvents, undefined);
    assert.equal(res.feedback.rpe, 7);

    const log = makeCompletedLogWithPain('2026-12-19', { explicitPainFreeConfirmed: true });
    const row = log.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    assert.ok(row);
    assert.equal(row.painEvents, undefined);
    assert.equal(row.painRating, 1);
    assert.equal(row.painRatingSource, 'projected_from_pain_events');
  });

  it('20. Isključivanje explicitPainFreeConfirmed uklanja potvrdu bez utjecaja na rpe, quality i before_exercise', () => {
    const initial: ExerciseExecutionFeedback = {
      rpe: 6,
      executionQuality: 'clean',
      explicitPainFreeConfirmed: true,
      painEvents: [{ location: 'lower_back_lumbar', side: 'midline', intensity: 3, onset: 'before_exercise' }],
    };

    const res = setExplicitPainFreeConfirmedInFeedback(initial, false);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.feedback.explicitPainFreeConfirmed, undefined);
    assert.equal(res.feedback.rpe, 6);
    assert.equal(res.feedback.executionQuality, 'clean');
    assert.equal(res.feedback.painEvents?.length, 1);
  });

  it('21. Naknadni unos during_exercise događaja s intenzitetom > 0 automatski uklanja explicitPainFreeConfirmed', () => {
    const initial: ExerciseExecutionFeedback = {
      explicitPainFreeConfirmed: true,
      rpe: 7,
    };
    const res = addPainEventToFeedback(initial, {
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.feedback.explicitPainFreeConfirmed, undefined);
    assert.equal(res.feedback.painEvents?.length, 1);
    assert.equal(res.feedback.rpe, 7);
  });

  it('22. Naknadni unos after_exercise događaja s intenzitetom > 0 automatski uklanja explicitPainFreeConfirmed', () => {
    const initial: ExerciseExecutionFeedback = {
      explicitPainFreeConfirmed: true,
    };
    const res = addPainEventToFeedback(initial, {
      location: 'hip',
      side: 'right',
      intensity: 2,
      onset: 'after_exercise',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.feedback.explicitPainFreeConfirmed, undefined);
    assert.equal(res.feedback.painEvents?.length, 1);
  });

  it('23. Naknadni unos before_exercise događaja NE uklanja explicitPainFreeConfirmed', () => {
    const initial: ExerciseExecutionFeedback = {
      explicitPainFreeConfirmed: true,
      rpe: 6,
    };
    const res = addPainEventToFeedback(initial, {
      location: 'si_joint_pelvis',
      side: 'right',
      intensity: 5,
      onset: 'before_exercise',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.feedback.explicitPainFreeConfirmed, true);
    assert.equal(res.feedback.painEvents?.length, 1);
    assert.equal(
      projectPainEventsToLegacyPainRating(
        res.feedback.painEvents,
        res.feedback.explicitPainFreeConfirmed
      ),
      1
    );
  });

  it('24. Uključivanje explicitPainFreeConfirmed: true je odbijeno dok postoji during/after bol intenziteta > 0', () => {
    const initial: ExerciseExecutionFeedback = {
      painEvents: [{ location: 'knee', side: 'left', intensity: 4, onset: 'during_exercise' }],
    };
    const res = setExplicitPainFreeConfirmedInFeedback(initial, true);
    assert.equal(res.ok, false);
  });
});

// ===========================================================================
// D. Povezivanje sa serijama iz Phase 5.3 (25–28)
// ===========================================================================

describe('Phase 5.5D – Povezivanje događaja boli sa serijama iz Phase 5.3', () => {
  it('25. during_exercise događaj može se opcionalno povezati s postojećom serijom ili spremiti bez serije', () => {
    const withSet = addPainEventToFeedback(undefined, {
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
      setNumber: 2,
    });
    assert.equal(withSet.ok, true);
    if (withSet.ok) assert.equal(withSet.feedback.painEvents?.[0].setNumber, 2);

    const withoutSet = addPainEventToFeedback(undefined, {
      location: 'knee',
      side: 'left',
      intensity: 3,
      onset: 'during_exercise',
    });
    assert.equal(withoutSet.ok, true);
    if (withoutSet.ok) assert.equal(withoutSet.feedback.painEvents?.[0].setNumber, undefined);
  });

  it('26. Kada nema spremljenih serija, getAvailableSetNumbersForPainLink vraća prazan niz (ne izmišlja serije)', () => {
    assert.deepEqual(getAvailableSetNumbersForPainLink(undefined), []);
    assert.deepEqual(getAvailableSetNumbersForPainLink([]), []);
    assert.deepEqual(
      getAvailableSetNumbersForPainLink([
        { setNumber: 3, status: 'completed', reps: 8 },
        { setNumber: 1, status: 'completed', reps: 10 },
      ]),
      [1, 3]
    );
  });

  it('27. Uređivanje postojeće serije (promjena ponavljanja/opterećenja/RIR-a) čuva painEvent.setNumber netaknutim', () => {
    const setsBefore: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
      { setNumber: 2, status: 'completed', reps: 8, rir: 1 },
    ];
    let state: TodayState = {
      ...makeEmptyTodayState(),
      exerciseSets: { [SQUAT_EX.id]: setsBefore },
      exerciseFeedback: {
        [SQUAT_EX.id]: {
          painEvents: [
            {
              location: 'knee',
              side: 'left',
              intensity: 4,
              onset: 'during_exercise',
              setNumber: 2,
              note: 'Lagani ubod',
            },
          ],
        },
      },
    };

    const setsEdited: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
      { setNumber: 2, status: 'partial', reps: 6, rir: 0, load: { type: 'weight_kg', valueKg: 12 } },
    ];
    state = applyExerciseSetsToTodayState(state, SQUAT_EX.id, setsEdited);

    const ev = state.exerciseFeedback?.[SQUAT_EX.id]?.painEvents?.[0];
    assert.ok(ev);
    assert.equal(ev.setNumber, 2);
    assert.equal(ev.intensity, 4);
    assert.equal(ev.note, 'Lagani ubod');
  });

  it('28. Brisanje povezane serije NE briše događaj boli i ne mijenja intenzitet/lokaciju, nego uklanja samo nevažeći setNumber', () => {
    const setsBefore: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', reps: 10 },
      { setNumber: 2, status: 'completed', reps: 10 },
      { setNumber: 3, status: 'completed', reps: 8 },
    ];
    const initialFeedback: ExerciseExecutionFeedback = {
      rpe: 8,
      executionQuality: 'solid',
      painEvents: [
        { location: 'knee', side: 'left', intensity: 5, onset: 'during_exercise', setNumber: 2, note: 'Serija 2 bol' },
        { location: 'hip', side: 'right', intensity: 3, onset: 'during_exercise', setNumber: 1 },
      ],
    };
    const state: TodayState = {
      ...makeEmptyTodayState(),
      exerciseSets: { [SQUAT_EX.id]: setsBefore },
      exerciseFeedback: { [SQUAT_EX.id]: initialFeedback },
    };

    // Delete set #2 only
    const afterDelete = applyExerciseSetsToTodayState(state, SQUAT_EX.id, [
      setsBefore[0],
      setsBefore[2],
    ]);

    const updatedFb = afterDelete.exerciseFeedback?.[SQUAT_EX.id];
    assert.ok(updatedFb);
    assert.equal(updatedFb.rpe, 8);
    assert.equal(updatedFb.executionQuality, 'solid');
    assert.equal(updatedFb.painEvents?.length, 2);

    // Event previously linked to deleted set #2 is preserved intact WITHOUT setNumber
    assert.deepEqual(updatedFb.painEvents?.[0], {
      location: 'knee',
      side: 'left',
      intensity: 5,
      onset: 'during_exercise',
      note: 'Serija 2 bol',
    });

    // Event linked to surviving set #1 keeps setNumber: 1
    assert.deepEqual(updatedFb.painEvents?.[1], {
      location: 'hip',
      side: 'right',
      intensity: 3,
      onset: 'during_exercise',
      setNumber: 1,
    });

    // Pure helper direct verification
    const unchanged = unlinkDeletedSetsFromFeedback(initialFeedback, setsBefore, setsBefore);
    assert.equal(unchanged, initialFeedback);
  });
});

// ===========================================================================
// E. Kompatibilnost, završetak treninga, Firestore sync i UI (29–36)
// ===========================================================================

describe('Phase 5.5E – Kompatibilnost, završetak treninga, sync i UI', () => {
  it('29. Legacy WorkoutLog sa starim painRating bez painEvents čita se netaknuto i ne izmišlja ExercisePainEvent', () => {
    const ts = makeEmptyTodayState();
    ts.completedExerciseIds = [SQUAT_EX.id];
    ts.exerciseFeedback = {
      [SQUAT_EX.id]: {
        rpe: 7,
        painRating: 2,
      },
    };
    const log = buildReliableWorkoutLog({
      dateKey: '2026-12-19',
      plannedWorkout: SAMPLE_WORKOUT,
      activeWorkout: SAMPLE_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: ts,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 25,
    });
    const row = log.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    assert.ok(row);
    assert.equal(row.painRating, 2);
    assert.equal(row.painRatingSource, 'explicit_legacy');
    assert.equal(row.painEvents, undefined);
  });

  it('30. clearLegacyPainRatingFromFeedback briše isključivo stari painRating i čuva rpe/executionQuality', () => {
    const fb: ExerciseExecutionFeedback = {
      rpe: 8,
      executionQuality: 'solid',
      painRating: 3,
    };
    const cleaned = clearLegacyPainRatingFromFeedback(fb);
    assert.equal(cleaned.painRating, undefined);
    assert.equal(cleaned.rpe, 8);
    assert.equal(cleaned.executionQuality, 'solid');
  });

  it('31. buildReliableWorkoutLog prenosi painEvents, projicirani painRating i painRatingSource u WorkoutLog', () => {
    const ts = makeEmptyTodayState();
    ts.completedExerciseIds = [SQUAT_EX.id, SPLIT_SQUAT_EX.id];
    ts.exerciseFeedback = {
      [SQUAT_EX.id]: {
        explicitPainFreeConfirmed: true,
        painEvents: [{ location: 'lower_back_lumbar', side: 'midline', intensity: 4, onset: 'before_exercise' }],
      },
      [SPLIT_SQUAT_EX.id]: {
        painEvents: [{ location: 'knee', side: 'left', intensity: 6, onset: 'during_exercise', setNumber: 1 }],
      },
    };
    const log = buildReliableWorkoutLog({
      dateKey: '2026-12-19',
      plannedWorkout: SAMPLE_WORKOUT,
      activeWorkout: SAMPLE_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: ts,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 25,
    });

    const squatRow = log.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    const splitRow = log.performedExercises?.find(p => p.exerciseId === SPLIT_SQUAT_EX.id);
    assert.ok(squatRow && splitRow);
    assert.equal(squatRow.painRating, 1);
    assert.equal(squatRow.painRatingSource, 'projected_from_pain_events');
    assert.equal(squatRow.painEvents?.length, 1);
    assert.equal(splitRow.painRating, 4);
    assert.equal(splitRow.painRatingSource, 'projected_from_pain_events');
    assert.equal(splitRow.painEvents?.[0].setNumber, 1);
  });

  it('32. Preskočena vježba zbog boli (skipped) čuva painEvents u finalnom WorkoutLog', () => {
    const ts = makeEmptyTodayState();
    ts.skippedExerciseIds = [SQUAT_EX.id];
    ts.exerciseFeedback = {
      [SQUAT_EX.id]: {
        painEvents: [
          {
            location: 'knee',
            side: 'right',
            intensity: 7,
            onset: 'during_exercise',
            setNumber: 1,
            note: 'Prekinuo radi boli u koljenu',
          },
        ],
      },
    };
    const log = buildReliableWorkoutLog({
      dateKey: '2026-12-19',
      plannedWorkout: SAMPLE_WORKOUT,
      activeWorkout: SAMPLE_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: ts,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 25,
    });
    const row = log.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    assert.ok(row);
    assert.equal(row.status, 'skipped');
    assert.equal(row.painEvents?.length, 1);
    assert.equal(row.painEvents?.[0].intensity, 7);
    assert.equal(row.painEvents?.[0].note, 'Prekinuo radi boli u koljenu');
  });

  it('33. Zamijenjena vježba (replacement) veže painEvents za aktivni exerciseId i čuva originalExerciseId odvojeno', () => {
    const ts = makeEmptyTodayState();
    ts.exerciseReplacements = { [SQUAT_EX.id]: GLUTE_BRIDGE_REPLACEMENT };
    ts.completedExerciseIds = [GLUTE_BRIDGE_REPLACEMENT.id];
    ts.exerciseFeedback = {
      [GLUTE_BRIDGE_REPLACEMENT.id]: {
        painEvents: [{ location: 'hamstring', side: 'bilateral', intensity: 3, onset: 'after_exercise' }],
      },
    };
    const log = buildReliableWorkoutLog({
      dateKey: '2026-12-19',
      plannedWorkout: SAMPLE_WORKOUT,
      activeWorkout: SAMPLE_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: ts,
      exerciseReplacements: ts.exerciseReplacements,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: '',
      durationMinutes: 25,
    });
    const row = log.performedExercises?.find(p => p.exerciseId === GLUTE_BRIDGE_REPLACEMENT.id);
    assert.ok(row);
    assert.equal(row.wasReplaced, true);
    assert.equal(row.originalExerciseId, SQUAT_EX.id);
    assert.equal(row.painEvents?.length, 1);
    assert.equal(row.painEvents?.[0].location, 'hamstring');
  });

  it('34. Normalized TodayState round-trip i multi-device merge čuvaju painEvents i explicitPainFreeConfirmed', () => {
    const localToday: TodayState = {
      ...makeEmptyTodayState(),
      exerciseFeedback: {
        [SQUAT_EX.id]: {
          rpe: 7,
          explicitPainFreeConfirmed: true,
          painEvents: [{ location: 'si_joint_pelvis', side: 'left', intensity: 3, onset: 'before_exercise', updatedAt: '2026-12-19T10:05:00.000Z' }],
          updatedAt: '2026-12-19T10:05:00.000Z',
        },
      },
    };

    const bundle = buildNormalizedTodayStateBundle(localToday, 'uid_owner');
    assert.equal(bundle.painEvents.length, 1);
    assert.equal(bundle.feedback.length, 1);
    assert.equal(bundle.feedback[0].data.explicitPainFreeConfirmed, true);

    const rootWithoutInline: Partial<TodayState> = {
      ...localToday,
      exerciseSets: undefined,
      exerciseFeedback: undefined,
    };
    const reassembled = reassembleTodayStateFromSubcollections(rootWithoutInline, {
      sets: bundle.sets.map(d => d.data as unknown as Record<string, unknown>),
      feedback: bundle.feedback.map(d => d.data as unknown as Record<string, unknown>),
      painEvents: bundle.painEvents.map(d => d.data as unknown as Record<string, unknown>),
    });
    assert.ok(reassembled);
    assert.equal(reassembled.exerciseFeedback?.[SQUAT_EX.id]?.explicitPainFreeConfirmed, true);
    assert.deepEqual(
      reassembled.exerciseFeedback?.[SQUAT_EX.id]?.painEvents,
      localToday.exerciseFeedback?.[SQUAT_EX.id]?.painEvents
    );

    const remoteToday: TodayState = {
      ...makeEmptyTodayState(),
      exerciseFeedback: {
        [SPLIT_SQUAT_EX.id]: {
          painEvents: [{ location: 'knee', side: 'right', intensity: 4, onset: 'during_exercise', setNumber: 2 }],
          updatedAt: '2026-12-19T10:06:00.000Z',
        },
      },
    };
    const merged = mergeTodayStatesSafely(localToday, remoteToday, '2026-12-19');
    assert.equal(merged.exerciseFeedback?.[SQUAT_EX.id]?.explicitPainFreeConfirmed, true);
    assert.equal(merged.exerciseFeedback?.[SQUAT_EX.id]?.painEvents?.length, 1);
    assert.equal(merged.exerciseFeedback?.[SPLIT_SQUAT_EX.id]?.painEvents?.[0].setNumber, 2);
  });

  it('35. Normalized WorkoutLog round-trip čuva sve painEvents, onset, setNumber, note i painRatingSource', () => {
    const events: ExercisePainEvent[] = [
      { location: 'lower_back_lumbar', side: 'midline', intensity: 4, onset: 'before_exercise' },
      { location: 'knee', side: 'left', intensity: 5, onset: 'during_exercise', setNumber: 3, note: 'Na zadnja 2 ponavljanja' },
      { location: 'calf_achilles', side: 'right', intensity: 2, onset: 'after_exercise' },
    ];
    const log = makeCompletedLogWithPain('2026-12-19', { painEvents: events });
    const bundle = buildNormalizedWorkoutLogBundle(log, 'uid_owner');
    assert.equal(bundle.painEvents.length, 3);

    const reassembled = reassembleWorkoutLogFromSubcollections(
      bundle.parentDoc as Record<string, unknown>,
      {
        performedExercises: bundle.performedExercises.map(d => d.data as unknown as Record<string, unknown>),
        sets: bundle.sets.map(d => d.data as unknown as Record<string, unknown>),
        painEvents: bundle.painEvents.map(d => d.data as unknown as Record<string, unknown>),
      }
    );
    const row = reassembled.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    assert.ok(row);
    assert.deepEqual(row.painEvents, events);
    assert.equal(row.painRating, 3);
    assert.equal(row.painRatingSource, 'projected_from_pain_events');
  });

  it('36. ExerciseModal i ExercisePainTracker renderiraju novi strukturirani UI bez starog 3-gumbnog pickera i s legacy kompatibilnošću', () => {
    const noop = () => {};
    const modalHtml = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: SQUAT_EX,
        isOpen: true,
        onClose: noop,
        isCompleted: false,
        onToggleComplete: noop,
        feedback: {
          rpe: 7,
          painRating: 2,
          painEvents: [
            { location: 'si_joint_pelvis', side: 'left', intensity: 4, onset: 'before_exercise' },
          ],
        },
        onUpdateFeedback: noop,
        sets: [{ setNumber: 1, status: 'completed', reps: 10 }],
        initialPainFormOpen: true,
      })
    );

    // Structured UI elements present
    assert.equal(modalHtml.includes('data-testid="exercise-pain-tracker"'), true);
    assert.equal(modalHtml.includes('data-testid="explicit-pain-free-toggle"'), true);
    assert.equal(modalHtml.includes(EXPLICIT_PAIN_FREE_CONFIRMATION_LABEL_HR), true);
    assert.equal(modalHtml.includes('data-testid="legacy-pain-rating-notice"'), true);
    assert.equal(modalHtml.includes('data-testid="clear-legacy-pain-rating-btn"'), true);
    assert.equal(modalHtml.includes('data-testid="pain-event-form"'), true);
    assert.equal(modalHtml.includes('data-testid="pain-onset-before_exercise"'), true);
    assert.equal(modalHtml.includes('data-testid="pain-onset-during_exercise"'), true);
    assert.equal(modalHtml.includes('data-testid="pain-onset-after_exercise"'), true);
    assert.equal(modalHtml.includes('SI zglob / zdjelica'), true);

    // Legacy 3-button pain picker MUST be removed
    assert.equal(modalHtml.includes('data-testid="exercise-pain-1"'), false);
    assert.equal(modalHtml.includes('data-testid="exercise-pain-2"'), false);
    assert.equal(modalHtml.includes('data-testid="exercise-pain-3"'), false);
    assert.equal(modalHtml.includes('Nelagoda (3+)'), false);

    // Default unselected state when no feedback exists
    const freshTrackerHtml = renderToStaticMarkup(
      React.createElement(ExercisePainTracker, {
        exerciseId: SQUAT_EX.id,
        feedback: undefined,
        onUpdateFeedback: noop,
      })
    );
    assert.equal(freshTrackerHtml.includes('aria-checked="false"'), true);
    assert.equal(freshTrackerHtml.includes('data-testid="legacy-pain-rating-notice"'), false);
    assert.equal(freshTrackerHtml.includes('data-testid="pain-clear-all-btn"'), false);
  });
});

// ===========================================================================
// F. Regresije i integritet ostalih sustava (37–41)
// ===========================================================================

describe('Phase 5.5F – Regresije i integritet ostalih sustava', () => {
  it('37. Podaci o boli strogo su izolirani po exerciseId bez curenja pri navigaciji između vježbi', () => {
    let state = makeEmptyTodayState();
    const resA = addPainEventToFeedback(undefined, {
      location: 'knee',
      side: 'left',
      intensity: 4,
      onset: 'during_exercise',
    });
    assert.equal(resA.ok, true);
    if (!resA.ok) return;

    state = applyExerciseFeedbackToTodayState(state, SQUAT_EX.id, resA.feedback);
    assert.equal(state.exerciseFeedback?.[SQUAT_EX.id]?.painEvents?.length, 1);
    assert.equal(state.exerciseFeedback?.[SPLIT_SQUAT_EX.id], undefined);
  });

  it('38. Unos ili brisanje boli nikada automatski ne mijenja completedExerciseIds ni skippedExerciseIds', () => {
    let state = makeEmptyTodayState();
    const res = addPainEventToFeedback(undefined, {
      location: 'hip',
      side: 'right',
      intensity: 8,
      onset: 'during_exercise',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    state = applyExerciseFeedbackToTodayState(state, SQUAT_EX.id, res.feedback);
    assert.deepEqual(state.completedExerciseIds, []);
    assert.deepEqual(state.skippedExerciseIds, []);
  });

  it('39. RPE, executionQuality i set-level RIR ostaju potpuno odvojeni od painEvents', () => {
    const sets: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', leftReps: 8, rightReps: 8, rir: 2 },
    ];
    let state = applyExerciseSetsToTodayState(makeEmptyTodayState(), SPLIT_SQUAT_EX.id, sets);
    const res = addPainEventToFeedback(
      { rpe: 7, executionQuality: 'clean' },
      { location: 'hip', side: 'left', intensity: 3, onset: 'before_exercise' }
    );
    assert.equal(res.ok, true);
    if (!res.ok) return;

    state = applyExerciseFeedbackToTodayState(state, SPLIT_SQUAT_EX.id, res.feedback);
    const fb = sanitizeExerciseExecutionFeedback(state.exerciseFeedback?.[SPLIT_SQUAT_EX.id]);
    assert.equal(fb?.rpe, 7);
    assert.equal(fb?.executionQuality, 'clean');
    assert.equal(state.exerciseSets?.[SPLIT_SQUAT_EX.id]?.[0].rir, 2);

    const summary = summarizePerformedSets(state.exerciseSets?.[SPLIT_SQUAT_EX.id], 'unilateral');
    assert.equal(summary.leftReps, 8);
    assert.equal(summary.rightReps, 8);
    assert.equal(summary.totalPerformedCount, 0); // never adds L + R
  });

  it('40. Uređivanje već spremljenog treninga (existingLog) čuva postojeće painEvents bez brisanja', () => {
    const existing = makeCompletedLogWithPain('2026-12-18', {
      painEvents: [{ location: 'knee', side: 'left', intensity: 4, onset: 'during_exercise', setNumber: 2 }],
    });
    // Retroactive / edit save with empty todayState should preserve existing performedExercises + painEvents
    const edited = buildReliableWorkoutLog({
      dateKey: '2026-12-18',
      plannedWorkout: SAMPLE_WORKOUT,
      activeWorkout: SAMPLE_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: true,
      todayState: makeEmptyTodayState('2026-12-19'),
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Ažurirana bilješka',
      durationMinutes: 25,
      existingCompletedLog: existing,
    });
    const row = edited.performedExercises?.find(p => p.exerciseId === SQUAT_EX.id);
    assert.ok(row);
    assert.equal(row.painEvents?.length, 1);
    assert.equal(row.painEvents?.[0].setNumber, 2);
  });

  it('41. Phase 5.2 navigacija, Phase 5.4 rest timer i formatPainEventSummaryHr rade bez regresija', () => {
    const resolved = resolveActiveWorkoutExercises({
      workout: SAMPLE_WORKOUT,
      mode: 'standard',
      isVolumeReduced: false,
      completedExerciseIds: [SQUAT_EX.id],
      skippedExerciseIds: [],
    });
    assert.equal(resolved.length, 2);
    assert.equal(resolved[0].nextExerciseId, SPLIT_SQUAT_EX.id);
    assert.equal(resolved[1].previousExerciseId, SQUAT_EX.id);

    const initialTimers = createInitialModalTimersState({
      isTimed: false,
      isMaxHoldStopwatch: false,
      exerciseRestSeconds: 60,
    });
    const started = startRestTimer(initialTimers, 1000, {
      kind: 'between_sets',
      durationSeconds: 60,
    });
    const ticked = tickModalTimers(started.nextState, 31000);
    assert.equal(ticked.nextState.rest.remainingSeconds, 30);

    const summary = formatPainEventSummaryHr({
      location: 'lower_back_lumbar',
      side: 'midline',
      intensity: 4,
      onset: 'during_exercise',
      setNumber: 2,
    });
    assert.equal(summary, 'Tijekom vježbe · Donji dio leđa · Središnja linija · 4/10 · Serija 2');
  });
});
