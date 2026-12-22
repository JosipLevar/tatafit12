import {
  ActivityType,
  BalanceCategory,
  BodyLocationId,
  BodySide,
  ExerciseExecutionFeedback,
  ExercisePainEvent,
  TodayStateDeletionTombstone,
  LateralityMode,
  LoadType,
  PainOnset,
  PainRatingSource,
  PerformedExerciseRecord,
  PerformedExerciseStatus,
  PerformedSetLoad,
  PerformedSetRecord,
  ReplacedExerciseLogEntry,
  SetStatus,
  TataWorkoutMode,
  WorkoutLog,
  WorkoutMetrics,
  WorkoutType,
} from '../types/workout';
import { getZagrebDateString } from './dateUtils';

export const ALLOWED_WORKOUT_TYPES = new Set<string>([
  'back_bulletproof',
  'calisthenics',
  'running',
  'challenge',
  'walking_challenge',
  'core_challenge',
  'squat_challenge',
  'shadow_boxing',
  'bjj_flow',
  'animal_flow',
  'emom',
  'pyramid',
  'tabata',
  'isometrics',
  'recovery_choice',
  'benchmark',
  'strength_a',
  'strength_b',
  'strength_c',
  'strength_d',
  'hip_mobility',
  'spine_thoracic',
]);

export const ALLOWED_MODES = new Set<string>(['micro', 'standard', 'full']);
export const ALLOWED_STATUSES = new Set<string>(['completed', 'skipped', 'rest_day']);
export const ALLOWED_DIFFICULTIES = new Set<string>(['too_easy', 'just_right', 'too_hard']);

const ALLOWED_PERFORMED_STATUSES = new Set<PerformedExerciseStatus>([
  'completed',
  'skipped',
  'replaced',
  'unconfirmed',
]);

export const ALLOWED_SET_STATUSES = new Set<SetStatus>([
  'pending',
  'completed',
  'partial',
  'skipped',
]);

export const ALLOWED_LOAD_TYPES = new Set<LoadType>([
  'bodyweight',
  'band',
  'weight_kg',
  'assisted',
]);

export const ALLOWED_LATERALITY_MODES = new Set<LateralityMode>([
  'bilateral',
  'unilateral',
]);

export const ALLOWED_BODY_LOCATIONS = new Set<BodyLocationId>([
  'neck_cervical',
  'upper_back_thoracic',
  'lower_back_lumbar',
  'si_joint_pelvis',
  'hip',
  'groin_adductor',
  'glute_piriformis',
  'knee',
  'hamstring',
  'quad',
  'calf_achilles',
  'ankle_foot',
  'shoulder',
  'elbow',
  'wrist_hand',
]);

export const ALLOWED_BODY_SIDES = new Set<BodySide>([
  'left',
  'right',
  'bilateral',
  'midline',
]);

export const ALLOWED_PAIN_ONSETS = new Set<PainOnset>([
  'before_exercise',
  'during_exercise',
  'after_exercise',
]);

export const ALLOWED_PAIN_RATING_SOURCES = new Set<PainRatingSource>([
  'explicit_legacy',
  'projected_from_pain_events',
]);

export const MAX_SETS_PER_EXERCISE = 30;
export const MAX_PAIN_EVENTS_PER_EXERCISE = 20;
export const MAX_PAIN_NOTE_LENGTH = 200;
const MAX_TODAY_STATE_EXERCISE_ENTRIES = 60;

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' && !Number.isNaN(val) ? val : fallback;
  return Math.max(min, Math.min(max, n));
}

function parseBoundedInt(val: unknown, min: number, max: number): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  const rounded = Math.round(val);
  if (rounded < min || rounded > max) return undefined;
  return rounded;
}

function parseBoundedDecimal(
  val: unknown,
  min: number,
  max: number,
  decimals: number
): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  if (val < min || val > max) return undefined;
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function parseIsoTimestampString(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (trimmed.length < 10 || trimmed.length > 40) return undefined;
  return trimmed;
}

export interface LoadValidationResult {
  valid: boolean;
  load?: PerformedSetLoad;
  errorHr?: string;
}

/**
 * Strictly validates a `PerformedSetLoad` (Phase 5.3 rules):
 * - `weight_kg` and `assisted`: REQUIRE positive `valueKg` (> 0 and <= 500). Zero is invalid.
 * - `bodyweight`: MUST NOT carry `valueKg`.
 * - `band`: MUST NOT carry `valueKg` (uses optional `label`, max 60 chars).
 * NEVER prefills defaults.
 */
export function validatePerformedSetLoad(raw: unknown): LoadValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errorHr: 'Neispravan format opterećenja.' };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.type !== 'string' || !ALLOWED_LOAD_TYPES.has(obj.type as LoadType)) {
    return { valid: false, errorHr: 'Nepoznata vrsta opterećenja.' };
  }

  const type = obj.type as LoadType;
  const label =
    typeof obj.label === 'string' && obj.label.trim().length > 0
      ? obj.label.trim().slice(0, 60)
      : undefined;

  if (type === 'weight_kg' || type === 'assisted') {
    const rawKg = obj.valueKg;
    if (typeof rawKg !== 'number' || !Number.isFinite(rawKg) || rawKg <= 0 || rawKg > 500) {
      return {
        valid: false,
        errorHr:
          type === 'assisted'
            ? 'Unesi pozitivnu vrijednost potpore u kilogramima (veću od 0, maks. 500 kg).'
            : 'Unesi pozitivno opterećenje u kilogramima (veće od 0, maks. 500 kg).',
      };
    }
    const roundedKg = Math.round(rawKg * 100) / 100;
    if (roundedKg <= 0 || roundedKg > 500) {
      return {
        valid: false,
        errorHr: 'Opterećenje mora biti veće od 0 kg i najviše 500 kg.',
      };
    }
    return {
      valid: true,
      load: stripUndefinedDeep({
        type,
        valueKg: roundedKg,
        label,
      }),
    };
  }

  // bodyweight & band MUST NOT carry numeric valueKg
  if (obj.valueKg !== undefined) {
    return {
      valid: false,
      errorHr:
        type === 'bodyweight'
          ? 'Vlastita težina ne prima vrijednost u kilogramima.'
          : 'Elastična traka koristi oznaku otpora, a ne kilograme.',
    };
  }

  return {
    valid: true,
    load: stripUndefinedDeep({
      type,
      label,
    }),
  };
}

/**
 * Strictly validates and sanitizes a `PerformedSetLoad`.
 * Returns `undefined` when absent or invalid — NEVER prefills default load.
 */
export function sanitizePerformedSetLoad(raw: unknown): PerformedSetLoad | undefined {
  const result = validatePerformedSetLoad(raw);
  return result.valid ? result.load : undefined;
}

/**
 * Strictly validates and sanitizes a single `PerformedSetRecord`.
 * - Enforces `setNumber` in `1..MAX_SETS_PER_EXERCISE` (1..30, aligned with Firestore rules).
 * - Rejects invalid `status` and out-of-range optional fields.
 * - Rejects contradictory records that mix bilateral and unilateral fields on the same set.
 * - Strips reps/duration/L-R/RIR on `skipped` sets so skipped sets never carry fabricated work.
 * - NEVER prefills RIR, load, reps, or duration.
 */
export function sanitizePerformedSetRecord(raw: unknown): PerformedSetRecord | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;

  const setNumber =
    typeof obj.setNumber === 'number' &&
    Number.isFinite(obj.setNumber) &&
    Number.isInteger(obj.setNumber) &&
    obj.setNumber >= 1 &&
    obj.setNumber <= MAX_SETS_PER_EXERCISE
      ? obj.setNumber
      : undefined;
  if (setNumber === undefined) return undefined;

  if (typeof obj.status !== 'string' || !ALLOWED_SET_STATUSES.has(obj.status as SetStatus)) {
    return undefined;
  }

  const status = obj.status as SetStatus;
  const load = sanitizePerformedSetLoad(obj.load);
  const completedAt = parseIsoTimestampString(obj.completedAt);
  const updatedAt = parseIsoTimestampString(obj.elementUpdatedAt ?? obj.updatedAt);
  const recordId = typeof obj.recordId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.recordId)
    ? obj.recordId
    : undefined;

  if (status === 'skipped') {
    return stripUndefinedDeep({
      setNumber,
      status,
      recordId,
      load,
      completedAt,
      updatedAt,
    });
  }

  const reps = parseBoundedInt(obj.reps, 0, 10000);
  const durationSeconds = parseBoundedInt(obj.durationSeconds, 0, 86400);
  const leftReps = parseBoundedInt(obj.leftReps, 0, 10000);
  const rightReps = parseBoundedInt(obj.rightReps, 0, 10000);
  const leftDurationSeconds = parseBoundedInt(obj.leftDurationSeconds, 0, 86400);
  const rightDurationSeconds = parseBoundedInt(obj.rightDurationSeconds, 0, 86400);
  const rir = parseBoundedDecimal(obj.rir, 0, 10, 1);

  const hasBilateral = reps !== undefined || durationSeconds !== undefined;
  const hasUnilateral =
    leftReps !== undefined ||
    rightReps !== undefined ||
    leftDurationSeconds !== undefined ||
    rightDurationSeconds !== undefined;

  // Phase 5.3 critical invariant: NEVER allow bilateral and unilateral fields on the same set record.
  if (hasBilateral && hasUnilateral) {
    return undefined;
  }

  return stripUndefinedDeep({
    setNumber,
    status,
    recordId,
    reps,
    durationSeconds,
    leftReps,
    rightReps,
    leftDurationSeconds,
    rightDurationSeconds,
    rir,
    load,
    completedAt,
    updatedAt,
  });
}

/**
 * Sanitizes an array of `PerformedSetRecord`s:
 * - Drops invalid records
 * - Deduplicates by `setNumber` (latest valid entry wins)
 * - Sorts ascending by `setNumber`
 * - Bounds to max 30 sets per exercise
 * Returns `undefined` when empty/absent.
 */
export function sanitizePerformedSetRecords(raw: unknown): PerformedSetRecord[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const bySetNumber = new Map<number, PerformedSetRecord>();
  for (const item of raw) {
    const clean = sanitizePerformedSetRecord(item);
    if (clean) {
      bySetNumber.set(clean.setNumber, clean);
    }
  }
  if (bySetNumber.size === 0) return undefined;
  return Array.from(bySetNumber.values())
    .sort((a, b) => a.setNumber - b.setNumber)
    .slice(0, MAX_SETS_PER_EXERCISE);
}

/**
 * Strictly validates and sanitizes a single `ExercisePainEvent`.
 * Preserves original 0–10 pain intensity without loss of precision (up to 1 decimal).
 * Drops invalid events instead of fabricating defaults.
 */
export function sanitizeExercisePainEvent(raw: unknown): ExercisePainEvent | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;

  if (
    typeof obj.location !== 'string' ||
    !ALLOWED_BODY_LOCATIONS.has(obj.location as BodyLocationId)
  ) {
    return undefined;
  }
  if (typeof obj.side !== 'string' || !ALLOWED_BODY_SIDES.has(obj.side as BodySide)) {
    return undefined;
  }
  if (typeof obj.onset !== 'string' || !ALLOWED_PAIN_ONSETS.has(obj.onset as PainOnset)) {
    return undefined;
  }

  const intensity = parseBoundedDecimal(obj.intensity, 0, 10, 1);
  if (intensity === undefined) return undefined;

  const setNumber =
    typeof obj.setNumber === 'number' &&
    Number.isFinite(obj.setNumber) &&
    Number.isInteger(obj.setNumber) &&
    obj.setNumber >= 1 &&
    obj.setNumber <= MAX_SETS_PER_EXERCISE
      ? obj.setNumber
      : undefined;

  const note =
    typeof obj.note === 'string' && obj.note.trim().length > 0
      ? obj.note.trim().slice(0, MAX_PAIN_NOTE_LENGTH)
      : undefined;
  const eventId = typeof obj.eventId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.eventId)
    ? obj.eventId
    : undefined;
  const eventIndex =
    typeof obj.eventIndex === 'number' &&
    Number.isInteger(obj.eventIndex) &&
    obj.eventIndex >= 0 &&
    obj.eventIndex < MAX_PAIN_EVENTS_PER_EXERCISE
      ? obj.eventIndex
      : undefined;
  const legacyEventIndex =
    typeof obj.legacyEventIndex === 'number' &&
    Number.isInteger(obj.legacyEventIndex) &&
    obj.legacyEventIndex >= 0 &&
    obj.legacyEventIndex < MAX_PAIN_EVENTS_PER_EXERCISE
      ? obj.legacyEventIndex
      : undefined;

  return stripUndefinedDeep({
    eventId,
    eventIndex,
    legacyEventIndex,
    location: obj.location as BodyLocationId,
    side: obj.side as BodySide,
    intensity,
    onset: obj.onset as PainOnset,
    setNumber,
    note,
  });
}

/**
 * Sanitizes an array of `ExercisePainEvent`s (max 20 events).
 * Returns `undefined` when empty/absent — absence NEVER implies pain-free status.
 */
export function sanitizeExercisePainEvents(raw: unknown): ExercisePainEvent[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cleaned: ExercisePainEvent[] = [];
  for (const item of raw) {
    if (cleaned.length >= MAX_PAIN_EVENTS_PER_EXERCISE) break;
    const clean = sanitizeExercisePainEvent(item);
    if (clean) cleaned.push(clean);
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Strictly validates and sanitizes a single `ExerciseExecutionFeedback` record.
 * Keeps RPE strictly separate from set-level RIR and NEVER prefills pain or RPE.
 */
export function sanitizeExerciseExecutionFeedback(
  raw: unknown
): ExerciseExecutionFeedback | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;

  const rpe = parseBoundedDecimal(obj.rpe, 1, 10, 1);
  const executionQuality =
    obj.executionQuality === 'clean' ||
    obj.executionQuality === 'solid' ||
    obj.executionQuality === 'compromised'
      ? obj.executionQuality
      : undefined;
  const painRating = parseBoundedInt(obj.painRating, 1, 5);
  const painEvents = sanitizeExercisePainEvents(obj.painEvents);
  const explicitPainFreeConfirmed =
    obj.explicitPainFreeConfirmed === true ? true : undefined;
  const updatedAt = parseIsoTimestampString(obj.updatedAt);
  const feedbackId = typeof obj.feedbackId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.feedbackId)
    ? obj.feedbackId
    : undefined;

  const out = stripUndefinedDeep<ExerciseExecutionFeedback>({
    feedbackId,
    rpe,
    executionQuality,
    painRating,
    painEvents,
    explicitPainFreeConfirmed,
    updatedAt,
  });

  if (
    out.rpe === undefined &&
    out.executionQuality === undefined &&
    out.painRating === undefined &&
    out.painEvents === undefined &&
    out.explicitPainFreeConfirmed === undefined
  ) {
    return undefined;
  }

  return out;
}

/**
 * Sanitizes `TodayState.exerciseSets` map (max 60 exercise keys, max 30 sets each).
 */
export function sanitizeExerciseSetsMap(raw: unknown): Record<string, PerformedSetRecord[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, PerformedSetRecord[]> = {};
  let count = 0;
  for (const [exerciseId, setsRaw] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_TODAY_STATE_EXERCISE_ENTRIES) break;
    if (typeof exerciseId !== 'string' || exerciseId.trim().length === 0) continue;
    const cleanSets = sanitizePerformedSetRecords(setsRaw);
    if (cleanSets && cleanSets.length > 0) {
      result[exerciseId.slice(0, 120)] = cleanSets;
      count += 1;
    }
  }
  return result;
}

/**
 * Sanitizes `TodayState.exerciseFeedback` map (max 60 exercise keys).
 */
export function sanitizeExerciseFeedbackMap(
  raw: unknown
): Record<string, ExerciseExecutionFeedback> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, ExerciseExecutionFeedback> = {};
  let count = 0;
  for (const [exerciseId, fbRaw] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_TODAY_STATE_EXERCISE_ENTRIES) break;
    if (typeof exerciseId !== 'string' || exerciseId.trim().length === 0) continue;
    const cleanFb = sanitizeExerciseExecutionFeedback(fbRaw);
    if (cleanFb) {
      result[exerciseId.slice(0, 120)] = cleanFb;
      count += 1;
    }
  }
  return result;
}

/**
 * Sanitizes pending TodayState element deletions retained locally until the cloud ledger
 * has durably accepted them. Missing stable IDs are represented by a legacy semantic key.
 */
export function sanitizeExerciseStatusGenerationIdsMap(
  raw: unknown
): Record<string, { completed?: string; skipped?: string }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, { completed?: string; skipped?: string }> = {};
  for (const [exerciseId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!exerciseId || exerciseId.length > 120 || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    const completed =
      typeof item.completed === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(item.completed)
        ? item.completed
        : undefined;
    const skipped =
      typeof item.skipped === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(item.skipped)
        ? item.skipped
        : undefined;
    if (completed || skipped) {
      result[exerciseId] = {
        ...(completed ? { completed } : {}),
        ...(skipped ? { skipped } : {}),
      };
    }
  }
  return result;
}

export function sanitizeTodayStateDeletionTombstones(
  raw: unknown
): TodayStateDeletionTombstone[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, TodayStateDeletionTombstone>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    if (
      obj.kind !== 'set' && obj.kind !== 'feedback' && obj.kind !== 'pain_event' && obj.kind !== 'exercise_status'
    ) continue;
    if (typeof obj.exerciseId !== 'string' || obj.exerciseId.trim().length === 0) continue;
    const workoutId =
      obj.workoutId === null
        ? null
        : typeof obj.workoutId === 'string' && obj.workoutId.length <= 128
          ? obj.workoutId
          : null;
    const elementId =
      typeof obj.elementId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.elementId)
        ? obj.elementId
        : undefined;
    const legacyKey =
      typeof obj.legacyKey === 'string' && obj.legacyKey.trim().length > 0 && obj.legacyKey.length <= 256
        ? obj.legacyKey
        : undefined;
    const deletedAt = parseIsoTimestampString(obj.deletedAt);
    if ((!elementId && !legacyKey) || !deletedAt) continue;

    const clean: TodayStateDeletionTombstone = {
      kind: obj.kind,
      exerciseId: obj.exerciseId.slice(0, 120),
      workoutId,
      ...(elementId ? { elementId } : {}),
      ...(legacyKey ? { legacyKey } : {}),
      deletedAt,
    };
    const key = [
      clean.kind,
      clean.exerciseId,
      clean.workoutId || '',
      clean.elementId || '',
      clean.legacyKey || '',
    ].join('|');
    const previous = byKey.get(key);
    if (!previous || clean.deletedAt > previous.deletedAt) byKey.set(key, clean);
  }
  return Array.from(byKey.values()).slice(-500);
}

export const MIN_WORKOUT_SESSION_ID_LENGTH = 1;
/**
 * Maximum length of a canonical WorkoutLog `sessionId`.
 * Chosen so `${dateKey}__sid__${sessionId}` is strictly 18..81 chars (<= 128 Firestore docId limit)
 * with ZERO truncation and 100% injectivity across all valid sessionIds.
 * Synchronized verbatim with `firestore.rules` (`isValidWorkoutSessionId`) and `firebase-blueprint.json`.
 */
export const MAX_WORKOUT_SESSION_ID_LENGTH = 64;
/**
 * Maximum length accepted ONLY by the historical compatibility resolver for already-persisted
 * pre-cutoff records (65..128 chars). New writes and `sanitizeWorkoutSessionId()` remain strictly <= 64.
 */
export const MAX_HISTORICAL_WORKOUT_SESSION_ID_LENGTH = 128;

const VALID_SESSION_ID_PATTERN = /^[a-zA-Z0-9_\-]{1,64}$/;
const HISTORICAL_EXTENDED_SESSION_ID_PATTERN = /^[a-zA-Z0-9_\-]{65,128}$/;

let fallbackSessionCounter = 0;

/**
 * Validates an existing canonical WorkoutLog `sessionId`.
 * Strictly enforces `1 <= length <= 64` and `^[a-zA-Z0-9_\-]+$` with NO silent truncation or trimming
 * (1-to-1 parity with `firestore.rules` `isValidWorkoutSessionId`).
 * NEVER fabricates a `sessionId` for legacy logs.
 */
export function sanitizeWorkoutSessionId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (
    raw.length < MIN_WORKOUT_SESSION_ID_LENGTH ||
    raw.length > MAX_WORKOUT_SESSION_ID_LENGTH ||
    !VALID_SESSION_ID_PATTERN.test(raw)
  ) {
    return undefined;
  }
  return raw;
}

/**
 * Compatibility resolver ONLY for historical WorkoutLog records created before the 64-char cap
 * was introduced (65..128 chars matching `^[a-zA-Z0-9_\-]+$`).
 * NEVER truncates, trims, or fabricates IDs, and NEVER widens allowed lengths for new writes.
 */
export function parseHistoricalWorkoutSessionId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (
    raw.length <= MAX_WORKOUT_SESSION_ID_LENGTH ||
    raw.length > MAX_HISTORICAL_WORKOUT_SESSION_ID_LENGTH ||
    !HISTORICAL_EXTENDED_SESSION_ID_PATTERN.test(raw)
  ) {
    return undefined;
  }
  return raw;
}

export interface ResolvedStoredWorkoutSessionId {
  sessionId: string;
  format: 'canonical' | 'historical_extended';
}

/**
 * Resolves any stored WorkoutLog `sessionId` for read/identity/delete/migration compatibility:
 * - 1..64 chars -> `{ sessionId, format: 'canonical' }`
 * - 65..128 chars -> `{ sessionId, format: 'historical_extended' }` (read-compatible, never truncated)
 * - otherwise -> `null`
 */
export function resolveAnyStoredWorkoutSessionId(
  raw: unknown
): ResolvedStoredWorkoutSessionId | null {
  const canonical = sanitizeWorkoutSessionId(raw);
  if (canonical) {
    return { sessionId: canonical, format: 'canonical' };
  }
  const historical = parseHistoricalWorkoutSessionId(raw);
  if (historical) {
    return { sessionId: historical, format: 'historical_extended' };
  }
  return null;
}

/**
 * Generates a unique, stable, Firestore-safe canonical session ID for a newly created WorkoutLog.
 * Guaranteed strictly <= `MAX_WORKOUT_SESSION_ID_LENGTH` (64 chars) without ever truncating
 * sequence/random entropy. Called ONCE on creation; NEVER called on read/deserialization/merge.
 */
export function generateWorkoutSessionId(dateKey: string, workoutId?: string): string {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(dateKey)
    ? dateKey.replace(/-/g, '')
    : getZagrebDateString().replace(/-/g, '');
  const tsPart = Date.now().toString(36);
  fallbackSessionCounter = (fallbackSessionCounter + 1) % 1679616;
  const seqPart = fallbackSessionCounter.toString(36).padStart(4, '0');
  let randPart = '';
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
      const bytes = new Uint8Array(4);
      globalThis.crypto.getRandomValues(bytes);
      randPart = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fallback below
  }
  if (!randPart) {
    randPart = Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0');
  }

  const fixedPrefix = `sess_${cleanDate}_`;
  const fixedSuffix = `_${tsPart}_${seqPart}_${randPart}`;
  const availableForTag = Math.max(
    1,
    Math.min(16, MAX_WORKOUT_SESSION_ID_LENGTH - fixedPrefix.length - fixedSuffix.length)
  );
  const tag =
    (workoutId || 'w')
      .replace(/[^a-zA-Z0-9_\-]/g, '_')
      .slice(0, availableForTag) || 'w';
  return `${fixedPrefix}${tag}${fixedSuffix}`;
}

/**
 * Computes the EXACT previous-format Firestore document ID (`${dateKey}__${cleanWorkout}__${sessionId}`.slice(0, 128))
 * used prior to the injective `${dateKey}__sid__${sessionId}` format.
 * Returns `null` for legacy logs without a stored `sessionId`.
 */
export function makePreviousSessionLogDocId(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): string | null {
  const resolved = resolveAnyStoredWorkoutSessionId(log.sessionId);
  if (!resolved) return null;
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(log.dateKey) ? log.dateKey : getZagrebDateString();
  const cleanWorkout =
    (log.workoutId || 'workout')
      .replace(/[^a-zA-Z0-9_\-]/g, '_')
      .slice(0, 100) || 'session';
  return `${cleanDate}__${cleanWorkout}__${resolved.sessionId}`.slice(0, 128);
}

export type SessionLogDocIdClassification =
  | 'canonical'
  | 'previous_format'
  | 'historical_extended'
  | 'ambiguous'
  | 'legacy';

/**
 * Classifies a Firestore WorkoutLog document ID against its payload (`dateKey`, `workoutId`, `sessionId`).
 * - `'canonical'`: exact `${dateKey}__sid__${sessionId}` for canonical 1..64 `sessionId`.
 * - `'previous_format'`: exact legacy previous-format `${dateKey}__${cleanWorkout}__${sessionId}`.slice(0, 128)
 *   for canonical 1..64 `sessionId` (and distinct from canonical).
 * - `'historical_extended'`: historical 65..128 `sessionId` (preserved read-compatible without truncation).
 * - `'ambiguous'`: carries a valid canonical `sessionId` on a valid `dateKey`, but `docId` matches
 *   NEITHER the canonical format NOR the exact previous format — MUST be deferred, NEVER guessed/deleted.
 * - `'legacy'`: log without `sessionId` (or invalid dateKey).
 */
export function classifySessionLogDocId(
  docId: string,
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): SessionLogDocIdClassification {
  if (typeof docId !== 'string' || docId.length === 0) return 'legacy';
  if (typeof log.dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(log.dateKey)) return 'legacy';
  const resolved = resolveAnyStoredWorkoutSessionId(log.sessionId);
  if (!resolved) return 'legacy';
  if (resolved.format === 'historical_extended') return 'historical_extended';

  const canonicalDocId = `${log.dateKey}__sid__${resolved.sessionId}`;
  if (docId === canonicalDocId) return 'canonical';

  const expectedPreviousDocId = makePreviousSessionLogDocId(log);
  if (expectedPreviousDocId && docId === expectedPreviousDocId && docId !== canonicalDocId) {
    return 'previous_format';
  }
  return 'ambiguous';
}

/**
 * Returns `true` ONLY when `docId` strictly matches the exact previous-format Firestore document ID
 * (`${dateKey}__${cleanWorkout}__${sessionId}`.slice(0, 128)) for a valid canonical `sessionId` (1..64 chars)
 * on a valid `YYYY-MM-DD` dateKey.
 * Returns `false` for already-canonical docs, ambiguous/unknown docIds, legacy logs without `sessionId`,
 * and historical 65..128 docs.
 */
export function isPreviousFormatSessionDocId(
  docId: string,
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): boolean {
  return classifySessionLogDocId(docId, log) === 'previous_format';
}

/**
 * Canonical identity key for deduplicating WorkoutLog records:
 * - Logs with canonical (1..64) or historical extended (65..128) `sessionId` ->
 *   `session::<dateKey>::<sessionId>` (binds BOTH `dateKey` AND `sessionId` so two logs on
 *   different dates can NEVER collapse even if `sessionId` were ever reused, while still
 *   distinguishing multiple legitimate sessions on the same date + workoutId).
 * - Legacy logs without `sessionId` -> deterministic `legacy::<dateKey>__<workoutId>`
 *   (never fabricates random IDs on load).
 */
export function getCanonicalWorkoutLogIdentity(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'sessionId'>
): string {
  const cleanDate = typeof log.dateKey === 'string' ? log.dateKey.trim() : '';
  const resolved = resolveAnyStoredWorkoutSessionId(log.sessionId);
  if (resolved) {
    return `session::${cleanDate}::${resolved.sessionId}`;
  }
  const cleanWorkoutId =
    typeof log.workoutId === 'string' && log.workoutId.trim().length > 0
      ? log.workoutId.trim()
      : 'session';
  return `legacy::${cleanDate}__${cleanWorkoutId}`;
}

/**
 * Deterministic newest-first ordering for multiple WorkoutLog sessions.
 * Date is primary; completion timestamp orders separate sessions on the same day.
 * Stable identity fields provide a deterministic tie-break when timestamps match.
 */
export function compareWorkoutLogsNewestFirst(a: WorkoutLog, b: WorkoutLog): number {
  const byDate = b.dateKey.localeCompare(a.dateKey);
  if (byDate !== 0) return byDate;

  const byCompletion = (b.completedAt || '').localeCompare(a.completedAt || '');
  if (byCompletion !== 0) return byCompletion;

  const bySession = (b.sessionId || '').localeCompare(a.sessionId || '');
  if (bySession !== 0) return bySession;

  return b.workoutId.localeCompare(a.workoutId);
}

/**
 * Removes duplicate copies of the same canonical session while preserving distinct
 * same-day sessions (different sessionIds). Newest deterministic representation wins.
 */
export function dedupeWorkoutLogsByCanonicalIdentity(logs: WorkoutLog[]): WorkoutLog[] {
  const seen = new Set<string>();
  const result: WorkoutLog[] = [];

  for (const log of [...logs].sort(compareWorkoutLogsNewestFirst)) {
    const identity = getCanonicalWorkoutLogIdentity(log);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(log);
  }

  return result;
}


export function makeSafeLogDocId(log: WorkoutLog): string {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(log.dateKey) ? log.dateKey : getZagrebDateString();
  const resolved = resolveAnyStoredWorkoutSessionId(log.sessionId);
  if (resolved?.format === 'canonical') {
    // Injective, zero-truncation document ID:
    // cleanDate (10) + '__sid__' (7) + cleanSession (1..64) = 18..81 chars (strictly <= 128).
    // Two distinct valid sessionIds can NEVER collide regardless of shared prefix or workoutId.
    return `${cleanDate}__sid__${resolved.sessionId}`;
  }
  if (resolved?.format === 'historical_extended') {
    // Compatibility resolver for historical 65..128 sessionIds:
    // preserves the exact previous-format docId so the record stays reachable without truncation
    // or being misrouted to a legacy `${dateKey}__${cleanWorkout}` docId.
    return makePreviousSessionLogDocId(log)!;
  }
  const cleanWorkout =
    (log.workoutId || 'workout')
      .replace(/[^a-zA-Z0-9_\-]/g, '_')
      .slice(0, 100) || 'session';
  return `${cleanDate}__${cleanWorkout}`.slice(0, 128);
}

/**
 * Pure, side-effect-free Firestore sanitizer for WorkoutLog documents.
 * Guarantees:
 * - Preserves all four PerformedExerciseStatus values (`completed`, `skipped`, `replaced`, `unconfirmed`)
 *   without flattening or auto-upgrading any status.
 * - Preserves optional fields (`sessionConfirmedWithoutExerciseTracking`, `completedSets`, `rpe`,
 *   `executionQuality`, `actualCount`, `plannedSets`, `plannedReps`, `replacedExercises`, etc.)
 *   only when genuinely present, NEVER fabricating `completedSets` from `plannedSets` or default `rpe`.
 * - Enforces all Firestore schema bounds defined in `firebase-blueprint.json` & `firestore.rules`.
 */
export function sanitizeWorkoutLogForFirestore(
  log: WorkoutLog,
  ownerId: string,
  options?: { preserveHistoricalSessionId?: boolean }
): Record<string, unknown> {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(log.dateKey) ? log.dateKey : getZagrebDateString();
  const type = ALLOWED_WORKOUT_TYPES.has(log.type) ? log.type : ('calisthenics' as WorkoutType);
  const status = ALLOWED_STATUSES.has(log.status) ? log.status : 'completed';
  const difficultyFeedback =
    typeof log.difficultyFeedback === 'string' && ALLOWED_DIFFICULTIES.has(log.difficultyFeedback)
      ? log.difficultyFeedback
      : undefined;

  const completedExerciseIds = Array.from(
    new Set(
      (log.completedExerciseIds || []).filter(
        (id): id is string => typeof id === 'string' && id.length > 0
      )
    )
  ).slice(0, 60);

  const docData: Record<string, unknown> = {
    ownerId,
    dateKey,
    workoutId: (log.workoutId || `workout_${dateKey}`).slice(0, 128),
    title: (log.title || 'Dnevni trening').slice(0, 160),
    type,
    status,
    completedAt: (log.completedAt || new Date().toISOString()).slice(0, 40),
    durationMinutes:
      typeof log.durationMinutes === 'number' &&
      Number.isFinite(log.durationMinutes) &&
      log.durationMinutes >= 0 &&
      log.durationMinutes <= 600
        ? log.durationMinutes
        : 0,
    userNotes: (log.userNotes || '').slice(0, 1000),
    completedExerciseIds,
  };

  const cleanSessionId = sanitizeWorkoutSessionId(log.sessionId);
  if (cleanSessionId) {
    docData.sessionId = cleanSessionId;
  } else if (options?.preserveHistoricalSessionId === true) {
    const historicalSessionId = parseHistoricalWorkoutSessionId(log.sessionId);
    if (historicalSessionId) {
      docData.sessionId = historicalSessionId;
    }
  }

  // Session-level legacy pain scale is strictly 1–5. Structured painEvents remain 0–10.
  if (
    typeof log.painRating === 'number' &&
    Number.isFinite(log.painRating) &&
    Number.isInteger(log.painRating) &&
    log.painRating >= 1 &&
    log.painRating <= 5
  ) {
    docData.painRating = log.painRating;
  }
  if (difficultyFeedback) {
    docData.difficultyFeedback = difficultyFeedback;
  }

  if (typeof log.challengeRepsCompleted === 'number' && !Number.isNaN(log.challengeRepsCompleted)) {
    docData.challengeRepsCompleted = clampNum(log.challengeRepsCompleted, 0, 100000, 0);
  }
  if (log.modeUsed && ALLOWED_MODES.has(log.modeUsed)) {
    docData.modeUsed = log.modeUsed;
  }
  if (
    typeof log.rpe === 'number' &&
    Number.isFinite(log.rpe) &&
    log.rpe >= 1 &&
    log.rpe <= 10
  ) {
    docData.rpe = log.rpe;
  }
  if (log.metrics && typeof log.metrics === 'object') {
    const m = log.metrics;
    const cleanMetrics: Record<string, unknown> = {};
    if (
      typeof m.plannedDistanceKm === 'number' &&
      Number.isFinite(m.plannedDistanceKm) &&
      m.plannedDistanceKm > 0 &&
      m.plannedDistanceKm <= 100
    ) {
      cleanMetrics.plannedDistanceKm = Math.round(m.plannedDistanceKm * 100) / 100;
    }
    if (
      typeof m.actualDistanceKm === 'number' &&
      Number.isFinite(m.actualDistanceKm) &&
      m.actualDistanceKm > 0 &&
      m.actualDistanceKm <= 100
    ) {
      cleanMetrics.actualDistanceKm = Math.round(m.actualDistanceKm * 100) / 100;
    }
    if (
      typeof m.actualDurationSec === 'number' &&
      Number.isFinite(m.actualDurationSec) &&
      m.actualDurationSec > 0 &&
      m.actualDurationSec <= 86400
    ) {
      cleanMetrics.actualDurationSec = Math.round(m.actualDurationSec);
    }
    if (
      typeof m.paceSecPerKm === 'number' &&
      !Number.isNaN(m.paceSecPerKm) &&
      m.paceSecPerKm >= 120 &&
      m.paceSecPerKm <= 2000
    ) {
      cleanMetrics.paceSecPerKm = Math.round(m.paceSecPerKm);
    }
    if (
      typeof m.avgHeartRate === 'number' &&
      !Number.isNaN(m.avgHeartRate) &&
      m.avgHeartRate >= 40 &&
      m.avgHeartRate <= 230
    ) {
      cleanMetrics.avgHeartRate = Math.round(m.avgHeartRate);
    }
    if (
      typeof m.plannedSteps === 'number' &&
      Number.isFinite(m.plannedSteps) &&
      Number.isInteger(m.plannedSteps) &&
      m.plannedSteps > 0 &&
      m.plannedSteps <= 100000
    ) {
      cleanMetrics.plannedSteps = m.plannedSteps;
    }
    if (
      typeof m.actualSteps === 'number' &&
      Number.isFinite(m.actualSteps) &&
      Number.isInteger(m.actualSteps) &&
      m.actualSteps > 0 &&
      m.actualSteps <= 100000
    ) {
      cleanMetrics.actualSteps = m.actualSteps;
    }
    if (
      m.volumeVsPlan === 'less' ||
      m.volumeVsPlan === 'as_planned' ||
      m.volumeVsPlan === 'exceeded'
    ) {
      cleanMetrics.volumeVsPlan = m.volumeVsPlan;
    }
    if (
      typeof m.volumeDeltaPct === 'number' &&
      Number.isFinite(m.volumeDeltaPct) &&
      m.volumeDeltaPct >= -100 &&
      m.volumeDeltaPct <= 500
    ) {
      cleanMetrics.volumeDeltaPct = Math.round(m.volumeDeltaPct);
    }
    if (Array.isArray(m.soreAreas) && m.soreAreas.length > 0) {
      const cleanAreas = Array.from(
        new Set(
          m.soreAreas
            .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
            .map(a => a.trim().slice(0, 40))
        )
      ).slice(0, 8);
      if (cleanAreas.length > 0) {
        cleanMetrics.soreAreas = cleanAreas;
      }
    }
    if (Object.keys(cleanMetrics).length > 0) {
      docData.metrics = cleanMetrics;
    }
  }

  // Phase 1 & 2.2: Planned vs Actual structured fields (optional for backward compatibility with legacy logs)
  if (log.schemaVersion === 2) {
    docData.schemaVersion = 2;
  }
  if (typeof log.plannedWorkoutId === 'string' && log.plannedWorkoutId.trim().length > 0) {
    docData.plannedWorkoutId = log.plannedWorkoutId.trim().slice(0, 128);
  }
  if (typeof log.plannedTitle === 'string' && log.plannedTitle.trim().length > 0) {
    docData.plannedTitle = log.plannedTitle.trim().slice(0, 160);
  }
  if (log.plannedType && ALLOWED_WORKOUT_TYPES.has(log.plannedType)) {
    docData.plannedType = log.plannedType;
  }
  if (Array.isArray(log.plannedExerciseIds)) {
    const cleanPlannedIds = Array.from(
      new Set(
        log.plannedExerciseIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0
        )
      )
    ).slice(0, 60);
    docData.plannedExerciseIds = cleanPlannedIds;
  }
  if (Array.isArray(log.skippedExerciseIds)) {
    const cleanSkippedIds = Array.from(
      new Set(
        log.skippedExerciseIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0
        )
      )
    ).slice(0, 60);
    docData.skippedExerciseIds = cleanSkippedIds;
  }
  if (typeof log.sessionConfirmedWithoutExerciseTracking === 'boolean') {
    docData.sessionConfirmedWithoutExerciseTracking = log.sessionConfirmedWithoutExerciseTracking;
  }
  if (Array.isArray(log.performedExercises)) {
    const cleanPerformed = log.performedExercises.slice(0, 30).map((item: PerformedExerciseRecord) => {
      const safeStatus: PerformedExerciseStatus = ALLOWED_PERFORMED_STATUSES.has(item.status)
        ? item.status
        : 'unconfirmed';
      const safeQuality =
        item.executionQuality === 'clean' ||
        item.executionQuality === 'solid' ||
        item.executionQuality === 'compromised'
          ? item.executionQuality
          : undefined;
      const safeLaterality =
        typeof item.laterality === 'string' &&
        ALLOWED_LATERALITY_MODES.has(item.laterality as LateralityMode)
          ? (item.laterality as LateralityMode)
          : undefined;
      const safePainRatingSource =
        typeof item.painRatingSource === 'string' &&
        ALLOWED_PAIN_RATING_SOURCES.has(item.painRatingSource as PainRatingSource)
          ? (item.painRatingSource as PainRatingSource)
          : undefined;
      const safeSets = sanitizePerformedSetRecords(item.sets);
      const safePainEvents = sanitizeExercisePainEvents(item.painEvents);
      return stripUndefinedDeep({
        exerciseId: String(item.exerciseId || '').slice(0, 120),
        originalExerciseId: item.originalExerciseId
          ? String(item.originalExerciseId).slice(0, 120)
          : undefined,
        name: String(item.name || '').slice(0, 140),
        status: safeStatus,
        plannedSets:
          typeof item.plannedSets === 'number' && !Number.isNaN(item.plannedSets)
            ? clampNum(item.plannedSets, 0, 50, 1)
            : undefined,
        completedSets:
          typeof item.completedSets === 'number' && !Number.isNaN(item.completedSets)
            ? clampNum(item.completedSets, 0, 50, 0)
            : undefined,
        plannedReps: item.plannedReps ? String(item.plannedReps).slice(0, 80) : undefined,
        actualCount:
          typeof item.actualCount === 'number' && !Number.isNaN(item.actualCount)
            ? clampNum(item.actualCount, 0, 100000, 0)
            : undefined,
        rpe:
          typeof item.rpe === 'number' && Number.isFinite(item.rpe) && item.rpe >= 1 && item.rpe <= 10
            ? item.rpe
            : undefined,
        executionQuality: safeQuality,
        painRating:
          typeof item.painRating === 'number' &&
          Number.isFinite(item.painRating) &&
          Number.isInteger(item.painRating) &&
          item.painRating >= 1 &&
          item.painRating <= 5
            ? item.painRating
            : undefined,
        painRatingSource: safePainRatingSource,
        laterality: safeLaterality,
        sets: safeSets,
        painEvents: safePainEvents,
        isTimed: typeof item.isTimed === 'boolean' ? item.isTimed : undefined,
        wasReplaced: typeof item.wasReplaced === 'boolean' ? item.wasReplaced : undefined,
        activityType: item.activityType ? String(item.activityType).slice(0, 24) : undefined,
        primaryCategory: item.primaryCategory
          ? String(item.primaryCategory).slice(0, 40)
          : undefined,
        variantSignature:
          typeof item.variantSignature === 'string' && item.variantSignature.trim().length > 0
            ? item.variantSignature.trim().slice(0, 80)
            : undefined,
      });
    });
    docData.performedExercises = cleanPerformed;
  }
  if (Array.isArray(log.replacedExercises) && log.replacedExercises.length > 0) {
    const cleanReplaced = log.replacedExercises.slice(0, 20).map((r: ReplacedExerciseLogEntry) =>
      stripUndefinedDeep({
        originalExerciseId: String(r.originalExerciseId || '').slice(0, 120),
        originalExerciseName: String(r.originalExerciseName || '').slice(0, 140),
        replacementExerciseId: String(r.replacementExerciseId || '').slice(0, 120),
        replacementExerciseName: String(r.replacementExerciseName || '').slice(0, 140),
        reason: typeof r.reason === 'string' && r.reason.trim().length > 0 ? r.reason.trim().slice(0, 200) : undefined,
      })
    );
    docData.replacedExercises = cleanReplaced;
  }

  return docData;
}

/**
 * Strictly validates known WorkoutMetrics fields for cloud and backup ingress.
 * Invalid measurements are omitted; they are never clamped into a plausible result.
 */
export function sanitizeWorkoutMetrics(raw: unknown): WorkoutMetrics | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  const clean: WorkoutMetrics = {};

  if (typeof m.plannedDistanceKm === 'number' && Number.isFinite(m.plannedDistanceKm) && m.plannedDistanceKm > 0 && m.plannedDistanceKm <= 100) {
    clean.plannedDistanceKm = Math.round(m.plannedDistanceKm * 100) / 100;
  }
  if (typeof m.actualDistanceKm === 'number' && Number.isFinite(m.actualDistanceKm) && m.actualDistanceKm > 0 && m.actualDistanceKm <= 100) {
    clean.actualDistanceKm = Math.round(m.actualDistanceKm * 100) / 100;
  }
  if (typeof m.actualDurationSec === 'number' && Number.isFinite(m.actualDurationSec) && m.actualDurationSec > 0 && m.actualDurationSec <= 86400) {
    clean.actualDurationSec = Math.round(m.actualDurationSec);
  }
  if (typeof m.paceSecPerKm === 'number' && Number.isFinite(m.paceSecPerKm) && m.paceSecPerKm >= 120 && m.paceSecPerKm <= 2000) {
    clean.paceSecPerKm = Math.round(m.paceSecPerKm);
  }
  if (typeof m.avgHeartRate === 'number' && Number.isFinite(m.avgHeartRate) && m.avgHeartRate >= 40 && m.avgHeartRate <= 230) {
    clean.avgHeartRate = Math.round(m.avgHeartRate);
  }
  if (typeof m.plannedSteps === 'number' && Number.isInteger(m.plannedSteps) && m.plannedSteps > 0 && m.plannedSteps <= 100000) {
    clean.plannedSteps = m.plannedSteps;
  }
  if (typeof m.actualSteps === 'number' && Number.isInteger(m.actualSteps) && m.actualSteps > 0 && m.actualSteps <= 100000) {
    clean.actualSteps = m.actualSteps;
  }
  if (m.volumeVsPlan === 'less' || m.volumeVsPlan === 'as_planned' || m.volumeVsPlan === 'exceeded') {
    clean.volumeVsPlan = m.volumeVsPlan;
  }
  if (typeof m.volumeDeltaPct === 'number' && Number.isFinite(m.volumeDeltaPct) && m.volumeDeltaPct >= -100 && m.volumeDeltaPct <= 500) {
    clean.volumeDeltaPct = Math.round(m.volumeDeltaPct);
  }
  if (Array.isArray(m.soreAreas)) {
    const areas = Array.from(new Set(m.soreAreas.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim().slice(0, 40)))).slice(0, 8);
    if (areas.length > 0) clean.soreAreas = areas;
  }

  return Object.keys(clean).length > 0 ? clean : undefined;
}

/**
 * Pure, backward-compatible Firestore document deserializer back into a typed WorkoutLog.
 * Preserves all `PerformedExerciseStatus` values (`completed`, `skipped`, `replaced`, `unconfirmed`)
 * and all optional v2 / Phase 2.2 fields (`sessionConfirmedWithoutExerciseTracking`, `completedSets`,
 * `rpe`, `executionQuality`, etc.) without fabricating missing fields on legacy documents.
 */
export function deserializeWorkoutLogFromFirestore(d: Record<string, unknown>): WorkoutLog {
  const performedExercises = Array.isArray(d.performedExercises)
    ? (d.performedExercises as Array<Record<string, unknown>>).map(raw => {
        const rawStatus = raw.status as PerformedExerciseStatus;
        const safeStatus: PerformedExerciseStatus = ALLOWED_PERFORMED_STATUSES.has(rawStatus)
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
        const safeSets = sanitizePerformedSetRecords(raw.sets);
        const safePainEvents = sanitizeExercisePainEvents(raw.painEvents);

        const record: PerformedExerciseRecord = {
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
          ...(typeof raw.rpe === 'number' && Number.isFinite(raw.rpe) && raw.rpe >= 1 && raw.rpe <= 10
            ? { rpe: raw.rpe }
            : {}),
          ...(safeQuality ? { executionQuality: safeQuality } : {}),
          ...(typeof raw.painRating === 'number' &&
          Number.isFinite(raw.painRating) &&
          Number.isInteger(raw.painRating) &&
          raw.painRating >= 1 &&
          raw.painRating <= 5
            ? { painRating: raw.painRating }
            : {}),
          ...(safePainRatingSource ? { painRatingSource: safePainRatingSource } : {}),
          ...(safeLaterality ? { laterality: safeLaterality } : {}),
          ...(safeSets ? { sets: safeSets } : {}),
          ...(safePainEvents ? { painEvents: safePainEvents } : {}),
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
        return record;
      })
    : undefined;

  const resolvedSession = resolveAnyStoredWorkoutSessionId(d.sessionId);

  return {
    ...(resolvedSession ? { sessionId: resolvedSession.sessionId } : {}),
    dateKey: String(d.dateKey || ''),
    workoutId: String(d.workoutId || ''),
    title: String(d.title || ''),
    type: d.type as WorkoutType,
    status: d.status as WorkoutLog['status'],
    completedAt: String(d.completedAt || ''),
    durationMinutes:
      typeof d.durationMinutes === 'number' && Number.isFinite(d.durationMinutes) && d.durationMinutes >= 0 && d.durationMinutes <= 600
        ? d.durationMinutes
        : 0,
    ...(typeof d.painRating === 'number' &&
    Number.isFinite(d.painRating) &&
    Number.isInteger(d.painRating) &&
    d.painRating >= 1 &&
    d.painRating <= 5
      ? { painRating: d.painRating }
      : {}),
    ...(typeof d.difficultyFeedback === 'string' && ALLOWED_DIFFICULTIES.has(d.difficultyFeedback)
      ? { difficultyFeedback: d.difficultyFeedback as WorkoutLog['difficultyFeedback'] }
      : {}),
    userNotes: typeof d.userNotes === 'string' ? d.userNotes : '',
    completedExerciseIds: Array.isArray(d.completedExerciseIds)
      ? (d.completedExerciseIds as string[])
      : [],
    ...(typeof d.challengeRepsCompleted === 'number'
      ? { challengeRepsCompleted: d.challengeRepsCompleted }
      : {}),
    ...(typeof d.modeUsed === 'string' && ALLOWED_MODES.has(d.modeUsed)
      ? { modeUsed: d.modeUsed as TataWorkoutMode }
      : {}),
    ...(typeof d.rpe === 'number' && Number.isFinite(d.rpe) && d.rpe >= 1 && d.rpe <= 10 ? { rpe: d.rpe } : {}),
    ...(sanitizeWorkoutMetrics(d.metrics) ? { metrics: sanitizeWorkoutMetrics(d.metrics)! } : {}),
    ...(d.schemaVersion === 2 ? { schemaVersion: 2 as const } : {}),
    ...(typeof d.plannedWorkoutId === 'string' ? { plannedWorkoutId: d.plannedWorkoutId } : {}),
    ...(typeof d.plannedTitle === 'string' ? { plannedTitle: d.plannedTitle } : {}),
    ...(typeof d.plannedType === 'string' && ALLOWED_WORKOUT_TYPES.has(d.plannedType)
      ? { plannedType: d.plannedType as WorkoutType }
      : {}),
    ...(Array.isArray(d.plannedExerciseIds)
      ? { plannedExerciseIds: d.plannedExerciseIds as string[] }
      : {}),
    ...(performedExercises ? { performedExercises } : {}),
    ...(Array.isArray(d.replacedExercises)
      ? { replacedExercises: d.replacedExercises as ReplacedExerciseLogEntry[] }
      : {}),
    ...(Array.isArray(d.skippedExerciseIds)
      ? { skippedExerciseIds: d.skippedExerciseIds as string[] }
      : {}),
    ...(typeof d.sessionConfirmedWithoutExerciseTracking === 'boolean'
      ? { sessionConfirmedWithoutExerciseTracking: d.sessionConfirmedWithoutExerciseTracking }
      : {}),
  };
}

/**
 * Strict backup/cloud-ingress validator for a complete WorkoutLog.
 * Invalid identity/status/date records are rejected; invalid optional metrics
 * are omitted rather than clamped into plausible-looking measurements.
 */
export function sanitizeWorkoutLogForImport(raw: unknown): WorkoutLog | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const source = raw as Record<string, unknown>;
  if (
    typeof source.dateKey !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(source.dateKey) ||
    typeof source.workoutId !== 'string' ||
    source.workoutId.trim().length === 0 ||
    source.workoutId.length > 128 ||
    typeof source.type !== 'string' ||
    !ALLOWED_WORKOUT_TYPES.has(source.type) ||
    typeof source.status !== 'string' ||
    !ALLOWED_STATUSES.has(source.status) ||
    typeof source.completedAt !== 'string' ||
    !Number.isFinite(Date.parse(source.completedAt))
  ) {
    return undefined;
  }

  const deserialized = deserializeWorkoutLogFromFirestore(source);
  const sanitizedDoc = sanitizeWorkoutLogForFirestore(
    deserialized,
    'backup-import',
    { preserveHistoricalSessionId: true }
  );
  return deserializeWorkoutLogFromFirestore(sanitizedDoc);
}
