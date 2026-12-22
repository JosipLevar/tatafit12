import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BenchmarkResult,
  DailyWorkout,
  ExerciseItem,
  UserProgression,
  WorkoutLog,
} from '../src/types/workout';
import { getDefaultProgression, TodayState } from '../src/utils/storage';
import {
  buildBenchmarkWorkoutLog,
  createWorkoutLogEditTarget,
  evaluateBenchmarkSaveGuard,
  evaluateMainWorkoutSaveGuard,
  evaluateTataModeSaveGuard,
  formatActivityTypeLabelHr,
  getDailyActivityStatus,
  getDailyCtaVisibility,
  resolveExistingLogForEditTarget,
} from '../src/utils/dailyActivityStatus';
import { buildReliableWorkoutLog } from '../src/utils/workoutLogging';
import {
  processWorkoutCompletion,
  recordBenchmarkResult,
} from '../src/utils/progressionEngine';
import { applyXpReconciliation, getWorkoutLogKey } from '../src/utils/xpEngine';
import { computeStrengthQueueState } from '../src/utils/trainingQueueEngine';
import { isStandaloneTataModeLog } from '../src/utils/tataModeEngine';
import { mergeCloudAndLocalData } from '../src/utils/cloudSync';
import {
  buildNormalizedWorkoutLogBundle,
  reassembleWorkoutLogFromSubcollections,
} from '../src/utils/normalizedFirestoreCodec';
import { DailyCompletionCard } from '../src/components/DailyCompletionCard';
import { DailyWorkoutCard } from '../src/components/DailyWorkoutCard';
import { generateWorkoutForDate } from '../src/utils/dailyWorkoutGenerator';
import { buildDeterministicDailyReadiness, deriveReadinessFormValues } from '../src/components/ReadinessModal';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TODAY = '2026-12-19';
const YESTERDAY = '2026-12-18';
const TOMORROW = '2026-12-20';

const EX_SQUAT: ExerciseItem = {
  id: 'legs_box_squat',
  name: 'Box čučanj',
  sets: 3,
  reps: '10',
  restSeconds: 60,
  description: 'Kontrolirani box čučanj.',
  backFriendlyTip: 'Neutralna kralježnica.',
  targetMuscles: ['Kvadriceps', 'Gluteus'],
  laterality: 'bilateral',
};

const EX_ROW: ExerciseItem = {
  id: 'back_band_row',
  name: 'Veslanje trakom',
  sets: 3,
  reps: '12',
  restSeconds: 45,
  description: 'Veslanje elastičnom trakom.',
  backFriendlyTip: 'Spuštena ramena.',
  targetMuscles: ['Gornja leđa'],
  laterality: 'bilateral',
};

const STRENGTH_A_WORKOUT: DailyWorkout = {
  id: `strength_a_${TODAY}`,
  dateKey: TODAY,
  title: 'Snaga A – Donji dio i trup',
  type: 'strength_a',
  typeLabel: 'Snaga A',
  tagline: 'Temeljna snaga',
  durationMin: 25,
  intensity: 'Umjeren',
  level: 1,
  isSplitFriendly: true,
  isMandatoryBackRoutine: false,
  description: 'Trening snage A.',
  dadTip: 'Kratko i dosljedno.',
  exercises: [EX_SQUAT, EX_ROW],
};

function makeEmptyTodayState(dateKey = TODAY, workoutId: string | null = null): TodayState {
  return {
    dateKey,
    workoutId,
    completedExerciseIds: [],
    skippedExerciseIds: [],
    exerciseReps: {},
    exerciseReplacements: {},
    exerciseSets: {},
    exerciseFeedback: {},
    warmupCompleted: true,
  };
}

function makeLog(overrides: Partial<WorkoutLog> = {}): WorkoutLog {
  const dateKey = overrides.dateKey ?? TODAY;
  const type = overrides.type ?? 'strength_a';
  return {
    schemaVersion: 2,
    dateKey,
    workoutId: overrides.workoutId ?? `${type}_${dateKey}`,
    title: overrides.title ?? 'Snaga A – Donji dio i trup',
    type,
    status: overrides.status ?? 'completed',
    completedAt: overrides.completedAt ?? `${dateKey}T10:15:00.000Z`,
    durationMinutes: overrides.durationMinutes ?? 25,
    painRating: overrides.painRating ?? 1,
    difficultyFeedback: overrides.difficultyFeedback ?? 'just_right',
    userNotes: overrides.userNotes ?? '',
    completedExerciseIds: overrides.completedExerciseIds ?? [EX_SQUAT.id, EX_ROW.id],
    modeUsed: overrides.modeUsed ?? 'standard',
    ...overrides,
  };
}

function makeTataModeLog(dateKey = TODAY, suffix = '01'): WorkoutLog {
  return makeLog({
    dateKey,
    workoutId: `tata_micro_spine_hip_reset_8m_${dateKey}_${suffix}`,
    title: 'Tata Mode: Mobilnost kralježnice i kukova (8 min)',
    type: 'spine_thoracic',
    status: 'completed',
    durationMinutes: 8,
    modeUsed: 'micro',
    completedExerciseIds: ['mob_cat_cow', 'mob_90_90', 'mob_thoracic_open'],
    plannedExerciseIds: ['mob_cat_cow', 'mob_90_90', 'mob_thoracic_open'],
  });
}

function makeBenchmarkResult(dateKey = TODAY, overrides: Partial<BenchmarkResult> = {}): BenchmarkResult {
  return {
    id: `bench_${dateKey}`,
    dateKey,
    wallSitSeconds: 60,
    plankSeconds: 55,
    maxPushups: 20,
    upperBackHoldSeconds: 45,
    notes: 'Čista forma bez boli.',
    ...overrides,
  };
}

function makeFreshProgression(): UserProgression {
  const base = getDefaultProgression('joza');
  return {
    ...base,
    xp: 0,
    totalWorkoutsCompleted: 0,
    currentStreak: 0,
    bestStreak: 0,
    xpMigratedAt: '2026-12-01T00:00:00.000Z',
    xpBaseline: 0,
    xpLegacyLogKeys: [],
    xpLedger: {},
    unlockedBadges: [],
  };
}

function saveLogIntoArray(logs: WorkoutLog[], log: WorkoutLog): WorkoutLog[] {
  const filtered = logs.filter(
    l => !(l.dateKey === log.dateKey && (l.workoutId === log.workoutId || l.status === 'skipped'))
  );
  return [log, ...filtered].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
}

// ===========================================================================
// A. Dnevni status (1–11)
// ===========================================================================

describe('Phase 5.6A – Centralizirani getDailyActivityStatus', () => {
  it('1. Nema loga za današnji datum -> no_activity', () => {
    const status = getDailyActivityStatus([], TODAY);
    assert.equal(status.status, 'no_activity');
    assert.equal(status.hasCompletedTrainingActivity, false);
    assert.equal(status.isDailyActivityLocked, false);
    assert.equal(status.primaryLog, null);
    assert.equal(status.mainSlotLog, null);
  });

  it('2. Completed strength log -> completed_training', () => {
    const log = makeLog({ type: 'strength_a', status: 'completed' });
    const status = getDailyActivityStatus([log], TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.hasCompletedTrainingActivity, true);
    assert.equal(status.isDailyActivityLocked, true);
    assert.equal(status.primaryLog?.workoutId, log.workoutId);
    assert.equal(status.mainSlotLog?.workoutId, log.workoutId);
  });

  it('3. Completed benchmark log -> completed_training', () => {
    const log = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: makeBenchmarkResult(TODAY),
      modeUsed: 'standard',
    });
    const status = getDailyActivityStatus([log], TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.isPrimaryBenchmark, true);
    assert.equal(status.isDailyActivityLocked, true);
  });

  it('4. Completed running log -> completed_training', () => {
    const log = makeLog({
      type: 'running',
      title: 'Lagano trčanje 4 km',
      metrics: { actualDistanceKm: 4.1, actualDurationSec: 1500 },
    });
    const status = getDailyActivityStatus([log], TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.hasCompletedTrainingActivity, true);
    assert.equal(formatActivityTypeLabelHr(log), 'Trčanje / kardio');
  });

  it('5. Completed mobility log -> completed_training', () => {
    const log = makeLog({ type: 'hip_mobility', title: 'Mobilnost kukova' });
    const status = getDailyActivityStatus([log], TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.hasCompletedTrainingActivity, true);
  });

  it('6. Completed standalone Tata Mode log -> completed_training ali mainSlotLog ostaje null', () => {
    const tataLog = makeTataModeLog(TODAY);
    assert.equal(isStandaloneTataModeLog(tataLog), true);

    const status = getDailyActivityStatus([tataLog], TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.hasCompletedTrainingActivity, true);
    assert.equal(status.isDailyActivityLocked, true);
    assert.equal(status.isPrimaryStandaloneTataMode, true);
    assert.equal(status.primaryLog?.workoutId, tataLog.workoutId);
    // Crucial separation: standalone Tata Mode does NOT occupy the main daily slot!
    assert.equal(status.mainSlotLog, null);
  });

  it('7. Completed walking challenge -> completed_training', () => {
    const log = makeLog({
      type: 'walking_challenge',
      title: 'Brza šetnja s kolicima',
      metrics: { actualSteps: 8500 },
    });
    const status = getDailyActivityStatus([log], TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.hasCompletedTrainingActivity, true);
  });

  it('8. Rest Day -> rest_day, ne completed_training (i zaključava nove trening CTA-ove)', () => {
    const restLog = makeLog({
      type: 'recovery_choice',
      status: 'rest_day',
      workoutId: `rest_${TODAY}`,
      title: 'Pametan Odmor & Regeneracija',
      durationMinutes: 0,
      completedExerciseIds: [],
    });
    const status = getDailyActivityStatus([restLog], TODAY);
    assert.equal(status.status, 'rest_day');
    assert.equal(status.hasCompletedTrainingActivity, false);
    assert.equal(status.isDailyActivityLocked, true);
    assert.equal(status.primaryLog?.status, 'rest_day');
  });

  it('9. Skipped workout -> skipped (nikad completed_training)', () => {
    const skippedLog = makeLog({
      type: 'strength_b',
      status: 'skipped',
      durationMinutes: 0,
      completedExerciseIds: [],
    });
    const status = getDailyActivityStatus([skippedLog], TODAY);
    assert.equal(status.status, 'skipped');
    assert.equal(status.hasCompletedTrainingActivity, false);
    assert.equal(status.isDailyActivityLocked, false);
  });

  it('10. Više completed logova istog dana -> samo jedno dnevno completion stanje s determinističkim prioritetom', () => {
    const tataLog = makeTataModeLog(TODAY, '01');
    const mainLog = makeLog({
      type: 'strength_a',
      completedAt: `${TODAY}T08:00:00.000Z`,
    });

    // Regardless of input order, main workout ALWAYS wins priority over standalone Tata Mode
    const statusA = getDailyActivityStatus([tataLog, mainLog], TODAY);
    const statusB = getDailyActivityStatus([mainLog, tataLog], TODAY);

    assert.equal(statusA.status, 'completed_training');
    assert.equal(statusA.primaryLog?.workoutId, mainLog.workoutId);
    assert.equal(statusA.additionalLogs.length, 1);
    assert.equal(statusA.additionalLogs[0].workoutId, tataLog.workoutId);

    assert.equal(statusB.primaryLog?.workoutId, mainLog.workoutId);
    assert.equal(statusB.additionalLogs.length, 1);
  });

  it('11. Log s drugim dateKey ne utječe na današnji status', () => {
    const yesterdayMain = makeLog({ dateKey: YESTERDAY, status: 'completed' });
    const yesterdayTata = makeTataModeLog(YESTERDAY, '01');
    const status = getDailyActivityStatus([yesterdayMain, yesterdayTata], TODAY);
    assert.equal(status.status, 'no_activity');
    assert.equal(status.hasCompletedTrainingActivity, false);
    assert.equal(status.isDailyActivityLocked, false);
  });
});

// ===========================================================================
// B. UI i CTA zaštita (12–18)
// ===========================================================================

describe('Phase 5.6B – UI i CTA zaštita nakon završene aktivnosti', () => {
  it('12. Nakon glavnog treninga nema Adaptive Queue preporuke', () => {
    const status = getDailyActivityStatus([makeLog({ type: 'strength_a' })], TODAY);
    const vis = getDailyCtaVisibility(status);
    assert.equal(vis.showAdaptiveQueue, false);
    assert.equal(vis.showDailyCompletionCard, true);
  });

  it('13. Nakon glavnog treninga nema Tata Mode launchera', () => {
    const status = getDailyActivityStatus([makeLog({ type: 'strength_a' })], TODAY);
    const vis = getDailyCtaVisibility(status);
    assert.equal(vis.showTataModeLauncher, false);
    assert.equal(vis.showNewTrainingCta, false);
  });

  it('14. Nakon benchmarka nema Tata Mode launchera, Adaptive Queue niti benchmark CTA-a', () => {
    const benchLog = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: makeBenchmarkResult(TODAY),
      modeUsed: 'standard',
    });
    const status = getDailyActivityStatus([benchLog], TODAY);
    const vis = getDailyCtaVisibility(status);
    assert.equal(vis.showAdaptiveQueue, false);
    assert.equal(vis.showTataModeLauncher, false);
    assert.equal(vis.showBenchmarkStartCta, false);
    assert.equal(vis.showNewTrainingCta, false);
    assert.equal(vis.showDailyCompletionCard, true);

    const html = renderToStaticMarkup(
      React.createElement(DailyCompletionCard, {
        activityStatus: status,
        onReviewExercises: () => {},
        onEditPrimaryLog: () => {},
      })
    );
    assert.equal(html.includes('Današnja aktivnost je završena'), true);
    assert.equal(html.includes('Benchmark test'), true);
    assert.equal(html.includes('Pokreni Tata Mode'), false);
  });

  it('15. Nakon samostalnog Tata Mode loga nema novog trening CTA-a', () => {
    const tataLog = makeTataModeLog(TODAY);
    const status = getDailyActivityStatus([tataLog], TODAY);
    const vis = getDailyCtaVisibility(status);
    assert.equal(vis.showAdaptiveQueue, false);
    assert.equal(vis.showTataModeLauncher, false);
    assert.equal(vis.showBenchmarkStartCta, false);
    assert.equal(vis.showNewTrainingCta, false);
    assert.equal(vis.showDailyCompletionCard, true);

    const html = renderToStaticMarkup(
      React.createElement(DailyCompletionCard, { activityStatus: status })
    );
    assert.equal(html.includes('Današnja aktivnost je završena'), true);
    assert.equal(html.includes('Tata Mode mikro-sesija'), true);
    assert.equal(html.includes('Pokreni Tata Mode'), false);
  });

  it('16. Nakon kardio aktivnosti nema novog trening CTA-a', () => {
    const cardioLog = makeLog({
      type: 'running',
      title: 'Kardio trčanje 5 km',
      metrics: { actualDistanceKm: 5, actualDurationSec: 1800 },
    });
    const status = getDailyActivityStatus([cardioLog], TODAY);
    const vis = getDailyCtaVisibility(status);
    assert.equal(vis.showAdaptiveQueue, false);
    assert.equal(vis.showTataModeLauncher, false);
    assert.equal(vis.showBenchmarkStartCta, false);
    assert.equal(vis.showNewTrainingCta, false);
    assert.equal(vis.showDailyCompletionCard, true);
  });

  it('17. Rest Day prikazuje zasebno stanje odmora i nema trening CTA ni Tata Mode', () => {
    const restLog = makeLog({
      type: 'recovery_choice',
      status: 'rest_day',
      workoutId: `rest_${TODAY}`,
      title: 'Pametan Odmor & Regeneracija',
      durationMinutes: 0,
      completedExerciseIds: [],
    });
    const status = getDailyActivityStatus([restLog], TODAY);
    const vis = getDailyCtaVisibility(status);
    assert.equal(vis.showAdaptiveQueue, false);
    assert.equal(vis.showTataModeLauncher, false);
    assert.equal(vis.showBenchmarkStartCta, false);
    assert.equal(vis.showNewTrainingCta, false);
    assert.equal(vis.showDailyCompletionCard, false);
    assert.equal(vis.showRestDayCard, true);

    const html = renderToStaticMarkup(
      React.createElement(DailyCompletionCard, { activityStatus: status })
    );
    assert.equal(html.includes('Danas je odabran dan odmora.'), true);
    assert.equal(html.includes('Današnja aktivnost je završena'), false);
    assert.equal(html.includes('Pokreni Tata Mode'), false);
  });

  it('18. Nakon ponoći, bez današnje aktivnosti, CTA-ovi se ponovno prikazuju dok jučerašnji log ostaje sačuvan', () => {
    const yesterdayLogs = [makeLog({ dateKey: TODAY, type: 'strength_a' })];
    // At midnight, currentDateStr advances to TOMORROW (Europe/Zagreb)
    const nextDayStatus = getDailyActivityStatus(yesterdayLogs, TOMORROW);
    const nextDayVis = getDailyCtaVisibility(nextDayStatus);
    assert.equal(nextDayStatus.status, 'no_activity');
    assert.equal(nextDayVis.showAdaptiveQueue, true);
    assert.equal(nextDayVis.showTataModeLauncher, true);
    assert.equal(nextDayVis.showBenchmarkStartCta, true);
    assert.equal(nextDayVis.showNewTrainingCta, true);
    // Yesterday's log remains untouched
    assert.equal(yesterdayLogs.length, 1);
    assert.equal(yesterdayLogs[0].dateKey, TODAY);
  });
});

// ===========================================================================
// C. Race condition i spremanje (19–23)
// ===========================================================================

describe('Phase 5.6C – Race condition zaštita, dvostruki klik i cloud rehydration', () => {
  it('19. Tata Mode modal otvoren prije završetka glavnog treninga ne može naknadno spremiti drugi trening', () => {
    const logsAfterMainFinished = [makeLog({ dateKey: TODAY, type: 'strength_a' })];
    const staleTataCandidate = makeTataModeLog(TODAY, 'stale');

    const guard = evaluateTataModeSaveGuard(logsAfterMainFinished, staleTataCandidate);
    assert.equal(guard.allowed, false);
    if (!guard.allowed) {
      assert.equal(guard.reason, 'completed_training');
    }

    // Reverse race condition: main completion modal left open after Tata Mode finished
    const logsAfterTataFinished = [makeTataModeLog(TODAY, '01')];
    const mainGuard = evaluateMainWorkoutSaveGuard(logsAfterTataFinished, TODAY);
    assert.equal(mainGuard.allowed, false);

    // Benchmark modal left open after Tata Mode or main workout finished
    const benchGuard = evaluateBenchmarkSaveGuard(logsAfterTataFinished, TODAY);
    assert.equal(benchGuard.allowed, false);
  });

  it('20. Dvostruki klik na spremanje ne stvara dva loga', () => {
    // Tata Mode double-click: after synchronous ref update on click 1, click 2 is blocked
    const tataLog = makeTataModeLog(TODAY, '01');
    let logs: WorkoutLog[] = [];
    const firstGuard = evaluateTataModeSaveGuard(logs, tataLog);
    assert.equal(firstGuard.allowed, true);
    logs = saveLogIntoArray(logs, tataLog);

    const secondGuard = evaluateTataModeSaveGuard(logs, tataLog);
    assert.equal(secondGuard.allowed, false);
    assert.equal(logs.length, 1);

    // Main workout double-click in NEW modal mode (editTarget: null):
    // click 1 creates the log, click 2 sees completed_training and is BLOCKED (still 1 log, no silent overwrite)
    let mainLogs: WorkoutLog[] = [];
    const main1 = makeLog({ dateKey: TODAY, workoutId: `strength_a_${TODAY}` });
    assert.equal(evaluateMainWorkoutSaveGuard(mainLogs, TODAY).mode, 'create_new');
    mainLogs = saveLogIntoArray(mainLogs, main1);
    const secondMainGuard = evaluateMainWorkoutSaveGuard(mainLogs, TODAY);
    assert.equal(secondMainGuard.allowed, false);
    assert.equal(secondMainGuard.mode, 'blocked');
    assert.equal(mainLogs.length, 1);
  });

  it('21. Nakon spremanja Tata Mode loga status se odmah ažurira iz workoutLogs', () => {
    let logs: WorkoutLog[] = [];
    assert.equal(getDailyActivityStatus(logs, TODAY).status, 'no_activity');

    const tataLog = makeTataModeLog(TODAY);
    logs = saveLogIntoArray(logs, tataLog);

    const nextStatus = getDailyActivityStatus(logs, TODAY);
    assert.equal(nextStatus.status, 'completed_training');
    assert.equal(nextStatus.isDailyActivityLocked, true);
    assert.equal(getDailyCtaVisibility(nextStatus).showTataModeLauncher, false);
  });

  it('22. Nakon cloud rehydration (mergeCloudAndLocalData) dnevni status se ponovno pravilno izračuna', () => {
    const localProg = makeFreshProgression();
    const localToday = makeEmptyTodayState(TODAY);
    const remoteTataLog = makeTataModeLog(TODAY, 'device_b');

    const merged = mergeCloudAndLocalData(
      localProg,
      [],
      localToday,
      localProg,
      [remoteTataLog],
      null,
      { asOfDateKey: TODAY }
    );

    const status = getDailyActivityStatus(merged.workoutLogs, TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.isPrimaryStandaloneTataMode, true);
    assert.equal(getDailyCtaVisibility(status).showAdaptiveQueue, false);
    assert.equal(getDailyCtaVisibility(status).showTataModeLauncher, false);
  });

  it('23. Retroaktivni benchmark za jučer ne zaključava današnji datum i ne mijenja današnji TodayState', () => {
    const retroBenchLog = buildBenchmarkWorkoutLog({
      dateKey: YESTERDAY,
      result: makeBenchmarkResult(YESTERDAY),
      modeUsed: 'standard',
    });
    const logs = [retroBenchLog];

    // Yesterday has completed_training
    assert.equal(getDailyActivityStatus(logs, YESTERDAY).status, 'completed_training');
    // Today remains completely unlocked
    const todayStatus = getDailyActivityStatus(logs, TODAY);
    assert.equal(todayStatus.status, 'no_activity');
    assert.equal(todayStatus.isDailyActivityLocked, false);
    assert.equal(getDailyCtaVisibility(todayStatus).showNewTrainingCta, true);
    assert.equal(getDailyCtaVisibility(todayStatus).showTataModeLauncher, true);
  });
});

// ===========================================================================
// D. Uređivanje bez duplih nagrada (24–32)
// ===========================================================================

describe('Phase 5.6D – Uređivanje postojeće aktivnosti bez duplih nagrada i bez gubitka podataka', () => {
  it('24–28. Uređivanje postojećeg treninga ažurira isti WorkoutLog, ne poziva novi processWorkoutCompletion i ne duplicira XP ni badgeve', () => {
    const prog = makeFreshProgression();

    const todayState: TodayState = {
      ...makeEmptyTodayState(TODAY, STRENGTH_A_WORKOUT.id),
      completedExerciseIds: [EX_SQUAT.id, EX_ROW.id],
      exerciseSets: {
        [EX_SQUAT.id]: [{ setNumber: 1, status: 'completed', reps: 10, rir: 2 }],
      },
      exerciseFeedback: {
        [EX_SQUAT.id]: {
          rpe: 7,
          executionQuality: 'clean',
          painEvents: [
            { location: 'knee', side: 'left', intensity: 2, onset: 'during_exercise', setNumber: 1 },
          ],
        },
      },
    };

    // 1. Initial completion
    const firstLog = buildReliableWorkoutLog({
      dateKey: TODAY,
      plannedWorkout: STRENGTH_A_WORKOUT,
      activeWorkout: STRENGTH_A_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 1,
      userNotes: 'Prva bilješka',
      durationMinutes: 25,
    });
    let logs = saveLogIntoArray([], firstLog);

    const completionRes = processWorkoutCompletion(
      STRENGTH_A_WORKOUT.type,
      STRENGTH_A_WORKOUT.id,
      'just_right',
      1,
      prog,
      logs,
      'standard',
      firstLog.completedExerciseIds,
      TODAY
    );
    const afterFirstReconcile = applyXpReconciliation(
      completionRes.updatedProgression,
      logs
    );
    const progAfterFirst = afterFirstReconcile.updatedProgression;
    const xpAfterFirst = progAfterFirst.xp;
    const badgesAfterFirst = [...progAfterFirst.unlockedBadges];
    const totalCountAfterFirst = progAfterFirst.totalWorkoutsCompleted;
    const ledgerCountAfterFirst = Object.keys(progAfterFirst.xpLedger || {}).length;

    // 2. Intentional edit of the same existing completed workout (bound by identity -> NEVER calls processWorkoutCompletion again!)
    const guard = evaluateMainWorkoutSaveGuard(logs, TODAY, {
      editTarget: createWorkoutLogEditTarget(firstLog),
    });
    assert.equal(guard.allowed, true);
    assert.equal(guard.mode, 'update_existing');
    if (guard.mode !== 'update_existing') return;

    const editedLog = buildReliableWorkoutLog({
      dateKey: TODAY,
      plannedWorkout: STRENGTH_A_WORKOUT,
      activeWorkout: STRENGTH_A_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'too_hard',
      painRating: 2,
      userNotes: 'Ažurirana bilješka nakon treninga',
      durationMinutes: 28,
      existingCompletedLog: guard.existingLog,
    });
    logs = saveLogIntoArray(logs, editedLog);

    // Same WorkoutLog updated in place (count stays 1, same dateKey & workoutId)
    assert.equal(logs.length, 1);
    assert.equal(logs[0].dateKey, firstLog.dateKey);
    assert.equal(logs[0].workoutId, firstLog.workoutId);
    assert.equal(logs[0].userNotes, 'Ažurirana bilješka nakon treninga');

    // Only idempotent applyXpReconciliation runs on edit (no processWorkoutCompletion call)
    const afterEditReconcile = applyXpReconciliation(progAfterFirst, logs);
    const progAfterEdit = afterEditReconcile.updatedProgression;

    assert.equal(progAfterEdit.xp, xpAfterFirst);
    assert.deepEqual(progAfterEdit.unlockedBadges, badgesAfterFirst);
    assert.equal(progAfterEdit.totalWorkoutsCompleted, totalCountAfterFirst);
    assert.equal(Object.keys(progAfterEdit.xpLedger || {}).length, ledgerCountAfterFirst);
  });

  it('29. Uređivanje benchmarka na isti datum ažurira postojeći benchmark log bez drugog loga i bez duplog XP-a', () => {
    const prog = makeFreshProgression();
    const res1 = makeBenchmarkResult(TODAY, { wallSitSeconds: 60, maxPushups: 20 });
    const bench1 = recordBenchmarkResult(res1, prog);
    const log1 = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: res1,
      modeUsed: 'standard',
      nowIso: `${TODAY}T09:00:00.000Z`,
    });
    let logs = saveLogIntoArray([], log1);

    const comp1 = processWorkoutCompletion(
      'benchmark',
      log1.workoutId,
      'just_right',
      1,
      bench1.updatedProgression,
      logs,
      'standard',
      log1.completedExerciseIds,
      TODAY
    );
    const rec1 = applyXpReconciliation(comp1.updatedProgression, logs);
    const xpAfterBench1 = rec1.updatedProgression.xp;
    const badgesAfterBench1 = [...rec1.updatedProgression.unlockedBadges];

    // Intentional edit of benchmark on the same date through BenchmarkModal (bound by benchmark identity)
    const guard = evaluateBenchmarkSaveGuard(logs, TODAY, {
      editTarget: createWorkoutLogEditTarget(log1),
    });
    assert.equal(guard.allowed, true);
    assert.equal(guard.mode, 'update_existing');
    if (guard.mode !== 'update_existing') return;

    const res2 = makeBenchmarkResult(TODAY, { wallSitSeconds: 75, maxPushups: 24, notes: 'Ispravak vremena' });
    const bench2 = recordBenchmarkResult(res2, rec1.updatedProgression);
    assert.equal(bench2.newlyUnlockedBadges.length, 0);

    const log2 = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: res2,
      modeUsed: 'standard',
      existingBenchmarkLog: guard.existingLog,
    });
    logs = saveLogIntoArray(logs, log2);

    assert.equal(logs.length, 1);
    assert.equal(logs[0].workoutId, log1.workoutId);
    assert.equal(logs[0].completedAt, log1.completedAt);
    assert.equal(logs[0].performedExercises?.[0].actualCount, 75);
    assert.equal(logs[0].performedExercises?.[2].actualCount, 24);

    const rec2 = applyXpReconciliation(bench2.updatedProgression, logs);
    assert.equal(rec2.updatedProgression.xp, xpAfterBench1);
    assert.deepEqual(rec2.updatedProgression.unlockedBadges, badgesAfterBench1);
    assert.equal(rec2.updatedProgression.benchmarkHistory?.length, 1);
    assert.equal(rec2.updatedProgression.benchmarkHistory?.[0].wallSitSeconds, 75);
  });

  it('30–32. Uređivanje bilješke i pregled vježbi ne mijenjaju statuse vježbi i čuvaju sets, painEvents, RPE i executionQuality bez dupliciranja u normalized subcollections', () => {
    const todayState: TodayState = {
      ...makeEmptyTodayState(TODAY, STRENGTH_A_WORKOUT.id),
      completedExerciseIds: [EX_SQUAT.id],
      skippedExerciseIds: [EX_ROW.id],
      exerciseSets: {
        [EX_SQUAT.id]: [
          { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
          { setNumber: 2, status: 'completed', reps: 10, rir: 1 },
        ],
      },
      exerciseFeedback: {
        [EX_SQUAT.id]: {
          rpe: 8,
          executionQuality: 'solid',
          painEvents: [
            { location: 'hip', side: 'right', intensity: 3, onset: 'before_exercise' },
            { location: 'knee', side: 'left', intensity: 2, onset: 'during_exercise', setNumber: 2 },
          ],
        },
      },
    };

    const originalLog = buildReliableWorkoutLog({
      dateKey: TODAY,
      plannedWorkout: STRENGTH_A_WORKOUT,
      activeWorkout: STRENGTH_A_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState,
      difficulty: 'just_right',
      painRating: 2,
      userNotes: 'Originalna bilješka',
      durationMinutes: 25,
    });

    // Review view rendering does NOT mutate statuses
    const reviewHtml = renderToStaticMarkup(
      React.createElement(DailyWorkoutCard, {
        workout: STRENGTH_A_WORKOUT,
        completedExerciseIds: todayState.completedExerciseIds,
        skippedExerciseIds: todayState.skippedExerciseIds,
        exerciseReps: todayState.exerciseReps,
        exerciseSets: todayState.exerciseSets,
        onSelectExercise: () => {},
        onToggleExercise: () => {},
        onCompleteWorkout: () => {},
        isDadMode: false,
        isWorkoutAlreadyLogged: true,
        todayLog: originalLog,
        initialShowExerciseReview: true,
        onExitExerciseReview: () => {},
      })
    );
    assert.equal(reviewHtml.includes('Pregled zabilježenih vježbi'), true);
    assert.equal(reviewHtml.includes('Natrag na sažetak dana'), true);
    assert.equal(reviewHtml.includes('Preskočeno'), true);

    // Edit note only (even with empty TodayState on another device)
    const editedLog = buildReliableWorkoutLog({
      dateKey: TODAY,
      plannedWorkout: STRENGTH_A_WORKOUT,
      activeWorkout: STRENGTH_A_WORKOUT,
      modeUsed: 'standard',
      isVolumeReduced: false,
      isRetroactiveDate: false,
      todayState: makeEmptyTodayState(TODAY),
      difficulty: 'just_right',
      painRating: 2,
      userNotes: 'Nova bilješka',
      durationMinutes: 25,
      existingCompletedLog: originalLog,
    });

    const squatRow = editedLog.performedExercises?.find(r => r.exerciseId === EX_SQUAT.id);
    const rowRow = editedLog.performedExercises?.find(r => r.exerciseId === EX_ROW.id);
    assert.ok(squatRow && rowRow);
    assert.equal(squatRow.status, 'completed');
    assert.equal(rowRow.status, 'skipped');
    assert.equal(squatRow.sets?.length, 2);
    assert.equal(squatRow.painEvents?.length, 2);
    assert.equal(squatRow.rpe, 8);
    assert.equal(squatRow.executionQuality, 'solid');

    // Normalized Firestore round-trip produces exact non-duplicated subcollection counts
    const bundle = buildNormalizedWorkoutLogBundle(editedLog, 'uid_owner');
    assert.equal(bundle.performedExercises.length, 2);
    assert.equal(bundle.sets.length, 2);
    assert.equal(bundle.painEvents.length, 2);

    const reassembled = reassembleWorkoutLogFromSubcollections(
      bundle.parentDoc as Record<string, unknown>,
      {
        performedExercises: bundle.performedExercises.map(d => d.data as unknown as Record<string, unknown>),
        sets: bundle.sets.map(d => d.data as unknown as Record<string, unknown>),
        painEvents: bundle.painEvents.map(d => d.data as unknown as Record<string, unknown>),
      }
    );
    assert.equal(reassembled.performedExercises?.length, 2);
    assert.equal(reassembled.performedExercises?.[0].sets?.length, 2);
    assert.equal(reassembled.performedExercises?.[0].painEvents?.length, 2);
  });
});

// ===========================================================================
// E. Regresije (33–38)
// ===========================================================================

describe('Phase 5.6E – Regresije (Queue, Benchmark tip, Multiple logs, Sync merge)', () => {
  it('33. Standalone Tata Mode i dalje NE pomiče A/B/C/D Rolling Queue', () => {
    const strengthALog = makeLog({
      dateKey: YESTERDAY,
      type: 'strength_a',
      modeUsed: 'standard',
      completedExerciseIds: ['squat_bodyweight', 'glute_bridge', 'dead_bug'],
      performedExercises: [
        {
          exerciseId: 'squat_bodyweight',
          name: 'Čučanj',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          activityType: 'strength',
          primaryCategory: 'knee_dominant',
        },
        {
          exerciseId: 'glute_bridge',
          name: 'Glute bridge',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          activityType: 'strength',
          primaryCategory: 'hip_dominant',
        },
        {
          exerciseId: 'dead_bug',
          name: 'Dead bug',
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          activityType: 'strength',
          primaryCategory: 'gluteus',
        },
      ],
    });
    const baseLogs = [strengthALog];
    const queueBefore = computeStrengthQueueState(baseLogs, TOMORROW);

    const logsWithTata = [makeTataModeLog(TODAY), ...baseLogs];
    const queueAfter = computeStrengthQueueState(logsWithTata, TOMORROW);

    assert.equal(queueBefore.lastCompletedSlot, 'A');
    assert.equal(queueBefore.nextNaturalSlot, 'B');
    assert.equal(queueAfter.lastCompletedSlot, 'A');
    assert.equal(queueAfter.nextNaturalSlot, 'B');
  });

  it('34. Benchmark ostaje zaseban WorkoutLog tip (benchmark), ne A/B/C/D', () => {
    const benchLog = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: makeBenchmarkResult(TODAY),
      modeUsed: 'standard',
    });
    assert.equal(benchLog.type, 'benchmark');
    assert.equal(benchLog.plannedType, 'benchmark');

    const queue = computeStrengthQueueState([benchLog], TODAY);
    assert.equal(queue.lastCompletedSlot, null);
    assert.equal(queue.nextNaturalSlot, 'A');
  });

  it('35. Dvije aktivnosti istog dana stvaraju JEDNU dnevnu completion karticu s dodatnim zapisima unutra', () => {
    const mainLog = makeLog({ dateKey: TODAY, type: 'strength_b', title: 'Snaga B' });
    const tataLog = makeTataModeLog(TODAY, 'legacy_extra');
    const status = getDailyActivityStatus([tataLog, mainLog], TODAY);

    const html = renderToStaticMarkup(
      React.createElement(DailyCompletionCard, { activityStatus: status })
    );

    // Exactly one daily-completion-card section, with additional activities nested inside
    const cardMatches = html.match(/data-testid="daily-completion-card"/g) || [];
    assert.equal(cardMatches.length, 1);
    assert.equal(html.includes('data-testid="daily-additional-activities"'), true);
    assert.equal(html.includes('Dodatni zapisi danas (1)'), true);
    assert.equal(html.includes('Snaga B'), true);
    assert.equal(html.includes(tataLog.title), true);
  });

  it('36. Jučerašnja aktivnost ne zaključava današnji trening', () => {
    const logs = [
      makeLog({ dateKey: YESTERDAY, type: 'strength_c', status: 'completed' }),
      makeTataModeLog(YESTERDAY, '01'),
    ];
    const todayStatus = getDailyActivityStatus(logs, TODAY);
    assert.equal(todayStatus.status, 'no_activity');
    assert.equal(todayStatus.isDailyActivityLocked, false);
    assert.equal(getDailyCtaVisibility(todayStatus).showNewTrainingCta, true);
  });

  it('37. Postojeći v1 / legacy completed logovi ostaju kompatibilni s getDailyActivityStatus i XP ključevima', () => {
    const legacyV1Log: WorkoutLog = {
      dateKey: TODAY,
      workoutId: 'old_strength_1',
      title: 'Stari Trening Snage',
      type: 'calisthenics',
      status: 'completed',
      completedAt: `${TODAY}T12:00:00.000Z`,
      durationMinutes: 20,
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: 'Legacy zapis',
      completedExerciseIds: ['ex1', 'ex2'],
    };

    const status = getDailyActivityStatus([legacyV1Log], TODAY);
    assert.equal(status.status, 'completed_training');
    assert.equal(status.primaryLog?.title, 'Stari Trening Snage');
    assert.equal(getWorkoutLogKey(legacyV1Log), `${TODAY}__old_strength_1`);

    const xpCheck = applyXpReconciliation(makeFreshProgression(), [legacyV1Log]);
    assert.ok(xpCheck.updatedProgression.xp > 0);
  });

  it('38. Sync merge (mergeCloudAndLocalData) ne stvara duple logove za isti dateKey + workoutId', () => {
    const localProg = makeFreshProgression();
    const localLog = makeLog({ dateKey: TODAY, workoutId: `strength_a_${TODAY}`, userNotes: 'Lokalno' });
    const cloudLog = makeLog({ dateKey: TODAY, workoutId: `strength_a_${TODAY}`, userNotes: 'Cloud ažuriranje' });

    const merged = mergeCloudAndLocalData(
      localProg,
      [localLog],
      makeEmptyTodayState(TODAY),
      localProg,
      [cloudLog],
      null,
      { asOfDateKey: TODAY }
    );

    const todayMatches = merged.workoutLogs.filter(
      l => l.dateKey === TODAY && l.workoutId === `strength_a_${TODAY}`
    );
    assert.equal(todayMatches.length, 1);
    assert.equal(getDailyActivityStatus(merged.workoutLogs, TODAY).status, 'completed_training');
  });

  it('39. Bonus edge case: DailyWorkoutCard u skipped stanju NE prikazuje poruku da je trening završen', () => {
    const skippedLog = makeLog({
      dateKey: TODAY,
      type: 'strength_a',
      status: 'skipped',
      durationMinutes: 0,
      completedExerciseIds: [],
    });
    const html = renderToStaticMarkup(
      React.createElement(DailyWorkoutCard, {
        workout: STRENGTH_A_WORKOUT,
        completedExerciseIds: [],
        exerciseReps: {},
        onSelectExercise: () => {},
        onToggleExercise: () => {},
        onCompleteWorkout: () => {},
        isDadMode: false,
        isWorkoutAlreadyLogged: true,
        todayLog: skippedLog,
      })
    );
    assert.equal(html.includes('data-testid="daily-skipped-card"'), true);
    assert.equal(html.includes('Današnji trening je preskočen'), true);
    assert.equal(html.includes('Današnja aktivnost je završena'), false);
  });
});

// ===========================================================================
// F. Phase 5.6.1 – Identity-bound Save Guard & Deterministic mainSlotLog
// ===========================================================================

describe('Phase 5.6.1 – Identity-bound Save Guard i deterministički mainSlotLog', () => {
  it('1. Novi completion modal otvoren prije spremanja benchmarka: stari modal NE smije ažurirati benchmark', () => {
    const benchLog = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: makeBenchmarkResult(TODAY, { wallSitSeconds: 70, notes: 'Čisti benchmark.' }),
      modeUsed: 'standard',
      nowIso: `${TODAY}T09:30:00.000Z`,
    });
    const logsAfterBenchmark = [benchLog];

    // Modal was opened as a NEW workout (editTarget: null) before benchmark was saved
    const existingBound = resolveExistingLogForEditTarget(logsAfterBenchmark, null);
    assert.equal(existingBound, undefined);

    const guard = evaluateMainWorkoutSaveGuard(logsAfterBenchmark, TODAY, {
      editTarget: null,
    });
    assert.equal(guard.allowed, false);
    assert.equal(guard.mode, 'blocked');
    if (!guard.allowed) {
      assert.equal(guard.reason, 'completed_training');
    }
  });

  it('2. Novi completion modal otvoren prije spremanja kardio aktivnosti: stari modal NE smije ažurirati kardio zapis', () => {
    const cardioLog = makeLog({
      dateKey: TODAY,
      workoutId: `running_${TODAY}`,
      type: 'running',
      title: 'Lagano trčanje 5 km',
      durationMinutes: 30,
      userNotes: 'Odličan tempo',
      metrics: { actualDistanceKm: 5, actualDurationSec: 1800 },
    });

    const existingBound = resolveExistingLogForEditTarget([cardioLog], null);
    assert.equal(existingBound, undefined);

    const guard = evaluateMainWorkoutSaveGuard([cardioLog], TODAY, { editTarget: null });
    assert.equal(guard.allowed, false);
    assert.equal(guard.mode, 'blocked');
    if (!guard.allowed) {
      assert.equal(guard.reason, 'completed_training');
    }
  });

  it('3. Namjerno uređivanje istog postojećeg treninga (isti dateKey + workoutId + type): dopušteno', () => {
    const strengthLog = makeLog({
      dateKey: TODAY,
      workoutId: `strength_a_${TODAY}`,
      type: 'strength_a',
      userNotes: 'Prva bilješka',
    });
    const editTarget = createWorkoutLogEditTarget(strengthLog);

    const resolved = resolveExistingLogForEditTarget([strengthLog], editTarget);
    assert.equal(resolved?.workoutId, strengthLog.workoutId);

    const guard = evaluateMainWorkoutSaveGuard([strengthLog], TODAY, { editTarget });
    assert.equal(guard.allowed, true);
    assert.equal(guard.mode, 'update_existing');
    if (guard.mode === 'update_existing') {
      assert.equal(guard.existingLog.workoutId, strengthLog.workoutId);
      assert.equal(guard.existingLog.dateKey, TODAY);
    }
  });

  it('4. Namjerno uređivanje benchmarka kroz BenchmarkModal dopušteno, a kroz generički completion modal strogo zabranjeno', () => {
    const benchLog = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: makeBenchmarkResult(TODAY, { wallSitSeconds: 65, maxPushups: 22 }),
      modeUsed: 'standard',
    });
    const benchEditTarget = createWorkoutLogEditTarget(benchLog);

    // Allowed exclusively through BenchmarkModal guard
    const benchGuard = evaluateBenchmarkSaveGuard([benchLog], TODAY, {
      editTarget: benchEditTarget,
    });
    assert.equal(benchGuard.allowed, true);
    assert.equal(benchGuard.mode, 'update_existing');
    if (benchGuard.mode === 'update_existing') {
      assert.equal(benchGuard.existingLog.workoutId, benchLog.workoutId);
    }

    // Strictly blocked through generic WorkoutCompletionModal guard & resolver
    assert.equal(resolveExistingLogForEditTarget([benchLog], benchEditTarget), undefined);
    const genericGuard = evaluateMainWorkoutSaveGuard([benchLog], TODAY, {
      editTarget: benchEditTarget,
    });
    assert.equal(genericGuard.allowed, false);
    assert.equal(genericGuard.mode, 'blocked');
    if (!genericGuard.allowed) {
      assert.equal(genericGuard.reason, 'benchmark_modal_required');
    }
  });

  it('5. Identitet postojećeg zapisa promijenjen nakon otvaranja modala: spremanje blokirano (i za glavni i za benchmark modal)', () => {
    const originalStrength = makeLog({
      dateKey: TODAY,
      workoutId: `strength_a_${TODAY}`,
      type: 'strength_a',
    });
    const boundTarget = createWorkoutLogEditTarget(originalStrength);

    // Meanwhile, original log was replaced by a different activity (e.g., mobility or benchmark or different workoutId)
    const replacedByMobility = makeLog({
      dateKey: TODAY,
      workoutId: `hip_mobility_${TODAY}`,
      type: 'hip_mobility',
      title: 'Mobilnost kukova',
    });

    assert.equal(resolveExistingLogForEditTarget([replacedByMobility], boundTarget), undefined);

    const guardAfterReplace = evaluateMainWorkoutSaveGuard([replacedByMobility], TODAY, {
      editTarget: boundTarget,
    });
    assert.equal(guardAfterReplace.allowed, false);
    assert.equal(guardAfterReplace.mode, 'blocked');
    if (!guardAfterReplace.allowed) {
      assert.equal(guardAfterReplace.reason, 'edit_target_mismatch');
    }

    // Also blocked if same workoutId somehow changed type to benchmark or another workout type
    const mutatedTypeLog = makeLog({
      dateKey: TODAY,
      workoutId: originalStrength.workoutId,
      type: 'running',
    });
    const guardAfterTypeDrift = evaluateMainWorkoutSaveGuard([mutatedTypeLog], TODAY, {
      editTarget: boundTarget,
    });
    assert.equal(guardAfterTypeDrift.allowed, false);
    if (!guardAfterTypeDrift.allowed) {
      assert.equal(guardAfterTypeDrift.reason, 'edit_target_mismatch');
    }

    // Benchmark modal opened for edit, then benchmark log was replaced by different workoutId or non-benchmark
    const benchLog1 = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: makeBenchmarkResult(TODAY),
      modeUsed: 'standard',
    });
    const benchTarget = createWorkoutLogEditTarget(benchLog1);
    const benchGuardMismatch = evaluateBenchmarkSaveGuard([replacedByMobility], TODAY, {
      editTarget: benchTarget,
    });
    assert.equal(benchGuardMismatch.allowed, false);
    if (!benchGuardMismatch.allowed) {
      assert.equal(benchGuardMismatch.reason, 'edit_target_mismatch');
    }

    // New BenchmarkModal opened before another benchmark arrived on same date -> blocked
    const newBenchGuard = evaluateBenchmarkSaveGuard([benchLog1], TODAY, { editTarget: null });
    assert.equal(newBenchGuard.allowed, false);
    if (!newBenchGuard.allowed) {
      assert.equal(newBenchGuard.reason, 'completed_training');
    }
  });

  it('6. Benchmark rezultati i benchmark bilješka ostaju 100% netaknuti nakon odbijenog generičkog spremanja', () => {
    const initialProg = makeFreshProgression();
    const benchResult = makeBenchmarkResult(TODAY, {
      wallSitSeconds: 82,
      plankSeconds: 74,
      maxPushups: 26,
      upperBackHoldSeconds: 58,
      notes: 'Osobni rekord bez boli.',
    });
    const benchOutcome = recordBenchmarkResult(benchResult, initialProg);
    const savedBenchLog = buildBenchmarkWorkoutLog({
      dateKey: TODAY,
      result: benchResult,
      modeUsed: 'standard',
      nowIso: `${TODAY}T10:00:00.000Z`,
    });
    let logs = saveLogIntoArray([], savedBenchLog);
    const snapshotBefore = JSON.stringify(logs[0]);

    // Stale generic completion modal (opened before benchmark, editTarget === null) tries to save
    const tryGenericSave = (currentLogs: WorkoutLog[]): WorkoutLog[] => {
      const staleGuard = evaluateMainWorkoutSaveGuard(currentLogs, TODAY, { editTarget: null });
      if (!staleGuard.allowed) return currentLogs;
      const overwritten = buildReliableWorkoutLog({
        dateKey: TODAY,
        plannedWorkout: STRENGTH_A_WORKOUT,
        activeWorkout: STRENGTH_A_WORKOUT,
        modeUsed: 'standard',
        isVolumeReduced: false,
        isRetroactiveDate: false,
        todayState: makeEmptyTodayState(TODAY),
        difficulty: 'too_hard',
        painRating: 4,
        userNotes: 'Slučajna zamjena bilješke',
        durationMinutes: 40,
        existingCompletedLog: staleGuard.existingLog,
      });
      return saveLogIntoArray(currentLogs, overwritten);
    };

    assert.equal(evaluateMainWorkoutSaveGuard(logs, TODAY, { editTarget: null }).allowed, false);
    logs = tryGenericSave(logs);

    assert.equal(logs.length, 1);
    assert.equal(JSON.stringify(logs[0]), snapshotBefore);
    assert.equal(logs[0].userNotes.includes('Osobni rekord bez boli.'), true);
    assert.equal(logs[0].performedExercises?.[0].actualCount, 82);
    assert.equal(logs[0].performedExercises?.[1].actualCount, 74);
    assert.equal(logs[0].performedExercises?.[2].actualCount, 26);
    assert.equal(logs[0].performedExercises?.[3].actualCount, 58);
    assert.equal(benchOutcome.updatedProgression.benchmarkHistory?.[0].wallSitSeconds, 82);
    assert.equal(
      benchOutcome.updatedProgression.benchmarkHistory?.[0].notes,
      'Osobni rekord bez boli.'
    );
  });

  it('P2: Readiness draft re-derives from the active date assessment and resets cleanly for a new date', () => {
    const previous = {
      dateKey: TODAY,
      sleepHours24h: 2.5,
      sleepQuality: 'terrible',
      energyLevel: 'exhausted',
      jointOrSpinePain: 'severe',
      muscleSoreness: 'moderate',
      level: 'red',
      timestamp: `${TODAY}T06:00:00.000Z`,
    } as any;
    const next = {
      dateKey: TOMORROW,
      sleepHours24h: 8,
      sleepQuality: 'good',
      energyLevel: 'good',
      jointOrSpinePain: 'none',
      muscleSoreness: 'none',
      level: 'green',
      timestamp: `${TOMORROW}T06:00:00.000Z`,
    } as any;

    assert.deepEqual(deriveReadinessFormValues(previous), {
      sleepBucketId: 'under3',
      energy: 'exhausted',
      jointPain: 'severe',
      muscleSoreness: 'moderate',
    });
    const nextDraft = deriveReadinessFormValues(next, TOMORROW);
    assert.deepEqual(nextDraft, {
      sleepBucketId: 'over7_5',
      energy: 'good',
      jointPain: 'none',
      muscleSoreness: 'none',
    });
    assert.deepEqual(deriveReadinessFormValues(previous, TOMORROW), {
      sleepBucketId: '4_5to6',
      energy: 'average',
      jointPain: 'none',
      muscleSoreness: 'none',
    }, 'a previous-date assessment must not seed the active date form');
    const saved = buildDeterministicDailyReadiness({
      sleepBucketId: nextDraft.sleepBucketId,
      energyLevel: nextDraft.energy,
      jointOrSpinePain: nextDraft.jointPain,
      muscleSoreness: nextDraft.muscleSoreness,
      isHealthProfile: true,
    }, TOMORROW, `${TOMORROW}T06:05:00.000Z`);
    assert.equal(saved.dateKey, TOMORROW);
    assert.equal(saved.level, 'green');
  });

  it('P2: primary log and historical workout selection are stable across same-time multi-session ordering', () => {
    const sessionA = makeLog({
      dateKey: TODAY,
      workoutId: 'same_workout_id',
      sessionId: 'session-a',
      type: 'strength_a',
      completedAt: `${TODAY}T10:00:00.000Z`,
    });
    const sessionB = makeLog({
      dateKey: TODAY,
      workoutId: 'same_workout_id',
      sessionId: 'session-b',
      type: 'strength_b',
      completedAt: `${TODAY}T10:00:00.000Z`,
    });

    const forward = getDailyActivityStatus([sessionB, sessionA], TODAY);
    const reverse = getDailyActivityStatus([sessionA, sessionB], TODAY);
    assert.equal(forward.primaryLog?.sessionId, 'session-a');
    assert.equal(reverse.primaryLog?.sessionId, 'session-a');
    assert.equal(forward.mainSlotLog?.sessionId, 'session-a');
    assert.equal(reverse.mainSlotLog?.sessionId, 'session-a');

    const progression = makeFreshProgression();
    const historicalForward = generateWorkoutForDate(TODAY, TOMORROW, progression, [sessionB, sessionA]);
    const historicalReverse = generateWorkoutForDate(TODAY, TOMORROW, progression, [sessionA, sessionB]);
    assert.equal(historicalForward.type, 'strength_a');
    assert.equal(historicalReverse.type, 'strength_a');
  });

  it('7. mainSlotLog deterministički bira completed -> rest_day -> skipped -> null neovisno o redoslijedu ulaznog niza', () => {
    const completedMain = makeLog({
      dateKey: TODAY,
      workoutId: `strength_a_${TODAY}`,
      type: 'strength_a',
      status: 'completed',
    });
    const restDayLog = makeLog({
      dateKey: TODAY,
      workoutId: `rest_${TODAY}`,
      type: 'recovery_choice',
      status: 'rest_day',
      durationMinutes: 0,
      completedExerciseIds: [],
    });
    const skippedLog = makeLog({
      dateKey: TODAY,
      workoutId: `strength_b_${TODAY}`,
      type: 'strength_b',
      status: 'skipped',
      durationMinutes: 0,
      completedExerciseIds: [],
    });
    const tataLog = makeTataModeLog(TODAY, '01');

    // Completed always beats skipped and rest_day regardless of array order
    assert.equal(
      getDailyActivityStatus([skippedLog, completedMain], TODAY).mainSlotLog?.workoutId,
      completedMain.workoutId
    );
    assert.equal(
      getDailyActivityStatus([completedMain, skippedLog], TODAY).mainSlotLog?.workoutId,
      completedMain.workoutId
    );
    assert.equal(
      getDailyActivityStatus([restDayLog, completedMain], TODAY).mainSlotLog?.workoutId,
      completedMain.workoutId
    );
    assert.equal(
      getDailyActivityStatus([skippedLog, restDayLog, tataLog, completedMain], TODAY).mainSlotLog
        ?.workoutId,
      completedMain.workoutId
    );

    // Rest day always beats skipped regardless of array order
    assert.equal(
      getDailyActivityStatus([skippedLog, restDayLog], TODAY).mainSlotLog?.workoutId,
      restDayLog.workoutId
    );
    assert.equal(
      getDailyActivityStatus([restDayLog, skippedLog], TODAY).mainSlotLog?.workoutId,
      restDayLog.workoutId
    );

    // Skipped chosen when neither completed non-Tata nor rest_day exists
    assert.equal(
      getDailyActivityStatus([tataLog, skippedLog], TODAY).mainSlotLog?.workoutId,
      skippedLog.workoutId
    );

    // Standalone Tata Mode alone still leaves mainSlotLog === null
    assert.equal(getDailyActivityStatus([tataLog], TODAY).mainSlotLog, null);
  });
});
