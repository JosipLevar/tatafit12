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
  INITIAL_TATA_MODE_FEEDBACK_STATE,
  TATA_MODE_CATEGORIES,
  TATA_MODE_CATEGORY_POOLS,
  TATA_MODE_DURATIONS,
  TATA_MODE_WORKOUT_ID_PREFIX,
  applyTataModeExerciseSwap,
  applyTataModeToggleCompleted,
  applyTataModeToggleSkipped,
  buildTataModeSession,
  buildTataModeWorkoutLog,
  canConfirmWholeTataModeSession,
  deriveMicroCompletionStatus,
  extractTataModeSafetyContext,
  getRecommendedTataModeCategory,
  getTataModeSwapAlternatives,
  getTodayTataModeLogs,
  isStandaloneTataModeLog,
  measureTataModeElapsedDuration,
  parseTataModeCategoryFromWorkoutId,
  previewTataModeCompletionStatus,
  validateTataModeFeedback,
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
  'sessionId',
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
      painRating: 1,
      difficulty: 'just_right',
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
      painRating: 1,
      difficulty: 'just_right',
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
      painRating: 1,
      difficulty: 'just_right',
    });
    assert.equal(deriveMicroCompletionStatus(fullWholeSession), 'full');
    assert.equal(fullWholeSession.sessionConfirmedWithoutExerciseTracking, true);
    assert.deepEqual(fullWholeSession.completedExerciseIds, []);
    assert.ok(
      fullWholeSession.performedExercises?.every(r => r.status === 'unconfirmed'),
      'Whole-session confirmation MUST NOT fabricate individual exercises as completed'
    );

    // 3. PARTIAL (some ticked + remaining explicitly skipped -> skipped stays skipped, status is partial)
    const partialLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [ex1.id, ex2.id],
      skippedExerciseIds: [ex3.id],
      finishMode: 'complete',
      painRating: 1,
      difficulty: 'just_right',
    });
    assert.equal(deriveMicroCompletionStatus(partialLog), 'partial');
    assert.equal(
      partialLog.performedExercises?.find(r => r.exerciseId === ex3.id)?.status,
      'skipped'
    );

    // 3b. Phase 5.2 guard: unticked exercise without explicit skip NEVER auto-converts to 'skipped'
    const partialWithUnticked = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [ex1.id, ex2.id],
      skippedExerciseIds: [],
      finishMode: 'complete',
      painRating: 1,
      difficulty: 'just_right',
    });
    assert.equal(
      partialWithUnticked.performedExercises?.find(r => r.exerciseId === ex3.id)?.status,
      'unconfirmed'
    );

    // 4. INTERRUPTED (some ticked, interrupted early -> unreached stay 'unconfirmed')
    const interruptedLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [ex1.id],
      skippedExerciseIds: [],
      finishMode: 'interrupted',
      painRating: 1,
      difficulty: 'just_right',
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
      painRating: 1,
      difficulty: 'just_right',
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
        painRating: 1,
        difficulty: 'just_right',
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
      painRating: 1,
      difficulty: 'just_right',
    });

    const unconfirmedLog = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      finishMode: 'complete',
      painRating: 1,
      difficulty: 'just_right',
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
      painRating: 1,
      difficulty: 'just_right',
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
      painRating: 1,
      difficulty: 'just_right',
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

describe('TataFit 2.0 – Korekcija Koraka 2.1: Sigurnosni fallback, potvrda sesije i stvarno trajanje', () => {
  // --------------------------------------------------------------------------
  // 1. SIGURNOSNI FALLBACK
  // --------------------------------------------------------------------------
  it('1.1: NEVER bypasses safety filters or injects unrelated categories when all category candidates are recently painful', () => {
    const corePool = TATA_MODE_CATEGORY_POOLS.core_stability;
    const allCorePainfulLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-04-14',
      workoutId: 'pain_core_2026-04-14',
      title: 'Bolni core zapis',
      type: 'core_challenge',
      status: 'completed',
      completedAt: '2026-04-14T18:00:00.000Z',
      durationMinutes: 15,
      painRating: 3,
      difficultyFeedback: 'too_hard',
      userNotes: '',
      modeUsed: 'standard',
      completedExerciseIds: [...corePool],
      plannedExerciseIds: [...corePool],
      performedExercises: corePool.map(id => ({
        exerciseId: id,
        name: id,
        status: 'completed' as const,
        plannedSets: 2,
        painRating: 3,
      })),
    };

    const session = buildTataModeSession({
      categoryId: 'core_stability',
      durationMin: 10,
      dateKey: BASE_DATE,
      workoutLogs: [allCorePainfulLog],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    assert.equal(session.activeExercises.length, 0, 'Must return 0 exercises instead of unsafe fallback');
    assert.equal(session.canStart, false, 'Session with 0 safe exercises must disable starting');
    assert.ok(
      session.insufficientSafeExercisesReasonHr &&
        session.insufficientSafeExercisesReasonHr.length > 0,
      'Must clearly explain in Croatian why no safe exercises are available'
    );
    // Double check ZERO painful exercises and ZERO cross-category exercises leaked
    for (const ex of session.activeExercises) {
      assert.ok(!corePool.includes(ex.id));
    }
  });

  it('1.2: allows a shorter session with fewer safe exercises (without injecting unsafe or cross-category alternatives) and explains why', () => {
    const cardioPool = TATA_MODE_CATEGORY_POOLS.cardio_micro;
    // Mark all except 2 cardio exercises as recently painful
    const painfulSubset = cardioPool.slice(2);
    const partialPainLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-04-14',
      workoutId: 'pain_cardio_2026-04-14',
      title: 'Kardio nelagoda',
      type: 'walking_challenge',
      status: 'completed',
      completedAt: '2026-04-14T18:00:00.000Z',
      durationMinutes: 15,
      painRating: 3,
      difficultyFeedback: 'too_hard',
      userNotes: '',
      modeUsed: 'standard',
      completedExerciseIds: [...painfulSubset],
      plannedExerciseIds: [...painfulSubset],
      performedExercises: painfulSubset.map(id => ({
        exerciseId: id,
        name: id,
        status: 'completed' as const,
        plannedSets: 2,
        painRating: 2,
      })),
    };

    // 15-min requests 5 exercises, but only 2 safe cardio exercises exist
    const session = buildTataModeSession({
      categoryId: 'cardio_micro',
      durationMin: 15,
      dateKey: BASE_DATE,
      workoutLogs: [partialPainLog],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    assert.equal(session.requestedExerciseCount, 5);
    assert.equal(session.canStart, true);
    assert.equal(session.activeExercises.length, 2, 'Should include only the 2 safe same-category exercises');
    assert.ok(
      session.insufficientSafeExercisesReasonHr &&
        session.insufficientSafeExercisesReasonHr.includes('2'),
      'Should clearly explain reduced safe exercise count'
    );
    for (const ex of session.activeExercises) {
      assert.ok(cardioPool.includes(ex.id), `Exercise ${ex.id} must stay strictly within cardio_micro`);
      assert.ok(!painfulSubset.includes(ex.id), `Recently painful exercise ${ex.id} must never be returned`);
    }

    // Swap alternatives must also stay strictly in cardio_micro and never return painful exercises
    const swaps = getTataModeSwapAlternatives(session.activeExercises[0].id, session, {
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
      workoutLogs: [partialPainLog],
    });
    assert.equal(swaps.length, 0, 'Must not leak painful or cross-category exercises into swap alternatives');
  });

  it('1.3: Jefferson Curl and red-readiness guards hold even when all other spine_hip_reset candidates are painful', () => {
    const spineWithoutJefferson = TATA_MODE_CATEGORY_POOLS.spine_hip_reset.filter(
      id => id !== 'back_jefferson_curl'
    );
    const painLog: WorkoutLog = {
      schemaVersion: 2,
      dateKey: '2026-04-14',
      workoutId: 'pain_spine_2026-04-14',
      title: 'Osjetljivost leđa',
      type: 'spine_thoracic',
      status: 'completed',
      completedAt: '2026-04-14T18:00:00.000Z',
      durationMinutes: 15,
      painRating: 3,
      difficultyFeedback: 'too_hard',
      userNotes: '',
      modeUsed: 'standard',
      completedExerciseIds: spineWithoutJefferson,
      plannedExerciseIds: spineWithoutJefferson,
      performedExercises: spineWithoutJefferson.map(id => ({
        exerciseId: id,
        name: id,
        status: 'completed' as const,
        plannedSets: 2,
        painRating: 2,
      })),
    };

    const redReadiness: DailyReadiness = {
      dateKey: BASE_DATE,
      sleepQuality: 'poor',
      energyLevel: 'exhausted',
      muscleSoreness: 'moderate',
      jointOrSpinePain: 'severe',
      level: 'red',
      isVolumeReduced: true,
      timestamp: '2026-04-15T07:00:00.000Z',
    };

    const session = buildTataModeSession({
      categoryId: 'spine_hip_reset',
      durationMin: 15,
      dateKey: BASE_DATE,
      workoutLogs: [painLog],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
      readiness: redReadiness,
    });

    assert.equal(session.activeExercises.length, 0);
    assert.equal(session.canStart, false);
    assert.ok(
      !session.activeExercises.some(e => e.id === 'back_jefferson_curl'),
      'Jefferson Curl must NEVER bypass safety rules'
    );
  });

  // --------------------------------------------------------------------------
  // 2. POTVRDA CIJELE SESIJE BEZ PRAĆENJA VJEŽBI (5 OBVEZNIH SLUČAJEVA)
  // --------------------------------------------------------------------------
  it('2.1: 0 completed, 0 skipped, explicit whole-session confirmation -> full (without fabricating exercise completed)', () => {
    const session = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    const log = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      finishMode: 'complete',
      sessionConfirmedWithoutExerciseTracking: true,
      elapsedSeconds: 300,
      painRating: 1,
      difficulty: 'just_right',
    });

    assert.equal(log.sessionConfirmedWithoutExerciseTracking, true);
    assert.equal(deriveMicroCompletionStatus(log), 'full');
    assert.deepEqual(log.completedExerciseIds, []);
    assert.ok(log.performedExercises?.every(r => r.status === 'unconfirmed'));
  });

  it('2.2: 0 completed, 1 skipped, explicit whole-session confirmation -> MUST NOT be full', () => {
    const session = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 5, // 3 exercises
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    const [ex1] = session.activeExercises;

    const log = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [],
      skippedExerciseIds: [ex1.id],
      finishMode: 'complete',
      sessionConfirmedWithoutExerciseTracking: true,
      elapsedSeconds: 180,
      painRating: 1,
      difficulty: 'just_right',
    });

    assert.notEqual(log.sessionConfirmedWithoutExerciseTracking, true);
    assert.notEqual(deriveMicroCompletionStatus(log), 'full');
    assert.equal(deriveMicroCompletionStatus(log), 'unconfirmed');
    assert.deepEqual(log.skippedExerciseIds, [ex1.id]);

    // Defensive check on deriveMicroCompletionStatus even if a tampered log has both skipped & flag
    const tamperedLog: WorkoutLog = {
      ...log,
      sessionConfirmedWithoutExerciseTracking: true,
    };
    assert.notEqual(deriveMicroCompletionStatus(tamperedLog), 'full');
    assert.equal(deriveMicroCompletionStatus(tamperedLog), 'unconfirmed');
  });

  it('2.3: all exercises skipped, explicit whole-session confirmation -> MUST NOT be full', () => {
    const session = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    const allIds = session.activeExercises.map(e => e.id);

    const log = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: [],
      skippedExerciseIds: allIds,
      finishMode: 'complete',
      sessionConfirmedWithoutExerciseTracking: true,
      elapsedSeconds: 60,
      painRating: 1,
      difficulty: 'just_right',
    });

    assert.notEqual(log.sessionConfirmedWithoutExerciseTracking, true);
    assert.notEqual(deriveMicroCompletionStatus(log), 'full');
    assert.equal(deriveMicroCompletionStatus(log), 'unconfirmed');
    assert.equal(log.skippedExerciseIds?.length, allIds.length);
  });

  it('2.4: empty session (0 active exercises), explicit whole-session confirmation -> MUST NOT be full', () => {
    const baseSession = buildTataModeSession({
      categoryId: 'core_stability',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    const emptySession = {
      ...baseSession,
      canStart: false,
      plannedExercises: [],
      activeExercises: [],
    };

    const log = buildTataModeWorkoutLog({
      session: emptySession,
      completedExerciseIds: [],
      skippedExerciseIds: [],
      finishMode: 'complete',
      sessionConfirmedWithoutExerciseTracking: true,
      elapsedSeconds: 60,
      painRating: 1,
      difficulty: 'just_right',
    });

    assert.notEqual(log.sessionConfirmedWithoutExerciseTracking, true);
    assert.notEqual(deriveMicroCompletionStatus(log), 'full');
    assert.equal(deriveMicroCompletionStatus(log), 'unconfirmed');
    assert.deepEqual(log.performedExercises, []);
    assert.equal(canConfirmWholeTataModeSession(0, [], []), false);
  });

  it('2.5: marking an exercise as skipped after enabling whole-session confirmation clears the confirmation in UI state', () => {
    // Initial: 3 exercises, user checks whole-session confirmation checkbox
    assert.equal(canConfirmWholeTataModeSession(3, [], []), true);
    const confirmedState = {
      completedIds: [] as string[],
      skippedIds: [] as string[],
      confirmWholeSessionWithoutTracking: true,
    };

    // User now clicks "Preskoči" on ex1
    const afterSkip = applyTataModeToggleSkipped(confirmedState, 'cat_cow');
    assert.deepEqual(afterSkip.skippedIds, ['cat_cow']);
    assert.equal(
      afterSkip.confirmWholeSessionWithoutTracking,
      false,
      'Skipping an exercise MUST automatically uncheck whole-session confirmation'
    );
    assert.equal(
      canConfirmWholeTataModeSession(3, afterSkip.completedIds, afterSkip.skippedIds),
      false,
      'Checkbox MUST be hidden/disabled whenever any exercise is skipped'
    );

    // Also verify toggling completed clears confirmation
    const afterComplete = applyTataModeToggleCompleted(confirmedState, 'cat_cow');
    assert.equal(afterComplete.confirmWholeSessionWithoutTracking, false);
  });

  // --------------------------------------------------------------------------
  // 3. STVARNO TRAJANJE SESIJE (3 OBVEZNA SLUČAJA + FIRESTORE ROUND-TRIP)
  // --------------------------------------------------------------------------
  it('3.1: 15-min planned session finished after shorter elapsed time saves actual elapsed duration (not 15)', () => {
    const session15 = buildTataModeSession({
      categoryId: 'upper_micro',
      durationMin: 15,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    // Finished after 4 minutes 0 seconds (240_000 ms)
    const startMs = 1_000_000;
    const endMs = startMs + 240_000;
    const log = buildTataModeWorkoutLog({
      session: session15,
      completedExerciseIds: session15.activeExercises.map(e => e.id),
      skippedExerciseIds: [],
      finishMode: 'complete',
      startedAtMs: startMs,
      endedAtMs: endMs,
      painRating: 1,
      difficulty: 'just_right',
    });

    assert.equal(log.durationMinutes, 4, 'Must store measured 4 min, NOT planned 15 min');
    assert.notEqual(log.durationMinutes, 15);
    assert.equal(log.metrics?.actualDurationSec, 240);

    // Verify existing Firestore schema compatibility (zero new fields)
    const sanitized = sanitizeWorkoutLogForFirestore(log, 'uid_test_user');
    for (const key of Object.keys(sanitized)) {
      assert.ok(ALLOWED_FIRESTORE_WORKOUT_LOG_KEYS.has(key), `Unexpected Firestore key: ${key}`);
    }
    const restored = deserializeWorkoutLogFromFirestore(sanitized);
    assert.equal(restored.durationMinutes, 4);
    assert.equal(restored.metrics?.actualDurationSec, 240);
  });

  it('3.2: early interruption records elapsed time up to interruption (not planned duration)', () => {
    const session15 = buildTataModeSession({
      categoryId: 'lower_micro',
      durationMin: 15,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    // Interrupted after 2 minutes 30 seconds (150_000 ms) with 1 exercise done
    const startMs = 500_000;
    const interruptedAtMs = startMs + 150_000;
    const log = buildTataModeWorkoutLog({
      session: session15,
      completedExerciseIds: [session15.activeExercises[0].id],
      skippedExerciseIds: [],
      finishMode: 'interrupted',
      startedAtMs: startMs,
      endedAtMs: interruptedAtMs,
      painRating: 2,
      difficulty: 'too_hard',
    });

    assert.equal(deriveMicroCompletionStatus(log), 'interrupted');
    assert.equal(log.durationMinutes, 2.5, 'Must store 2.5 min elapsed until interruption');
    assert.notEqual(log.durationMinutes, 15);
    assert.equal(log.metrics?.actualDurationSec, 150);
  });

  it('3.3: planned duration is NEVER copied into actual duration when timing is missing or unreliable', () => {
    const session15 = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 15,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    // Case A: no timing provided at all
    const logMissingTiming = buildTataModeWorkoutLog({
      session: session15,
      completedExerciseIds: session15.activeExercises.map(e => e.id),
      skippedExerciseIds: [],
      finishMode: 'complete',
      painRating: 1,
      difficulty: 'just_right',
    });
    assert.equal(logMissingTiming.durationMinutes, 0, 'Missing timing must NEVER fall back to planned 15 min');
    assert.equal(logMissingTiming.metrics?.actualDurationSec, undefined);

    // Case B: inverted timestamps (clock jumped backwards: endedAtMs < startedAtMs)
    const logInvertedClock = buildTataModeWorkoutLog({
      session: session15,
      completedExerciseIds: session15.activeExercises.map(e => e.id),
      skippedExerciseIds: [],
      finishMode: 'complete',
      startedAtMs: 500_000,
      endedAtMs: 490_000,
      painRating: 1,
      difficulty: 'just_right',
    });
    assert.equal(logInvertedClock.durationMinutes, 0, 'Inverted clock must NOT fabricate duration');
    assert.equal(logInvertedClock.metrics?.actualDurationSec, undefined);

    // Case C: direct helper check for NaN / negative
    const badMeasure = measureTataModeElapsedDuration({ elapsedSeconds: -10 });
    assert.equal(badMeasure.isMeasured, false);
    assert.equal(badMeasure.durationMinutes, 0);
    assert.equal(badMeasure.elapsedSeconds, null);
  });
});

describe('TataFit 2.0 – Korekcija Koraka 2.2: Eksplicitna povratna informacija', () => {
  it('2.2.1: initial feedback state is strictly unselected (null painRating and null difficulty)', () => {
    assert.equal(INITIAL_TATA_MODE_FEEDBACK_STATE.painRating, null);
    assert.equal(INITIAL_TATA_MODE_FEEDBACK_STATE.difficulty, null);

    const validation = validateTataModeFeedback(INITIAL_TATA_MODE_FEEDBACK_STATE);
    assert.equal(validation.canSubmit, false);
    assert.equal(validation.isPainSelected, false);
    assert.equal(validation.isDifficultySelected, false);
    assert.ok(
      validation.missingFieldsHintHr &&
        validation.missingFieldsHintHr.toLowerCase().includes('boli') &&
        validation.missingFieldsHintHr.toLowerCase().includes('napora'),
      'Missing-fields hint must explain that both pain and difficulty are required'
    );

    // Pure status preview works cleanly even when pain/difficulty are unselected
    assert.equal(
      previewTataModeCompletionStatus({
        activeExerciseIds: ['cat_cow', 'hip_cars_controlled'],
        completedExerciseIds: ['cat_cow'],
        skippedExerciseIds: [],
        finishMode: 'complete',
        sessionConfirmedWithoutExerciseTracking: false,
      }),
      'partial'
    );
  });

  it('2.2.2: cannot save session without explicit pain rating (never silently defaults to 1)', () => {
    const validation = validateTataModeFeedback({
      painRating: null,
      difficulty: 'just_right',
    });
    assert.equal(validation.canSubmit, false);
    assert.equal(validation.isPainSelected, false);
    assert.equal(validation.isDifficultySelected, true);
    assert.ok(
      validation.missingFieldsHintHr &&
        validation.missingFieldsHintHr.toLowerCase().includes('boli')
    );

    const session = buildTataModeSession({
      categoryId: 'mobility_reset',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    assert.throws(
      () =>
        buildTataModeWorkoutLog({
          session,
          completedExerciseIds: session.activeExercises.map(e => e.id),
          skippedExerciseIds: [],
          finishMode: 'complete',
          painRating: undefined as unknown as number,
          difficulty: 'just_right',
          elapsedSeconds: 240,
        }),
      /ocjenu boli/i,
      'buildTataModeWorkoutLog MUST reject missing painRating instead of defaulting to 1'
    );
  });

  it('2.2.3: cannot save session without explicit difficulty rating (never silently defaults to just_right)', () => {
    const validation = validateTataModeFeedback({
      painRating: 2,
      difficulty: null,
    });
    assert.equal(validation.canSubmit, false);
    assert.equal(validation.isPainSelected, true);
    assert.equal(validation.isDifficultySelected, false);
    assert.ok(
      validation.missingFieldsHintHr &&
        validation.missingFieldsHintHr.toLowerCase().includes('napora')
    );

    const session = buildTataModeSession({
      categoryId: 'upper_micro',
      durationMin: 5,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    assert.throws(
      () =>
        buildTataModeWorkoutLog({
          session,
          completedExerciseIds: session.activeExercises.map(e => e.id),
          skippedExerciseIds: [],
          finishMode: 'complete',
          painRating: 2,
          difficulty: undefined as unknown as 'just_right',
          elapsedSeconds: 240,
        }),
      /dojam napora/i,
      'buildTataModeWorkoutLog MUST reject missing difficulty instead of defaulting to just_right'
    );
  });

  it('2.2.4: saving is enabled once user explicitly selects both painRating and difficulty', () => {
    const validation = validateTataModeFeedback({
      painRating: 3,
      difficulty: 'too_hard',
    });
    assert.equal(validation.canSubmit, true);
    assert.equal(validation.isPainSelected, true);
    assert.equal(validation.isDifficultySelected, true);
    assert.equal(validation.missingFieldsHintHr, null);
  });

  it('P1 anatomical pain propagates through Tata Mode, Training Balance and Rolling Queue', () => {
    const log = makeMainStrengthLog('2026-04-14', 'strength_a', [
      'legs_tempo_box_squat',
      'hip_hinge_b_stance_rdl',
      'back_glute_bridge',
    ]);
    log.performedExercises![0].status = 'skipped';
    log.completedExerciseIds = log.completedExerciseIds.filter(id => id !== 'legs_tempo_box_squat');
    log.skippedExerciseIds = ['legs_tempo_box_squat'];
    log.performedExercises![0].painEvents = [{
      location: 'knee',
      side: 'left',
      intensity: 4,
      onset: 'during_exercise',
    }];

    const safety = extractTataModeSafetyContext(BASE_DATE, [log]);
    assert.equal(safety.hasKneeOrLowerConcern, true);
    assert.equal(safety.anatomicalPainEvents.length, 1);
    assert.equal(safety.anatomicalPainEvents[0].side, 'left');

    const balance = computeTrainingBalance([log], BASE_DATE);
    assert.equal(balance.categories.knee_dominant.avgPainRating7d, 3);

    const lowerSession = buildTataModeSession({
      categoryId: 'lower_micro',
      durationMin: 10,
      dateKey: BASE_DATE,
      workoutLogs: [log],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });
    assert.ok(
      !lowerSession.plannedExercises.some(ex => ex.id === 'legs_tempo_box_squat'),
      'Tata Mode must not select the exercise that provoked matching knee pain'
    );

    const recommendation = computeAdaptiveRecommendation({
      dateKey: BASE_DATE,
      progression: BASE_PROGRESSION,
      workoutLogs: [log],
      readinessLevel: 'green',
      benchmarkShouldRunToday: true,
    });
    assert.notEqual(
      recommendation.recommendedWorkoutType,
      'strength_a',
      'Rolling Queue must not recommend a candidate containing exercises constrained by recent knee pain'
    );
    assert.notEqual(
      recommendation.recommendedWorkoutType,
      'benchmark',
      'A benchmark must be deferred when its test movements overlap with recent anatomical pain'
    );
    assert.ok(
      recommendation.alternativeOptions.every(option => option.isEquipmentFeasible && option.isAnatomicallySafe),
      'Alternative options must exclude equipment-infeasible and anatomically unsafe workouts'
    );
  });

  it('2.2.5: exact user-selected painRating and difficulty are preserved in WorkoutLog and Firestore round-trip', () => {
    const session = buildTataModeSession({
      categoryId: 'spine_hip_reset',
      durationMin: 8,
      dateKey: BASE_DATE,
      workoutLogs: [],
      ownedEquipment: DEFAULT_USER_EQUIPMENT,
    });

    const cases: Array<{ painRating: number; difficulty: 'too_easy' | 'just_right' | 'too_hard' }> = [
      { painRating: 1, difficulty: 'too_easy' },
      { painRating: 2, difficulty: 'just_right' },
      { painRating: 4, difficulty: 'too_hard' },
    ];

    for (const tc of cases) {
      const log = buildTataModeWorkoutLog({
        session,
        completedExerciseIds: session.activeExercises.map(e => e.id),
        skippedExerciseIds: [],
        finishMode: 'complete',
        painRating: tc.painRating,
        difficulty: tc.difficulty,
        elapsedSeconds: 360,
      });

      assert.equal(log.painRating, tc.painRating);
      assert.equal(log.difficultyFeedback, tc.difficulty);

      const sanitized = sanitizeWorkoutLogForFirestore(log, 'uid_test_user');
      for (const key of Object.keys(sanitized)) {
        assert.ok(ALLOWED_FIRESTORE_WORKOUT_LOG_KEYS.has(key), `Unexpected Firestore key: ${key}`);
      }
      const restored = deserializeWorkoutLogFromFirestore(sanitized);
      assert.equal(restored.painRating, tc.painRating);
      assert.equal(restored.difficultyFeedback, tc.difficulty);
    }
  });
});


