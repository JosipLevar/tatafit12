import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { terminate } from 'firebase/firestore';

import { db } from '../src/firebase';
import { UserProgression, WorkoutLog } from '../src/types/workout';
import { getDefaultProgression } from '../src/utils/storage';
import {
  applyXpReconciliation,
  computeRawWorkoutXp,
  computeXpReconciliation,
  getActivityXpEventId,
  getLevelInfo,
  getTotalXpForLevel,
  getWeeklyBalanceEventId,
  getWeeklyConsistencyEventId,
  getWorkoutLogKey,
  getXpForNextLevel,
} from '../src/utils/xpEngine';
import {
  processRestDayLog,
  processWorkoutCompletion,
  recordBenchmarkResult,
} from '../src/utils/progressionEngine';
import { mergeCloudAndLocalData } from '../src/utils/cloudSync';

after(async () => {
  await terminate(db);
});

function makeCleanProgression(xpBaseline = 0): UserProgression {
  const base = getDefaultProgression('joza');
  return {
    ...base,
    xp: xpBaseline,
    xpBaseline,
    xpLedger: {},
    xpLegacyLogKeys: [],
    spentXp: 0,
    totalWorkoutsCompleted: 0,
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: null,
  };
}

function makeMainLog(overrides: Partial<WorkoutLog> = {}): WorkoutLog {
  const planned = overrides.plannedExerciseIds ?? ['ex_1', 'ex_2', 'ex_3', 'ex_4'];
  const completed = overrides.completedExerciseIds ?? planned;
  return {
    schemaVersion: 2,
    dateKey: '2026-12-07',
    workoutId: 'strength_a_2026-12-07',
    title: 'Snaga A – Gornji & Trup',
    type: 'strength_a',
    status: 'completed',
    completedAt: '2026-12-07T10:00:00.000Z',
    durationMinutes: 25,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    plannedExerciseIds: planned,
    completedExerciseIds: completed,
    modeUsed: 'standard',
    ...overrides,
  };
}

function makeTataModeLog(
  dateKey: string,
  category:
    | 'mobility_reset'
    | 'spine_hip_reset'
    | 'upper_micro'
    | 'lower_micro'
    | 'core_stability'
    | 'cardio_micro'
    | 'movement_skills_micro',
  durationMin: 3 | 5 | 8 | 10 | 15,
  completedCount: number,
  totalCount: number,
  suffix = '1'
): WorkoutLog {
  const planned = Array.from({ length: totalCount }, (_, i) => `tm_ex_${i + 1}`);
  const completed = planned.slice(0, completedCount);
  const skipped = planned.slice(completedCount);
  const typeMap = {
    mobility_reset: 'hip_mobility',
    spine_hip_reset: 'spine_thoracic',
    upper_micro: 'strength_b',
    lower_micro: 'strength_a',
    core_stability: 'core_challenge',
    cardio_micro: 'walking_challenge',
    movement_skills_micro: 'animal_flow',
  } as const;

  return {
    schemaVersion: 2,
    dateKey,
    workoutId: `tata_micro_${category}_${durationMin}m_${dateKey}_${suffix}`,
    title: `Tata Mode: ${category} (${durationMin} min)`,
    type: typeMap[category],
    status: 'completed',
    completedAt: `${dateKey}T12:0${suffix.slice(0, 1)}:00.000Z`,
    durationMinutes: durationMin,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    modeUsed: 'micro',
    plannedExerciseIds: planned,
    completedExerciseIds: completed,
    skippedExerciseIds: skipped,
    performedExercises: planned.map((id, idx) => ({
      exerciseId: id,
      name: `Vježba ${idx + 1}`,
      status: idx < completedCount ? 'completed' : 'skipped',
      plannedSets: 1,
      actualCount: idx < completedCount ? 10 : 0,
    })),
  };
}

// ============================================================================
// 1. Potpuno odrađen trening daje točan XP
// ============================================================================

test('1. Full confirmed workouts award exact XP table values and 50% for inline micro mode', () => {
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'strength_a' })).rawXp, 120);
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'strength_b' })).rawXp, 120);
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'strength_c' })).rawXp, 120);
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'strength_d' })).rawXp, 120);

  assert.equal(
    computeRawWorkoutXp(
      makeMainLog({
        type: 'tabata',
        workoutId: 'tabata_1',
      })
    ).rawXp,
    80
  );
  assert.equal(
    computeRawWorkoutXp(
      makeMainLog({
        type: 'running',
        workoutId: 'run_1',
        plannedExerciseIds: [],
        completedExerciseIds: [],
        durationMinutes: 25,
        metrics: { plannedDistanceKm: 3, actualDistanceKm: 3, actualDurationSec: 1500 },
      })
    ).rawXp,
    80
  );

  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'animal_flow', workoutId: 'af_1' })).rawXp, 75);
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'shadow_boxing', workoutId: 'sb_1' })).rawXp, 75);
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'bjj_flow', workoutId: 'bjj_1' })).rawXp, 75);

  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'back_bulletproof', workoutId: 'bk_1' })).rawXp, 65);
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'hip_mobility', workoutId: 'hm_1' })).rawXp, 65);
  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'spine_thoracic', workoutId: 'st_1' })).rawXp, 65);

  assert.equal(
    computeRawWorkoutXp(
      makeMainLog({
        type: 'walking_challenge',
        workoutId: 'walk_1',
        plannedExerciseIds: [],
        completedExerciseIds: [],
        durationMinutes: 50,
        metrics: { plannedSteps: 7000, actualSteps: 7500 },
      })
    ).rawXp,
    60
  );

  assert.equal(
    computeRawWorkoutXp(
      makeMainLog({
        type: 'recovery_choice',
        workoutId: 'rec_1',
        plannedExerciseIds: [],
        completedExerciseIds: [],
        durationMinutes: 12,
      })
    ).rawXp,
    25
  );

  assert.equal(computeRawWorkoutXp(makeMainLog({ type: 'benchmark', workoutId: 'bench_1' })).rawXp, 120);

  // Inline micro mode on main workout = 50% of base category XP
  assert.equal(
    computeRawWorkoutXp(makeMainLog({ type: 'strength_a', modeUsed: 'micro' })).rawXp,
    60
  );
  assert.equal(
    computeRawWorkoutXp(makeMainLog({ type: 'back_bulletproof', modeUsed: 'micro' })).rawXp,
    32
  );

  // recordBenchmarkResult must NOT grant legacy +75 XP bonus
  const prog = makeCleanProgression(100);
  const benchOutcome = recordBenchmarkResult(
    {
      id: 'b1',
      dateKey: '2026-12-07',
      wallSitSeconds: 90,
      plankSeconds: 90,
      maxPushups: 30,
      upperBackHoldSeconds: 60,
      notes: '',
    },
    prog
  );
  assert.equal(benchOutcome.bonusXp, 0);
  assert.equal(benchOutcome.updatedProgression.xp, 100);
});

// ============================================================================
// 2. Djelomično odrađen trening daje proporcionalni XP
// ============================================================================

test('2. Partial workouts award strictly proportional XP (skipped + unconfirmed remain in denominator)', () => {
  // 6 planned active exercises: 1 completed, 2 skipped, 3 unconfirmed -> round(120 * 1/6) = 20 XP
  const partial6 = makeMainLog({
    type: 'strength_a',
    plannedExerciseIds: ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'],
    completedExerciseIds: ['e1'],
    skippedExerciseIds: ['e2', 'e3'],
    performedExercises: [
      { exerciseId: 'e1', name: 'E1', status: 'completed', plannedSets: 3, actualCount: 10 },
      { exerciseId: 'e2', name: 'E2', status: 'skipped', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'e3', name: 'E3', status: 'skipped', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'e4', name: 'E4', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'e5', name: 'E5', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'e6', name: 'E6', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
    ],
  });
  assert.equal(computeRawWorkoutXp(partial6).rawXp, 20);

  // 4 planned, 2 completed -> 60 XP
  const partial4 = makeMainLog({
    type: 'strength_b',
    plannedExerciseIds: ['e1', 'e2', 'e3', 'e4'],
    completedExerciseIds: ['e1', 'e2'],
  });
  assert.equal(computeRawWorkoutXp(partial4).rawXp, 60);

  // Walking without exercise checklist: 3500/7000 steps (0.5) & 25/45 min (0.556) -> round(60 * 25/45) = 33 XP
  const partialWalk = makeMainLog({
    type: 'walking_challenge',
    workoutId: 'walk_partial',
    plannedExerciseIds: [],
    completedExerciseIds: [],
    durationMinutes: 25,
    metrics: { plannedSteps: 7000, actualSteps: 3500 },
  });
  assert.equal(computeRawWorkoutXp(partialWalk).rawXp, 33);

  // Running without exercise checklist: 1.0/2.0 km & 10/20 min -> 40 XP
  const partialRun = makeMainLog({
    type: 'running',
    workoutId: 'run_partial',
    plannedExerciseIds: [],
    completedExerciseIds: [],
    durationMinutes: 10,
    metrics: { plannedDistanceKm: 2.0, actualDistanceKm: 1.0 },
  });
  assert.equal(computeRawWorkoutXp(partialRun).rawXp, 40);

  // Active recovery without exercise checklist: 6 of 10 min -> 15 XP; 3 min (<5 min) -> 0 XP
  const partialRec = makeMainLog({
    type: 'recovery_choice',
    workoutId: 'rec_partial',
    plannedExerciseIds: [],
    completedExerciseIds: [],
    durationMinutes: 6,
  });
  assert.equal(computeRawWorkoutXp(partialRec).rawXp, 15);

  const tooShortRec = makeMainLog({
    type: 'recovery_choice',
    workoutId: 'rec_short',
    plannedExerciseIds: [],
    completedExerciseIds: [],
    durationMinutes: 3,
  });
  assert.equal(computeRawWorkoutXp(tooShortRec).rawXp, 0);
});

// ============================================================================
// 3. Nepotvrđen trening i Rest Day daju 0 XP
// ============================================================================

test('3. Unconfirmed workouts, skipped logs, and Rest Days award 0 XP', () => {
  const unconfirmedMain = makeMainLog({
    plannedExerciseIds: ['e1', 'e2', 'e3', 'e4'],
    completedExerciseIds: [],
    performedExercises: [
      { exerciseId: 'e1', name: 'E1', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'e2', name: 'E2', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'e3', name: 'E3', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'e4', name: 'E4', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
    ],
  });
  assert.equal(computeRawWorkoutXp(unconfirmedMain).rawXp, 0);
  assert.equal(computeRawWorkoutXp(unconfirmedMain).isVerified, false);

  const restLog = makeMainLog({
    workoutId: 'rest_2026-12-07',
    type: 'recovery_choice',
    status: 'rest_day',
    durationMinutes: 0,
    plannedExerciseIds: [],
    completedExerciseIds: [],
  });
  assert.equal(computeRawWorkoutXp(restLog).rawXp, 0);

  const skippedLog = makeMainLog({
    status: 'skipped',
    completedExerciseIds: [],
  });
  assert.equal(computeRawWorkoutXp(skippedLog).rawXp, 0);

  const unconfirmedTata = makeTataModeLog('2026-12-07', 'spine_hip_reset', 5, 0, 3, '1');
  assert.equal(computeRawWorkoutXp(unconfirmedTata).rawXp, 0);

  // processRestDayLog preserves streak without awarding XP
  const prog = makeCleanProgression(400);
  const restRes = processRestDayLog('Odmor', prog, '2026-12-07', [restLog]);
  assert.equal(restRes.xpGained, 0);
  assert.equal(restRes.updatedProgression.xp, 400);
});

// ============================================================================
// 4. Ponovljeno spremanje ili sinkronizacija ne dodjeljuje XP dvaput
// ============================================================================

test('4. Repeated save, repeated reconciliation, and repeated cloud sync never double-award XP', () => {
  const log = makeMainLog({ dateKey: '2026-12-07', workoutId: 'strength_a_2026-12-07' });
  const prog = makeCleanProgression(500);

  // First reconciliation
  const first = applyXpReconciliation(prog, [log]);
  assert.equal(first.updatedProgression.xp, 620);
  assert.equal(first.xpDelta, 120);

  // Repeated reconciliation with duplicated log entry in array
  const second = applyXpReconciliation(first.updatedProgression, [log, { ...log }]);
  assert.equal(second.updatedProgression.xp, 620);
  assert.equal(second.xpDelta, 0);

  // Repeated cloud sync merge with identical local & cloud data
  const emptyToday = {
    dateKey: '2026-12-07',
    workoutId: null,
    completedExerciseIds: [],
    exerciseReps: {},
  };
  const merged1 = mergeCloudAndLocalData(
    first.updatedProgression,
    [log],
    emptyToday,
    first.updatedProgression,
    [log],
    emptyToday
  );
  assert.equal(merged1.progression.xp, 620);

  const merged2 = mergeCloudAndLocalData(
    merged1.progression,
    merged1.workoutLogs,
    merged1.todayState,
    merged1.progression,
    merged1.workoutLogs,
    merged1.todayState
  );
  assert.equal(merged2.progression.xp, 620);

  // Legacy baseline preservation: old logs in xpLegacyLogKeys do NOT get retroactive XP
  const legacyProg: UserProgression = {
    ...getDefaultProgression('joza'),
    xp: 950,
    xpBaseline: undefined,
    xpLegacyLogKeys: undefined,
  };
  const oldLog = makeMainLog({ dateKey: '2026-11-08', workoutId: 'old_strength_1' });
  const newLog = makeMainLog({ dateKey: '2026-12-07', workoutId: 'new_strength_1' });

  const upgraded = processWorkoutCompletion(
    'strength_a',
    newLog.workoutId,
    'just_right',
    1,
    legacyProg,
    [newLog, oldLog],
    'standard',
    newLog.completedExerciseIds,
    newLog.dateKey
  );
  // Preserves 950 baseline + 120 for newLog only (oldLog marked legacy, no retroactive +120)
  assert.equal(upgraded.updatedProgression.xpBaseline, 950);
  assert.ok(upgraded.updatedProgression.xpLegacyLogKeys?.includes(getWorkoutLogKey(oldLog)));
  assert.ok(!upgraded.updatedProgression.xpLegacyLogKeys?.includes(getWorkoutLogKey(newLog)));
  assert.equal(upgraded.updatedProgression.xp, 1070);
});

// ============================================================================
// 5. Uređivanje treninga ažurira XP umjesto dodavanja novog
// ============================================================================

test('5. Editing an existing workout recalculates its XP instead of adding new XP', () => {
  const prog = makeCleanProgression(200);
  const fullLog = makeMainLog({
    dateKey: '2026-12-07',
    workoutId: 'strength_a_2026-12-07',
    plannedExerciseIds: ['e1', 'e2', 'e3', 'e4'],
    completedExerciseIds: ['e1', 'e2', 'e3', 'e4'],
  });

  const afterCreate = applyXpReconciliation(prog, [fullLog]);
  assert.equal(afterCreate.updatedProgression.xp, 320);

  // Edit down to 2/4 completed -> 60 XP (total drops from 320 to 260)
  const editedHalf: WorkoutLog = {
    ...fullLog,
    completedExerciseIds: ['e1', 'e2'],
  };
  const afterEditDown = applyXpReconciliation(afterCreate.updatedProgression, [editedHalf]);
  assert.equal(afterEditDown.updatedProgression.xp, 260);
  assert.equal(afterEditDown.xpDelta, -60);
  assert.equal(afterEditDown.reconciliation.xpLedger[getActivityXpEventId(fullLog)], 60);

  // Edit back up to 4/4 -> 120 XP (total returns to 320, never 380)
  const afterEditUp = applyXpReconciliation(afterEditDown.updatedProgression, [fullLog]);
  assert.equal(afterEditUp.updatedProgression.xp, 320);
  assert.equal(afterEditUp.xpDelta, 60);
});

// ============================================================================
// 6. Brisanje treninga uklanja njegov XP doprinos
// ============================================================================

test('6. Deleting a workout removes its activity XP and recalculates weekly bonuses', () => {
  const prog = makeCleanProgression(100);
  const mon = makeMainLog({
    dateKey: '2026-12-07',
    workoutId: 'strength_a_2026-12-07',
    type: 'strength_a',
  });
  const wed = makeMainLog({
    dateKey: '2026-12-09',
    workoutId: 'strength_b_2026-12-09',
    type: 'strength_b',
  });
  const fri = makeMainLog({
    dateKey: '2026-12-11',
    workoutId: 'strength_c_2026-12-11',
    type: 'strength_c',
  });

  // 3 A/B/C days in ISO week 2026-W50 -> 3*120 + 80 consistency = 440 ledger XP -> total 540
  const withThree = applyXpReconciliation(prog, [mon, wed, fri]);
  assert.equal(withThree.reconciliation.xpLedger[getWeeklyConsistencyEventId('2026-W50')], 80);
  assert.equal(withThree.updatedProgression.xp, 540);

  // Delete Friday workout -> loses 120 activity XP AND 80 weekly consistency bonus -> 100 + 240 = 340
  const afterDelete = applyXpReconciliation(withThree.updatedProgression, [mon, wed]);
  assert.equal(afterDelete.reconciliation.xpLedger[getActivityXpEventId(fri)], undefined);
  assert.equal(afterDelete.reconciliation.xpLedger[getWeeklyConsistencyEventId('2026-W50')], undefined);
  assert.equal(afterDelete.updatedProgression.xp, 340);

  // Authoritative cloud snapshot deletion propagates via mergeCloudAndLocalData
  const emptyToday = {
    dateKey: '2026-12-11',
    workoutId: null,
    completedExerciseIds: [],
    exerciseReps: {},
  };
  const afterCloudDelete = mergeCloudAndLocalData(
    withThree.updatedProgression,
    [mon, wed, fri],
    emptyToday,
    null,
    [mon, wed],
    null,
    { authoritativeCloudLogs: true }
  );
  assert.equal(afterCloudDelete.workoutLogs.length, 2);
  assert.equal(afterCloudDelete.progression.xp, 340);
});

// ============================================================================
// 7. Dnevni limiti rade ispravno
// ============================================================================

test('7. Daily caps enforce max 1 strength workout/day, 220 XP main cap, and separate 90 XP Tata Mode cap', () => {
  const prog = makeCleanProgression(0);

  // Two main strength workouts on same day -> only 1st earns 120 XP, 2nd earns 0 XP
  const str1 = makeMainLog({
    dateKey: '2026-12-07',
    workoutId: 'strength_a_am',
    type: 'strength_a',
    completedAt: '2026-12-07T08:00:00.000Z',
  });
  const str2 = makeMainLog({
    dateKey: '2026-12-07',
    workoutId: 'strength_b_pm',
    type: 'strength_b',
    completedAt: '2026-12-07T18:00:00.000Z',
  });
  const twoStrength = computeXpReconciliation(prog, [str1, str2]);
  assert.equal(twoStrength.xpLedger[getActivityXpEventId(str1)], 120);
  assert.equal(twoStrength.xpLedger[getActivityXpEventId(str2)], undefined);

  // Main daily cap = 220 XP: Strength (120) + Tabata (80) + Mobility (65) = 265 raw -> capped at 220
  const cardio = makeMainLog({
    dateKey: '2026-12-07',
    workoutId: 'tabata_noon',
    type: 'tabata',
    completedAt: '2026-12-07T12:00:00.000Z',
  });
  const mobility = makeMainLog({
    dateKey: '2026-12-07',
    workoutId: 'back_pm',
    type: 'back_bulletproof',
    completedAt: '2026-12-07T16:00:00.000Z',
  });
  // Separate Tata Mode cap = 90 XP on the SAME day (15 min spine_hip_reset = 75 + 5 min core_stability = 30 -> capped at 90)
  const tm1 = makeTataModeLog('2026-12-07', 'spine_hip_reset', 15, 4, 4, '1');
  const tm2 = makeTataModeLog('2026-12-07', 'core_stability', 5, 3, 3, '2');

  const combined = computeXpReconciliation(prog, [str1, cardio, mobility, tm1, tm2]);
  assert.equal(combined.xpLedger[getActivityXpEventId(str1)], 120);
  assert.equal(combined.xpLedger[getActivityXpEventId(cardio)], 80);
  assert.equal(combined.xpLedger[getActivityXpEventId(mobility)], 20); // 220 - 120 - 80
  assert.equal(combined.xpLedger[getActivityXpEventId(tm1)], 75);
  assert.equal(combined.xpLedger[getActivityXpEventId(tm2)], 15); // 90 - 75
  // Activity XP = 220 main + 90 tata = 310 (plus any balance bonus if >=3 domains covered)
  const activitySum = combined.breakdown
    .filter(b => b.kind === 'activity')
    .reduce((sum, b) => sum + b.xp, 0);
  assert.equal(activitySum, 310);
});

// ============================================================================
// 8. Tata Mode kategorije i ponavljanja rade ispravno
// ============================================================================

test('8. Tata Mode tiers (3/5/8/10/15), same-category diminishing (100%/50%/0%), and partial cap work correctly', () => {
  const prog = makeCleanProgression(0);

  // All 5 duration tiers on separate days
  const tierTests: Array<[3 | 5 | 8 | 10 | 15, number]> = [
    [3, 20],
    [5, 30],
    [8, 45],
    [10, 55],
    [15, 75],
  ];
  for (const [min, expectedXp] of tierTests) {
    const log = makeTataModeLog('2026-12-07', 'spine_hip_reset', min, 3, 3, String(min));
    assert.equal(computeRawWorkoutXp(log).rawXp, expectedXp, `Tata Mode ${min} min should be ${expectedXp} XP`);
  }

  // Same category repeated 3 times on same day: 1st 100% (30), 2nd 50% (15), 3rd 0% (0)
  const rep1 = makeTataModeLog('2026-12-07', 'mobility_reset', 5, 3, 3, '1');
  const rep2 = makeTataModeLog('2026-12-07', 'mobility_reset', 5, 3, 3, '2');
  const rep3 = makeTataModeLog('2026-12-07', 'mobility_reset', 5, 3, 3, '3');

  const sameCatRes = computeXpReconciliation(prog, [rep1, rep2, rep3]);
  assert.equal(sameCatRes.xpLedger[getActivityXpEventId(rep1)], 30);
  assert.equal(sameCatRes.xpLedger[getActivityXpEventId(rep2)], 15);
  assert.equal(sameCatRes.xpLedger[getActivityXpEventId(rep3)], undefined);

  // Partial Tata Mode: 1st partial (2/4 of 10 min = 55 XP -> proportional 28, capped at floor(55*0.5)=27)
  // 2nd partial same category -> 0 XP and consumes slot 1 so 3rd full session hits 0% multiplier!
  const part1 = makeTataModeLog('2026-12-08', 'core_stability', 10, 2, 4, '1');
  const part2 = makeTataModeLog('2026-12-08', 'core_stability', 10, 2, 4, '2');
  const full3 = makeTataModeLog('2026-12-08', 'core_stability', 10, 4, 4, '3');

  const partialRes = computeXpReconciliation(prog, [part1, part2, full3]);
  assert.equal(partialRes.xpLedger[getActivityXpEventId(part1)], 27);
  assert.equal(partialRes.xpLedger[getActivityXpEventId(part2)], undefined);
  assert.equal(partialRes.xpLedger[getActivityXpEventId(full3)], undefined);
});

// ============================================================================
// 9. Tjedni bonusi dodjeljuju se jednom tjedno
// ============================================================================

test('9. Weekly Consistency (+80 XP) and Balance (+60 XP) bonuses trigger strictly once per ISO week with A/B/C exclusion rules', () => {
  const prog = makeCleanProgression(0);

  // Excluded types for consistency: strength_d + benchmark + tata_mode + active_recovery -> NO consistency bonus
  const excludedLogs: WorkoutLog[] = [
    makeMainLog({ dateKey: '2026-12-07', workoutId: 'str_d_1', type: 'strength_d' }),
    makeMainLog({ dateKey: '2026-12-08', workoutId: 'bench_1', type: 'benchmark' }),
    makeTataModeLog('2026-12-09', 'upper_micro', 10, 3, 3, '1'),
    makeMainLog({
      dateKey: '2026-12-10',
      workoutId: 'rec_1',
      type: 'recovery_choice',
      plannedExerciseIds: [],
      completedExerciseIds: [],
      durationMinutes: 10,
    }),
  ];
  const exclRes = computeXpReconciliation(prog, excludedLogs);
  assert.equal(exclRes.xpLedger[getWeeklyConsistencyEventId('2026-W50')], undefined);

  // 3 A/B/C trainings on only 2 distinct dates -> NO consistency bonus
  const twoDatesLogs: WorkoutLog[] = [
    makeMainLog({ dateKey: '2026-12-07', workoutId: 'a_1', type: 'strength_a' }),
    makeMainLog({ dateKey: '2026-12-07', workoutId: 'b_1', type: 'strength_b' }),
    makeMainLog({ dateKey: '2026-12-09', workoutId: 'c_1', type: 'strength_c' }),
  ];
  assert.equal(
    computeXpReconciliation(prog, twoDatesLogs).xpLedger[getWeeklyConsistencyEventId('2026-W50')],
    undefined
  );

  // 4 A/B/C trainings across 4 distinct dates + cardio + mobility in ISO week 2026-W50
  // -> Consistency bonus (+80) ONCE and Balance bonus (+60) ONCE
  const richWeekLogs: WorkoutLog[] = [
    makeMainLog({
      dateKey: '2026-12-07',
      workoutId: 'a_mon',
      type: 'strength_a',
      performedExercises: [
        {
          exerciseId: 'pushup_1',
          name: 'Sklekovi',
          status: 'completed',
          plannedSets: 3,
          actualCount: 10,
          activityType: 'strength',
          primaryCategory: 'horizontal_push',
        },
      ],
    }),
    makeMainLog({
      dateKey: '2026-12-08',
      workoutId: 'b_tue',
      type: 'strength_b',
      performedExercises: [
        {
          exerciseId: 'squat_1',
          name: 'Čučnjevi',
          status: 'completed',
          plannedSets: 3,
          actualCount: 12,
          activityType: 'strength',
          primaryCategory: 'knee_dominant',
        },
      ],
    }),
    makeMainLog({
      dateKey: '2026-12-09',
      workoutId: 'c_wed',
      type: 'strength_c',
      performedExercises: [
        {
          exerciseId: 'plank_1',
          name: 'Plank',
          status: 'completed',
          plannedSets: 3,
          actualCount: 45,
          activityType: 'strength',
          primaryCategory: 'anti_extension',
        },
      ],
    }),
    makeMainLog({
      dateKey: '2026-12-10',
      workoutId: 'a_thu',
      type: 'strength_a',
    }),
    makeMainLog({
      dateKey: '2026-12-11',
      workoutId: 'run_fri',
      type: 'running',
      plannedExerciseIds: [],
      completedExerciseIds: [],
      durationMinutes: 25,
      metrics: { plannedDistanceKm: 3, actualDistanceKm: 3 },
    }),
    makeMainLog({
      dateKey: '2026-12-12',
      workoutId: 'mob_sat',
      type: 'back_bulletproof',
    }),
  ];

  const richRes = computeXpReconciliation(prog, richWeekLogs);
  const consistencyEvents = richRes.breakdown.filter(b => b.kind === 'weekly_consistency');
  const balanceEvents = richRes.breakdown.filter(b => b.kind === 'weekly_balance');
  assert.equal(consistencyEvents.length, 1);
  assert.equal(consistencyEvents[0].xp, 80);
  assert.equal(richRes.xpLedger[getWeeklyConsistencyEventId('2026-W50')], 80);

  assert.equal(balanceEvents.length, 1);
  assert.equal(balanceEvents[0].xp, 60);
  assert.equal(richRes.xpLedger[getWeeklyBalanceEventId('2026-W50')], 60);
});

// ============================================================================
// 10. Granice levela odgovaraju formuli
// ============================================================================

test('10. Level formulas and exact XP boundaries match 300+(L-1)*120 and 60*(L-1)*(L+3)', () => {
  assert.equal(getXpForNextLevel(1), 300);
  assert.equal(getXpForNextLevel(2), 420);
  assert.equal(getXpForNextLevel(3), 540);
  assert.equal(getXpForNextLevel(4), 660);
  assert.equal(getXpForNextLevel(5), 780);

  assert.equal(getTotalXpForLevel(1), 0);
  assert.equal(getTotalXpForLevel(2), 300);
  assert.equal(getTotalXpForLevel(3), 720);
  assert.equal(getTotalXpForLevel(4), 1260);
  assert.equal(getTotalXpForLevel(5), 1920);

  // Exact boundary checks
  const boundaries: Array<[number, number, number, number]> = [
    [0, 1, 0, 300],
    [299, 1, 299, 300],
    [300, 2, 0, 420],
    [719, 2, 419, 420],
    [720, 3, 0, 540],
    [1259, 3, 539, 540],
    [1260, 4, 0, 660],
    [1919, 4, 659, 660],
    [1920, 5, 0, 780],
  ];

  for (const [xp, expectedLevel, expectedInto, expectedReq] of boundaries) {
    const info = getLevelInfo(xp);
    assert.equal(info.level, expectedLevel, `XP ${xp} should be Level ${expectedLevel}`);
    assert.equal(info.xpIntoLevel, expectedInto, `XP ${xp} xpIntoLevel`);
    assert.equal(info.xpRequiredForNextLevel, expectedReq, `XP ${xp} xpRequiredForNextLevel`);
  }
});
