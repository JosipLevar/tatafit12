import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  DailyReadiness,
  EquipmentId,
  UserProgression,
  WorkoutLog,
} from '../src/types/workout';
import {
  DEFAULT_USER_EQUIPMENT,
  EXERCISE_METADATA_REGISTRY,
  isExerciseCompatibleWithEquipment,
} from '../src/data/exerciseCatalog';
import {
  TATA_MODE_CATEGORIES,
  TATA_MODE_DURATIONS,
  TATA_MODE_WORKOUT_ID_PREFIX,
  applyTataModeExerciseSwap,
  buildTataModeSession,
  buildTataModeWorkoutLog,
  deriveMicroCompletionStatus,
  getRecommendedTataModeCategory,
  getTataModeSwapAlternatives,
  getTodayTataModeLogs,
  isStandaloneTataModeLog,
  parseTataModeCategoryFromWorkoutId,
} from '../src/utils/tataModeEngine';
import {
  analyzeCompletedLogExecution,
  computeTrainingBalance,
} from '../src/utils/trainingBalanceEngine';
import {
  classifyActualStrengthSlot,
  computeAdaptiveRecommendation,
  computeStrengthQueueState,
} from '../src/utils/trainingQueueEngine';
import {
  deserializeWorkoutLogFromFirestore,
  sanitizeWorkoutLogForFirestore,
} from '../src/utils/workoutLogSanitizer';
import { TataModeModal } from '../src/components/TataModeModal';

const BASE_DATE = '2026-04-15';

const BASE_PROGRESSION: UserProgression = {
  calisthenicsLevel: 1,
  runningLevel: 1,
  runningDistanceKm: 2,
  cardioEngineLevel: 1,
  challengePushups: 50,
  walkingStepsTarget: 7000,
  coreChallengeReps: 60,
  squatsChallengeReps: 60,
  shadowBoxingLevel: 1,
  bjjFlowLevel: 1,
  animalFlowLevel: 1,
  backRehabCount: 2,
  totalWorkoutsCompleted: 8,
  skippedWorkoutsCount: 0,
  currentStreak: 3,
  bestStreak: 5,
  lastCompletedDate: '2026-04-14',
  lastSkippedDate: null,
  xp: 350,
  streakFreezes: 1,
  unlockedBadges: [],
  equipmentInventory: [...DEFAULT_USER_EQUIPMENT],
  preferences: {
    dadMode: true,
    soundEnabled: false,
    backInjuryAwareness: true,
    activeTataMode: 'standard',
  },
};

function makeMainStrengthLog(
  dateKey: string,
  type: 'strength_a' | 'strength_b' | 'strength_c',
  exerciseIds: string[]
): WorkoutLog {
  return {
    schemaVersion: 2,
    dateKey,
    workoutId: `main_${type}_${dateKey}`,
    title: `Main ${type}`,
    type,
    status: 'completed',
    completedAt: `${dateKey}T17:00:00.000Z`,
    durationMinutes: 35,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: '',
    modeUsed: 'standard',
    completedExerciseIds: exerciseIds,
    plannedExerciseIds: exerciseIds,
    performedExercises: exerciseIds.map(id => ({
      exerciseId: id,
      name: id,
      status: 'completed' as const,
      plannedSets: 3,
      completedSets: 3,
      painRating: 1,
    })),
  };
}

// Allowed WorkoutLog Firestore document keys mirroring firestore.rules `isValidWorkoutLog`
const ALLOWED_FIRESTORE_WORKOUT_LOG_KEYS = new Set([
  'ownerId',
  'schemaVersion',
  'dateKey',
  'workoutId',
  'title',
  'type',
  'status',
  'completedAt',
  'durationMinutes',
  'painRating',
  'difficultyFeedback',
  'userNotes',
  'completedExerciseIds',
  'rpe',
  'modeUsed',
  'challengeRepsCompleted',
  'metrics',
  'plannedWorkoutId',
  'plannedTitle',
  'plannedType',
  'plannedExerciseIds',
  'skippedExerciseIds',
  'replacedExercises',
  'performedExercises',
  'sessionConfirmedWithoutExerciseTracking',
]);

describe('TataFit 2.0 – Faza 4 Korak 2: Tata Mode Engine & UI', () => {
  it('generates valid, equipment-safe sessions across all 7 categories × 5 durations (35 combinations)', () => {
    const expectedMinExercises: Record<number, number> = {
      3: 2,
      5: 3,
      8: 3,
      10: 4,
      15: 5,
    };

    assert.equal(TATA_MODE_DURATIONS.length, 5);
    assert.deepEqual([...TATA_MODE_DURATIONS], [3, 5, 8, 10, 15]);
    assert.equal(TATA_MODE_CATEGORIES.length, 7);

    for (const cat of TATA_MODE_CATEGORIES) {
      for (const durationMin of TATA_MODE_DURATIONS) {
        const session = buildTataModeSession({
          categoryId: cat.id,
          durationMin,
          dateKey: BASE_DATE,
          workoutLogs: [],
          ownedEquipment: DEFAULT_USER_EQUIPMENT,
          progression: BASE_PROGRESSION,
        });

        assert.ok(
          session.sessionId.startsWith(TATA_MODE_WORKOUT_ID_PREFIX),
          `sessionId must start with tata_micro_: ${session.sessionId}`
        );
        assert.ok(
          session.sessionId.length <= 128,
          `sessionId must be <= 128 chars: ${session.sessionId.length}`
        );
        assert.equal(parseTataModeCategoryFromWorkoutId(session.sessionId), cat.id);
        assert.equal(
          session.activeExercises.length,
          expectedMinExercises[durationMin],
          `${cat.id} ${durationMin}m should have ${expectedMinExercises[durationMin]} exercises`
        );

        const uniqueIds = new Set(session.activeExercises.map(e => e.id));
        assert.equal(
          uniqueIds.size,
          session.activeExercises.length,
          `Duplicate exercise in ${cat.id} ${durationMin}m`
        );

        for (const ex of session.activeExercises) {
          assert.ok(
            EXERCISE_METADATA_REGISTRY[ex.id],
            `Exercise ${ex.id} must exist in EXERCISE_METADATA_REGISTRY`
          );
          assert.ok(
            isExerciseCompatibleWithEquipment(ex, DEFAULT_USER_EQUIPMENT),
            `Exercise ${ex.id} must be compatible with DEFAULT_USER_EQUIPMENT`
          );
          if (ex.isTimed && typeof ex.durationSeconds === 'number') {
            assert.ok(
              ex.durationSeconds <= 90,
              `Timed exercise ${ex.id} in ${durationMin}m micro session should not exceed 90s (got ${ex.durationSeconds}s)`
            );
          }
        }
      }
    }
  });

  it('strictly respects restricted equipment (mat-only user never gets band, blocks, or parallettes exercises)', () => {
    const matOnly: EquipmentId[] = ['yoga_mat'];

    for (const cat of TATA_MODE_CATEGORIES) {
      const session = buildTataModeSession({
        categoryId: cat.id,
        durationMin: 10,
        dateKey: BASE_DATE,
        workoutLogs: [],
        ownedEquipment: matOnly,
        progression: { ...BASE_PROGRESSION, equipmentInventory: matOnly },
      });

      assert.ok(
        session.activeExercises.length >= 2,
        `${cat.id} must still build a session for mat-only`
      );
      for (const ex of session.activeExercises) {
        assert.ok(
          isExerciseCompatibleWithEquipment(ex, matOnly),
          `Exercise ${ex.id} violated mat-only equipment constraint`
        );
      }
    }
  });

  it('prioritizes pulling exercises when Training Balance shows push dominance / underrepresented pulling', () => {
    // Log two push-heavy main sessions so pushing >> pulling and true pulling is underrepresented
    const pushHeavyLogs: WorkoutLog[] = [
      makeMainStrengthLog('2026-04-13', 'strength_b', [
        'upper_deep_pushups_handles',
        'upper_pike_shoulder_pushup',
        'upper_triceps_dips_couch',
      ]),
      makeMainStrengthLog('2026-04-14', 'strength_b', [
        'upper_deep_pushups_handles',
        'upper_pike_shoulder_pushup',
      ]),
    ];

    const balance = computeTrainingBalance(pushHeavyLogs, BASE_DATE);
    assert.equal(balance.pullingAudit.isTruePullingUnderrepresented, true);
    assert.equal(balance.pullingAudit.truePullingStrengthUnits7d, 0);

    const upperSession = buildTataModeSession({
      categoryId: 'upper_micro',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: pushHeavyLogs,
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
      balanceReport: balance,
    });

    const ids = upperSession.activeExercises.map(e => e.id);
    assert.ok(
      ids.some(
        id =>
          id === 'band_seated_row' ||
          id === 'band_split_stance_row' ||
          id === 'band_pull_apart'
      ),
      `Expected pulling exercise prioritized in upper_micro when pulling lags, got: ${ids.join(', ')}`
    );
  });

  it('works cleanly without DailyReadiness and applies conservative guards under red readiness or recent pain', () => {
    // 1. Works with readiness === undefined
    const noReadinessSession = buildTataModeSession({
      categoryId: 'spine_hip_reset',
      durationMin: 8,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
      readiness: undefined,
    });
    assert.equal(noReadinessSession.conservativeGuardActive, false);
    assert.equal(noReadinessSession.activeExercises.length, 3);

    // 2. Under RED readiness: recommends spine_hip_reset, drops sets to 1, blocks high-demand & Jefferson Curl
    const redReadiness: DailyReadiness = {
      dateKey: BASE_DATE,
      sleepQuality: 'poor',
      energyLevel: 'exhausted',
      muscleSoreness: 'severe',
      jointOrSpinePain: 'severe',
      level: 'red',
      isVolumeReduced: true,
      timestamp: '2026-04-15T07:00:00.000Z',
    };

    const recRed = getRecommendedTataModeCategory({
      dateKey: BASE_DATE,
      workoutLogs: [],
      readiness: redReadiness,
    });
    assert.equal(recRed.categoryId, 'spine_hip_reset');

    const redSpineSession = buildTataModeSession({
      categoryId: 'spine_hip_reset',
      durationMin: 15,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
      readiness: redReadiness,
    });
    assert.equal(redSpineSession.conservativeGuardActive, true);
    assert.ok(redSpineSession.safetyNoteHr && redSpineSession.safetyNoteHr.length > 0);
    assert.ok(
      !redSpineSession.activeExercises.some(e => e.id === 'back_jefferson_curl'),
      'Jefferson Curl MUST NEVER appear under red readiness'
    );
    for (const ex of redSpineSession.activeExercises) {
      assert.equal(ex.sets, 1, 'Red readiness micro-session should cap volume to 1 set');
    }

    // 3. Strict Jefferson Curl guard in 3-min & 5-min sessions even with green/no readiness
    for (const shortDur of [3, 5] as const) {
      const shortSpine = buildTataModeSession({
        categoryId: 'spine_hip_reset',
        durationMin: shortDur,
        dateKey: BASE_DATE,
        workoutLogs: [],
        ownedEquipment: DEFAULT_USER_EQUIPMENT,
      });
      assert.ok(
        !shortSpine.activeExercises.some(e => e.id === 'back_jefferson_curl'),
        `Jefferson Curl must not appear in ${shortDur}m micro-session`
      );
    }

    // 4. Recent per-exercise pain (painRating >= 2) excludes that painful exercise
    const recentPainLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-04-14',
      workoutId: 'main_legs_2026-04-14',
      title: 'Donji dio',
      type: 'strength_a',
      status: 'completed',
      completedAt: '2026-04-14T18:00:00.000Z',
      durationMinutes: 30,
      painRating: 3,
      difficultyFeedback: 'too_hard',
      userNotes: '',
      modeUsed: 'standard',
      completedExerciseIds: ['legs_tempo_box_squat'],
      plannedExerciseIds: ['legs_tempo_box_squat'],
      performedExercises: [
        {
          exerciseId: 'legs_tempo_box_squat',
          name: 'Tempo Box Squat',
          status: 'completed',
          plannedSets: 3,
          painRating: 3,
        },
      ],
    };

    const lowerAfterPain = buildTataModeSession({
      categoryId: 'lower_micro',
      durationMin: 10,
      dateKey: BASE_DATE,
      workoutLogs: [recentPainLog],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    assert.equal(lowerAfterPain.conservativeGuardActive, true);
    assert.ok(
      !lowerAfterPain.activeExercises.some(e => e.id === 'legs_tempo_box_squat'),
      'Recently painful exercise must be excluded from new Tata Mode session'
    );
  });

  it('supports equipment-safe exercise swapping and honest replacement + skip logging', () => {
    const initial = buildTataModeSession({
      categoryId: 'upper_micro',
      durationMin: 8,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    const firstOriginal = initial.activeExercises[0];
    const secondEx = initial.activeExercises[1];
    const thirdEx = initial.activeExercises[2];

    const alternatives = getTataModeSwapAlternatives(firstOriginal.id, initial, {
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    assert.ok(alternatives.length >= 2, 'Should offer multiple equipment-safe swap alternatives');
    for (const alt of alternatives) {
      assert.ok(isExerciseCompatibleWithEquipment(alt, DEFAULT_USER_EQUIPMENT));
      assert.ok(!initial.activeExercises.some(e => e.id === alt.id));
    }

    const swapped = applyTataModeExerciseSwap(initial, firstOriginal.id, alternatives[0]);
    assert.equal(swapped.activeExercises[0].id, alternatives[0].id);
    assert.equal(swapped.exerciseReplacements[firstOriginal.id]?.id, alternatives[0].id);

    const log = buildTataModeWorkoutLog({
      session: swapped,
      completedExerciseIds: [alternatives[0].id, secondEx.id],
      skippedExerciseIds: [thirdEx.id],
      finishMode: 'complete',
    });

    assert.equal(log.modeUsed, 'micro');
    assert.equal(deriveMicroCompletionStatus(log), 'partial');
    assert.equal(log.replacedExercises?.length, 1);
    assert.equal(log.replacedExercises?.[0].originalExerciseId, firstOriginal.id);
    assert.equal(log.replacedExercises?.[0].replacementExerciseId, alternatives[0].id);

    const swappedRow = log.performedExercises?.find(r => r.exerciseId === alternatives[0].id);
    assert.equal(swappedRow?.status, 'completed');
    assert.equal(swappedRow?.wasReplaced, true);
    assert.equal(swappedRow?.originalExerciseId, firstOriginal.id);

    const skippedRow = log.performedExercises?.find(r => r.exerciseId === thirdEx.id);
    assert.equal(skippedRow?.status, 'skipped');
    assert.ok(log.skippedExerciseIds?.includes(thirdEx.id));
  });

  it('derives all 4 MicroCompletionStatus states honestly via Option A without fabricating exercises or adding new WorkoutLog fields', () => {
    const session = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 5, // 3 exercises
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    const [ex1, ex2, ex3] = session.activeExercises;

    // 1. FULL (all exercises individually confirmed)
    const fullTicked = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [ex1.id, ex2.id, ex3.id],
      skippedExerciseIds: [],
      finishMode: 'complete',
    });
    assert.equal(deriveMicroCompletionStatus(fullTicked), 'full');
    assert.equal(fullTicked.completedExerciseIds.length, 3);
    assert.equal(fullTicked.sessionConfirmedWithoutExerciseTracking, undefined);

    // 2. FULL (explicit whole-session confirmation with 0 ticked — NEVER fabricates exercise 'completed')
    const fullWholeSession = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      finishMode: 'complete',
      sessionConfirmedWithoutExerciseTracking: true,
    });
    assert.equal(deriveMicroCompletionStatus(fullWholeSession), 'full');
    assert.equal(fullWholeSession.sessionConfirmedWithoutExerciseTracking, true);
    assert.deepEqual(fullWholeSession.completedExerciseIds, []);
    assert.ok(
      fullWholeSession.performedExercises?.every(r => r.status === 'unconfirmed'),
      'Whole-session confirmation MUST NOT fabricate individual exercises as completed'
    );

    // 3. PARTIAL (some ticked, finished normally -> unticked recorded as skipped)
    const partialLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [ex1.id, ex2.id],
      skippedExerciseIds: [],
      finishMode: 'complete',
    });
    assert.equal(deriveMicroCompletionStatus(partialLog), 'partial');
    assert.equal(
      partialLog.performedExercises?.find(r => r.exerciseId === ex3.id)?.status,
      'skipped'
    );

    // 4. INTERRUPTED (some ticked, interrupted early -> unreached stay 'unconfirmed')
    const interruptedLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [ex1.id],
      skippedExerciseIds: [],
      finishMode: 'interrupted',
    });
    assert.equal(deriveMicroCompletionStatus(interruptedLog), 'interrupted');
    assert.equal(
      interruptedLog.performedExercises?.find(r => r.exerciseId === ex1.id)?.status,
      'completed'
    );
    assert.equal(
      interruptedLog.performedExercises?.find(r => r.exerciseId === ex2.id)?.status,
      'unconfirmed'
    );
    assert.equal(
      interruptedLog.performedExercises?.find(r => r.exerciseId === ex3.id)?.status,
      'unconfirmed'
    );

    // 5. UNCONFIRMED (0 ticked and NOT explicitly confirmed — default false!)
    const unconfirmedLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      finishMode: 'complete',
    });
    assert.equal(deriveMicroCompletionStatus(unconfirmedLog), 'unconfirmed');
    assert.equal(unconfirmedLog.sessionConfirmedWithoutExerciseTracking, undefined);
    assert.deepEqual(unconfirmedLog.completedExerciseIds, []);
    assert.ok(
      unconfirmedLog.performedExercises?.every(r => r.status === 'unconfirmed'),
      'Unconfirmed session must leave all exercises unconfirmed'
    );

    // Verify ALL 5 logs pass Firestore sanitizer with ZERO unknown fields and preserve Option A status round-trip
    for (const log of [
      fullTicked,
      fullWholeSession,
      partialLog,
      interruptedLog,
      unconfirmedLog,
    ]) {
      const expectedStatus = deriveMicroCompletionStatus(log);
      const sanitized = sanitizeWorkoutLogForFirestore(log, 'uid_test_user');
      for (const key of Object.keys(sanitized)) {
        assert.ok(
          ALLOWED_FIRESTORE_WORKOUT_LOG_KEYS.has(key),
          `Unexpected field "${key}" would violate firestore.rules isValidWorkoutLog`
        );
      }
      const restored = deserializeWorkoutLogFromFirestore(sanitized);
      assert.equal(
        deriveMicroCompletionStatus(restored),
        expectedStatus,
        `Firestore round-trip changed MicroCompletionStatus for ${log.workoutId}`
      );
    }
  });

  it('NEVER advances A/B/C/D strength queue and NEVER unlocks Trening D', () => {
    const microLogs: WorkoutLog[] = [];
    const categoriesToLog = [
      'upper_micro',
      'lower_micro',
      'core_stability',
      'mobility_reset',
      'spine_hip_reset',
    ] as const;

    categoriesToLog.forEach((catId, idx) => {
      const session = buildTataModeSession({
        categoryId: catId,
        durationMin: 10,
        dateKey: BASE_DATE,
        workoutLogs: microLogs,
        ownedEquipment: DEFAULT_USER_EQUIPMENT,
        sequenceNumber: idx + 1,
      });
      const log = buildTataModeWorkoutLog({
        session,
        completedExerciseIds: session.activeExercises.map(e => e.id),
        skippedExerciseIds: [],
        finishMode: 'complete',
      });
      const analyzed = analyzeCompletedLogExecution(log, BASE_DATE);
      assert.ok(analyzed, `Expected confirmed micro log ${log.workoutId} to be analyzable`);
      assert.equal(classifyActualStrengthSlot(analyzed), null);
      microLogs.push(log);
    });

    const queueOnlyMicro = computeStrengthQueueState(microLogs, BASE_DATE);
    assert.equal(queueOnlyMicro.nextNaturalSlot, 'A');
    assert.equal(queueOnlyMicro.lastCompletedSlot, null);
    assert.equal(queueOnlyMicro.strengthCompletedCount7d, 0);

    // Even alongside 2 real strength workouts (A and B), 5 Tata Mode micro-sessions MUST NOT advance to D or unlock Trening D
    const mixedLogs: WorkoutLog[] = [
      makeMainStrengthLog('2026-04-12', 'strength_a', [
        'legs_tempo_box_squat',
        'hip_hinge_b_stance_rdl',
        'back_glute_bridge',
      ]),
      makeMainStrengthLog('2026-04-14', 'strength_b', [
        'band_seated_row',
        'upper_deep_pushups_handles',
        'band_pull_apart',
      ]),
      ...microLogs,
    ];
    const queueMixed = computeStrengthQueueState(mixedLogs, BASE_DATE);
    assert.equal(queueMixed.nextNaturalSlot, 'C');
    assert.equal(queueMixed.strengthCompletedCount7d, 2);

    const adaptiveRec = computeAdaptiveRecommendation({
      dateKey: '2026-04-16',
      progression: BASE_PROGRESSION,
      workoutLogs: mixedLogs,
      readinessLevel: 'green',
    });
    assert.notEqual(
      adaptiveRec.recommendedSlot,
      'D',
      'Tata Mode micro-sessions MUST NEVER unlock optional Trening D'
    );
    assert.notEqual(adaptiveRec.recommendedWorkoutType, 'strength_d');
  });

  it('credits Training Balance ONLY for confirmed Tata Mode exercises (0 credit for unconfirmed logs)', () => {
    const session = buildTataModeSession({
      categoryId: 'upper_micro',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    const confirmedLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: session.activeExercises.map(e => e.id),
      skippedExerciseIds: [],
      finishMode: 'complete',
    });

    const unconfirmedLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      finishMode: 'complete',
    });

    const balanceWithConfirmed = computeTrainingBalance([confirmedLog], BASE_DATE);
    const balanceWithUnconfirmed = computeTrainingBalance([unconfirmedLog], BASE_DATE);

    const confirmedTotalCredits = Object.values(balanceWithConfirmed.categories).reduce(
      (sum, rec) => sum + rec.workUnits7d,
      0
    );
    const unconfirmedTotalCredits = Object.values(balanceWithUnconfirmed.categories).reduce(
      (sum, rec) => sum + rec.workUnits7d,
      0
    );

    assert.ok(
      confirmedTotalCredits > 0,
      'Confirmed Tata Mode exercises should credit Training Balance'
    );
    assert.equal(
      unconfirmedTotalCredits,
      0,
      'Unconfirmed Tata Mode log must credit ZERO in Training Balance'
    );
  });

  it('generates unique incremented sessionIds for multiple Tata Mode sessions on the same day and isolates standalone logs', () => {
    const firstSession = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    const firstLog = buildTataModeWorkoutLog({
      session: firstSession,
      completedExerciseIds: firstSession.activeExercises.map(e => e.id),
      skippedExerciseIds: [],
      finishMode: 'complete',
    });

    const secondSession = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [firstLog],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    const secondLog = buildTataModeWorkoutLog({
      session: secondSession,
      completedExerciseIds: [secondSession.activeExercises[0].id],
      skippedExerciseIds: [],
      finishMode: 'interrupted',
    });

    assert.notEqual(firstSession.sessionId, secondSession.sessionId);
    assert.ok(firstSession.sessionId.endsWith('_1'));
    assert.ok(secondSession.sessionId.endsWith('_2'));

    const mainLog = makeMainStrengthLog(BASE_DATE, 'strength_a', ['legs_tempo_box_squat']);
    assert.equal(isStandaloneTataModeLog(firstLog), true);
    assert.equal(isStandaloneTataModeLog(secondLog), true);
    assert.equal(isStandaloneTataModeLog(mainLog), false);

    const todayMicros = getTodayTataModeLogs([mainLog, firstLog, secondLog], BASE_DATE);
    assert.equal(todayMicros.length, 2);
  });

  it('renders TataModeModal cleanly with all 5 durations and 7 categories', () => {
    const closedMarkup = renderToStaticMarkup(
      React.createElement(TataModeModal, {
        isOpen: false,
        onClose: () => {},
        dateKey: BASE_DATE,
        workoutLogs: [],
        ownedEquipment: DEFAULT_USER_EQUIPMENT,
        progression: BASE_PROGRESSION,
        onSaveTataModeLog: () => {},
      })
    );
    assert.equal(closedMarkup, '');

    const openMarkup = renderToStaticMarkup(
      React.createElement(TataModeModal, {
        isOpen: true,
        onClose: () => {},
        dateKey: BASE_DATE,
        workoutLogs: [],
        ownedEquipment: DEFAULT_USER_EQUIPMENT,
        progression: BASE_PROGRESSION,
        onSaveTataModeLog: () => {},
      })
    );

    assert.ok(openMarkup.includes('Tata Mode — Mikro-trening'));
    for (const min of TATA_MODE_DURATIONS) {
      assert.ok(openMarkup.includes(`${min} min`), `Missing duration ${min} min in modal`);
    }
    for (const cat of TATA_MODE_CATEGORIES) {
      const escapedTitle = cat.titleHr.replace(/&/g, '&amp;');
      assert.ok(
        openMarkup.includes(cat.titleHr) || openMarkup.includes(escapedTitle),
        `Missing category ${cat.titleHr} in modal`
      );
    }
  });
});
