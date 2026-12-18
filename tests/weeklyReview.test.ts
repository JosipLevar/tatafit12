import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PerformedExerciseRecord,
  UserProgression,
  WorkoutLog,
  WorkoutType,
} from '../src/types/workout';
import { getDefaultProgression } from '../src/utils/storage';
import {
  acceptChallenge,
  reconcileChallengesAndXp,
} from '../src/utils/challengeEngine';
import {
  computeWeeklyReview,
  getWeeklyReviewWindow,
} from '../src/utils/weeklyReviewEngine';

function makeMigratedProgression(xpBaseline = 500): UserProgression {
  const def = getDefaultProgression('joza');
  return {
    ...def,
    xp: xpBaseline,
    xpBaseline,
    xpLedger: {},
    xpLegacyLogKeys: [],
    xpLegacyCutoffDate: '2026-10-31',
    xpMigratedAt: '2026-11-01T00:00:00.000Z',
    challengeState: { active: [], history: [] },
  };
}

function makeConfirmedLog(
  dateKey: string,
  workoutId: string,
  type: WorkoutType,
  exercises: Array<string | (Partial<PerformedExerciseRecord> & { exerciseId: string })>,
  overrides: Partial<WorkoutLog> = {}
): WorkoutLog {
  const performedExercises: PerformedExerciseRecord[] = exercises.map(item => {
    if (typeof item === 'string') {
      return {
        exerciseId: item,
        name: item,
        status: 'completed',
      };
    }
    return {
      name: item.name || item.exerciseId,
      status: item.status || 'completed',
      ...item,
    };
  });

  const plannedExerciseIds = performedExercises.map(e => e.exerciseId);
  const completedExerciseIds = performedExercises
    .filter(e => e.status === 'completed')
    .map(e => e.exerciseId);

  return {
    schemaVersion: 2,
    dateKey,
    workoutId,
    type,
    title: workoutId,
    completedAt: `${dateKey}T18:00:00.000Z`,
    durationMinutes: 35,
    status: 'completed',
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    modeUsed: 'standard',
    plannedExerciseIds,
    completedExerciseIds,
    performedExercises,
    sessionConfirmedWithoutExerciseTracking: false,
    ...overrides,
  };
}

test('W1: Compares last 7 days vs previous 7 days (activities, active days, reliable duration, and weekOffset)', () => {
  const prog = makeMigratedProgression();
  const logs: WorkoutLog[] = [
    // Previous 7d window (2026-12-05 .. 2026-12-11): 2 activities on 2 days, 70 min total
    makeConfirmedLog(
      '2026-12-06',
      'str_a_prev',
      'strength_a',
      ['split_squat', 'glute_bridge_march'],
      { durationMinutes: 40 }
    ),
    makeConfirmedLog(
      '2026-12-09',
      'hip_prev',
      'hip_mobility',
      ['hip_90_90_switches', 'hip_cars'],
      { durationMinutes: 30 }
    ),
    // Current 7d window (2026-12-12 .. 2026-12-18): 3 activities on 2 days, 95 min total
    makeConfirmedLog(
      '2026-12-13',
      'str_b_curr',
      'strength_b',
      ['pushup_standard', 'band_row_standing'],
      { durationMinutes: 35 }
    ),
    makeConfirmedLog(
      '2026-12-13',
      'spine_curr',
      'spine_thoracic',
      ['thoracic_open_book', 'cat_cow_segmental'],
      { durationMinutes: 20 }
    ),
    makeConfirmedLog(
      '2026-12-16',
      'str_c_curr',
      'strength_c',
      ['split_squat', 'pushup_standard', 'band_row_standing'],
      { durationMinutes: 40 }
    ),
  ];

  const report = computeWeeklyReview(prog, logs, '2026-12-18');

  assert.equal(report.window.startDateKey, '2026-12-12');
  assert.equal(report.window.endDateKey, '2026-12-18');
  assert.equal(report.window.prevStartDateKey, '2026-12-05');
  assert.equal(report.window.prevEndDateKey, '2026-12-11');

  assert.equal(report.activity.current.confirmedActivities, 3);
  assert.equal(report.activity.current.activeDays, 2);
  assert.equal(report.activity.current.totalDurationMinutes, 95);
  assert.equal(report.activity.previous.confirmedActivities, 2);
  assert.equal(report.activity.previous.activeDays, 2);
  assert.equal(report.activity.previous.totalDurationMinutes, 70);

  assert.equal(report.activity.activitiesDelta, 1);
  assert.equal(report.activity.activeDaysDelta, 0);
  assert.equal(report.activity.durationMinutesDelta, 25);
  assert.equal(report.activity.trend, 'up');

  // Dynamic previous-week inspection via weekOffset = 1 (zero extra storage)
  const prevWeekReport = computeWeeklyReview(prog, logs, '2026-12-18', { weekOffset: 1 });
  assert.equal(prevWeekReport.window.startDateKey, '2026-12-05');
  assert.equal(prevWeekReport.window.endDateKey, '2026-12-11');
  assert.equal(prevWeekReport.activity.current.confirmedActivities, 2);
  assert.equal(prevWeekReport.activity.current.totalDurationMinutes, 70);
  assert.equal(prevWeekReport.activity.previous.confirmedActivities, 0);
});

test('W2: Evaluates all 5 development pillars from Training Balance Engine and highlights strongest/weakest', () => {
  const prog = makeMigratedProgression();
  const logs: WorkoutLog[] = [
    // Current 7d: Strength (2x), Hip Mobility (1x), Cardio (1x); Spine & Movement Skills missing
    makeConfirmedLog('2026-12-12', 'str_a_1', 'strength_a', ['split_squat', 'glute_bridge_march']),
    makeConfirmedLog('2026-12-15', 'str_b_1', 'strength_b', ['pushup_standard', 'band_row_standing']),
    makeConfirmedLog('2026-12-16', 'hip_1', 'hip_mobility', ['hip_90_90_switches', 'hip_cars']),
    {
      schemaVersion: 2,
      dateKey: '2026-12-17',
      workoutId: 'run_1',
      type: 'running',
      title: 'Lagano trčanje',
      completedAt: '2026-12-17T17:00:00.000Z',
      durationMinutes: 30,
      status: 'completed',
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [],
      modeUsed: 'standard',
      metrics: { actualDistanceKm: 4.5, actualDurationSec: 1800 },
    },
  ];

  const report = computeWeeklyReview(prog, logs, '2026-12-18');
  assert.equal(report.pillars.pillars.length, 5);

  const byDomain = Object.fromEntries(report.pillars.pillars.map(p => [p.domain, p]));
  assert.ok(byDomain.strength_muscular.currentSessions7d > 0);
  assert.ok(byDomain.hip_mobility_resilience.currentSessions7d > 0);
  assert.ok(byDomain.cardiovascular_fitness.currentSessions7d > 0);
  assert.ok(
    byDomain.spine_thoracic_resilience.status === 'neglected' ||
      byDomain.spine_thoracic_resilience.status === 'underrepresented'
  );
  assert.equal(byDomain.movement_skills.currentSessions7d, 0);
  assert.equal(byDomain.movement_skills.status, 'neglected');

  assert.equal(report.pillars.mostRepresented?.domain, 'strength_muscular');
  assert.equal(report.pillars.leastRepresented?.domain, 'movement_skills');
  assert.ok(report.pillars.underrepresentedDomains.includes('spine_thoracic_resilience'));
  assert.ok(report.pillars.underrepresentedDomains.includes('movement_skills'));
});

test('W3: Strictly ignores unconfirmed, skipped, and rest_day logs', () => {
  const prog = makeMigratedProgression();
  const logs: WorkoutLog[] = [
    // Skipped log
    makeConfirmedLog('2026-12-13', 'skipped_a', 'strength_a', ['split_squat'], {
      status: 'skipped',
    }),
    // Rest day log
    {
      schemaVersion: 2,
      dateKey: '2026-12-14',
      workoutId: 'rest_1',
      type: 'recovery_choice',
      title: 'Pametan Odmor',
      completedAt: '2026-12-14T12:00:00.000Z',
      durationMinutes: 0,
      status: 'rest_day',
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      completedExerciseIds: [],
    },
    // Unconfirmed workout (completed status, but sessionConfirmedWithoutExerciseTracking + 0 confirmed exercises)
    {
      schemaVersion: 2,
      dateKey: '2026-12-15',
      workoutId: 'unconf_b',
      type: 'strength_b',
      title: 'Nepotvrđeni trening B',
      completedAt: '2026-12-15T19:00:00.000Z',
      durationMinutes: 40,
      status: 'completed',
      painRating: 1,
      difficultyFeedback: 'just_right',
      userNotes: '',
      modeUsed: 'standard',
      plannedExerciseIds: ['pushup_standard', 'band_row_standing'],
      completedExerciseIds: [],
      performedExercises: [
        { exerciseId: 'pushup_standard', name: 'Sklekovi', status: 'unconfirmed' },
        { exerciseId: 'band_row_standing', name: 'Veslanje', status: 'unconfirmed' },
      ],
      sessionConfirmedWithoutExerciseTracking: true,
    },
  ];

  const report = computeWeeklyReview(prog, logs, '2026-12-18');
  assert.equal(report.activity.current.confirmedActivities, 0);
  assert.equal(report.activity.current.activeDays, 0);
  assert.equal(report.activity.current.totalDurationMinutes, null);
  assert.equal(report.pillars.coveredPillarsCount, 0);
  assert.equal(report.xpAndChallenges.xpEarned7d, 0);
});

test('W4: Exercise progression requires comparable recorded metrics (never fabricated from bare checkboxes)', () => {
  const prog = makeMigratedProgression();

  // Case A: Repeated workout with bare completed checkboxes (NO sets, reps, RPE, or quality)
  const bareLogs: WorkoutLog[] = [
    makeConfirmedLog('2026-12-08', 'str_b_1', 'strength_b', ['pushup_standard', 'band_row_standing']),
    makeConfirmedLog('2026-12-15', 'str_b_2', 'strength_b', ['pushup_standard', 'band_row_standing']),
  ];
  const bareReport = computeWeeklyReview(prog, bareLogs, '2026-12-18');
  assert.equal(bareReport.exerciseProgression.hasComparableData, false);
  assert.equal(bareReport.exerciseProgression.items.length, 0);
  assert.ok(bareReport.exerciseProgression.unavailableReasonHr?.includes('nije moguće procijeniti'));

  // Case B: Comparable recorded sets/reps/RPE + pain caution
  const evidencedLogs: WorkoutLog[] = [
    makeConfirmedLog('2026-12-08', 'str_b_1', 'strength_b', [
      {
        exerciseId: 'pushup_standard',
        name: 'Sklekovi',
        status: 'completed',
        completedSets: 3,
        actualCount: 10,
        rpe: 8,
        executionQuality: 'solid',
        painRating: 1,
      },
      {
        exerciseId: 'band_row_standing',
        name: 'Veslanje elastičnom trakom',
        status: 'completed',
        completedSets: 3,
        actualCount: 12,
        rpe: 7,
        executionQuality: 'clean',
        painRating: 1,
      },
    ]),
    makeConfirmedLog('2026-12-15', 'str_b_2', 'strength_b', [
      {
        exerciseId: 'pushup_standard',
        name: 'Sklekovi',
        status: 'completed',
        completedSets: 3,
        actualCount: 12,
        rpe: 7,
        executionQuality: 'clean',
        painRating: 1,
      },
      {
        exerciseId: 'band_row_standing',
        name: 'Veslanje elastičnom trakom',
        status: 'completed',
        completedSets: 3,
        actualCount: 10,
        rpe: 9,
        executionQuality: 'compromised',
        painRating: 4,
      },
    ]),
  ];

  const evidencedReport = computeWeeklyReview(prog, evidencedLogs, '2026-12-18');
  assert.equal(evidencedReport.exerciseProgression.hasComparableData, true);
  assert.equal(evidencedReport.exerciseProgression.items.length, 2);

  const pushup = evidencedReport.exerciseProgression.items.find(
    i => i.exerciseId === 'pushup_standard'
  );
  const row = evidencedReport.exerciseProgression.items.find(
    i => i.exerciseId === 'band_row_standing'
  );
  assert.equal(pushup?.status, 'improved');
  assert.equal(pushup?.previousCount, 10);
  assert.equal(pushup?.latestCount, 12);
  assert.equal(row?.status, 'caution');
  assert.equal(row?.latestPainRating, 4);
});

test('W5: Calculates 7-day XP, level progress, and completed/active challenges without double-counting', () => {
  let prog = makeMigratedProgression(500);
  const logs: WorkoutLog[] = [
    makeConfirmedLog('2026-12-14', 'hip_1', 'hip_mobility', ['hip_90_90_switches', 'hip_cars']),
    makeConfirmedLog('2026-12-16', 'hip_2', 'hip_mobility', ['hip_90_90_switches', 'hip_cars']),
    makeConfirmedLog('2026-12-17', 'str_a_1', 'strength_a', ['split_squat', 'glute_bridge_march']),
  ];

  // Accept Free Hips (completes on 2nd hip_mobility = +80 XP) and Strength Base (remains active 1/3)
  prog = acceptChallenge(prog, [], 'free_hips', '2026-12-13').updatedProgression;
  prog = acceptChallenge(prog, [], 'strength_base', '2026-12-13').updatedProgression;
  prog = reconcileChallengesAndXp(prog, logs, '2026-12-18').updatedProgression;

  // Intentionally pass duplicate copies of the exact same WorkoutLog to verify zero double-counting
  const duplicatedLogs = [...logs, { ...logs[0] }, { ...logs[1] }];
  const report = computeWeeklyReview(prog, duplicatedLogs, '2026-12-18');

  // Expected XP in 7d:
  // hip_1 (65) + hip_2 (65) + str_a_1 (120) = 250 activity XP + free_hips (80) = 330 XP
  assert.equal(report.xpAndChallenges.activityXp7d, 250);
  assert.equal(report.xpAndChallenges.challengeXp7d, 80);
  assert.equal(report.xpAndChallenges.xpEarned7d, 330);
  assert.equal(report.xpAndChallenges.levelInfo.totalXp, 500 + 330);
  assert.equal(report.xpAndChallenges.levelInfo.level, 3); // L3 starts at 720

  assert.equal(report.xpAndChallenges.completedChallengesInWindow.length, 1);
  assert.equal(report.xpAndChallenges.completedChallengesInWindow[0].challengeId, 'free_hips');
  assert.equal(report.xpAndChallenges.completedChallengesInWindow[0].xpReward, 80);

  assert.equal(report.xpAndChallenges.activeChallenges.length, 1);
  assert.equal(report.xpAndChallenges.activeChallenges[0].challengeId, 'strength_base');
  assert.equal(report.xpAndChallenges.activeChallenges[0].progress, 1);
  assert.equal(report.xpAndChallenges.activeChallenges[0].target, 3);
});

test('W6: Generates concrete next-week recommendation factoring in underrepresented pillars, Rolling Queue slot, and pain', () => {
  const prog = makeMigratedProgression();

  // Scenario A: Only Strength A completed -> next Rolling Queue slot must be B, underrepresented pillar highlighted
  const logsA: WorkoutLog[] = [
    makeConfirmedLog('2026-12-16', 'str_a_1', 'strength_a', [
      'split_squat',
      'glute_bridge_march',
      'single_leg_rdl',
    ]),
  ];
  const reportA = computeWeeklyReview(prog, logsA, '2026-12-18');
  assert.equal(reportA.recommendation.nextStrengthSlot, 'B');
  assert.equal(reportA.recommendation.hasPainCaution, false);
  assert.ok(reportA.recommendation.focusPillar !== null);
  assert.ok(reportA.recommendation.actionStepsHr.length >= 2);
  assert.ok(
    reportA.recommendation.headlineHr.includes('B ·') ||
      reportA.recommendation.actionStepsHr.some(s => s.includes('B ·'))
  );

  // Scenario B: High pain feedback (4/5) triggers concrete pain-aware recommendation
  const logsPain: WorkoutLog[] = [
    makeConfirmedLog(
      '2026-12-17',
      'str_b_pain',
      'strength_b',
      ['pushup_standard', 'band_row_standing'],
      { painRating: 4, metrics: { soreAreas: ['donja leđa'] } }
    ),
  ];
  const reportPain = computeWeeklyReview(prog, logsPain, '2026-12-18');
  assert.equal(reportPain.recommendation.hasPainCaution, true);
  assert.ok(reportPain.recommendation.headlineHr.toLowerCase().includes('donja leđa'));
  assert.equal(reportPain.recommendation.nextStrengthSlot, 'C');
});

test('W7: Gracefully handles empty weeks and activities missing reliable duration', () => {
  const prog = makeMigratedProgression(0);

  // Completely empty history
  const emptyReport = computeWeeklyReview(prog, [], '2026-12-18');
  assert.equal(emptyReport.activity.current.confirmedActivities, 0);
  assert.equal(emptyReport.activity.current.totalDurationMinutes, null);
  assert.equal(emptyReport.activity.trend, 'no_activity');
  assert.equal(emptyReport.pillars.mostRepresented, null);
  assert.equal(emptyReport.exerciseProgression.hasComparableData, false);
  assert.equal(emptyReport.recommendation.nextStrengthSlot, 'A');
  assert.ok(emptyReport.recommendation.actionStepsHr.length >= 2);

  // Confirmed workout with durationMinutes: 0 and no actualDurationSec -> must NOT invent duration
  const noDurationLog = makeConfirmedLog(
    '2026-12-16',
    'str_a_nodur',
    'strength_a',
    ['split_squat', 'glute_bridge_march'],
    { durationMinutes: 0, metrics: undefined }
  );
  const noDurReport = computeWeeklyReview(prog, [noDurationLog], '2026-12-18');
  assert.equal(noDurReport.activity.current.confirmedActivities, 1);
  assert.equal(noDurReport.activity.current.hasReliableDuration, false);
  assert.equal(noDurReport.activity.current.totalDurationMinutes, null);
});

test('W8: Correctly handles month and year boundary transitions', () => {
  const prog = makeMigratedProgression();

  // Year boundary: asOf = 2027-01-03 -> current: 2026-12-28 .. 2027-01-03, prev: 2026-12-21 .. 2026-12-27
  const yearWin = getWeeklyReviewWindow('2027-01-03', 0);
  assert.equal(yearWin.startDateKey, '2026-12-28');
  assert.equal(yearWin.endDateKey, '2027-01-03');
  assert.equal(yearWin.prevStartDateKey, '2026-12-21');
  assert.equal(yearWin.prevEndDateKey, '2026-12-27');

  const yearLogs: WorkoutLog[] = [
    makeConfirmedLog('2026-12-24', 'prev_xmas', 'strength_a', ['split_squat', 'glute_bridge_march']),
    makeConfirmedLog('2026-12-30', 'curr_nye', 'strength_b', ['pushup_standard', 'band_row_standing']),
    makeConfirmedLog('2027-01-02', 'curr_ny', 'hip_mobility', ['hip_90_90_switches', 'hip_cars']),
  ];
  const yearReport = computeWeeklyReview(prog, yearLogs, '2027-01-03');
  assert.equal(yearReport.activity.current.confirmedActivities, 2);
  assert.equal(yearReport.activity.previous.confirmedActivities, 1);
  assert.equal(yearReport.activity.activitiesDelta, 1);

  // Month boundary (non-leap Feb -> Mar): asOf = 2026-03-03 -> current: 2026-02-25 .. 2026-03-03
  const monthWin = getWeeklyReviewWindow('2026-03-03', 0);
  assert.equal(monthWin.startDateKey, '2026-02-25');
  assert.equal(monthWin.endDateKey, '2026-03-03');
  assert.equal(monthWin.prevStartDateKey, '2026-02-18');
  assert.equal(monthWin.prevEndDateKey, '2026-02-24');

  // Leap year boundary (2028-02-29): asOf = 2028-03-03 -> current: 2028-02-26 .. 2028-03-03 (7 inclusive days)
  const leapWin = getWeeklyReviewWindow('2028-03-03', 0);
  assert.equal(leapWin.startDateKey, '2028-02-26');
  assert.equal(leapWin.endDateKey, '2028-03-03');
  assert.equal(leapWin.prevEndDateKey, '2028-02-25');
});
