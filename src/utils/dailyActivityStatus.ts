import {
  BenchmarkResult,
  TataWorkoutMode,
  WorkoutLog,
  WorkoutType,
} from '../types/workout';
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
  return a.workoutId.localeCompare(b.workoutId);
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

  const mainSlotLog =
    logsForDate.find(
      l =>
        !isStandaloneTataModeLog(l) &&
        (l.status === 'completed' || l.status === 'skipped' || l.status === 'rest_day')
    ) || null;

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

  const restDayLog = logsForDate.find(l => l.status === 'rest_day') || null;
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

  const skippedLog = logsForDate.find(l => l.status === 'skipped') || null;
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

export type SaveGuardDecision =
  | { allowed: true; mode: 'create_new'; existingLog?: undefined }
  | { allowed: true; mode: 'update_existing'; existingLog: WorkoutLog }
  | { allowed: false; mode: 'blocked'; reason: 'completed_training' | 'rest_day' | 'duplicate_id'; messageHr: string };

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
 * Guard for saving a main workout log (today or retroactive calendar date).
 * - If a completed main log already exists on `dateKey`, allows `update_existing` (edit without duplicate rewards).
 * - If another completed training (e.g. standalone Tata Mode) or Rest Day already exists on `dateKey`, blocks creating a second training.
 */
export function evaluateMainWorkoutSaveGuard(
  workoutLogs: readonly WorkoutLog[],
  dateKey: string
): SaveGuardDecision {
  const existingMainCompleted = workoutLogs.find(
    l =>
      l.dateKey === dateKey &&
      !isStandaloneTataModeLog(l) &&
      l.status === 'completed'
  );
  if (existingMainCompleted) {
    return {
      allowed: true,
      mode: 'update_existing',
      existingLog: existingMainCompleted,
    };
  }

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
 * Guard for saving a Benchmark result on `dateKey` (today or retroactive).
 * - If a completed `benchmark` WorkoutLog already exists on `dateKey`, returns `update_existing`
 *   so editing updates the exact same log without duplicating XP, badges, or WorkoutLogs.
 * - If another completed training activity (strength, cardio, Tata Mode) or Rest Day already occupies `dateKey`,
 *   blocks creating a second training activity on that date.
 */
export function evaluateBenchmarkSaveGuard(
  workoutLogs: readonly WorkoutLog[],
  dateKey: string
): SaveGuardDecision {
  const existingBenchmark = workoutLogs.find(
    l =>
      l.dateKey === dateKey &&
      l.type === 'benchmark' &&
      l.status === 'completed'
  );
  if (existingBenchmark) {
    return {
      allowed: true,
      mode: 'update_existing',
      existingLog: existingBenchmark,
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

/**
 * Builds a new or updated `benchmark` WorkoutLog preserving stable `workoutId` and `completedAt`
 * when editing an existing benchmark record so XP Engine Lite remains 100% idempotent.
 */
export function buildBenchmarkWorkoutLog(params: {
  dateKey: string;
  result: BenchmarkResult;
  modeUsed: TataWorkoutMode;
  existingBenchmarkLog?: WorkoutLog;
  nowIso?: string;
}): WorkoutLog {
  const { dateKey, result, modeUsed, existingBenchmarkLog, nowIso } = params;
  const benchmarkExerciseIds = [
    'bench_wall_sit',
    'bench_plank',
    'bench_max_pushups',
    'bench_upper_back_hold',
  ];
  const stableWorkoutId =
    existingBenchmarkLog?.workoutId || `monthly_benchmark_test_${dateKey}`;
  const noteSuffix = result.notes && result.notes.trim() ? ` ${result.notes.trim()}` : '';
  const summaryNotes = `Mjesečni Benchmark — Wall Sit: ${result.wallSitSeconds}s | Plank: ${result.plankSeconds}s | Sklekovi: ${result.maxPushups ?? 0} | W-Hold gornja leđa: ${result.upperBackHoldSeconds ?? 0}s.${noteSuffix}`;

  const performedExercises = [
    {
      exerciseId: 'bench_wall_sit',
      name: 'Wall Sit (Maksimalni izdržaj)',
      status: 'completed' as const,
      plannedSets: 1,
      actualCount: result.wallSitSeconds,
      isTimed: true,
      activityType: 'strength' as const,
      primaryCategory: 'knee_dominant' as const,
    },
    {
      exerciseId: 'bench_plank',
      name: 'Plank na podlakticama (Maksimalni izdržaj)',
      status: 'completed' as const,
      plannedSets: 1,
      actualCount: result.plankSeconds,
      isTimed: true,
      activityType: 'strength' as const,
      primaryCategory: 'anti_extension' as const,
    },
    {
      exerciseId: 'bench_max_pushups',
      name: 'Maksimalni čisti sklekovi (AMRAP)',
      status: 'completed' as const,
      plannedSets: 1,
      actualCount: result.maxPushups ?? 0,
      activityType: 'strength' as const,
      primaryCategory: 'horizontal_push' as const,
    },
    {
      exerciseId: 'bench_upper_back_hold',
      name: 'Prone W-Hold (Maksimalni izdržaj)',
      status: 'completed' as const,
      plannedSets: 1,
      actualCount: result.upperBackHoldSeconds ?? 0,
      isTimed: true,
      activityType: 'strength' as const,
      primaryCategory: 'shoulder_stability' as const,
    },
  ];

  if (existingBenchmarkLog) {
    return {
      ...existingBenchmarkLog,
      dateKey,
      workoutId: stableWorkoutId,
      type: 'benchmark',
      status: 'completed',
      userNotes: summaryNotes,
      completedExerciseIds: benchmarkExerciseIds,
      performedExercises,
    };
  }

  return {
    schemaVersion: 2,
    dateKey,
    workoutId: stableWorkoutId,
    title: 'Mjesečni Benchmark: Test Snage & Izdržljivosti',
    type: 'benchmark',
    status: 'completed',
    completedAt: nowIso || new Date().toISOString(),
    durationMinutes: 15,
    painRating: 1,
    difficultyFeedback: 'just_right',
    userNotes: summaryNotes,
    completedExerciseIds: benchmarkExerciseIds,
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
