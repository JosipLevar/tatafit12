import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { terminate } from 'firebase/firestore';
import { db } from '../src/firebase';
import {
  UserProgression,
  WorkoutLog,
  WorkoutType,
} from '../src/types/workout';
import { getDefaultProgression } from '../src/utils/storage';
import {
  CHALLENGE_CATALOG,
  CHALLENGE_COOLDOWN_DAYS,
  MAX_ACTIVE_CHALLENGES,
  abandonChallenge,
  acceptChallenge,
  addDaysToDateKey,
  canAcceptChallenge,
  evaluateChallengeProgress,
  getRemainingChallengeDays,
  normalizeChallengeState,
  reconcileChallengesAndXp,
} from '../src/utils/challengeEngine';
import {
  applyXpReconciliation,
  getChallengeXpEventId,
} from '../src/utils/xpEngine';
import {
  mergeCloudAndLocalData,
  sanitizeProgressionForFirestore,
} from '../src/utils/cloudSync';

// Cleanly close Firestore gRPC/channel handles so Node exits immediately after tests finish
after(async () => {
  await terminate(db);
});

function makeMigratedProgression(xpBaseline = 1000): UserProgression {
  const def = getDefaultProgression('joza');
  return {
    ...def,
    xp: xpBaseline,
    xpBaseline,
    xpLedger: {},
    xpLegacyLogKeys: [],
    xpLegacyCutoffDate: '2026-11-30',
    xpMigratedAt: '2026-12-01T00:00:00.000Z',
    challengeState: { active: [], history: [] },
  };
}

function makeConfirmedLog(
  dateKey: string,
  workoutId: string,
  type: WorkoutType,
  exerciseIds: string[],
  overrides: Partial<WorkoutLog> = {}
): WorkoutLog {
  return {
    schemaVersion: 2,
    dateKey,
    workoutId,
    title: `Trening ${type}`,
    type,
    status: 'completed',
    completedAt: `${dateKey}T12:00:00.000Z`,
    durationMinutes: 25,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    modeUsed: 'standard',
    plannedExerciseIds: exerciseIds,
    completedExerciseIds: exerciseIds,
    performedExercises: exerciseIds.map(id => ({
      exerciseId: id,
      name: id,
      status: 'completed',
      plannedSets: 3,
      completedSets: 3,
      actualCount: 10,
    })),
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
  seq: number,
  exerciseIds: string[],
  type: WorkoutType = 'hip_mobility',
  confirmed = true
): WorkoutLog {
  return {
    schemaVersion: 2,
    dateKey,
    workoutId: `tata_micro_${category}_${durationMin}m_${dateKey}_${seq}`,
    title: `Tata Mode ${category} (${durationMin} min)`,
    type,
    status: 'completed',
    completedAt: `${dateKey}T15:00:00.000Z`,
    durationMinutes: durationMin,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    modeUsed: 'micro',
    plannedExerciseIds: exerciseIds,
    completedExerciseIds: confirmed ? exerciseIds : [],
    performedExercises: exerciseIds.map(id => ({
      exerciseId: id,
      name: id,
      status: confirmed ? 'completed' : 'unconfirmed',
      plannedSets: 1,
      actualCount: confirmed ? 10 : 0,
    })),
  };
}

// ============================================================================
// 1. Prihvaćanje izazova i katalog svih 7 izazova
// ============================================================================

test('C1. Accepting a challenge creates an active instance with exact duration, target, and XP reward', () => {
  assert.equal(CHALLENGE_CATALOG.length, 7);

  const prog = makeMigratedProgression(1000);
  const res = acceptChallenge(prog, [], 'strength_base', '2026-12-01');

  assert.equal(res.accepted, true);
  assert.ok(res.instance);
  assert.equal(res.instance!.challengeId, 'strength_base');
  assert.equal(res.instance!.status, 'active');
  assert.equal(res.instance!.startDateKey, '2026-12-01');
  assert.equal(res.instance!.endDateKey, '2026-12-07'); // 7 inclusive days: Dec 1..Dec 7
  assert.equal(res.instance!.target, 3);
  assert.equal(res.instance!.xpReward, 120);
  assert.equal(res.instance!.progress, 0);
  assert.equal(getRemainingChallengeDays(res.instance!, '2026-12-01'), 7);
  assert.equal(getRemainingChallengeDays(res.instance!, '2026-12-07'), 1);
  assert.equal(getRemainingChallengeDays(res.instance!, '2026-12-08'), 0);

  // Cannot accept the exact same challenge twice while active
  const dup = acceptChallenge(res.updatedProgression, [], 'strength_base', '2026-12-01');
  assert.equal(dup.accepted, false);
});

// ============================================================================
// 2. Ograničenje od maksimalno 2 aktivna izazova istovremeno
// ============================================================================

test('C2. Enforces maximum of 2 active challenges simultaneously', () => {
  assert.equal(MAX_ACTIVE_CHALLENGES, 2);

  let prog = makeMigratedProgression(1000);

  const first = acceptChallenge(prog, [], 'strength_base', '2026-12-01');
  assert.equal(first.accepted, true);
  prog = first.updatedProgression;

  const second = acceptChallenge(prog, [], 'free_hips', '2026-12-01');
  assert.equal(second.accepted, true);
  prog = second.updatedProgression;
  assert.equal(prog.challengeState?.active.length, 2);

  // Third active challenge MUST be blocked
  const third = acceptChallenge(prog, [], 'cardio_base', '2026-12-01');
  assert.equal(third.accepted, false);
  assert.equal(third.updatedProgression.challengeState?.active.length, 2);
});

// ============================================================================
// 3. Ispravno računanje napretka za svih 7 izazova
// ============================================================================

test('C3. Accurately calculates progress across all 7 challenges using WorkoutLog and Training Balance Engine', () => {
  // 3a. Strength Base: 3 A/B/C workouts on DIFFERENT days (same day counts only once; Strength D excluded)
  let prog = makeMigratedProgression(1000);
  prog = acceptChallenge(prog, [], 'strength_base', '2026-12-01').updatedProgression;

  const sameDayA = makeConfirmedLog('2026-12-01', 'str_a_1', 'strength_a', ['str_a_split_squat']);
  const sameDayB = makeConfirmedLog('2026-12-01', 'str_b_1', 'strength_b', ['str_b_band_row']);
  const strengthD = makeConfirmedLog('2026-12-02', 'str_d_1', 'strength_d', ['str_d_biceps_curl']);
  const day2B = makeConfirmedLog('2026-12-03', 'str_b_2', 'strength_b', ['str_b_band_row']);

  const evalStrength2 = evaluateChallengeProgress(
    prog.challengeState!.active[0],
    [sameDayA, sameDayB, strengthD, day2B]
  );
  // Dec 1 (counts once) + Dec 3 (counts once); Strength D does NOT count -> 2/3
  assert.equal(evalStrength2.progress, 2);
  assert.equal(evalStrength2.isCompleted, false);

  const day3C = makeConfirmedLog('2026-12-05', 'str_c_3', 'strength_c', ['str_c_pushups']);
  const evalStrength3 = evaluateChallengeProgress(
    prog.challengeState!.active[0],
    [sameDayA, sameDayB, strengthD, day2B, day3C]
  );
  assert.equal(evalStrength3.progress, 3);
  assert.equal(evalStrength3.isCompleted, true);
  assert.equal(evalStrength3.completedDateKey, '2026-12-05');

  // 3b. Free Hips (2 confirmed hip mobility) & Supple Spine (2 confirmed spine mobility)
  let mobProg = makeMigratedProgression(1000);
  mobProg = acceptChallenge(mobProg, [], 'free_hips', '2026-12-01').updatedProgression;
  mobProg = acceptChallenge(mobProg, [], 'supple_spine', '2026-12-01').updatedProgression;

  const hip1 = makeConfirmedLog('2026-12-01', 'hip_1', 'hip_mobility', ['hip_90_90_switches']);
  const hip2 = makeTataModeLog('2026-12-02', 'mobility_reset', 5, 1, ['hip_90_90_switches'], 'hip_mobility');
  const spine1 = makeConfirmedLog('2026-12-01', 'spine_1', 'spine_thoracic', ['spine_cat_camel']);
  const spine2 = makeConfirmedLog('2026-12-03', 'spine_2', 'back_bulletproof', ['spine_open_book']);

  const recMob = reconcileChallengesAndXp(mobProg, [hip1, hip2, spine1, spine2], '2026-12-03');
  assert.equal(recMob.newlyCompletedChallenges.length, 2);
  assert.equal(recMob.updatedProgression.challengeState?.active.length, 0);
  assert.equal(
    recMob.updatedProgression.challengeState?.history.filter(h => h.status === 'completed').length,
    2
  );

  // 3c. Cardio Base (2 confirmed cardio) & Movement Explorer (2 confirmed movement skills)
  let cmProg = makeMigratedProgression(1000);
  cmProg = acceptChallenge(cmProg, [], 'cardio_base', '2026-12-01').updatedProgression;
  cmProg = acceptChallenge(cmProg, [], 'movement_explorer', '2026-12-01').updatedProgression;

  const runLog = makeConfirmedLog('2026-12-01', 'run_1', 'running', [], {
    durationMinutes: 20,
    metrics: { plannedDistanceKm: 2.0, actualDistanceKm: 2.0 },
  });
  const walkLog = makeConfirmedLog('2026-12-02', 'walk_1', 'walking_challenge', [], {
    durationMinutes: 45,
    metrics: { plannedSteps: 7000, actualSteps: 7500 },
  });
  const afLog = makeConfirmedLog('2026-12-01', 'af_1', 'animal_flow', ['af_beast_hold']);
  const tataSkill = makeTataModeLog(
    '2026-12-04',
    'movement_skills_micro',
    5,
    1,
    ['af_crab_reach'],
    'animal_flow'
  );

  const recCm = reconcileChallengesAndXp(cmProg, [runLog, walkLog, afLog, tataSkill], '2026-12-04');
  assert.equal(recCm.newlyCompletedChallenges.length, 2);
  assert.ok(recCm.newlyCompletedChallenges.some(c => c.challengeId === 'cardio_base'));
  assert.ok(recCm.newlyCompletedChallenges.some(c => c.challengeId === 'movement_explorer'));

  // 3d. Tata Mode Rhythm (3 confirmed Tata Mode sessions)
  let tataProg = makeMigratedProgression(1000);
  tataProg = acceptChallenge(tataProg, [], 'tata_mode_rhythm', '2026-12-01').updatedProgression;
  const tm1 = makeTataModeLog('2026-12-01', 'mobility_reset', 5, 1, ['hip_90_90_switches'], 'hip_mobility');
  const tm2 = makeTataModeLog('2026-12-02', 'core_stability', 5, 1, ['core_dead_bug'], 'core_challenge');
  const tm3 = makeTataModeLog('2026-12-04', 'spine_hip_reset', 8, 1, ['spine_cat_camel'], 'spine_thoracic');
  const recTata = reconcileChallengesAndXp(tataProg, [tm1, tm2, tm3], '2026-12-04');
  assert.equal(recTata.newlyCompletedChallenges.length, 1);
  assert.equal(recTata.newlyCompletedChallenges[0].challengeId, 'tata_mode_rhythm');
  assert.equal(recTata.newlyCompletedChallenges[0].xpReward, 85);

  // 3e. Full Balance (activity in >= 4 of 5 development pillars over 14 days via Training Balance Engine)
  let balProg = makeMigratedProgression(1000);
  balProg = acceptChallenge(balProg, [], 'full_balance', '2026-12-01').updatedProgression;
  assert.equal(balProg.challengeState!.active[0].endDateKey, '2026-12-14'); // 14 inclusive days

  const balLogs = [
    makeConfirmedLog('2026-12-01', 'bal_str', 'strength_a', ['str_a_split_squat']),         // strength_muscular
    makeConfirmedLog('2026-12-03', 'bal_hip', 'hip_mobility', ['hip_90_90_switches']),      // hip_mobility_resilience
    makeConfirmedLog('2026-12-05', 'bal_cardio', 'running', [], {                           // cardiovascular_fitness
      durationMinutes: 20,
      metrics: { plannedDistanceKm: 2.0, actualDistanceKm: 2.0 },
    }),
    makeConfirmedLog('2026-12-08', 'bal_skill', 'animal_flow', ['af_beast_hold']),          // movement_skills
  ];

  const recBal = reconcileChallengesAndXp(balProg, balLogs, '2026-12-08');
  assert.equal(recBal.newlyCompletedChallenges.length, 1);
  assert.equal(recBal.newlyCompletedChallenges[0].challengeId, 'full_balance');
  assert.equal(recBal.newlyCompletedChallenges[0].xpReward, 180);
});

// ============================================================================
// 4. Ignoriranje nepotvrđenih, preskočenih i rest_day aktivnosti
// ============================================================================

test('C4. Ignores unconfirmed, skipped, and rest_day logs; rest days never cause failure or debt', () => {
  let prog = makeMigratedProgression(1000);
  prog = acceptChallenge(prog, [], 'strength_base', '2026-12-01').updatedProgression;
  prog = acceptChallenge(prog, [], 'tata_mode_rhythm', '2026-12-01').updatedProgression;

  const skippedStrength = makeConfirmedLog('2026-12-01', 'str_skip', 'strength_a', ['str_a_split_squat'], {
    status: 'skipped',
    completedExerciseIds: [],
  });
  const unconfirmedStrength: WorkoutLog = {
    schemaVersion: 2,
    dateKey: '2026-12-02',
    workoutId: 'str_unconf',
    title: 'Trening B',
    type: 'strength_b',
    status: 'completed',
    completedAt: '2026-12-02T12:00:00.000Z',
    durationMinutes: 25,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    plannedExerciseIds: ['str_b_band_row', 'str_b_pushup'],
    completedExerciseIds: [],
    performedExercises: [
      { exerciseId: 'str_b_band_row', name: 'Row', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
      { exerciseId: 'str_b_pushup', name: 'Pushup', status: 'unconfirmed', plannedSets: 3, actualCount: 0 },
    ],
  };
  const restDay: WorkoutLog = {
    schemaVersion: 2,
    dateKey: '2026-12-03',
    workoutId: 'rest_2026-12-03',
    title: 'Pametan Odmor',
    type: 'recovery_choice',
    status: 'rest_day',
    completedAt: '2026-12-03T12:00:00.000Z',
    durationMinutes: 0,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    completedExerciseIds: [],
  };
  const unconfirmedTata = makeTataModeLog(
    '2026-12-04',
    'mobility_reset',
    5,
    1,
    ['hip_90_90_switches'],
    'hip_mobility',
    false
  );

  const rec = reconcileChallengesAndXp(
    prog,
    [skippedStrength, unconfirmedStrength, restDay, unconfirmedTata],
    '2026-12-04'
  );

  assert.equal(rec.newlyCompletedChallenges.length, 0);
  assert.equal(rec.newlyExpiredChallenges.length, 0);
  assert.equal(rec.updatedProgression.challengeState?.active.length, 2);
  assert.equal(rec.updatedProgression.challengeState?.active[0].progress, 0);
  assert.equal(rec.updatedProgression.challengeState?.active[1].progress, 0);
  assert.equal(rec.updatedProgression.xp, 1000); // zero XP awarded, zero penalty
});

// ============================================================================
// 5. Završetak izazova i dodjela XP-a samo jednom (kroz XP Engine Lite)
// ============================================================================

test('C5. Completing a challenge awards XP strictly once via XP Engine Lite and never double-counts a log', () => {
  let prog = makeMigratedProgression(1000);
  prog = acceptChallenge(prog, [], 'free_hips', '2026-12-01').updatedProgression;
  const instanceId = prog.challengeState!.active[0].id;

  const hip1 = makeConfirmedLog('2026-12-01', 'hip_1', 'hip_mobility', ['hip_90_90_switches']);
  // Passing duplicate copies of hip1 MUST NOT complete a 2-activity challenge
  const afterDupSingle = reconcileChallengesAndXp(prog, [hip1, { ...hip1 }], '2026-12-01');
  assert.equal(afterDupSingle.newlyCompletedChallenges.length, 0);
  assert.equal(afterDupSingle.updatedProgression.challengeState?.active[0].progress, 1);
  // Only hip1 activity XP (+65) -> 1065
  assert.equal(afterDupSingle.updatedProgression.xp, 1065);

  const hip2 = makeConfirmedLog('2026-12-02', 'hip_2', 'hip_mobility', ['hip_90_90_switches']);
  const afterComplete = reconcileChallengesAndXp(
    afterDupSingle.updatedProgression,
    [hip1, hip2],
    '2026-12-02'
  );
  assert.equal(afterComplete.newlyCompletedChallenges.length, 1);
  assert.equal(afterComplete.updatedProgression.challengeState?.active.length, 0);
  assert.equal(afterComplete.updatedProgression.challengeState?.history[0].status, 'completed');

  // Expected XP: 1000 baseline + 65 (hip1) + 65 (hip2) + 80 (Free Hips challenge reward) = 1210
  assert.equal(afterComplete.updatedProgression.xp, 1210);
  assert.equal(
    afterComplete.updatedProgression.xpLedger?.[getChallengeXpEventId(instanceId)],
    80
  );

  // Repeated reconciliation & XP recalculation MUST NOT award the 80 XP a second time
  const repeat1 = reconcileChallengesAndXp(afterComplete.updatedProgression, [hip1, hip2], '2026-12-03');
  const repeat2 = applyXpReconciliation(repeat1.updatedProgression, [hip1, hip2]);
  assert.equal(repeat1.newlyCompletedChallenges.length, 0);
  assert.equal(repeat1.updatedProgression.xp, 1210);
  assert.equal(repeat2.updatedProgression.xp, 1210);
});

// ============================================================================
// 6. Ponovna sinkronizacija (Cloud/Firebase) bez dupliranja napretka ili nagrade
// ============================================================================

test('C6. Repeated cloud sync and Firestore sanitization never duplicate challenge progress or XP rewards', () => {
  let localProg = makeMigratedProgression(1000);
  localProg = acceptChallenge(localProg, [], 'free_hips', '2026-12-01').updatedProgression;
  const activeCopy = JSON.parse(JSON.stringify(localProg)) as UserProgression;

  const hip1 = makeConfirmedLog('2026-12-01', 'hip_1', 'hip_mobility', ['hip_90_90_switches']);
  const hip2 = makeConfirmedLog('2026-12-02', 'hip_2', 'hip_mobility', ['hip_90_90_switches']);

  // Device A completes the challenge
  const completedProg = reconcileChallengesAndXp(localProg, [hip1, hip2], '2026-12-02').updatedProgression;
  assert.equal(completedProg.xp, 1210);

  // Sanitize for Firestore & verify bounded payload
  const sanitizedCloud = sanitizeProgressionForFirestore(completedProg) as Partial<UserProgression>;
  assert.ok(sanitizedCloud.challengeState);
  assert.equal(sanitizedCloud.challengeState!.active.length, 0);
  assert.equal(sanitizedCloud.challengeState!.history.length, 1);

  const emptyToday = {
    dateKey: '2026-12-02',
    workoutId: null,
    completedExerciseIds: [],
    exerciseReps: {},
  };

  // Device B (still holding activeCopy) syncs with cloud (holding completedProg) multiple times
  const sync1 = mergeCloudAndLocalData(
    activeCopy,
    [hip1],
    emptyToday,
    sanitizedCloud,
    [hip1, hip2],
    emptyToday,
    { asOfDateKey: '2026-12-02' }
  );
  assert.equal(sync1.progression.challengeState?.active.length, 0);
  assert.equal(sync1.progression.challengeState?.history.length, 1);
  assert.equal(sync1.progression.xp, 1210);

  const sync2 = mergeCloudAndLocalData(
    sync1.progression,
    sync1.workoutLogs,
    sync1.todayState,
    sanitizeProgressionForFirestore(sync1.progression) as Partial<UserProgression>,
    sync1.workoutLogs,
    sync1.todayState,
    { asOfDateKey: '2026-12-02' }
  );
  assert.equal(sync2.progression.challengeState?.active.length, 0);
  assert.equal(sync2.progression.challengeState?.history.length, 1);
  assert.equal(sync2.progression.xp, 1210);
});

// ============================================================================
// 7. Napuštanje izazova bez kazne
// ============================================================================

test('C7. Abandoning an active challenge removes it with zero XP penalty and frees the active slot', () => {
  let prog = makeMigratedProgression(1200);
  const acc = acceptChallenge(prog, [], 'cardio_base', '2026-12-01');
  prog = acc.updatedProgression;
  const instanceId = acc.instance!.id;

  const abandoned = abandonChallenge(prog, [], instanceId, '2026-12-02');
  assert.equal(abandoned.abandoned, true);
  assert.equal(abandoned.updatedProgression.challengeState?.active.length, 0);
  assert.equal(abandoned.updatedProgression.challengeState?.history[0].status, 'abandoned');
  assert.equal(abandoned.updatedProgression.xp, 1200); // NO negative XP penalty

  // Can immediately accept a DIFFERENT challenge since slot is free
  const another = acceptChallenge(abandoned.updatedProgression, [], 'free_hips', '2026-12-02');
  assert.equal(another.accepted, true);
});

// ============================================================================
// 8. Istek trajanja izazova bez kazne
// ============================================================================

test('C8. Challenge expires cleanly after endDateKey with zero penalty or negative points', () => {
  let prog = makeMigratedProgression(1000);
  const acc = acceptChallenge(prog, [], 'free_hips', '2026-12-01'); // Dec 1..Dec 7
  prog = acc.updatedProgression;

  const hip1 = makeConfirmedLog('2026-12-02', 'hip_1', 'hip_mobility', ['hip_90_90_switches']);
  // Still active on last day (Dec 7) with 1/2 progress
  const onLastDay = reconcileChallengesAndXp(prog, [hip1], '2026-12-07');
  assert.equal(onLastDay.newlyExpiredChallenges.length, 0);
  assert.equal(onLastDay.updatedProgression.challengeState?.active.length, 1);
  assert.equal(onLastDay.updatedProgression.challengeState?.active[0].progress, 1);
  assert.equal(onLastDay.updatedProgression.xp, 1065);

  // On Dec 8 (past Dec 7), challenge expires cleanly without losing any XP
  const afterExpiry = reconcileChallengesAndXp(onLastDay.updatedProgression, [hip1], '2026-12-08');
  assert.equal(afterExpiry.newlyExpiredChallenges.length, 1);
  assert.equal(afterExpiry.updatedProgression.challengeState?.active.length, 0);
  assert.equal(afterExpiry.updatedProgression.challengeState?.history[0].status, 'expired');
  assert.equal(afterExpiry.updatedProgression.xp, 1065); // Keeps activity XP, zero penalty
});

// ============================================================================
// 9. Cooldown i ponovno prihvaćanje nakon cooldowna
// ============================================================================

test('C9. Enforces cooldown after completion/abandonment and allows re-accepting cleanly afterwards', () => {
  let prog = makeMigratedProgression(1000);
  prog = acceptChallenge(prog, [], 'free_hips', '2026-12-01').updatedProgression;

  const hip1 = makeConfirmedLog('2026-12-01', 'hip_1', 'hip_mobility', ['hip_90_90_switches']);
  const hip2 = makeConfirmedLog('2026-12-02', 'hip_2', 'hip_mobility', ['hip_90_90_switches']);
  prog = reconcileChallengesAndXp(prog, [hip1, hip2], '2026-12-02').updatedProgression;
  assert.equal(prog.xp, 1210);

  const cooldownEnd = addDaysToDateKey('2026-12-02', CHALLENGE_COOLDOWN_DAYS); // 2026-12-05

  // During cooldown (Dec 2, Dec 3, Dec 4), re-accepting is blocked
  const checkDayAfter = canAcceptChallenge(
    'free_hips',
    normalizeChallengeState(prog.challengeState),
    '2026-12-03'
  );
  assert.equal(checkDayAfter.allowed, false);
  assert.equal(checkDayAfter.cooldownDaysRemaining, 2);

  const blocked = acceptChallenge(prog, [hip1, hip2], 'free_hips', '2026-12-04');
  assert.equal(blocked.accepted, false);

  // On cooldownEnd (Dec 5), user can accept Free Hips again!
  const reAccepted = acceptChallenge(prog, [hip1, hip2], 'free_hips', cooldownEnd);
  assert.equal(reAccepted.accepted, true);
  assert.ok(reAccepted.instance);
  // Old logs from Dec 1 & Dec 2 MUST NOT count toward the new Dec 5 attempt!
  assert.equal(reAccepted.instance!.progress, 0);
  assert.equal(reAccepted.updatedProgression.xp, 1210);

  // Completing the second attempt awards its own one-time +80 XP reward
  const hip3 = makeConfirmedLog('2026-12-05', 'hip_3', 'hip_mobility', ['hip_90_90_switches']);
  const hip4 = makeConfirmedLog('2026-12-06', 'hip_4', 'hip_mobility', ['hip_90_90_switches']);
  const secondComplete = reconcileChallengesAndXp(
    reAccepted.updatedProgression,
    [hip1, hip2, hip3, hip4],
    '2026-12-06'
  );
  assert.equal(secondComplete.newlyCompletedChallenges.length, 1);
  // 1210 + 65 (hip3) + 65 (hip4) + 80 (second Free Hips completion) = 1420
  assert.equal(secondComplete.updatedProgression.xp, 1420);
});

// ============================================================================
// 10. Free Hips eksplicitno prepoznaje Tata Mode mobility_reset i spine_hip_reset
// ============================================================================

test('C10. Free Hips counts both Tata Mode mobility_reset and spine_hip_reset as confirmed hip mobility activities', () => {
  let prog = makeMigratedProgression(1000);
  prog = acceptChallenge(prog, [], 'free_hips', '2026-12-01').updatedProgression;

  // Use non-hip workoutType ('recovery_choice') and non-hip exercise ID so match relies strictly
  // on explicit Tata Mode category detection (`mobility_reset` and `spine_hip_reset`).
  const mobilityResetLog = makeTataModeLog(
    '2026-12-01',
    'mobility_reset',
    5,
    1,
    ['spine_cat_camel'],
    'recovery_choice'
  );
  const afterMobilityReset = reconcileChallengesAndXp(prog, [mobilityResetLog], '2026-12-01');
  assert.equal(afterMobilityReset.newlyCompletedChallenges.length, 0);
  assert.equal(afterMobilityReset.updatedProgression.challengeState?.active.length, 1);
  assert.equal(afterMobilityReset.updatedProgression.challengeState?.active[0].progress, 1);

  const spineHipResetLog = makeTataModeLog(
    '2026-12-02',
    'spine_hip_reset',
    5,
    1,
    ['spine_cat_camel'],
    'recovery_choice'
  );
  const afterBoth = reconcileChallengesAndXp(
    afterMobilityReset.updatedProgression,
    [mobilityResetLog, spineHipResetLog],
    '2026-12-02'
  );
  assert.equal(afterBoth.newlyCompletedChallenges.length, 1);
  assert.equal(afterBoth.newlyCompletedChallenges[0].challengeId, 'free_hips');
  assert.equal(afterBoth.updatedProgression.challengeState?.active.length, 0);
  // 1000 baseline + 30 (5m Tata) + 30 (5m Tata) + 80 (Free Hips) = 1140
  assert.equal(afterBoth.updatedProgression.xp, 1140);
});

// ============================================================================
// 11. Više od 60 završenih izazova ne smije izgubiti starije XP nagrade niti ih duplicirati
// ============================================================================

test('C11. >60 completed challenges preserve older XP rewards permanently in xpLedger without duplication on re-reconciliation or cloud sync', () => {
  const TOTAL_COMPLETED = 65;
  const FREE_HIPS_XP = 80;
  let prog = makeMigratedProgression(1000);
  const allLogs: WorkoutLog[] = [];

  // Complete 65 Free Hips challenges sequentially (respecting cooldown), pushing the oldest 5 out of the 60-item history cap
  let cursorDate = '2026-12-01';
  const completedIds: string[] = [];

  for (let i = 0; i < TOTAL_COMPLETED; i++) {
    const acc = acceptChallenge(prog, allLogs, 'free_hips', cursorDate);
    assert.equal(acc.accepted, true, `Expected challenge #${i + 1} on ${cursorDate} to be accepted`);
    const instId = acc.instance!.id;
    completedIds.push(instId);

    const log1 = makeConfirmedLog(cursorDate, `hip_a_${i}`, 'hip_mobility', ['hip_90_90_switches']);
    const nextDay = addDaysToDateKey(cursorDate, 1);
    const log2 = makeConfirmedLog(nextDay, `hip_b_${i}`, 'hip_mobility', ['hip_90_90_switches']);
    allLogs.push(log1, log2);

    const rec = reconcileChallengesAndXp(acc.updatedProgression, allLogs, nextDay);
    assert.equal(rec.newlyCompletedChallenges.length, 1);
    prog = rec.updatedProgression;

    // Advance past 3-day cooldown for the next cycle
    cursorDate = addDaysToDateKey(nextDay, CHALLENGE_COOLDOWN_DAYS + 1);
  }

  // History stays cleanly capped at 60 items
  assert.equal(prog.challengeState?.history.length, 60);

  // All 65 challenge XP rewards (including the oldest 5 trimmed from history!) MUST still be in xpLedger
  const oldestFiveIds = completedIds.slice(0, 5);
  for (const oldId of oldestFiveIds) {
    assert.equal(
      prog.challengeState?.history.some(h => h.id === oldId),
      false,
      `Expected ${oldId} to be trimmed from 60-item history`
    );
    assert.equal(
      prog.xpLedger?.[getChallengeXpEventId(oldId)],
      FREE_HIPS_XP,
      `Expected trimmed challenge ${oldId} reward to remain in xpLedger`
    );
  }

  const chEntries = Object.entries(prog.xpLedger || {}).filter(([k]) => k.startsWith('ch:'));
  assert.equal(chEntries.length, TOTAL_COMPLETED);

  // Expected total XP: 1000 baseline + 65 * (2 * 65 activity XP) + 65 * 80 challenge XP = 1000 + 8450 + 5200 = 14650
  const expectedXp = 1000 + TOTAL_COMPLETED * 130 + TOTAL_COMPLETED * FREE_HIPS_XP;
  assert.equal(prog.xp, expectedXp);

  // Repeated XP reconciliation and repeated challenge reconciliation MUST NOT lose or duplicate rewards
  const reXp = applyXpReconciliation(prog, allLogs);
  assert.equal(reXp.updatedProgression.xp, expectedXp);
  assert.equal(
    Object.keys(reXp.reconciliation.xpLedger).filter(k => k.startsWith('ch:')).length,
    TOTAL_COMPLETED
  );

  const reChallenges = reconcileChallengesAndXp(reXp.updatedProgression, allLogs, cursorDate);
  assert.equal(reChallenges.updatedProgression.xp, expectedXp);

  // Repeated cloud sync + Firestore sanitization MUST preserve all 65 rewards with zero duplication
  const emptyToday = {
    dateKey: cursorDate,
    workoutId: null,
    completedExerciseIds: [],
    exerciseReps: {},
  };
  const sanitizedCloud = sanitizeProgressionForFirestore(reChallenges.updatedProgression) as Partial<UserProgression>;
  const synced1 = mergeCloudAndLocalData(
    reChallenges.updatedProgression,
    allLogs,
    emptyToday,
    sanitizedCloud,
    allLogs,
    emptyToday,
    { asOfDateKey: cursorDate }
  );
  assert.equal(synced1.progression.xp, expectedXp);
  assert.equal(
    Object.keys(synced1.progression.xpLedger || {}).filter(k => k.startsWith('ch:')).length,
    TOTAL_COMPLETED
  );

  const synced2 = mergeCloudAndLocalData(
    synced1.progression,
    synced1.workoutLogs,
    synced1.todayState,
    sanitizeProgressionForFirestore(synced1.progression) as Partial<UserProgression>,
    synced1.workoutLogs,
    synced1.todayState,
    { asOfDateKey: cursorDate }
  );
  assert.equal(synced2.progression.xp, expectedXp);
  assert.equal(
    Object.keys(synced2.progression.xpLedger || {}).filter(k => k.startsWith('ch:')).length,
    TOTAL_COMPLETED
  );
});

