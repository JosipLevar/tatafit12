import {
  ActivityType,
  BalanceCategory,
  PerformedExerciseRecord,
  PerformedExerciseStatus,
  ReplacedExerciseLogEntry,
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

export function makeSafeLogDocId(log: WorkoutLog): string {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(log.dateKey) ? log.dateKey : getZagrebDateString();
  const cleanWorkout = (log.workoutId || 'workout')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 100);
  return `${cleanDate}__${cleanWorkout || 'session'}`.slice(0, 128);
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
  ownerId: string
): Record<string, unknown> {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(log.dateKey) ? log.dateKey : getZagrebDateString();
  const type = ALLOWED_WORKOUT_TYPES.has(log.type) ? log.type : ('calisthenics' as WorkoutType);
  const status = ALLOWED_STATUSES.has(log.status) ? log.status : 'completed';
  const difficultyFeedback = ALLOWED_DIFFICULTIES.has(log.difficultyFeedback)
    ? log.difficultyFeedback
    : 'just_right';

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
    durationMinutes: clampNum(log.durationMinutes, 0, 600, 0),
    painRating: clampNum(log.painRating, 0, 10, 1),
    difficultyFeedback,
    userNotes: (log.userNotes || '').slice(0, 1000),
    completedExerciseIds,
  };

  if (typeof log.challengeRepsCompleted === 'number' && !Number.isNaN(log.challengeRepsCompleted)) {
    docData.challengeRepsCompleted = clampNum(log.challengeRepsCompleted, 0, 100000, 0);
  }
  if (log.modeUsed && ALLOWED_MODES.has(log.modeUsed)) {
    docData.modeUsed = log.modeUsed;
  }
  if (typeof log.rpe === 'number' && !Number.isNaN(log.rpe)) {
    docData.rpe = clampNum(log.rpe, 1, 10, 6);
  }
  if (log.metrics && typeof log.metrics === 'object') {
    const m = log.metrics;
    const cleanMetrics: Record<string, unknown> = {};
    if (typeof m.plannedDistanceKm === 'number' && !Number.isNaN(m.plannedDistanceKm)) {
      cleanMetrics.plannedDistanceKm =
        Math.round(clampNum(m.plannedDistanceKm, 0, 100, 0) * 100) / 100;
    }
    if (typeof m.actualDistanceKm === 'number' && !Number.isNaN(m.actualDistanceKm)) {
      cleanMetrics.actualDistanceKm =
        Math.round(clampNum(m.actualDistanceKm, 0, 100, 0) * 100) / 100;
    }
    if (typeof m.actualDurationSec === 'number' && !Number.isNaN(m.actualDurationSec)) {
      cleanMetrics.actualDurationSec = Math.round(clampNum(m.actualDurationSec, 0, 86400, 0));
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
    if (typeof m.plannedSteps === 'number' && !Number.isNaN(m.plannedSteps)) {
      cleanMetrics.plannedSteps = Math.round(clampNum(m.plannedSteps, 0, 100000, 0));
    }
    if (typeof m.actualSteps === 'number' && !Number.isNaN(m.actualSteps)) {
      cleanMetrics.actualSteps = Math.round(clampNum(m.actualSteps, 0, 100000, 0));
    }
    if (
      m.volumeVsPlan === 'less' ||
      m.volumeVsPlan === 'as_planned' ||
      m.volumeVsPlan === 'exceeded'
    ) {
      cleanMetrics.volumeVsPlan = m.volumeVsPlan;
    }
    if (typeof m.volumeDeltaPct === 'number' && !Number.isNaN(m.volumeDeltaPct)) {
      cleanMetrics.volumeDeltaPct = Math.round(clampNum(m.volumeDeltaPct, -100, 500, 0));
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
          typeof item.rpe === 'number' && !Number.isNaN(item.rpe)
            ? clampNum(item.rpe, 1, 10, 7)
            : undefined,
        executionQuality: safeQuality,
        painRating:
          typeof item.painRating === 'number' && !Number.isNaN(item.painRating)
            ? clampNum(item.painRating, 1, 5, 1)
            : undefined,
        isTimed: typeof item.isTimed === 'boolean' ? item.isTimed : undefined,
        wasReplaced: typeof item.wasReplaced === 'boolean' ? item.wasReplaced : undefined,
        activityType: item.activityType ? String(item.activityType).slice(0, 24) : undefined,
        primaryCategory: item.primaryCategory
          ? String(item.primaryCategory).slice(0, 40)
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
          ...(typeof raw.rpe === 'number' && !Number.isNaN(raw.rpe) ? { rpe: raw.rpe } : {}),
          ...(safeQuality ? { executionQuality: safeQuality } : {}),
          ...(typeof raw.painRating === 'number' && !Number.isNaN(raw.painRating)
            ? { painRating: raw.painRating }
            : {}),
          ...(typeof raw.isTimed === 'boolean' ? { isTimed: raw.isTimed } : {}),
          ...(typeof raw.wasReplaced === 'boolean' ? { wasReplaced: raw.wasReplaced } : {}),
          ...(typeof raw.activityType === 'string'
            ? { activityType: raw.activityType as ActivityType }
            : {}),
          ...(typeof raw.primaryCategory === 'string'
            ? { primaryCategory: raw.primaryCategory as BalanceCategory }
            : {}),
        };
        return record;
      })
    : undefined;

  return {
    dateKey: String(d.dateKey || ''),
    workoutId: String(d.workoutId || ''),
    title: String(d.title || ''),
    type: d.type as WorkoutType,
    status: d.status as WorkoutLog['status'],
    completedAt: String(d.completedAt || ''),
    durationMinutes: typeof d.durationMinutes === 'number' ? d.durationMinutes : 0,
    painRating: typeof d.painRating === 'number' ? d.painRating : 1,
    difficultyFeedback: d.difficultyFeedback as WorkoutLog['difficultyFeedback'],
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
    ...(typeof d.rpe === 'number' && !Number.isNaN(d.rpe) ? { rpe: d.rpe } : {}),
    ...(d.metrics && typeof d.metrics === 'object' ? { metrics: d.metrics as WorkoutMetrics } : {}),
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
