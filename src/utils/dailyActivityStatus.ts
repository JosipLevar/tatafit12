import {
  BalanceCategory,
  BenchmarkResult,
  BenchmarkTestId,
  PerformedExerciseRecord,
  TataWorkoutMode,
  WorkoutLog,
  WorkoutType,
} from '../types/workout';
import {
  BENCHMARK_QUALITY_LABELS_HR,
  BENCHMARK_TEST_IDS,
  BENCHMARK_TEST_META,
  formatBenchmarkValue,
  getBenchmarkTestValue,
  getEffectiveBenchmarkTestQuality,
} from './benchmarkProgression';
import { projectPainEventsToLegacyPainRating } from './workoutExecution';
import { generateWorkoutSessionId } from './workoutLogSanitizer';
import { getCanonicalWorkoutLogIdentity } from './workoutLogSanitizer';
import {
  formatMicroCompletionStatusHr,
  deriveMicroCompletionStatus,
  isStandaloneTataModeLog,
} from './tataModeEngine';

export type DailyActivityStatusKind =
  | 'completed_training'
  | 'rest_day'
  | 'skipped'
  | 'no_activity';

export interface DailyActivityStatus {
  dateKey: string;
  status: DailyActivityStatusKind;
  /** True when at least one confirmed (`status === 'completed'`) training activity exists on `dateKey` (including standalone Tata Mode and benchmark). */
  hasCompletedTrainingActivity: boolean;
  /** True when starting any new training activity on `dateKey` is locked (`completed_training` or `rest_day`). */
  isDailyActivityLocked: boolean;
  /** All confirmed (`status === 'completed'`) logs on `dateKey`, deterministically ordered with primary first. */
  completedLogs: WorkoutLog[];
  /** Primary activity for display: deterministic priority (1. completed main/benchmark, 2. standalone Tata Mode; or rest_day / skipped log). */
  primaryLog: WorkoutLog | null;
  /** Any additional completed logs on `dateKey` beyond `primaryLog` (never rendered as separate daily completion cards). */
  additionalLogs: WorkoutLog[];
  /** Existing main daily slot log (excludes standalone Tata Mode; preserves `isCurrentWorkoutAlreadyLogged` semantics). */
  mainSlotLog: WorkoutLog | null;
  /** Completed standalone Tata Mode logs on `dateKey`. */
  tataModeLogs: WorkoutLog[];
  isPrimaryStandaloneTataMode: boolean;
  isPrimaryBenchmark: boolean;
}

export interface DailyCtaVisibility {
  showAdaptiveQueue: boolean;
  showTataModeLauncher: boolean;
  showBenchmarkStartCta: boolean;
  showNewTrainingCta: boolean;
  showDailyCompletionCard: boolean;
  showRestDayCard: boolean;
}

function compareCompletedLogsPriority(a: WorkoutLog, b: WorkoutLog): number {
  const aIsTata = isStandaloneTataModeLog(a);
  const bIsTata = isStandaloneTataModeLog(b);

  // Deterministic priority:
  // 1. Main workout or benchmark (!isStandaloneTataModeLog)
  // 2. Standalone Tata Mode
  if (aIsTata !== bIsTata) {
    return aIsTata ? 1 : -1;
  }

  // Within same tier: latest completedAt first (stable fallback)
  const aTime = typeof a.completedAt === 'string' ? a.completedAt : '';
  const bTime = typeof b.completedAt === 'string' ? b.completedAt : '';
  if (aTime !== bTime) {
    return bTime.localeCompare(aTime);
  }
  // Canonical identity resolves equal timestamps and equal workout IDs across distinct sessions.
  return getCanonicalWorkoutLogIdentity(a).localeCompare(getCanonicalWorkoutLogIdentity(b));
}

/**
 * Single source of truth for daily activity status derived strictly from `WorkoutLog[]` and `dateKey`.
 * Never reads or writes localStorage flags, and never mutates A/B/C/D queue, XP, or Challenge state.
 *
 * Counts as `completed_training`:
 * - Any `WorkoutLog` with `l.dateKey === dateKey` and `l.status === 'completed'`
 *   (strength A/B/C/D, benchmark, running/cardio, mobility/spine, walking_challenge,
 *    movement skills, challenges, standalone Tata Mode).
 *
 * Does NOT count as `completed_training`:
 * - `status === 'skipped'`
 * - `status === 'rest_day'`
 * - readiness entries or unconfirmed TodayState exercises.
 */
export function getDailyActivityStatus(
  workoutLogs: readonly WorkoutLog[],
  dateKey: string
): DailyActivityStatus {
  const logsForDate = Array.isArray(workoutLogs)
    ? workoutLogs.filter(l => l && l.dateKey === dateKey)
    : [];

  const nonTataLogs = logsForDate.filter(l => !isStandaloneTataModeLog(l));
  const completedNonTataLogs = nonTataLogs
    .filter(l => l.status === 'completed')
    .sort(compareCompletedLogsPriority);
  const restDayNonTataLogs = nonTataLogs
    .filter(l => l.status === 'rest_day')
    .sort(compareCompletedLogsPriority);
  const skippedNonTataLogs = nonTataLogs
    .filter(l => l.status === 'skipped')
    .sort(compareCompletedLogsPriority);

  // Deterministic mainSlotLog priority (independent of storage/cloud sync order):
  // 1. completed non-Tata Mode log
  // 2. rest_day log
  // 3. skipped log
  // 4. null
  const mainSlotLog =
    completedNonTataLogs[0] ||
    restDayNonTataLogs[0] ||
    skippedNonTataLogs[0] ||
    null;

  const completedLogs = logsForDate
    .filter(l => l.status === 'completed')
    .sort(compareCompletedLogsPriority);

  const tataModeLogs = completedLogs.filter(l => isStandaloneTataModeLog(l));

  if (completedLogs.length > 0) {
    const primaryLog = completedLogs[0];
    const additionalLogs = completedLogs.slice(1);
    return {
      dateKey,
      status: 'completed_training',
      hasCompletedTrainingActivity: true,
      isDailyActivityLocked: true,
      completedLogs,
      primaryLog,
      additionalLogs,
      mainSlotLog,
      tataModeLogs,
      isPrimaryStandaloneTataMode: isStandaloneTataModeLog(primaryLog),
      isPrimaryBenchmark: primaryLog.type === 'benchmark',
    };
  }

  const restDayLog = logsForDate.filter(l => l.status === 'rest_day').sort(compareCompletedLogsPriority)[0] || null;
  if (restDayLog) {
    return {
      dateKey,
      status: 'rest_day',
      hasCompletedTrainingActivity: false,
      isDailyActivityLocked: true,
      completedLogs: [],
      primaryLog: restDayLog,
      additionalLogs: [],
      mainSlotLog,
      tataModeLogs: [],
      isPrimaryStandaloneTataMode: false,
      isPrimaryBenchmark: false,
    };
  }

  const skippedLog = logsForDate.filter(l => l.status === 'skipped').sort(compareCompletedLogsPriority)[0] || null;
  if (skippedLog) {
    return {
      dateKey,
      status: 'skipped',
      hasCompletedTrainingActivity: false,
      isDailyActivityLocked: false,
      completedLogs: [],
      primaryLog: skippedLog,
      additionalLogs: [],
      mainSlotLog,
      tataModeLogs: [],
      isPrimaryStandaloneTataMode: false,
      isPrimaryBenchmark: false,
    };
  }

  return {
    dateKey,
    status: 'no_activity',
    hasCompletedTrainingActivity: false,
    isDailyActivityLocked: false,
    completedLogs: [],
    primaryLog: null,
    additionalLogs: [],
    mainSlotLog,
    tataModeLogs: [],
    isPrimaryStandaloneTataMode: false,
    isPrimaryBenchmark: false,
  };
}


/**
 * Returns the canonical main-slot activity eligible for moving to yesterday.
 * Uses the same deterministic selection as the daily card instead of storage order.
 */
export function getMovableMainSlotLog(
  workoutLogs: readonly WorkoutLog[],
  dateKey: string
): WorkoutLog | null {
  const status = getDailyActivityStatus(workoutLogs, dateKey);
  if (status.mainSlotLog?.status !== 'completed' && status.mainSlotLog?.status !== 'rest_day') {
    return null;
  }
  return status.mainSlotLog;
}

/**
 * Pure CTA visibility decision derived strictly from `DailyActivityStatus`.
 * Guarantees that after any completed training activity (main, benchmark, Tata Mode, cardio, etc.)
 * or Rest Day, Adaptive Queue, Tata Mode launcher, Benchmark start CTA, and new training CTAs are hidden.
 */
export function getDailyCtaVisibility(status: DailyActivityStatus): DailyCtaVisibility {
  if (status.status === 'completed_training') {
    return {
      showAdaptiveQueue: false,
      showTataModeLauncher: false,
      showBenchmarkStartCta: false,
      showNewTrainingCta: false,
      showDailyCompletionCard: true,
      showRestDayCard: false,
    };
  }

  if (status.status === 'rest_day') {
    return {
      showAdaptiveQueue: false,
      showTataModeLauncher: false,
      showBenchmarkStartCta: false,
      showNewTrainingCta: false,
      showDailyCompletionCard: false,
      showRestDayCard: true,
    };
  }

  if (status.status === 'skipped') {
    return {
      showAdaptiveQueue: true,
      showTataModeLauncher: true,
      showBenchmarkStartCta: false,
      showNewTrainingCta: false,
      showDailyCompletionCard: false,
      showRestDayCard: false,
    };
  }

  return {
    showAdaptiveQueue: true,
    showTataModeLauncher: true,
    showBenchmarkStartCta: true,
    showNewTrainingCta: true,
    showDailyCompletionCard: false,
    showRestDayCard: false,
  };
}

export interface WorkoutLogEditTarget {
  dateKey: string;
  workoutId: string;
  type: WorkoutType;
  /** Immutable session identity; absent only for legacy logs. */
  sessionId?: string;
}

export interface MainWorkoutSaveGuardOptions {
  /**
   * Explicit identity of the existing completed WorkoutLog bound when the generic completion modal
   * was intentionally opened in EDIT mode.
   * - `null` / `undefined` means the modal was opened to save a NEW workout.
   * - Non-null means the modal may update ONLY that exact `(dateKey, workoutId, type)` log
   *   (and never a `benchmark` or standalone Tata Mode log).
   */
  editTarget?: WorkoutLogEditTarget | null;
}

export interface BenchmarkSaveGuardOptions {
  /**
   * Explicit identity of the existing completed `benchmark` WorkoutLog bound when `BenchmarkModal`
   * was intentionally opened in EDIT mode.
   * - `null` / `undefined` means `BenchmarkModal` was opened to save a NEW benchmark.
   * - Non-null means `BenchmarkModal` may update ONLY that exact `(dateKey, workoutId, 'benchmark')` log.
   */
  editTarget?: WorkoutLogEditTarget | null;
}

export function createWorkoutLogEditTarget(
  log: Pick<WorkoutLog, 'dateKey' | 'workoutId' | 'type' | 'sessionId'>
): WorkoutLogEditTarget {
  return {
    dateKey: log.dateKey,
    workoutId: log.workoutId,
    type: log.type,
    ...(log.sessionId ? { sessionId: log.sessionId } : {}),
  };
}

/**
 * Resolves the exact existing WorkoutLog bound to an open generic completion modal.
 * Returns `undefined` whenever the modal was opened for a new workout (`editTarget == null`),
 * when the target is a `benchmark`, or when the bound `(dateKey, workoutId, type)` record
 * no longer exists as a completed non-Tata Mode log.
 */
export function resolveExistingLogForEditTarget(
  workoutLogs: readonly WorkoutLog[],
  editTarget: WorkoutLogEditTarget | null | undefined
): WorkoutLog | undefined {
  if (!editTarget) return undefined;
  if (editTarget.type === 'benchmark') return undefined;
  return workoutLogs.find(
    l =>
      getCanonicalWorkoutLogIdentity(l) === getCanonicalWorkoutLogIdentity(editTarget) &&
      l.type === editTarget.type &&
      l.type !== 'benchmark' &&
      !isStandaloneTataModeLog(l) &&
      l.status === 'completed'
  );
}

export type SaveGuardBlockedReason =
  | 'completed_training'
  | 'rest_day'
  | 'duplicate_id'
  | 'edit_target_mismatch'
  | 'benchmark_modal_required';

export type SaveGuardDecision =
  | { allowed: true; mode: 'create_new'; existingLog?: undefined }
  | { allowed: true; mode: 'update_existing'; existingLog: WorkoutLog }
  | { allowed: false; mode: 'blocked'; reason: SaveGuardBlockedReason; messageHr: string };

/**
 * Guard for saving a standalone Tata Mode log (blocks stale/already-open modals & double-clicks
 * once any training activity or Rest Day is already saved on `candidateLog.dateKey`).
 */
export function evaluateTataModeSaveGuard(
  workoutLogs: readonly WorkoutLog[],
  candidateLog: Pick<WorkoutLog, 'dateKey' | 'workoutId'>
): SaveGuardDecision {
  const duplicateSameId = workoutLogs.some(
    l => l.dateKey === candidateLog.dateKey && l.workoutId === candidateLog.workoutId
  );
  if (duplicateSameId) {
    return {
      allowed: false,
      mode: 'blocked',
      reason: 'duplicate_id',
      messageHr: 'Ova Tata Mode aktivnost je već spremljena.',
    };
  }

  const daily = getDailyActivityStatus(workoutLogs, candidateLog.dateKey);
  if (daily.status === 'completed_training') {
    return {
      allowed: false,
      mode: 'blocked',
      reason: 'completed_training',
      messageHr:
        'Današnja trening-aktivnost je već završena. Dodatni Tata Mode nije spremljen.',
    };
  }
  if (daily.status === 'rest_day') {
    return {
      allowed: false,
      mode: 'blocked',
      reason: 'rest_day',
      messageHr:
        'Za ovaj datum je već odabran dan odmora. Dodatni Tata Mode nije spremljen.',
    };
  }

  return { allowed: true, mode: 'create_new' };
}

/**
 * Identity-bound guard for saving a main workout log (today or retroactive calendar date)
 * through the generic WorkoutCompletionModal.
 *
 * Rules:
 * - New-workout modal (`editTarget == null`): if ANY completed training activity (benchmark,
 *   cardio, mobility, strength, Tata Mode) or Rest Day already exists on `dateKey`, BLOCKS save
 *   so a stale modal can NEVER overwrite or silently update another activity.
 * - Intentional edit modal (`editTarget != null`): ONLY allows `update_existing` if the exact
 *   bound `(dateKey, workoutId, type)` completed non-Tata, non-benchmark log still exists.
 * - Benchmark logs can NEVER be edited via generic WorkoutCompletionModal (`benchmark_modal_required`).
 */
export function evaluateMainWorkoutSaveGuard(
  workoutLogs: readonly WorkoutLog[],
  dateKey: string,
  options?: MainWorkoutSaveGuardOptions
): SaveGuardDecision {
  const editTarget = options?.editTarget ?? null;

  if (editTarget) {
    if (editTarget.type === 'benchmark') {
      return {
        allowed: false,
        mode: 'blocked',
        reason: 'benchmark_modal_required',
        messageHr:
          'Benchmark rezultate moguće je uređivati isključivo kroz Benchmark prozor.',
      };
    }

    if (editTarget.dateKey !== dateKey) {
      return {
        allowed: false,
        mode: 'blocked',
        reason: 'edit_target_mismatch',
        messageHr:
          'Zapis za uređivanje više ne odgovara odabranom datumu. Ponovno otvori aktivnost prije spremanja.',
      };
    }

    const matchedByIdentity = workoutLogs.find(
      l =>
        getCanonicalWorkoutLogIdentity(l) === getCanonicalWorkoutLogIdentity({ ...editTarget, dateKey }) &&
        !isStandaloneTataModeLog(l) &&
        l.status === 'completed'
    );

    if (!matchedByIdentity) {
      return {
        allowed: false,
        mode: 'blocked',
        reason: 'edit_target_mismatch',
        messageHr:
          'Aktivnost za uređivanje se u međuvremenu promijenila ili je zamijenjena drugom aktivnošću. Spremanje je otkazano.',
      };
    }

    if (matchedByIdentity.type === 'benchmark') {
      return {
        allowed: false,
        mode: 'blocked',
        reason: 'benchmark_modal_required',
        messageHr:
          'Benchmark rezultate moguće je uređivati isključivo kroz Benchmark prozor.',
      };
    }

    if (matchedByIdentity.type !== editTarget.type) {
      return {
        allowed: false,
        mode: 'blocked',
        reason: 'edit_target_mismatch',
        messageHr:
          'Tip aktivnosti se u međuvremenu promijenio. Ponovno otvori zapis prije spremanja.',
      };
    }

    return {
      allowed: true,
      mode: 'update_existing',
      existingLog: matchedByIdentity,
    };
  }

  // Modal opened to save a NEW workout: any existing completed activity or Rest Day blocks it.
  const daily = getDailyActivityStatus(workoutLogs, dateKey);
  if (daily.status === 'completed_training') {
    return {
      allowed: false,
      mode: 'blocked',
      reason: 'completed_training',
      messageHr:
        'Za ovaj datum je već završena trening-aktivnost. Novi trening nije moguće spremiti.',
    };
  }
  if (daily.status === 'rest_day') {
    return {
      allowed: false,
      mode: 'blocked',
      reason: 'rest_day',
      messageHr: 'Za ovaj datum je već odabran dan odmora.',
    };
  }

  return { allowed: true, mode: 'create_new' };
}

/**
 * Identity-bound guard for saving a Benchmark result on `dateKey` (today or retroactive)
 * exclusively through `BenchmarkModal`.
 *
 * Rules:
 * - Intentional edit modal (`editTarget != null`): ONLY allows `update_existing` if the exact
 *   bound `(dateKey, workoutId, 'benchmark')` completed benchmark log still exists.
 * - New-benchmark modal (`editTarget == null`): if ANY completed training activity (including
 *   another benchmark, strength, cardio, or Tata Mode) or Rest Day already exists on `dateKey`,
 *   BLOCKS creating a second training activity on that date.
 */
export function evaluateBenchmarkSaveGuard(
  workoutLogs: readonly WorkoutLog[],
  dateKey: string,
  options?: BenchmarkSaveGuardOptions
): SaveGuardDecision {
  const editTarget = options?.editTarget ?? null;

  if (editTarget) {
    if (editTarget.dateKey !== dateKey || editTarget.type !== 'benchmark') {
      return {
        allowed: false,
        mode: 'blocked',
        reason: 'edit_target_mismatch',
        messageHr:
          'Benchmark zapis za uređivanje se u međuvremenu promijenio. Ponovno otvori benchmark prije spremanja.',
      };
    }

    const matchedBenchmark = workoutLogs.find(
      l =>
        getCanonicalWorkoutLogIdentity(l) === getCanonicalWorkoutLogIdentity({ ...editTarget, dateKey }) &&
        l.type === 'benchmark' &&
        l.status === 'completed'
    );

    if (!matchedBenchmark) {
      return {
        allowed: false,
        mode: 'blocked',
        reason: 'edit_target_mismatch',
        messageHr:
          'Benchmark zapis se u međuvremenu promijenio ili više ne postoji. Ponovno otvori benchmark prije spremanja.',
      };
    }

    return {
      allowed: true,
      mode: 'update_existing',
      existingLog: matchedBenchmark,
    };
  }

  const daily = getDailyActivityStatus(workoutLogs, dateKey);
  if (daily.status === 'completed_training') {
    return {
      allowed: false,
      mode: 'blocked',
      reason: 'completed_training',
      messageHr:
        'Za ovaj datum je već završena trening-aktivnost. Novi benchmark nije moguće spremiti.',
    };
  }
  if (daily.status === 'rest_day') {
    return {
      allowed: false,
      mode: 'blocked',
      reason: 'rest_day',
      messageHr: 'Za ovaj datum je već odabran dan odmora.',
    };
  }

  return { allowed: true, mode: 'create_new' };
}

const BENCHMARK_PRIMARY_CATEGORIES: Record<BenchmarkTestId, BalanceCategory> = {
  bench_wall_sit: 'knee_dominant',
  bench_plank: 'anti_extension',
  bench_max_pushups: 'horizontal_push',
  bench_upper_back_hold: 'shoulder_stability',
};

/**
 * Builds a new or updated `benchmark` WorkoutLog preserving stable `workoutId` and `completedAt`
 * when editing an existing benchmark record so XP Engine Lite remains 100% idempotent.
 *
 * Benchmark 2.0 honesty rules:
 * - NEVER fabricates `painRating: 1`, `difficultyFeedback: 'just_right'`, or fake `durationMinutes: 15`.
 * - ONLY valid (or legacy positive) tests are recorded as `completed` in `completedExerciseIds`
 *   and `performedExercises`, so XP stays strictly proportional (max 120 XP at 4/4 valid).
 * - Non-performed tests remain `unconfirmed`; submaximal / modified / pain_stopped tests are marked
 *   `skipped` with their actual attempted value and any recorded `painEvents` preserved.
 */
export function buildBenchmarkWorkoutLog(params: {
  dateKey: string;
  result: BenchmarkResult;
  modeUsed: TataWorkoutMode;
  existingBenchmarkLog?: WorkoutLog;
  nowIso?: string;
  durationMinutes?: number;
}): WorkoutLog {
  const { dateKey, result, modeUsed, existingBenchmarkLog, nowIso, durationMinutes } = params;
  const benchmarkExerciseIds: BenchmarkTestId[] = [...BENCHMARK_TEST_IDS];
  const stableWorkoutId =
    existingBenchmarkLog?.workoutId || `monthly_benchmark_test_${dateKey}`;

  const completedExerciseIds: string[] = [];
  const skippedExerciseIds: string[] = [];
  const summaryParts: string[] = [];

  const performedExercises: PerformedExerciseRecord[] = benchmarkExerciseIds.map(testId => {
    const meta = BENCHMARK_TEST_META[testId];
    const value = getBenchmarkTestValue(result, testId);
    const effectiveQuality = getEffectiveBenchmarkTestQuality(result, testId);
    const assessment = result.testAssessments?.[testId];
    const painEvents = assessment?.painEvent ? [assessment.painEvent] : undefined;
    const projectedPain = painEvents
      ? projectPainEventsToLegacyPainRating(painEvents, false)
      : undefined;

    const isCompletedValid =
      value > 0 &&
      (effectiveQuality === 'valid' || effectiveQuality === 'legacy_unverified');

    if (isCompletedValid) {
      completedExerciseIds.push(testId);
      summaryParts.push(`${meta.shortLabel}: ${formatBenchmarkValue(value, meta.unit)}`);
      return {
        exerciseId: testId,
        name: meta.title,
        status: 'completed',
        plannedSets: 1,
        completedSets: 1,
        actualCount: value,
        ...(meta.isTimed ? { isTimed: true } : {}),
        ...(painEvents ? { painEvents } : {}),
        ...(projectedPain !== undefined
          ? { painRating: projectedPain, painRatingSource: 'projected_from_pain_events' as const }
          : {}),
        activityType: 'strength',
        primaryCategory: BENCHMARK_PRIMARY_CATEGORIES[testId],
      };
    }

    if (effectiveQuality === 'not_performed') {
      return {
        exerciseId: testId,
        name: meta.title,
        status: 'unconfirmed',
        plannedSets: 1,
        ...(meta.isTimed ? { isTimed: true } : {}),
        activityType: 'strength',
        primaryCategory: BENCHMARK_PRIMARY_CATEGORIES[testId],
      };
    }

    // Attempted but not valid for scaling/comparison: submaximal, modified, or pain_stopped
    skippedExerciseIds.push(testId);
    const qLabel = BENCHMARK_QUALITY_LABELS_HR[effectiveQuality];
    summaryParts.push(
      value > 0
        ? `${meta.shortLabel}: ${formatBenchmarkValue(value, meta.unit)} (${qLabel})`
        : `${meta.shortLabel}: ${qLabel}`
    );

    return {
      exerciseId: testId,
      name: meta.title,
      status: 'skipped',
      plannedSets: 1,
      ...(value > 0 ? { actualCount: value } : {}),
      ...(meta.isTimed ? { isTimed: true } : {}),
      ...(painEvents ? { painEvents } : {}),
      ...(projectedPain !== undefined
        ? { painRating: projectedPain, painRatingSource: 'projected_from_pain_events' as const }
        : {}),
      activityType: 'strength',
      primaryCategory: BENCHMARK_PRIMARY_CATEGORIES[testId],
    };
  });

  const noteSuffix = result.notes && result.notes.trim() ? ` ${result.notes.trim()}` : '';
  const summaryCore =
    summaryParts.length > 0 ? summaryParts.join(' | ') : 'Bez valjanih mjerenja';
  const summaryNotes = `Mjesečni Benchmark — ${summaryCore}.${noteSuffix}`;

  const resolvedDuration =
    typeof durationMinutes === 'number' && Number.isFinite(durationMinutes) && durationMinutes > 0
      ? Math.round(durationMinutes)
      : 0;

  if (existingBenchmarkLog) {
    const {
      painRating: _removedPain,
      difficultyFeedback: _removedDifficulty,
      ...restExisting
    } = existingBenchmarkLog;
    return {
      ...restExisting,
      ...(existingBenchmarkLog.sessionId ? { sessionId: existingBenchmarkLog.sessionId } : {}),
      schemaVersion: 2,
      dateKey,
      workoutId: stableWorkoutId,
      type: 'benchmark',
      status: 'completed',
      durationMinutes:
        typeof durationMinutes === 'number' && Number.isFinite(durationMinutes) && durationMinutes >= 0
          ? Math.round(durationMinutes)
          : typeof existingBenchmarkLog.durationMinutes === 'number' &&
              Number.isFinite(existingBenchmarkLog.durationMinutes) &&
              existingBenchmarkLog.durationMinutes >= 0
            ? Math.round(existingBenchmarkLog.durationMinutes)
            : 0,
      userNotes: summaryNotes,
      completedExerciseIds,
      ...(skippedExerciseIds.length > 0 ? { skippedExerciseIds } : { skippedExerciseIds: [] }),
      plannedExerciseIds: benchmarkExerciseIds,
      performedExercises,
    };
  }

  return {
    sessionId: generateWorkoutSessionId(dateKey, stableWorkoutId),
    schemaVersion: 2,
    dateKey,
    workoutId: stableWorkoutId,
    title: 'Mjesečni Benchmark: Test Snage & Izdržljivosti',
    type: 'benchmark',
    status: 'completed',
    completedAt: nowIso || new Date().toISOString(),
    durationMinutes: resolvedDuration,
    userNotes: summaryNotes,
    completedExerciseIds,
    ...(skippedExerciseIds.length > 0 ? { skippedExerciseIds } : {}),
    modeUsed,
    plannedWorkoutId: stableWorkoutId,
    plannedTitle: 'Mjesečni Benchmark: Test Snage & Izdržljivosti',
    plannedType: 'benchmark',
    plannedExerciseIds: benchmarkExerciseIds,
    performedExercises,
  };
}

const WORKOUT_TYPE_LABELS_HR: Record<WorkoutType, string> = {
  strength_a: 'Snaga A',
  strength_b: 'Snaga B',
  strength_c: 'Snaga C',
  strength_d: 'Snaga D',
  benchmark: 'Benchmark test',
  running: 'Trčanje / kardio',
  hip_mobility: 'Mobilnost kukova',
  spine_thoracic: 'Mobilnost kralježnice',
  back_bulletproof: 'Zaštita leđa',
  calisthenics: 'Kalistenika',
  challenge: 'Izazov',
  walking_challenge: 'Izazov hodanja',
  core_challenge: 'Core izazov',
  squat_challenge: 'Čučanj izazov',
  shadow_boxing: 'Shadow boxing',
  bjj_flow: 'BJJ flow',
  animal_flow: 'Animal flow',
  emom: 'EMOM trening',
  pyramid: 'Piramida',
  tabata: 'Tabata',
  isometrics: 'Izometrija',
  recovery_choice: 'Oporavak',
};

export function formatActivityTypeLabelHr(log: WorkoutLog): string {
  if (log.status === 'rest_day') return 'Dan odmora';
  if (isStandaloneTataModeLog(log)) {
    return 'Tata Mode mikro-sesija';
  }
  return WORKOUT_TYPE_LABELS_HR[log.type] || 'Trening';
}

export function formatCompletionTimeZagreb(completedAtIso?: string): string | null {
  if (!completedAtIso || typeof completedAtIso !== 'string') return null;
  const parsed = new Date(completedAtIso);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('hr-HR', {
      timeZone: 'Europe/Zagreb',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(parsed);
  } catch {
    return null;
  }
}

export function formatCompletedLogQuickSummaryHr(log: WorkoutLog): string {
  const parts: string[] = [];
  if (isStandaloneTataModeLog(log)) {
    parts.push(formatMicroCompletionStatusHr(deriveMicroCompletionStatus(log)));
  }
  if (typeof log.durationMinutes === 'number' && log.durationMinutes > 0) {
    parts.push(`${log.durationMinutes} min`);
  }
  const doneCount = Array.isArray(log.completedExerciseIds)
    ? log.completedExerciseIds.length
    : 0;
  const plannedCount = Array.isArray(log.plannedExerciseIds)
    ? log.plannedExerciseIds.length
    : Array.isArray(log.performedExercises)
      ? log.performedExercises.length
      : 0;
  if (doneCount > 0 && plannedCount > 0) {
    parts.push(`${doneCount}/${plannedCount} vježbi`);
  } else if (doneCount > 0) {
    parts.push(`${doneCount} vježbi`);
  } else if (log.sessionConfirmedWithoutExerciseTracking) {
    parts.push('Potvrđena sesija');
  }
  return parts.join(' · ');
}
