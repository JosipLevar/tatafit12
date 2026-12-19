import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildNormalizedTodayStateBundle,
  buildNormalizedWorkoutLogBundle,
  computeSafeDiffDeleteIds,
  IncompleteSessionReadError,
  makeTodayFeedbackDocId,
  makeTodayPainEventDocId,
  makeTodaySetDocId,
  makeWorkoutPainEventDocId,
  makeWorkoutPerformedExerciseDocId,
  makeWorkoutSetDocId,
  normalizeWorkoutId,
  planWorkoutLogDeletionBatches,
  readAllPagesWithCursor,
  reassembleTodayStateFromSubcollections,
  reassembleWorkoutLogFromSubcollections,
  resolveSessionIdentity,
  runPaginatedStaleCleanup,
  sha256Hex,
  sha256Hex128,
  UNASSIGNED_SESSION_KEY,
} from '../src/utils/normalizedFirestoreCodec';
import { sanitizeTodayStateForFirestore } from '../src/utils/cloudSync';
import { TodayState } from '../src/utils/storage';
import { PerformedSetRecord, WorkoutLog } from '../src/types/workout';

function nodeSha256Hex128(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 32);
}

describe('Phase 5.1.3 – SHA-256 (128-bit) deterministički ID-jevi i provjera klijentske derivacije', () => {
  it('pure-TS FIPS 180-4 SHA-256 podudara se 1:1 s node:crypto na raznim ulazima (uključujući UTF-8, duge i dinamičke ID-jeve)', () => {
    const vectors = [
      '',
      'abc',
      '__unassigned__',
      'workout_strength_a_2026-12-18',
      'legs_box_squat',
      'full_bonus_2026-12-18',
      'ai_ex_0_1734521899123',
      'legs_box_squat_replaced_1734521999999',
      'vježba_čučanj_čćžšđ_2026',
      'a'.repeat(55), // exact padding boundary
      'a'.repeat(56), // second block boundary
      'a'.repeat(64),
      'x'.repeat(120),
      'shared_prefix_exercise_variant_000000000000000000000000000000000001',
      'shared_prefix_exercise_variant_000000000000000000000000000000000002',
    ];

    for (const input of vectors) {
      const expectedFull = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
      assert.equal(sha256Hex(input), expectedFull, `Full SHA-256 mismatch for "${input}"`);
      assert.equal(sha256Hex128(input), expectedFull.slice(0, 32));
      assert.match(sha256Hex128(input), /^[0-9a-f]{32}$/);
    }
  });

  it('generira točne determinističke docId vrijednosti iz (dateKey, sessionKey, exerciseId, slot) za duge, dinamičke i prefiksne ID-jeve', () => {
    const dateKey = '2026-12-18';
    const sessionKey = 'workout_strength_a_2026-12-18';

    const longExA = 'very_long_shared_prefix_for_hip_mobility_and_thoracic_control_exercise_variant_alpha_00000001';
    const longExB = 'very_long_shared_prefix_for_hip_mobility_and_thoracic_control_exercise_variant_alpha_00000002';
    const dynamicIds = [
      longExA,
      longExB,
      'full_bonus_2026-12-18',
      'ai_ex_3_1734522000123',
      'legs_box_squat_replaced_1734522100456',
    ];

    const seenSetIds = new Set<string>();
    const seenFbIds = new Set<string>();
    const seenPainIds = new Set<string>();

    for (const exId of dynamicIds) {
      const expectedW = nodeSha256Hex128(sessionKey);
      const expectedE = nodeSha256Hex128(exId);

      const setDocId = makeTodaySetDocId(dateKey, sessionKey, exId, 7);
      assert.equal(setDocId, `${dateKey}__w${expectedW}__e${expectedE}__s07`);
      assert.equal(setDocId.length, 85);
      assert.equal(makeTodaySetDocId(dateKey, sessionKey, exId, 7), setDocId); // deterministic
      seenSetIds.add(setDocId);

      const fbDocId = makeTodayFeedbackDocId(dateKey, sessionKey, exId);
      assert.equal(fbDocId, `${dateKey}__w${expectedW}__e${expectedE}`);
      assert.equal(fbDocId.length, 80);
      seenFbIds.add(fbDocId);

      const painDocId = makeTodayPainEventDocId(dateKey, sessionKey, exId, 12);
      assert.equal(painDocId, `${dateKey}__w${expectedW}__e${expectedE}__p12`);
      assert.equal(painDocId.length, 85);
      seenPainIds.add(painDocId);
    }

    assert.equal(seenSetIds.size, dynamicIds.length);
    assert.equal(seenFbIds.size, dynamicIds.length);
    assert.equal(seenPainIds.size, dynamicIds.length);

    // WorkoutLog child docIds
    assert.equal(makeWorkoutPerformedExerciseDocId(0), 'pe_00');
    assert.equal(makeWorkoutPerformedExerciseDocId(29), 'pe_29');
    assert.equal(makeWorkoutSetDocId(4, 1), 'pe_04__s01');
    assert.equal(makeWorkoutSetDocId(29, 30), 'pe_29__s30');
    assert.equal(makeWorkoutPainEventDocId(0, 0), 'pe_00__p00');
    assert.equal(makeWorkoutPainEventDocId(29, 19), 'pe_29__p19');

    // Out-of-bounds slot protection
    assert.throws(() => makeTodaySetDocId(dateKey, sessionKey, 'ex_1', 0));
    assert.throws(() => makeTodaySetDocId(dateKey, sessionKey, 'ex_1', 31));
    assert.throws(() => makeTodayPainEventDocId(dateKey, sessionKey, 'ex_1', -1));
    assert.throws(() => makeTodayPainEventDocId(dateKey, sessionKey, 'ex_1', 20));
    assert.throws(() => makeWorkoutPerformedExerciseDocId(30));
  });

  it('firestore.rules ne tvrdi da server provjerava SHA-256 podudarnost hashova s sessionKey/exerciseId', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    assert.equal(rules.includes('cannot compute SHA-256'), true);
    assert.equal(rules.includes('wid == wid.trim()'), true);
    assert.equal(rules.includes("wid != '__unassigned__'"), true);
    assert.equal(rules.includes('resource.data.ownerId == request.auth.uid'), true);
  });
});

describe('Phase 5.1.3 – Kanonizacija workoutId / sessionKey i izolacija više treninga istog dana', () => {
  it('kanonizira workoutId s vodećim/pratećim razmacima, prazne stringove i __unassigned__ u jednu dosljednu vrijednost', () => {
    assert.equal(normalizeWorkoutId(' workout_a '), 'workout_a');
    assert.equal(normalizeWorkoutId('workout_a'), 'workout_a');
    assert.equal(normalizeWorkoutId(null), null);
    assert.equal(normalizeWorkoutId(undefined), null);
    assert.equal(normalizeWorkoutId(''), null);
    assert.equal(normalizeWorkoutId('   \t\n  '), null);
    assert.equal(normalizeWorkoutId('__unassigned__'), null);
    assert.equal(normalizeWorkoutId('  __unassigned__  '), null);

    assert.deepEqual(resolveSessionIdentity(' workout_a '), {
      workoutId: 'workout_a',
      sessionKey: 'workout_a',
    });
    assert.deepEqual(resolveSessionIdentity('   '), {
      workoutId: null,
      sessionKey: UNASSIGNED_SESSION_KEY,
    });

    const baseToday: TodayState = {
      dateKey: '2026-12-18',
      workoutId: '  workout_a  ',
      completedExerciseIds: ['legs_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: { legs_box_squat: 10 },
      exerciseSets: {
        legs_box_squat: [{ setNumber: 1, status: 'completed', reps: 10, rir: 2 }],
      },
      exerciseFeedback: {
        legs_box_squat: {
          rpe: 8,
          painEvents: [{ location: 'knee', side: 'left', intensity: 2, onset: 'during_exercise' }],
          updatedAt: '2026-12-18T08:00:00.000Z',
        },
      },
    };

    const trimmedToday: TodayState = { ...baseToday, workoutId: 'workout_a' };

    // Root TodayState and subcollection bundles share the exact same canonical workoutId & docIds
    const rootPadded = sanitizeTodayStateForFirestore(baseToday);
    const rootClean = sanitizeTodayStateForFirestore(trimmedToday);
    assert.equal(rootPadded.workoutId, 'workout_a');
    assert.equal(rootClean.workoutId, 'workout_a');

    const bundlePadded = buildNormalizedTodayStateBundle(baseToday, 'uid_1');
    const bundleClean = buildNormalizedTodayStateBundle(trimmedToday, 'uid_1');
    assert.equal(bundlePadded.workoutId, 'workout_a');
    assert.equal(bundlePadded.sessionKey, 'workout_a');
    assert.equal(bundlePadded.sets[0].docId, bundleClean.sets[0].docId);
    assert.equal(bundlePadded.feedback[0].docId, bundleClean.feedback[0].docId);
    assert.equal(bundlePadded.painEvents[0].docId, bundleClean.painEvents[0].docId);
    assert.equal(bundlePadded.sets[0].data.workoutId, 'workout_a');
    assert.equal(bundlePadded.sets[0].data.sessionKey, 'workout_a');

    // null / '' / '   ' / '__unassigned__' all produce identical unassigned identity & docId
    const unassignedVariants: Array<string | null | undefined> = [
      null,
      undefined,
      '',
      '   ',
      '__unassigned__',
    ];
    const unassignedDocIds = new Set(
      unassignedVariants.map(wid => {
        const b = buildNormalizedTodayStateBundle({ ...baseToday, workoutId: wid }, 'uid_1');
        assert.equal(b.workoutId, null);
        assert.equal(b.sessionKey, '__unassigned__');
        assert.equal(b.sets[0].data.workoutId, null);
        assert.equal(b.sets[0].data.sessionKey, '__unassigned__');
        return b.sets[0].docId;
      })
    );
    assert.equal(unassignedDocIds.size, 1);
  });

  it('dva treninga istog dana (jutarnji A i večernji B) s istom vježbom generiraju potpuno odvojene ID-jeve i ne brišu jedan drugoga', () => {
    const sharedExerciseId = 'legs_box_squat';
    const morningToday: TodayState = {
      dateKey: '2026-12-18',
      workoutId: 'workout_morning_a',
      completedExerciseIds: [sharedExerciseId],
      skippedExerciseIds: [],
      exerciseReps: { [sharedExerciseId]: 30 },
      exerciseSets: {
        [sharedExerciseId]: [
          { setNumber: 1, status: 'completed', reps: 10, rir: 2 },
          { setNumber: 2, status: 'completed', reps: 10, rir: 1.5 },
        ],
      },
      exerciseFeedback: {
        [sharedExerciseId]: {
          rpe: 7.5,
          painEvents: [{ location: 'hip', side: 'right', intensity: 1.5, onset: 'during_exercise' }],
        },
      },
    };

    const eveningToday: TodayState = {
      dateKey: '2026-12-18',
      workoutId: 'workout_evening_b',
      completedExerciseIds: [sharedExerciseId],
      skippedExerciseIds: [],
      exerciseReps: { [sharedExerciseId]: 15 },
      exerciseSets: {
        [sharedExerciseId]: [{ setNumber: 1, status: 'completed', reps: 15, rir: 3 }],
      },
      exerciseFeedback: {
        [sharedExerciseId]: {
          rpe: 6,
          painEvents: [{ location: 'hip', side: 'right', intensity: 0, onset: 'during_exercise' }],
        },
      },
    };

    const morningBundle = buildNormalizedTodayStateBundle(morningToday, 'uid_1');
    const eveningBundle = buildNormalizedTodayStateBundle(eveningToday, 'uid_1');

    // Same dateKey + same exerciseId + same setNumber=1 -> MUST produce DIFFERENT docIds
    assert.notEqual(morningBundle.sets[0].docId, eveningBundle.sets[0].docId);
    assert.notEqual(morningBundle.feedback[0].docId, eveningBundle.feedback[0].docId);
    assert.notEqual(morningBundle.painEvents[0].docId, eveningBundle.painEvents[0].docId);

    // Simulating Firestore store containing both sessions; scoped query for evening B returns ONLY evening B docs
    const allStoredDocs = [...morningBundle.sets, ...eveningBundle.sets];
    const eveningScopedExisting = allStoredDocs
      .filter(d => d.data.dateKey === '2026-12-18' && d.data.sessionKey === 'workout_evening_b')
      .map(d => d.docId);

    const eveningDiffDelete = computeSafeDiffDeleteIds(
      eveningScopedExisting,
      new Set(eveningBundle.sets.map(s => s.docId)),
      true,
      'todaySets'
    );

    // Evening diff-delete touches ZERO morning A docs
    assert.deepEqual(eveningDiffDelete, []);
    const morningIds = new Set(morningBundle.sets.map(s => s.docId));
    for (const id of eveningScopedExisting) {
      assert.equal(morningIds.has(id), false);
    }
  });
});

describe('Phase 5.1.3 – Cursor-paginacija čitanja aktivne sesije i zaštita od djelomičnog brisanja', () => {
  it('dohvaća svih 1.800 todaySets i 1.200 todayPainEvents kroz više stranica bez gubitka prije diff-deletea', async () => {
    // 60 exercises x 30 sets = 1,800 docs (6 full pages of 300 + 1 empty terminating page = 7 pages)
    const all1800Sets = Array.from({ length: 1800 }, (_, i) => ({
      id: `doc_${String(i).padStart(4, '0')}`,
    }));

    const resultSets = await readAllPagesWithCursor<{ id: string }, number>(
      async (cursor, pageSize) => {
        const start = cursor === null ? 0 : cursor + 1;
        const slice = all1800Sets.slice(start, start + pageSize);
        const lastCursor = slice.length > 0 ? start + slice.length - 1 : null;
        return { docs: slice, lastCursor };
      },
      { pageSize: 300, maxPages: 20, collectionName: 'todaySets' }
    );

    assert.equal(resultSets.complete, true);
    assert.equal(resultSets.docs.length, 1800);
    assert.equal(resultSets.pagesRead, 7);

    // 60 exercises x 20 pain events = 1,200 docs
    const all1200Pain = Array.from({ length: 1200 }, (_, i) => ({
      id: `pain_${String(i).padStart(4, '0')}`,
    }));
    const resultPain = await readAllPagesWithCursor<{ id: string }, number>(
      async (cursor, pageSize) => {
        const start = cursor === null ? 0 : cursor + 1;
        const slice = all1200Pain.slice(start, start + pageSize);
        const lastCursor = slice.length > 0 ? start + slice.length - 1 : null;
        return { docs: slice, lastCursor };
      },
      { pageSize: 300, maxPages: 20, collectionName: 'todayPainEvents' }
    );

    assert.equal(resultPain.complete, true);
    assert.equal(resultPain.docs.length, 1200);
  });

  it('ako čitanje 2. od 4 stranice ne uspije, prekida cijeli ciklus bez diff-deletea i bez djelomičnih rezultata', async () => {
    let deleteExecuted = false;
    let legacyInlineStripped = false;
    let localOverwritten = false;

    const runSyncWithFailingPage2 = async () => {
      const readRes = await readAllPagesWithCursor<{ id: string }, number>(
        async (cursor, pageSize) => {
          const pageIndex = cursor === null ? 0 : cursor + 1;
          if (pageIndex === 1) {
            throw new Error('Simulated network failure on page 2 of 4');
          }
          const docs = Array.from({ length: pageSize }, (_, i) => ({ id: `p${pageIndex}_${i}` }));
          return { docs, lastCursor: pageIndex };
        },
        { pageSize: 300, maxPages: 20, collectionName: 'todaySets' }
      );
      // Should NEVER reach below
      computeSafeDiffDeleteIds(
        readRes.docs.map(d => d.id),
        new Set(),
        readRes.complete
      );
      deleteExecuted = true;
      legacyInlineStripped = true;
      localOverwritten = true;
    };

    await assert.rejects(runSyncWithFailingPage2, /Simulated network failure on page 2 of 4/);
    assert.equal(deleteExecuted, false);
    assert.equal(legacyInlineStripped, false);
    assert.equal(localOverwritten, false);

    // Direct guard on computeSafeDiffDeleteIds refuses readComplete === false
    assert.throws(
      () => computeSafeDiffDeleteIds(['a', 'b'], new Set(['a']), false, 'todaySets'),
      IncompleteSessionReadError
    );

    // Hitting maxPages while page is still full throws IncompleteSessionReadError instead of returning partial
    await assert.rejects(
      () =>
        readAllPagesWithCursor<{ id: string }, number>(
          async (cursor, pageSize) => {
            const next = cursor === null ? 0 : cursor + 1;
            return {
              docs: Array.from({ length: pageSize }, (_, i) => ({ id: `${next}_${i}` })),
              lastCursor: next,
            };
          },
          { pageSize: 300, maxPages: 3, collectionName: 'todaySets' }
        ),
      IncompleteSessionReadError
    );
  });
});

describe('Phase 5.1.3 – Normalizacija, reassembly, kompatibilnost i životni ciklus (brisanje + stale cleanup)', () => {
  it('round-trip TodayState normalizacije čuva sve metrike (RIR, RPE, load, 0-10 painEvents, explicitPainFreeConfirmed, updatedAt) i legacy fallback', () => {
    const today: TodayState = {
      dateKey: '2026-12-18',
      workoutId: 'workout_strength_a_2026-12-18',
      completedExerciseIds: ['legs_box_squat'],
      skippedExerciseIds: [],
      exerciseReps: { legs_box_squat: 20 },
      exerciseSets: {
        legs_box_squat: [
          {
            setNumber: 1,
            status: 'completed',
            reps: 10,
            rir: 2.5,
            load: { type: 'weight_kg', valueKg: 24, label: 'Girja 24kg' },
            completedAt: '2026-12-18T08:10:00.000Z',
          },
          {
            setNumber: 2,
            status: 'partial',
            leftReps: 6,
            rightReps: 5,
            rir: 1,
          },
        ],
      },
      exerciseFeedback: {
        legs_box_squat: {
          rpe: 8,
          executionQuality: 'solid',
          painRating: 2,
          explicitPainFreeConfirmed: true,
          painEvents: [
            {
              location: 'lower_back_lumbar',
              side: 'midline',
              intensity: 3.5,
              onset: 'before_exercise',
              note: 'Jutarnja ukočenost',
            },
            {
              location: 'knee',
              side: 'left',
              intensity: 1.5,
              onset: 'during_exercise',
              setNumber: 2,
            },
          ],
          updatedAt: '2026-12-18T08:15:00.000Z',
        },
      },
    };

    const rootDoc = sanitizeTodayStateForFirestore(today);
    assert.equal('exerciseSets' in rootDoc, false);
    assert.equal('exerciseFeedback' in rootDoc, false);

    const bundle = buildNormalizedTodayStateBundle(today, 'uid_1');
    assert.equal(bundle.sets.length, 2);
    assert.equal(bundle.feedback.length, 1);
    assert.equal(bundle.painEvents.length, 2);
    assert.equal(bundle.feedback[0].data.feedbackUpdatedAt, '2026-12-18T08:15:00.000Z');

    const restored = reassembleTodayStateFromSubcollections(rootDoc as Partial<TodayState>, {
      sets: bundle.sets.map(s => s.data as unknown as Record<string, unknown>),
      feedback: bundle.feedback.map(f => f.data as unknown as Record<string, unknown>),
      painEvents: bundle.painEvents.map(p => p.data as unknown as Record<string, unknown>),
    });

    assert.deepEqual(restored?.exerciseSets, today.exerciseSets);
    assert.deepEqual(restored?.exerciseFeedback, today.exerciseFeedback);

    // Backward compatibility: legacy root doc with inline maps and empty subcollections still restores legacy data
    const legacyRestored = reassembleTodayStateFromSubcollections(today, {
      sets: [],
      feedback: [],
      painEvents: [],
    });
    assert.deepEqual(legacyRestored?.exerciseSets, today.exerciseSets);
    assert.deepEqual(legacyRestored?.exerciseFeedback, today.exerciseFeedback);
  });

  it('normalizira i rekonstruira WorkoutLog bez inline performedExercises uz očuvanje legacy logova', () => {
    const sets: PerformedSetRecord[] = [
      { setNumber: 1, status: 'completed', reps: 10, rir: 2, load: { type: 'bodyweight' } },
      { setNumber: 2, status: 'completed', reps: 9, rir: 1 },
    ];
    const log: WorkoutLog = {
      dateKey: '2026-12-18',
      workoutId: 'workout_strength_a_2026-12-18',
      title: 'Trening A – Snaga',
      type: 'strength_a',
      status: 'completed',
      completedAt: '2026-12-18T09:00:00.000Z',
      durationMinutes: 42,
      painRating: 2,
      difficultyFeedback: 'just_right',
      userNotes: 'Stabilno',
      completedExerciseIds: ['legs_box_squat'],
      schemaVersion: 2,
      performedExercises: [
        {
          exerciseId: 'legs_box_squat',
          name: 'Box Čučanj',
          status: 'completed',
          plannedSets: 2,
          completedSets: 2,
          actualCount: 19,
          rpe: 7.5,
          executionQuality: 'clean',
          painRating: 2,
          painRatingSource: 'projected_from_pain_events',
          laterality: 'bilateral',
          sets,
          painEvents: [
            { location: 'knee', side: 'left', intensity: 2.5, onset: 'during_exercise', setNumber: 2 },
          ],
        },
      ],
    };

    const bundle = buildNormalizedWorkoutLogBundle(log, 'uid_1');
    assert.equal('performedExercises' in bundle.parentDoc, false);
    assert.equal(bundle.parentDoc.detailsMode, 'normalized');
    assert.equal(bundle.parentDoc.detailsStatus, 'complete');
    assert.equal(bundle.performedExercises.length, 1);
    assert.equal(bundle.performedExercises[0].docId, 'pe_00');
    assert.equal(bundle.sets.length, 2);
    assert.equal(bundle.sets[0].docId, 'pe_00__s01');
    assert.equal(bundle.sets[1].docId, 'pe_00__s02');
    assert.equal(bundle.painEvents.length, 1);
    assert.equal(bundle.painEvents[0].docId, 'pe_00__p00');

    const restored = reassembleWorkoutLogFromSubcollections(bundle.parentDoc, {
      performedExercises: bundle.performedExercises.map(p => p.data as unknown as Record<string, unknown>),
      sets: bundle.sets.map(s => s.data as unknown as Record<string, unknown>),
      painEvents: bundle.painEvents.map(p => p.data as unknown as Record<string, unknown>),
    });
    assert.deepEqual(restored.performedExercises, log.performedExercises);

    // Legacy log without detailsMode still deserializes inline performedExercises
    const legacyDoc: Record<string, unknown> = {
      ...bundle.parentDoc,
      performedExercises: log.performedExercises,
    };
    delete legacyDoc.detailsMode;
    delete legacyDoc.detailsStatus;
    const legacyRestored = reassembleWorkoutLogFromSubcollections(legacyDoc);
    assert.deepEqual(legacyRestored.performedExercises, log.performedExercises);
  });

  it('planira child-first brisanje WorkoutLoga: djeca uvijek prije roditelja (atomično <= 500 i chunkano > 500)', () => {
    const smallBatches = planWorkoutLogDeletionBatches({
      logId: '2026-12-18__workout_a',
      painEventDocIds: ['pe_00__p00'],
      setDocIds: ['pe_00__s01', 'pe_00__s02'],
      performedExerciseDocIds: ['pe_00'],
    });
    assert.equal(smallBatches.length, 1);
    assert.deepEqual(
      smallBatches[0].map(t => t.kind),
      ['painEvent', 'set', 'set', 'performedExercise', 'parentLog']
    );

    // Large log: 30 PE + 900 sets + 100 pain = 1,030 children + 1 parent = 1,031 ops
    const largeBatches = planWorkoutLogDeletionBatches({
      logId: '2026-12-18__workout_large',
      painEventDocIds: Array.from({ length: 100 }, (_, i) => `pe_00__p${i}`),
      setDocIds: Array.from({ length: 900 }, (_, i) => `s_${i}`),
      performedExerciseDocIds: Array.from({ length: 30 }, (_, i) => `pe_${i}`),
    });
    assert.ok(largeBatches.length >= 3);
    for (let i = 0; i < largeBatches.length - 1; i += 1) {
      assert.equal(largeBatches[i].some(t => t.kind === 'parentLog'), false);
      assert.equal(largeBatches[i].length <= 450, true);
    }
    const finalBatch = largeBatches[largeBatches.length - 1];
    assert.equal(finalBatch[finalBatch.length - 1].kind, 'parentLog');
    assert.equal(finalBatch.length <= 500, true);
  });

  it('cursor-paginirano brisanje zastarjelih dana čisti sve stranice (>200), nikad ne briše današnji dan i nastavlja sigurno nakon prekida', async () => {
    // 550 stale docs across prior dates + 10 docs for today ('2026-12-18')
    const store = new Map<string, { id: string; dateKey: string }>();
    for (let i = 0; i < 550; i += 1) {
      const dateKey = i < 250 ? '2026-12-16' : '2026-12-17';
      const id = `${dateKey}__doc_${String(i).padStart(4, '0')}`;
      store.set(id, { id, dateKey });
    }
    for (let i = 0; i < 10; i += 1) {
      const id = `2026-12-18__today_${i}`;
      store.set(id, { id, dateKey: '2026-12-18' });
    }

    const fetchStale = async (
      cursor: { dateKey: string; id: string } | null,
      pageSize: number
    ) => {
      const sorted = Array.from(store.values())
        .filter(d => d.dateKey < '2026-12-18')
        .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.id.localeCompare(b.id));
      const filtered = cursor
        ? sorted.filter(
            d =>
              d.dateKey > cursor.dateKey ||
              (d.dateKey === cursor.dateKey && d.id > cursor.id)
          )
        : sorted;
      const docs = filtered.slice(0, pageSize);
      const lastCursor = docs.length > 0 ? docs[docs.length - 1] : null;
      return { docs, lastCursor };
    };

    // Run 1: Simulate interruption during page 2 commit (after page 1 of 200 already committed)
    let pageCommits = 0;
    await assert.rejects(
      () =>
        runPaginatedStaleCleanup({
          currentZagrebDate: '2026-12-18',
          pageSize: 200,
          fetchStalePage: fetchStale,
          deletePageDocs: async docs => {
            pageCommits += 1;
            if (pageCommits === 2) {
              throw new Error('Simulated mid-cleanup network drop on page 2');
            }
            for (const d of docs) store.delete(d.id);
          },
        }),
      /Simulated mid-cleanup network drop on page 2/
    );

    // Page 1 (200 docs) was already safely committed; 350 stale + 10 today remain
    assert.equal(store.size, 360);

    // Run 2 (Resume): Cleanly finishes remaining 350 stale docs across 2 pages without touching today's 10 docs
    const resumed = await runPaginatedStaleCleanup({
      currentZagrebDate: '2026-12-18',
      pageSize: 200,
      fetchStalePage: fetchStale,
      deletePageDocs: async docs => {
        for (const d of docs) store.delete(d.id);
      },
    });

    assert.equal(resumed.deletedCount, 350);
    assert.equal(resumed.completedAllPages, true);
    assert.equal(store.size, 10);
    for (const remaining of store.values()) {
      assert.equal(remaining.dateKey, '2026-12-18');
    }
  });
});
