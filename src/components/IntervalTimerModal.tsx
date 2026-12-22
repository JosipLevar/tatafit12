import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useDialogAccessibility } from '../hooks/useDialogAccessibility';
import {
  X,
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  SkipForward,
  Clock,
  Zap,
  CheckCircle2,
  Sun,
  Edit3,
  Dumbbell,
  Layers,
} from 'lucide-react';
import { soundEffects } from '../utils/soundEffects';
import { useWakeLock } from '../hooks/useWakeLock';
import { DailyWorkout, ExerciseItem, TataWorkoutMode } from '../types/workout';
import { transformExerciseForMode } from '../utils/exerciseTarget';

export type TimerTabMode = 'workout' | 'manual' | 'presets';
export type PresetType = 'emom' | 'rounds' | 'tabata';

interface IntervalTimerModalProps {
  isOpen: boolean;
  onClose: () => void;
  workout: DailyWorkout;
  initialSectionId?: string | null;
  tataWorkoutMode?: TataWorkoutMode;
  isVolumeReduced?: boolean;
  onRecordBenchmarkSeconds?: (exerciseId: string, seconds: number) => void;
}

interface WorkoutIntervalStep {
  index: number;
  minuteNumber: number;
  totalMinutes: number;
  roundNumber: number;
  totalRounds: number;
  exercise: ExerciseItem;
  workSeconds: number;
  restSeconds: number;
  stepTitle: string;
}

export const IntervalTimerModal: React.FC<IntervalTimerModalProps> = ({
  isOpen,
  onClose,
  workout,
  initialSectionId = null,
  tataWorkoutMode = 'standard',
  isVolumeReduced = false,
  onRecordBenchmarkSeconds,
}) => {
  const [tabMode, setTabMode] = useState<TimerTabMode>('workout');
  const [soundOn, setSoundOn] = useState<boolean>(true);
  const [voiceCuesOn, setVoiceCuesOn] = useState<boolean>(true);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isFinished, setIsFinished] = useState<boolean>(false);
  const [recordedNotice, setRecordedNotice] = useState<string | null>(null);
  const wakeLockActive = useWakeLock(isOpen && isRunning);
  const lastSpokenSecRef = useRef<number>(-1);

  const speakVoiceCue = (text: string) => {
    if (!voiceCuesOn || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'hr-HR';
      utterance.rate = 1.05;
      utterance.pitch = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const hrVoice = voices.find(v => v.lang.startsWith('hr') || v.lang.startsWith('bs') || v.lang.startsWith('sr'));
      if (hrVoice) utterance.voice = hrVoice;
      window.speechSynthesis.speak(utterance);
    } catch (e) {
      console.warn('Voice cue error:', e);
    }
  };

  const [selectedSectionId, setSelectedSectionId] = useState<string>(initialSectionId || 'all');

  useEffect(() => {
    if (isOpen) {
      setSelectedSectionId(initialSectionId || 'all');
    }
  }, [isOpen, initialSectionId]);

  const fullBonusExercise: ExerciseItem | null = useMemo(() => {
    if (tataWorkoutMode === 'full' && workout.type !== 'recovery_choice' && workout.type !== 'benchmark') {
      return {
        id: `full_bonus_${workout.dateKey}`,
        name: 'Full Bonus: Gornja leđa (Prone W-T), Kuk & Stopalo',
        croatianName: 'Full Bonus: Gornja leđa, kuk & stopalo',
        sets: 2,
        reps: '60s po bloku',
        targetCount: 120,
        isTimed: true,
        durationSeconds: 60,
        tempo: 'Polagano uz duboko disanje',
        restSeconds: 45,
        description: 'Završni Full Mode blok za gornja leđa (Prone W-T), kontrolu desnog kuka i stopala.',
        backFriendlyTip: 'Bez opterećenja donjih leđa.',
        targetMuscles: ['Gornja leđa', 'Desni kuk', 'Kontrola stopala'],
      };
    }
    return null;
  }, [tataWorkoutMode, workout.type, workout.dateKey]);

  const adaptSets = (ex: ExerciseItem): number => {
    return transformExerciseForMode(ex, tataWorkoutMode, isVolumeReduced, workout.type).sets || 1;
  };

  const workoutSteps: WorkoutIntervalStep[] = useMemo(() => {
    const isMicro = tataWorkoutMode === 'micro';
    let targetExercises: ExerciseItem[];

    if (selectedSectionId === 'sec_full_bonus' && fullBonusExercise) {
      targetExercises = [fullBonusExercise];
    } else if (isMicro && workout.microExercises && workout.microExercises.length > 0) {
      targetExercises = workout.microExercises;
    } else if (selectedSectionId !== 'all' && workout.sections) {
      const sec = workout.sections.find(s => s.id === selectedSectionId);
      targetExercises = sec && sec.exercises.length > 0 ? sec.exercises : workout.exercises;
    } else {
      targetExercises = [
        ...workout.exercises,
        ...(fullBonusExercise ? [fullBonusExercise] : []),
      ];
    }

    if (workout.type === 'emom' && selectedSectionId !== 'sec_full_bonus') {
      const emomPool = fullBonusExercise && selectedSectionId === 'all'
        ? targetExercises.filter(e => e.id !== fullBonusExercise.id)
        : targetExercises;
      const exercisesCount = Math.max(1, emomPool.length);
      const rounds = isVolumeReduced ? 3 : tataWorkoutMode === 'full' ? 5 : 4;
      const totalSteps = exercisesCount * rounds;
      const steps: WorkoutIntervalStep[] = [];

      for (let i = 0; i < totalSteps; i++) {
        const exIdx = i % exercisesCount;
        const currentRound = Math.floor(i / exercisesCount) + 1;
        const ex = emomPool[exIdx];

        steps.push({
          index: i,
          minuteNumber: i + 1,
          totalMinutes: totalSteps,
          roundNumber: currentRound,
          totalRounds: rounds,
          exercise: ex,
          workSeconds: 60,
          restSeconds: 0,
          stepTitle: ex.croatianName || ex.name,
        });
      }

      if (fullBonusExercise && selectedSectionId === 'all') {
        for (let s = 1; s <= fullBonusExercise.sets; s++) {
          steps.push({
            index: steps.length,
            minuteNumber: steps.length + 1,
            totalMinutes: totalSteps + fullBonusExercise.sets,
            roundNumber: s,
            totalRounds: fullBonusExercise.sets,
            exercise: fullBonusExercise,
            workSeconds: 60,
            restSeconds: 45,
            stepTitle: `${fullBonusExercise.croatianName} (Serija ${s}/${fullBonusExercise.sets})`,
          });
        }
      }
      return steps;
    }

    if (workout.type === 'tabata' && selectedSectionId !== 'sec_full_bonus') {
      const tabataPool = fullBonusExercise && selectedSectionId === 'all'
        ? targetExercises.filter(e => e.id !== fullBonusExercise.id)
        : targetExercises;
      const roundsPerExercise = isVolumeReduced ? 3 : tataWorkoutMode === 'full' ? 5 : 4;
      const steps: WorkoutIntervalStep[] = [];

      tabataPool.forEach(ex => {
        const workSec = ex.durationSeconds || 20;
        const restSec = ex.restSeconds !== undefined ? ex.restSeconds : 10;
        for (let r = 1; r <= roundsPerExercise; r++) {
          steps.push({
            index: steps.length,
            minuteNumber: steps.length + 1,
            totalMinutes: 0,
            roundNumber: r,
            totalRounds: roundsPerExercise,
            exercise: ex,
            workSeconds: workSec,
            restSeconds: restSec,
            stepTitle: `${ex.croatianName || ex.name} (Tabata ${r}/${roundsPerExercise})`,
          });
        }
      });

      if (fullBonusExercise && selectedSectionId === 'all') {
        for (let s = 1; s <= fullBonusExercise.sets; s++) {
          steps.push({
            index: steps.length,
            minuteNumber: steps.length + 1,
            totalMinutes: 0,
            roundNumber: s,
            totalRounds: fullBonusExercise.sets,
            exercise: fullBonusExercise,
            workSeconds: 60,
            restSeconds: 45,
            stepTitle: `${fullBonusExercise.croatianName} (Serija ${s}/${fullBonusExercise.sets})`,
          });
        }
      }

      return steps.map(st => ({ ...st, totalMinutes: steps.length }));
    }

    if (workout.type === 'shadow_boxing') {
      const steps: WorkoutIntervalStep[] = [];
      let roundCounter = 1;
      const totalRounds = targetExercises.reduce((sum, ex) => sum + (ex.sets || 1), 0);

      targetExercises.forEach(ex => {
        const sets = ex.sets || 1;
        for (let s = 0; s < sets; s++) {
          steps.push({
            index: steps.length,
            minuteNumber: roundCounter,
            totalMinutes: totalRounds,
            roundNumber: roundCounter,
            totalRounds,
            exercise: ex,
            workSeconds: ex.durationSeconds || 180,
            restSeconds: ex.restSeconds ?? 60,
            stepTitle: sets > 1
              ? `${ex.croatianName || ex.name} (${s + 1}/${sets})`
              : ex.croatianName || ex.name,
          });
          roundCounter++;
        }
      });
      return steps;
    }

    // Standard, Isometrics, Pyramid, Animal Flow, Spine & Hip, Benchmark:
    // Prolazi kroz svaku seriju svake vježbe u zadanom režimu
    const steps: WorkoutIntervalStep[] = [];
    targetExercises.forEach(ex => {
      const setsCount = adaptSets(ex);
      const workSec = ex.durationSeconds || (ex.isTimed ? 45 : 40);
      const restSec = ex.restSeconds !== undefined ? ex.restSeconds : 45;

      for (let s = 1; s <= setsCount; s++) {
        steps.push({
          index: steps.length,
          minuteNumber: steps.length + 1,
          totalMinutes: 0, // popunjava se ispod
          roundNumber: s,
          totalRounds: setsCount,
          exercise: ex,
          workSeconds: workSec,
          restSeconds: restSec,
          stepTitle: setsCount > 1
            ? `${ex.croatianName || ex.name} (Serija ${s}/${setsCount})`
            : ex.croatianName || ex.name,
        });
      }
    });

    return steps.map(st => ({ ...st, totalMinutes: steps.length }));
  }, [workout, selectedSectionId, tataWorkoutMode, isVolumeReduced, fullBonusExercise]);

  const estimateSectionMinutes = (secExercises: ExerciseItem[]): number => {
    if (workout.type === 'emom') {
      const rounds = isVolumeReduced ? 3 : tataWorkoutMode === 'full' ? 5 : 4;
      return secExercises.length * rounds;
    }
    if (workout.type === 'tabata') {
      const rounds = isVolumeReduced ? 3 : tataWorkoutMode === 'full' ? 5 : 4;
      return Math.max(1, Math.round((secExercises.length * rounds * 30) / 60));
    }
    const totalSec = secExercises.reduce((acc, ex) => {
      const sets = adaptSets(ex);
      const work = ex.durationSeconds || 40;
      const rest = ex.restSeconds ?? 30;
      return acc + sets * (work + rest);
    }, 0);
    return Math.max(1, Math.round(totalSec / 60));
  };

  const [currentStepIndex, setCurrentStepIndex] = useState<number>(0);
  const [secondsLeft, setSecondsLeft] = useState<number>(60);
  const [phase, setPhase] = useState<'work' | 'rest'>('work');

  const [manualWorkMinutes, setManualWorkMinutes] = useState<number>(1);
  const [manualWorkSeconds, setManualWorkSeconds] = useState<number>(0);
  const [manualRestSeconds, setManualRestSeconds] = useState<number>(20);
  const [manualRoundsTotal, setManualRoundsTotal] = useState<number>(16);
  const [manualCurrentRound, setManualCurrentRound] = useState<number>(1);

  const [presetType, setPresetType] = useState<PresetType>('emom');
  const [presetTotalRounds, setPresetTotalRounds] = useState<number>(16);
  const [presetCurrentRound, setPresetCurrentRound] = useState<number>(1);

  const isRunningRef = useRef<boolean>(isRunning);
  const targetEndTimeRef = useRef<number>(0);
  const countUpStartTimeRef = useRef<number>(0);
  const lastBeepSecondRef = useRef<number>(-1);

  isRunningRef.current = isRunning;

  useEffect(() => {
    soundEffects.setSoundEnabled(soundOn);
  }, [soundOn]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && isRunningRef.current) {
        syncWithRealClock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [currentStepIndex, phase, tabMode, isRunning]);

  useEffect(() => {
    handleReset();
  }, [selectedSectionId, tabMode, workout, tataWorkoutMode, isVolumeReduced]);

  useEffect(() => {
    return () => {
      soundEffects.stopBackgroundAudioKeepalive();
    };
  }, []);

  const currentStep = workoutSteps[currentStepIndex] || workoutSteps[0];
  const nextStep = workoutSteps[currentStepIndex + 1];
  const isStepCountUp =
    tabMode === 'workout' &&
    phase === 'work' &&
    Boolean(currentStep?.exercise?.isTimed && currentStep?.exercise?.id?.startsWith('bench_'));

  const getIntervalDuration = (): number => {
    if (tabMode === 'workout') {
      if (phase === 'work') return currentStep?.workSeconds || 60;
      return currentStep?.restSeconds ?? 30;
    } else if (tabMode === 'manual') {
      const workTotal = manualWorkMinutes * 60 + manualWorkSeconds;
      return phase === 'work' ? Math.max(5, workTotal) : manualRestSeconds;
    } else {
      if (presetType === 'emom') return 60;
      if (presetType === 'rounds') return phase === 'work' ? 180 : 60;
      return phase === 'work' ? 20 : 10;
    }
  };

  const syncWithRealClock = () => {
    if (!isRunningRef.current) return;
    if (isStepCountUp) {
      if (countUpStartTimeRef.current <= 0) return;
      const elapsed = Math.max(0, Math.floor((Date.now() - countUpStartTimeRef.current) / 1000));
      setSecondsLeft(elapsed);
      return;
    }
    if (targetEndTimeRef.current <= 0) return;
    const now = Date.now();
    const remainingMs = targetEndTimeRef.current - now;
    const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));

    if (remainingSec > 0) {
      setSecondsLeft(remainingSec);
    } else {
      handleIntervalCompleted();
    }
  };

  useEffect(() => {
    let timerId: any = null;

    if (isRunning && !isFinished) {
      timerId = setInterval(() => {
        if (isStepCountUp) {
          if (countUpStartTimeRef.current <= 0) return;
          const elapsed = Math.max(0, Math.floor((Date.now() - countUpStartTimeRef.current) / 1000));
          setSecondsLeft(elapsed);
          return;
        }

        if (targetEndTimeRef.current <= 0) return;
        const now = Date.now();
        const diffMs = targetEndTimeRef.current - now;
        const sec = Math.max(0, Math.ceil(diffMs / 1000));

        if (sec === 30 && lastSpokenSecRef.current !== 30 && getIntervalDuration() >= 50) {
          lastSpokenSecRef.current = 30;
          speakVoiceCue('Pola minute');
        }

        if (sec <= 3 && sec >= 1 && sec !== lastBeepSecondRef.current) {
          lastBeepSecondRef.current = sec;
          soundEffects.playCountdownBeep();
        }

        if (sec > 0) {
          setSecondsLeft(sec);
        } else {
          lastBeepSecondRef.current = -1;
          lastSpokenSecRef.current = -1;
          handleIntervalCompleted();
        }
      }, 250);
    }

    return () => {
      if (timerId) clearInterval(timerId);
    };
  }, [
    isRunning,
    isFinished,
    isStepCountUp,
    currentStepIndex,
    phase,
    tabMode,
    workoutSteps,
    manualCurrentRound,
    manualRoundsTotal,
    presetCurrentRound,
    presetTotalRounds,
    voiceCuesOn
  ]);

  const finishWorkoutTimer = () => {
    soundEffects.playFinishFanfare();
    speakVoiceCue('Trening završen! Odličan posao tata.');
    setIsFinished(true);
    setIsRunning(false);
    soundEffects.stopBackgroundAudioKeepalive();
  };

  const handleIntervalCompleted = () => {
    lastSpokenSecRef.current = -1;
    if (tabMode === 'workout') {
      const restDur = currentStep?.restSeconds ?? 0;

      if (phase === 'work' && restDur > 0 && currentStepIndex + 1 <= workoutSteps.length) {
        soundEffects.playRestTone();
        speakVoiceCue('Odmor');
        setPhase('rest');
        setSecondsLeft(restDur);
        countUpStartTimeRef.current = 0;
        targetEndTimeRef.current = Date.now() + restDur * 1000;
      } else if (currentStepIndex + 1 < workoutSteps.length) {
        soundEffects.playStartGong();
        const nextIdx = currentStepIndex + 1;
        const nextStepObj = workoutSteps[nextIdx];
        const nextIsCountUp = Boolean(
          nextStepObj?.exercise?.isTimed && nextStepObj?.exercise?.id?.startsWith('bench_')
        );
        setCurrentStepIndex(nextIdx);
        setPhase('work');
        if (nextIsCountUp) {
          setSecondsLeft(0);
          targetEndTimeRef.current = 0;
          countUpStartTimeRef.current = Date.now();
        } else {
          const workDur = nextStepObj?.workSeconds || 60;
          setSecondsLeft(workDur);
          countUpStartTimeRef.current = 0;
          targetEndTimeRef.current = Date.now() + workDur * 1000;
        }
        if (workout.type === 'emom') {
          speakVoiceCue(`Minuta ${nextIdx + 1}. ${nextStepObj.stepTitle}`);
        } else {
          speakVoiceCue(`${nextStepObj.stepTitle}. Kreni!`);
        }
      } else {
        finishWorkoutTimer();
      }
    } else if (tabMode === 'manual') {
      if (phase === 'work' && manualRestSeconds > 0) {
        soundEffects.playRestTone();
        setPhase('rest');
        setSecondsLeft(manualRestSeconds);
        targetEndTimeRef.current = Date.now() + manualRestSeconds * 1000;
      } else {
        advanceManualRound();
      }
    } else {
      if (presetType === 'emom') {
        if (presetCurrentRound < presetTotalRounds) {
          soundEffects.playStartGong();
          setPresetCurrentRound(prev => prev + 1);
          setSecondsLeft(60);
          targetEndTimeRef.current = Date.now() + 60 * 1000;
        } else {
          finishWorkoutTimer();
        }
      } else {
        if (phase === 'work') {
          soundEffects.playRestTone();
          setPhase('rest');
          const restTime = presetType === 'rounds' ? 60 : 10;
          setSecondsLeft(restTime);
          targetEndTimeRef.current = Date.now() + restTime * 1000;
        } else if (presetCurrentRound < presetTotalRounds) {
          soundEffects.playStartGong();
          setPresetCurrentRound(prev => prev + 1);
          setPhase('work');
          const workTime = presetType === 'rounds' ? 180 : 20;
          setSecondsLeft(workTime);
          targetEndTimeRef.current = Date.now() + workTime * 1000;
        } else {
          finishWorkoutTimer();
        }
      }
    }
  };

  const advanceManualRound = () => {
    if (manualCurrentRound < manualRoundsTotal) {
      soundEffects.playStartGong();
      setManualCurrentRound(prev => prev + 1);
      setPhase('work');
      const workTotal = Math.max(5, manualWorkMinutes * 60 + manualWorkSeconds);
      setSecondsLeft(workTotal);
      targetEndTimeRef.current = Date.now() + workTotal * 1000;
    } else {
      finishWorkoutTimer();
    }
  };

  const handleStart = () => {
    soundEffects.unlock();
    soundEffects.startBackgroundAudioKeepalive();

    if (!isRunning && !isFinished) {
      soundEffects.playStartGong();
      if (tabMode === 'workout') {
        const title = workout.type === 'emom'
          ? `Minuta 1. ${currentStep?.stepTitle || ''}. Kreni!`
          : `${currentStep?.stepTitle || 'Trening'}. Kreni!`;
        speakVoiceCue(title);
      } else {
        speakVoiceCue('Kreni!');
      }
    }

    if (isStepCountUp) {
      countUpStartTimeRef.current = Date.now() - secondsLeft * 1000;
      targetEndTimeRef.current = 0;
      lastBeepSecondRef.current = -1;
      setIsRunning(true);
      return;
    }

    const duration = secondsLeft > 0 ? secondsLeft : getIntervalDuration();
    setSecondsLeft(duration);
    targetEndTimeRef.current = Date.now() + duration * 1000;
    countUpStartTimeRef.current = 0;
    lastBeepSecondRef.current = -1;
    setIsRunning(true);
  };

  const recordCurrentBenchmarkHold = () => {
    if (!isStepCountUp || !currentStep?.exercise?.id?.startsWith('bench_') || !onRecordBenchmarkSeconds) {
      return;
    }
    const elapsed =
      isRunningRef.current && countUpStartTimeRef.current > 0
        ? Math.max(0, Math.floor((Date.now() - countUpStartTimeRef.current) / 1000))
        : secondsLeft;
    if (elapsed > 0) {
      onRecordBenchmarkSeconds(currentStep.exercise.id, elapsed);
      setRecordedNotice(`${currentStep.stepTitle}: ${elapsed}s`);
    }
  };

  const handlePause = () => {
    recordCurrentBenchmarkHold();
    setIsRunning(false);
    soundEffects.stopBackgroundAudioKeepalive();
  };

  const dialogRef = useDialogAccessibility(isOpen, () => {
    handlePause();
    onClose();
  });

  const handleReset = () => {
    setIsRunning(false);
    setIsFinished(false);
    setRecordedNotice(null);
    soundEffects.stopBackgroundAudioKeepalive();
    targetEndTimeRef.current = 0;
    countUpStartTimeRef.current = 0;
    lastBeepSecondRef.current = -1;

    if (tabMode === 'workout') {
      setCurrentStepIndex(0);
      setPhase('work');
      const first = workoutSteps[0];
      const firstIsCountUp = Boolean(
        first?.exercise?.isTimed && first?.exercise?.id?.startsWith('bench_')
      );
      setSecondsLeft(firstIsCountUp ? 0 : (first?.workSeconds || 60));
    } else if (tabMode === 'manual') {
      setManualCurrentRound(1);
      setPhase('work');
      const workTotal = Math.max(5, manualWorkMinutes * 60 + manualWorkSeconds);
      setSecondsLeft(workTotal);
    } else {
      setPresetCurrentRound(1);
      setPhase('work');
      if (presetType === 'emom') setSecondsLeft(60);
      else if (presetType === 'rounds') setSecondsLeft(180);
      else setSecondsLeft(20);
    }
  };

  const handleSkipNext = () => {
    if (isFinished) return;
    recordCurrentBenchmarkHold();
    lastBeepSecondRef.current = -1;
    handleIntervalCompleted();
  };

  if (!isOpen) return null;

  const formatTime = (totalSec: number) => {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m > 0 ? `${m}:` : '0:'}${s < 10 ? `0${s}` : s}`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="interval-timer-title"
        className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-2xl flex flex-col space-y-4 max-h-[95vh] overflow-y-auto"
      >

        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center font-bold shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 id="interval-timer-title" className="text-base font-extrabold text-white">Trening Timer</h3>
                {wakeLockActive && (
                  <span className="flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 animate-pulse">
                    <Sun className="w-3 h-3 text-emerald-400" />
                    Ekran upaljen
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Usklađen s današnjim treningom ({tataWorkoutMode.toUpperCase()} režim)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setVoiceCuesOn(!voiceCuesOn)}
              className={`px-2.5 py-1.5 rounded-xl flex items-center gap-1.5 transition-colors border text-[11px] font-bold ${
                voiceCuesOn
                  ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40'
                  : 'bg-slate-800 text-slate-500 border-slate-700'
              }`}
              title={voiceCuesOn ? 'Glasovno navođenje uključeno (HR)' : 'Glasovno navođenje isključeno'}
              aria-label={voiceCuesOn ? 'Isključi glasovno navođenje' : 'Uključi glasovno navođenje'}
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>Glas</span>
            </button>
            <button
              onClick={() => setSoundOn(!soundOn)}
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors border ${
                soundOn
                  ? 'bg-amber-500/20 text-amber-400 border-amber-500/30'
                  : 'bg-slate-800 text-slate-500 border-slate-700'
              }`}
              title={soundOn ? 'Zvučni tonovi uključeni' : 'Zvučni tonovi isključeni'}
              aria-label={soundOn ? 'Isključi zvučne tonove' : 'Uključi zvučne tonove'}
            >
              {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                handlePause();
                onClose();
              }}
              aria-label="Zatvori timer"
              className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-950 border border-slate-800 rounded-2xl">
          <button
            type="button"
            onClick={() => {
              if (isRunning) handlePause();
              setTabMode('workout');
            }}
            className={`py-2 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all ${
              tabMode === 'workout'
                ? 'bg-amber-500 text-slate-950 shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Dumbbell className="w-3.5 h-3.5" />
            <span>Trening Dana</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (isRunning) handlePause();
              setTabMode('manual');
            }}
            className={`py-2 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all ${
              tabMode === 'manual'
                ? 'bg-amber-500 text-slate-950 shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>Ručni Unos</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (isRunning) handlePause();
              setTabMode('presets');
            }}
            className={`py-2 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition-all ${
              tabMode === 'presets'
                ? 'bg-amber-500 text-slate-950 shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Predlošci</span>
          </button>
        </div>

        {/* Tab 1: Današnji Trening - Section Filter Controls */}
        {tabMode === 'workout' && workout.sections && workout.sections.length > 0 && tataWorkoutMode !== 'micro' && !isRunning && !isFinished && (
          <div className="space-y-1.5 bg-slate-950/80 p-2.5 rounded-2xl border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400 px-1">
              <span className="font-semibold flex items-center gap-1">
                <Layers className="w-3.5 h-3.5 text-amber-400" />
                Odabir sekcije za timer:
              </span>
              <span className="text-[11px] font-mono text-amber-300">
                {workoutSteps.length} {workout.type === 'emom' ? 'minuta' : 'intervala'}
              </span>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                onClick={() => setSelectedSectionId('all')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all border ${
                  selectedSectionId === 'all'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                }`}
              >
                Cijeli Trening ({estimateSectionMinutes(workout.exercises)}m)
              </button>
              {workout.sections.map((sec, idx) => (
                <button
                  key={sec.id}
                  onClick={() => setSelectedSectionId(sec.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all border ${
                    selectedSectionId === sec.id
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  Sekcija {idx + 1} ({estimateSectionMinutes(sec.exercises)}m)
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Tab 2: Manual Config Controls */}
        {tabMode === 'manual' && !isRunning && !isFinished && (
          <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[11px] text-slate-400 font-semibold block mb-1">Rad (min)</label>
                <input
                  type="number"
                  min="0"
                  max="60"
                  value={manualWorkMinutes}
                  onChange={e => setManualWorkMinutes(Math.max(0, parseInt(e.target.value) || 0))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-center font-mono font-bold text-white text-sm focus:border-amber-400 outline-none"
                />
              </div>

              <div>
                <label className="text-[11px] text-slate-400 font-semibold block mb-1">Rad (sek)</label>
                <input
                  type="number"
                  min="0"
                  max="59"
                  step="5"
                  value={manualWorkSeconds}
                  onChange={e => setManualWorkSeconds(Math.max(0, Math.min(59, parseInt(e.target.value) || 0)))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-center font-mono font-bold text-white text-sm focus:border-amber-400 outline-none"
                />
              </div>

              <div>
                <label className="text-[11px] text-slate-400 font-semibold block mb-1">Odmor (sek)</label>
                <input
                  type="number"
                  min="0"
                  max="180"
                  step="5"
                  value={manualRestSeconds}
                  onChange={e => setManualRestSeconds(Math.max(0, parseInt(e.target.value) || 0))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-center font-mono font-bold text-white text-sm focus:border-amber-400 outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/60">
              <span className="text-xs text-slate-400 font-medium">Ukupno rundi:</span>
              <div className="flex items-center gap-1.5">
                {[8, 12, 16, 20].map(r => (
                  <button
                    key={r}
                    onClick={() => setManualRoundsTotal(r)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-colors border ${
                      manualRoundsTotal === r
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                    }`}
                  >
                    {r}x
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: Presets Config */}
        {tabMode === 'presets' && !isRunning && !isFinished && (
          <div className="grid grid-cols-3 gap-2">
            <button
              onClick={() => {
                setPresetType('emom');
                setPresetTotalRounds(16);
                setSecondsLeft(60);
              }}
              className={`p-3 rounded-2xl border text-center transition-all ${
                presetType === 'emom'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <div className="text-xs font-bold">EMOM</div>
              <div className="text-[11px] text-slate-400 mt-0.5">16 min (1m krug)</div>
            </button>

            <button
              onClick={() => {
                setPresetType('rounds');
                setPresetTotalRounds(5);
                setSecondsLeft(180);
              }}
              className={`p-3 rounded-2xl border text-center transition-all ${
                presetType === 'rounds'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <div className="text-xs font-bold">Boks Runde</div>
              <div className="text-[11px] text-slate-400 mt-0.5">5x 3m + 1m odmor</div>
            </button>

            <button
              onClick={() => {
                setPresetType('tabata');
                setPresetTotalRounds(8);
                setSecondsLeft(20);
              }}
              className={`p-3 rounded-2xl border text-center transition-all ${
                presetType === 'tabata'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <div className="text-xs font-bold">Tabata</div>
              <div className="text-[11px] text-slate-400 mt-0.5">8x 20s / 10s</div>
            </button>
          </div>
        )}

        {/* Timer Main Screen Display */}
        <div className="bg-slate-950 border border-slate-800 rounded-3xl p-5 sm:p-6 text-center relative overflow-hidden flex flex-col items-center justify-center min-h-[260px] shadow-inner">

          <div className={`absolute w-48 h-48 rounded-full blur-3xl opacity-20 transition-all ${
            phase === 'rest'
              ? 'bg-sky-500'
              : tabMode === 'workout' && workout.type === 'tabata'
              ? 'bg-rose-500'
              : tabMode === 'workout' && workout.type === 'emom'
              ? 'bg-amber-500'
              : 'bg-emerald-500'
          }`} />

          {isFinished ? (
            <div className="space-y-3 z-10 animate-in zoom-in-95 duration-200">
              <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto border border-emerald-500/30">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              <div>
                <h4 className="text-2xl font-black text-white">Vrijeme Isteklo! 🔔</h4>
                <p className="text-xs text-slate-400 mt-1 max-w-xs mx-auto">
                  Sjajno odrađeno! Tvoj intervalni blok treninga je uspješno završen.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3 z-10 w-full">

              <div className="flex items-center justify-center gap-2 flex-wrap">
                {tabMode === 'workout' && (
                  <span className={`text-xs uppercase font-extrabold tracking-wider px-3 py-1 rounded-full border ${
                    workout.type === 'emom'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                      : workout.type === 'tabata' && phase === 'work'
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                      : phase === 'work'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                      : 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  }`}>
                    {workout.type === 'emom' ? (
                      `⏱️ Minuta ${currentStep?.minuteNumber || 1} od ${workoutSteps.length} (Krug ${currentStep?.roundNumber || 1}/${currentStep?.totalRounds || 4})`
                    ) : workout.type === 'tabata' ? (
                      `${phase === 'work' ? '🔥 Tabata 20s Rad' : '💧 10s Odmor'} · ${currentStepIndex + 1} / ${workoutSteps.length}`
                    ) : (
                      `${phase === 'work' ? '🔥 Rad' : '💧 Odmor'} · Korak ${currentStepIndex + 1} / ${workoutSteps.length}`
                    )}
                  </span>
                )}

                {tabMode === 'manual' && (
                  <span className={`text-xs uppercase font-extrabold tracking-wider px-3 py-1 rounded-full border ${
                    phase === 'work'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                      : 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  }`}>
                    {phase === 'work' ? '🔥 Rad' : '💧 Odmor'} · Runda {manualCurrentRound} / {manualRoundsTotal}
                  </span>
                )}

                {tabMode === 'presets' && (
                  <span className={`text-xs uppercase font-extrabold tracking-wider px-3 py-1 rounded-full border ${
                    presetType === 'emom'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                      : phase === 'work'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                      : 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                  }`}>
                    {presetType === 'emom'
                      ? `Minuta ${presetCurrentRound} od ${presetTotalRounds}`
                      : `${phase === 'work' ? '🔥 Rad' : '💧 Odmor'} · Runda ${presetCurrentRound}/${presetTotalRounds}`}
                  </span>
                )}
              </div>

              <div
                className={`text-6xl sm:text-7xl font-black font-mono tracking-tight py-1 transition-colors ${
                  !isStepCountUp && isRunning && secondsLeft <= 3 && secondsLeft >= 1
                    ? 'text-amber-400 scale-105'
                    : 'text-white'
                }`}
              >
                {formatTime(secondsLeft)}
              </div>

              {tabMode === 'workout' && currentStep && (
                <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3 max-w-sm mx-auto space-y-1">
                  <div className="text-sm font-extrabold text-amber-300 flex items-center justify-center gap-1.5">
                    <span>{currentStep.stepTitle}</span>
                  </div>
                  <div className="text-xs text-slate-300 font-medium">
                    {currentStep.exercise.reps} · {currentStep.exercise.tempo || 'Kontrolirano'}
                  </div>
                  {nextStep && (
                    <div className="text-[11px] text-slate-500 pt-1 border-t border-slate-800/60 truncate">
                      Sljedeće: {nextStep.stepTitle}
                    </div>
                  )}
                </div>
              )}

              <p className="text-[11px] text-slate-400 font-medium">
                {tabMode === 'workout' && workout.type === 'emom' && 'Svake minute nova vježba (zvučni beep na 3-2-1)'}
                {tabMode === 'workout' && isStepCountUp && 'Štoperica ide od 0 prema gore — kad stisneš Pauziraj ili Preskoči, vrijeme se automatski sprema u Benchmark'}
                {tabMode === 'workout' && workout.type !== 'emom' && !isStepCountUp && (phase === 'work' ? 'Izvodi vježbu s punim fokusom' : 'Odmori i pripremi se za sljedeću seriju')}
                {tabMode === 'manual' && (phase === 'work' ? 'Radni interval' : 'Interval odmora')}
                {tabMode === 'presets' && 'Zvučni signali označavaju početak i kraj intervala'}
              </p>

              {recordedNotice && tabMode === 'workout' && (
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[11px] font-bold">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Spremljeno za Benchmark · {recordedNotice}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-3">
          <button
            onClick={handleReset}
            className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 text-slate-400 hover:text-white transition-colors"
            title="Resetiraj timer"
          >
            <RotateCcw className="w-5 h-5" />
          </button>

          {isRunning ? (
            <button
              onClick={handlePause}
              className="flex-1 py-3.5 rounded-2xl bg-slate-800 border border-slate-700 text-white font-extrabold text-sm flex items-center justify-center gap-2 hover:bg-slate-700 transition-colors shadow-md"
            >
              <Pause className="w-5 h-5 fill-white" />
              <span>Pauziraj</span>
            </button>
          ) : (
            <button
              onClick={handleStart}
              className="flex-1 py-3.5 rounded-2xl bg-gradient-to-r from-amber-500 to-emerald-500 text-slate-950 font-black text-sm flex items-center justify-center gap-2 hover:opacity-95 transition-opacity shadow-lg shadow-amber-500/20"
            >
              <Play className="w-5 h-5 fill-slate-950" />
              <span>{isFinished ? 'Pokreni Ponovno' : 'Pokreni Timer'}</span>
            </button>
          )}

          <button
            onClick={handleSkipNext}
            disabled={isFinished}
            className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 text-slate-400 hover:text-white transition-colors disabled:opacity-40"
            title="Preskoči na sljedeći interval"
          >
            <SkipForward className="w-5 h-5" />
          </button>
        </div>

        {/* Mobile WakeLock Information Note */}
        <div className="flex items-center justify-between text-[11px] text-slate-500 px-1 pt-1">
          <span className="flex items-center gap-1">
            <Sun className="w-3 h-3 text-amber-400" />
            Ekran se ne gasi dok timer radi (WakeLock)
          </span>
          <span className="text-[10px] text-slate-500">
            Automatska nadoknada vremena
          </span>
        </div>

      </div>
    </div>
  );
};
