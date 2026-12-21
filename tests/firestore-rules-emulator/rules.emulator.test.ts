/**
 * Phase 5.1.3 (Architecture 3B – Revision 2.1) Real Firestore Security Rules Emulator Suite.
 *
 * Run in an environment with Java 21+ and Firebase CLI via:
 *   npm run test:rules
 *
 * This suite uses `@firebase/rules-unit-testing` against the REAL Firestore Rules runtime
 * (NOT a custom AST evaluator).
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  DocumentData,
  documentId,
  getDocs,
  limit,
  orderBy,
  Query,
  query,
  QueryDocumentSnapshot,
  QuerySnapshot,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  makeTodayFeedbackDocId,
  makeTodayPainEventDocId,
  makeTodaySetDocId,
  makeWorkoutPainEventDocId,
  makeWorkoutPerformedExerciseDocId,
  makeWorkoutSetDocId,
  UNASSIGNED_SESSION_KEY,
} from '../../src/utils/normalizedFirestoreCodec';

const PROJECT_ID = 'tatafit-phase513-rules-test';
const OWNER_UID = 'owner_joza_001';
const OTHER_UID = 'other_user_999';
const DATE_KEY = '2026-12-18';

let testEnv: RulesTestEnvironment;

function makeBaseProgression() {
  return {
    calisthenicsLevel: 2,
    totalWorkoutsCompleted: 5,
    currentStreak: 3,
    bestStreak: 5,
    xp: 500,
    unlockedBadges: ['first_workout'],
    preferences: {
      dadMode: true,
      soundEnabled: true,
      backInjuryAwareness: true,
      activeTataMode: 'standard',
    },
  };
}

function makeBaseTodayState(overrides: Record<string, unknown> = {}) {
  return {
    dateKey: DATE_KEY,
    workoutId: 'workout_morning_a',
    completedExerciseIds: ['legs_box_squat'],
    skippedExerciseIds: [],
    exerciseReps: { legs_box_squat: 10 },
    exerciseReplacements: {},
    customWorkoutSwap: null,
    customAiWorkout: null,
    warmupCompleted: true,
    ...overrides,
  };
}

function makeBaseProfileDoc(ownerId = OWNER_UID, todayOverrides: Record<string, unknown> = {}) {
  return {
    ownerId,
    displayName: 'Joža',
    progression: makeBaseProgression(),
    todayState: makeBaseTodayState(todayOverrides),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function makeBaseWorkoutLogDoc(
  ownerId = OWNER_UID,
  overrides: Record<string, unknown> = {}
) {
  return {
    ownerId,
    dateKey: DATE_KEY,
    workoutId: 'workout_morning_a',
    title: 'Trening A – Snaga',
    type: 'strength_a',
    status: 'completed',
    completedAt: '2026-12-18T09:00:00.000Z',
    durationMinutes: 40,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: 'Odlično',
    completedExerciseIds: ['legs_box_squat'],
    detailsMode: 'normalized',
    detailsStatus: 'complete',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

async function seedOwnerProfile(todayOverrides: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const adminDb = ctx.firestore();
    const now = Timestamp.fromDate(new Date('2026-12-18T08:00:00.000Z'));
    await setDoc(doc(adminDb, 'users', OWNER_UID), {
      ownerId: OWNER_UID,
      displayName: 'Joža',
      progression: makeBaseProgression(),
      todayState: makeBaseTodayState(todayOverrides),
      createdAt: now,
      updatedAt: now,
    });
  });
}

function ownerDb() {
  return testEnv
    .authenticatedContext(OWNER_UID, { email: 'joza@example.com', email_verified: true })
    .firestore();
}

function unverifiedOwnerDb() {
  return testEnv
    .authenticatedContext(OWNER_UID, { email: 'joza@example.com', email_verified: false })
    .firestore();
}

function otherUserDb() {
  return testEnv
    .authenticatedContext(OTHER_UID, { email: 'other@example.com', email_verified: true })
    .firestore();
}

before(async () => {
  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  await testEnv.cleanup();
});

describe('Phase 5.1.3 Emulator – Kanonizacija workoutId/sessionKey i dva treninga istog dana', () => {
  it('dozvoljava dva odvojena treninga istog dana s istom vježbom i null/__unassigned__ sesiju', async () => {
    await seedOwnerProfile();
    const db = ownerDb();

    const docA = makeTodaySetDocId(DATE_KEY, 'workout_morning_a', 'legs_box_squat', 1);
    const docB = makeTodaySetDocId(DATE_KEY, 'workout_evening_b', 'legs_box_squat', 1);
    const docUnassigned = makeTodaySetDocId(DATE_KEY, UNASSIGNED_SESSION_KEY, 'legs_box_squat', 1);

    await assertSucceeds(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', docA), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'completed',
        reps: 10,
        rir: 2,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertSucceeds(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', docB), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_evening_b',
        sessionKey: 'workout_evening_b',
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'completed',
        reps: 12,
        rir: 1.5,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertSucceeds(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', docUnassigned), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: null,
        sessionKey: UNASSIGNED_SESSION_KEY,
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('odbija ne-kanonski workoutId (razmaci, prazan string, __unassigned__ ili nepodudarni sessionKey)', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const validDocId = makeTodaySetDocId(DATE_KEY, 'workout_a', 'legs_box_squat', 1);

    const invalidIdentities: Array<{ workoutId: unknown; sessionKey: string }> = [
      { workoutId: ' workout_a ', sessionKey: 'workout_a' },
      { workoutId: ' workout_a ', sessionKey: ' workout_a ' },
      { workoutId: '', sessionKey: '' },
      { workoutId: '   ', sessionKey: UNASSIGNED_SESSION_KEY },
      { workoutId: UNASSIGNED_SESSION_KEY, sessionKey: UNASSIGNED_SESSION_KEY },
      { workoutId: 'workout_a', sessionKey: 'workout_b' },
      { workoutId: null, sessionKey: 'workout_a' },
    ];

    for (const pair of invalidIdentities) {
      await assertFails(
        setDoc(doc(db, 'users', OWNER_UID, 'todaySets', validDocId), {
          ownerId: OWNER_UID,
          dateKey: DATE_KEY,
          workoutId: pair.workoutId,
          sessionKey: pair.sessionKey,
          exerciseId: 'legs_box_squat',
          setNumber: 1,
          status: 'completed',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    // Root todayState also rejects non-canonical workoutId with spaces
    await assertFails(
      updateDoc(doc(db, 'users', OWNER_UID), {
        todayState: makeBaseTodayState({ workoutId: ' workout_a ' }),
        updatedAt: serverTimestamp(),
      })
    );
  });
});

describe('Phase 5.1.3 Emulator – allow list, sigurnost upita, negativni payloadi i nepromjenjivost', () => {
  it('allow list zahtijeva verificiranog vlasnika s ownerId filterom; odbija bez filtera, drugog korisnika i neverificirani email', async () => {
    await seedOwnerProfile();
    const db = ownerDb();

    const setDocId = makeTodaySetDocId(DATE_KEY, 'workout_morning_a', 'legs_box_squat', 1);
    await assertSucceeds(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'completed',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Owner WITH where('ownerId', '==', OWNER_UID) -> ALLOWED
    await assertSucceeds(
      getDocs(
        query(
          collection(db, 'users', OWNER_UID, 'todaySets'),
          where('ownerId', '==', OWNER_UID)
        )
      )
    );

    // Owner WITHOUT ownerId filter -> DENIED by resource.data.ownerId == request.auth.uid
    await assertFails(getDocs(collection(db, 'users', OWNER_UID, 'todaySets')));

    // Unverified owner -> DENIED
    await assertFails(
      getDocs(
        query(
          collection(unverifiedOwnerDb(), 'users', OWNER_UID, 'todaySets'),
          where('ownerId', '==', OWNER_UID)
        )
      )
    );

    // Other verified user -> DENIED
    await assertFails(
      getDocs(
        query(
          collection(otherUserDb(), 'users', OWNER_UID, 'todaySets'),
          where('ownerId', '==', OWNER_UID)
        )
      )
    );
  });

  it('odbija neispravne enumove, raspone, ghost polja, neispravan docId format i izmjenu nepromjenjivih ključeva', async () => {
    await seedOwnerProfile();
    const db = ownerDb();

    const setDocId = makeTodaySetDocId(DATE_KEY, 'workout_morning_a', 'legs_box_squat', 1);
    const fbDocId = makeTodayFeedbackDocId(DATE_KEY, 'workout_morning_a', 'legs_box_squat');
    const painDocId = makeTodayPainEventDocId(DATE_KEY, 'workout_morning_a', 'legs_box_squat', 0);

    // Invalid SetStatus
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'invalid_status',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Out-of-range RIR
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'completed',
        rir: 11,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Ghost field injection
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'completed',
        isAdmin: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // docId slot mismatch (docId ends in __s01 while setNumber is 2)
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: 2,
        status: 'completed',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Invalid pain event intensity (>10) and invalid body location
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'todayPainEvents', painDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        eventIndex: 0,
        location: 'knee',
        side: 'left',
        intensity: 10.5,
        onset: 'during_exercise',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'todayPainEvents', painDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        eventIndex: 0,
        location: 'not_a_body_part',
        side: 'left',
        intensity: 3,
        onset: 'during_exercise',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Invalid feedback rpe / painRating
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'todayExerciseFeedback', fbDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        rpe: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Valid create, then attempt immutable field mutation on update -> DENIED
    await assertSucceeds(
      setDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'completed',
        reps: 10,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertFails(
      updateDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        exerciseId: 'different_exercise',
        updatedAt: serverTimestamp(),
      })
    );

    await assertSucceeds(
      updateDoc(doc(db, 'users', OWNER_UID, 'todaySets', setDocId), {
        reps: 12,
        rir: 1,
        updatedAt: serverTimestamp(),
      })
    );
  });
});

describe('Phase 5.1.3 Emulator – Inline bypass zabrana, legacy kompatibilnost i atomični WorkoutLog batch', () => {
  it('zabranjuje inline exerciseSets/exerciseFeedback na create/mutate, ali dozvoljava čitanje/migraciju starih dokumenata', async () => {
    const db = ownerDb();

    // Create with inline exerciseSets -> DENIED
    await assertFails(
      setDoc(
        doc(db, 'users', OWNER_UID),
        makeBaseProfileDoc(OWNER_UID, {
          exerciseSets: { legs_box_squat: [{ setNumber: 1, status: 'completed', reps: 10 }] },
        })
      )
    );

    // Seed legacy profile that ALREADY has inline exerciseSets/exerciseFeedback
    await seedOwnerProfile({
      exerciseSets: { legs_box_squat: [{ setNumber: 1, status: 'completed', reps: 10 }] },
      exerciseFeedback: { legs_box_squat: { rpe: 8 } },
    });

    // Mutating inline exerciseSets on update -> DENIED
    await assertFails(
      updateDoc(doc(db, 'users', OWNER_UID), {
        todayState: makeBaseTodayState({
          exerciseSets: { legs_box_squat: [{ setNumber: 1, status: 'completed', reps: 99 }] },
          exerciseFeedback: { legs_box_squat: { rpe: 8 } },
        }),
        updatedAt: serverTimestamp(),
      })
    );

    // Updating progression ONLY while leaving legacy inline maps untouched -> ALLOWED
    await assertSucceeds(
      updateDoc(doc(db, 'users', OWNER_UID), {
        progression: { ...makeBaseProgression(), xp: 650 },
        updatedAt: serverTimestamp(),
      })
    );

    // Stripping legacy inline maps (omission during migration) -> ALLOWED
    await assertSucceeds(
      updateDoc(doc(db, 'users', OWNER_UID), {
        todayState: makeBaseTodayState(),
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('podržava atomični batch za WorkoutLog + djecu (existsAfter), odbija orphan i inline performedExercises, dozvoljava brisanje siročadi', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const logId = `${DATE_KEY}__workout_morning_a`;

    // Inline performedExercises on WorkoutLog create -> DENIED
    await assertFails(
      setDoc(
        doc(db, 'users', OWNER_UID, 'workoutLogs', logId),
        makeBaseWorkoutLogDoc(OWNER_UID, {
          performedExercises: [{ exerciseId: 'legs_box_squat', name: 'Box', status: 'completed' }],
        })
      )
    );

    // Orphan child write without parent WorkoutLog -> DENIED
    await assertFails(
      setDoc(
        doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'performedExercises', makeWorkoutPerformedExerciseDocId(0)),
        {
          ownerId: OWNER_UID,
          logId,
          dateKey: DATE_KEY,
          orderIndex: 0,
          exerciseId: 'legs_box_squat',
          name: 'Box Čučanj',
          status: 'completed',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }
      )
    );

    // Atomic single writeBatch creating parent WorkoutLog + performedExercises + sets + painEvents -> ALLOWED
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', OWNER_UID, 'workoutLogs', logId), makeBaseWorkoutLogDoc());
    batch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'performedExercises', makeWorkoutPerformedExerciseDocId(0)),
      {
        ownerId: OWNER_UID,
        logId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'legs_box_squat',
        name: 'Box Čučanj',
        status: 'completed',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
    );
    batch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'sets', makeWorkoutSetDocId(0, 1)),
      {
        ownerId: OWNER_UID,
        logId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'legs_box_squat',
        setNumber: 1,
        status: 'completed',
        reps: 10,
        rir: 2,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
    );
    batch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'painEvents', makeWorkoutPainEventDocId(0, 0)),
      {
        ownerId: OWNER_UID,
        logId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'legs_box_squat',
        eventIndex: 0,
        location: 'knee',
        side: 'left',
        intensity: 2,
        onset: 'during_exercise',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
    );
    await assertSucceeds(batch.commit());

    // Delete parent first (simulating crash), verify orphan child delete still ALLOWED
    await assertSucceeds(deleteDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', logId)));
    await assertSucceeds(
      deleteDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'painEvents', makeWorkoutPainEventDocId(0, 0)))
    );
    await assertSucceeds(
      deleteDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'sets', makeWorkoutSetDocId(0, 1)))
    );
    await assertSucceeds(
      deleteDoc(
        doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'performedExercises', makeWorkoutPerformedExerciseDocId(0))
      )
    );
  });
});

describe('Phase 5.1.3 Emulator – Paginirani stale cleanup i stress test (maksimalno opterećenje bez prekoračenja 1.000 izraza)', () => {
  it('izvršava paginirano brisanje zastarjelih dana s nastavkom nakon prekida bez brisanja današnjeg dana', async () => {
    await seedOwnerProfile();
    const db = ownerDb();

    // Seed 5 stale docs from 2026-12-16 and 2 active docs from 2026-12-18
    const b = writeBatch(db);
    for (let i = 1; i <= 5; i += 1) {
      const id = makeTodaySetDocId('2026-12-16', 'workout_old', 'legs_box_squat', i);
      b.set(doc(db, 'users', OWNER_UID, 'todaySets', id), {
        ownerId: OWNER_UID,
        dateKey: '2026-12-16',
        workoutId: 'workout_old',
        sessionKey: 'workout_old',
        exerciseId: 'legs_box_squat',
        setNumber: i,
        status: 'completed',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    for (let i = 1; i <= 2; i += 1) {
      const id = makeTodaySetDocId(DATE_KEY, 'workout_morning_a', 'legs_box_squat', i);
      b.set(doc(db, 'users', OWNER_UID, 'todaySets', id), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_morning_a',
        sessionKey: 'workout_morning_a',
        exerciseId: 'legs_box_squat',
        setNumber: i,
        status: 'completed',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await assertSucceeds(b.commit());

    // Page 1 (limit 2): delete first 2 stale docs and stop (simulating interruption)
    const colRef = collection(db, 'users', OWNER_UID, 'todaySets');
    const page1 = await assertSucceeds(
      getDocs(
        query(
          colRef,
          where('ownerId', '==', OWNER_UID),
          where('dateKey', '<', DATE_KEY),
          orderBy('dateKey', 'asc'),
          orderBy(documentId(), 'asc'),
          limit(2)
        )
      )
    );
    assert.equal(page1.docs.length, 2);
    const del1 = writeBatch(db);
    page1.docs.forEach(d => del1.delete(d.ref));
    await assertSucceeds(del1.commit());

    // Resume: paginate remaining stale docs using startAfter
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let remainingDeleted = 0;
    while (true) {
      const q: Query<DocumentData> = cursor
        ? query(
            colRef,
            where('ownerId', '==', OWNER_UID),
            where('dateKey', '<', DATE_KEY),
            orderBy('dateKey', 'asc'),
            orderBy(documentId(), 'asc'),
            startAfter(cursor),
            limit(2)
          )
        : query(
            colRef,
            where('ownerId', '==', OWNER_UID),
            where('dateKey', '<', DATE_KEY),
            orderBy('dateKey', 'asc'),
            orderBy(documentId(), 'asc'),
            limit(2)
          );
      const snap: QuerySnapshot<DocumentData> = await assertSucceeds(getDocs(q));
      if (snap.empty) break;
      const delBatch = writeBatch(db);
      snap.docs.forEach(d => delBatch.delete(d.ref));
      await assertSucceeds(delBatch.commit());
      remainingDeleted += snap.docs.length;
      if (snap.docs.length < 2) break;
      cursor = snap.docs[snap.docs.length - 1];
    }

    assert.equal(remainingDeleted, 3);

    // Today's 2 docs remain untouched
    const todaySnap = await assertSucceeds(
      getDocs(query(colRef, where('ownerId', '==', OWNER_UID)))
    );
    assert.equal(todaySnap.docs.length, 2);
  });

  it('O(1) stress test: upis 30 serija, 20 događaja boli i 30 performedExercises prolazi bez prekoračenja Firestore limita', async () => {
    await seedOwnerProfile();
    const db = ownerDb();

    // 30 sets for one exercise in todaySets
    const setsBatch = writeBatch(db);
    for (let s = 1; s <= 30; s += 1) {
      const id = makeTodaySetDocId(DATE_KEY, 'workout_stress', 'legs_box_squat', s);
      setsBatch.set(doc(db, 'users', OWNER_UID, 'todaySets', id), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_stress',
        sessionKey: 'workout_stress',
        exerciseId: 'legs_box_squat',
        setNumber: s,
        status: 'completed',
        reps: 10,
        rir: 2,
        load: { type: 'weight_kg', valueKg: 20, label: 'KB' },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await assertSucceeds(setsBatch.commit());

    // 20 pain events for one exercise in todayPainEvents
    const painBatch = writeBatch(db);
    for (let p = 0; p < 20; p += 1) {
      const id = makeTodayPainEventDocId(DATE_KEY, 'workout_stress', 'legs_box_squat', p);
      painBatch.set(doc(db, 'users', OWNER_UID, 'todayPainEvents', id), {
        ownerId: OWNER_UID,
        dateKey: DATE_KEY,
        workoutId: 'workout_stress',
        sessionKey: 'workout_stress',
        exerciseId: 'legs_box_squat',
        eventIndex: p,
        location: 'knee',
        side: 'left',
        intensity: 3.5,
        onset: 'during_exercise',
        setNumber: (p % 30) + 1,
        note: `Event ${p}`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await assertSucceeds(painBatch.commit());

    // 30 performedExercises under one WorkoutLog in a single atomic batch
    const logId = `${DATE_KEY}__workout_stress`;
    const logBatch = writeBatch(db);
    logBatch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', logId),
      makeBaseWorkoutLogDoc(OWNER_UID, { workoutId: 'workout_stress' })
    );
    for (let idx = 0; idx < 30; idx += 1) {
      logBatch.set(
        doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'performedExercises', makeWorkoutPerformedExerciseDocId(idx)),
        {
          ownerId: OWNER_UID,
          logId,
          dateKey: DATE_KEY,
          orderIndex: idx,
          exerciseId: `ex_${idx}`,
          name: `Vježba ${idx}`,
          status: 'completed',
          plannedSets: 3,
          completedSets: 3,
          rpe: 8,
          executionQuality: 'solid',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }
      );
    }
    await assertSucceeds(logBatch.commit());
  });
});

describe('Benchmark 2.0 Emulator – Opcionalni painRating/difficultyFeedback i benchmarkHistory.testAssessments', () => {
  it('dopušta kreiranje i ažuriranje Benchmark WorkoutLoga bez painRating i difficultyFeedback, ali odbija nevaljane vrijednosti kad su prisutne', async () => {
    await seedOwnerProfile();
    const db = ownerDb();

    const logId = `${DATE_KEY}__workout_benchmark`;
    const logRef = doc(db, 'users', OWNER_UID, 'workoutLogs', logId);

    // Create Benchmark WorkoutLog WITHOUT painRating and difficultyFeedback (honest Benchmark 2.0 log)
    const batch = writeBatch(db);
    batch.set(logRef, {
      ownerId: OWNER_UID,
      dateKey: DATE_KEY,
      workoutId: 'workout_benchmark',
      title: 'Mjesečni Benchmark Test',
      type: 'benchmark',
      status: 'completed',
      completedAt: '2026-12-18T10:00:00.000Z',
      durationMinutes: 0,
      userNotes: 'Wall Sit: 60s | Plank: 90s',
      completedExerciseIds: ['bench_wall_sit', 'bench_plank'],
      skippedExerciseIds: ['bench_max_pushups'],
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'complete',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'performedExercises', makeWorkoutPerformedExerciseDocId(0)),
      {
        ownerId: OWNER_UID,
        logId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'bench_wall_sit',
        name: 'Wall Sit Test',
        status: 'completed',
        actualCount: 60,
        isTimed: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
    );
    batch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'painEvents', makeWorkoutPainEventDocId(2, 0)),
      {
        ownerId: OWNER_UID,
        logId,
        dateKey: DATE_KEY,
        orderIndex: 2,
        exerciseId: 'bench_max_pushups',
        eventIndex: 0,
        location: 'shoulder',
        side: 'right',
        intensity: 4,
        onset: 'during_exercise',
        note: 'Zaustavljeno zbog ramena',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
    );
    await assertSucceeds(batch.commit());

    // Non-destructive update of Benchmark WorkoutLog still without painRating/difficultyFeedback succeeds
    await assertSucceeds(
      updateDoc(logRef, {
        userNotes: 'Wall Sit: 65s | Plank: 90s',
        updatedAt: serverTimestamp(),
      })
    );

    // Invalid painRating (>10) when present MUST STILL FAIL
    await assertFails(
      updateDoc(logRef, {
        painRating: 11,
        updatedAt: serverTimestamp(),
      })
    );

    // Invalid difficultyFeedback when present MUST STILL FAIL
    await assertFails(
      updateDoc(logRef, {
        difficultyFeedback: 'extreme_invalid',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('dopušta spremanje progression.benchmarkHistory s testAssessments i ugniježđenim painEvent na korisničkom profilu', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const profileRef = doc(db, 'users', OWNER_UID);

    await assertSucceeds(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          benchmarkHistory: [
            {
              id: 'bench_2026-12-18',
              dateKey: DATE_KEY,
              wallSitSeconds: 65,
              plankSeconds: 95,
              maxPushups: 14,
              upperBackHoldSeconds: 50,
              notes: 'Benchmark 2.0',
              testAssessments: {
                bench_wall_sit: {
                  quality: 'valid',
                  stopReason: 'technical_limit',
                },
                bench_plank: {
                  quality: 'valid',
                  stopReason: 'technical_limit',
                },
                bench_max_pushups: {
                  quality: 'pain_stopped',
                  stopReason: 'pain',
                  painEvent: {
                    location: 'shoulder',
                    side: 'right',
                    intensity: 4,
                    onset: 'during_exercise',
                    note: 'Osjetio rame na 14. ponavljanju',
                  },
                },
                bench_upper_back_hold: {
                  quality: 'valid',
                  stopReason: 'technical_limit',
                },
              },
            },
          ],
        },
        updatedAt: serverTimestamp(),
      })
    );
  });
});

describe('Benchmark 2.0 Emulator – Eksplicitna potvrda hadExercisePain === false u kalibraciji, legacy migracija i variantSignature', () => {
  const makeValidCalibrationPayload = (overrides: Record<string, unknown> = {}) => ({
    variant: 'incline_pushup',
    heightPreset: 'counter_table',
    heightCm: 90,
    calibratedWorkingReps: 10,
    calibratedRir: 3,
    executionQuality: 'clean',
    hadExercisePain: false,
    calibratedAt: DATE_KEY,
    benchmarkDateKey: DATE_KEY,
    benchmarkMaxPushups: 2,
    variantSignature: 'incline:counter_table:90cm',
    ...overrides,
  });

  const makeLegacyCalibrationWithoutPainFlag = () => ({
    variant: 'incline_pushup',
    heightPreset: 'counter_table',
    heightCm: 90,
    calibratedWorkingReps: 10,
    calibratedRir: 3,
    executionQuality: 'clean',
    calibratedAt: DATE_KEY,
    benchmarkDateKey: DATE_KEY,
    benchmarkMaxPushups: 2,
    variantSignature: 'incline:counter_table:90cm',
  });

  it('1. prihvaća kalibraciju s eksplicitnim hadExercisePain: false', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const profileRef = doc(db, 'users', OWNER_UID);

    await assertSucceeds(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          pushupRegressionCalibration: makeValidCalibrationPayload({ hadExercisePain: false }),
        },
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('2. odbija kalibraciju s hadExercisePain: true', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const profileRef = doc(db, 'users', OWNER_UID);

    await assertFails(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          pushupRegressionCalibration: makeValidCalibrationPayload({ hadExercisePain: true }),
        },
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('3. odbija kalibraciju bez polja hadExercisePain na create i na novom updateu', async () => {
    const db = ownerDb();
    const profileRef = doc(db, 'users', OWNER_UID);

    // Create profile with missing hadExercisePain MUST FAIL
    await assertFails(
      setDoc(profileRef, {
        ownerId: OWNER_UID,
        displayName: 'Joza',
        progression: {
          ...makeBaseProgression(),
          pushupRegressionCalibration: makeLegacyCalibrationWithoutPainFlag(),
        },
        todayState: {
          dateKey: DATE_KEY,
          workoutId: null,
          completedExerciseIds: [],
          skippedExerciseIds: [],
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Seed clean profile without calibration, then attempt to add calibration without hadExercisePain -> MUST FAIL
    await seedOwnerProfile();
    await assertFails(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          pushupRegressionCalibration: makeLegacyCalibrationWithoutPainFlag(),
        },
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('4. odbija kalibraciju s hadExercisePain: null i hadExercisePain: "false"', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const profileRef = doc(db, 'users', OWNER_UID);

    await assertFails(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          pushupRegressionCalibration: makeValidCalibrationPayload({ hadExercisePain: null }),
        },
        updatedAt: serverTimestamp(),
      })
    );

    await assertFails(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          pushupRegressionCalibration: makeValidCalibrationPayload({ hadExercisePain: 'false' }),
        },
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('5. dopušta nepovezano ažuriranje i sigurnu migraciju (uklanjanje) postojećeg legacy dokumenta bez hadExercisePain, te zahtijeva hadExercisePain: false za novu kalibraciju', async () => {
    const legacyProg = {
      ...makeBaseProgression(),
      pushupRegressionCalibration: makeLegacyCalibrationWithoutPainFlag(),
    };

    // Seed pre-existing legacy user document bypassing rules (simulating historical production doc)
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users', OWNER_UID), {
        ownerId: OWNER_UID,
        displayName: 'Joza',
        progression: legacyProg,
        todayState: {
          dateKey: DATE_KEY,
          workoutId: null,
          completedExerciseIds: [],
          skippedExerciseIds: [],
        },
        createdAt: Timestamp.fromDate(new Date('2026-12-10T08:00:00.000Z')),
        updatedAt: Timestamp.fromDate(new Date('2026-12-10T08:00:00.000Z')),
      });
    });

    const db = ownerDb();
    const profileRef = doc(db, 'users', OWNER_UID);

    // 5a. Unrelated todayState update on doc with legacy calibration MUST SUCCEED
    await assertSucceeds(
      updateDoc(profileRef, {
        todayState: {
          dateKey: DATE_KEY,
          workoutId: 'workout_challenge',
          completedExerciseIds: ['chal_pushups'],
          skippedExerciseIds: [],
        },
        updatedAt: serverTimestamp(),
      })
    );

    // 5b. Unrelated progression.xp update leaving legacy calibration untouched MUST SUCCEED
    await assertSucceeds(
      updateDoc(profileRef, {
        progression: {
          ...legacyProg,
          xp: 1250,
        },
        updatedAt: serverTimestamp(),
      })
    );

    // 5c. Mutating the legacy calibration WITHOUT adding hadExercisePain: false MUST FAIL
    await assertFails(
      updateDoc(profileRef, {
        progression: {
          ...legacyProg,
          pushupRegressionCalibration: {
            ...makeLegacyCalibrationWithoutPainFlag(),
            calibratedWorkingReps: 11,
          },
        },
        updatedAt: serverTimestamp(),
      })
    );

    // 5d. Safe deterministic client migration: omitting legacy calibration (NEVER fabricating hadExercisePain: false) MUST SUCCEED
    await assertSucceeds(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          xp: 1250,
        },
        updatedAt: serverTimestamp(),
      })
    );

    // 5e. After migration, saving a calibration WITHOUT hadExercisePain MUST FAIL
    await assertFails(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          xp: 1250,
          pushupRegressionCalibration: makeLegacyCalibrationWithoutPainFlag(),
        },
        updatedAt: serverTimestamp(),
      })
    );

    // 5f. After migration, saving a new calibration WITH explicit hadExercisePain: false MUST SUCCEED
    await assertSucceeds(
      updateDoc(profileRef, {
        progression: {
          ...makeBaseProgression(),
          xp: 1250,
          pushupRegressionCalibration: makeValidCalibrationPayload({ hadExercisePain: false }),
        },
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('6. dopušta spremanje kanonskog variantSignature i valjanog sessionId-a (1..64 znaka) te odbija nevaljan ili predugačak (>64) sessionId', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const maxLenSessionId = 's'.repeat(64);
    const logId = `${DATE_KEY}__sid__${maxLenSessionId}`;
    const logRef = doc(db, 'users', OWNER_UID, 'workoutLogs', logId);

    const batch = writeBatch(db);
    batch.set(logRef, {
      ownerId: OWNER_UID,
      sessionId: maxLenSessionId,
      dateKey: DATE_KEY,
      workoutId: 'workout_challenge',
      title: 'Dnevni Izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-12-18T17:00:00.000Z',
      durationMinutes: 12,
      userNotes: '',
      completedExerciseIds: ['chal_pushups'],
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'complete',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', logId, 'performedExercises', makeWorkoutPerformedExerciseDocId(0)),
      {
        ownerId: OWNER_UID,
        logId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'chal_pushups',
        name: 'Standardni sklekovi na podu kroz dan',
        status: 'completed',
        plannedSets: 5,
        completedSets: 5,
        actualCount: 15,
        executionQuality: 'clean',
        variantSignature: 'standard:floor_low',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
    );
    await assertSucceeds(batch.commit());

    // Najkraći valjani sessionId (1 znak) mora proći
    await assertSucceeds(
      setDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', `${DATE_KEY}__sid__a`), {
        ownerId: OWNER_UID,
        sessionId: 'a',
        dateKey: DATE_KEY,
        workoutId: 'workout_challenge',
        title: 'Dnevni Izazov',
        type: 'challenge',
        status: 'completed',
        completedAt: '2026-12-18T17:30:00.000Z',
        durationMinutes: 12,
        userNotes: '',
        completedExerciseIds: ['chal_pushups'],
        schemaVersion: 2,
        detailsMode: 'normalized',
        detailsStatus: 'complete',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    const makeBadSessionPayload = (badSessionId: string) => ({
      ownerId: OWNER_UID,
      sessionId: badSessionId,
      dateKey: DATE_KEY,
      workoutId: 'workout_challenge',
      title: 'Dnevni Izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-12-18T18:00:00.000Z',
      durationMinutes: 12,
      userNotes: '',
      completedExerciseIds: ['chal_pushups'],
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'complete',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Nevaljan sessionId (razmaci / nevaljani znakovi) mora biti odbijen
    await assertFails(
      setDoc(
        doc(db, 'users', OWNER_UID, 'workoutLogs', `${DATE_KEY}__workout_challenge_bad_chars`),
        makeBadSessionPayload('invalid session id!')
      )
    );

    // Prazan sessionId mora biti odbijen
    await assertFails(
      setDoc(
        doc(db, 'users', OWNER_UID, 'workoutLogs', `${DATE_KEY}__workout_challenge_empty_sid`),
        makeBadSessionPayload('')
      )
    );

    // Predugačak sessionId (65 znakova > 64) mora biti odbijen
    await assertFails(
      setDoc(
        doc(db, 'users', OWNER_UID, 'workoutLogs', `${DATE_KEY}__workout_challenge_overlong_sid`),
        makeBadSessionPayload('x'.repeat(65))
      )
    );
  });

  it('7. dopušta očuvanje prošlih createdAt/updatedAt timestampova pri migraciji u kanonski __sid__ format, odbija buduće/ne-kanonske, te dopušta ne-destruktivni update postojećeg 65..128 sessionId dokumenta', async () => {
    await seedOwnerProfile();
    const db = ownerDb();

    const migratedSessionId = 'sess_migrated_20261218_001';
    const canonicalLogId = `${DATE_KEY}__sid__${migratedSessionId}`;
    const oldCreatedAt = Timestamp.fromDate(new Date('2026-12-10T08:30:00.000Z'));
    const oldUpdatedAt = Timestamp.fromDate(new Date('2026-12-10T09:15:00.000Z'));

    // 7a. Canonical __sid__ migration atomic batch preserving past createdAt/updatedAt on parent + all 3 child subcollections -> ALLOWED
    const migBatch = writeBatch(db);
    migBatch.set(doc(db, 'users', OWNER_UID, 'workoutLogs', canonicalLogId), {
      ownerId: OWNER_UID,
      sessionId: migratedSessionId,
      dateKey: DATE_KEY,
      workoutId: 'workout_challenge',
      title: 'Dnevni Izazov',
      type: 'challenge',
      status: 'completed',
      completedAt: '2026-12-18T17:00:00.000Z',
      durationMinutes: 12,
      userNotes: 'Migrirani zapis',
      completedExerciseIds: ['chal_pushups'],
      schemaVersion: 2,
      detailsMode: 'normalized',
      detailsStatus: 'complete',
      createdAt: oldCreatedAt,
      updatedAt: oldUpdatedAt,
    });
    migBatch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', canonicalLogId, 'performedExercises', makeWorkoutPerformedExerciseDocId(0)),
      {
        ownerId: OWNER_UID,
        logId: canonicalLogId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'chal_pushups',
        name: 'Standardni sklekovi na podu kroz dan',
        status: 'completed',
        plannedSets: 5,
        completedSets: 5,
        actualCount: 15,
        executionQuality: 'clean',
        variantSignature: 'standard:floor_low',
        createdAt: oldCreatedAt,
        updatedAt: oldUpdatedAt,
      }
    );
    migBatch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', canonicalLogId, 'sets', makeWorkoutSetDocId(0, 1)),
      {
        ownerId: OWNER_UID,
        logId: canonicalLogId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'chal_pushups',
        setNumber: 1,
        status: 'completed',
        reps: 3,
        rir: 4,
        createdAt: oldCreatedAt,
        updatedAt: oldUpdatedAt,
      }
    );
    migBatch.set(
      doc(db, 'users', OWNER_UID, 'workoutLogs', canonicalLogId, 'painEvents', makeWorkoutPainEventDocId(0, 0)),
      {
        ownerId: OWNER_UID,
        logId: canonicalLogId,
        dateKey: DATE_KEY,
        orderIndex: 0,
        exerciseId: 'chal_pushups',
        eventIndex: 0,
        location: 'shoulder',
        side: 'left',
        intensity: 2,
        onset: 'during_exercise',
        createdAt: oldCreatedAt,
        updatedAt: oldUpdatedAt,
      }
    );
    await assertSucceeds(migBatch.commit());

    // 7b. Updating performedExercises.variantSignature on canonical doc -> ALLOWED
    await assertSucceeds(
      updateDoc(
        doc(db, 'users', OWNER_UID, 'workoutLogs', canonicalLogId, 'performedExercises', makeWorkoutPerformedExerciseDocId(0)),
        {
          variantSignature: 'incline:counter_table:90cm',
          updatedAt: serverTimestamp(),
        }
      )
    );

    // 7c. Non-canonical docId attempting to spoof past timestamps -> DENIED
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', `${DATE_KEY}__workout_challenge__${migratedSessionId}`), {
        ownerId: OWNER_UID,
        sessionId: migratedSessionId,
        dateKey: DATE_KEY,
        workoutId: 'workout_challenge',
        title: 'Dnevni Izazov',
        type: 'challenge',
        status: 'completed',
        completedAt: '2026-12-18T17:00:00.000Z',
        durationMinutes: 12,
        userNotes: '',
        completedExerciseIds: ['chal_pushups'],
        schemaVersion: 2,
        detailsMode: 'normalized',
        detailsStatus: 'complete',
        createdAt: oldCreatedAt,
        updatedAt: oldUpdatedAt,
      })
    );

    // 7d. Future timestamp on canonical migration create -> DENIED
    const futureTs = Timestamp.fromDate(new Date(Date.now() + 24 * 60 * 60 * 1000));
    await assertFails(
      setDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', `${DATE_KEY}__sid__sess_future_ts`), {
        ownerId: OWNER_UID,
        sessionId: 'sess_future_ts',
        dateKey: DATE_KEY,
        workoutId: 'workout_challenge',
        title: 'Dnevni Izazov',
        type: 'challenge',
        status: 'completed',
        completedAt: '2026-12-18T17:00:00.000Z',
        durationMinutes: 12,
        userNotes: '',
        completedExerciseIds: ['chal_pushups'],
        schemaVersion: 2,
        detailsMode: 'normalized',
        detailsStatus: 'complete',
        createdAt: oldCreatedAt,
        updatedAt: futureTs,
      })
    );

    // 7e. Historical 65..128 sessionId: pre-seeded historical doc allows untouched update, forbids mutation & new create
    const historicalSessionId = `hist_${'a'.repeat(80)}`; // 85 chars (65..128)
    const historicalDocId = `${DATE_KEY}__workout_challenge__${historicalSessionId}`.slice(0, 128);
    await testEnv.withSecurityRulesDisabled(async ctx => {
      await setDoc(doc(ctx.firestore(), 'users', OWNER_UID, 'workoutLogs', historicalDocId), {
        ownerId: OWNER_UID,
        sessionId: historicalSessionId,
        dateKey: DATE_KEY,
        workoutId: 'workout_challenge',
        title: 'Povijesni izazov',
        type: 'challenge',
        status: 'completed',
        completedAt: '2026-12-18T12:00:00.000Z',
        durationMinutes: 10,
        userNotes: 'Original',
        completedExerciseIds: ['chal_pushups'],
        schemaVersion: 2,
        detailsMode: 'normalized',
        detailsStatus: 'complete',
        createdAt: oldCreatedAt,
        updatedAt: oldUpdatedAt,
      });
    });

    // Untouched historical 65..128 update (notes only) -> ALLOWED
    await assertSucceeds(
      updateDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', historicalDocId), {
        userNotes: 'Ažurirana bilješka na povijesnom zapisu',
        updatedAt: serverTimestamp(),
      })
    );

    // Mutating sessionId on historical doc -> DENIED
    await assertFails(
      updateDoc(doc(db, 'users', OWNER_UID, 'workoutLogs', historicalDocId), {
        sessionId: 'sess_short_replacement',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('8. Action 3 dopušta ažuriranje title/schemaVersion/planned* polja na dovršenom WorkoutLogu, ali i dalje odbija mutaciju immutable polja', async () => {
    await seedOwnerProfile();
    const db = ownerDb();
    const logId = `${DATE_KEY}__workout_benchmark`;
    const logRef = doc(db, 'users', OWNER_UID, 'workoutLogs', logId);

    const batch = writeBatch(db);
    batch.set(logRef, {
      ownerId: OWNER_UID,
      dateKey: DATE_KEY,
      workoutId: 'workout_benchmark',
      title: 'Mjesečni Benchmark',
      type: 'benchmark',
      status: 'completed',
      completedAt: '2026-12-18T10:00:00.000Z',
      durationMinutes: 12,
      userNotes: 'Inicijalno',
      completedExerciseIds: ['bench_wall_sit'],
      schemaVersion: 1,
      detailsMode: 'normalized',
      detailsStatus: 'complete',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());

    // Action 3: non-destructive update including title, schemaVersion, planned* -> ALLOWED
    await assertSucceeds(
      updateDoc(logRef, {
        title: 'Mjesečni Benchmark Test (ažurirano)',
        schemaVersion: 2,
        plannedWorkoutId: 'workout_benchmark',
        plannedTitle: 'Mjesečni Benchmark Test',
        plannedType: 'benchmark',
        plannedExerciseIds: ['bench_wall_sit', 'bench_plank'],
        userNotes: 'Ažurirano u v2',
        updatedAt: serverTimestamp(),
      })
    );

    // Mutating immutable completedAt -> DENIED
    await assertFails(
      updateDoc(logRef, {
        completedAt: '2026-12-18T15:00:00.000Z',
        updatedAt: serverTimestamp(),
      })
    );

    // Mutating immutable workoutId -> DENIED
    await assertFails(
      updateDoc(logRef, {
        workoutId: 'workout_other',
        updatedAt: serverTimestamp(),
      })
    );
  });
});




