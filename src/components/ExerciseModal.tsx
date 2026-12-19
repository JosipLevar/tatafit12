import React, { useState, useEffect, useRef } from 'react';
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
} from '../types/workout';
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
}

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
}) => {
  // Isometric work timer state (countdown for fixed holds, count-up from 0:00 for max-hold benchmarks)
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [stopwatchElapsed, setStopwatchElapsed] = useState<number>(0);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const workEndTimeRef = useRef<number>(0);
  const stopwatchStartTimeRef = useRef<number>(0);
  const lastWorkBeepRef = useRef<number>(-1);

  // Inline rest ("Pauza") timer state
  const [restDuration, setRestDuration] = useState<number>(45);
  const [restSecondsLeft, setRestSecondsLeft] = useState<number>(45);
  const [isRestOpen, setIsRestOpen] = useState<boolean>(false);
  const [isRestRunning, setIsRestRunning] = useState<boolean>(false);
  const [restFinished, setRestFinished] = useState<boolean>(false);
  const restEndTimeRef = useRef<number>(0);
  const lastRestBeepRef = useRef<number>(-1);

  const [soundOn, setSoundOn] = useState<boolean>(true);
  const [autoSavedSec, setAutoSavedSec] = useState<number | null>(null);

  // Local per-modal-session timer memory keyed by exerciseId (never persisted outside open modal)
  const timerCacheRef = useRef<Map<string, ExerciseModalTimerSnapshot>>(new Map());
  const activeExerciseIdRef = useRef<string | null>(null);
  const latestTimerSnapshotRef = useRef<ExerciseModalTimerSnapshot>({
    secondsLeft: 0,
    stopwatchElapsed: 0,
    autoSavedSec: null,
    restSecondsLeft: 45,
    restDuration: 45,
    isRestOpen: false,
    restFinished: false,
  });

  latestTimerSnapshotRef.current = {
    secondsLeft,
    stopwatchElapsed,
    autoSavedSec,
    restSecondsLeft,
    restDuration,
    isRestOpen,
    restFinished,
  };

  const isMaxHoldStopwatch = Boolean(
    exercise?.isTimed &&
      (exercise.id.startsWith('bench_') ||
        /maksimalni|max\s*izdr/i.test(`${exercise.name} ${exercise.reps}`))
  );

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
      setIsRunning(false);
      setIsRestRunning(false);
      workEndTimeRef.current = 0;
      stopwatchStartTimeRef.current = 0;
      restEndTimeRef.current = 0;
      lastWorkBeepRef.current = -1;
      lastRestBeepRef.current = -1;
      soundEffects.stopBackgroundAudioKeepalive();
      return;
    }

    if (!currentExerciseId) return;

    const prevId = activeExerciseIdRef.current;
    if (prevId && prevId !== currentExerciseId) {
      timerCacheRef.current.set(prevId, { ...latestTimerSnapshotRef.current });
    }

    if (prevId !== currentExerciseId) {
      const cached = timerCacheRef.current.get(currentExerciseId);
      setIsRunning(false);
      setIsRestRunning(false);
      workEndTimeRef.current = 0;
      stopwatchStartTimeRef.current = 0;
      restEndTimeRef.current = 0;
      lastWorkBeepRef.current = -1;
      lastRestBeepRef.current = -1;

      if (cached) {
        setSecondsLeft(cached.secondsLeft);
        setStopwatchElapsed(cached.stopwatchElapsed);
        setAutoSavedSec(cached.autoSavedSec);
        setRestDuration(cached.restDuration);
        setRestSecondsLeft(cached.restSecondsLeft);
        setIsRestOpen(cached.isRestOpen);
        setRestFinished(cached.restFinished);
      } else {
        const workSec = currentExerciseDurationSec || 60;
        const defaultRest =
          currentExerciseRestSec && currentExerciseRestSec > 0 ? currentExerciseRestSec : 45;
        setSecondsLeft(currentExerciseIsTimed ? workSec : 0);
        setStopwatchElapsed(0);
        setAutoSavedSec(null);
        setRestDuration(defaultRest);
        setRestSecondsLeft(defaultRest);
        setIsRestOpen(false);
        setRestFinished(false);
      }

      activeExerciseIdRef.current = currentExerciseId;
    }
  }, [
    isOpen,
    currentExerciseId,
    currentExerciseIsTimed,
    currentExerciseDurationSec,
    currentExerciseRestSec,
  ]);

  // Keep background audio keepalive active while any timer runs
  useEffect(() => {
    if (anyTimerRunning) {
      soundEffects.startBackgroundAudioKeepalive();
    } else {
      soundEffects.stopBackgroundAudioKeepalive();
    }
    return () => {
      if (!anyTimerRunning) {
        soundEffects.stopBackgroundAudioKeepalive();
      }
    };
  }, [anyTimerRunning]);

  // Real-clock loop for isometric work timer (count-up for max-hold benchmarks, countdown for fixed holds)
  useEffect(() => {
    if (!isOpen || !isRunning) return;
    const interval = setInterval(() => {
      if (isMaxHoldStopwatch) {
        if (stopwatchStartTimeRef.current <= 0) return;
        const elapsed = Math.max(0, Math.floor((Date.now() - stopwatchStartTimeRef.current) / 1000));
        setStopwatchElapsed(elapsed);
        return;
      }

      if (workEndTimeRef.current <= 0) return;
      const diffMs = workEndTimeRef.current - Date.now();
      const sec = Math.max(0, Math.ceil(diffMs / 1000));

      if (sec <= 3 && sec >= 1 && sec !== lastWorkBeepRef.current) {
        lastWorkBeepRef.current = sec;
        soundEffects.playCountdownBeep();
      }

      if (sec > 0) {
        setSecondsLeft(sec);
      } else {
        setSecondsLeft(0);
        setIsRunning(false);
        workEndTimeRef.current = 0;
        lastWorkBeepRef.current = -1;
        soundEffects.playFinishFanfare();
      }
    }, 200);

    return () => clearInterval(interval);
  }, [isOpen, isRunning, isMaxHoldStopwatch]);

  // Real-clock loop for inline rest ("Pauza") timer
  useEffect(() => {
    if (!isOpen || !isRestRunning) return;
    const interval = setInterval(() => {
      if (restEndTimeRef.current <= 0) return;
      const diffMs = restEndTimeRef.current - Date.now();
      const sec = Math.max(0, Math.ceil(diffMs / 1000));

      if (sec <= 3 && sec >= 1 && sec !== lastRestBeepRef.current) {
        lastRestBeepRef.current = sec;
        soundEffects.playCountdownBeep();
      }

      if (sec > 0) {
        setRestSecondsLeft(sec);
      } else {
        setRestSecondsLeft(0);
        setIsRestRunning(false);
        setRestFinished(true);
        restEndTimeRef.current = 0;
        lastRestBeepRef.current = -1;
        soundEffects.playStartGong();
      }
    }, 200);

    return () => clearInterval(interval);
  }, [isOpen, isRestRunning]);

  if (!isOpen || !exercise) return null;

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const getLiveStopwatchElapsed = () => {
    if (!isMaxHoldStopwatch) return 0;
    if (isRunning && stopwatchStartTimeRef.current > 0) {
      return Math.max(0, Math.floor((Date.now() - stopwatchStartTimeRef.current) / 1000));
    }
    return stopwatchElapsed;
  };

  const commitStopwatchSeconds = (elapsed: number) => {
    if (!isMaxHoldStopwatch || elapsed <= 0) return;
    if (onSetExerciseResult) {
      onSetExerciseResult(exercise.id, elapsed);
    } else if (onUpdateAccumulatedReps && elapsed !== accumulatedReps) {
      onUpdateAccumulatedReps(exercise.id, elapsed - accumulatedReps);
    }
    setAutoSavedSec(elapsed);
  };

  const handleToggleWorkTimer = () => {
    soundEffects.unlock();
    if (isMaxHoldStopwatch) {
      if (isRunning) {
        const elapsed =
          stopwatchStartTimeRef.current > 0
            ? Math.max(0, Math.floor((Date.now() - stopwatchStartTimeRef.current) / 1000))
            : stopwatchElapsed;
        setStopwatchElapsed(elapsed);
        setIsRunning(false);
        stopwatchStartTimeRef.current = 0;
        commitStopwatchSeconds(elapsed);
      } else {
        if (isRestRunning) {
          setIsRestRunning(false);
          restEndTimeRef.current = 0;
        }
        setAutoSavedSec(null);
        stopwatchStartTimeRef.current = Date.now() - stopwatchElapsed * 1000;
        soundEffects.playStartGong();
        setIsRunning(true);
      }
      return;
    }

    if (isRunning) {
      const rem = workEndTimeRef.current > 0
        ? Math.max(0, Math.ceil((workEndTimeRef.current - Date.now()) / 1000))
        : secondsLeft;
      setSecondsLeft(rem);
      setIsRunning(false);
      workEndTimeRef.current = 0;
    } else {
      // Pause rest timer if switching back to work
      if (isRestRunning) {
        setIsRestRunning(false);
        restEndTimeRef.current = 0;
      }
      const startFrom = secondsLeft > 0 ? secondsLeft : (exercise.durationSeconds || 60);
      setSecondsLeft(startFrom);
      workEndTimeRef.current = Date.now() + startFrom * 1000;
      lastWorkBeepRef.current = -1;
      soundEffects.playStartGong();
      setIsRunning(true);
    }
  };

  const handleResetWorkTimer = () => {
    setIsRunning(false);
    workEndTimeRef.current = 0;
    stopwatchStartTimeRef.current = 0;
    lastWorkBeepRef.current = -1;
    setStopwatchElapsed(0);
    setAutoSavedSec(null);
    setSecondsLeft(exercise.durationSeconds || 60);
  };

  const startRestCountdown = (secondsToUse: number) => {
    soundEffects.unlock();
    // Pause work timer if currently running (preserving & auto-saving elapsed max-hold time)
    if (isRunning) {
      if (isMaxHoldStopwatch && stopwatchStartTimeRef.current > 0) {
        const elapsed = Math.max(0, Math.floor((Date.now() - stopwatchStartTimeRef.current) / 1000));
        setStopwatchElapsed(elapsed);
        stopwatchStartTimeRef.current = 0;
        commitStopwatchSeconds(elapsed);
      }
      setIsRunning(false);
      workEndTimeRef.current = 0;
    }
    setIsRestOpen(true);
    setRestFinished(false);
    setRestSecondsLeft(secondsToUse);
    restEndTimeRef.current = Date.now() + secondsToUse * 1000;
    lastRestBeepRef.current = -1;
    soundEffects.playRestTone();
    setIsRestRunning(true);
  };

  const handleClickPauzaField = () => {
    if (!isRestOpen) {
      const baseRest = restSecondsLeft > 0 ? restSecondsLeft : restDuration;
      startRestCountdown(baseRest);
    } else if (isRestRunning) {
      const rem = restEndTimeRef.current > 0
        ? Math.max(0, Math.ceil((restEndTimeRef.current - Date.now()) / 1000))
        : restSecondsLeft;
      setRestSecondsLeft(rem);
      setIsRestRunning(false);
      restEndTimeRef.current = 0;
    } else {
      const startFrom = restSecondsLeft > 0 ? restSecondsLeft : restDuration;
      startRestCountdown(startFrom);
    }
  };

  const handleSelectRestPreset = (sec: number) => {
    setRestDuration(sec);
    startRestCountdown(sec);
  };

  const handleResetRestTimer = () => {
    setIsRestRunning(false);
    setRestFinished(false);
    restEndTimeRef.current = 0;
    lastRestBeepRef.current = -1;
    setRestSecondsLeft(restDuration);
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

  const handleNavigateToExercise = (targetExerciseId: string | null) => {
    if (!targetExerciseId || !onNavigateExercise || navBlock.isBlockedByRunningTimer) return;
    if (isMaxHoldStopwatch && stopwatchElapsed > 0 && autoSavedSec === null) {
      commitStopwatchSeconds(stopwatchElapsed);
    }
    timerCacheRef.current.set(exercise.id, {
      secondsLeft,
      stopwatchElapsed,
      autoSavedSec,
      restSecondsLeft,
      restDuration,
      isRestOpen,
      restFinished,
    });
    onNavigateExercise(targetExerciseId);
  };

  const pauseActiveTimersAndCommitStopwatch = () => {
    if (isMaxHoldStopwatch) {
      const finalElapsed = getLiveStopwatchElapsed();
      if (finalElapsed > 0 && (isRunning || autoSavedSec === null || accumulatedReps === 0)) {
        commitStopwatchSeconds(finalElapsed);
      }
      setStopwatchElapsed(finalElapsed);
      stopwatchStartTimeRef.current = 0;
    } else if (isRunning && workEndTimeRef.current > 0) {
      const rem = Math.max(0, Math.ceil((workEndTimeRef.current - Date.now()) / 1000));
      setSecondsLeft(rem);
      workEndTimeRef.current = 0;
    }
    if (isRestRunning && restEndTimeRef.current > 0) {
      const rem = Math.max(0, Math.ceil((restEndTimeRef.current - Date.now()) / 1000));
      setRestSecondsLeft(rem);
      restEndTimeRef.current = 0;
    }
    setIsRunning(false);
    setIsRestRunning(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-t-3xl sm:rounded-3xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-800/80 bg-slate-950/50 gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <Dumbbell className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3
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
              onClick={handleClickPauzaField}
              className={`rounded-xl p-3 text-center border transition-all cursor-pointer group ${
                isRestRunning
                  ? 'bg-sky-500/20 border-sky-400 shadow-md shadow-sky-500/15'
                  : isRestOpen
                  ? 'bg-sky-950/50 border-sky-500/50'
                  : 'bg-slate-950/80 border-sky-500/35 hover:border-sky-400 hover:bg-sky-950/30'
              }`}
              title="Klikni za pokretanje ugrađenog timera pauze"
            >
              <span className="text-[10px] uppercase font-bold tracking-wider text-sky-300/80 block">
                {exercise.id.startsWith('emom_') ? 'Pauza (u min)' : 'Pauza'}
              </span>
              <span className="text-lg font-bold font-mono text-sky-400 block leading-tight">
                {isRestRunning
                  ? formatTime(restSecondsLeft)
                  : exercise.restSeconds && exercise.restSeconds > 0
                  ? exercise.id.startsWith('emom_')
                    ? `~${exercise.restSeconds}s`
                    : `${exercise.restSeconds}s`
                  : 'Slobodno'}
              </span>
              <span className="text-[10px] font-bold text-sky-300 flex items-center justify-center gap-1 mt-0.5">
                <Timer className="w-3 h-3" />
                {isRestRunning
                  ? 'Pauziraj'
                  : exercise.id.startsWith('emom_')
                  ? 'Ostatak min'
                  : 'Pokreni ⏱️'}
              </span>
            </button>
          </div>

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

          {/* Inline Inbuilt Rest ("Pauza") Timer Panel directly under Pauza field */}
          {isRestOpen && (
            <div className="bg-slate-950 border border-sky-500/40 rounded-2xl p-4 space-y-3 animate-in zoom-in-95 duration-150">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Coffee className="w-4 h-4 text-sky-400" />
                  <span className="text-xs font-bold uppercase tracking-wider text-sky-300">
                    Timer Pauze (3-2-1 signal)
                  </span>
                </div>
                {wakeLockActive && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                    <Sun className="w-3 h-3" />
                    Ekran upaljen
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="text-3xl font-black font-mono tracking-wider text-white">
                  {restFinished ? (
                    <span className="text-emerald-400 text-xl font-extrabold">
                      Pauza gotova! Kreni 💪
                    </span>
                  ) : (
                    formatTime(restSecondsLeft)
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleClickPauzaField}
                    className={`px-3.5 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isRestRunning
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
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
                        <Play className="w-3.5 h-3.5 fill-slate-950" />
                        <span>{restFinished ? 'Ponovi' : 'Nastavi'}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleResetRestTimer}
                    className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-white"
                    title="Resetiraj pauzu"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Quick rest presets */}
              <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-800/80 flex-wrap">
                <span className="text-[11px] text-slate-400 font-medium">Brzi odabir:</span>
                <div className="flex items-center gap-1">
                  {[30, 45, 60, 90, 120].map(sec => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => handleSelectRestPreset(sec)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold border transition-colors ${
                        restDuration === sec
                          ? 'bg-sky-500/20 border-sky-400/50 text-sky-300'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {sec === 120 ? '2m' : `${sec}s`}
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

          {/* Phase 5.3: Structured Per-Set, Load, RIR & Laterality Tracker */}
          {showStructuredSetTracker && onUpdateSets && (
            <ExerciseSetTracker
              exercise={exercise}
              laterality={resolvedLaterality}
              sets={sets ?? []}
              onUpdateSets={onUpdateSets}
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
                {exercise.restSeconds && exercise.restSeconds > 0 && (
                  <button
                    type="button"
                    onClick={() => startRestCountdown(exercise.restSeconds || 45)}
                    className="px-3.5 py-2.5 rounded-xl bg-sky-500/15 border border-sky-500/40 text-sky-300 hover:bg-sky-500/25 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                    title="Odmah pokreni pauzu nakon serije"
                  >
                    <Coffee className="w-3.5 h-3.5" />
                    <span>Pauza {exercise.restSeconds}s</span>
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
                {(feedback?.rpe !== undefined ||
                  feedback?.executionQuality !== undefined ||
                  feedback?.painRating !== undefined) && (
                  <button
                    type="button"
                    onClick={() => onUpdateFeedback(exercise.id, {})}
                    className="text-[10px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Očisti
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
                <div className="grid grid-cols-6 gap-1">
                  {[5, 6, 7, 8, 9, 10].map(val => {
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

              {/* Per-exercise pain confirmation */}
              <div className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-400 block">
                  Osjećaj zglobova / leđa tijekom vježbe
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { value: 1, label: 'Bez boli', activeClass: 'bg-emerald-500/20 border-emerald-400 text-emerald-300' },
                      { value: 2, label: 'Blaga (2)', activeClass: 'bg-amber-500/20 border-amber-400 text-amber-300' },
                      { value: 3, label: 'Nelagoda (3+)', activeClass: 'bg-rose-500/20 border-rose-400 text-rose-300' },
                    ] as const
                  ).map(opt => {
                    const active = feedback?.painRating === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        data-testid={`exercise-pain-${opt.value}`}
                        aria-pressed={active}
                        onClick={() =>
                          onUpdateFeedback(exercise.id, {
                            ...feedback,
                            painRating: active ? undefined : opt.value,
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
