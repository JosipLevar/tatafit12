import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  createInitialModalTimersState,
  DEFAULT_BETWEEN_EXERCISES_REST_SECONDS,
  DEFAULT_BETWEEN_SETS_REST_SECONDS,
  ExerciseSetSavedEvent,
  getDefaultRestDurationForKind,
  getRestKindLabelHr,
  getRestStatusLabelHr,
  isAutoRestDisabledForExercise,
  pauseRestTimerState,
  pauseWorkTimerState,
  resetRestTimerOnly,
  resetWorkTimerOnly,
  REST_TIMER_PRESETS,
  selectRestPresetDuration,
  shouldAutoStartRestAfterSet,
  skipRestTimer,
  startRestTimer,
  startWorkTimer,
  tickModalTimers,
} from '../src/utils/restTimerEngine';
import {
  createDefaultExerciseTimerSnapshot,
  getExerciseNavigationBlockState,
  resolveActiveWorkoutExercises,
} from '../src/utils/workoutExecution';
import { DailyWorkout, ExerciseItem, PerformedSetRecord } from '../src/types/workout';
import { ExerciseModal } from '../src/components/ExerciseModal';
import { IntervalTimerModal } from '../src/components/IntervalTimerModal';
import { soundEffects } from '../src/utils/soundEffects';

function makeExercise(overrides: Partial<ExerciseItem> = {}): ExerciseItem {
  return {
    id: 'ex_squat',
    name: 'Box Squat',
    croatianName: 'Čučanj na kutiju',
    sets: 3,
    reps: '10 pon.',
    targetCount: 30,
    restSeconds: 75,
    description: 'Kontrolirani čučanj na kutiju.',
    backFriendlyTip: 'Zadrži neutralnu kralježnicu.',
    targetMuscles: ['Noge', 'Gluteus'],
    ...overrides,
  };
}

function makeWorkout(overrides: Partial<DailyWorkout> = {}): DailyWorkout {
  const ex1 = makeExercise({ id: 'ex_1', name: 'Squat', croatianName: 'Čučanj', restSeconds: 75 });
  const ex2 = makeExercise({
    id: 'ex_2',
    name: 'Dead Bug',
    croatianName: 'Mrtvi kukac',
    restSeconds: 45,
    isTimed: true,
    durationSeconds: 40,
  });
  return {
    id: 'w_phase54',
    dateKey: '2026-04-20',
    type: 'strength_a',
    typeLabel: 'Snaga A',
    title: 'Snaga nogu',
    tagline: 'Phase 5.4 test trening',
    durationMin: 25,
    intensity: 'Umjeren',
    level: 2,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    description: 'Testni trening za Phase 5.4.',
    dadTip: 'Kratki fokusirani blokovi.',
    exercises: [ex1, ex2],
    ...overrides,
  };
}

describe('Phase 5.4 – Kontekstualni rest timer: trajanja i preseti (Testovi 1–5)', () => {
  it('1. Trajanje pauze između serija uzima exercise.restSeconds', () => {
    assert.equal(getDefaultRestDurationForKind('between_sets', 75), 75);
    assert.equal(getDefaultRestDurationForKind('between_sets', 90), 90);
    const snapshot = createDefaultExerciseTimerSnapshot({ durationSeconds: 40, restSeconds: 75 });
    assert.equal(snapshot.restKind, 'between_sets');
    assert.equal(snapshot.restDuration, 75);
    assert.equal(snapshot.restSecondsLeft, 75);
    assert.equal(snapshot.autoRestEnabled, true);
  });

  it('2. Nedostajući restSeconds koristi zadanih 60 sekundi', () => {
    assert.equal(DEFAULT_BETWEEN_SETS_REST_SECONDS, 60);
    assert.equal(getDefaultRestDurationForKind('between_sets', undefined), 60);
    const snapshot = createDefaultExerciseTimerSnapshot({ durationSeconds: 30 });
    assert.equal(snapshot.restDuration, 60);
    assert.equal(snapshot.restSecondsLeft, 60);
  });

  it('3. Eksplicitni restSeconds: 0 ne pokreće automatsku pauzu', () => {
    assert.equal(isAutoRestDisabledForExercise(0), true);
    assert.equal(isAutoRestDisabledForExercise(60), false);
    assert.equal(isAutoRestDisabledForExercise(undefined), false);

    const event: ExerciseSetSavedEvent = {
      exerciseId: 'ex_no_rest',
      setNumber: 1,
      previousStatus: 'pending',
      nextStatus: 'completed',
      isNewRecord: true,
      totalSetSlots: 3,
      updatedSets: [{ setNumber: 1, status: 'completed', reps: 10 }],
    };

    assert.equal(
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: 0,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      false
    );
  });

  it('4. Prijelazna pauza između vježbi koristi zadanih 30 sekundi i jasnu oznaku', () => {
    assert.equal(DEFAULT_BETWEEN_EXERCISES_REST_SECONDS, 30);
    assert.equal(getDefaultRestDurationForKind('between_exercises', 90), 30);
    assert.equal(getRestKindLabelHr('between_sets'), 'Pauza između serija');
    assert.equal(getRestKindLabelHr('between_exercises'), 'Pauza prije sljedeće vježbe');
  });

  it('5. Promjena trajanja kroz svaki preset (30, 45, 60, 90, 120) radi prije pokretanja, u pauzi i tijekom rada', () => {
    assert.deepEqual([...REST_TIMER_PRESETS], [30, 45, 60, 90, 120]);
    const now = 1_000_000;
    let state = createInitialModalTimersState({
      isTimed: false,
      isMaxHoldStopwatch: false,
      exerciseRestSeconds: 60,
    });

    // Prije pokretanja (ready) — mijenja trajanje bez prisilnog pokretanja
    for (const preset of REST_TIMER_PRESETS) {
      state = selectRestPresetDuration(state, preset, now);
      assert.equal(state.rest.durationSeconds, preset);
      assert.equal(state.rest.remainingSeconds, preset);
      assert.equal(state.rest.remainingMs, preset * 1000);
      assert.equal(state.rest.status, 'ready');
      assert.equal(state.rest.deadlineMs, null);
    }

    // Tijekom pauziranog stanja — mijenja trajanje i ostaje spreman
    const started = startRestTimer(state, now).nextState;
    const paused = {
      ...started,
      rest: pauseRestTimerState(started.rest, now + 10_000),
    };
    assert.equal(paused.rest.status, 'paused');

    const changedWhilePaused = selectRestPresetDuration(paused, 45, now + 11_000);
    assert.equal(changedWhilePaused.rest.durationSeconds, 45);
    assert.equal(changedWhilePaused.rest.remainingSeconds, 45);
    assert.equal(changedWhilePaused.rest.status, 'ready');

    // Tijekom aktivnog odbrojavanja — ažurira deadline na odabrani preset
    const running = startRestTimer(changedWhilePaused, now + 12_000).nextState;
    const changedWhileRunning = selectRestPresetDuration(running, 90, now + 15_000);
    assert.equal(changedWhileRunning.rest.status, 'running');
    assert.equal(changedWhileRunning.rest.durationSeconds, 90);
    assert.equal(changedWhileRunning.rest.remainingSeconds, 90);
    assert.equal(changedWhileRunning.rest.deadlineMs, now + 15_000 + 90_000);
  });
});

describe('Phase 5.4 – Automatsko pokretanje pauze nakon serije (Testovi 6–12)', () => {
  it('6. Automatska pauza pokreće se nakon nove completed serije kada postoji sljedeća serija', () => {
    const event: ExerciseSetSavedEvent = {
      exerciseId: 'ex_squat',
      setNumber: 1,
      previousStatus: 'pending',
      nextStatus: 'completed',
      isNewRecord: true,
      totalSetSlots: 3,
      updatedSets: [{ setNumber: 1, status: 'completed', reps: 10 }],
    };

    assert.equal(
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: 60,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      true
    );
  });

  it('7. Automatska pauza pokreće se nakon nove partial serije kada postoji sljedeća serija', () => {
    const event: ExerciseSetSavedEvent = {
      exerciseId: 'ex_squat',
      setNumber: 2,
      previousStatus: 'pending',
      nextStatus: 'partial',
      isNewRecord: true,
      totalSetSlots: 3,
      updatedSets: [
        { setNumber: 1, status: 'completed', reps: 10 },
        { setNumber: 2, status: 'partial', reps: 6 },
      ],
    };

    assert.equal(
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: 75,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      true
    );
  });

  it('8. Skipped serija ne pokreće automatsku pauzu', () => {
    const event: ExerciseSetSavedEvent = {
      exerciseId: 'ex_squat',
      setNumber: 1,
      previousStatus: 'pending',
      nextStatus: 'skipped',
      isNewRecord: true,
      totalSetSlots: 3,
      updatedSets: [{ setNumber: 1, status: 'skipped' }],
    };

    assert.equal(
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: 60,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      false
    );
  });

  it('9. Uređivanje postojeće completed ili partial serije ne pokreće novu pauzu', () => {
    const editCompletedEvent: ExerciseSetSavedEvent = {
      exerciseId: 'ex_squat',
      setNumber: 1,
      previousStatus: 'completed',
      nextStatus: 'completed',
      isNewRecord: false,
      totalSetSlots: 3,
      updatedSets: [{ setNumber: 1, status: 'completed', reps: 12 }],
    };
    const editPartialToCompletedEvent: ExerciseSetSavedEvent = {
      exerciseId: 'ex_squat',
      setNumber: 1,
      previousStatus: 'partial',
      nextStatus: 'completed',
      isNewRecord: false,
      totalSetSlots: 3,
      updatedSets: [{ setNumber: 1, status: 'completed', reps: 10 }],
    };

    for (const event of [editCompletedEvent, editPartialToCompletedEvent]) {
      assert.equal(
        shouldAutoStartRestAfterSet({
          event,
          exerciseRestSeconds: 60,
          autoRestEnabled: true,
          isUsingPerSetTracker: true,
          isWorkTimerRunning: false,
          isRestTimerRunning: false,
        }),
        false
      );
    }
  });

  it('10. Brisanje serije ne pokreće pauzu (ExerciseSetTracker ne emitira onSetSaved u handleDeleteSet)', () => {
    const trackerSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ExerciseSetTracker.tsx'),
      'utf-8'
    );
    const deleteFnStart = trackerSource.indexOf('const handleDeleteSet');
    const deleteFnEnd = trackerSource.indexOf('};', deleteFnStart);
    assert.ok(deleteFnStart > 0 && deleteFnEnd > deleteFnStart);
    const deleteFnBody = trackerSource.slice(deleteFnStart, deleteFnEnd);
    assert.equal(deleteFnBody.includes('onSetSaved'), false);
  });

  it('11. Posljednja serija ne pokreće pauzu između serija', () => {
    const lastSetEvent: ExerciseSetSavedEvent = {
      exerciseId: 'ex_squat',
      setNumber: 3,
      previousStatus: 'pending',
      nextStatus: 'completed',
      isNewRecord: true,
      totalSetSlots: 3,
      updatedSets: [
        { setNumber: 1, status: 'completed', reps: 10 },
        { setNumber: 2, status: 'completed', reps: 10 },
        { setNumber: 3, status: 'completed', reps: 10 },
      ],
    };

    assert.equal(
      shouldAutoStartRestAfterSet({
        event: lastSetEvent,
        exerciseRestSeconds: 60,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      false
    );

    // 1-set exercise also has no next set
    const singleSetEvent: ExerciseSetSavedEvent = {
      exerciseId: 'ex_single',
      setNumber: 1,
      previousStatus: 'pending',
      nextStatus: 'completed',
      isNewRecord: true,
      totalSetSlots: 1,
      updatedSets: [{ setNumber: 1, status: 'completed', reps: 15 }],
    };

    assert.equal(
      shouldAutoStartRestAfterSet({
        event: singleSetEvent,
        exerciseRestSeconds: 60,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      false
    );
  });

  it('12. Nema automatske pauze ako je opcija isključena ili ako već radi drugi timer', () => {
    const event: ExerciseSetSavedEvent = {
      exerciseId: 'ex_squat',
      setNumber: 1,
      previousStatus: 'pending',
      nextStatus: 'completed',
      isNewRecord: true,
      totalSetSlots: 3,
      updatedSets: [{ setNumber: 1, status: 'completed', reps: 10 }],
    };

    assert.equal(
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: 60,
        autoRestEnabled: false,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      false
    );

    assert.equal(
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: 60,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: true,
        isRestTimerRunning: false,
      }),
      false
    );

    assert.equal(
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: 60,
        autoRestEnabled: true,
        isUsingPerSetTracker: true,
        isWorkTimerRunning: false,
        isRestTimerRunning: true,
      }),
      false
    );
  });
});

describe('Phase 5.4 – Prijelazna pauza, međusobno isključivanje i točnost odbrojavanja (Testovi 13–19)', () => {
  it('13. Ručno pokretanje i preskakanje prijelazne pauze (30s, bez završnog signala)', () => {
    const now = 2_000_000;
    const base = createInitialModalTimersState({
      isTimed: false,
      isMaxHoldStopwatch: false,
      exerciseRestSeconds: 75,
    });

    const { nextState: running, started } = startRestTimer(base, now, {
      kind: 'between_exercises',
      durationSeconds: DEFAULT_BETWEEN_EXERCISES_REST_SECONDS,
      restart: true,
    });
    assert.equal(started, true);
    assert.equal(running.rest.kind, 'between_exercises');
    assert.equal(running.rest.durationSeconds, 30);
    assert.equal(running.rest.remainingSeconds, 30);
    assert.equal(running.rest.status, 'running');
    assert.equal(running.rest.isOpen, true);

    const { nextState: skipped, didSkip } = skipRestTimer(running);
    assert.equal(didSkip, true);
    assert.equal(skipped.rest.status, 'ready');
    assert.equal(skipped.rest.isOpen, false);
    assert.equal(skipped.rest.finished, false);
    assert.equal(skipped.rest.deadlineMs, null);
    assert.equal(skipped.rest.remainingSeconds, 30);
  });

  it('14. Radni timer pauzira se kada se pokrene rest timer i čuva preostalo vrijeme', () => {
    const t0 = 3_000_000;
    let state = createInitialModalTimersState({
      isTimed: true,
      isMaxHoldStopwatch: false,
      durationSeconds: 40,
      exerciseRestSeconds: 60,
    });

    state = startWorkTimer(state, t0).nextState;
    assert.equal(state.work.isRunning, true);
    assert.equal(state.rest.status, 'ready');

    // Nakon 12.3 sekunde korisnik pokrene pauzu
    const t1 = t0 + 12_300;
    const { nextState: afterRestStart, started } = startRestTimer(state, t1, {
      kind: 'between_sets',
      durationSeconds: 60,
    });

    assert.equal(started, true);
    assert.equal(afterRestStart.work.isRunning, false);
    assert.equal(afterRestStart.work.deadlineMs, null);
    assert.equal(afterRestStart.work.remainingMs, 27_700);
    assert.equal(afterRestStart.work.remainingSeconds, 28);
    assert.equal(afterRestStart.rest.status, 'running');
    assert.equal(afterRestStart.rest.remainingSeconds, 60);
  });

  it('15. Rest timer pauzira se kada se pokrene radni timer i čuva preostalo vrijeme', () => {
    const t0 = 4_000_000;
    let state = createInitialModalTimersState({
      isTimed: true,
      isMaxHoldStopwatch: false,
      durationSeconds: 45,
      exerciseRestSeconds: 60,
    });

    state = startRestTimer(state, t0, { kind: 'between_sets', durationSeconds: 60 }).nextState;
    assert.equal(state.rest.status, 'running');

    // Nakon 18.6 sekundi korisnik pokrene radni timer
    const t1 = t0 + 18_600;
    const { nextState: afterWorkStart, started } = startWorkTimer(state, t1);
    assert.equal(started, true);
    assert.equal(afterWorkStart.work.isRunning, true);
    assert.equal(afterWorkStart.rest.status, 'paused');
    assert.equal(afterWorkStart.rest.deadlineMs, null);
    assert.equal(afterWorkStart.rest.remainingMs, 41_400);
    assert.equal(afterWorkStart.rest.remainingSeconds, 42);
  });

  it('16. Pauziranje i nastavak čuvaju točno preostalo vrijeme bez gubitka sekundi', () => {
    const t0 = 5_000_000;
    let state = createInitialModalTimersState({
      isTimed: false,
      isMaxHoldStopwatch: false,
      exerciseRestSeconds: 60,
    });

    state = startRestTimer(state, t0).nextState;

    // Pauza nakon 14.4 s -> preostalo točno 45_600 ms (46s)
    const pausedRest = pauseRestTimerState(state.rest, t0 + 14_400);
    assert.equal(pausedRest.status, 'paused');
    assert.equal(pausedRest.remainingMs, 45_600);
    assert.equal(pausedRest.remainingSeconds, 46);

    // Nastavak 30 sekundi kasnije -> deadline je točno (t0 + 44_400) + 45_600
    const resumeAt = t0 + 44_400;
    const resumed = startRestTimer({ ...state, rest: pausedRest }, resumeAt).nextState;
    assert.equal(resumed.rest.status, 'running');
    assert.equal(resumed.rest.remainingMs, 45_600);
    assert.equal(resumed.rest.deadlineMs, resumeAt + 45_600);

    // Nakon 45.6 s točno završava
    const { nextState: done, effects } = tickModalTimers(resumed, resumeAt + 45_600);
    assert.equal(done.rest.status, 'finished');
    assert.equal(done.rest.remainingSeconds, 0);
    assert.equal(effects.restFinished, true);
  });

  it('17. Reset jednog timera ne mijenja drugi timer', () => {
    const t0 = 6_000_000;
    let state = createInitialModalTimersState({
      isTimed: true,
      isMaxHoldStopwatch: false,
      durationSeconds: 45,
      exerciseRestSeconds: 60,
    });

    // Pokreni work, odradi 15s, pauziraj na 30s
    state = startWorkTimer(state, t0).nextState;
    state = {
      ...state,
      work: pauseWorkTimerState(state.work, t0 + 15_000).nextWork,
    };
    assert.equal(state.work.remainingSeconds, 30);

    // Pokreni rest, odradi 20s, pauziraj na 40s
    state = startRestTimer(state, t0 + 16_000).nextState;
    state = {
      ...state,
      rest: pauseRestTimerState(state.rest, t0 + 36_000),
    };
    assert.equal(state.rest.remainingSeconds, 40);

    // Reset rest timera NE mijenja work (ostaje na 30s)
    const afterRestReset = resetRestTimerOnly(state);
    assert.equal(afterRestReset.rest.status, 'ready');
    assert.equal(afterRestReset.rest.remainingSeconds, 60);
    assert.equal(afterRestReset.work.remainingSeconds, 30);

    // Ponovno pokreni rest i pauziraj na 50s, zatim resetiraj work -> rest ostaje na 50s
    let s2 = startRestTimer(afterRestReset, t0 + 40_000).nextState;
    s2 = { ...s2, rest: pauseRestTimerState(s2.rest, t0 + 50_000) };
    assert.equal(s2.rest.remainingSeconds, 50);

    const afterWorkReset = resetWorkTimerOnly(s2);
    assert.equal(afterWorkReset.work.remainingSeconds, 45);
    assert.equal(afterWorkReset.rest.remainingSeconds, 50);
    assert.equal(afterWorkReset.rest.status, 'paused');
  });

  it('18. Završni događaj i zvuk izvršavaju se samo jednom čak i kod višestrukih tickova', () => {
    const t0 = 7_000_000;
    let state = createInitialModalTimersState({
      isTimed: false,
      isMaxHoldStopwatch: false,
      exerciseRestSeconds: 30,
    });
    state = startRestTimer(state, t0).nextState;

    // 3-2-1 countdown beepovi okidaju se po jednom za svaku sekundu
    const t3 = tickModalTimers(state, t0 + 27_100);
    assert.equal(t3.effects.countdownBeepSecond, 3);
    const t3Dup = tickModalTimers(t3.nextState, t0 + 27_300);
    assert.equal(t3Dup.effects.countdownBeepSecond, null);

    // Završetak na t0 + 30_000
    const finish1 = tickModalTimers(t3Dup.nextState, t0 + 30_000);
    assert.equal(finish1.effects.restFinished, true);
    assert.equal(finish1.nextState.rest.status, 'finished');
    assert.equal(finish1.nextState.rest.finished, true);
    assert.equal(finish1.nextState.rest.completionFired, true);
    assert.equal(finish1.nextState.work.isRunning, false);

    // Ponovni tick (npr. visibilitychange + interval u istom trenutku) NE okida drugi finish
    const finish2 = tickModalTimers(finish1.nextState, t0 + 30_250);
    assert.equal(finish2.effects.restFinished, false);
    assert.equal(finish2.effects.countdownBeepSecond, null);
    assert.equal(finish2.nextState.rest.remainingSeconds, 0);
  });

  it('19. Promjena vidljivosti aplikacije ne uzrokuje drift niti negativno vrijeme', () => {
    const t0 = 8_000_000;
    let state = createInitialModalTimersState({
      isTimed: false,
      isMaxHoldStopwatch: false,
      exerciseRestSeconds: 60,
    });
    state = startRestTimer(state, t0).nextState;

    // Aplikacija bila u pozadini 42.2 sekunde bez ijednog ticka -> odmah točno 18s (17.8s -> ceil 18)
    const afterBackground = tickModalTimers(state, t0 + 42_200);
    assert.equal(afterBackground.nextState.rest.remainingSeconds, 18);
    assert.equal(afterBackground.nextState.rest.status, 'running');
    assert.equal(afterBackground.effects.restFinished, false);

    // Aplikacija bila u pozadini još 300 sekundi (daleko iza deadlinea) -> odmah završeno, 0s, nikad negativno
    const afterLongBackground = tickModalTimers(afterBackground.nextState, t0 + 342_200);
    assert.equal(afterLongBackground.nextState.rest.remainingSeconds, 0);
    assert.equal(afterLongBackground.nextState.rest.remainingMs, 0);
    assert.equal(afterLongBackground.nextState.rest.status, 'finished');
    assert.equal(afterLongBackground.nextState.rest.finished, true);
    assert.equal(afterLongBackground.effects.restFinished, true);
  });
});

describe('Phase 5.4 – Navigacija, zatvaranje, benchmark stopwatch, Wake Lock, zvuk i UI (Testovi 20–28 + double-click)', () => {
  it('20-21. Navigacija je blokirana dok timer radi, a dopuštena nakon pauziranja, završetka ili preskakanja', () => {
    const blockedByRest = getExerciseNavigationBlockState({
      isWorkTimerRunning: false,
      isRestTimerRunning: true,
      previousActiveExerciseId: 'ex_1',
      nextActiveExerciseId: 'ex_3',
    });
    assert.equal(blockedByRest.isBlockedByRunningTimer, true);
    assert.equal(blockedByRest.canGoPrevious, false);
    assert.equal(blockedByRest.canGoNext, false);

    const t0 = 9_000_000;
    const running = startRestTimer(
      createInitialModalTimersState({
        isTimed: false,
        isMaxHoldStopwatch: false,
        exerciseRestSeconds: 30,
      }),
      t0,
      { kind: 'between_exercises', durationSeconds: 30 }
    ).nextState;

    // Preskakanje odmah zaustavlja odbrojavanje i odblokira navigaciju
    const skipped = skipRestTimer(running).nextState;
    const afterSkipNav = getExerciseNavigationBlockState({
      isWorkTimerRunning: skipped.work.isRunning,
      isRestTimerRunning: skipped.rest.status === 'running',
      previousActiveExerciseId: 'ex_1',
      nextActiveExerciseId: 'ex_3',
    });
    assert.equal(afterSkipNav.isBlockedByRunningTimer, false);
    assert.equal(afterSkipNav.canGoPrevious, true);
    assert.equal(afterSkipNav.canGoNext, true);

    // Pauziranje također odblokira navigaciju
    const pausedRest = pauseRestTimerState(running.rest, t0 + 5_000);
    const afterPauseNav = getExerciseNavigationBlockState({
      isWorkTimerRunning: false,
      isRestTimerRunning: pausedRest.status === 'running',
      previousActiveExerciseId: 'ex_1',
      nextActiveExerciseId: 'ex_3',
    });
    assert.equal(afterPauseNav.isBlockedByRunningTimer, false);
    assert.equal(afterPauseNav.canGoNext, true);
  });

  it('22-23. Timer jedne vježbe ne prenosi se na drugu, a zatvaranje modala zaustavlja aktivni timer i čisti listenere', () => {
    const snapA = createDefaultExerciseTimerSnapshot({ durationSeconds: 45, restSeconds: 75 });
    const snapB = createDefaultExerciseTimerSnapshot({ durationSeconds: 30, restSeconds: 90 });

    assert.equal(snapA.restDuration, 75);
    assert.equal(snapB.restDuration, 90);
    assert.equal(snapA.restKind, 'between_sets');
    assert.equal(snapB.restKind, 'between_sets');
    assert.equal('isRunning' in snapA, false);
    assert.equal('deadlineMs' in snapA, false);

    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ExerciseModal.tsx'),
      'utf-8'
    );
    // Zatvaranje modala čisti cache, gasi timere i uklanja visibilitychange + interval
    assert.ok(modalSource.includes('timerCacheRef.current.clear()'));
    assert.ok(modalSource.includes("document.addEventListener('visibilitychange', handleVisibilityChange)"));
    assert.ok(modalSource.includes("document.removeEventListener('visibilitychange', handleVisibilityChange)"));
    assert.ok(modalSource.includes('clearInterval(interval)'));
    assert.ok(modalSource.includes('soundEffects.stopBackgroundAudioKeepalive()'));
    assert.equal(modalSource.includes('localStorage'), false);
  });

  it('24. Benchmark max-hold rezultat ostaje ispravno spremljen i pri prekidu pokretanjem pauze', () => {
    const t0 = 10_000_000;
    let state = createInitialModalTimersState({
      isTimed: true,
      isMaxHoldStopwatch: true,
      durationSeconds: 0,
      exerciseRestSeconds: 90,
    });

    state = startWorkTimer(state, t0).nextState;
    assert.equal(state.work.mode, 'stopwatch');
    assert.equal(state.work.isRunning, true);

    // Korisnik drži izdržaj 47 sekundi, zatim klikne pokretanje pauze
    const { nextState, started, commitStopwatchSeconds } = startRestTimer(state, t0 + 47_800, {
      kind: 'between_sets',
      durationSeconds: 90,
    });

    assert.equal(started, true);
    assert.equal(commitStopwatchSeconds, 47);
    assert.equal(nextState.work.isRunning, false);
    assert.equal(nextState.work.stopwatchElapsedSeconds, 47);
    assert.equal(nextState.rest.status, 'running');
    assert.equal(nextState.rest.remainingSeconds, 90);
  });

  it('25. Wake Lock aktivan je isključivo dok je modal otvoren i neki timer aktivno radi', () => {
    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ExerciseModal.tsx'),
      'utf-8'
    );
    assert.ok(modalSource.includes('const anyTimerRunning = isOpen && (isRunning || isRestRunning);'));
    assert.ok(modalSource.includes('const wakeLockActive = useWakeLock(anyTimerRunning);'));
  });

  it('26. soundOn = false isključuje zvuk, ali ne utječe na vizualni završetak pauze', () => {
    const prevEnabled = soundEffects.isEnabled();
    try {
      soundEffects.setSoundEnabled(false);
      assert.equal(soundEffects.isEnabled(), false);
      // Pozivi su potpuno sigurni i nijemi kad je zvuk isključen
      assert.doesNotThrow(() => {
        soundEffects.playCountdownBeep();
        soundEffects.playRestTone();
        soundEffects.playStartGong();
        soundEffects.playFinishFanfare();
      });

      const t0 = 11_000_000;
      const running = startRestTimer(
        createInitialModalTimersState({
          isTimed: false,
          isMaxHoldStopwatch: false,
          exerciseRestSeconds: 30,
        }),
        t0
      ).nextState;
      const { nextState: done, effects } = tickModalTimers(running, t0 + 30_000);
      assert.equal(done.rest.status, 'finished');
      assert.equal(done.rest.finished, true);
      assert.equal(getRestStatusLabelHr(done.rest.status), 'Završen');
      assert.equal(effects.restFinished, true);

      const modalSource = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/ExerciseModal.tsx'),
        'utf-8'
      );
      assert.ok(modalSource.includes('if (soundOnRef.current)'));
    } finally {
      soundEffects.setSoundEnabled(prevEnabled);
    }
  });

  it('27. IntervalTimerModal postojeći režimi (Trening Dana, Ručni Unos, Predlošci EMOM/Tabata) ostaju nepromijenjeni', () => {
    const workout = makeWorkout();
    const html = renderToStaticMarkup(
      React.createElement(IntervalTimerModal, {
        isOpen: true,
        onClose: () => {},
        workout,
      })
    );
    assert.ok(html.includes('Trening Timer'));
    assert.ok(html.includes('Trening Dana'));
    assert.ok(html.includes('Ručni Unos'));
    assert.ok(html.includes('Predlošci'));
    assert.ok(html.includes('Pokreni Timer'));
  });

  it('28. Legacy tracker i vježbe bez per-set trackera zadržavaju ručni timer i ne pokreću automatsku pauzu', () => {
    const workout = makeWorkout();
    const resolved = resolveActiveWorkoutExercises({
      workout,
      mode: 'standard',
      isVolumeReduced: false,
    });

    // Automatska pauza je isključena kada vježba koristi legacy tracker
    assert.equal(
      shouldAutoStartRestAfterSet({
        event: {
          exerciseId: 'ex_1',
          setNumber: 1,
          previousStatus: 'pending',
          nextStatus: 'completed',
          isNewRecord: true,
          totalSetSlots: 3,
          updatedSets: [{ setNumber: 1, status: 'completed', reps: 10 }],
        },
        exerciseRestSeconds: 60,
        autoRestEnabled: true,
        isUsingPerSetTracker: false,
        isWorkTimerRunning: false,
        isRestTimerRunning: false,
      }),
      false
    );

    // Legacy mod u ExerciseModal i dalje renderira ručni inline rest timer i gumb za prijelaznu pauzu
    const legacyHtml = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: resolved[0].exercise,
        isOpen: true,
        onClose: () => {},
        isCompleted: false,
        onToggleComplete: () => {},
        accumulatedReps: 15,
        onUpdateAccumulatedReps: () => {},
        sets: [],
        onUpdateSets: () => {},
        resolvedExercise: resolved[0],
        onNavigateExercise: () => {},
        initialRestOpen: true,
        initialRestKind: 'between_sets',
      })
    );
    assert.ok(legacyHtml.includes('data-testid="legacy-reps-mode-notice"'));
    assert.ok(legacyHtml.includes('data-testid="contextual-rest-timer-panel"'));
    assert.ok(legacyHtml.includes('Pauza između serija'));
    assert.ok(legacyHtml.includes('data-testid="start-transition-rest-btn"'));
    assert.ok(legacyHtml.includes('data-testid="rest-timer-skip-btn"'));
    assert.ok(legacyHtml.includes('data-testid="rest-preset-30"'));
    assert.ok(legacyHtml.includes('data-testid="rest-preset-45"'));
    assert.ok(legacyHtml.includes('data-testid="rest-preset-60"'));
    assert.ok(legacyHtml.includes('data-testid="rest-preset-90"'));
    assert.ok(legacyHtml.includes('data-testid="rest-preset-120"'));

    // Prijelazna pauza prikazuje točan kontekst i 30s zadano trajanje
    const transitionHtml = renderToStaticMarkup(
      React.createElement(ExerciseModal, {
        exercise: resolved[0].exercise,
        isOpen: true,
        onClose: () => {},
        isCompleted: false,
        onToggleComplete: () => {},
        sets: [],
        onUpdateSets: () => {},
        resolvedExercise: resolved[0],
        onNavigateExercise: () => {},
        initialRestOpen: true,
        initialRestKind: 'between_exercises',
      })
    );
    assert.ok(transitionHtml.includes('Pauza prije sljedeće vježbe'));
    assert.ok(transitionHtml.includes('0:30'));
    assert.ok(transitionHtml.includes('Odabrano trajanje: 30s'));
    assert.ok(transitionHtml.includes('data-testid="auto-rest-toggle"'));
  });

  it('Rubni slučajevi: brzi dvostruki klik na Start, Skip i Reset je idempotentan bez duplih intervala i završnih događaja', () => {
    const t0 = 12_000_000;
    const base = createInitialModalTimersState({
      isTimed: false,
      isMaxHoldStopwatch: false,
      exerciseRestSeconds: 60,
    });

    // Dvostruki klik na Start unutar 50ms -> drugi poziv je no-op i ne pomiče deadline
    const firstStart = startRestTimer(base, t0);
    assert.equal(firstStart.started, true);
    const secondStart = startRestTimer(firstStart.nextState, t0 + 50);
    assert.equal(secondStart.started, false);
    assert.strictEqual(secondStart.nextState, firstStart.nextState);
    assert.equal(secondStart.nextState.rest.deadlineMs, t0 + 60_000);

    // Dvostruki klik na Skip -> drugi poziv je no-op i nikad ne generira finished=true
    const firstSkip = skipRestTimer(firstStart.nextState);
    assert.equal(firstSkip.didSkip, true);
    assert.equal(firstSkip.nextState.rest.finished, false);
    const secondSkip = skipRestTimer(firstSkip.nextState);
    assert.equal(secondSkip.didSkip, false);
    assert.strictEqual(secondSkip.nextState, firstSkip.nextState);

    // Dvostruki klik na Reset -> drugi poziv je no-op (referencijski identičan)
    const afterRestart = startRestTimer(base, t0 + 1_000).nextState;
    const firstReset = resetRestTimerOnly(afterRestart);
    assert.equal(firstReset.rest.status, 'ready');
    assert.equal(firstReset.rest.remainingSeconds, 60);
    const secondReset = resetRestTimerOnly(firstReset);
    assert.strictEqual(secondReset, firstReset);

    // Dvostruki klik na work Start -> drugi poziv je no-op
    const workBase = createInitialModalTimersState({
      isTimed: true,
      isMaxHoldStopwatch: false,
      durationSeconds: 40,
      exerciseRestSeconds: 60,
    });
    const workStart1 = startWorkTimer(workBase, t0);
    assert.equal(workStart1.started, true);
    const workStart2 = startWorkTimer(workStart1.nextState, t0 + 50);
    assert.equal(workStart2.started, false);
    assert.strictEqual(workStart2.nextState, workStart1.nextState);
  });
});
