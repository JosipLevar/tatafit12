import React, { useState, useEffect, useRef } from 'react';
import {
  Flame,
  CheckCircle2,
  Play,
  Pause,
  RotateCcw,
  Timer,
  Sun,
  ArrowRight,
} from 'lucide-react';
import { WorkoutWarmup } from '../types/workout';
import { useWakeLock } from '../hooks/useWakeLock';
import { soundEffects } from '../utils/soundEffects';

interface WarmupSectionProps {
  warmup: WorkoutWarmup;
  workoutId: string;
  onCompleteWarmup: () => void;
}

export const WarmupSection: React.FC<WarmupSectionProps> = ({
  warmup,
  workoutId,
  onCompleteWarmup,
}) => {
  const [completedStepIds, setCompletedStepIds] = useState<string[]>([]);
  const [activeTimerStepId, setActiveTimerStepId] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [isTimerRunning, setIsTimerRunning] = useState<boolean>(false);

  const endTimeRef = useRef<number>(0);
  const lastBeepRef = useRef<number>(-1);

  const wakeLockActive = useWakeLock(isTimerRunning);

  useEffect(() => {
    setCompletedStepIds([]);
    setActiveTimerStepId(null);
    setSecondsLeft(0);
    setIsTimerRunning(false);
    endTimeRef.current = 0;
    lastBeepRef.current = -1;
  }, [workoutId]);

  useEffect(() => {
    if (isTimerRunning) {
      soundEffects.startBackgroundAudioKeepalive();
    } else {
      soundEffects.stopBackgroundAudioKeepalive();
    }
    return () => {
      if (!isTimerRunning) {
        soundEffects.stopBackgroundAudioKeepalive();
      }
    };
  }, [isTimerRunning]);

  useEffect(() => {
    if (!isTimerRunning) return;
    const interval = setInterval(() => {
      if (endTimeRef.current <= 0) return;
      const diffMs = endTimeRef.current - Date.now();
      const sec = Math.max(0, Math.ceil(diffMs / 1000));

      if (sec <= 3 && sec >= 1 && sec !== lastBeepRef.current) {
        lastBeepRef.current = sec;
        soundEffects.playCountdownBeep();
      }

      if (sec > 0) {
        setSecondsLeft(sec);
      } else {
        setSecondsLeft(0);
        setIsTimerRunning(false);
        endTimeRef.current = 0;
        lastBeepRef.current = -1;
        soundEffects.playFinishFanfare();
        if (activeTimerStepId) {
          setCompletedStepIds(prev =>
            prev.includes(activeTimerStepId) ? prev : [...prev, activeTimerStepId]
          );
        }
      }
    }, 200);

    return () => clearInterval(interval);
  }, [isTimerRunning, activeTimerStepId]);

  const toggleStep = (stepId: string) => {
    setCompletedStepIds(prev =>
      prev.includes(stepId) ? prev.filter(id => id !== stepId) : [...prev, stepId]
    );
  };

  const handleToggleStepTimer = (stepId: string, durationSec: number) => {
    soundEffects.unlock();
    if (activeTimerStepId === stepId && isTimerRunning) {
      const rem =
        endTimeRef.current > 0
          ? Math.max(0, Math.ceil((endTimeRef.current - Date.now()) / 1000))
          : secondsLeft;
      setSecondsLeft(rem);
      setIsTimerRunning(false);
      endTimeRef.current = 0;
      return;
    }

    const startFrom =
      activeTimerStepId === stepId && secondsLeft > 0 ? secondsLeft : durationSec;
    setActiveTimerStepId(stepId);
    setSecondsLeft(startFrom);
    endTimeRef.current = Date.now() + startFrom * 1000;
    lastBeepRef.current = -1;
    soundEffects.playStartGong();
    setIsTimerRunning(true);
  };

  const handleResetStepTimer = (stepId: string, durationSec: number) => {
    setIsTimerRunning(false);
    endTimeRef.current = 0;
    lastBeepRef.current = -1;
    setActiveTimerStepId(stepId);
    setSecondsLeft(durationSec);
  };

  const handleFinishWarmup = () => {
    setIsTimerRunning(false);
    soundEffects.stopBackgroundAudioKeepalive();
    onCompleteWarmup();
  };

  const totalSteps = warmup.steps.length;
  const completedCount = warmup.steps.filter(s => completedStepIds.includes(s.id)).length;
  const allDone = totalSteps > 0 && completedCount === totalSteps;

  const formatSec = (s: number) => {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m > 0 ? `${m}:${r.toString().padStart(2, '0')}` : `${r}s`;
  };

  return (
    <div className="bg-slate-900 border border-orange-500/35 rounded-3xl p-5 shadow-xl space-y-4">
      {/* Focused Step 1 Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 border ${
              allDone
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                : 'bg-orange-500/15 border-orange-500/35 text-orange-400'
            }`}
          >
            {allDone ? <CheckCircle2 className="w-5 h-5" /> : <Flame className="w-5 h-5" />}
          </div>
          <div className="min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-orange-400 block">
              Korak 1 · Zagrijavanje
            </span>
            <h3 className="text-base sm:text-lg font-extrabold text-white leading-snug">
              {warmup.title}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {warmup.durationMinLabel} · {warmup.targetFocus} ·{' '}
              <span className="font-mono font-bold text-amber-300">
                {completedCount}/{totalSteps}
              </span>
            </p>
          </div>
        </div>

        {wakeLockActive && (
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 shrink-0 mt-1">
            <Sun className="w-3.5 h-3.5" />
            Ekran aktivan
          </span>
        )}
      </div>

      {/* Concise Why Note */}
      <p className="text-xs text-slate-300 leading-relaxed border-l-2 border-orange-500/50 pl-3">
        {warmup.whyNote}
      </p>

      {/* Warmup Steps */}
      <div className="space-y-2.5">
        {warmup.steps.map((step, index) => {
          const isDone = completedStepIds.includes(step.id);
          const isThisTimerActive = activeTimerStepId === step.id;
          const isThisRunning = isThisTimerActive && isTimerRunning;

          return (
            <div
              key={step.id}
              className={`p-3.5 rounded-2xl border transition-all flex items-start justify-between gap-3 ${
                isDone
                  ? 'bg-slate-950/50 border-emerald-500/30 opacity-80'
                  : 'bg-slate-950 border-slate-800/90'
              }`}
            >
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => toggleStep(step.id)}
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                    isDone
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-900 border border-slate-700 text-slate-300 hover:border-orange-400'
                  }`}
                  title={isDone ? 'Poništi korak' : 'Označi korak zagrijavanja'}
                >
                  {isDone ? (
                    <CheckCircle2 className="w-5 h-5" />
                  ) : (
                    <span className="text-xs font-mono font-bold">{index + 1}</span>
                  )}
                </button>

                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span
                      className={`text-sm font-bold ${
                        isDone ? 'line-through text-slate-400' : 'text-white'
                      }`}
                    >
                      {step.name}
                    </span>
                    <span className="text-xs font-mono font-bold text-amber-400">
                      {step.durationOrReps}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5 leading-snug">
                    {step.cue}
                  </p>
                </div>
              </div>

              {step.durationSeconds && step.durationSeconds > 0 && (
                <div className="flex items-center gap-1 shrink-0 pt-0.5">
                  <button
                    type="button"
                    onClick={() => handleToggleStepTimer(step.id, step.durationSeconds!)}
                    className={`min-h-[40px] px-3 rounded-xl text-xs font-mono font-bold flex items-center gap-1.5 border transition-colors cursor-pointer ${
                      isThisRunning
                        ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                        : 'bg-orange-500/15 border-orange-500/35 text-orange-300 hover:bg-orange-500/25'
                    }`}
                    title="Pokreni timer za ovaj korak zagrijavanja"
                  >
                    {isThisRunning ? (
                      <Pause className="w-3.5 h-3.5" />
                    ) : isThisTimerActive && secondsLeft > 0 ? (
                      <Play className="w-3.5 h-3.5" />
                    ) : (
                      <Timer className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isThisTimerActive && (isThisRunning || secondsLeft > 0)
                        ? formatSec(secondsLeft)
                        : formatSec(step.durationSeconds)}
                    </span>
                  </button>
                  {isThisTimerActive && !isThisRunning && secondsLeft !== step.durationSeconds && (
                    <button
                      type="button"
                      onClick={() => handleResetStepTimer(step.id, step.durationSeconds!)}
                      className="w-10 h-10 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
                      title="Resetiraj timer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Primary Action: Transition to Main Workout Exercises */}
      <div className="pt-2 space-y-2">
        <button
          type="button"
          onClick={handleFinishWarmup}
          className="w-full min-h-[48px] px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-emerald-500 hover:opacity-95 text-slate-950 font-extrabold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/15 transition-all cursor-pointer active:scale-[0.99]"
        >
          <span>Gotovo zagrijavanje — Kreni na vježbe</span>
          <ArrowRight className="w-4 h-4" />
        </button>

        <div className="text-center">
          <button
            type="button"
            onClick={handleFinishWarmup}
            className="text-xs font-medium text-slate-400 hover:text-slate-200 py-1.5 px-3 transition-colors cursor-pointer"
          >
            Preskoči zagrijavanje i prikaži vježbe
          </button>
        </div>
      </div>
    </div>
  );
};
