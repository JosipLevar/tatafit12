import {
  ActivityType,
  BalanceCategory,
  BodyLocationId,
  BodySide,
  ExerciseExecutionFeedback,
  ExercisePainEvent,
  LateralityMode,
  LoadType,
  PainOnset,
  PainRatingSource,
  PerformedExerciseRecord,
  PerformedExerciseStatus,
  PerformedSetLoad,
  PerformedSetRecord,
  SetStatus,
  WorkoutLog,
} from '../types/workout';
import { getZagrebDateString } from './dateUtils';
import { TodayState } from './storage';
import {
  ALLOWED_BODY_LOCATIONS,
  ALLOWED_BODY_SIDES,
  ALLOWED_LATERALITY_MODES,
  ALLOWED_LOAD_TYPES,
  ALLOWED_PAIN_ONSETS,
  ALLOWED_PAIN_RATING_SOURCES,
  ALLOWED_SET_STATUSES,
  classifySessionLogDocId,
  deserializeWorkoutLogFromFirestore,
  getCanonicalWorkoutLogIdentity,
  isPreviousFormatSessionDocId,
  makePreviousSessionLogDocId,
  makeSafeLogDocId,
  parseHistoricalWorkoutSessionId,
  resolveAnyStoredWorkoutSessionId,
  sanitizeExerciseFeedbackMap,
  sanitizeExercisePainEvent,
  sanitizeExerciseSetsMap,
  sanitizePerformedSetLoad,
  sanitizePerformedSetRecord,
  sanitizeWorkoutLogForFirestore,
  sanitizeWorkoutSessionId,
} from './workoutLogSanitizer';

/**
 * Canonical sentinel used for `sessionKey` when `TodayState.workoutId` is `null` / unassigned.
 * Never permitted as an actual string `workoutId` in Firestore Security Rules.
 */
export const UNASSIGNED_SESSION_KEY = '__unassigned__';

/**
 * Client-side daily exercise cap for TodayState subcollection writes.
 * Explicitly enforced on the client only (Firestore Security Rules cannot count
 * total documents in a subcollection).
 */
export const MAX_TODAY_EXERCISES_CLIENT_CAP = 60;
export const MAX_SETS_PER_EXERCISE_SUBCOLLECTION = 30;
export const MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION = 20;
export const MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION = 30;
export const DEFAULT_SESSION_READ_PAGE_SIZE = 300;
export const DEFAULT_SESSION_READ_MAX_PAGES = 20;
export const DEFAULT_STALE_CLEANUP_PAGE_SIZE = 200;
export const DEFAULT_STALE_CLEANUP_MAX_PAGES = 100;
export const MAX_FIRESTORE_BATCH_OPS = 450;

export class IncompleteSessionReadError extends Error {
  readonly collectionName: string;
  readonly pagesRead: number;

  constructor(collectionName: string, pagesRead: number, message?: string) {
    super(
      message ||
        `Incomplete paginated read for ${collectionName} after ${pagesRead} pages; aborting sync without diff-delete.`
    );
    this.name = 'IncompleteSessionReadError';
    this.collectionName = collectionName;
    this.pagesRead = pagesRead;
  }
}

// ============================================================================
// Pure-TS Synchronous FIPS 180-4 SHA-256 (Browser + Node, no WebCrypto async)
// ============================================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function encodeUtf8(input: string): Uint8Array {
  return new TextEncoder().encode(input);
}

/**
 * Pure-TS FIPS 180-4 SHA-256 returning full 64 lowercase hex characters (256 bits).
 */
export function sha256Hex(input: string): string {
  const bytes = encodeUtf8(input);
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
  const bitLenLo = (bytes.length * 8) >>> 0;

  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes, 0);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(n => n.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Deterministic SHA-256 truncated to 128 bits (32 lowercase hex characters).
 * Note: Truncated SHA-256 makes collisions practically negligible for application keys,
 * though it is not a mathematical absolute guarantee; client tests verify hash derivation
 * directly (Firestore Security Rules check docId format and non-hashed field bindings only).
 */
export function sha256Hex128(input: string): string {
  return sha256Hex(input).slice(0, 32);
}

// ============================================================================
// Canonical workoutId / sessionKey & Deterministic Subcollection Doc IDs
// ============================================================================

/**
 * Single canonical normalizer for `workoutId`:
 * - Strips leading/trailing whitespace
 * - Maps empty/whitespace-only strings and reserved sentinel `'__unassigned__'` to `null`
 * - Bounds length to 128 characters
 */
export function normalizeWorkoutId(workoutId?: string | null): string | null {
  if (typeof workoutId !== 'string') return null;
  const trimmed = workoutId.trim();
  if (trimmed.length === 0 || trimmed === UNASSIGNED_SESSION_KEY) {
    return null;
  }
  return trimmed.slice(0, 128);
}

/**
 * Resolves the single canonical `{ workoutId, sessionKey }` pair used consistently
 * across docId generation, Firestore document fields, queries, and Security Rules.
 */
export function resolveSessionIdentity(workoutId?: string | null): {
  workoutId: string | null;
  sessionKey: string;
} {
  const canonicalWorkoutId = normalizeWorkoutId(workoutId);
  return {
    workoutId: canonicalWorkoutId,
    sessionKey: canonicalWorkoutId ?? UNASSIGNED_SESSION_KEY,
  };
}

export function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, '0');
}

function assertValidDateKey(dateKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    throw new Error(`Invalid dateKey for normalized docId: "${dateKey}"`);
  }
  return dateKey;
}

export function makeTodaySetDocId(
  dateKey: string,
  sessionKey: string,
  exerciseId: string,
  setNumber: number
): string {
  const safeDate = assertValidDateKey(dateKey);
  if (!Number.isInteger(setNumber) || setNumber < 1 || setNumber > MAX_SETS_PER_EXERCISE_SUBCOLLECTION) {
    throw new Error(`Invalid setNumber (${setNumber}) for todaySets docId (expected 1..30)`);
  }
  return `${safeDate}__w${sha256Hex128(sessionKey)}__e${sha256Hex128(exerciseId)}__s${pad2(setNumber)}`;
}

export function makeTodayFeedbackDocId(
  dateKey: string,
  sessionKey: string,
  exerciseId: string
): string {
  const safeDate = assertValidDateKey(dateKey);
  return `${safeDate}__w${sha256Hex128(sessionKey)}__e${sha256Hex128(exerciseId)}`;
}

export function makeTodayPainEventDocId(
  dateKey: string,
  sessionKey: string,
  exerciseId: string,
  eventIndex: number
): string {
  const safeDate = assertValidDateKey(dateKey);
  if (
    !Number.isInteger(eventIndex) ||
    eventIndex < 0 ||
    eventIndex >= MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION
  ) {
    throw new Error(`Invalid eventIndex (${eventIndex}) for todayPainEvents docId (expected 0..19)`);
  }
  return `${safeDate}__w${sha256Hex128(sessionKey)}__e${sha256Hex128(exerciseId)}__p${pad2(eventIndex)}`;
}

export function makeWorkoutPerformedExerciseDocId(orderIndex: number): string {
  if (
    !Number.isInteger(orderIndex) ||
    orderIndex < 0 ||
    orderIndex >= MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION
  ) {
    throw new Error(`Invalid orderIndex (${orderIndex}) for performedExercises docId (expected 0..29)`);
  }
  return `pe_${pad2(orderIndex)}`;
}

export function makeWorkoutSetDocId(orderIndex: number, setNumber: number): string {
  if (
    !Number.isInteger(orderIndex) ||
    orderIndex < 0 ||
    orderIndex >= MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION
  ) {
    throw new Error(`Invalid orderIndex (${orderIndex}) for workout sets docId (expected 0..29)`);
  }
  if (!Number.isInteger(setNumber) || setNumber < 1 || setNumber > MAX_SETS_PER_EXERCISE_SUBCOLLECTION) {
    throw new Error(`Invalid setNumber (${setNumber}) for workout sets docId (expected 1..30)`);
  }
  return `pe_${pad2(orderIndex)}__s${pad2(setNumber)}`;
}

export function makeWorkoutPainEventDocId(orderIndex: number, eventIndex: number): string {
  if (
    !Number.isInteger(orderIndex) ||
    orderIndex < 0 ||
    orderIndex >= MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION
  ) {
    throw new Error(`Invalid orderIndex (${orderIndex}) for workout painEvents docId (expected 0..29)`);
  }
  if (
    !Number.isInteger(eventIndex) ||
    eventIndex < 0 ||
    eventIndex >= MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION
  ) {
    throw new Error(`Invalid eventIndex (${eventIndex}) for workout painEvents docId (expected 0..19)`);
  }
  return `pe_${pad2(orderIndex)}__p${pad2(eventIndex)}`;
}

// ============================================================================
// Normalized Document Payload Interfaces
// ============================================================================

export interface TodaySetDocData {
  ownerId: string;
  dateKey: string;
  workoutId: string | null;
  sessionKey: string;
  exerciseId: string;
  setNumber: number;
  status: SetStatus;
  reps?: number;
  durationSeconds?: number;
  leftReps?: number;
  rightReps?: number;
  leftDurationSeconds?: number;
  rightDurationSeconds?: number;
  rir?: number;
  load?: PerformedSetLoad;
  completedAt?: string;
  recordUpdatedAt?: string;
}

export interface TodayExerciseFeedbackDocData {
  ownerId: string;
  dateKey: string;
  workoutId: string | null;
  sessionKey: string;
  exerciseId: string;
  rpe?: number;
  executionQuality?: 'clean' | 'solid' | 'compromised';
  painRating?: number;
  explicitPainFreeConfirmed?: boolean;
  feedbackUpdatedAt?: string;
}

export interface TodayPainEventDocData {
  ownerId: string;
  dateKey: string;
  workoutId: string | null;
  sessionKey: string;
  exerciseId: string;
  eventIndex: number;
  location: BodyLocationId;
  side: BodySide;
  intensity: number;
  onset: PainOnset;
  setNumber?: number;
  note?: string;
  recordUpdatedAt?: string;
}

export interface NormalizedTodayStateBundle {
  dateKey: string;
  workoutId: string | null;
  sessionKey: string;
  sets: Array<{ docId: string; data: TodaySetDocData }>;
  feedback: Array<{ docId: string; data: TodayExerciseFeedbackDocData }>;
  painEvents: Array<{ docId: string; data: TodayPainEventDocData }>;
}

export interface WorkoutPerformedExerciseDocData {
  ownerId: string;
  logId: string;
  dateKey: string;
  orderIndex: number;
  exerciseId: string;
  originalExerciseId?: string;
  name: string;
  status: PerformedExerciseStatus;
  plannedSets?: number;
  completedSets?: number;
  plannedReps?: string;
  actualCount?: number;
  rpe?: number;
  executionQuality?: 'clean' | 'solid' | 'compromised';
  painRating?: number;
  painRatingSource?: PainRatingSource;
  laterality?: LateralityMode;
  isTimed?: boolean;
  wasReplaced?: boolean;
  activityType?: ActivityType;
  primaryCategory?: BalanceCategory;
  variantSignature?: string;
}

export interface WorkoutSetDocData {
  ownerId: string;
  logId: string;
  dateKey: string;
  orderIndex: number;
  exerciseId: string;
  setNumber: number;
  status: SetStatus;
  reps?: number;
  durationSeconds?: number;
  leftReps?: number;
  rightReps?: number;
  leftDurationSeconds?: number;
  rightDurationSeconds?: number;
  rir?: number;
  load?: PerformedSetLoad;
  completedAt?: string;
}

export interface WorkoutPainEventDocData {
  ownerId: string;
  logId: string;
  dateKey: string;
  orderIndex: number;
  exerciseId: string;
  eventIndex: number;
  location: BodyLocationId;
  side: BodySide;
  intensity: number;
  onset: PainOnset;
  setNumber?: number;
  note?: string;
}

export interface NormalizedWorkoutLogBundle {
  logId: string;
  dateKey: string;
  parentDoc: Record<string, unknown>;
  performedExercises: Array<{ docId: string; data: WorkoutPerformedExerciseDocData }>;
  sets: Array<{ docId: string; data: WorkoutSetDocData }>;
  painEvents: Array<{ docId: string; data: WorkoutPainEventDocData }>;
  totalChildCount: number;
}

// ============================================================================
// TodayState Normalization & Reassembly
// ============================================================================

export function buildNormalizedTodayStateBundle(
  ts: TodayState,
  ownerId: string
): NormalizedTodayStateBundle {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(ts.dateKey) ? ts.dateKey : getZagrebDateString();
  const { workoutId, sessionKey } = resolveSessionIdentity(ts.workoutId);

  const cleanSetsMap = sanitizeExerciseSetsMap(ts.exerciseSets);
  const cleanFeedbackMap = sanitizeExerciseFeedbackMap(ts.exerciseFeedback);

  const sets: Array<{ docId: string; data: TodaySetDocData }> = [];
  const feedback: Array<{ docId: string; data: TodayExerciseFeedbackDocData }> = [];
  const painEvents: Array<{ docId: string; data: TodayPainEventDocData }> = [];

  // Client-side cap of 60 unique exercise keys across sets + feedback
  const allowedExerciseIds = new Set<string>();
  for (const exId of Object.keys(cleanSetsMap)) {
    if (allowedExerciseIds.size >= MAX_TODAY_EXERCISES_CLIENT_CAP) break;
    allowedExerciseIds.add(exId);
  }
  for (const exId of Object.keys(cleanFeedbackMap)) {
    if (allowedExerciseIds.size >= MAX_TODAY_EXERCISES_CLIENT_CAP) break;
    allowedExerciseIds.add(exId);
  }

  for (const [exerciseId, rawSets] of Object.entries(cleanSetsMap)) {
    if (!allowedExerciseIds.has(exerciseId)) continue;
    for (const s of rawSets) {
      if (s.setNumber < 1 || s.setNumber > MAX_SETS_PER_EXERCISE_SUBCOLLECTION) continue;
      const docId = makeTodaySetDocId(dateKey, sessionKey, exerciseId, s.setNumber);
      const data: TodaySetDocData = {
        ownerId,
        dateKey,
        workoutId,
        sessionKey,
        exerciseId,
        setNumber: s.setNumber,
        status: s.status,
        ...(s.reps !== undefined ? { reps: s.reps } : {}),
        ...(s.durationSeconds !== undefined ? { durationSeconds: s.durationSeconds } : {}),
        ...(s.leftReps !== undefined ? { leftReps: s.leftReps } : {}),
        ...(s.rightReps !== undefined ? { rightReps: s.rightReps } : {}),
        ...(s.leftDurationSeconds !== undefined ? { leftDurationSeconds: s.leftDurationSeconds } : {}),
        ...(s.rightDurationSeconds !== undefined ? { rightDurationSeconds: s.rightDurationSeconds } : {}),
        ...(s.rir !== undefined ? { rir: s.rir } : {}),
        ...(s.load !== undefined ? { load: s.load } : {}),
        ...(s.completedAt !== undefined ? { completedAt: s.completedAt } : {}),
        ...(s.updatedAt ? { recordUpdatedAt: s.updatedAt } : {}),
      };
      sets.push({ docId, data });
    }
  }

  for (const [exerciseId, fb] of Object.entries(cleanFeedbackMap)) {
    if (!allowedExerciseIds.has(exerciseId)) continue;

    const hasScalarFields =
      fb.rpe !== undefined ||
      fb.executionQuality !== undefined ||
      fb.painRating !== undefined ||
      fb.explicitPainFreeConfirmed !== undefined ||
      fb.updatedAt !== undefined;

    if (hasScalarFields) {
      const fbDocId = makeTodayFeedbackDocId(dateKey, sessionKey, exerciseId);
      const fbData: TodayExerciseFeedbackDocData = {
        ownerId,
        dateKey,
        workoutId,
        sessionKey,
        exerciseId,
        ...(fb.rpe !== undefined ? { rpe: fb.rpe } : {}),
        ...(fb.executionQuality !== undefined ? { executionQuality: fb.executionQuality } : {}),
        ...(fb.painRating !== undefined ? { painRating: fb.painRating } : {}),
        ...(fb.explicitPainFreeConfirmed !== undefined
          ? { explicitPainFreeConfirmed: fb.explicitPainFreeConfirmed }
          : {}),
        ...(fb.updatedAt !== undefined ? { feedbackUpdatedAt: fb.updatedAt } : {}),
      };
      feedback.push({ docId: fbDocId, data: fbData });
    }

    if (Array.isArray(fb.painEvents) && fb.painEvents.length > 0) {
      const boundedEvents = fb.painEvents.slice(0, MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION);
      for (let eventIndex = 0; eventIndex < boundedEvents.length; eventIndex += 1) {
        const ev = boundedEvents[eventIndex];
        const painDocId = makeTodayPainEventDocId(dateKey, sessionKey, exerciseId, eventIndex);
        const painData: TodayPainEventDocData = {
          ownerId,
          dateKey,
          workoutId,
          sessionKey,
          exerciseId,
          eventIndex,
          location: ev.location,
          side: ev.side,
          intensity: ev.intensity,
          onset: ev.onset,
          ...(ev.setNumber !== undefined ? { setNumber: ev.setNumber } : {}),
          ...(ev.note !== undefined ? { note: ev.note } : {}),
          ...(ev.updatedAt ? { recordUpdatedAt: ev.updatedAt } : {}),
        };
        painEvents.push({ docId: painDocId, data: painData });
      }
    }
  }

  return {
    dateKey,
    workoutId,
    sessionKey,
    sets,
    feedback,
    painEvents,
  };
}

export function reassembleTodayStateFromSubcollections(
  rootTodayState: Partial<TodayState> | null | undefined,
  subcollections: {
    sets: Array<Record<string, unknown>>;
    feedback: Array<Record<string, unknown>>;
    painEvents: Array<Record<string, unknown>>;
  }
): Partial<TodayState> | null {
  if (!rootTodayState) return null;

  const normalizedSetsByEx = new Map<string, PerformedSetRecord[]>();
  for (const raw of subcollections.sets) {
    const exerciseId = typeof raw.exerciseId === 'string' ? raw.exerciseId.trim() : '';
    if (!exerciseId) continue;
    const updatedMs = extractComparableTimestampMs(raw.recordUpdatedAt);
    const clean = sanitizePerformedSetRecord({
      ...raw,
      // Server-managed timestamps are not record mutation versions. Explicitly clear any
      // legacy string updatedAt when no recordUpdatedAt exists.
      updatedAt: updatedMs !== null ? new Date(updatedMs).toISOString() : undefined,
    });
    if (!clean) continue;
    const list = normalizedSetsByEx.get(exerciseId) || [];
    list.push(clean);
    normalizedSetsByEx.set(exerciseId, list);
  }

  const normalizedSetsMap: Record<string, PerformedSetRecord[]> = {};
  for (const [exerciseId, list] of normalizedSetsByEx.entries()) {
    const dedup = new Map<number, PerformedSetRecord>();
    for (const s of list) {
      dedup.set(s.setNumber, s);
    }
    normalizedSetsMap[exerciseId] = Array.from(dedup.values())
      .sort((a, b) => a.setNumber - b.setNumber)
      .slice(0, MAX_SETS_PER_EXERCISE_SUBCOLLECTION);
  }

  const normalizedFeedbackMap: Record<string, ExerciseExecutionFeedback> = {};
  for (const raw of subcollections.feedback) {
    const exerciseId = typeof raw.exerciseId === 'string' ? raw.exerciseId.trim() : '';
    if (!exerciseId) continue;
    const entry: ExerciseExecutionFeedback = {};
    if (typeof raw.rpe === 'number' && Number.isFinite(raw.rpe) && raw.rpe >= 1 && raw.rpe <= 10) {
      entry.rpe = raw.rpe;
    }
    if (
      raw.executionQuality === 'clean' ||
      raw.executionQuality === 'solid' ||
      raw.executionQuality === 'compromised'
    ) {
      entry.executionQuality = raw.executionQuality;
    }
    if (
      typeof raw.painRating === 'number' &&
      Number.isInteger(raw.painRating) &&
      raw.painRating >= 1 &&
      raw.painRating <= 5
    ) {
      entry.painRating = raw.painRating;
    }
    if (raw.explicitPainFreeConfirmed === true) {
      entry.explicitPainFreeConfirmed = true;
    }
    if (
      typeof raw.feedbackUpdatedAt === 'string' &&
      raw.feedbackUpdatedAt.trim().length >= 10 &&
      raw.feedbackUpdatedAt.trim().length <= 40
    ) {
      entry.updatedAt = raw.feedbackUpdatedAt.trim();
    }
    if (Object.keys(entry).length > 0) {
      normalizedFeedbackMap[exerciseId] = entry;
    }
  }

  const painByEx = new Map<string, Array<{ eventIndex: number; event: ExercisePainEvent }>>();
  for (const raw of subcollections.painEvents) {
    const exerciseId = typeof raw.exerciseId === 'string' ? raw.exerciseId.trim() : '';
    if (!exerciseId) continue;
    // Server-managed createdAt/updatedAt are not mutation versions: a stale offline write
    // must not appear newer than an immutable deletion marker merely because it re-uploaded.
    const updatedMs = extractComparableTimestampMs(raw.recordUpdatedAt);
    const cleanEv = sanitizeExercisePainEvent({
      ...raw,
      // Never promote server write timestamps to record mutation versions.
      updatedAt: updatedMs !== null ? new Date(updatedMs).toISOString() : undefined,
    });
    if (!cleanEv) continue;
    const eventIndex =
      typeof raw.eventIndex === 'number' && Number.isInteger(raw.eventIndex) ? raw.eventIndex : 0;
    const list = painByEx.get(exerciseId) || [];
    list.push({ eventIndex, event: cleanEv });
    painByEx.set(exerciseId, list);
  }

  for (const [exerciseId, rows] of painByEx.entries()) {
    rows.sort((a, b) => a.eventIndex - b.eventIndex);
    const events = rows
      .map(r => r.event)
      .slice(0, MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION);
    if (events.length > 0) {
      normalizedFeedbackMap[exerciseId] = {
        ...(normalizedFeedbackMap[exerciseId] || {}),
        painEvents: events,
      };
    }
  }

  // Mixed-schema profiles can contain normalized children for some exercises and legacy
  // inline maps for others. Merge per exercise/set/field; normalized children win collisions,
  // while legacy-only records remain available until their tombstones are applied.
  const legacySets = sanitizeExerciseSetsMap(rootTodayState.exerciseSets);
  const legacyFeedback = sanitizeExerciseFeedbackMap(rootTodayState.exerciseFeedback);

  const finalSets: Record<string, PerformedSetRecord[]> = { ...legacySets };
  for (const [exerciseId, normalizedList] of Object.entries(normalizedSetsMap)) {
    const bySetNumber = new Map<number, PerformedSetRecord>();
    for (const item of legacySets[exerciseId] || []) bySetNumber.set(item.setNumber, item);
    for (const item of normalizedList) {
      const previous = bySetNumber.get(item.setNumber);
      const previousMs = previous?.updatedAt ? Date.parse(previous.updatedAt) : 0;
      const normalizedMs = item.updatedAt ? Date.parse(item.updatedAt) : 0;
      // Prefer the newest logical mutation; normalized wins an exact timestamp tie.
      if (!previous || normalizedMs >= previousMs) bySetNumber.set(item.setNumber, item);
    }
    finalSets[exerciseId] = Array.from(bySetNumber.values())
      .sort((a, b) => a.setNumber - b.setNumber)
      .slice(0, MAX_SETS_PER_EXERCISE_SUBCOLLECTION);
  }

  const finalFeedback: Record<string, ExerciseExecutionFeedback> = { ...legacyFeedback };
  for (const [exerciseId, normalizedEntry] of Object.entries(normalizedFeedbackMap)) {
    const legacyEntry = legacyFeedback[exerciseId] || {};
    const legacyFeedbackMs = legacyEntry.updatedAt ? Date.parse(legacyEntry.updatedAt) : 0;
    const normalizedFeedbackMs = normalizedEntry.updatedAt ? Date.parse(normalizedEntry.updatedAt) : 0;
    const normalizedWins = normalizedFeedbackMs >= legacyFeedbackMs;
    const primaryEntry = normalizedWins ? normalizedEntry : legacyEntry;
    const secondaryEntry = normalizedWins ? legacyEntry : normalizedEntry;
    const mergedEntry: ExerciseExecutionFeedback = { ...secondaryEntry, ...primaryEntry };

    // Normalized pain-event documents may be only partially present during migration.
    // Preserve legacy-only events and dedupe using the same logical key as deletion markers.
    const eventKey = (event: ExercisePainEvent) =>
      `${event.location}|${event.side}|${event.intensity}|${event.onset}|${event.setNumber ?? ''}|${event.note ?? ''}`;
    const eventsByKey = new Map<string, ExercisePainEvent>();
    const legacyEventKeys = new Set<string>();
    for (const event of legacyEntry.painEvents || []) {
      const key = eventKey(event);
      legacyEventKeys.add(key);
      eventsByKey.set(key, event);
    }
    const normalizedEventKeys = Array.from(new Set((normalizedEntry.painEvents || []).map(eventKey)));
    for (const event of normalizedEntry.painEvents || []) {
      const key = eventKey(event);
      const previous = eventsByKey.get(key);
      const previousMs = previous?.updatedAt ? Date.parse(previous.updatedAt) : 0;
      const nextMs = event.updatedAt ? Date.parse(event.updatedAt) : 0;
      if (!previous || nextMs >= previousMs) eventsByKey.set(key, event);
    }
    // Keep normalized event order first so a full legacy list cannot crowd out newly
    // normalized events when enforcing the per-exercise cap.
    const normalizedKeySet = new Set(normalizedEventKeys);
    const orderedEventKeys = [
      ...normalizedEventKeys,
      ...Array.from(legacyEventKeys).filter(key => !normalizedKeySet.has(key)),
    ];
    const mergedEvents = orderedEventKeys
      .map(key => eventsByKey.get(key))
      .filter((event): event is ExercisePainEvent => Boolean(event))
      .slice(0, MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION);
    if (mergedEvents.length > 0) mergedEntry.painEvents = mergedEvents;
    else delete mergedEntry.painEvents;

    const feedbackTimes = [legacyEntry.updatedAt, normalizedEntry.updatedAt]
      .filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)));
    if (feedbackTimes.length > 0) {
      feedbackTimes.sort((a, b) => Date.parse(a) - Date.parse(b));
      mergedEntry.updatedAt = feedbackTimes[feedbackTimes.length - 1];
    }
    finalFeedback[exerciseId] = mergedEntry;
  }

  const { workoutId: canonicalWorkoutId } = resolveSessionIdentity(rootTodayState.workoutId);

  return {
    ...rootTodayState,
    workoutId: canonicalWorkoutId,
    ...(Object.keys(finalSets).length > 0 ? { exerciseSets: finalSets } : { exerciseSets: {} }),
    ...(Object.keys(finalFeedback).length > 0
      ? { exerciseFeedback: finalFeedback }
      : { exerciseFeedback: {} }),
  };
}

// ============================================================================
// WorkoutLog Normalization & Reassembly
// ============================================================================

export function buildNormalizedWorkoutLogBundle(
  log: WorkoutLog,
  ownerId: string,
  explicitLogId?: string
): NormalizedWorkoutLogBundle {
  const logId = explicitLogId || makeSafeLogDocId(log);
  const fullSanitized = sanitizeWorkoutLogForFirestore(log, ownerId);
  const dateKey = String(fullSanitized.dateKey || getZagrebDateString());

  // Normalize workoutId canonically on parent document
  const canonicalWorkoutId =
    normalizeWorkoutId(String(fullSanitized.workoutId || '')) || `workout_${dateKey}`;

  const rawPerformed = Array.isArray(fullSanitized.performedExercises)
    ? (fullSanitized.performedExercises as PerformedExerciseRecord[])
    : [];

  // Parent document strictly omits inline `performedExercises`
  const { performedExercises: _omittedInline, ...parentBase } = fullSanitized;
  const parentDoc: Record<string, unknown> = {
    ...parentBase,
    workoutId: canonicalWorkoutId,
    detailsMode: 'normalized',
    detailsStatus: 'complete',
  };

  const performedExercises: Array<{ docId: string; data: WorkoutPerformedExerciseDocData }> = [];
  const sets: Array<{ docId: string; data: WorkoutSetDocData }> = [];
  const painEvents: Array<{ docId: string; data: WorkoutPainEventDocData }> = [];

  const boundedPerformed = rawPerformed.slice(0, MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION);
  for (let orderIndex = 0; orderIndex < boundedPerformed.length; orderIndex += 1) {
    const item = boundedPerformed[orderIndex];
    const peDocId = makeWorkoutPerformedExerciseDocId(orderIndex);

    const peData: WorkoutPerformedExerciseDocData = {
      ownerId,
      logId,
      dateKey,
      orderIndex,
      exerciseId: String(item.exerciseId || '').slice(0, 120),
      name: String(item.name || '').slice(0, 140),
      status: item.status,
      ...(item.originalExerciseId ? { originalExerciseId: item.originalExerciseId } : {}),
      ...(item.plannedSets !== undefined ? { plannedSets: item.plannedSets } : {}),
      ...(item.completedSets !== undefined ? { completedSets: item.completedSets } : {}),
      ...(item.plannedReps !== undefined ? { plannedReps: item.plannedReps } : {}),
      ...(item.actualCount !== undefined ? { actualCount: item.actualCount } : {}),
      ...(item.rpe !== undefined ? { rpe: item.rpe } : {}),
      ...(item.executionQuality !== undefined ? { executionQuality: item.executionQuality } : {}),
      ...(item.painRating !== undefined ? { painRating: item.painRating } : {}),
      ...(item.painRatingSource !== undefined ? { painRatingSource: item.painRatingSource } : {}),
      ...(item.laterality !== undefined ? { laterality: item.laterality } : {}),
      ...(item.isTimed !== undefined ? { isTimed: item.isTimed } : {}),
      ...(item.wasReplaced !== undefined ? { wasReplaced: item.wasReplaced } : {}),
      ...(item.activityType !== undefined ? { activityType: item.activityType } : {}),
      ...(item.primaryCategory !== undefined ? { primaryCategory: item.primaryCategory } : {}),
      ...(typeof item.variantSignature === 'string' && item.variantSignature.trim().length > 0
        ? { variantSignature: item.variantSignature.trim().slice(0, 80) }
        : {}),
    };
    performedExercises.push({ docId: peDocId, data: peData });

    if (Array.isArray(item.sets) && item.sets.length > 0) {
      const boundedSets = item.sets.slice(0, MAX_SETS_PER_EXERCISE_SUBCOLLECTION);
      for (const s of boundedSets) {
        if (s.setNumber < 1 || s.setNumber > MAX_SETS_PER_EXERCISE_SUBCOLLECTION) continue;
        const setDocId = makeWorkoutSetDocId(orderIndex, s.setNumber);
        const setData: WorkoutSetDocData = {
          ownerId,
          logId,
          dateKey,
          orderIndex,
          exerciseId: peData.exerciseId,
          setNumber: s.setNumber,
          status: s.status,
          ...(s.reps !== undefined ? { reps: s.reps } : {}),
          ...(s.durationSeconds !== undefined ? { durationSeconds: s.durationSeconds } : {}),
          ...(s.leftReps !== undefined ? { leftReps: s.leftReps } : {}),
          ...(s.rightReps !== undefined ? { rightReps: s.rightReps } : {}),
          ...(s.leftDurationSeconds !== undefined ? { leftDurationSeconds: s.leftDurationSeconds } : {}),
          ...(s.rightDurationSeconds !== undefined ? { rightDurationSeconds: s.rightDurationSeconds } : {}),
          ...(s.rir !== undefined ? { rir: s.rir } : {}),
          ...(s.load !== undefined ? { load: s.load } : {}),
          ...(s.completedAt !== undefined ? { completedAt: s.completedAt } : {}),
        };
        sets.push({ docId: setDocId, data: setData });
      }
    }

    if (Array.isArray(item.painEvents) && item.painEvents.length > 0) {
      const boundedPain = item.painEvents.slice(0, MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION);
      for (let eventIndex = 0; eventIndex < boundedPain.length; eventIndex += 1) {
        const ev = boundedPain[eventIndex];
        const painDocId = makeWorkoutPainEventDocId(orderIndex, eventIndex);
        const painData: WorkoutPainEventDocData = {
          ownerId,
          logId,
          dateKey,
          orderIndex,
          exerciseId: peData.exerciseId,
          eventIndex,
          location: ev.location,
          side: ev.side,
          intensity: ev.intensity,
          onset: ev.onset,
          ...(ev.setNumber !== undefined ? { setNumber: ev.setNumber } : {}),
          ...(ev.note !== undefined ? { note: ev.note } : {}),
        };
        painEvents.push({ docId: painDocId, data: painData });
      }
    }
  }

  return {
    logId,
    dateKey,
    parentDoc,
    performedExercises,
    sets,
    painEvents,
    totalChildCount: performedExercises.length + sets.length + painEvents.length,
  };
}

export function reassembleWorkoutLogFromSubcollections(
  parentRawData: Record<string, unknown>,
  subcollections?: {
    performedExercises: Array<Record<string, unknown>>;
    sets: Array<Record<string, unknown>>;
    painEvents: Array<Record<string, unknown>>;
  }
): WorkoutLog {
  const baseLog = deserializeWorkoutLogFromFirestore(parentRawData);
  const isNormalized = parentRawData.detailsMode === 'normalized';
  const hasSubDocs =
    subcollections !== undefined && subcollections.performedExercises.length > 0;

  if (!isNormalized && !hasSubDocs) {
    // Legacy log with inline performedExercises (or v1 log without performedExercises)
    return baseLog;
  }

  if (!subcollections || subcollections.performedExercises.length === 0) {
    // Normalized log with zero performedExercises (e.g. sessionConfirmedWithoutExerciseTracking or rest_day)
    return baseLog;
  }

  const setsByOrder = new Map<number, PerformedSetRecord[]>();
  for (const raw of subcollections.sets) {
    const orderIndex =
      typeof raw.orderIndex === 'number' && Number.isInteger(raw.orderIndex) ? raw.orderIndex : -1;
    if (orderIndex < 0) continue;
    const cleanSet = sanitizePerformedSetRecord({
      ...raw,
      ...(typeof raw.recordUpdatedAt === 'string' ? { updatedAt: raw.recordUpdatedAt } : {}),
    });
    if (!cleanSet) continue;
    const arr = setsByOrder.get(orderIndex) || [];
    arr.push(cleanSet);
    setsByOrder.set(orderIndex, arr);
  }

  const painByOrder = new Map<number, Array<{ eventIndex: number; event: ExercisePainEvent }>>();
  for (const raw of subcollections.painEvents) {
    const orderIndex =
      typeof raw.orderIndex === 'number' && Number.isInteger(raw.orderIndex) ? raw.orderIndex : -1;
    if (orderIndex < 0) continue;
    const cleanEv = sanitizeExercisePainEvent({
      ...raw,
      ...(typeof raw.recordUpdatedAt === 'string' ? { updatedAt: raw.recordUpdatedAt } : {}),
    });
    if (!cleanEv) continue;
    const eventIndex =
      typeof raw.eventIndex === 'number' && Number.isInteger(raw.eventIndex) ? raw.eventIndex : 0;
    const arr = painByOrder.get(orderIndex) || [];
    arr.push({ eventIndex, event: cleanEv });
    painByOrder.set(orderIndex, arr);
  }

  const sortedPeRows = [...subcollections.performedExercises].sort((a, b) => {
    const oa = typeof a.orderIndex === 'number' ? a.orderIndex : 0;
    const ob = typeof b.orderIndex === 'number' ? b.orderIndex : 0;
    return oa - ob;
  });

  const performedExercises: PerformedExerciseRecord[] = sortedPeRows.map(raw => {
    const orderIndex =
      typeof raw.orderIndex === 'number' && Number.isInteger(raw.orderIndex) ? raw.orderIndex : 0;
    const rawStatus = raw.status as PerformedExerciseStatus;
    const safeStatus: PerformedExerciseStatus =
      rawStatus === 'completed' ||
      rawStatus === 'skipped' ||
      rawStatus === 'replaced' ||
      rawStatus === 'unconfirmed'
        ? rawStatus
        : 'unconfirmed';
    const safeQuality =
      raw.executionQuality === 'clean' ||
      raw.executionQuality === 'solid' ||
      raw.executionQuality === 'compromised'
        ? raw.executionQuality
        : undefined;
    const safeLaterality =
      typeof raw.laterality === 'string' &&
      ALLOWED_LATERALITY_MODES.has(raw.laterality as LateralityMode)
        ? (raw.laterality as LateralityMode)
        : undefined;
    const safePainRatingSource =
      typeof raw.painRatingSource === 'string' &&
      ALLOWED_PAIN_RATING_SOURCES.has(raw.painRatingSource as PainRatingSource)
        ? (raw.painRatingSource as PainRatingSource)
        : undefined;

    const rawSets = setsByOrder.get(orderIndex);
    let cleanSets: PerformedSetRecord[] | undefined;
    if (rawSets && rawSets.length > 0) {
      const dedup = new Map<number, PerformedSetRecord>();
      for (const s of rawSets) dedup.set(s.setNumber, s);
      cleanSets = Array.from(dedup.values())
        .sort((a, b) => a.setNumber - b.setNumber)
        .slice(0, MAX_SETS_PER_EXERCISE_SUBCOLLECTION);
    }

    const rawPain = painByOrder.get(orderIndex);
    let cleanPain: ExercisePainEvent[] | undefined;
    if (rawPain && rawPain.length > 0) {
      rawPain.sort((a, b) => a.eventIndex - b.eventIndex);
      cleanPain = rawPain
        .map(r => r.event)
        .slice(0, MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION);
    }

    return {
      exerciseId: String(raw.exerciseId || ''),
      name: String(raw.name || ''),
      status: safeStatus,
      ...(typeof raw.originalExerciseId === 'string' && raw.originalExerciseId.length > 0
        ? { originalExerciseId: raw.originalExerciseId }
        : {}),
      ...(typeof raw.plannedSets === 'number' && !Number.isNaN(raw.plannedSets)
        ? { plannedSets: raw.plannedSets }
        : {}),
      ...(typeof raw.completedSets === 'number' && !Number.isNaN(raw.completedSets)
        ? { completedSets: raw.completedSets }
        : {}),
      ...(typeof raw.plannedReps === 'string' ? { plannedReps: raw.plannedReps } : {}),
      ...(typeof raw.actualCount === 'number' && !Number.isNaN(raw.actualCount)
        ? { actualCount: raw.actualCount }
        : {}),
      ...(typeof raw.rpe === 'number' && !Number.isNaN(raw.rpe) ? { rpe: raw.rpe } : {}),
      ...(safeQuality ? { executionQuality: safeQuality } : {}),
      ...(typeof raw.painRating === 'number' && !Number.isNaN(raw.painRating)
        ? { painRating: raw.painRating }
        : {}),
      ...(safePainRatingSource ? { painRatingSource: safePainRatingSource } : {}),
      ...(safeLaterality ? { laterality: safeLaterality } : {}),
      ...(cleanSets ? { sets: cleanSets } : {}),
      ...(cleanPain ? { painEvents: cleanPain } : {}),
      ...(typeof raw.isTimed === 'boolean' ? { isTimed: raw.isTimed } : {}),
      ...(typeof raw.wasReplaced === 'boolean' ? { wasReplaced: raw.wasReplaced } : {}),
      ...(typeof raw.activityType === 'string'
        ? { activityType: raw.activityType as ActivityType }
        : {}),
      ...(typeof raw.primaryCategory === 'string'
        ? { primaryCategory: raw.primaryCategory as BalanceCategory }
        : {}),
      ...(typeof raw.variantSignature === 'string' && raw.variantSignature.trim().length > 0
        ? { variantSignature: raw.variantSignature.trim().slice(0, 80) }
        : {}),
    };
  });

  return {
    ...baseLog,
    performedExercises,
  };
}

// ============================================================================
// Cursor-Paginated Session Read, Safe Diff-Delete & Resumable Stale Cleanup
// ============================================================================

export interface PaginatedReadResult<TDoc> {
  docs: TDoc[];
  complete: true;
  pagesRead: number;
}

/**
 * Exhaustive cursor-paginated reader for active session subcollections (`todaySets`,
 * `todayExerciseFeedback`, `todayPainEvents`) and workout log detail subcollections.
 *
 * Guarantees:
 * - Never returns a partial result set.
 * - Propagates any page-read failure immediately so callers abort sync without diff-delete.
 * - Throws `IncompleteSessionReadError` if `maxPages` is reached while pages are still full.
 */
export async function readAllPagesWithCursor<TDoc, TCursor>(
  fetchPage: (
    cursor: TCursor | null,
    pageSize: number
  ) => Promise<{ docs: TDoc[]; lastCursor: TCursor | null }>,
  options?: {
    pageSize?: number;
    maxPages?: number;
    collectionName?: string;
  }
): Promise<PaginatedReadResult<TDoc>> {
  const pageSize = options?.pageSize ?? DEFAULT_SESSION_READ_PAGE_SIZE;
  const maxPages = options?.maxPages ?? DEFAULT_SESSION_READ_MAX_PAGES;
  const collectionName = options?.collectionName ?? 'subcollection';

  const allDocs: TDoc[] = [];
  let cursor: TCursor | null = null;
  let pagesRead = 0;

  while (true) {
    const page = await fetchPage(cursor, pageSize);
    pagesRead += 1;
    allDocs.push(...page.docs);

    if (page.docs.length < pageSize) {
      return {
        docs: allDocs,
        complete: true,
        pagesRead,
      };
    }

    if (pagesRead >= maxPages || page.lastCursor === null) {
      throw new IncompleteSessionReadError(collectionName, pagesRead);
    }

    cursor = page.lastCursor;
  }
}

/**
 * Computes diff-delete IDs ONLY when paginated read is explicitly confirmed complete.
 */
export function computeSafeDiffDeleteIds(
  existingDocIds: string[],
  desiredDocIds: Set<string>,
  readComplete: boolean,
  collectionName = 'subcollection'
): string[] {
  if (!readComplete) {
    throw new IncompleteSessionReadError(
      collectionName,
      0,
      `Refusing to compute diff-delete for ${collectionName} with incomplete read.`
    );
  }
  return existingDocIds.filter(id => !desiredDocIds.has(id));
}

export interface StaleCleanupResult {
  deletedCount: number;
  pagesProcessed: number;
  completedAllPages: boolean;
}

/**
 * Resumable cursor-paginated stale cleanup for `todaySets`, `todayExerciseFeedback`,
 * and `todayPainEvents` where `dateKey < currentZagrebDate`.
 *
 * Commits each page's deletions immediately so interruption leaves already-deleted pages
 * clean and allows the next sync cycle to resume idempotently.
 */
export async function runPaginatedStaleCleanup<TDoc extends { id: string; dateKey: string }, TCursor>(params: {
  currentZagrebDate: string;
  fetchStalePage: (
    cursor: TCursor | null,
    pageSize: number
  ) => Promise<{ docs: TDoc[]; lastCursor: TCursor | null }>;
  deletePageDocs: (docs: TDoc[]) => Promise<void>;
  pageSize?: number;
  maxPages?: number;
}): Promise<StaleCleanupResult> {
  const pageSize = params.pageSize ?? DEFAULT_STALE_CLEANUP_PAGE_SIZE;
  const maxPages = params.maxPages ?? DEFAULT_STALE_CLEANUP_MAX_PAGES;

  let cursor: TCursor | null = null;
  let deletedCount = 0;
  let pagesProcessed = 0;

  while (pagesProcessed < maxPages) {
    const page = await params.fetchStalePage(cursor, pageSize);
    if (page.docs.length === 0) {
      return { deletedCount, pagesProcessed, completedAllPages: true };
    }

    // Defensive dateKey guard: never delete today's or future documents
    const strictlyStale = page.docs.filter(
      d => typeof d.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.dateKey) && d.dateKey < params.currentZagrebDate
    );

    if (strictlyStale.length > 0) {
      await params.deletePageDocs(strictlyStale);
      deletedCount += strictlyStale.length;
    }

    pagesProcessed += 1;

    if (page.docs.length < pageSize || page.lastCursor === null) {
      return { deletedCount, pagesProcessed, completedAllPages: true };
    }

    cursor = page.lastCursor;
  }

  return { deletedCount, pagesProcessed, completedAllPages: false };
}

export type DeleteTarget =
  | { kind: 'painEvent'; docId: string }
  | { kind: 'set'; docId: string }
  | { kind: 'performedExercise'; docId: string }
  | { kind: 'parentLog'; docId: string };

/**
 * Plans child-first deletion batches for a `WorkoutLog` and its 3 child subcollections:
 * - Order is always: `painEvents` -> `sets` -> `performedExercises` -> `parentLog` (LAST).
 * - If total operations <= 500, returns a single atomic batch.
 * - If total operations > 500, chunks child deletions into batches of <= 450 ops and places
 *   `parentLog` strictly in the final batch so parent is never deleted before its children.
 */
export function planWorkoutLogDeletionBatches(params: {
  logId: string;
  painEventDocIds: string[];
  setDocIds: string[];
  performedExerciseDocIds: string[];
  chunkSize?: number;
}): DeleteTarget[][] {
  const chunkSize = params.chunkSize ?? MAX_FIRESTORE_BATCH_OPS;
  const children: DeleteTarget[] = [
    ...params.painEventDocIds.map((docId): DeleteTarget => ({ kind: 'painEvent', docId })),
    ...params.setDocIds.map((docId): DeleteTarget => ({ kind: 'set', docId })),
    ...params.performedExerciseDocIds.map((docId): DeleteTarget => ({ kind: 'performedExercise', docId })),
  ];
  const parent: DeleteTarget = { kind: 'parentLog', docId: params.logId };

  if (children.length + 1 <= 500) {
    return [[...children, parent]];
  }

  const batches: DeleteTarget[][] = [];
  for (let i = 0; i < children.length; i += chunkSize) {
    batches.push(children.slice(i, i + chunkSize));
  }
  const lastBatch = batches[batches.length - 1];
  if (lastBatch && lastBatch.length + 1 <= 500) {
    lastBatch.push(parent);
  } else {
    batches.push([parent]);
  }
  return batches;
}

export function chunkItems<T>(items: T[], size = MAX_FIRESTORE_BATCH_OPS): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

// ============================================================================
// Phase 5.1.3.1 – Safe Recovery for Incomplete (`detailsStatus: 'writing'`) WorkoutLogs
// ============================================================================

export type WorkoutLogSourceProvenance =
  | 'local_authoritative'
  | 'cloud_complete'
  | 'cloud_partial_writing';

/**
 * In-memory provenance registry marking WorkoutLog objects derived from an incomplete
 * cloud parent (`detailsMode === 'normalized' && detailsStatus === 'writing'`).
 * Such objects must NEVER overwrite a complete local WorkoutLog or trigger recovery/finalization.
 */
const INCOMPLETE_WRITING_CLOUD_LOG_REGISTRY = new WeakSet<WorkoutLog>();

export function markIncompleteWritingCloudLog(log: WorkoutLog): WorkoutLog {
  INCOMPLETE_WRITING_CLOUD_LOG_REGISTRY.add(log);
  return log;
}

export function isIncompleteWritingCloudLog(log: WorkoutLog | null | undefined): boolean {
  if (!log || typeof log !== 'object') return false;
  return INCOMPLETE_WRITING_CLOUD_LOG_REGISTRY.has(log);
}

export function isCloudWorkoutLogIncompleteWriting(
  rawDoc: Record<string, unknown> | null | undefined
): boolean {
  if (!rawDoc || typeof rawDoc !== 'object') return false;
  return rawDoc.detailsMode === 'normalized' && rawDoc.detailsStatus === 'writing';
}

export function getWorkoutLogKey(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): string {
  const resolved = resolveAnyStoredWorkoutSessionId(log.sessionId);
  if (resolved?.format === 'canonical') {
    return `${log.dateKey}__sid__${resolved.sessionId}`;
  }
  if (resolved?.format === 'historical_extended') {
    // Dedicated compatibility namespace for pre-cutoff 65..128 sessionIds.
    return `${log.dateKey}__hsid__${resolved.sessionId}`;
  }
  return `${log.dateKey}_${log.workoutId}`;
}

export type WorkoutLogCandidateSource = 'canonical_cloud' | 'previous_cloud' | 'local';

export interface WorkoutLogAuthoritativeCandidate {
  log: WorkoutLog;
  source: WorkoutLogCandidateSource;
  isComplete: boolean;
  rawParent?: Record<string, unknown> | null;
  docId?: string;
}

/**
 * Safely extracts epoch milliseconds from a Firestore Timestamp, Date, ISO string, or finite number.
 * Returns `null` for sentinels (e.g. `serverTimestamp()` / `'SERVER_TS'`) or unparseable values.
 */
export function extractComparableTimestampMs(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val;
  }
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.length < 10 || trimmed === 'SERVER_TS') return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = (obj.toMillis as () => number)();
        return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
      } catch {
        return null;
      }
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const nanos =
        typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds)
          ? obj.nanoseconds
          : 0;
      return Math.round(obj.seconds * 1000 + nanos / 1e6);
    }
  }
  return null;
}

export function getWorkoutLogEffectiveRecencyMs(
  log: WorkoutLog,
  rawParent?: Record<string, unknown> | null
): number | null {
  let maxMs: number | null = null;
  const consider = (candidate: unknown) => {
    const ms = extractComparableTimestampMs(candidate);
    if (ms !== null && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  };
  consider(rawParent?.updatedAt);
  consider(log.completedAt);
  if (Array.isArray(log.performedExercises)) {
    for (const pe of log.performedExercises) {
      if (Array.isArray(pe.sets)) {
        for (const s of pe.sets) {
          consider(s.completedAt);
        }
      }
    }
  }
  return maxMs;
}

export function computeWorkoutLogRichnessScore(log: WorkoutLog): number {
  let score = 0;
  if (log.status === 'completed') score += 50;
  if (Array.isArray(log.performedExercises) && log.performedExercises.length > 0) {
    score += 100 + log.performedExercises.length * 10;
    for (const pe of log.performedExercises) {
      if (Array.isArray(pe.sets)) score += pe.sets.length * 5;
      if (Array.isArray(pe.painEvents)) score += pe.painEvents.length * 4;
      if (pe.rpe !== undefined) score += 2;
      if (pe.executionQuality !== undefined) score += 2;
      if (pe.variantSignature) score += 2;
      if (pe.actualCount !== undefined) score += 2;
    }
  }
  score += (log.completedExerciseIds?.length || 0) * 3;
  score += (log.skippedExerciseIds?.length || 0) * 2;
  score += (log.replacedExercises?.length || 0) * 3;
  if (log.userNotes && log.userNotes.trim().length > 0) score += 4;
  if (log.metrics && Object.keys(log.metrics).length > 0) score += 5;
  if (log.painRating !== undefined) score += 2;
  if (log.difficultyFeedback !== undefined) score += 2;
  if (log.rpe !== undefined) score += 2;
  if (log.challengeRepsCompleted !== undefined) score += 2;
  if (log.durationMinutes > 0) score += 1;
  return score;
}

const SOURCE_PRIORITY: Record<WorkoutLogCandidateSource, number> = {
  canonical_cloud: 3,
  previous_cloud: 2,
  local: 1,
};

/**
 * Deterministic authoritativeness comparator for two representations of the SAME WorkoutLog identity:
 * 1. Complete ALWAYS beats incomplete (`detailsStatus: 'writing'`).
 * 2. Terminal `'completed'` beats `'skipped'`.
 * 3. Strictly newer effective timestamp (`updatedAt` / `completedAt` / set `completedAt`) wins.
 * 4. On equal/incomparable timestamps, strictly richer structured data wins.
 * 5. On full tie, prefers `canonical_cloud` > `previous_cloud` > `local`.
 */
export function chooseAuthoritativeWorkoutLogCandidate<T extends WorkoutLogAuthoritativeCandidate>(
  a: T,
  b: T
): T {
  if (a.isComplete !== b.isComplete) {
    return a.isComplete ? a : b;
  }
  if (a.log.status !== b.log.status) {
    if (a.log.status === 'completed' && b.log.status === 'skipped') return a;
    if (b.log.status === 'completed' && a.log.status === 'skipped') return b;
  }

  const recencyA = getWorkoutLogEffectiveRecencyMs(a.log, a.rawParent);
  const recencyB = getWorkoutLogEffectiveRecencyMs(b.log, b.rawParent);
  if (recencyA !== null && recencyB !== null && recencyA !== recencyB) {
    return recencyA > recencyB ? a : b;
  }

  const richnessA = computeWorkoutLogRichnessScore(a.log);
  const richnessB = computeWorkoutLogRichnessScore(b.log);
  if (richnessA !== richnessB) {
    return richnessA > richnessB ? a : b;
  }

  return SOURCE_PRIORITY[a.source] >= SOURCE_PRIORITY[b.source] ? a : b;
}

export const MAX_CLOUD_EXERCISE_ID_LIST_LENGTH = 60;
export const MAX_EXERCISE_ID_LENGTH = 120;
export const MAX_REPLACED_EXERCISES_PER_LOG = 20;

const VALID_PERFORMED_EXERCISE_STATUSES: ReadonlySet<PerformedExerciseStatus> = new Set([
  'completed',
  'skipped',
  'replaced',
  'unconfirmed',
]);

const VALID_EXECUTION_QUALITIES: ReadonlySet<'clean' | 'solid' | 'compromised'> = new Set([
  'clean',
  'solid',
  'compromised',
]);

const VALID_ACTIVITY_TYPES: ReadonlySet<ActivityType> = new Set([
  'strength',
  'mobility',
  'cardio',
  'skill',
  'recovery',
]);

const VALID_BALANCE_CATEGORIES: ReadonlySet<BalanceCategory> = new Set([
  'horizontal_push',
  'vertical_push',
  'horizontal_pull',
  'vertical_pull',
  'shoulder_stability',
  'elbow_flexion',
  'elbow_extension',
  'knee_dominant',
  'hip_dominant',
  'unilateral_lower_body',
  'gluteus',
  'hamstrings',
  'calves',
  'tibialis',
  'foot_strength',
  'anti_extension',
  'anti_rotation',
  'lateral_trunk_stability',
  'hip_mobility',
  'spine_thoracic_mobility',
  'aerobic_conditioning',
  'conditioning_intervals',
  'movement_skills',
]);

const ALLOWED_PERFORMED_SET_LOAD_KEYS: ReadonlySet<string> = new Set([
  'type',
  'valueKg',
  'label',
]);

const ALLOWED_PERFORMED_EXERCISE_RECORD_KEYS: ReadonlySet<string> = new Set([
  'exerciseId',
  'originalExerciseId',
  'name',
  'status',
  'plannedSets',
  'completedSets',
  'plannedReps',
  'actualCount',
  'rpe',
  'executionQuality',
  'painRating',
  'painRatingSource',
  'laterality',
  'sets',
  'painEvents',
  'isTimed',
  'wasReplaced',
  'activityType',
  'primaryCategory',
  'variantSignature',
]);

const ALLOWED_PERFORMED_SET_RECORD_KEYS: ReadonlySet<string> = new Set([
  'setNumber',
  'status',
  'reps',
  'durationSeconds',
  'leftReps',
  'rightReps',
  'leftDurationSeconds',
  'rightDurationSeconds',
  'rir',
  'load',
  'completedAt',
]);

const ALLOWED_EXERCISE_PAIN_EVENT_KEYS: ReadonlySet<string> = new Set([
  'location',
  'side',
  'intensity',
  'onset',
  'setNumber',
  'note',
]);

function hasOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) return false;
  }
  return true;
}

function isFiniteNumberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isValidTrimmedExerciseId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_EXERCISE_ID_LENGTH &&
    value.trim().length > 0 &&
    value === value.trim()
  );
}

/**
 * Strict fail-closed validator for `PerformedSetLoad` used by the recovery trust gate.
 * Does NOT sanitize or drop bad fields — any invalid value returns `false`.
 */
function isValidPerformedSetLoadForRecovery(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;

  if (!hasOnlyAllowedKeys(obj, ALLOWED_PERFORMED_SET_LOAD_KEYS)) return false;

  if (typeof obj.type !== 'string' || !ALLOWED_LOAD_TYPES.has(obj.type as LoadType)) {
    return false;
  }

  const type = obj.type as LoadType;
  if (type === 'weight_kg' || type === 'assisted') {
    if (
      typeof obj.valueKg !== 'number' ||
      !Number.isFinite(obj.valueKg) ||
      obj.valueKg <= 0 ||
      obj.valueKg > 500
    ) {
      return false;
    }
  } else if (obj.valueKg !== undefined) {
    return false;
  }

  if (
    obj.label !== undefined &&
    (typeof obj.label !== 'string' || obj.label.trim().length < 1 || obj.label.length > 60)
  ) {
    return false;
  }

  return true;
}

/**
 * Strict fail-closed validator for a single `PerformedSetRecord` in the recovery trust gate.
 * Matches Firestore subcollection bounds (`setNumber` 1..30, integer reps/durations, RIR 0..10).
 */
function isValidPerformedSetRecordForRecovery(raw: unknown): raw is PerformedSetRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;

  if (!hasOnlyAllowedKeys(obj, ALLOWED_PERFORMED_SET_RECORD_KEYS)) return false;

  if (!isIntegerInRange(obj.setNumber, 1, MAX_SETS_PER_EXERCISE_SUBCOLLECTION)) return false;
  if (typeof obj.status !== 'string' || !ALLOWED_SET_STATUSES.has(obj.status as SetStatus)) {
    return false;
  }

  if (obj.reps !== undefined && !isIntegerInRange(obj.reps, 0, 10000)) return false;
  if (obj.durationSeconds !== undefined && !isIntegerInRange(obj.durationSeconds, 0, 86400)) {
    return false;
  }
  if (obj.leftReps !== undefined && !isIntegerInRange(obj.leftReps, 0, 10000)) return false;
  if (obj.rightReps !== undefined && !isIntegerInRange(obj.rightReps, 0, 10000)) return false;
  if (
    obj.leftDurationSeconds !== undefined &&
    !isIntegerInRange(obj.leftDurationSeconds, 0, 86400)
  ) {
    return false;
  }
  if (
    obj.rightDurationSeconds !== undefined &&
    !isIntegerInRange(obj.rightDurationSeconds, 0, 86400)
  ) {
    return false;
  }
  if (obj.rir !== undefined && !isFiniteNumberInRange(obj.rir, 0, 10)) return false;
  if (obj.load !== undefined && !isValidPerformedSetLoadForRecovery(obj.load)) return false;
  if (
    obj.completedAt !== undefined &&
    (typeof obj.completedAt !== 'string' ||
      obj.completedAt.trim().length < 10 ||
      obj.completedAt.length > 40 ||
      obj.completedAt !== obj.completedAt.trim())
  ) {
    return false;
  }

  return true;
}

/**
 * Strict fail-closed validator for a single `ExercisePainEvent` in the recovery trust gate.
 * Matches Firestore subcollection bounds (`intensity` 0..10, optional `setNumber` 1..50, `note` 1..200).
 */
function isValidExercisePainEventForRecovery(raw: unknown): raw is ExercisePainEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;

  if (!hasOnlyAllowedKeys(obj, ALLOWED_EXERCISE_PAIN_EVENT_KEYS)) return false;

  if (
    typeof obj.location !== 'string' ||
    !ALLOWED_BODY_LOCATIONS.has(obj.location as BodyLocationId)
  ) {
    return false;
  }
  if (typeof obj.side !== 'string' || !ALLOWED_BODY_SIDES.has(obj.side as BodySide)) {
    return false;
  }
  if (typeof obj.onset !== 'string' || !ALLOWED_PAIN_ONSETS.has(obj.onset as PainOnset)) {
    return false;
  }
  if (!isFiniteNumberInRange(obj.intensity, 0, 10)) {
    return false;
  }
  if (obj.setNumber !== undefined && !isIntegerInRange(obj.setNumber, 1, 50)) {
    return false;
  }
  if (
    obj.note !== undefined &&
    (typeof obj.note !== 'string' || obj.note.trim().length < 1 || obj.note.length > 200)
  ) {
    return false;
  }

  return true;
}

/**
 * Strict fail-closed validator for a single `PerformedExerciseRecord` (including all optional
 * metadata fields and every nested element of `sets` and `painEvents`).
 * Preserves legacy records where optional fields are omitted (`undefined`).
 */
function isValidPerformedExerciseRecordForRecovery(raw: unknown): raw is PerformedExerciseRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;

  if (!hasOnlyAllowedKeys(obj, ALLOWED_PERFORMED_EXERCISE_RECORD_KEYS)) return false;

  if (!isValidTrimmedExerciseId(obj.exerciseId)) return false;
  if (obj.originalExerciseId !== undefined && !isValidTrimmedExerciseId(obj.originalExerciseId)) {
    return false;
  }
  if (typeof obj.name !== 'string' || obj.name.trim().length === 0 || obj.name.length > 140) {
    return false;
  }
  if (
    typeof obj.status !== 'string' ||
    !VALID_PERFORMED_EXERCISE_STATUSES.has(obj.status as PerformedExerciseStatus)
  ) {
    return false;
  }

  if (obj.plannedSets !== undefined && !isIntegerInRange(obj.plannedSets, 0, 50)) return false;
  if (obj.completedSets !== undefined && !isIntegerInRange(obj.completedSets, 0, 50)) return false;
  if (
    obj.plannedReps !== undefined &&
    (typeof obj.plannedReps !== 'string' || obj.plannedReps.length > 80)
  ) {
    return false;
  }
  if (obj.actualCount !== undefined && !isFiniteNumberInRange(obj.actualCount, 0, 100000)) {
    return false;
  }
  if (obj.rpe !== undefined && !isFiniteNumberInRange(obj.rpe, 1, 10)) return false;
  if (
    obj.executionQuality !== undefined &&
    (typeof obj.executionQuality !== 'string' ||
      !VALID_EXECUTION_QUALITIES.has(obj.executionQuality as 'clean' | 'solid' | 'compromised'))
  ) {
    return false;
  }
  if (obj.painRating !== undefined && !isFiniteNumberInRange(obj.painRating, 1, 5)) return false;
  if (
    obj.painRatingSource !== undefined &&
    (typeof obj.painRatingSource !== 'string' ||
      !ALLOWED_PAIN_RATING_SOURCES.has(obj.painRatingSource as PainRatingSource))
  ) {
    return false;
  }
  if (
    obj.laterality !== undefined &&
    (typeof obj.laterality !== 'string' ||
      !ALLOWED_LATERALITY_MODES.has(obj.laterality as LateralityMode))
  ) {
    return false;
  }
  if (obj.isTimed !== undefined && typeof obj.isTimed !== 'boolean') return false;
  if (obj.wasReplaced !== undefined && typeof obj.wasReplaced !== 'boolean') return false;
  if (
    obj.activityType !== undefined &&
    (typeof obj.activityType !== 'string' ||
      !VALID_ACTIVITY_TYPES.has(obj.activityType as ActivityType))
  ) {
    return false;
  }
  if (
    obj.primaryCategory !== undefined &&
    (typeof obj.primaryCategory !== 'string' ||
      !VALID_BALANCE_CATEGORIES.has(obj.primaryCategory as BalanceCategory))
  ) {
    return false;
  }
  if (
    obj.variantSignature !== undefined &&
    (typeof obj.variantSignature !== 'string' ||
      obj.variantSignature.trim().length === 0 ||
      obj.variantSignature.length > 80)
  ) {
    return false;
  }

  if (obj.sets !== undefined) {
    if (!Array.isArray(obj.sets) || obj.sets.length > MAX_SETS_PER_EXERCISE_SUBCOLLECTION) {
      return false;
    }
    const seenSetNumbers = new Set<number>();
    for (const rawSet of obj.sets as unknown[]) {
      if (!isValidPerformedSetRecordForRecovery(rawSet)) return false;
      if (seenSetNumbers.has(rawSet.setNumber)) return false;
      seenSetNumbers.add(rawSet.setNumber);
    }
  }

  if (obj.painEvents !== undefined) {
    if (
      !Array.isArray(obj.painEvents) ||
      obj.painEvents.length > MAX_PAIN_EVENTS_PER_EXERCISE_SUBCOLLECTION
    ) {
      return false;
    }
    for (const rawEvent of obj.painEvents as unknown[]) {
      if (!isValidExercisePainEventForRecovery(rawEvent)) return false;
    }
  }

  return true;
}

/**
 * Strictly parses and validates an exercise ID array from a cloud `WorkoutLog` parent document.
 * Fail-closed: returns `null` for missing required lists, non-array structures, non-string items,
 * empty/whitespace/untrimmed strings, overlong IDs (> 120 chars), duplicate IDs, or oversized arrays.
 */
export function readCloudExerciseIds(
  cloudParentRaw: Record<string, unknown>,
  field: 'completedExerciseIds' | 'plannedExerciseIds' | 'skippedExerciseIds',
  options?: { required?: boolean; maxLen?: number }
): string[] | null {
  const required = options?.required ?? false;
  const maxLen = options?.maxLen ?? MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION;
  const rawIds = cloudParentRaw[field];

  if (rawIds === undefined) {
    return required ? null : [];
  }
  if (!Array.isArray(rawIds)) {
    return null;
  }
  if (rawIds.length > maxLen) {
    return null;
  }

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const rawId of rawIds as unknown[]) {
    if (!isValidTrimmedExerciseId(rawId)) return null;
    if (seen.has(rawId)) return null;
    seen.add(rawId);
    ids.push(rawId);
  }

  return ids;
}

/**
 * Verifies whether a candidate local `WorkoutLog` is a reliable, complete source
 * eligible to recover a cloud parent stuck in `detailsStatus: 'writing'`.
 *
 * Fail-closed guarantees (Phase 5.1.3.2 + 5.1.3.3):
 * - Rejects missing records, partial cloud reconstructions, or mismatched identity/confirmation modes.
 * - Preserves whole-session confirmation (`sessionConfirmedWithoutExerciseTracking: true` on both sides)
 *   ONLY when there is no per-exercise execution or same-workout planned manifest to reconstruct;
 *   never bypasses validation for Case C (session confirmation combined with tracked exercises).
 * - Distinguishes whole-workout swaps (`plannedWorkoutId !== workoutId`, e.g. `customWorkoutSwap` /
 *   `customAiWorkout`) from same-workout executions so original planned IDs are not required in the
 *   swapped workout's `performedExercises`, while still strictly verifying active completed/skipped IDs.
 * - Validates `completedExerciseIds`, `skippedExerciseIds` (enforcing `skipped` status without
 *   allowing replacement by `completed`), and same-workout `plannedExerciseIds`, recognizing
 *   individual replacements via `exerciseId` or `originalExerciseId`.
 */
export function isTrustedCompleteLocalWorkoutLog(
  localLog: WorkoutLog | null | undefined,
  cloudParentRaw: Record<string, unknown>
): boolean {
  if (!localLog || isIncompleteWritingCloudLog(localLog)) {
    return false;
  }

  const cloudDateKey = typeof cloudParentRaw.dateKey === 'string' ? cloudParentRaw.dateKey : '';
  const cloudWorkoutId = normalizeWorkoutId(
    typeof cloudParentRaw.workoutId === 'string' ? cloudParentRaw.workoutId : null
  );
  const localWorkoutId = normalizeWorkoutId(localLog.workoutId);

  if (!cloudDateKey || localLog.dateKey !== cloudDateKey) return false;
  if (!cloudWorkoutId || localWorkoutId !== cloudWorkoutId) return false;

  if (localLog.status === 'rest_day' || localLog.status === 'skipped') {
    return cloudParentRaw.status === localLog.status;
  }

  if (localLog.status !== 'completed') {
    return false;
  }

  if (cloudParentRaw.status !== 'completed' && cloudParentRaw.status !== 'skipped') {
    return false;
  }

  // Confirmation mode must be well-typed and strictly agree between local and cloud parent.
  if (
    cloudParentRaw.sessionConfirmedWithoutExerciseTracking !== undefined &&
    typeof cloudParentRaw.sessionConfirmedWithoutExerciseTracking !== 'boolean'
  ) {
    return false;
  }
  if (
    localLog.sessionConfirmedWithoutExerciseTracking !== undefined &&
    typeof localLog.sessionConfirmedWithoutExerciseTracking !== 'boolean'
  ) {
    return false;
  }
  const localConfirmedWithoutTracking =
    localLog.sessionConfirmedWithoutExerciseTracking === true;
  const cloudConfirmedWithoutTracking =
    cloudParentRaw.sessionConfirmedWithoutExerciseTracking === true;
  if (localConfirmedWithoutTracking !== cloudConfirmedWithoutTracking) {
    return false;
  }

  // Determine whether cloud parent represents a whole-workout swap (`plannedWorkoutId !== workoutId`).
  let cloudPlannedWorkoutId: string | null = null;
  if (cloudParentRaw.plannedWorkoutId !== undefined) {
    if (typeof cloudParentRaw.plannedWorkoutId !== 'string') return false;
    cloudPlannedWorkoutId = normalizeWorkoutId(cloudParentRaw.plannedWorkoutId);
    if (!cloudPlannedWorkoutId) return false;
    if (localLog.plannedWorkoutId !== undefined) {
      const localPlannedWorkoutId = normalizeWorkoutId(localLog.plannedWorkoutId);
      if (!localPlannedWorkoutId || localPlannedWorkoutId !== cloudPlannedWorkoutId) {
        return false;
      }
    }
  }
  const isWholeWorkoutSwap =
    cloudPlannedWorkoutId !== null && cloudPlannedWorkoutId !== cloudWorkoutId;

  // Strictly parse and validate all cloud exercise ID lists (fail-closed on any invalid structure/item).
  const cloudCompletedIds = readCloudExerciseIds(cloudParentRaw, 'completedExerciseIds', {
    required: true,
    maxLen: MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION,
  });
  const cloudSkippedIds = readCloudExerciseIds(cloudParentRaw, 'skippedExerciseIds', {
    required: false,
    maxLen: MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION,
  });
  const cloudPlannedIds = readCloudExerciseIds(cloudParentRaw, 'plannedExerciseIds', {
    required: false,
    maxLen: isWholeWorkoutSwap
      ? MAX_CLOUD_EXERCISE_ID_LIST_LENGTH
      : MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION,
  });
  if (cloudCompletedIds === null || cloudSkippedIds === null || cloudPlannedIds === null) {
    return false;
  }

  // Contradictory cloud manifest: same exercise cannot be both completed and skipped.
  const cloudCompletedSet = new Set(cloudCompletedIds);
  for (const skippedId of cloudSkippedIds) {
    if (cloudCompletedSet.has(skippedId)) {
      return false;
    }
  }

  // Validate optional `replacedExercises` manifest if present on cloud parent.
  const cloudReplacedEntries: Array<{ originalExerciseId: string; replacementExerciseId: string }> = [];
  if (cloudParentRaw.replacedExercises !== undefined) {
    if (
      !Array.isArray(cloudParentRaw.replacedExercises) ||
      cloudParentRaw.replacedExercises.length > MAX_REPLACED_EXERCISES_PER_LOG
    ) {
      return false;
    }
    for (const rawEntry of cloudParentRaw.replacedExercises as unknown[]) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        return false;
      }
      const rec = rawEntry as Record<string, unknown>;
      if (
        !isValidTrimmedExerciseId(rec.originalExerciseId) ||
        !isValidTrimmedExerciseId(rec.replacementExerciseId)
      ) {
        return false;
      }
      cloudReplacedEntries.push({
        originalExerciseId: rec.originalExerciseId,
        replacementExerciseId: rec.replacementExerciseId,
      });
    }
  }

  // Fail-closed type guards on local tracking arrays when defined.
  if (localLog.completedExerciseIds !== undefined && !Array.isArray(localLog.completedExerciseIds)) {
    return false;
  }
  if (localLog.skippedExerciseIds !== undefined && !Array.isArray(localLog.skippedExerciseIds)) {
    return false;
  }
  if (localLog.performedExercises !== undefined && !Array.isArray(localLog.performedExercises)) {
    return false;
  }

  const localCompletedIds = localLog.completedExerciseIds ?? [];
  const localSkippedIds = localLog.skippedExerciseIds ?? [];
  const localHasTrackedIds = localCompletedIds.length > 0 || localSkippedIds.length > 0;
  const localHasPerformedRows =
    Array.isArray(localLog.performedExercises) && localLog.performedExercises.length > 0;

  const hasCloudExerciseExecutionEvidence =
    cloudCompletedIds.length > 0 ||
    cloudSkippedIds.length > 0 ||
    cloudReplacedEntries.length > 0;
  const hasSameWorkoutPlanToCover = !isWholeWorkoutSwap && cloudPlannedIds.length > 0;

  // Case A: Whole-session confirmation without per-exercise tracking is accepted without
  // `performedExercises` ONLY when NEITHER cloud NOR local carries any per-exercise data
  // (no completed/skipped/replaced/planned IDs and no local `performedExercises` rows).
  // If local has any tracked IDs or `performedExercises` rows, fall through to full structural
  // and self-consistency validation below.
  if (localConfirmedWithoutTracking && cloudConfirmedWithoutTracking) {
    if (
      !hasCloudExerciseExecutionEvidence &&
      !hasSameWorkoutPlanToCover &&
      !localHasTrackedIds &&
      !localHasPerformedRows
    ) {
      return true;
    }
  }

  const expectsPerformedExercises =
    hasCloudExerciseExecutionEvidence ||
    hasSameWorkoutPlanToCover ||
    localHasTrackedIds ||
    localHasPerformedRows ||
    cloudParentRaw.schemaVersion === 2;

  if (!expectsPerformedExercises) {
    return true;
  }

  if (
    !Array.isArray(localLog.performedExercises) ||
    localLog.performedExercises.length === 0 ||
    localLog.performedExercises.length > MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION
  ) {
    return false;
  }

  // Index valid local performedExercises by BOTH `exerciseId` and `originalExerciseId`
  // so individual replacements match reliably regardless of which ID appears in the cloud manifest.
  const localRowsById = new Map<string, PerformedExerciseRecord[]>();
  const registerRow = (key: string, row: PerformedExerciseRecord) => {
    const bucket = localRowsById.get(key);
    if (bucket) {
      bucket.push(row);
    } else {
      localRowsById.set(key, [row]);
    }
  };

  for (const row of localLog.performedExercises as unknown[]) {
    if (!isValidPerformedExerciseRecordForRecovery(row)) return false;
    registerRow(row.exerciseId, row);
    if (row.originalExerciseId) {
      registerRow(row.originalExerciseId, row);
    }
  }

  // 1. Every cloud-completed exercise must be present locally with status === 'completed'.
  for (const id of cloudCompletedIds) {
    const rows = localRowsById.get(id);
    if (!rows || !rows.some(r => r.status === 'completed')) {
      return false;
    }
  }

  // 2. Every cloud-skipped exercise must be present locally with status === 'skipped'
  //    and MUST NOT be substituted with status === 'completed'.
  for (const id of cloudSkippedIds) {
    const rows = localRowsById.get(id);
    if (
      !rows ||
      !rows.some(r => r.status === 'skipped') ||
      rows.some(r => r.status === 'completed')
    ) {
      return false;
    }
  }

  // 3. When NOT a whole-workout swap (`plannedWorkoutId === workoutId` or omitted),
  //    every planned exercise and replacement pair must be represented in `performedExercises`.
  //    When the whole workout was swapped (`customWorkoutSwap` / `customAiWorkout`),
  //    original planned IDs belong to the unperformed workout and are NOT required here.
  if (!isWholeWorkoutSwap) {
    for (const id of cloudPlannedIds) {
      const rows = localRowsById.get(id);
      if (!rows || rows.length === 0) {
        return false;
      }
    }
    for (const rep of cloudReplacedEntries) {
      if (!localRowsById.has(rep.originalExerciseId) || !localRowsById.has(rep.replacementExerciseId)) {
        return false;
      }
    }
  }

  // 4. Local self-consistency guard: ALL local completed/skipped IDs must be within bounds,
  //    valid, unique, disjoint, and backed by matching `performedExercises` rows with matching statuses.
  if (
    localCompletedIds.length > MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION ||
    localSkippedIds.length > MAX_PERFORMED_EXERCISES_PER_LOG_SUBCOLLECTION
  ) {
    return false;
  }

  const seenLocalCompleted = new Set<string>();
  for (const id of localCompletedIds) {
    if (!isValidTrimmedExerciseId(id) || seenLocalCompleted.has(id)) return false;
    seenLocalCompleted.add(id);
    const rows = localRowsById.get(id);
    if (
      !rows ||
      !rows.some(r => r.status === 'completed') ||
      rows.some(r => r.status === 'skipped')
    ) {
      return false;
    }
  }

  const seenLocalSkipped = new Set<string>();
  for (const id of localSkippedIds) {
    if (
      !isValidTrimmedExerciseId(id) ||
      seenLocalSkipped.has(id) ||
      seenLocalCompleted.has(id)
    ) {
      return false;
    }
    seenLocalSkipped.add(id);
    const rows = localRowsById.get(id);
    if (
      !rows ||
      !rows.some(r => r.status === 'skipped') ||
      rows.some(r => r.status === 'completed')
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Explicit safety gate for `saveWorkoutLogToCloud` when targeting an existing cloud parent
 * in `detailsMode === 'normalized' && detailsStatus === 'writing'`.
 */
export function canSafelyRecoverWritingWorkoutLog(
  candidateLog: WorkoutLog,
  existingParentRaw: Record<string, unknown>,
  sourceProvenance?: WorkoutLogSourceProvenance
): { allowed: boolean; reason?: string } {
  if (!isCloudWorkoutLogIncompleteWriting(existingParentRaw)) {
    return { allowed: true };
  }

  if (
    sourceProvenance === 'cloud_partial_writing' ||
    isIncompleteWritingCloudLog(candidateLog)
  ) {
    return {
      allowed: false,
      reason: 'Candidate log is a partial cloud reconstruction and cannot finalize a writing log.',
    };
  }

  if (!isTrustedCompleteLocalWorkoutLog(candidateLog, existingParentRaw)) {
    return {
      allowed: false,
      reason: 'Candidate log lacks reliable complete local exercise data required to recover a writing log.',
    };
  }

  return { allowed: true };
}

export interface IncompleteWritingCloudLogInfo {
  docId: string;
  logKey: string;
  parentRaw: Record<string, unknown>;
  /** Parent-only metadata stub marked in INCOMPLETE_WRITING_CLOUD_LOG_REGISTRY (no partial child reconstruction). */
  incompleteMarkerLog: WorkoutLog;
}

export interface HydratedWorkoutLogsResult {
  completeLogs: WorkoutLog[];
  incompleteWritingLogs: IncompleteWritingCloudLogInfo[];
  incompleteWritingLogKeys: Set<string>;
}

/**
 * Hydrates cloud WorkoutLog snapshots while strictly isolating incomplete
 * (`detailsMode === 'normalized' && detailsStatus === 'writing'`) documents:
 * - Complete normalized logs hydrate all 3 child subcollections.
 * - Legacy inline logs deserialize untouched.
 * - Incomplete `writing` logs DO NOT reconstruct a complete `WorkoutLog` from partial children
 *   and are never placed into `completeLogs`.
 */
export async function hydrateWorkoutLogSnapshotsWithAdapter(
  logSnapshots: Array<{ id: string; data: Record<string, unknown> }>,
  fetchChildrenForLog: (logId: string) => Promise<{
    performedExercises: Array<{ id: string; data: Record<string, unknown> }>;
    sets: Array<{ id: string; data: Record<string, unknown> }>;
    painEvents: Array<{ id: string; data: Record<string, unknown> }>;
  }>
): Promise<HydratedWorkoutLogsResult> {
  const completeByIdentity = new Map<
    string,
    WorkoutLogAuthoritativeCandidate & { docId: string; rawParent: Record<string, unknown> }
  >();
  const completeLegacyKeys = new Set<string>();
  const incompleteWritingLogs: IncompleteWritingCloudLogInfo[] = [];
  const rawIncompleteWritingKeys = new Set<string>();

  for (const snap of logSnapshots) {
    const raw = snap.data;
    if (isCloudWorkoutLogIncompleteWriting(raw)) {
      // Do NOT reconstruct complete performedExercises from potentially partial child docs
      const { performedExercises: _ignored, ...parentOnlyRaw } = raw;
      const stub = markIncompleteWritingCloudLog(deserializeWorkoutLogFromFirestore(parentOnlyRaw));
      const logKey = getWorkoutLogKey(stub);
      rawIncompleteWritingKeys.add(logKey);
      incompleteWritingLogs.push({
        docId: snap.id,
        logKey,
        parentRaw: raw,
        incompleteMarkerLog: stub,
      });
      continue;
    }

    let hydratedLog: WorkoutLog;
    if (raw.detailsMode === 'normalized') {
      const sub = await fetchChildrenForLog(snap.id);
      hydratedLog = reassembleWorkoutLogFromSubcollections(raw, {
        performedExercises: sub.performedExercises.map(d => d.data),
        sets: sub.sets.map(d => d.data),
        painEvents: sub.painEvents.map(d => d.data),
      });
    } else {
      hydratedLog = deserializeWorkoutLogFromFirestore(raw);
    }

    const logKey = getWorkoutLogKey(hydratedLog);
    const canonicalDocId = makeSafeLogDocId(hydratedLog);
    const candidate: WorkoutLogAuthoritativeCandidate & {
      docId: string;
      rawParent: Record<string, unknown>;
    } = {
      log: hydratedLog,
      source: snap.id === canonicalDocId ? 'canonical_cloud' : 'previous_cloud',
      isComplete: true,
      docId: snap.id,
      rawParent: raw,
    };

    completeLegacyKeys.add(logKey);
    const identity = getCanonicalWorkoutLogIdentity(hydratedLog);
    const existing = completeByIdentity.get(identity);
    if (!existing) {
      completeByIdentity.set(identity, candidate);
    } else {
      completeByIdentity.set(identity, chooseAuthoritativeWorkoutLogCandidate(existing, candidate));
    }
  }

  // Keep an incomplete legacy key only when no complete cloud log exists for that key.
  const incompleteWritingLogKeys = new Set<string>();
  for (const key of rawIncompleteWritingKeys) {
    if (!completeLegacyKeys.has(key)) {
      incompleteWritingLogKeys.add(key);
    }
  }

  return {
    completeLogs: Array.from(completeByIdentity.values()).map(v => v.log),
    incompleteWritingLogs,
    incompleteWritingLogKeys,
  };
}

export interface WritingLogRecoveryPlan {
  recoverable: Array<{ docId: string; logKey: string; log: WorkoutLog }>;
  deferred: Array<{ docId: string; logKey: string; reason: string }>;
}

/**
 * Plans safe recovery for cloud logs stuck in `detailsStatus: 'writing'`:
 * - Uses ONLY a verified complete local WorkoutLog as recovery source.
 * - Defers recovery (no writes, no diff-delete, parent remains `writing`) when no trusted local source exists.
 */
export function planWritingLogRecoveries(
  localLogs: WorkoutLog[],
  incompleteWritingLogs: IncompleteWritingCloudLogInfo[]
): WritingLogRecoveryPlan {
  const localByKey = new Map<string, WorkoutLog>();
  for (const localLog of localLogs) {
    localByKey.set(getWorkoutLogKey(localLog), localLog);
  }

  const recoverable: Array<{ docId: string; logKey: string; log: WorkoutLog }> = [];
  const deferred: Array<{ docId: string; logKey: string; reason: string }> = [];

  for (const incomplete of incompleteWritingLogs) {
    const localCandidate = localByKey.get(incomplete.logKey);
    if (!localCandidate) {
      deferred.push({
        docId: incomplete.docId,
        logKey: incomplete.logKey,
        reason: 'No complete local WorkoutLog found; recovery deferred with existing cloud data preserved.',
      });
      continue;
    }

    const check = canSafelyRecoverWritingWorkoutLog(
      localCandidate,
      incomplete.parentRaw,
      'local_authoritative'
    );
    if (check.allowed) {
      recoverable.push({
        docId: incomplete.docId,
        logKey: incomplete.logKey,
        log: localCandidate,
      });
    } else {
      deferred.push({
        docId: incomplete.docId,
        logKey: incomplete.logKey,
        reason:
          check.reason ||
          'Local WorkoutLog is incomplete; recovery deferred with existing cloud data preserved.',
      });
    }
  }

  return { recoverable, deferred };
}

export type ChildSubcollectionKind = 'performedExercises' | 'sets' | 'painEvents';

export interface ChildDocWriteOp {
  subcollection: ChildSubcollectionKind;
  docId: string;
  payload: Record<string, unknown>;
}

export interface ChildDocDeleteOp {
  subcollection: ChildSubcollectionKind;
  docId: string;
}

export interface WorkoutLogPersistenceAdapter {
  getExistingParent: () => Promise<Record<string, unknown> | null>;
  createAtomicSingleBatch: (
    parentPayload: Record<string, unknown>,
    childOps: ChildDocWriteOp[]
  ) => Promise<void>;
  createParentDoc: (parentPayload: Record<string, unknown>) => Promise<void>;
  finalizeParentComplete: () => Promise<void>;
  updateParentDoc: (parentPayload: Record<string, unknown>) => Promise<void>;
  fetchAllExistingChildren: () => Promise<{
    performedExercises: {
      docs: Array<{ id: string; data: Record<string, unknown> }>;
      complete: true;
    };
    sets: {
      docs: Array<{ id: string; data: Record<string, unknown> }>;
      complete: true;
    };
    painEvents: {
      docs: Array<{ id: string; data: Record<string, unknown> }>;
      complete: true;
    };
  }>;
  commitChildUpsertBatches: (batches: ChildDocWriteOp[][]) => Promise<void>;
  commitChildDeleteBatches: (batches: ChildDocDeleteOp[][]) => Promise<void>;
  createServerTimestamp: () => unknown;
}

export interface PersistWorkoutLogResult {
  outcome:
    | 'created_atomic'
    | 'created_two_phase'
    | 'recovered_writing_complete'
    | 'updated_complete'
    | 'deferred_missing_trusted_source'
    | 'skipped_immutable';
  upsertedChildCount: number;
  diffDeleteCount: number;
  finalizedComplete: boolean;
  reason?: string;
}

export interface PreservedMigrationTimestamps {
  createdAt?: unknown;
  updatedAt?: unknown;
  children?: {
    performedExercises?: Record<string, { createdAt?: unknown; updatedAt?: unknown }>;
    sets?: Record<string, { createdAt?: unknown; updatedAt?: unknown }>;
    painEvents?: Record<string, { createdAt?: unknown; updatedAt?: unknown }>;
  };
}

function resolveSafeMigrationCreateTimestamps(
  preserved: { createdAt?: unknown; updatedAt?: unknown } | undefined,
  createServerTimestamp: () => unknown
): { createdAt: unknown; updatedAt: unknown } {
  if (!preserved || preserved.createdAt === undefined) {
    return {
      createdAt: createServerTimestamp(),
      updatedAt: createServerTimestamp(),
    };
  }
  const createdMs = extractComparableTimestampMs(preserved.createdAt);
  const updatedMs = extractComparableTimestampMs(preserved.updatedAt);
  if (preserved.updatedAt !== undefined) {
    if (createdMs === null || updatedMs === null || createdMs <= updatedMs) {
      return {
        createdAt: preserved.createdAt,
        updatedAt: preserved.updatedAt,
      };
    }
  }
  return {
    createdAt: preserved.createdAt,
    updatedAt: createServerTimestamp(),
  };
}

/**
 * Core WorkoutLog persistence state machine shared verbatim by `saveWorkoutLogToCloud`,
 * `migratePreviousSessionWorkoutLogsWithAdapter`, and regression tests.
 */
export async function persistWorkoutLogWithAdapter(params: {
  log: WorkoutLog;
  ownerId: string;
  logId?: string;
  sourceProvenance?: WorkoutLogSourceProvenance;
  preservedTimestamps?: PreservedMigrationTimestamps;
  adapter: WorkoutLogPersistenceAdapter;
}): Promise<PersistWorkoutLogResult> {
  const { log, ownerId, sourceProvenance, preservedTimestamps, adapter } = params;
  const logId = params.logId || makeSafeLogDocId(log);
  const bundle = buildNormalizedWorkoutLogBundle(log, ownerId, logId);
  const existingData = await adapter.getExistingParent();

  if (!existingData) {
    // Reject creating a new cloud log directly from a partial cloud marker
    if (sourceProvenance === 'cloud_partial_writing' || isIncompleteWritingCloudLog(log)) {
      return {
        outcome: 'deferred_missing_trusted_source',
        upsertedChildCount: 0,
        diffDeleteCount: 0,
        finalizedComplete: false,
        reason: 'Refusing to persist a partial cloud reconstruction as a new WorkoutLog.',
      };
    }

    const parentTs = resolveSafeMigrationCreateTimestamps(
      preservedTimestamps,
      adapter.createServerTimestamp
    );

    const buildAllChildCreates = (): ChildDocWriteOp[] => [
      ...bundle.performedExercises.map(
        (item): ChildDocWriteOp => {
          const ts = resolveSafeMigrationCreateTimestamps(
            preservedTimestamps?.children?.performedExercises?.[item.docId],
            adapter.createServerTimestamp
          );
          return {
            subcollection: 'performedExercises',
            docId: item.docId,
            payload: {
              ...item.data,
              createdAt: ts.createdAt,
              updatedAt: ts.updatedAt,
            },
          };
        }
      ),
      ...bundle.sets.map(
        (item): ChildDocWriteOp => {
          const ts = resolveSafeMigrationCreateTimestamps(
            preservedTimestamps?.children?.sets?.[item.docId],
            adapter.createServerTimestamp
          );
          return {
            subcollection: 'sets',
            docId: item.docId,
            payload: {
              ...item.data,
              createdAt: ts.createdAt,
              updatedAt: ts.updatedAt,
            },
          };
        }
      ),
      ...bundle.painEvents.map(
        (item): ChildDocWriteOp => {
          const ts = resolveSafeMigrationCreateTimestamps(
            preservedTimestamps?.children?.painEvents?.[item.docId],
            adapter.createServerTimestamp
          );
          return {
            subcollection: 'painEvents',
            docId: item.docId,
            payload: {
              ...item.data,
              createdAt: ts.createdAt,
              updatedAt: ts.updatedAt,
            },
          };
        }
      ),
    ];

    if (bundle.totalChildCount <= 499) {
      const childCreates = buildAllChildCreates();
      await adapter.createAtomicSingleBatch(
        {
          ...bundle.parentDoc,
          detailsMode: 'normalized',
          detailsStatus: 'complete',
          createdAt: parentTs.createdAt,
          updatedAt: parentTs.updatedAt,
        },
        childCreates
      );
      return {
        outcome: 'created_atomic',
        upsertedChildCount: childCreates.length,
        diffDeleteCount: 0,
        finalizedComplete: true,
      };
    }

    // Two-phase write for large logs (> 499 children): 'writing' -> chunked child batches -> 'complete'
    await adapter.createParentDoc({
      ...bundle.parentDoc,
      detailsMode: 'normalized',
      detailsStatus: 'writing',
      createdAt: parentTs.createdAt,
      updatedAt: adapter.createServerTimestamp(),
    });

    const childCreates = buildAllChildCreates();
    await adapter.commitChildUpsertBatches(chunkItems(childCreates, MAX_FIRESTORE_BATCH_OPS));
    await adapter.finalizeParentComplete();

    return {
      outcome: 'created_two_phase',
      upsertedChildCount: childCreates.length,
      diffDeleteCount: 0,
      finalizedComplete: true,
    };
  }

  // Existing parent log found
  const isExistingWriting = isCloudWorkoutLogIncompleteWriting(existingData);

  // Explicit Phase 5.1.3.1 Guard: never finalize or diff-delete an existing `writing` log
  // unless given a verified complete WorkoutLog.
  if (isExistingWriting) {
    const recoveryCheck = canSafelyRecoverWritingWorkoutLog(
      log,
      existingData,
      sourceProvenance
    );
    if (!recoveryCheck.allowed) {
      return {
        outcome: 'deferred_missing_trusted_source',
        upsertedChildCount: 0,
        diffDeleteCount: 0,
        finalizedComplete: false,
        reason: recoveryCheck.reason,
      };
    }
  }

  // Pillar 6: Terminal state locking ('rest_day' immutable; 'skipped' -> 'completed' or 'completed' -> 'completed')
  const canUpgradeSkipped =
    existingData.status === 'skipped' && bundle.parentDoc.status === 'completed';
  const canUpdateCompleted =
    existingData.status === 'completed' && bundle.parentDoc.status === 'completed';

  if (!canUpgradeSkipped && !canUpdateCompleted) {
    return {
      outcome: 'skipped_immutable',
      upsertedChildCount: 0,
      diffDeleteCount: 0,
      finalizedComplete: false,
    };
  }

  // Step 1: Exhaustive cursor-paginated read of ALL 3 existing child subcollections
  const existingChildren = await adapter.fetchAllExistingChildren();
  const existingPeMap = new Map(existingChildren.performedExercises.docs.map(d => [d.id, d.data]));
  const existingSetMap = new Map(existingChildren.sets.docs.map(d => [d.id, d.data]));
  const existingPainMap = new Map(existingChildren.painEvents.docs.map(d => [d.id, d.data]));

  // Step 2: Write-first upsert of ALL desired child documents
  const childUpserts: ChildDocWriteOp[] = [
    ...bundle.performedExercises.map(
      (item): ChildDocWriteOp => {
        const prev = existingPeMap.get(item.docId);
        return {
          subcollection: 'performedExercises',
          docId: item.docId,
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? adapter.createServerTimestamp(),
            updatedAt: adapter.createServerTimestamp(),
          },
        };
      }
    ),
    ...bundle.sets.map(
      (item): ChildDocWriteOp => {
        const prev = existingSetMap.get(item.docId);
        return {
          subcollection: 'sets',
          docId: item.docId,
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? adapter.createServerTimestamp(),
            updatedAt: adapter.createServerTimestamp(),
          },
        };
      }
    ),
    ...bundle.painEvents.map(
      (item): ChildDocWriteOp => {
        const prev = existingPainMap.get(item.docId);
        return {
          subcollection: 'painEvents',
          docId: item.docId,
          payload: {
            ...item.data,
            createdAt: prev?.createdAt ?? adapter.createServerTimestamp(),
            updatedAt: adapter.createServerTimestamp(),
          },
        };
      }
    ),
  ];
  await adapter.commitChildUpsertBatches(chunkItems(childUpserts, MAX_FIRESTORE_BATCH_OPS));

  // Step 3: Safe diff-delete ONLY after complete read and write-first upserts succeed
  const deletePeIds = computeSafeDiffDeleteIds(
    existingChildren.performedExercises.docs.map(d => d.id),
    new Set(bundle.performedExercises.map(p => p.docId)),
    existingChildren.performedExercises.complete,
    'performedExercises'
  );
  const deleteSetIds = computeSafeDiffDeleteIds(
    existingChildren.sets.docs.map(d => d.id),
    new Set(bundle.sets.map(s => s.docId)),
    existingChildren.sets.complete,
    'sets'
  );
  const deletePainIds = computeSafeDiffDeleteIds(
    existingChildren.painEvents.docs.map(d => d.id),
    new Set(bundle.painEvents.map(p => p.docId)),
    existingChildren.painEvents.complete,
    'painEvents'
  );

  const childDeletes: ChildDocDeleteOp[] = [
    ...deletePainIds.map((docId): ChildDocDeleteOp => ({ subcollection: 'painEvents', docId })),
    ...deleteSetIds.map((docId): ChildDocDeleteOp => ({ subcollection: 'sets', docId })),
    ...deletePeIds.map((docId): ChildDocDeleteOp => ({ subcollection: 'performedExercises', docId })),
  ];
  if (childDeletes.length > 0) {
    await adapter.commitChildDeleteBatches(chunkItems(childDeletes, MAX_FIRESTORE_BATCH_OPS));
  }

  // Step 4: Finalize/update parent document LAST (marks `detailsStatus: 'complete'` only after all children succeeded)
  if (canUpgradeSkipped) {
    const { ownerId: _o, dateKey: _d, ...updatableFields } = bundle.parentDoc;
    const preservedExistingHistoricalSessionId =
      !updatableFields.sessionId &&
      parseHistoricalWorkoutSessionId(existingData.sessionId) &&
      existingData.sessionId === log.sessionId
        ? existingData.sessionId
        : undefined;
    await adapter.updateParentDoc({
      ...updatableFields,
      ...(preservedExistingHistoricalSessionId
        ? { sessionId: preservedExistingHistoricalSessionId }
        : {}),
      ownerId: existingData.ownerId,
      dateKey: existingData.dateKey,
      detailsMode: 'normalized',
      detailsStatus: 'complete',
      createdAt: existingData.createdAt,
      updatedAt: adapter.createServerTimestamp(),
    });
  } else {
    const nextParent: Record<string, unknown> = {
      ...existingData,
      durationMinutes: bundle.parentDoc.durationMinutes,
      userNotes: bundle.parentDoc.userNotes,
      completedExerciseIds: bundle.parentDoc.completedExerciseIds,
      detailsMode: 'normalized',
      detailsStatus: 'complete',
      updatedAt: adapter.createServerTimestamp(),
    };
    delete nextParent.performedExercises;
    if (bundle.parentDoc.painRating !== undefined) {
      nextParent.painRating = bundle.parentDoc.painRating;
    } else {
      delete nextParent.painRating;
    }
    if (bundle.parentDoc.difficultyFeedback !== undefined) {
      nextParent.difficultyFeedback = bundle.parentDoc.difficultyFeedback;
    } else {
      delete nextParent.difficultyFeedback;
    }
    if (bundle.parentDoc.challengeRepsCompleted !== undefined) {
      nextParent.challengeRepsCompleted = bundle.parentDoc.challengeRepsCompleted;
    }
    if (bundle.parentDoc.modeUsed !== undefined) {
      nextParent.modeUsed = bundle.parentDoc.modeUsed;
    }
    if (bundle.parentDoc.rpe !== undefined) {
      nextParent.rpe = bundle.parentDoc.rpe;
    }
    if (bundle.parentDoc.metrics !== undefined) {
      nextParent.metrics = bundle.parentDoc.metrics;
    }
    if (bundle.parentDoc.skippedExerciseIds !== undefined) {
      nextParent.skippedExerciseIds = bundle.parentDoc.skippedExerciseIds;
    }
    if (bundle.parentDoc.title !== undefined) {
      nextParent.title = bundle.parentDoc.title;
    }
    if (bundle.parentDoc.schemaVersion !== undefined) {
      nextParent.schemaVersion = bundle.parentDoc.schemaVersion;
    }
    if (bundle.parentDoc.plannedWorkoutId !== undefined) {
      nextParent.plannedWorkoutId = bundle.parentDoc.plannedWorkoutId;
    }
    if (bundle.parentDoc.plannedTitle !== undefined) {
      nextParent.plannedTitle = bundle.parentDoc.plannedTitle;
    }
    if (bundle.parentDoc.plannedType !== undefined) {
      nextParent.plannedType = bundle.parentDoc.plannedType;
    }
    if (bundle.parentDoc.plannedExerciseIds !== undefined) {
      nextParent.plannedExerciseIds = bundle.parentDoc.plannedExerciseIds;
    }
    if (bundle.parentDoc.replacedExercises !== undefined) {
      nextParent.replacedExercises = bundle.parentDoc.replacedExercises;
    }
    if (bundle.parentDoc.sessionConfirmedWithoutExerciseTracking !== undefined) {
      nextParent.sessionConfirmedWithoutExerciseTracking =
        bundle.parentDoc.sessionConfirmedWithoutExerciseTracking;
    }
    await adapter.updateParentDoc(nextParent);
  }

  return {
    outcome: isExistingWriting ? 'recovered_writing_complete' : 'updated_complete',
    upsertedChildCount: childUpserts.length,
    diffDeleteCount: childDeletes.length,
    finalizedComplete: true,
  };
}

// ============================================================================
// Benchmark 2.0 – Safe Previous-Format sessionId DocId Migration & Deletion
// ============================================================================

export type SessionDocIdMigrationStatus =
  | 'migrated_created'
  | 'migrated_recovered_writing'
  | 'migrated_merged_into_canonical'
  | 'deduplicated_kept_canonical'
  | 'preserved_historical_extended'
  | 'deferred_incomplete_source'
  | 'deferred_incomplete_target'
  | 'deferred_ambiguous_source'
  | 'deferred_conflict'
  | 'failed';

export interface SessionDocIdMigrationEntry {
  sessionId: string;
  oldDocId: string;
  canonicalDocId: string | null;
  status: SessionDocIdMigrationStatus;
  deletedOldDoc: boolean;
  reason?: string;
}

export interface SessionDocIdMigrationReport {
  migratedCount: number;
  deduplicatedCount: number;
  deferredCount: number;
  preservedHistoricalExtendedCount: number;
  failedCount: number;
  entries: SessionDocIdMigrationEntry[];
  /** Updated cloud snapshots reflecting completed migrations and deletions. */
  finalLogSnapshots: Array<{ id: string; data: Record<string, unknown> }>;
}

export interface WorkoutLogChildCollectionsSnapshot {
  performedExercises: {
    docs: Array<{ id: string; data: Record<string, unknown> }>;
    complete: true;
  };
  sets: {
    docs: Array<{ id: string; data: Record<string, unknown> }>;
    complete: true;
  };
  painEvents: {
    docs: Array<{ id: string; data: Record<string, unknown> }>;
    complete: true;
  };
}

export interface WorkoutLogMigrationAdapter {
  getParentDoc: (docId: string) => Promise<Record<string, unknown> | null>;
  fetchAllChildren: (docId: string) => Promise<WorkoutLogChildCollectionsSnapshot>;
  persistToDocId: (params: {
    log: WorkoutLog;
    logId: string;
    sourceProvenance?: WorkoutLogSourceProvenance;
    preservedTimestamps?: PreservedMigrationTimestamps;
  }) => Promise<PersistWorkoutLogResult>;
  deleteDocAndChildren: (docId: string) => Promise<{ deletedChildCount: number; deletedParent: boolean }>;
}

function deepSemanticEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepSemanticEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter(k => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter(k => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepSemanticEqual(objA[key], objB[key])) return false;
  }
  return true;
}

const SEMANTIC_PARENT_VERIFICATION_KEYS = [
  'ownerId',
  'sessionId',
  'dateKey',
  'workoutId',
  'title',
  'type',
  'status',
  'completedAt',
  'durationMinutes',
  'userNotes',
  'detailsMode',
  'detailsStatus',
  'schemaVersion',
  'painRating',
  'difficultyFeedback',
  'rpe',
  'challengeRepsCompleted',
  'modeUsed',
  'sessionConfirmedWithoutExerciseTracking',
  'completedExerciseIds',
  'skippedExerciseIds',
  'plannedWorkoutId',
  'plannedTitle',
  'plannedType',
  'plannedExerciseIds',
  'replacedExercises',
  'metrics',
] as const;

function verifyChildCollectionSemantically(params: {
  label: 'performedExercises' | 'sets' | 'painEvents';
  canonicalDocId: string;
  ownerId: string;
  actualDocs: Array<{ id: string; data: Record<string, unknown> }>;
  expectedDocs: Array<{ docId: string; data: object }>;
}): string | null {
  const { label, canonicalDocId, ownerId, actualDocs, expectedDocs } = params;
  if (actualDocs.length !== expectedDocs.length) {
    return `Child collection "${label}" count mismatch (${actualDocs.length}/${expectedDocs.length}).`;
  }

  const actualById = new Map<string, Record<string, unknown>>();
  for (const d of actualDocs) {
    actualById.set(d.id, d.data);
  }

  for (const expected of expectedDocs) {
    const actual = actualById.get(expected.docId);
    if (!actual) {
      return `Missing expected "${label}" child doc "${expected.docId}".`;
    }
    if (actual.logId !== canonicalDocId) {
      return `Child document "${label}/${expected.docId}" has wrong logId "${String(actual.logId)}" (expected "${canonicalDocId}").`;
    }
    if (actual.ownerId !== ownerId) {
      return `Child document "${label}/${expected.docId}" has wrong ownerId.`;
    }
    const expectedData = expected.data as Record<string, unknown>;
    const allKeys = new Set([
      ...Object.keys(expectedData),
      ...Object.keys(actual),
    ]);
    for (const key of allKeys) {
      if (key === 'createdAt' || key === 'updatedAt') continue;
      const expVal = expectedData[key];
      const actVal = actual[key];
      if (expVal === undefined && actVal === undefined) continue;
      if (!deepSemanticEqual(actVal, expVal)) {
        return `Child document "${label}/${expected.docId}" semantic mismatch on field "${key}".`;
      }
    }
  }

  return null;
}

async function verifyCanonicalDocComplete(params: {
  canonicalDocId: string;
  expectedSessionId: string;
  expectedLog: WorkoutLog;
  ownerId: string;
  adapter: WorkoutLogMigrationAdapter;
}): Promise<{ verified: boolean; parentData: Record<string, unknown> | null; reason?: string }> {
  const { canonicalDocId, expectedSessionId, expectedLog, ownerId, adapter } = params;
  const parentData = await adapter.getParentDoc(canonicalDocId);
  if (!parentData) {
    return {
      verified: false,
      parentData: null,
      reason: 'Canonical target document does not exist after write.',
    };
  }
  if (parentData.sessionId !== expectedSessionId) {
    return {
      verified: false,
      parentData,
      reason: 'Canonical target document sessionId mismatch.',
    };
  }
  if (parentData.detailsMode !== 'normalized' || parentData.detailsStatus !== 'complete') {
    return {
      verified: false,
      parentData,
      reason: `Canonical target document is not complete (detailsMode=${String(parentData.detailsMode)}, detailsStatus=${String(parentData.detailsStatus)}).`,
    };
  }

  const expectedBundle = buildNormalizedWorkoutLogBundle(expectedLog, ownerId, canonicalDocId);
  const expectedParent: Record<string, unknown> = {
    ...expectedBundle.parentDoc,
    detailsMode: 'normalized',
    detailsStatus: 'complete',
  };

  for (const key of SEMANTIC_PARENT_VERIFICATION_KEYS) {
    const expVal = expectedParent[key];
    const actVal = parentData[key];
    if (expVal === undefined && actVal === undefined) continue;
    if (!deepSemanticEqual(actVal, expVal)) {
      return {
        verified: false,
        parentData,
        reason: `Canonical target parent semantic mismatch on field "${key}".`,
      };
    }
  }

  const children = await adapter.fetchAllChildren(canonicalDocId);
  const peErr = verifyChildCollectionSemantically({
    label: 'performedExercises',
    canonicalDocId,
    ownerId,
    actualDocs: children.performedExercises.docs,
    expectedDocs: expectedBundle.performedExercises,
  });
  if (peErr) {
    return { verified: false, parentData, reason: peErr };
  }

  const setsErr = verifyChildCollectionSemantically({
    label: 'sets',
    canonicalDocId,
    ownerId,
    actualDocs: children.sets.docs,
    expectedDocs: expectedBundle.sets,
  });
  if (setsErr) {
    return { verified: false, parentData, reason: setsErr };
  }

  const painErr = verifyChildCollectionSemantically({
    label: 'painEvents',
    canonicalDocId,
    ownerId,
    actualDocs: children.painEvents.docs,
    expectedDocs: expectedBundle.painEvents,
  });
  if (painErr) {
    return { verified: false, parentData, reason: painErr };
  }

  return { verified: true, parentData };
}

function buildPreservedTimestampsFromOldDoc(
  oldParentRaw: Record<string, unknown>,
  oldChildren: WorkoutLogChildCollectionsSnapshot | null,
  preserveUpdatedAt: boolean
): PreservedMigrationTimestamps {
  const clampPreservedPair = (
    rawCreated: unknown,
    rawUpdated: unknown
  ): { createdAt?: unknown; updatedAt?: unknown } => {
    if (rawCreated === undefined) return {};
    if (!preserveUpdatedAt || rawUpdated === undefined) {
      return { createdAt: rawCreated };
    }
    const createdMs = extractComparableTimestampMs(rawCreated);
    const updatedMs = extractComparableTimestampMs(rawUpdated);
    if (createdMs !== null && updatedMs !== null && updatedMs < createdMs) {
      return { createdAt: rawCreated, updatedAt: rawCreated };
    }
    return { createdAt: rawCreated, updatedAt: rawUpdated };
  };

  const buildChildMap = (
    docs: Array<{ id: string; data: Record<string, unknown> }> | undefined
  ): Record<string, { createdAt?: unknown; updatedAt?: unknown }> | undefined => {
    if (!docs || docs.length === 0) return undefined;
    const out: Record<string, { createdAt?: unknown; updatedAt?: unknown }> = {};
    for (const d of docs) {
      const pair = clampPreservedPair(d.data.createdAt, d.data.updatedAt);
      if (pair.createdAt !== undefined) {
        out[d.id] = pair;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const parentPair = clampPreservedPair(oldParentRaw.createdAt, oldParentRaw.updatedAt);

  return {
    ...parentPair,
    ...(oldChildren
      ? {
          children: {
            performedExercises: buildChildMap(oldChildren.performedExercises.docs),
            sets: buildChildMap(oldChildren.sets.docs),
            painEvents: buildChildMap(oldChildren.painEvents.docs),
          },
        }
      : {}),
  };
}

/**
 * Safely, idempotently, and resumably migrates previous-format Firestore WorkoutLog documents
 * (`${dateKey}__${cleanWorkout}__${sessionId}`) to the canonical injective format
 * (`${dateKey}__sid__${sessionId}`).
 *
 * Guarantees:
 * - Legacy logs without `sessionId` are NEVER touched.
 * - Historical extended `sessionId`s (65..128 chars) are explicitly preserved without truncation or deletion.
 * - Old documents are NEVER deleted unless the canonical document is independently verified
 *   `detailsMode === 'normalized' && detailsStatus === 'complete'` with all child subcollections intact.
 * - Existing newer or more complete canonical documents are NEVER overwritten by older records.
 * - Interrupted migrations (e.g. canonical doc in `detailsStatus: 'writing'`, or both docs complete)
 *   resume cleanly on the next sync without duplicating sessions or losing data.
 */
export async function migratePreviousSessionWorkoutLogsWithAdapter(params: {
  ownerId: string;
  allLogSnapshots: Array<{ id: string; data: Record<string, unknown> }>;
  localLogs: WorkoutLog[];
  adapter: WorkoutLogMigrationAdapter;
}): Promise<SessionDocIdMigrationReport> {
  const { ownerId, allLogSnapshots, localLogs, adapter } = params;

  const finalSnapMap = new Map<string, { id: string; data: Record<string, unknown> }>();
  for (const snap of allLogSnapshots) {
    finalSnapMap.set(snap.id, snap);
  }

  const localBySessionKey = new Map<string, WorkoutLog>();
  for (const localLog of localLogs) {
    if (isIncompleteWritingCloudLog(localLog)) continue;
    const resolved = resolveAnyStoredWorkoutSessionId(localLog.sessionId);
    if (!resolved) continue;
    const dateKey = typeof localLog.dateKey === 'string' ? localLog.dateKey.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;
    const compositeKey = `${dateKey}::${resolved.sessionId}`;
    const prev = localBySessionKey.get(compositeKey);
    if (!prev) {
      localBySessionKey.set(compositeKey, localLog);
    } else {
      const winner = chooseAuthoritativeWorkoutLogCandidate(
        { log: prev, source: 'local', isComplete: true },
        { log: localLog, source: 'local', isComplete: true }
      );
      localBySessionKey.set(compositeKey, winner.log);
    }
  }

  const entries: SessionDocIdMigrationEntry[] = [];
  let migratedCount = 0;
  let deduplicatedCount = 0;
  let deferredCount = 0;
  let preservedHistoricalExtendedCount = 0;
  let failedCount = 0;

  interface GroupedSessionSnaps {
    sessionId: string;
    dateKey: string;
    compositeKey: string;
    canonicalDocId: string;
    canonicalSnap: { id: string; data: Record<string, unknown> } | null;
    oldSnaps: Array<{ id: string; data: Record<string, unknown> }>;
  }

  const groupsBySessionKey = new Map<string, GroupedSessionSnaps>();

  for (const snap of allLogSnapshots) {
    const rawSessionId = snap.data.sessionId;
    if (rawSessionId === undefined || rawSessionId === null) {
      // True legacy log without sessionId -> untouched
      continue;
    }

    const resolved = resolveAnyStoredWorkoutSessionId(rawSessionId);
    if (!resolved) {
      // Invalid/corrupt sessionId -> leave untouched
      continue;
    }

    if (resolved.format === 'historical_extended') {
      preservedHistoricalExtendedCount += 1;
      entries.push({
        sessionId: resolved.sessionId,
        oldDocId: snap.id,
        canonicalDocId: null,
        status: 'preserved_historical_extended',
        deletedOldDoc: false,
        reason:
          'Historical 65..128 sessionId preserved at original docId without truncation or identity fabrication.',
      });
      continue;
    }

    const dateKey = typeof snap.data.dateKey === 'string' ? snap.data.dateKey : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
      continue;
    }

    const canonicalDocId = `${dateKey}__sid__${resolved.sessionId}`;
    const classification = classifySessionLogDocId(snap.id, {
      dateKey,
      workoutId: String(snap.data.workoutId || ''),
      sessionId: resolved.sessionId,
    });

    if (classification === 'ambiguous') {
      deferredCount += 1;
      entries.push({
        sessionId: resolved.sessionId,
        oldDocId: snap.id,
        canonicalDocId,
        status: 'deferred_ambiguous_source',
        deletedOldDoc: false,
        reason: `Document ID "${snap.id}" matches neither canonical "${canonicalDocId}" nor exact previous format; preserved untouched without guessing.`,
      });
      continue;
    }

    const compositeKey = `${dateKey}::${resolved.sessionId}`;
    let group = groupsBySessionKey.get(compositeKey);
    if (!group) {
      group = {
        sessionId: resolved.sessionId,
        dateKey,
        compositeKey,
        canonicalDocId,
        canonicalSnap: null,
        oldSnaps: [],
      };
      groupsBySessionKey.set(compositeKey, group);
    }

    if (classification === 'canonical') {
      group.canonicalSnap = snap;
    } else if (classification === 'previous_format') {
      group.oldSnaps.push(snap);
    }
  }

  for (const group of groupsBySessionKey.values()) {
    if (group.oldSnaps.length === 0) {
      // Already canonical only -> idempotent no-op
      continue;
    }

    const { sessionId, compositeKey, canonicalDocId, oldSnaps } = group;

    try {
      // Re-read canonical parent directly to avoid acting on stale list state
      const liveCanonicalParent =
        (await adapter.getParentDoc(canonicalDocId)) ?? group.canonicalSnap?.data ?? null;

      let canonicalCandidate: (WorkoutLogAuthoritativeCandidate & {
        docId: string;
        rawParent: Record<string, unknown>;
      }) | null = null;
      const canonicalExists = liveCanonicalParent !== null;
      const canonicalIsWriting =
        liveCanonicalParent !== null && isCloudWorkoutLogIncompleteWriting(liveCanonicalParent);

      if (liveCanonicalParent && !canonicalIsWriting) {
        let canonicalLog: WorkoutLog;
        if (liveCanonicalParent.detailsMode === 'normalized') {
          const sub = await adapter.fetchAllChildren(canonicalDocId);
          canonicalLog = reassembleWorkoutLogFromSubcollections(liveCanonicalParent, {
            performedExercises: sub.performedExercises.docs.map(d => d.data),
            sets: sub.sets.docs.map(d => d.data),
            painEvents: sub.painEvents.docs.map(d => d.data),
          });
        } else {
          canonicalLog = deserializeWorkoutLogFromFirestore(liveCanonicalParent);
        }
        canonicalCandidate = {
          log: canonicalLog,
          source: 'canonical_cloud',
          isComplete: true,
          docId: canonicalDocId,
          rawParent: liveCanonicalParent,
        };
      }

      // Hydrate all complete old-format docs (never reconstruct partial children of `writing` old docs)
      interface HydratedOldCandidate extends WorkoutLogAuthoritativeCandidate {
        docId: string;
        rawParent: Record<string, unknown>;
        children: WorkoutLogChildCollectionsSnapshot | null;
      }

      const completeOldCandidates: HydratedOldCandidate[] = [];
      const incompleteOldSnaps: Array<{ id: string; data: Record<string, unknown> }> = [];

      for (const oldSnap of oldSnaps) {
        if (isCloudWorkoutLogIncompleteWriting(oldSnap.data)) {
          incompleteOldSnaps.push(oldSnap);
          continue;
        }
        if (oldSnap.data.detailsMode === 'normalized') {
          const sub = await adapter.fetchAllChildren(oldSnap.id);
          const log = reassembleWorkoutLogFromSubcollections(oldSnap.data, {
            performedExercises: sub.performedExercises.docs.map(d => d.data),
            sets: sub.sets.docs.map(d => d.data),
            painEvents: sub.painEvents.docs.map(d => d.data),
          });
          completeOldCandidates.push({
            log,
            source: 'previous_cloud',
            isComplete: true,
            docId: oldSnap.id,
            rawParent: oldSnap.data,
            children: sub,
          });
        } else {
          const log = deserializeWorkoutLogFromFirestore(oldSnap.data);
          completeOldCandidates.push({
            log,
            source: 'previous_cloud',
            isComplete: true,
            docId: oldSnap.id,
            rawParent: oldSnap.data,
            children: null,
          });
        }
      }

      let bestOldCandidate: HydratedOldCandidate | null = null;
      for (const c of completeOldCandidates) {
        bestOldCandidate = bestOldCandidate
          ? chooseAuthoritativeWorkoutLogCandidate(bestOldCandidate, c)
          : c;
      }

      const localLog = localBySessionKey.get(compositeKey) ?? null;
      const localCandidate: WorkoutLogAuthoritativeCandidate | null = localLog
        ? { log: localLog, source: 'local', isComplete: true }
        : null;

      // Subcase A: No complete canonical doc AND no complete old doc
      if (!canonicalCandidate && !bestOldCandidate) {
        // Can only recover if a trusted complete local log safely covers the incomplete old/target parent(s)
        const referenceWritingParent = liveCanonicalParent ?? incompleteOldSnaps[0]?.data ?? null;
        const canRecoverFromLocal =
          localCandidate !== null &&
          referenceWritingParent !== null &&
          canSafelyRecoverWritingWorkoutLog(
            localCandidate.log,
            referenceWritingParent,
            'local_authoritative'
          ).allowed;

        if (!canRecoverFromLocal || !localCandidate) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_source',
              deletedOldDoc: false,
              reason:
                'Old document is incomplete (detailsStatus: writing) and no trusted complete source exists; preserved untouched.',
            });
          }
          continue;
        }

        const preservedTs = buildPreservedTimestampsFromOldDoc(
          incompleteOldSnaps[0]?.data || {},
          null,
          false
        );
        const persistRes = await adapter.persistToDocId({
          log: localCandidate.log,
          logId: canonicalDocId,
          sourceProvenance: 'local_authoritative',
          preservedTimestamps: preservedTs,
        });

        if (!persistRes.finalizedComplete) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_target',
              deletedOldDoc: false,
              reason: persistRes.reason || 'Canonical document did not finalize complete.',
            });
          }
          continue;
        }

        const verification = await verifyCanonicalDocComplete({
          canonicalDocId,
          expectedSessionId: sessionId,
          expectedLog: localCandidate.log,
          ownerId,
          adapter,
        });

        if (!verification.verified || !verification.parentData) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_target',
              deletedOldDoc: false,
              reason: verification.reason,
            });
          }
          continue;
        }

        finalSnapMap.set(canonicalDocId, { id: canonicalDocId, data: verification.parentData });
        for (const oldSnap of oldSnaps) {
          await adapter.deleteDocAndChildren(oldSnap.id);
          finalSnapMap.delete(oldSnap.id);
          migratedCount += 1;
          entries.push({
            sessionId,
            oldDocId: oldSnap.id,
            canonicalDocId,
            status: canonicalIsWriting ? 'migrated_recovered_writing' : 'migrated_created',
            deletedOldDoc: true,
          });
        }
        continue;
      }

      // Subcase B: Canonical doc does NOT exist yet (clean migration from complete old doc, factoring in newer local log)
      if (!canonicalExists && bestOldCandidate) {
        let authoritativeLog = bestOldCandidate.log;
        let sourceProvenance: WorkoutLogSourceProvenance = 'cloud_complete';
        let preserveOldUpdatedAt = true;

        if (localCandidate) {
          const winner = chooseAuthoritativeWorkoutLogCandidate(bestOldCandidate, localCandidate);
          if (winner.source === 'local') {
            authoritativeLog = localCandidate.log;
            sourceProvenance = 'local_authoritative';
            preserveOldUpdatedAt = false;
          }
        }

        const preservedTs = buildPreservedTimestampsFromOldDoc(
          bestOldCandidate.rawParent,
          preserveOldUpdatedAt ? bestOldCandidate.children : null,
          preserveOldUpdatedAt
        );

        const persistRes = await adapter.persistToDocId({
          log: authoritativeLog,
          logId: canonicalDocId,
          sourceProvenance,
          preservedTimestamps: preservedTs,
        });

        if (!persistRes.finalizedComplete) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_target',
              deletedOldDoc: false,
              reason: persistRes.reason || 'Migration write did not finalize complete.',
            });
          }
          continue;
        }

        const verification = await verifyCanonicalDocComplete({
          canonicalDocId,
          expectedSessionId: sessionId,
          expectedLog: authoritativeLog,
          ownerId,
          adapter,
        });

        if (!verification.verified || !verification.parentData) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_target',
              deletedOldDoc: false,
              reason: verification.reason,
            });
          }
          continue;
        }

        finalSnapMap.set(canonicalDocId, { id: canonicalDocId, data: verification.parentData });
        for (const oldSnap of oldSnaps) {
          await adapter.deleteDocAndChildren(oldSnap.id);
          finalSnapMap.delete(oldSnap.id);
          migratedCount += 1;
          entries.push({
            sessionId,
            oldDocId: oldSnap.id,
            canonicalDocId,
            status: 'migrated_created',
            deletedOldDoc: true,
          });
        }
        continue;
      }

      // Subcase C: Canonical doc exists in `detailsStatus: 'writing'` (interrupted migration!)
      if (canonicalExists && canonicalIsWriting && liveCanonicalParent && bestOldCandidate) {
        const writingConflictsWithSource =
          liveCanonicalParent.dateKey !== bestOldCandidate.log.dateKey ||
          liveCanonicalParent.workoutId !== bestOldCandidate.log.workoutId ||
          liveCanonicalParent.type !== bestOldCandidate.log.type;

        if (writingConflictsWithSource) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_conflict',
              deletedOldDoc: false,
              reason:
                'Existing incomplete canonical document conflicts with previous-format source identity (dateKey/workoutId/type); preserved untouched.',
            });
          }
          continue;
        }

        let authoritativeCandidate: WorkoutLogAuthoritativeCandidate = bestOldCandidate;
        let sourceProvenance: WorkoutLogSourceProvenance = 'cloud_complete';

        if (localCandidate) {
          const winner = chooseAuthoritativeWorkoutLogCandidate(bestOldCandidate, localCandidate);
          if (winner.source === 'local') {
            authoritativeCandidate = localCandidate;
            sourceProvenance = 'local_authoritative';
          }
        }

        const logForWritingRecovery: WorkoutLog =
          typeof liveCanonicalParent.completedAt === 'string' &&
          liveCanonicalParent.completedAt.length > 0 &&
          liveCanonicalParent.status === 'completed'
            ? {
                ...authoritativeCandidate.log,
                completedAt: liveCanonicalParent.completedAt,
              }
            : authoritativeCandidate.log;

        // Never delete old doc if canonical `writing` doc cannot be safely recovered & verified complete
        const persistRes = await adapter.persistToDocId({
          log: logForWritingRecovery,
          logId: canonicalDocId,
          sourceProvenance,
        });

        if (!persistRes.finalizedComplete) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_target',
              deletedOldDoc: false,
              reason:
                persistRes.reason ||
                'Canonical target document remained incomplete (detailsStatus: writing); old document preserved.',
            });
          }
          continue;
        }

        const verification = await verifyCanonicalDocComplete({
          canonicalDocId,
          expectedSessionId: sessionId,
          expectedLog: logForWritingRecovery,
          ownerId,
          adapter,
        });

        if (!verification.verified || !verification.parentData) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_target',
              deletedOldDoc: false,
              reason: verification.reason,
            });
          }
          continue;
        }

        finalSnapMap.set(canonicalDocId, { id: canonicalDocId, data: verification.parentData });
        for (const oldSnap of oldSnaps) {
          await adapter.deleteDocAndChildren(oldSnap.id);
          finalSnapMap.delete(oldSnap.id);
          migratedCount += 1;
          entries.push({
            sessionId,
            oldDocId: oldSnap.id,
            canonicalDocId,
            status: 'migrated_recovered_writing',
            deletedOldDoc: true,
          });
        }
        continue;
      }

      // Subcase D: Canonical doc exists and is COMPLETE (both canonical and old doc coexist)
      if (canonicalCandidate) {
        if (
          bestOldCandidate &&
          (canonicalCandidate.log.dateKey !== bestOldCandidate.log.dateKey ||
            canonicalCandidate.log.workoutId !== bestOldCandidate.log.workoutId ||
            canonicalCandidate.log.type !== bestOldCandidate.log.type)
        ) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_conflict',
              deletedOldDoc: false,
              reason: `Existing canonical document (${canonicalCandidate.log.workoutId}/${canonicalCandidate.log.type}) conflicts with previous-format document (${bestOldCandidate.log.workoutId}/${bestOldCandidate.log.type}); both preserved untouched.`,
            });
          }
          continue;
        }

        let authoritativeCandidate: WorkoutLogAuthoritativeCandidate = canonicalCandidate;
        if (bestOldCandidate) {
          authoritativeCandidate = chooseAuthoritativeWorkoutLogCandidate(
            authoritativeCandidate,
            bestOldCandidate
          );
        }
        if (localCandidate) {
          authoritativeCandidate = chooseAuthoritativeWorkoutLogCandidate(
            authoritativeCandidate,
            localCandidate
          );
        }

        const canonicalNeedsUpdate =
          authoritativeCandidate.source !== 'canonical_cloud' ||
          canonicalCandidate.rawParent.detailsMode !== 'normalized' ||
          canonicalCandidate.rawParent.detailsStatus !== 'complete';

        let finalExpectedLog = canonicalCandidate.log;
        let migrationStatus: SessionDocIdMigrationStatus = 'deduplicated_kept_canonical';

        if (canonicalNeedsUpdate) {
          // Preserve existing canonical `completedAt` on completed-log updates (Firestore Action 3 immutability)
          const mergedLog: WorkoutLog =
            canonicalCandidate.log.status === 'completed'
              ? {
                  ...authoritativeCandidate.log,
                  completedAt: canonicalCandidate.log.completedAt,
                }
              : authoritativeCandidate.log;

          const persistRes = await adapter.persistToDocId({
            log: mergedLog,
            logId: canonicalDocId,
            sourceProvenance:
              authoritativeCandidate.source === 'local' ? 'local_authoritative' : 'cloud_complete',
          });
          if (!persistRes.finalizedComplete) {
            for (const oldSnap of oldSnaps) {
              deferredCount += 1;
              entries.push({
                sessionId,
                oldDocId: oldSnap.id,
                canonicalDocId,
                status: 'deferred_incomplete_target',
                deletedOldDoc: false,
                reason: persistRes.reason || 'Failed to merge authoritative data into canonical doc.',
              });
            }
            continue;
          }
          finalExpectedLog = mergedLog;
          migrationStatus = 'migrated_merged_into_canonical';
        }

        const verification = await verifyCanonicalDocComplete({
          canonicalDocId,
          expectedSessionId: sessionId,
          expectedLog: finalExpectedLog,
          ownerId,
          adapter,
        });

        if (!verification.verified || !verification.parentData) {
          for (const oldSnap of oldSnaps) {
            deferredCount += 1;
            entries.push({
              sessionId,
              oldDocId: oldSnap.id,
              canonicalDocId,
              status: 'deferred_incomplete_target',
              deletedOldDoc: false,
              reason: verification.reason,
            });
          }
          continue;
        }

        finalSnapMap.set(canonicalDocId, { id: canonicalDocId, data: verification.parentData });
        for (const oldSnap of oldSnaps) {
          await adapter.deleteDocAndChildren(oldSnap.id);
          finalSnapMap.delete(oldSnap.id);
          if (migrationStatus === 'deduplicated_kept_canonical') {
            deduplicatedCount += 1;
          } else {
            migratedCount += 1;
          }
          entries.push({
            sessionId,
            oldDocId: oldSnap.id,
            canonicalDocId,
            status: migrationStatus,
            deletedOldDoc: true,
          });
        }
      }
    } catch (err) {
      // On ANY error, old docs MUST remain untouched (zero data loss)
      const message = err instanceof Error ? err.message : String(err);
      for (const oldSnap of oldSnaps) {
        failedCount += 1;
        entries.push({
          sessionId,
          oldDocId: oldSnap.id,
          canonicalDocId,
          status: 'failed',
          deletedOldDoc: false,
          reason: message,
        });
      }
    }
  }

  return {
    migratedCount,
    deduplicatedCount,
    deferredCount,
    preservedHistoricalExtendedCount,
    failedCount,
    entries,
    finalLogSnapshots: Array.from(finalSnapMap.values()),
  };
}

export interface WorkoutLogDeletionAdapter {
  getParentDoc: (docId: string) => Promise<Record<string, unknown> | null>;
  listAllParentDocs: () => Promise<Array<{ id: string; data: Record<string, unknown> }>>;
  /** Persist durable deletion markers before any parent/child document is removed. */
  beforeDelete?: (docIds: string[]) => Promise<void>;
  deleteDocAndChildren: (docId: string) => Promise<{ deletedChildCount: number; deletedParent: boolean }>;
}

export interface DeleteWorkoutLogResult {
  deletedDocIds: string[];
  deletedChildCount: number;
}

/**
 * Safely deletes a WorkoutLog (canonical, unmigrated previous-format, historical 65..128, or legacy)
 * along with all of its child subcollections (child-first, parent-last).
 *
 * Isolation guarantee:
 * - When `log` has a `sessionId` (canonical 1..64 or historical 65..128), ONLY cloud documents whose
 *   stored `sessionId` strictly matches `log.sessionId` are deleted (never matches merely by
 *   `dateKey + workoutId` when multiple sessions exist on the same day).
 * - When `log` is a legacy log without `sessionId`, ONLY its exact legacy docId is targeted and
 *   any document that carries a `sessionId` is refused.
 */
export async function deleteWorkoutLogWithAdapter(params: {
  log: WorkoutLog;
  adapter: WorkoutLogDeletionAdapter;
}): Promise<DeleteWorkoutLogResult> {
  const { log, adapter } = params;
  const resolved = resolveAnyStoredWorkoutSessionId(log.sessionId);
  const matchedDocIds = new Set<string>();

  // Always enumerate the complete parent collection for session-bound deletions.
  // Candidate docIds are only hints: legacy migrations and stale devices can leave
  // duplicate copies under other workoutId-derived paths even when one canonical
  // copy is already present. A partial candidate hit must never suppress the scan.
  if (resolved) {
    const allParents = await adapter.listAllParentDocs();
    for (const snap of allParents) {
      if (
        snap.data.sessionId === resolved.sessionId &&
        snap.data.dateKey === log.dateKey
      ) {
        matchedDocIds.add(snap.id);
      }
    }
  } else {
    // Legacy log without sessionId: target strictly its exact docId and refuse
    // to delete any document that belongs to a session-bound log.
    const legacyDocId = makeSafeLogDocId(log);
    const parentData = await adapter.getParentDoc(legacyDocId);
    if (parentData && !resolveAnyStoredWorkoutSessionId(parentData.sessionId)) {
      matchedDocIds.add(legacyDocId);
    }
  }

  const initialDocIds = Array.from(matchedDocIds).sort();
  // Tombstones must commit before destructive deletes; failure aborts deletion entirely.
  await adapter.beforeDelete?.(initialDocIds);

  // Close the read -> tombstone-write race: a stale save may have committed its parent
  // after the first scan but before the canonical tombstone became visible to Rules.
  const newlyDiscoveredDocIds = new Set<string>();
  if (resolved) {
    const refreshedParents = await adapter.listAllParentDocs();
    for (const snap of refreshedParents) {
      if (
        snap.data.sessionId === resolved.sessionId &&
        snap.data.dateKey === log.dateKey &&
        !matchedDocIds.has(snap.id)
      ) {
        matchedDocIds.add(snap.id);
        newlyDiscoveredDocIds.add(snap.id);
      }
    }
  } else {
    const legacyDocId = makeSafeLogDocId(log);
    const refreshedParent = await adapter.getParentDoc(legacyDocId);
    if (refreshedParent && !resolveAnyStoredWorkoutSessionId(refreshedParent.sessionId)) {
      if (!matchedDocIds.has(legacyDocId)) {
        matchedDocIds.add(legacyDocId);
        newlyDiscoveredDocIds.add(legacyDocId);
      }
    }
  }

  // Any parent that appeared during the first tombstone write must itself be tombstoned
  // before it is deleted. The canonical/current path marker now blocks further stale creates.
  if (newlyDiscoveredDocIds.size > 0) {
    await adapter.beforeDelete?.(Array.from(newlyDiscoveredDocIds).sort());
  }

  const orderedDocIds = Array.from(matchedDocIds).sort();
  const deletedDocIds: string[] = [];
  let deletedChildCount = 0;

  for (const docId of orderedDocIds) {
    const res = await adapter.deleteDocAndChildren(docId);
    deletedDocIds.push(docId);
    deletedChildCount += res.deletedChildCount;
  }

  return {
    deletedDocIds,
    deletedChildCount,
  };
}

// Re-export sanitizer helpers used in tests
export {
  ALLOWED_BODY_LOCATIONS,
  ALLOWED_BODY_SIDES,
  ALLOWED_PAIN_ONSETS,
  sanitizePerformedSetLoad,
};
