import React, { useState, useEffect, useRef } from 'react';
import { useDialogAccessibility } from '../hooks/useDialogAccessibility';
import {
  X,
  Play,
  Pause,
  RotateCcw,
  CheckCircle2,
  ShieldAlert,
  Dumbbell,
  Timer,
  Minus,
  Sun,
  Coffee,
  Volume2,
  VolumeX,
  TrendingUp,
  ChevronLeft,
  ChevronRight,
  SkipForward,
  Circle,
  AlertCircle,
} from 'lucide-react';
import {
  ExerciseExecutionFeedback,
  ExerciseItem,
  LateralityMode,
  PerformedSetRecord,
  PushupRegressionCalibration,
} from '../types/workout';
import type { BenchmarkScaling } from '../utils/benchmarkProgression';
import { PushupCalibrationCard } from './PushupCalibrationCard';
import { useWakeLock } from '../hooks/useWakeLock';
import { soundEffects } from '../utils/soundEffects';
import {
  getEffectiveDailyTarget,
  getPerSetTarget,
  isPerSetAccumulation,
} from '../utils/exerciseTarget';
import {
  ExerciseModalTimerSnapshot,
  getExerciseNavigationBlockState,
  getResolvedExerciseStatus,
  hasLegacyRepsWithoutSets,
  resolveExerciseLaterality,
  ResolvedWorkoutExercise,
  shouldUsePerSetTracker,
} from '../utils/workoutExecution';
import { ExerciseSetTracker } from './ExerciseSetTracker';
import { ExercisePainTracker } from './ExercisePainTracker';
import {
  createInitialModalTimersState,
  createInitialRestTimerState,
  createInitialWorkTimerState,
  DEFAULT_BETWEEN_EXERCISES_REST_SECONDS,
  ExerciseSetSavedEvent,
  formatRestDurationCompactHr,
  getDefaultRestDurationForKind,
  getRestKindLabelHr,
  getRestStatusLabelHr,
  isAutoRestDisabledForExercise,
  ModalTimersState,
  pauseRestTimerState,
  pauseWorkTimerState,
  resetRestTimerOnly,
  resetWorkTimerOnly,
  REST_TIMER_PRESETS,
  RestTimerKind,
  selectRestPresetDuration,
  shouldAutoStartRestAfterSet,
  skipRestTimer,
  startRestTimer,
  startWorkTimer,
  tickModalTimers,
} from '../utils/restTimerEngine';

export interface ExerciseModalProps {
  exercise: ExerciseItem | null;
  isOpen: boolean;
  onClose: () => void;
  isCompleted: boolean;
  isSkipped?: boolean;
  onToggleComplete: (exerciseId: string) => void;
  onToggleSkip?: (exerciseId: string) => void;
  accumulatedReps?: number;
  onUpdateAccumulatedReps?: (exerciseId: string, delta: number) => void;
  onSetExerciseResult?: (exerciseId: string, value: number) => void;
  feedback?: ExerciseExecutionFeedback;
  onUpdateFeedback?: (exerciseId: string, nextFeedback: ExerciseExecutionFeedback) => void;
  sets?: PerformedSetRecord[];
  onUpdateSets?: (exerciseId: string, nextSets: PerformedSetRecord[]) => void;
  laterality?: LateralityMode;
  resolvedExercise?: ResolvedWorkoutExercise | null;
  onNavigateExercise?: (nextExerciseId: string) => void;
  /** Optional initial rest panel open state (defaults to false; used in UI tests). */
  initialRestOpen?: boolean;
  /** Optional initial rest kind (defaults to 'between_sets'; used in UI tests). */
  initialRestKind?: RestTimerKind;
  /** Optional initial structured pain form open state (defaults to false; used in UI tests). */
  initialPainFormOpen?: boolean;
  /** Optional BenchmarkScaling context for inline incline push-up calibration in zone 1–4. */
  benchmarkScaling?: BenchmarkScaling;
  /** Optional current dateKey for calibration timestamps. */
  todayDateKey?: string;
  /** Optional callback to save validated incline push-up calibration. */
  onSavePushupCalibration?: (calibration: PushupRegressionCalibration) => void;
}

const LOW_ZONE_PUSHUP_EXERCISE_IDS = new Set([
  'upper_deep_pushups_handles',
  'pyramid_pushups',
  'emom_pushups_minute',
  'chal_pushups',
  'chal_pushups_micro',
]);

export const ExerciseModal: React.FC<ExerciseModalProps> = ({
  exercise,
  isOpen,
  onClose,
  isCompleted,
  isSkipped = false,
  onToggleComplete,
  onToggleSkip,
  accumulatedReps = 0,
  onUpdateAccumulatedReps,
  onSetExerciseResult,
  feedback,
  onUpdateFeedback,
  sets,
  onUpdateSets,
  laterality,
  resolvedExercise = null,
  onNavigateExercise,
  initialRestOpen = false,
  initialRestKind = 'between_sets',
  initialPainFormOpen = false,
  benchmarkScaling,
  todayDateKey,
  onSavePushupCalibration,
}) => {
  const dialogRef = useDialogAccessibility(isOpen && Boolean(exercise), onClose);
  const isMaxHoldStopwatch = Boolean(
    exercise?.isTimed &&
      (exercise.id.startsWith('bench_') ||
        /maksimalni|max\s*izdr/i.test(`${exercise.name} ${exercise.reps}`))
  );

  // Unified local modal timer state (work countdown/stopwatch + contextual rest timer)
  const [timers, setTimers] = useState<ModalTimersState>(() => {
    const base = createInitialModalTimersState({
      isTimed: Boolean(exercise?.isTimed),
      isMaxHoldStopwatch,
      durationSeconds: exercise?.durationSeconds,
      exerciseRestSeconds: exercise?.restSeconds,
      autoRestEnabled: true,
    });
    if (initialRestOpen || initialRestKind !== 'between_sets') {
      base.rest = createInitialRestTimerState({
        kind: initialRestKind,
        exerciseRestSeconds: exercise?.restSeconds,
        isOpen: initialRestOpen,
      });
    }
    return base;
  });
  const timersRef = useRef<ModalTimersState>(timers);
  timersRef.current = timers;

  const commitTimersState = (next: ModalTimersState) => {
    timersRef.current = next;
    setTimers(next);
  };

  const [soundOn, setSoundOn] = useState<boolean>(true);
  const soundOnRef = useRef<boolean>(soundOn);
  soundOnRef.current = soundOn;

  const isRunning = timers.work.isRunning;
  const secondsLeft = timers.work.remainingSeconds;
  const stopwatchElapsed = timers.work.stopwatchElapsedSeconds;
  const autoSavedSec = timers.work.autoSavedSec;

  const restKind = timers.rest.kind;
  const restStatus = timers.rest.status;
  const restDuration = timers.rest.durationSeconds;
  const restSecondsLeft = timers.rest.remainingSeconds;
  const isRestOpen = timers.rest.isOpen;
  const isRestRunning = timers.rest.status === 'running';
  const restFinished = timers.rest.finished;
  const autoRestEnabled = timers.autoRestEnabled;

  // Local per-modal-session timer memory keyed by exerciseId (never persisted outside open modal)
  const timerCacheRef = useRef<Map<string, ExerciseModalTimerSnapshot>>(new Map());
  const activeExerciseIdRef = useRef<string | null>(exercise?.id ?? null);

  const buildCurrentSnapshot = (state: ModalTimersState): ExerciseModalTimerSnapshot => ({
    secondsLeft: state.work.remainingSeconds,
    stopwatchElapsed: state.work.stopwatchElapsedSeconds,
    autoSavedSec: state.work.autoSavedSec,
    restKind: state.rest.kind,
    restDuration: state.rest.durationSeconds,
    restSecondsLeft: state.rest.remainingSeconds,
    isRestOpen: state.rest.isOpen,
    restFinished: state.rest.finished,
    autoRestEnabled: state.autoRestEnabled,
  });

  const anyTimerRunning = isOpen && (isRunning || isRestRunning);
  const wakeLockActive = useWakeLock(anyTimerRunning);

  useEffect(() => {
    soundEffects.setSoundEnabled(soundOn);
  }, [soundOn]);

  const currentExerciseId = exercise?.id ?? null;
  const currentExerciseIsTimed = Boolean(exercise?.isTimed);
  const currentExerciseDurationSec = exercise?.durationSeconds;
  const currentExerciseRestSec = exercise?.restSeconds;

  // Save/restore paused timer snapshots strictly within the active open modal session; clear on close
  useEffect(() => {
    if (!isOpen) {
      timerCacheRef.current.clear();
      activeExerciseIdRef.current = null;
      const resetState = createInitialModalTimersState({
        isTimed: currentExerciseIsTimed,
        isMaxHoldStopwatch,
        durationSeconds: currentExerciseDurationSec,
        exerciseRestSeconds: currentExerciseRestSec,
        autoRestEnabled: true,
      });
      commitTimersState(resetState);
      soundEffects.stopBackgroundAudioKeepalive();
      return;
    }

    if (!currentExerciseId) return;

    const prevId = activeExerciseIdRef.current;
    if (prevId && prevId !== currentExerciseId) {
      // Never carry running countdown across exercise switch; save paused snapshot for previous exercise
      const now = Date.now();
      const pausedWork = pauseWorkTimerState(timersRef.current.work, now).nextWork;
      const pausedRest = pauseRestTimerState(timersRef.current.rest, now);
      timerCacheRef.current.set(
        prevId,
        buildCurrentSnapshot({
          work: pausedWork,
          rest: pausedRest,
          autoRestEnabled: timersRef.current.autoRestEnabled,
        })
      );
    }

    if (prevId !== currentExerciseId) {
      const cached = timerCacheRef.current.get(currentExerciseId);
      const sessionAutoRest = timersRef.current.autoRestEnabled;

      if (cached) {
        commitTimersState({
          work: createInitialWorkTimerState({
            isTimed: currentExerciseIsTimed,
            isMaxHoldStopwatch,
            durationSeconds: currentExerciseDurationSec,
            secondsLeft: cached.secondsLeft,
            stopwatchElapsed: cached.stopwatchElapsed,
            autoSavedSec: cached.autoSavedSec,
          }),
          rest: createInitialRestTimerState({
            kind: cached.restKind,
            exerciseRestSeconds: currentExerciseRestSec,
            durationSeconds: cached.restDuration,
            remainingSeconds: cached.restSecondsLeft,
            isOpen: cached.isRestOpen,
            finished: cached.restFinished,
          }),
          autoRestEnabled: sessionAutoRest,
        });
      } else {
        const fresh = createInitialModalTimersState({
          isTimed: currentExerciseIsTimed,
          isMaxHoldStopwatch,
          durationSeconds: currentExerciseDurationSec,
          exerciseRestSeconds: currentExerciseRestSec,
          autoRestEnabled: sessionAutoRest,
        });
        commitTimersState(fresh);
      }

      activeExerciseIdRef.current = currentExerciseId;
    }
  }, [
    isOpen,
    currentExerciseId,
    currentExerciseIsTimed,
    currentExerciseDurationSec,
    currentExerciseRestSec,
    isMaxHoldStopwatch,
  ]);

  // Keep background audio keepalive active strictly while any timer runs; clean up on unmount
  useEffect(() => {
    if (anyTimerRunning) {
      soundEffects.startBackgroundAudioKeepalive();
    } else {
      soundEffects.stopBackgroundAudioKeepalive();
    }
    return () => {
      soundEffects.stopBackgroundAudioKeepalive();
    };
  }, [anyTimerRunning]);

  // Single authoritative real-clock loop + visibilitychange reconciliation (zero drift, single-fire finish)
  useEffect(() => {
    if (!isOpen || !anyTimerRunning) return;

    const reconcileWithWallClock = () => {
      const { nextState, effects } = tickModalTimers(timersRef.current, Date.now());
      if (nextState !== timersRef.current) {
        commitTimersState(nextState);
      }
      if (soundOnRef.current) {
        if (effects.countdownBeepSecond !== null) {
          soundEffects.playCountdownBeep();
        }
        if (effects.workFinished) {
          soundEffects.playFinishFanfare();
        }
        if (effects.restFinished) {
          soundEffects.playStartGong();
        }
      }
    };

    const interval = setInterval(reconcileWithWallClock, 200);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        reconcileWithWallClock();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [isOpen, anyTimerRunning]);

  if (!isOpen || !exercise) return null;

  const formatTime = (secs: number) => {
    const safe = Math.max(0, Math.floor(secs));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const commitStopwatchSeconds = (elapsed: number) => {
    if (!isMaxHoldStopwatch || elapsed <= 0) return;
    if (onSetExerciseResult) {
      onSetExerciseResult(exercise.id, elapsed);
    } else if (onUpdateAccumulatedReps && elapsed !== accumulatedReps) {
      onUpdateAccumulatedReps(exercise.id, elapsed - accumulatedReps);
    }
    commitTimersState({
      ...timersRef.current,
      work: {
        ...timersRef.current.work,
        autoSavedSec: elapsed,
      },
    });
  };

  const handleToggleWorkTimer = () => {
    if (soundOnRef.current) soundEffects.unlock();
    const now = Date.now();
    if (timersRef.current.work.isRunning) {
      const { nextWork, commitStopwatchSeconds: elapsedToCommit } = pauseWorkTimerState(
        timersRef.current.work,
        now
      );
      commitTimersState({
        ...timersRef.current,
        work: nextWork,
      });
      if (elapsedToCommit !== null) {
        commitStopwatchSeconds(elapsedToCommit);
      }
      return;
    }

    const { nextState, started } = startWorkTimer(timersRef.current, now);
    if (started) {
      commitTimersState(nextState);
      if (soundOnRef.current) {
        soundEffects.playStartGong();
      }
    }
  };

  const handleResetWorkTimer = () => {
    commitTimersState(resetWorkTimerOnly(timersRef.current));
  };

  const handleStartRest = (
    kind?: RestTimerKind,
    durationSeconds?: number,
    restart: boolean = false
  ) => {
    if (soundOnRef.current) soundEffects.unlock();
    const now = Date.now();
    const { nextState, started, commitStopwatchSeconds: elapsedToCommit } = startRestTimer(
      timersRef.current,
      now,
      { kind, durationSeconds, restart }
    );
    if (started) {
      commitTimersState(nextState);
      if (elapsedToCommit !== null) {
        commitStopwatchSeconds(elapsedToCommit);
      }
      if (soundOnRef.current) {
        soundEffects.playRestTone();
      }
    }
  };

  const handlePauseRest = () => {
    const pausedRest = pauseRestTimerState(timersRef.current.rest, Date.now());
    if (pausedRest !== timersRef.current.rest) {
      commitTimersState({
        ...timersRef.current,
        rest: pausedRest,
      });
    }
  };

  const handleClickPauzaField = () => {
    const currentRest = timersRef.current.rest;
    if (!currentRest.isOpen) {
      const targetDuration =
        currentRest.kind === 'between_sets'
          ? currentRest.durationSeconds
          : getDefaultRestDurationForKind('between_sets', exercise.restSeconds);
      handleStartRest('between_sets', targetDuration, false);
    } else if (currentRest.status === 'running') {
      handlePauseRest();
    } else {
      handleStartRest(currentRest.kind, undefined, currentRest.status === 'finished');
    }
  };

  const handlePrimaryRestAction = () => {
    const currentRest = timersRef.current.rest;
    if (currentRest.status === 'running') {
      handlePauseRest();
    } else if (currentRest.status === 'finished') {
      handleStartRest(currentRest.kind, currentRest.durationSeconds, true);
    } else {
      handleStartRest(currentRest.kind, undefined, false);
    }
  };

  const handleSelectRestPreset = (sec: number) => {
    const nextState = selectRestPresetDuration(timersRef.current, sec, Date.now());
    commitTimersState(nextState);
  };

  const handleResetRestTimer = () => {
    const nextState = resetRestTimerOnly(timersRef.current);
    if (nextState !== timersRef.current) {
      commitTimersState(nextState);
    }
  };

  const handleSkipRestTimer = () => {
    const { nextState, didSkip } = skipRestTimer(timersRef.current);
    if (didSkip) {
      commitTimersState(nextState);
    }
  };

  const handleStartTransitionRest = () => {
    handleStartRest('between_exercises', DEFAULT_BETWEEN_EXERCISES_REST_SECONDS, true);
  };

  const handleToggleAutoRest = () => {
    commitTimersState({
      ...timersRef.current,
      autoRestEnabled: !timersRef.current.autoRestEnabled,
    });
  };

  const isBenchmarkTest = exercise.id.startsWith('bench_');
  const resolvedLaterality: LateralityMode =
    laterality ?? resolvedExercise?.laterality ?? resolveExerciseLaterality(exercise);
  const canUsePerSetTracker = Boolean(onUpdateSets && shouldUsePerSetTracker(exercise));
  const isLegacyRepsLockedForSession =
    canUsePerSetTracker &&
    hasLegacyRepsWithoutSets(
      exercise.id,
      { [exercise.id]: accumulatedReps },
      sets ? { [exercise.id]: sets } : undefined
    );
  const showStructuredSetTracker = canUsePerSetTracker && !isLegacyRepsLockedForSession;

  const effectiveDailyTarget = getEffectiveDailyTarget(exercise);
  const perSetTarget = getPerSetTarget(exercise);
  const showPerSetPills = !isBenchmarkTest && isPerSetAccumulation(exercise) && perSetTarget !== undefined;
  const completedSetsCount =
    showPerSetPills && perSetTarget ? Math.min(exercise.sets, Math.floor(accumulatedReps / perSetTarget)) : 0;

  const isLargeTarget = !isBenchmarkTest && (effectiveDailyTarget || 0) >= 500;
  const quickIncrements = isLargeTarget ? [250, 500, 1000] : [1, 5, 10];
  const decrementStep = isBenchmarkTest ? -1 : isLargeTarget ? -250 : -5;

  const elapsedWorkSeconds = isMaxHoldStopwatch
    ? stopwatchElapsed
    : exercise.isTimed && exercise.durationSeconds
    ? Math.max(0, exercise.durationSeconds - secondsLeft)
    : 0;

  const executionStatus = getResolvedExerciseStatus({
    isCompleted,
    isSkipped: !isCompleted && isSkipped,
  });

  const navBlock = getExerciseNavigationBlockState({
    isWorkTimerRunning: isRunning,
    isRestTimerRunning: isRestRunning,
    previousActiveExerciseId: resolvedExercise?.previousActiveExerciseId ?? null,
    nextActiveExerciseId: resolvedExercise?.nextActiveExerciseId ?? null,
  });

  const showWorkoutNavigation = Boolean(
    resolvedExercise && onNavigateExercise && resolvedExercise.totalCount > 0
  );

  const handleSetSaved = (event: ExerciseSetSavedEvent) => {
    if (
      shouldAutoStartRestAfterSet({
        event,
        exerciseRestSeconds: exercise.restSeconds,
        autoRestEnabled: timersRef.current.autoRestEnabled,
        isUsingPerSetTracker: showStructuredSetTracker,
        isWorkTimerRunning: timersRef.current.work.isRunning,
        isRestTimerRunning: timersRef.current.rest.status === 'running',
      })
    ) {
      const durationSec = getDefaultRestDurationForKind('between_sets', exercise.restSeconds);
      handleStartRest('between_sets', durationSec, true);
    }
  };

  const handleNavigateToExercise = (targetExerciseId: string | null) => {
    if (!targetExerciseId || !onNavigateExercise || navBlock.isBlockedByRunningTimer) return;
    if (isMaxHoldStopwatch && stopwatchElapsed > 0 && autoSavedSec === null) {
      commitStopwatchSeconds(stopwatchElapsed);
    }
    timerCacheRef.current.set(exercise.id, buildCurrentSnapshot(timersRef.current));
    onNavigateExercise(targetExerciseId);
  };

  const pauseActiveTimersAndCommitStopwatch = () => {
    const now = Date.now();
    const { nextWork, commitStopwatchSeconds: liveElapsed } = pauseWorkTimerState(
      timersRef.current.work,
      now
    );
    const nextRest = pauseRestTimerState(timersRef.current.rest, now);

    commitTimersState({
      ...timersRef.current,
      work: nextWork,
      rest: nextRest,
    });

    if (isMaxHoldStopwatch) {
      const finalElapsed = liveElapsed ?? nextWork.stopwatchElapsedSeconds;
      if (
        finalElapsed > 0 &&
        (liveElapsed !== null || nextWork.autoSavedSec === null || accumulatedReps === 0)
      ) {
        commitStopwatchSeconds(finalElapsed);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="exercise-modal-title"
        className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-3xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-800/80 bg-slate-950/50 gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <Dumbbell className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3
                id="exercise-modal-title"
                data-testid="exercise-modal-title"
                className="text-base font-bold text-white leading-tight truncate"
              >
                {exercise.croatianName || exercise.name}
              </h3>
              <div className="flex items-center gap-2 text-xs mt-0.5 flex-wrap">
                <span className="font-mono text-slate-400 truncate max-w-[180px] sm:max-w-[220px]">
                  {exercise.name}
                </span>
                <span className="text-slate-700" aria-hidden="true">·</span>
                <span
                  data-testid="exercise-modal-status"
                  data-status={executionStatus}
                  className={`inline-flex items-center gap-1 font-bold shrink-0 ${
                    executionStatus === 'completed'
                      ? 'text-emerald-400'
                      : executionStatus === 'skipped'
                      ? 'text-rose-300'
                      : 'text-slate-400'
                  }`}
                >
                  {executionStatus === 'completed' ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Odrađeno</span>
                    </>
                  ) : executionStatus === 'skipped' ? (
                    <>
                      <SkipForward className="w-3.5 h-3.5 shrink-0" />
                      <span>Preskočeno</span>
                    </>
                  ) : (
                    <>
                      <Circle className="w-3 h-3 shrink-0" />
                      <span>Nepotvrđeno</span>
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {wakeLockActive && (
              <span
                className="hidden xs:inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 animate-pulse"
                title="Ekran se neće ugasiti dok timer odbrojava"
              >
                <Sun className="w-3 h-3" />
                Upaljen
              </span>
            )}
            <button
              type="button"
              onClick={() => setSoundOn(prev => !prev)}
              className={`w-9 h-9 rounded-full flex items-center justify-center border transition-colors cursor-pointer ${
                soundOn
                  ? 'bg-amber-500/15 border-amber-500/30 text-amber-400'
                  : 'bg-slate-800 border-slate-700 text-slate-500'
              }`}
              title={soundOn ? 'Zvuk 3-2-1 uključen' : 'Zvuk isključen'}
              aria-label={soundOn ? 'Isključi zvuk' : 'Uključi zvuk'}
            >
              {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                pauseActiveTimersAndCommitStopwatch();
                onClose();
              }}
              aria-label="Zatvori vježbu"
              className="w-9 h-9 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Workout Exercise Navigation Bar (Previous / Position / Next) */}
        {showWorkoutNavigation && resolvedExercise && (
          <div className="px-4 sm:px-6 py-2.5 border-b border-slate-800/80 bg-slate-950/75 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="exercise-nav-prev"
                disabled={!navBlock.canGoPrevious}
                onClick={() => handleNavigateToExercise(resolvedExercise.previousActiveExerciseId)}
                className={`min-h-[44px] px-3 rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                  navBlock.canGoPrevious
                    ? 'bg-slate-900 border-slate-700 hover:border-amber-400/60 text-slate-100 hover:text-amber-300 cursor-pointer'
                    : 'bg-slate-950/70 border-slate-800/80 text-slate-600 cursor-not-allowed'
                }`}
              >
                <ChevronLeft className="w-4 h-4 shrink-0" />
                <span>Prethodna</span>
              </button>

              <div className="text-center min-w-0 px-1">
                <div
                  data-testid="exercise-nav-position"
                  className="text-xs font-mono font-extrabold tabular-nums text-amber-300"
                >
                  {resolvedExercise.position} / {resolvedExercise.totalCount}
                </div>
                {resolvedExercise.sectionTitle && (
                  <div className="text-[10px] font-semibold text-slate-400 truncate max-w-[140px] sm:max-w-[200px]">
                    {resolvedExercise.sectionTitle}
                  </div>
                )}
              </div>

              <button
                type="button"
                data-testid="exercise-nav-next"
                disabled={!navBlock.canGoNext}
                onClick={() => handleNavigateToExercise(resolvedExercise.nextActiveExerciseId)}
                className={`min-h-[44px] px-3 rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                  navBlock.canGoNext
                    ? 'bg-slate-900 border-slate-700 hover:border-amber-400/60 text-slate-100 hover:text-amber-300 cursor-pointer'
                    : 'bg-slate-950/70 border-slate-800/80 text-slate-600 cursor-not-allowed'
                }`}
              >
                <span>Sljedeća</span>
                <ChevronRight className="w-4 h-4 shrink-0" />
              </button>
            </div>

            {navBlock.isBlockedByRunningTimer && navBlock.blockReasonHr && (
              <div
                data-testid="exercise-nav-timer-block-msg"
                className="flex items-center justify-center gap-1.5 text-[11px] font-semibold text-amber-300 pt-0.5"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                <span>{navBlock.blockReasonHr}</span>
              </div>
            )}
          </div>
        )}

        {/* Scrollable Body */}
        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
          {/* Summary Pills (Pauza is directly clickable to start inbuilt rest timer) */}
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
            <div className="bg-slate-950/80 border border-slate-800/80 rounded-xl p-3 text-center">
              <span className="text-[10px] uppercase font-bold tracking-wider text-slate-500 block">
                Serije
              </span>
              <span className="text-lg font-bold font-mono text-amber-400">
                {exercise.sets}x
              </span>
            </div>
            <div className="bg-slate-950/80 border border-slate-800/80 rounded-xl p-3 text-center">
              <span className="text-[10px] uppercase font-bold tracking-wider text-slate-500 block">
                Ponavljanja
              </span>
              <span className="text-sm sm:text-base font-bold font-mono text-emerald-400 leading-tight block mt-0.5">
                {exercise.reps}
              </span>
            </div>
            <button
              type="button"
              data-testid="exercise-pauza-summary-btn"
              onClick={handleClickPauzaField}
              className={`rounded-xl p-3 text-center border transition-all cursor-pointer group ${
                isRestRunning
                  ? 'bg-sky-500/20 border-sky-400 shadow-md shadow-sky-500/15'
                  : isRestOpen
                  ? 'bg-sky-950/50 border-sky-500/50'
                  : 'bg-slate-950/80 border-sky-500/35 hover:border-sky-400 hover:bg-sky-950/30'
              }`}
              title="Klikni za otvaranje ili pokretanje ugrađenog timera pauze"
            >
              <span className="text-[10px] uppercase font-bold tracking-wider text-sky-300/80 block">
                {exercise.id.startsWith('emom_') ? 'Pauza (u min)' : 'Pauza'}
              </span>
              <span className="text-lg font-bold font-mono tabular-nums text-sky-400 block leading-tight">
                {isRestRunning
                  ? formatTime(restSecondsLeft)
                  : exercise.restSeconds === 0
                  ? '0s'
                  : exercise.id.startsWith('emom_') && exercise.restSeconds
                  ? `~${exercise.restSeconds}s`
                  : `${getDefaultRestDurationForKind('between_sets', exercise.restSeconds)}s`}
              </span>
              <span className="text-[10px] font-bold text-sky-300 flex items-center justify-center gap-1 mt-0.5">
                <Timer className="w-3 h-3" />
                {isRestRunning
                  ? 'Pauziraj'
                  : exercise.id.startsWith('emom_')
                  ? 'Ostatak min'
                  : 'Pokreni'}
              </span>
            </button>
          </div>

          {/* Compact Contextual Rest Action Strip (auto-rest toggle + manual transition rest trigger) */}
          {(showStructuredSetTracker || Boolean(resolvedExercise?.nextActiveExerciseId)) && (
            <div className="flex items-center justify-between gap-2 flex-wrap">
              {showStructuredSetTracker ? (
                isAutoRestDisabledForExercise(exercise.restSeconds) ? (
                  <span
                    data-testid="auto-rest-disabled-by-exercise"
                    className="text-[11px] font-medium text-slate-400"
                  >
                    Auto-pauza isključena za ovu vježbu (0s)
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="auto-rest-toggle"
                    aria-pressed={autoRestEnabled}
                    onClick={handleToggleAutoRest}
                    className={`min-h-[36px] px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      autoRestEnabled
                        ? 'bg-sky-500/10 border-sky-500/35 text-sky-200 hover:bg-sky-500/20'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Timer className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Auto-pauza nakon serije: {autoRestEnabled ? 'Uključena' : 'Isključena'}
                    </span>
                  </button>
                )
              ) : (
                <span />
              )}

              {resolvedExercise?.nextActiveExerciseId && (
                <button
                  type="button"
                  data-testid="start-transition-rest-btn"
                  onClick={handleStartTransitionRest}
                  className="min-h-[36px] px-3 py-1.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/40 text-indigo-200 text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="Ručno pokreni prijelaznu pauzu prije sljedeće vježbe (30s)"
                >
                  <Coffee className="w-3.5 h-3.5 shrink-0 text-indigo-300" />
                  <span>Pauza prije sljedeće ({DEFAULT_BETWEEN_EXERCISES_REST_SECONDS}s)</span>
                </button>
              )}
            </div>
          )}

          {exercise.targetRpeRange && (
            <div className="flex items-center justify-between gap-2 text-xs text-slate-300 bg-slate-950/60 border border-slate-800/80 rounded-xl px-3.5 py-2">
              <span className="text-slate-400 font-medium">Ciljani napor</span>
              <span className="font-mono font-bold text-amber-300">{exercise.targetRpeRange}</span>
            </div>
          )}

          {exercise.progressionNote && (
            <div className="flex items-center gap-2 text-xs text-emerald-300/95 bg-emerald-950/25 border border-emerald-500/25 rounded-xl px-3.5 py-2.5">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{exercise.progressionNote}</span>
            </div>
          )}

          {/* Inline Contextual Rest Timer Panel */}
          {isRestOpen && (
            <div
              data-testid="contextual-rest-timer-panel"
              data-rest-kind={restKind}
              data-rest-status={restStatus}
              className={`bg-slate-950 rounded-2xl p-4 space-y-3 border animate-in zoom-in-95 duration-150 ${
                restKind === 'between_exercises'
                  ? 'border-indigo-500/45'
                  : 'border-sky-500/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <Coffee
                    className={`w-4 h-4 shrink-0 ${
                      restKind === 'between_exercises' ? 'text-indigo-400' : 'text-sky-400'
                    }`}
                  />
                  <span
                    data-testid="rest-timer-kind-label"
                    className={`text-xs font-bold uppercase tracking-wider truncate ${
                      restKind === 'between_exercises' ? 'text-indigo-300' : 'text-sky-300'
                    }`}
                  >
                    {getRestKindLabelHr(restKind)}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    data-testid="rest-timer-status"
                    className={`text-[11px] font-bold ${
                      restStatus === 'running'
                        ? 'text-sky-300'
                        : restStatus === 'finished'
                        ? 'text-emerald-400'
                        : restStatus === 'paused'
                        ? 'text-amber-300'
                        : 'text-slate-400'
                    }`}
                  >
                    {getRestStatusLabelHr(restStatus)}
                  </span>
                  {wakeLockActive && isRestRunning && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400">
                      <Sun className="w-3 h-3" />
                      <span>Ekran upaljen</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div
                    data-testid="rest-timer-remaining"
                    className="text-3xl font-black font-mono tabular-nums tracking-wider text-white"
                  >
                    {formatTime(restSecondsLeft)}
                  </div>
                  <div
                    data-testid="rest-timer-selected-duration"
                    className="text-[11px] font-mono text-slate-400 mt-0.5"
                  >
                    Odabrano trajanje: {formatRestDurationCompactHr(restDuration)}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    data-testid="rest-timer-primary-btn"
                    onClick={handlePrimaryRestAction}
                    className={`min-h-[44px] px-3.5 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isRestRunning
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                        : restKind === 'between_exercises'
                        ? 'bg-indigo-500 text-white hover:bg-indigo-400'
                        : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                    }`}
                  >
                    {isRestRunning ? (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>Pauziraj</span>
                      </>
                    ) : (
                      <>
                        <Play
                          className={`w-3.5 h-3.5 ${
                            restKind === 'between_exercises' ? 'fill-white' : 'fill-slate-950'
                          }`}
                        />
                        <span>
                          {restStatus === 'paused'
                            ? 'Nastavi'
                            : restStatus === 'finished'
                            ? 'Ponovi'
                            : 'Pokreni'}
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="rest-timer-skip-btn"
                    onClick={handleSkipRestTimer}
                    className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 hover:border-amber-400/50 text-slate-200 hover:text-amber-200 text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                    title="Preskoči pauzu i odmah nastavi"
                  >
                    <SkipForward className="w-3.5 h-3.5" />
                    <span>Preskoči</span>
                  </button>

                  <button
                    type="button"
                    data-testid="rest-timer-reset-btn"
                    onClick={handleResetRestTimer}
                    className="min-h-[44px] min-w-[44px] p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
                    title="Resetiraj pauzu"
                    aria-label="Resetiraj pauzu"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {restFinished && (
                <div
                  data-testid="rest-timer-finished-banner"
                  className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                  <span>Pauza je završena! Spreman si za nastavak.</span>
                </div>
              )}

              {/* Quick rest presets */}
              <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-slate-800/80 flex-wrap">
                <span className="text-[11px] text-slate-400 font-medium">Brzi odabir:</span>
                <div className="flex items-center gap-1">
                  {REST_TIMER_PRESETS.map(sec => (
                    <button
                      key={sec}
                      type="button"
                      data-testid={`rest-preset-${sec}`}
                      onClick={() => handleSelectRestPreset(sec)}
                      className={`min-h-[36px] px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold tabular-nums border transition-colors cursor-pointer ${
                        restDuration === sec
                          ? restKind === 'between_exercises'
                            ? 'bg-indigo-500/20 border-indigo-400/60 text-indigo-200'
                            : 'bg-sky-500/20 border-sky-400/50 text-sky-300'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {formatRestDurationCompactHr(sec)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Open-Ended Benchmark Result Recorder (No Upper Limit) */}
          {isBenchmarkTest && onUpdateAccumulatedReps && (
            <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-amber-300 uppercase tracking-wide block">
                    Rezultat testa (bez gornjeg limita)
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {exercise.isTimed
                      ? 'Upiši ukupno sekundi čistog izdržaja'
                      : 'Upiši maksimalan broj čistih ponavljanja u 1 seriji'}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={9999}
                    value={accumulatedReps === 0 ? '' : accumulatedReps}
                    placeholder="0"
                    onChange={e => {
                      const raw = e.target.value;
                      const parsed = raw === '' ? 0 : Math.max(0, Math.min(9999, parseInt(raw, 10) || 0));
                      if (onSetExerciseResult) {
                        onSetExerciseResult(exercise.id, parsed);
                      } else {
                        onUpdateAccumulatedReps(exercise.id, parsed - accumulatedReps);
                      }
                    }}
                    className="w-20 px-2.5 py-1.5 rounded-xl bg-slate-900 border border-amber-500/40 focus:border-amber-400 outline-none text-right font-mono font-black text-base text-white"
                  />
                  <span className="text-xs font-mono font-bold text-slate-400">
                    {exercise.isTimed ? 's' : 'pon.'}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-center gap-2">
                {quickIncrements.map(val => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => onUpdateAccumulatedReps(exercise.id, val)}
                    className="flex-1 py-2 rounded-xl bg-slate-900 border border-slate-800 hover:border-amber-500/50 text-xs font-bold text-amber-300 transition-colors cursor-pointer"
                  >
                    +{val}{exercise.isTimed ? 's' : ''}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onUpdateAccumulatedReps(exercise.id, -1)}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 hover:border-rose-500/50 text-xs font-bold text-rose-400 transition-colors cursor-pointer"
                  title="Oduzmi 1"
                >
                  <Minus className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Low-zone (1–4) Individual Incline Push-up Calibration Card */}
          {benchmarkScaling &&
            benchmarkScaling.pushupSubZone === 'low_incline' &&
            onSavePushupCalibration &&
            LOW_ZONE_PUSHUP_EXERCISE_IDS.has(exercise.id) && (
              <PushupCalibrationCard
                scaling={benchmarkScaling}
                todayDateKey={todayDateKey || new Date().toISOString().slice(0, 10)}
                onSaveCalibration={onSavePushupCalibration}
              />
            )}

          {/* Phase 5.3: Structured Per-Set, Load, RIR & Laterality Tracker */}
          {showStructuredSetTracker && onUpdateSets && (
            <ExerciseSetTracker
              exercise={exercise}
              laterality={resolvedLaterality}
              sets={sets ?? []}
              onUpdateSets={onUpdateSets}
              onSetSaved={handleSetSaved}
            />
          )}

          {/* Legacy Rep & Set Accumulation Tracker (Daily Targets, Walking/Steps, or Existing Legacy Session) */}
          {!isBenchmarkTest && !showStructuredSetTracker && effectiveDailyTarget && onUpdateAccumulatedReps && (
            <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-4 space-y-3">
              {isLegacyRepsLockedForSession && (
                <div
                  data-testid="legacy-reps-mode-notice"
                  className="flex items-start gap-2 text-[11px] text-amber-200 bg-amber-950/35 border border-amber-500/35 rounded-xl px-3 py-2 leading-relaxed"
                >
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    Ova vježba već ima evidentirana ukupna ponavljanja u ovom treningu. Zbog izbjegavanja duplog brojanja ostaje u dosadašnjem brojaču, dok će u čistoj sesiji biti aktivno detaljno praćenje po serijama.
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-amber-300 uppercase tracking-wide block">
                    {showPerSetPills
                      ? `Ukupna akumulacija (${exercise.sets} serije)`
                      : 'Akumulirano danas'}
                  </span>
                  {showPerSetPills && (
                    <span className="text-[11px] text-slate-400">
                      Odrađene serije: <strong className="text-white">{completedSetsCount} / {exercise.sets}</strong>
                      {' · '}
                      Po seriji: <strong className="text-amber-300">{perSetTarget}{exercise.isTimed ? 's' : ''}</strong>
                    </span>
                  )}
                </div>
                <span className="text-sm font-mono font-bold text-white shrink-0">
                  {accumulatedReps} / {effectiveDailyTarget}{exercise.isTimed ? 's' : ''}
                </span>
              </div>

              {/* Progress bar */}
              <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 to-emerald-500 transition-all duration-300"
                  style={{ width: `${Math.min(100, (accumulatedReps / effectiveDailyTarget) * 100)}%` }}
                />
              </div>

              {/* Per-set interactive pills when multi-set exercise */}
              {showPerSetPills && perSetTarget && (
                <div className="space-y-1.5">
                  <span className="text-[11px] font-semibold text-slate-400 block">
                    Klikni seriju kad je odradiš:
                  </span>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
                    {Array.from({ length: exercise.sets }, (_, idx) => {
                      const setNum = idx + 1;
                      const isSetDone = accumulatedReps >= setNum * perSetTarget;
                      return (
                        <button
                          key={setNum}
                          type="button"
                          onClick={() =>
                            onUpdateAccumulatedReps(
                              exercise.id,
                              isSetDone ? -perSetTarget : perSetTarget
                            )
                          }
                          className={`py-2 px-2 rounded-xl text-xs font-bold border transition-all flex items-center justify-center gap-1 cursor-pointer ${
                            isSetDone
                              ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                              : 'bg-slate-900 border-slate-800 hover:border-amber-500/50 text-slate-200'
                          }`}
                        >
                          {isSetDone ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              <span>Ser. {setNum}</span>
                            </>
                          ) : (
                            <span>
                              S{setNum} (+{perSetTarget}{exercise.isTimed ? 's' : ''})
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Fine-grain Quick Increment Buttons */}
              <div className="flex items-center justify-center gap-2">
                {quickIncrements.map(val => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => onUpdateAccumulatedReps(exercise.id, val)}
                    className="flex-1 py-2 rounded-xl bg-slate-900 border border-slate-800 hover:border-amber-500/50 text-xs font-bold text-amber-300 transition-colors cursor-pointer"
                  >
                    +{val}{exercise.isTimed ? 's' : ''}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onUpdateAccumulatedReps(exercise.id, decrementStep)}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 hover:border-rose-500/50 text-xs font-bold text-rose-400 transition-colors cursor-pointer"
                  title={`Oduzmi ${Math.abs(decrementStep)}`}
                >
                  <Minus className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Timed Exercise Stopwatch with WakeLock */}
          {exercise.isTimed && (
            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-5 text-center space-y-2.5">
              <div className="flex items-center justify-center gap-2 text-slate-400 text-xs font-medium">
                <Timer className="w-4 h-4 text-emerald-400" />
                <span>
                  {isMaxHoldStopwatch
                    ? 'Štoperica za maksimalni izdržaj (od 0 prema gore)'
                    : 'Štoperica za izometriju (WakeLock + 3-2-1 beep)'}
                </span>
              </div>

              {wakeLockActive && isRunning && (
                <div className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  <Sun className="w-3 h-3" />
                  <span>Ekran se ne gasi dok štoperica radi</span>
                </div>
              )}

              <div className="text-4xl font-extrabold font-mono text-white py-1 tracking-wider">
                {formatTime(isMaxHoldStopwatch ? stopwatchElapsed : secondsLeft)}
              </div>

              {isMaxHoldStopwatch && (
                <p className="text-[11px] font-mono text-amber-300">
                  Proteklo trajanje testa: <strong>{elapsedWorkSeconds}s</strong>
                </p>
              )}

              <div className="flex items-center justify-center gap-2.5 pt-1 flex-wrap">
                <button
                  type="button"
                  onClick={handleToggleWorkTimer}
                  className={`px-5 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all cursor-pointer ${
                    isRunning
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  }`}
                >
                  {isRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-slate-950" />}
                  {isRunning ? (isMaxHoldStopwatch ? 'Zaustavi' : 'Pauziraj') : 'Pokreni'}
                </button>
                <button
                  type="button"
                  onClick={handleResetWorkTimer}
                  className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-white cursor-pointer"
                  title="Resetiraj štopericu"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                {exercise.restSeconds !== 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      handleStartRest(
                        'between_sets',
                        getDefaultRestDurationForKind('between_sets', exercise.restSeconds),
                        true
                      )
                    }
                    className="px-3.5 py-2.5 rounded-xl bg-sky-500/15 border border-sky-500/40 text-sky-300 hover:bg-sky-500/25 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                    title="Odmah pokreni pauzu nakon serije"
                  >
                    <Coffee className="w-3.5 h-3.5" />
                    <span>
                      Pauza {getDefaultRestDurationForKind('between_sets', exercise.restSeconds)}s
                    </span>
                  </button>
                )}
              </div>

              {isMaxHoldStopwatch && !isRunning && stopwatchElapsed > 0 && (
                <div className="pt-1 flex flex-col items-center gap-1.5">
                  {autoSavedSec !== null && accumulatedReps === stopwatchElapsed ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[11px] font-bold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Automatski upisano u Benchmark rezultat ({accumulatedReps}s)</span>
                    </span>
                  ) : (
                    (onSetExerciseResult || onUpdateAccumulatedReps) &&
                    stopwatchElapsed !== accumulatedReps && (
                      <button
                        type="button"
                        onClick={() => commitStopwatchSeconds(stopwatchElapsed)}
                        className="px-4 py-2 rounded-xl bg-amber-500/15 border border-amber-500/40 hover:bg-amber-500/25 text-amber-300 text-xs font-extrabold transition-colors cursor-pointer"
                      >
                        Upiši izmjereno vrijeme ({stopwatchElapsed}s)
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          )}

          {/* Description */}
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
              Upute za izvođenje
            </h4>
            <p className="text-sm text-slate-300 leading-relaxed bg-slate-950/40 p-3.5 rounded-xl border border-slate-800/50">
              {exercise.description}
            </p>
          </div>

          {/* Back Friendly Spondylitis Tip */}
          <div className="bg-emerald-950/30 border border-emerald-500/30 rounded-2xl p-4">
            <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs mb-1">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>Savjet za leđa & spondiloartritis</span>
            </div>
            <p className="text-xs text-emerald-200/90 leading-relaxed">
              {exercise.backFriendlyTip}
            </p>
          </div>

          {/* Optional Regression / Progression Cues from Metadata */}
          {((exercise.metadata?.regressions && exercise.metadata.regressions.length > 0) ||
            (exercise.metadata?.progressions && exercise.metadata.progressions.length > 0)) && (
            <div className="text-xs text-slate-400 space-y-1 bg-slate-950/50 border border-slate-800/70 rounded-xl px-3.5 py-2.5">
              {exercise.metadata?.regressions && exercise.metadata.regressions.length > 0 && (
                <div>
                  <span className="text-slate-300 font-semibold">Lakša varijanta: </span>
                  <span>{exercise.metadata.regressions.slice(0, 2).join(' · ')}</span>
                </div>
              )}
              {exercise.metadata?.progressions && exercise.metadata.progressions.length > 0 && (
                <div>
                  <span className="text-slate-300 font-semibold">Sljedeći korak: </span>
                  <span>{exercise.metadata.progressions.slice(0, 2).join(' · ')}</span>
                </div>
              )}
            </div>
          )}

          {/* Optional Per-Exercise Feedback (Phase 3.1 — strictly unselected by default) */}
          {onUpdateFeedback && (
            <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  Procjena ove vježbe (opcionalno)
                </span>
                {(feedback?.rpe !== undefined || feedback?.executionQuality !== undefined) && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateFeedback(exercise.id, {
                        ...feedback,
                        rpe: undefined,
                        executionQuality: undefined,
                      })
                    }
                    className="text-[10px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Očisti RPE/kvalitetu
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-500 leading-snug">
                Opcionalno — služi samo za točnu progresiju ove vježbe. Ništa nije unaprijed odabrano.
              </p>

              {/* Per-exercise RPE */}
              <div className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-400 block">
                  RPE vježbe {feedback?.rpe !== undefined ? `(${feedback.rpe}/10)` : '· nije odabrano'}
                </span>
                <div className="grid grid-cols-10 gap-1">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(val => {
                    const active = feedback?.rpe === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        data-testid={`exercise-rpe-${val}`}
                        aria-pressed={active}
                        onClick={() =>
                          onUpdateFeedback(exercise.id, {
                            ...feedback,
                            rpe: active ? undefined : val,
                          })
                        }
                        className={`py-1.5 rounded-lg border text-xs font-mono font-bold transition-colors cursor-pointer ${
                          active
                            ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {val}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Execution Quality */}
              <div className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-400 block">
                  Kvaliteta izvedbe
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { value: 'clean', label: 'Čisto', activeClass: 'bg-emerald-500/20 border-emerald-400 text-emerald-300' },
                      { value: 'solid', label: 'Solidno', activeClass: 'bg-sky-500/20 border-sky-400 text-sky-300' },
                      { value: 'compromised', label: 'Kompromit.', activeClass: 'bg-rose-500/20 border-rose-400 text-rose-300' },
                    ] as const
                  ).map(opt => {
                    const active = feedback?.executionQuality === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`exercise-quality-${opt.value}`}
                        aria-pressed={active}
                        onClick={() =>
                          onUpdateFeedback(exercise.id, {
                            ...feedback,
                            executionQuality: active ? undefined : opt.value,
                          })
                        }
                        className={`py-1.5 px-2 rounded-lg border text-[11px] font-bold transition-colors cursor-pointer ${
                          active
                            ? opt.activeClass
                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Phase 5.5: Structured per-exercise pain tracking & explicit 0/10 confirmation */}
              <ExercisePainTracker
                exerciseId={exercise.id}
                feedback={feedback}
                onUpdateFeedback={onUpdateFeedback}
                sets={sets}
                initialFormOpen={initialPainFormOpen}
              />
            </div>
          )}

          {/* Muscle Tags */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="text-[11px] text-slate-500 font-medium mr-1">Target:</span>
            {exercise.targetMuscles.map(m => (
              <span
                key={m}
                className="text-[11px] text-slate-300 font-medium"
              >
                {m} <span className="text-slate-700">·</span>
              </span>
            ))}
          </div>
        </div>

        {/* Footer Actions: Mutually-exclusive Completed & Skipped toggles (modal stays open, no auto-advance) */}
        <div className="p-4 border-t border-slate-800/80 bg-slate-950 flex flex-col sm:flex-row items-stretch gap-2.5">
          <button
            type="button"
            data-testid="exercise-toggle-complete-btn"
            onClick={() => {
              pauseActiveTimersAndCommitStopwatch();
              onToggleComplete(exercise.id);
            }}
            className={`flex-1 min-h-[46px] px-4 rounded-xl font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap transition-all cursor-pointer ${
              isCompleted
                ? 'bg-slate-800 text-emerald-400 border border-emerald-500/45 hover:bg-slate-700'
                : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400 shadow-lg shadow-emerald-500/10'
            }`}
          >
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>{isCompleted ? 'Poništi odrađeno' : 'Označi kao odrađeno'}</span>
          </button>

          {onToggleSkip && (
            <button
              type="button"
              data-testid="exercise-toggle-skip-btn"
              onClick={() => {
                pauseActiveTimersAndCommitStopwatch();
                onToggleSkip(exercise.id);
              }}
              className={`min-h-[46px] px-4 rounded-xl font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap border transition-all cursor-pointer ${
                executionStatus === 'skipped'
                  ? 'bg-rose-500/20 text-rose-200 border-rose-400/55 hover:bg-rose-500/30'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-rose-500/45 hover:text-rose-200'
              }`}
            >
              <SkipForward className="w-4 h-4 shrink-0" />
              <span>{executionStatus === 'skipped' ? 'Poništi preskakanje' : 'Preskoči vježbu'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
