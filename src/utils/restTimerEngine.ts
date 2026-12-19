import { PerformedSetRecord, SetStatus } from '../types/workout';

export type RestTimerKind = 'between_sets' | 'between_exercises';

export type RestTimerStatus = 'ready' | 'running' | 'paused' | 'finished';

export const REST_TIMER_PRESETS = [30, 45, 60, 90, 120] as const;
export const DEFAULT_BETWEEN_SETS_REST_SECONDS = 60;
export const DEFAULT_BETWEEN_EXERCISES_REST_SECONDS = 30;

export interface ExerciseSetSavedEvent {
  exerciseId: string;
  setNumber: number;
  previousStatus: SetStatus;
  nextStatus: SetStatus;
  isNewRecord: boolean;
  totalSetSlots: number;
  updatedSets: PerformedSetRecord[];
}

export interface RestTimerState {
  kind: RestTimerKind;
  status: RestTimerStatus;
  durationSeconds: number;
  remainingSeconds: number;
  remainingMs: number;
  deadlineMs: number | null;
  isOpen: boolean;
  finished: boolean;
  completionFired: boolean;
  lastBeepSecond: number;
}

export interface WorkTimerState {
  mode: 'countdown' | 'stopwatch';
  isRunning: boolean;
  defaultDurationSeconds: number;
  remainingSeconds: number;
  remainingMs: number;
  deadlineMs: number | null;
  stopwatchElapsedSeconds: number;
  stopwatchStartMs: number | null;
  autoSavedSec: number | null;
  lastBeepSecond: number;
}

export interface ModalTimersState {
  work: WorkTimerState;
  rest: RestTimerState;
  autoRestEnabled: boolean;
}

export interface TimerTickEffect {
  countdownBeepSecond: number | null;
  workFinished: boolean;
  restFinished: boolean;
}

/**
 * Resolves the manual/display duration for a given rest context.
 * - `between_exercises`: always defaults to 30s.
 * - `between_sets`: uses positive `exerciseRestSeconds`, otherwise 60s.
 *   (When `exerciseRestSeconds === 0`, auto-rest is disabled, while manual start falls back to 60s.)
 */
export function getDefaultRestDurationForKind(
  kind: RestTimerKind,
  exerciseRestSeconds?: number
): number {
  if (kind === 'between_exercises') {
    return DEFAULT_BETWEEN_EXERCISES_REST_SECONDS;
  }
  if (
    typeof exerciseRestSeconds === 'number' &&
    Number.isFinite(exerciseRestSeconds) &&
    exerciseRestSeconds > 0
  ) {
    return Math.round(exerciseRestSeconds);
  }
  return DEFAULT_BETWEEN_SETS_REST_SECONDS;
}

/**
 * Returns true when an exercise explicitly disables automatic rest (`restSeconds === 0`).
 */
export function isAutoRestDisabledForExercise(exerciseRestSeconds?: number): boolean {
  return exerciseRestSeconds === 0;
}

/**
 * Returns true when there is at least one unconfirmed (pending) set slot after `setNumber`
 * within the current `totalSetSlots` schedule.
 */
export function hasNextSetInSchedule(
  setNumber: number,
  totalSetSlots: number,
  updatedSets: readonly PerformedSetRecord[]
): boolean {
  if (!Number.isInteger(setNumber) || !Number.isInteger(totalSetSlots)) return false;
  if (setNumber >= totalSetSlots) return false;

  const savedSetNumbers = new Set<number>();
  for (const row of updatedSets) {
    if (row && Number.isInteger(row.setNumber) && row.status !== 'pending') {
      savedSetNumbers.add(row.setNumber);
    }
  }

  for (let slot = setNumber + 1; slot <= totalSetSlots; slot += 1) {
    if (!savedSetNumbers.has(slot)) {
      return true;
    }
  }

  return false;
}

/**
 * Evaluates all Phase 5.4 rules for automatically starting between-sets rest after saving a set.
 * Returns true ONLY when ALL conditions hold:
 * 1. Auto-rest option is enabled.
 * 2. Exercise uses the Phase 5.3 per-set tracker (never legacy tracker).
 * 3. First-time confirmation of a set as `completed` or `partial` (never skipped, edit, re-save, or delete).
 * 4. There is a next set in the current set schedule (never on the last set).
 * 5. Exercise does not have `restSeconds === 0`.
 * 6. No other timer (work or rest) is currently running.
 */
export function shouldAutoStartRestAfterSet(params: {
  event: ExerciseSetSavedEvent;
  exerciseRestSeconds?: number;
  autoRestEnabled: boolean;
  isUsingPerSetTracker: boolean;
  isWorkTimerRunning: boolean;
  isRestTimerRunning: boolean;
}): boolean {
  const {
    event,
    exerciseRestSeconds,
    autoRestEnabled,
    isUsingPerSetTracker,
    isWorkTimerRunning,
    isRestTimerRunning,
  } = params;

  if (!autoRestEnabled) return false;
  if (!isUsingPerSetTracker) return false;
  if (isAutoRestDisabledForExercise(exerciseRestSeconds)) return false;
  if (isWorkTimerRunning || isRestTimerRunning) return false;

  // Must be first-time confirmation of a new set as completed or partial
  if (!event.isNewRecord) return false;
  if (event.previousStatus !== 'pending') return false;
  if (event.nextStatus !== 'completed' && event.nextStatus !== 'partial') return false;

  return hasNextSetInSchedule(event.setNumber, event.totalSetSlots, event.updatedSets);
}

export function getRestKindLabelHr(kind: RestTimerKind): string {
  return kind === 'between_exercises'
    ? 'Pauza prije sljedeće vježbe'
    : 'Pauza između serija';
}

export function getRestStatusLabelHr(status: RestTimerStatus): string {
  switch (status) {
    case 'running':
      return 'Aktivan';
    case 'paused':
      return 'Pauziran';
    case 'finished':
      return 'Završen';
    case 'ready':
    default:
      return 'Spreman';
  }
}

export function formatRestDurationCompactHr(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe === 120) return '2m';
  return `${safe}s`;
}

export function createInitialRestTimerState(params?: {
  kind?: RestTimerKind;
  exerciseRestSeconds?: number;
  durationSeconds?: number;
  remainingSeconds?: number;
  isOpen?: boolean;
  finished?: boolean;
}): RestTimerState {
  const kind: RestTimerKind = params?.kind ?? 'between_sets';
  const durationSeconds =
    params?.durationSeconds !== undefined && params.durationSeconds > 0
      ? Math.round(params.durationSeconds)
      : getDefaultRestDurationForKind(kind, params?.exerciseRestSeconds);

  const finished = Boolean(params?.finished);
  const rawRemaining =
    params?.remainingSeconds !== undefined
      ? Math.max(0, Math.round(params.remainingSeconds))
      : finished
      ? 0
      : durationSeconds;

  const status: RestTimerStatus = finished
    ? 'finished'
    : rawRemaining < durationSeconds && rawRemaining > 0
    ? 'paused'
    : 'ready';

  return {
    kind,
    status,
    durationSeconds,
    remainingSeconds: finished ? 0 : rawRemaining,
    remainingMs: finished ? 0 : rawRemaining * 1000,
    deadlineMs: null,
    isOpen: Boolean(params?.isOpen),
    finished,
    completionFired: finished,
    lastBeepSecond: -1,
  };
}

export function createInitialWorkTimerState(params: {
  isTimed: boolean;
  isMaxHoldStopwatch: boolean;
  durationSeconds?: number;
  secondsLeft?: number;
  stopwatchElapsed?: number;
  autoSavedSec?: number | null;
}): WorkTimerState {
  const defaultDuration =
    params.durationSeconds && params.durationSeconds > 0
      ? Math.round(params.durationSeconds)
      : 60;
  const remainingSeconds =
    params.secondsLeft !== undefined
      ? Math.max(0, Math.round(params.secondsLeft))
      : params.isTimed
      ? defaultDuration
      : 0;

  return {
    mode: params.isMaxHoldStopwatch ? 'stopwatch' : 'countdown',
    isRunning: false,
    defaultDurationSeconds: defaultDuration,
    remainingSeconds,
    remainingMs: remainingSeconds * 1000,
    deadlineMs: null,
    stopwatchElapsedSeconds: Math.max(0, Math.round(params.stopwatchElapsed ?? 0)),
    stopwatchStartMs: null,
    autoSavedSec: params.autoSavedSec ?? null,
    lastBeepSecond: -1,
  };
}

export function createInitialModalTimersState(params: {
  isTimed: boolean;
  isMaxHoldStopwatch: boolean;
  durationSeconds?: number;
  exerciseRestSeconds?: number;
  autoRestEnabled?: boolean;
}): ModalTimersState {
  return {
    work: createInitialWorkTimerState({
      isTimed: params.isTimed,
      isMaxHoldStopwatch: params.isMaxHoldStopwatch,
      durationSeconds: params.durationSeconds,
    }),
    rest: createInitialRestTimerState({
      kind: 'between_sets',
      exerciseRestSeconds: params.exerciseRestSeconds,
    }),
    autoRestEnabled: params.autoRestEnabled ?? true,
  };
}

/**
 * Pauses the work timer (preserving exact remaining ms for countdown, or exact elapsed sec for stopwatch).
 * Returns the paused state along with any stopwatch elapsed seconds that should be committed.
 */
export function pauseWorkTimerState(
  work: WorkTimerState,
  nowMs: number
): { nextWork: WorkTimerState; commitStopwatchSeconds: number | null } {
  if (!work.isRunning) {
    return { nextWork: work, commitStopwatchSeconds: null };
  }

  if (work.mode === 'stopwatch') {
    const elapsed =
      work.stopwatchStartMs !== null
        ? Math.max(0, Math.floor((nowMs - work.stopwatchStartMs) / 1000))
        : work.stopwatchElapsedSeconds;
    return {
      nextWork: {
        ...work,
        isRunning: false,
        stopwatchElapsedSeconds: elapsed,
        stopwatchStartMs: null,
        lastBeepSecond: -1,
      },
      commitStopwatchSeconds: elapsed > 0 ? elapsed : null,
    };
  }

  const remainingMs =
    work.deadlineMs !== null ? Math.max(0, work.deadlineMs - nowMs) : work.remainingMs;
  const remainingSeconds = Math.max(0, Math.ceil(remainingMs / 1000));

  return {
    nextWork: {
      ...work,
      isRunning: false,
      remainingMs,
      remainingSeconds,
      deadlineMs: null,
      lastBeepSecond: -1,
    },
    commitStopwatchSeconds: null,
  };
}

/**
 * Pauses the rest timer and preserves exact remaining ms/seconds.
 */
export function pauseRestTimerState(rest: RestTimerState, nowMs: number): RestTimerState {
  if (rest.status !== 'running') return rest;

  const remainingMs =
    rest.deadlineMs !== null ? Math.max(0, rest.deadlineMs - nowMs) : rest.remainingMs;
  const remainingSeconds = Math.max(0, Math.ceil(remainingMs / 1000));

  if (remainingMs <= 0) {
    return {
      ...rest,
      status: 'finished',
      remainingMs: 0,
      remainingSeconds: 0,
      deadlineMs: null,
      finished: true,
      completionFired: true,
      lastBeepSecond: -1,
    };
  }

  return {
    ...rest,
    status: 'paused',
    remainingMs,
    remainingSeconds,
    deadlineMs: null,
    finished: false,
    lastBeepSecond: -1,
  };
}

/**
 * Starts or resumes the rest timer in a given context (`between_sets` or `between_exercises`).
 * - Idempotent on rapid double-click when already running in the same kind & same duration without explicit restart.
 * - Mutually exclusive: pauses active work timer (and reports stopwatch seconds to commit).
 */
export function startRestTimer(
  state: ModalTimersState,
  nowMs: number,
  options?: {
    kind?: RestTimerKind;
    durationSeconds?: number;
    /** When true, always restarts from full durationSeconds even if already running. */
    restart?: boolean;
  }
): {
  nextState: ModalTimersState;
  started: boolean;
  commitStopwatchSeconds: number | null;
} {
  const targetKind = options?.kind ?? state.rest.kind;
  const switchingKind = targetKind !== state.rest.kind;
  const explicitDuration =
    options?.durationSeconds !== undefined && options.durationSeconds > 0
      ? Math.round(options.durationSeconds)
      : undefined;

  // Idempotent guard against rapid double-click on Start when already running same context
  if (
    state.rest.status === 'running' &&
    !switchingKind &&
    !options?.restart &&
    (explicitDuration === undefined || explicitDuration === state.rest.durationSeconds)
  ) {
    return { nextState: state, started: false, commitStopwatchSeconds: null };
  }

  // Mutual exclusion: pause active work timer cleanly before starting rest
  const { nextWork, commitStopwatchSeconds } = pauseWorkTimerState(state.work, nowMs);

  const nextDuration = explicitDuration ?? state.rest.durationSeconds;
  const shouldResumeRemaining =
    !switchingKind &&
    !options?.restart &&
    explicitDuration === undefined &&
    state.rest.status === 'paused' &&
    state.rest.remainingMs > 0;

  const startMs = shouldResumeRemaining ? state.rest.remainingMs : nextDuration * 1000;
  const startSeconds = Math.max(1, Math.ceil(startMs / 1000));

  return {
    nextState: {
      ...state,
      work: nextWork,
      rest: {
        kind: targetKind,
        status: 'running',
        durationSeconds: nextDuration,
        remainingSeconds: startSeconds,
        remainingMs: startMs,
        deadlineMs: nowMs + startMs,
        isOpen: true,
        finished: false,
        completionFired: false,
        lastBeepSecond: -1,
      },
    },
    started: true,
    commitStopwatchSeconds,
  };
}

/**
 * Starts or resumes the work timer (countdown or max-hold stopwatch).
 * - Idempotent on rapid double-click when already running.
 * - Mutually exclusive: pauses active rest timer while preserving exact remaining rest time.
 */
export function startWorkTimer(
  state: ModalTimersState,
  nowMs: number
): { nextState: ModalTimersState; started: boolean } {
  if (state.work.isRunning) {
    return { nextState: state, started: false };
  }

  const nextRest = pauseRestTimerState(state.rest, nowMs);

  if (state.work.mode === 'stopwatch') {
    const startMs = nowMs - state.work.stopwatchElapsedSeconds * 1000;
    return {
      nextState: {
        ...state,
        rest: nextRest,
        work: {
          ...state.work,
          isRunning: true,
          stopwatchStartMs: startMs,
          autoSavedSec: null,
          lastBeepSecond: -1,
        },
      },
      started: true,
    };
  }

  const startMs =
    state.work.remainingMs > 0
      ? state.work.remainingMs
      : state.work.defaultDurationSeconds * 1000;
  const startSeconds = Math.max(1, Math.ceil(startMs / 1000));

  return {
    nextState: {
      ...state,
      rest: nextRest,
      work: {
        ...state.work,
        isRunning: true,
        remainingMs: startMs,
        remainingSeconds: startSeconds,
        deadlineMs: nowMs + startMs,
        lastBeepSecond: -1,
      },
    },
    started: true,
  };
}

/**
 * Selects a preset rest duration.
 * - When ready, paused, or finished: updates duration & remaining time cleanly without auto-starting.
 * - When running: restarts live countdown with the newly selected duration.
 */
export function selectRestPresetDuration(
  state: ModalTimersState,
  presetSeconds: number,
  nowMs: number
): ModalTimersState {
  const safeSec = Math.max(1, Math.round(presetSeconds));

  if (state.rest.status === 'running') {
    return {
      ...state,
      rest: {
        ...state.rest,
        durationSeconds: safeSec,
        remainingSeconds: safeSec,
        remainingMs: safeSec * 1000,
        deadlineMs: nowMs + safeSec * 1000,
        isOpen: true,
        finished: false,
        completionFired: false,
        lastBeepSecond: -1,
      },
    };
  }

  return {
    ...state,
    rest: {
      ...state.rest,
      status: 'ready',
      durationSeconds: safeSec,
      remainingSeconds: safeSec,
      remainingMs: safeSec * 1000,
      deadlineMs: null,
      isOpen: true,
      finished: false,
      completionFired: false,
      lastBeepSecond: -1,
    },
  };
}

/**
 * Resets ONLY the rest timer to its currently selected duration (never modifies work timer).
 * Idempotent on rapid double-click.
 */
export function resetRestTimerOnly(state: ModalTimersState): ModalTimersState {
  if (
    state.rest.status === 'ready' &&
    state.rest.remainingSeconds === state.rest.durationSeconds &&
    state.rest.remainingMs === state.rest.durationSeconds * 1000 &&
    state.rest.deadlineMs === null &&
    !state.rest.finished
  ) {
    return state;
  }

  return {
    ...state,
    rest: {
      ...state.rest,
      status: 'ready',
      remainingSeconds: state.rest.durationSeconds,
      remainingMs: state.rest.durationSeconds * 1000,
      deadlineMs: null,
      finished: false,
      completionFired: false,
      lastBeepSecond: -1,
    },
  };
}

/**
 * Skips the rest timer immediately: stops countdown, clears deadline, marks ready (NOT finished,
 * so completion sound/banner never fires), closes the inline rest panel, and unblocks navigation.
 * Idempotent on rapid double-click. Never touches work timer.
 */
export function skipRestTimer(state: ModalTimersState): {
  nextState: ModalTimersState;
  didSkip: boolean;
} {
  if (
    !state.rest.isOpen &&
    state.rest.status === 'ready' &&
    state.rest.deadlineMs === null &&
    !state.rest.finished
  ) {
    return { nextState: state, didSkip: false };
  }

  return {
    nextState: {
      ...state,
      rest: {
        ...state.rest,
        status: 'ready',
        remainingSeconds: state.rest.durationSeconds,
        remainingMs: state.rest.durationSeconds * 1000,
        deadlineMs: null,
        isOpen: false,
        finished: false,
        completionFired: false,
        lastBeepSecond: -1,
      },
    },
    didSkip: true,
  };
}

/**
 * Resets ONLY the work timer (never modifies rest timer).
 */
export function resetWorkTimerOnly(state: ModalTimersState): ModalTimersState {
  return {
    ...state,
    work: {
      ...state.work,
      isRunning: false,
      remainingSeconds: state.work.defaultDurationSeconds,
      remainingMs: state.work.defaultDurationSeconds * 1000,
      deadlineMs: null,
      stopwatchElapsedSeconds: 0,
      stopwatchStartMs: null,
      autoSavedSec: null,
      lastBeepSecond: -1,
    },
  };
}

/**
 * Advances / reconciles active timers against absolute wall-clock `nowMs`.
 * Safe to invoke from interval ticks AND `visibilitychange` handlers without drift or duplicate finish events.
 */
export function tickModalTimers(
  state: ModalTimersState,
  nowMs: number
): { nextState: ModalTimersState; effects: TimerTickEffect } {
  const effects: TimerTickEffect = {
    countdownBeepSecond: null,
    workFinished: false,
    restFinished: false,
  };

  let nextWork = state.work;
  let nextRest = state.rest;
  let changed = false;

  // 1. Reconcile active work timer
  if (state.work.isRunning) {
    if (state.work.mode === 'stopwatch' && state.work.stopwatchStartMs !== null) {
      const elapsed = Math.max(0, Math.floor((nowMs - state.work.stopwatchStartMs) / 1000));
      if (elapsed !== state.work.stopwatchElapsedSeconds) {
        nextWork = { ...state.work, stopwatchElapsedSeconds: elapsed };
        changed = true;
      }
    } else if (state.work.mode === 'countdown' && state.work.deadlineMs !== null) {
      const diffMs = state.work.deadlineMs - nowMs;
      const clampedMs = Math.max(0, diffMs);
      const sec = Math.max(0, Math.ceil(clampedMs / 1000));

      if (sec <= 3 && sec >= 1 && sec !== state.work.lastBeepSecond) {
        effects.countdownBeepSecond = sec;
      }

      if (clampedMs <= 0) {
        effects.workFinished = true;
        nextWork = {
          ...state.work,
          isRunning: false,
          remainingSeconds: 0,
          remainingMs: 0,
          deadlineMs: null,
          lastBeepSecond: -1,
        };
        changed = true;
      } else if (
        sec !== state.work.remainingSeconds ||
        effects.countdownBeepSecond !== null
      ) {
        nextWork = {
          ...state.work,
          remainingSeconds: sec,
          remainingMs: clampedMs,
          lastBeepSecond: effects.countdownBeepSecond ?? state.work.lastBeepSecond,
        };
        changed = true;
      }
    }
  }

  // 2. Reconcile active rest timer (deadline-based; single-fire completion guard)
  if (state.rest.status === 'running' && state.rest.deadlineMs !== null) {
    const diffMs = state.rest.deadlineMs - nowMs;
    const clampedMs = Math.max(0, diffMs);
    const sec = Math.max(0, Math.ceil(clampedMs / 1000));

    if (sec <= 3 && sec >= 1 && sec !== state.rest.lastBeepSecond) {
      effects.countdownBeepSecond = sec;
    }

    if (clampedMs <= 0) {
      if (!state.rest.completionFired) {
        effects.restFinished = true;
      }
      nextRest = {
        ...state.rest,
        status: 'finished',
        remainingSeconds: 0,
        remainingMs: 0,
        deadlineMs: null,
        finished: true,
        completionFired: true,
        lastBeepSecond: -1,
      };
      changed = true;
    } else if (
      sec !== state.rest.remainingSeconds ||
      effects.countdownBeepSecond !== null
    ) {
      nextRest = {
        ...state.rest,
        remainingSeconds: sec,
        remainingMs: clampedMs,
        lastBeepSecond: effects.countdownBeepSecond ?? state.rest.lastBeepSecond,
      };
      changed = true;
    }
  }

  if (!changed) {
    return { nextState: state, effects };
  }

  return {
    nextState: {
      ...state,
      work: nextWork,
      rest: nextRest,
    },
    effects,
  };
}
