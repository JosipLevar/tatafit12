import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UserProgression, WorkoutLog } from '../src/types/workout';
import { BOTTOM_NAV_TAB_IDS } from '../src/components/BottomNav';
import { getDefaultProgression } from '../src/utils/storage';
import {
  applyXpReconciliation,
  computeXpReconciliation,
  getLevelInfo,
} from '../src/utils/xpEngine';
import { processWorkoutCompletion } from '../src/utils/progressionEngine';
import { computeWeeklyReview } from '../src/utils/weeklyReviewEngine';
import {
  mergeCloudAndLocalData,
  sanitizeProgressionForFirestore,
} from '../src/utils/cloudSync';
import { getWorkoutDatabase } from '../src/data/workouts';

function makeBaseProgression(overrides: Partial<UserProgression> = {}): UserProgression {
  const def = getDefaultProgression('joza');
  return {
    ...def,
    xp: 500,
    xpBaseline: 500,
    xpLedger: {},
    xpLegacyLogKeys: [],
    xpLegacyCutoffDate: '2026-10-31',
    xpMigratedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeStrengthLog(
  dateKey: string,
  workoutId: string,
  completedIds: string[] = ['split_squat', 'glute_bridge_march'],
  plannedIds: string[] = ['split_squat', 'glute_bridge_march']
): WorkoutLog {
  return {
    schemaVersion: 2,
    dateKey,
    workoutId,
    title: 'Snaga A',
    type: 'strength_a',
    status: 'completed',
    completedAt: `${dateKey}T18:00:00.000Z`,
    durationMinutes: 25,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    modeUsed: 'standard',
    plannedExerciseIds: plannedIds,
    completedExerciseIds: completedIds,
    performedExercises: plannedIds.map(id => ({
      exerciseId: id,
      name: id,
      status: completedIds.includes(id) ? 'completed' : 'skipped',
    })),
  };
}

test('CR1: Main navigation excludes Challenges and Challenges files are completely removed', () => {
  assert.deepEqual([...BOTTOM_NAV_TAB_IDS], ['daily', 'history', 'progress', 'badges', 'more']);
  assert.equal((BOTTOM_NAV_TAB_IDS as readonly string[]).includes('challenges'), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/components/ChallengesView.tsx')), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/utils/challengeEngine.ts')), false);

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.equal(appSrc.includes('ChallengesView'), false);
  assert.equal(appSrc.includes('challengeEngine'), false);
  assert.equal(appSrc.includes('reconcileChallengesAndXp'), false);
  assert.equal(appSrc.includes('completedChallengeNotice'), false);

  const weeklyCardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/WeeklyReviewCard.tsx'),
    'utf8'
  );
  assert.equal(weeklyCardSrc.includes('Izazovi'), false);
  assert.equal(weeklyCardSrc.includes('Izaz.'), false);
  assert.equal(weeklyCardSrc.includes('xpAndChallenges'), false);
});

test('CR2: Completing a workout awards XP cleanly without Challenge Engine', () => {
  const prog = makeBaseProgression({ xp: 500, xpBaseline: 500 });
  const log = makeStrengthLog('2026-12-18', 'strength_a_1');

  const completed = processWorkoutCompletion(
    'strength_a',
    log.workoutId,
    'just_right',
    1,
    prog,
    [log],
    'standard',
    log.completedExerciseIds,
    '2026-12-18'
  );
  const reconciled = applyXpReconciliation(completed.updatedProgression, [log]);

  assert.equal(reconciled.updatedProgression.xp, 620); // 500 baseline + 120 strength_a
  assert.equal(reconciled.updatedProgression.xpLedger?.['act:2026-12-18__strength_a_1'], 120);
});

test('CR3: Editing and deleting a workout recalculates XP accurately without losing historical XP', () => {
  const prog = makeBaseProgression({
    xp: 700,
    xpBaseline: 500,
    xpLedger: { 'ch:ch_strength_base_2026-11-15': 120, 'ch:ch_free_hips_2026-11-20': 80 },
  });

  // Step 1: Complete full strength_a (+120 XP) -> 500 + 200 (historical ch:*) + 120 = 820
  const fullLog = makeStrengthLog(
    '2026-12-18',
    'strength_a_edit',
    ['split_squat', 'glute_bridge_march'],
    ['split_squat', 'glute_bridge_march']
  );
  const afterComplete = applyXpReconciliation(prog, [fullLog]).updatedProgression;
  assert.equal(afterComplete.xp, 820);

  // Step 2: Edit workout to 1 of 2 exercises completed (+60 XP) -> 500 + 200 + 60 = 760
  const editedLog = makeStrengthLog(
    '2026-12-18',
    'strength_a_edit',
    ['split_squat'],
    ['split_squat', 'glute_bridge_march']
  );
  const afterEdit = applyXpReconciliation(afterComplete, [editedLog]).updatedProgression;
  assert.equal(afterEdit.xp, 760);
  assert.equal(afterEdit.xpLedger?.['ch:ch_strength_base_2026-11-15'], 120);
  assert.equal(afterEdit.xpLedger?.['ch:ch_free_hips_2026-11-20'], 80);

  // Step 3: Delete workout -> only activity XP removed; baseline + historical ch:* preserved (700)
  const afterDelete = applyXpReconciliation(afterEdit, []).updatedProgression;
  assert.equal(afterDelete.xp, 700);
  assert.equal(afterDelete.xpLedger?.['act:2026-12-18__strength_a_edit'], undefined);
  assert.equal(afterDelete.xpLedger?.['ch:ch_strength_base_2026-11-15'], 120);
  assert.equal(afterDelete.xpLedger?.['ch:ch_free_hips_2026-11-20'], 80);
});

test('CR4: Weekly Review works cleanly without Challenge data and ignores legacy challengeState', () => {
  const legacyProg = {
    ...makeBaseProgression({
      xp: 700,
      xpBaseline: 500,
      xpLedger: { 'ch:ch_free_hips_2026-12-15': 80 },
    }),
    challengeState: {
      active: [{ id: 'ch_strength_base_2026-12-14', challengeId: 'strength_base', status: 'active' }],
      history: [
        {
          id: 'ch_free_hips_2026-12-15',
          challengeId: 'free_hips',
          status: 'completed',
          completedDateKey: '2026-12-15',
          xpReward: 80,
        },
      ],
    },
  } as unknown as UserProgression;

  const logs = [makeStrengthLog('2026-12-17', 'strength_a_wr')];
  const report = computeWeeklyReview(legacyProg, logs, '2026-12-18');

  assert.equal(report.xpSummary.activityXp7d, 120);
  assert.equal(report.xpSummary.bonusXp7d, 0);
  assert.equal(report.xpSummary.xpEarned7d, 120);
  assert.equal(report.xpSummary.levelInfo.totalXp, 500 + 80 + 120);
  assert.equal(report.xpSummary.levelInfo.level, getLevelInfo(700).level);
});

test('CR5: Loading, sanitizing, and cloud-merging legacy data with challengeState succeeds safely without losing XP', () => {
  const legacyLocal = {
    ...makeBaseProgression({
      xp: 700,
      xpBaseline: 500,
      xpLedger: { 'ch:ch_local_old': 120 },
    }),
    challengeState: {
      active: [{ id: 'corrupt_or_legacy', challengeId: 'unknown_id', progress: 'bad' }],
      history: [{ id: 'ch_local_old', challengeId: 'strength_base', status: 'completed' }],
    },
  } as unknown as UserProgression;

  const legacyCloud = {
    ...makeBaseProgression({
      xp: 680,
      xpBaseline: 500,
      xpLedger: { 'ch:ch_cloud_old': 80 },
    }),
    challengeState: {
      active: [],
      history: [{ id: 'ch_cloud_old', challengeId: 'free_hips', status: 'completed' }],
    },
  } as unknown as UserProgression;

  const log = makeStrengthLog('2026-12-18', 'strength_a_sync');

  const merged = mergeCloudAndLocalData(
    legacyLocal,
    [log],
    {
      dateKey: '2026-12-18',
      workoutId: null,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      exerciseReps: {},
    },
    legacyCloud,
    [log],
    null,
    { asOfDateKey: '2026-12-18' }
  );

  // Retired challengeState is ignored/stripped without crashing
  assert.equal('challengeState' in (merged.progression as unknown as Record<string, unknown>), false);

  // Both local and cloud historical ch:* XP entries + new workout XP are preserved!
  // 500 baseline + 120 (ch_local_old) + 80 (ch_cloud_old) + 120 (strength_a_sync) = 820
  assert.equal(merged.progression.xp, 820);
  assert.equal(merged.progression.xpLedger?.['ch:ch_local_old'], 120);
  assert.equal(merged.progression.xpLedger?.['ch:ch_cloud_old'], 80);

  // Firestore sanitizer omits challengeState completely while preserving historical xpLedger entries
  const sanitized = sanitizeProgressionForFirestore(legacyLocal);
  assert.equal('challengeState' in sanitized, false);
  assert.equal((sanitized.xpLedger as Record<string, number>)['ch:ch_local_old'], 120);
});

test('CR6: Existing user total XP and level never decrease after Challenges removal (including unmigrated legacy baseline)', () => {
  // Case A: Migrated profile with historical ch:* ledger entries and unrecorded challengeState.history
  const migratedProg = {
    ...makeBaseProgression({
      xp: 800,
      xpBaseline: 500,
      xpLedger: {
        'ch:ch_1': 120,
        'ch:ch_2': 180,
      },
    }),
    challengeState: {
      active: [],
      history: [
        // A legacy unrecorded completed challenge must NOT generate new XP after removal
        { id: 'ch_never_awarded', challengeId: 'full_balance', status: 'completed', xpReward: 180 },
      ],
    },
  } as unknown as UserProgression;

  const recA = computeXpReconciliation(migratedProg, []);
  assert.equal(recA.totalXp, 800); // 500 + 120 + 180 preserved intact
  assert.equal(recA.levelInfo.level, getLevelInfo(800).level);
  assert.equal(recA.xpLedger['ch:ch_never_awarded'], undefined); // No new Challenge XP generated

  // Case B: Unmigrated legacy profile with existing XP balance and no xpBaseline yet
  const unmigratedProg = getDefaultProgression('joza');
  unmigratedProg.xp = 1350;
  delete unmigratedProg.xpBaseline;
  delete unmigratedProg.xpLedger;

  const recB = applyXpReconciliation(unmigratedProg, []);
  assert.equal(recB.updatedProgression.xp, 1350);
  assert.equal(recB.updatedProgression.xpBaseline, 1350);
  assert.equal(recB.reconciliation.levelInfo.level, getLevelInfo(1350).level);
});

test('CR7: Standalone workout types (challenge, squat_challenge, walking_challenge, core_challenge) remain intact', () => {
  const db = getWorkoutDatabase(getDefaultProgression('joza'));
  const types = new Set(db.map(w => w.type));
  assert.equal(types.has('challenge'), true);
  assert.equal(types.has('squat_challenge'), true);
  assert.equal(types.has('walking_challenge'), true);
  assert.equal(types.has('core_challenge'), true);
});
