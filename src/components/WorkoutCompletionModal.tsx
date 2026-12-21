import React, { useState, useEffect, useRef } from 'react';
import confetti from 'canvas-confetti';
import {
  Trophy,
  HeartPulse,
  Sparkles,
  X,
  Calendar,
  Gauge,
  Footprints,
  Activity,
  AlertCircle,
  CheckCircle2,
  SkipForward,
  Circle,
} from 'lucide-react';
import { DailyWorkout, WorkoutLog, WorkoutMetrics } from '../types/workout';
import { formatZagrebDateNice, getZagrebDateString } from '../utils/dateUtils';
import { computePaceSecPerKm, formatPaceMinPerKm } from '../utils/loadMonitor';

export interface WorkoutCompletionExtras {
  rpe?: number;
  actualDurationMinutes?: number;
  challengeRepsCompleted?: number;
  metrics?: WorkoutMetrics;
  /** True ONLY when the user explicitly checks the whole-session confirmation control in the modal. */
  sessionConfirmedWithoutExerciseTracking?: boolean;
}

export interface WorkoutCompletionSubmitInput {
  difficulty?: 'too_easy' | 'just_right' | 'too_hard';
  painRating?: number;
  notes: string;
  rpe?: number;
  actualDurationMinutes?: number;
  challengeRepsCompleted?: number;
  metrics?: WorkoutMetrics;
  sessionConfirmedWithoutExerciseTracking: boolean;
}

/**
 * Pure submission dispatcher invoked directly by WorkoutCompletionModal's form submit handler.
 * Guarantees `sessionConfirmedWithoutExerciseTracking` is forwarded explicitly as a boolean
 * matching the user's explicit UI toggle (never auto-set to true).
 */
export function dispatchWorkoutCompletionSubmit(
  input: WorkoutCompletionSubmitInput,
  onSubmitLog: (
    difficulty: 'too_easy' | 'just_right' | 'too_hard' | undefined,
    painRating: number | undefined,
    notes: string,
    extras?: WorkoutCompletionExtras
  ) => void
): WorkoutCompletionExtras {
  const extras: WorkoutCompletionExtras = {
    ...(input.rpe !== undefined ? { rpe: input.rpe } : {}),
    actualDurationMinutes: input.actualDurationMinutes,
    challengeRepsCompleted: input.challengeRepsCompleted,
    metrics: input.metrics,
    sessionConfirmedWithoutExerciseTracking: input.sessionConfirmedWithoutExerciseTracking === true,
  };
  onSubmitLog(input.difficulty, input.painRating, input.notes, extras);
  return extras;
}

/**
 * Pure helper computing initial session RPE state for WorkoutCompletionModal.
 * For new workouts RPE is ALWAYS `undefined` (never pre-selected to 7 or 5).
 * When editing an existing completed log, preserves ONLY a previously recorded RPE.
 */
export function getInitialCompletionModalRpe(existingLog?: WorkoutLog): number | undefined {
  if (
    existingLog &&
    existingLog.status === 'completed' &&
    typeof existingLog.rpe === 'number' &&
    !Number.isNaN(existingLog.rpe)
  ) {
    return existingLog.rpe;
  }
  return undefined;
}

export interface WorkoutCompletionModalProps {
  workout: DailyWorkout;
  displayDurationMin?: number;
  targetDateKey?: string;
  existingLog?: WorkoutLog;
  plannedDistanceKm?: number;
  plannedSteps?: number;
  initialChallengeReps?: number;
  /** Number of exercises explicitly ticked as completed before opening the completion modal. */
  confirmedExercisesCount?: number;
  /** Number of exercises explicitly marked as skipped before opening the completion modal. */
  skippedExercisesCount?: number;
  /** Number of exercises remaining unconfirmed before opening the completion modal. */
  unconfirmedExercisesCount?: number;
  /** Total effective exercises in the active workout session. */
  totalExercisesCount?: number;
  /** True if user has any individual exercise tracking (completed, skipped, sets, or reps). */
  hasIndividualExerciseTracking?: boolean;
  isOpen: boolean;
  onClose: () => void;
  onSubmitLog: (
    difficulty: 'too_easy' | 'just_right' | 'too_hard' | undefined,
    painRating: number | undefined,
    notes: string,
    extras?: WorkoutCompletionExtras
  ) => void;
}

const SORE_AREA_OPTIONS = [
  'Donja leđa',
  'Desni kuk',
  'Stopala/Ahilova',
  'Koljena',
  'Ramena',
];

const RPE_OPTIONS: Array<{ value: number; hint: string }> = [
  { value: 1, hint: 'Vrlo lagano' },
  { value: 2, hint: 'Lagano' },
  { value: 3, hint: 'Umjereno lagano' },
  { value: 4, hint: 'Umjereno' },
  { value: 5, hint: 'Ugodno' },
  { value: 6, hint: 'Taman (RIR 4)' },
  { value: 7, hint: 'Taman (RIR 3)' },
  { value: 8, hint: 'Čvrsto (RIR 2)' },
  { value: 9, hint: 'Vrlo teško' },
  { value: 10, hint: 'Maksimum' },
];

export const WorkoutCompletionModal: React.FC<WorkoutCompletionModalProps> = ({
  workout,
  displayDurationMin,
  targetDateKey,
  existingLog,
  plannedDistanceKm,
  plannedSteps,
  confirmedExercisesCount,
  skippedExercisesCount,
  unconfirmedExercisesCount,
  totalExercisesCount,
  hasIndividualExerciseTracking,
  isOpen,
  onClose,
  onSubmitLog,
}) => {
  const [difficulty, setDifficulty] = useState<'too_easy' | 'just_right' | 'too_hard' | undefined>(undefined);
  const [painRating, setPainRating] = useState<number | undefined>(undefined);
  const [notes, setNotes] = useState<string>('');
  // Phase 3.1: Session RPE is NEVER pre-selected as a measured value; starts undefined unless user picks it.
  const [rpe, setRpe] = useState<number | undefined>(() => getInitialCompletionModalRpe(existingLog));

  // Explicit whole-session confirmation: ALWAYS defaults to false (never auto-set to true)
  const [sessionConfirmedWithoutExerciseTracking, setSessionConfirmedWithoutExerciseTracking] =
    useState<boolean>(false);

  // Running metrics
  const [distanceStr, setDistanceStr] = useState<string>('');
  const [runMinutesStr, setRunMinutesStr] = useState<string>('');
  const [runSecondsStr, setRunSecondsStr] = useState<string>('');
  const [avgHrStr, setAvgHrStr] = useState<string>('');

  // Walking / Challenge / Strength metrics
  const [stepsStr, setStepsStr] = useState<string>('');
  const [challengeRepsStr, setChallengeRepsStr] = useState<string>('');
  const [volumeVsPlan, setVolumeVsPlan] = useState<'less' | 'as_planned' | 'exceeded' | undefined>(undefined);
  const [soreAreas, setSoreAreas] = useState<string[]>([]);
  const isSubmittingRef = useRef<boolean>(false);

  const effectiveType = existingLog?.type || workout.type;
  const isEditing = Boolean(existingLog && existingLog.status === 'completed');
  const isRunning = effectiveType === 'running';
  const isWalking = effectiveType === 'walking_challenge';
  const isRepChallenge =
    effectiveType === 'challenge' ||
    effectiveType === 'core_challenge' ||
    effectiveType === 'squat_challenge';
  const showVolumeToggle =
    !isRunning && !isWalking && effectiveType !== 'recovery_choice' && effectiveType !== 'benchmark';

  const resolvedTotalExercises =
    typeof totalExercisesCount === 'number' ? Math.max(0, totalExercisesCount) : workout.exercises.length;
  const resolvedConfirmedExercises =
    typeof confirmedExercisesCount === 'number' ? Math.max(0, confirmedExercisesCount) : 0;
  const resolvedSkippedExercises =
    typeof skippedExercisesCount === 'number' ? Math.max(0, skippedExercisesCount) : 0;
  const resolvedUnconfirmedExercises =
    typeof unconfirmedExercisesCount === 'number'
      ? Math.max(0, unconfirmedExercisesCount)
      : Math.max(0, resolvedTotalExercises - resolvedConfirmedExercises - resolvedSkippedExercises);

  // Phase 5.2: Whole-session confirmation without tracking is offered ONLY when there is zero individual tracking
  const hasIndividualTracking =
    hasIndividualExerciseTracking === true ||
    resolvedConfirmedExercises > 0 ||
    resolvedSkippedExercises > 0;
  const showWholeSessionConfirmationControl =
    !isEditing && resolvedTotalExercises > 0 && !hasIndividualTracking;

  useEffect(() => {
    if (!isOpen) {
      isSubmittingRef.current = false;
      return;
    }
    isSubmittingRef.current = false;

    if (existingLog && existingLog.status === 'completed') {
      setDifficulty(existingLog.difficultyFeedback);
      setPainRating(existingLog.painRating);
      setNotes(existingLog.userNotes || '');
      setRpe(getInitialCompletionModalRpe(existingLog));
      setSoreAreas(existingLog.metrics?.soreAreas || []);
      setVolumeVsPlan(existingLog.metrics?.volumeVsPlan);
      setSessionConfirmedWithoutExerciseTracking(
        existingLog.sessionConfirmedWithoutExerciseTracking === true
      );

      if (existingLog.metrics?.actualDistanceKm !== undefined) {
        setDistanceStr(String(existingLog.metrics.actualDistanceKm));
      } else {
        setDistanceStr('');
      }

      if (existingLog.metrics?.actualDurationSec !== undefined) {
        const mins = Math.floor(existingLog.metrics.actualDurationSec / 60);
        const secs = existingLog.metrics.actualDurationSec % 60;
        setRunMinutesStr(String(mins));
        setRunSecondsStr(secs > 0 ? String(secs).padStart(2, '0') : '00');
      } else {
        setRunMinutesStr('');
        setRunSecondsStr('');
      }

      setAvgHrStr(existingLog.metrics?.avgHeartRate ? String(existingLog.metrics.avgHeartRate) : '');
      setStepsStr(
        typeof existingLog.metrics?.actualSteps === 'number'
          ? String(existingLog.metrics.actualSteps)
          : ''
      );
      setChallengeRepsStr(
        typeof existingLog.challengeRepsCompleted === 'number'
          ? String(existingLog.challengeRepsCompleted)
          : ''
      );
    } else {
      setDifficulty(undefined);
      setPainRating(undefined);
      setNotes('');
      setRpe(undefined);
      setSoreAreas([]);
      setVolumeVsPlan(undefined);
      setSessionConfirmedWithoutExerciseTracking(false);
      setDistanceStr('');
      setRunMinutesStr('');
      setRunSecondsStr('');
      setAvgHrStr('');
      setStepsStr('');
      setChallengeRepsStr('');
    }
  }, [
    isOpen,
    existingLog,
    workout.id,
    effectiveType,
    isRunning,
    isWalking,
    isRepChallenge,
    plannedDistanceKm,
    plannedSteps,
  ]);

  if (!isOpen) return null;

  // Live running calculations
  const parsedDistanceKm = (() => {
    const clean = distanceStr.replace(',', '.').trim();
    const num = Number(clean);
    return Number.isFinite(num) && num > 0 && num <= 50 ? Math.round(num * 100) / 100 : undefined;
  })();

  const parsedRunDurationSec = (() => {
    const mins = parseInt(runMinutesStr.trim(), 10);
    const secs = parseInt(runSecondsStr.trim(), 10);
    const safeMins = Number.isFinite(mins) && mins >= 0 ? mins : 0;
    const safeSecs = Number.isFinite(secs) && secs >= 0 && secs < 60 ? secs : 0;
    const total = safeMins * 60 + safeSecs;
    return total > 0 && total <= 14400 ? total : undefined;
  })();

  const computedPaceSec =
    isRunning && parsedDistanceKm && parsedRunDurationSec
      ? computePaceSecPerKm(parsedDistanceKm, parsedRunDurationSec)
      : undefined;

  const effectivePlannedKm = existingLog?.metrics?.plannedDistanceKm ?? plannedDistanceKm;
  const runDeltaPct =
    isRunning && parsedDistanceKm && effectivePlannedKm && effectivePlannedKm > 0
      ? Math.round(((parsedDistanceKm - effectivePlannedKm) / effectivePlannedKm) * 100)
      : undefined;

  const parsedSteps = (() => {
    const num = parseInt(stepsStr.replace(/\D/g, ''), 10);
    return Number.isFinite(num) && num > 0 && num <= 100000 ? num : undefined;
  })();

  const effectivePlannedSteps = existingLog?.metrics?.plannedSteps ?? plannedSteps;
  const stepsDeltaPct =
    isWalking && parsedSteps && effectivePlannedSteps && effectivePlannedSteps > 0
      ? Math.round(((parsedSteps - effectivePlannedSteps) / effectivePlannedSteps) * 100)
      : undefined;

  const toggleSoreArea = (area: string) => {
    setSoreAreas(prev =>
      prev.includes(area) ? prev.filter(a => a !== area) : [...prev, area]
    );
  };

  const handleTriggerConfetti = () => {
    if (isEditing || typeof window === 'undefined') return;
    confetti({
      particleCount: 80,
      spread: 70,
      origin: { y: 0.6 },
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    handleTriggerConfetti();

    const metrics: WorkoutMetrics = {};
    let actualDurationMinutes: number | undefined;
    let challengeRepsCompleted: number | undefined;

    if (isRunning) {
      if (effectivePlannedKm && effectivePlannedKm > 0) {
        metrics.plannedDistanceKm = Math.round(effectivePlannedKm * 100) / 100;
      }
      if (parsedDistanceKm) {
        metrics.actualDistanceKm = parsedDistanceKm;
      }
      if (parsedRunDurationSec) {
        metrics.actualDurationSec = parsedRunDurationSec;
        actualDurationMinutes = Math.max(1, Math.round(parsedRunDurationSec / 60));
      }
      if (computedPaceSec) {
        metrics.paceSecPerKm = computedPaceSec;
      }
      const parsedHr = parseInt(avgHrStr.trim(), 10);
      if (Number.isFinite(parsedHr) && parsedHr >= 60 && parsedHr <= 220) {
        metrics.avgHeartRate = parsedHr;
      }
      if (runDeltaPct !== undefined) {
        metrics.volumeDeltaPct = runDeltaPct;
        metrics.volumeVsPlan =
          runDeltaPct >= 15 ? 'exceeded' : runDeltaPct <= -15 ? 'less' : 'as_planned';
      }
    } else if (isWalking) {
      if (effectivePlannedSteps && effectivePlannedSteps > 0) {
        metrics.plannedSteps = effectivePlannedSteps;
      }
      if (parsedSteps) {
        metrics.actualSteps = parsedSteps;
      }
      if (stepsDeltaPct !== undefined) {
        metrics.volumeDeltaPct = stepsDeltaPct;
        metrics.volumeVsPlan =
          stepsDeltaPct >= 20 ? 'exceeded' : stepsDeltaPct <= -20 ? 'less' : 'as_planned';
      }
    } else if (showVolumeToggle && volumeVsPlan) {
      metrics.volumeVsPlan = volumeVsPlan;
    }

    if (isRepChallenge) {
      const parsedReps = parseInt(challengeRepsStr.trim(), 10);
      if (Number.isFinite(parsedReps) && parsedReps > 0 && parsedReps <= 5000) {
        challengeRepsCompleted = parsedReps;
      }
    }

    if (painRating !== undefined && painRating >= 2 && soreAreas.length > 0) {
      metrics.soreAreas = soreAreas;
    }

    const hasMetrics = Object.keys(metrics).length > 0;
    dispatchWorkoutCompletionSubmit(
      {
        difficulty,
        painRating,
        notes,
        rpe,
        actualDurationMinutes,
        challengeRepsCompleted,
        metrics: hasMetrics ? metrics : undefined,
        sessionConfirmedWithoutExerciseTracking:
          showWholeSessionConfirmationControl && sessionConfirmedWithoutExerciseTracking === true,
      },
      onSubmitLog
    );
    onClose();
  };

  const painLabels: Record<number, { title: string; color: string }> = {
    1: { title: '1 - Bez boli (Osjećam se odlično)', color: 'text-emerald-400' },
    2: { title: '2 - Blaga ukočenost (Normalno za spondilitis)', color: 'text-emerald-300' },
    3: { title: '3 - Umjerena nelagoda (Prihvatljivo)', color: 'text-amber-400' },
    4: { title: '4 - Jača bol (Potreban odmor)', color: 'text-orange-400' },
    5: { title: '5 - Teška bol (Stop!)', color: 'text-rose-400' },
  };

  const selectedRpeHint = RPE_OPTIONS.find(o => o.value === rpe)?.hint;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl overflow-y-auto max-h-[92vh] relative">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 w-9 h-9 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-400 hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="text-center mb-5">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-amber-500 to-emerald-500 mx-auto flex items-center justify-center text-slate-950 shadow-lg shadow-amber-500/20 mb-2.5">
            <Trophy className="w-6 h-6" />
          </div>
          <h2 className="text-lg sm:text-xl font-extrabold text-white">
            {isEditing ? 'Ažuriraj Trening & Parametre' : 'Trening Odrađen! Bravo! 🏆'}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {existingLog?.title || workout.title} · {displayDurationMin ?? workout.durationMin} min
          </p>
          {targetDateKey && targetDateKey !== getZagrebDateString() && (
            <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[11px] font-bold">
              <Calendar className="w-3.5 h-3.5" />
              <span>Datum unosa: {formatZagrebDateNice(targetDateKey)} ({targetDateKey})</span>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* CONTEXTUAL WORKOUT-SPECIFIC PARAMETERS */}
          {isRunning && (
            <div className="bg-sky-950/25 border border-sky-500/30 rounded-2xl p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                  <Footprints className="w-4 h-4 text-sky-400" />
                  <span>Parametri trčanja</span>
                </span>
                {effectivePlannedKm && (
                  <span className="text-[11px] font-mono text-slate-400">
                    Plan: {effectivePlannedKm.toFixed(1)} km
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                    Stvarna distanca (km)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={distanceStr}
                    onChange={e => setDistanceStr(e.target.value)}
                    placeholder="npr. 2.0"
                    className="w-full h-10 bg-slate-950 border border-slate-700 rounded-xl px-3 text-sm font-mono font-bold text-white focus:outline-none focus:border-sky-400"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                    Vrijeme (min : sek)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={240}
                      inputMode="numeric"
                      value={runMinutesStr}
                      onChange={e => setRunMinutesStr(e.target.value)}
                      placeholder="12"
                      className="w-full h-10 bg-slate-950 border border-slate-700 rounded-xl px-2.5 text-sm font-mono font-bold text-white text-center focus:outline-none focus:border-sky-400"
                    />
                    <span className="text-slate-500 font-bold">:</span>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      inputMode="numeric"
                      value={runSecondsStr}
                      onChange={e => setRunSecondsStr(e.target.value)}
                      placeholder="30"
                      className="w-full h-10 bg-slate-950 border border-slate-700 rounded-xl px-2.5 text-sm font-mono font-bold text-white text-center focus:outline-none focus:border-sky-400"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 items-end">
                <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-3 py-2">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">
                    Izračunati pace
                  </span>
                  <span className="text-sm font-mono font-extrabold text-sky-300">
                    {computedPaceSec ? formatPaceMinPerKm(computedPaceSec) : '— : — /km'}
                  </span>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                    Prosj. puls (opcionalno)
                  </label>
                  <input
                    type="number"
                    min={60}
                    max={220}
                    inputMode="numeric"
                    value={avgHrStr}
                    onChange={e => setAvgHrStr(e.target.value)}
                    placeholder="npr. 148 bpm"
                    className="w-full h-10 bg-slate-950 border border-slate-800 rounded-xl px-3 text-xs font-mono text-white placeholder-slate-600 focus:outline-none focus:border-sky-400"
                  />
                </div>
              </div>

              {runDeltaPct !== undefined && runDeltaPct >= 15 && (
                <div className="flex items-start gap-2 text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>+{runDeltaPct}% iznad plana:</strong> Sustav nadzora opterećenja će idućih 72h pratiti stopala, kukove i donja leđa radi provjere tolerancije na skok volumena.
                  </span>
                </div>
              )}
            </div>
          )}

          {isWalking && (
            <div className="bg-emerald-950/25 border border-emerald-500/30 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <Footprints className="w-4 h-4 text-emerald-400" />
                  <span>Stvarni broj koraka</span>
                </label>
                {effectivePlannedSteps && (
                  <span className="text-[11px] font-mono text-slate-400">
                    Plan: {effectivePlannedSteps.toLocaleString('hr-HR')}
                  </span>
                )}
              </div>
              <input
                type="number"
                min={0}
                max={100000}
                inputMode="numeric"
                value={stepsStr}
                onChange={e => setStepsStr(e.target.value)}
                placeholder="npr. 10500"
                className="w-full h-10 bg-slate-950 border border-slate-700 rounded-xl px-3 text-sm font-mono font-bold text-white focus:outline-none focus:border-emerald-400"
              />
              {stepsDeltaPct !== undefined && stepsDeltaPct >= 25 && (
                <p className="text-[11px] text-amber-300">
                  +{stepsDeltaPct}% iznad plana — 72h nadzor opterećenja pratit će eventualnu osjetljivost stopala i kukova.
                </p>
              )}
            </div>
          )}

          {showVolumeToggle && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-amber-400" />
                  <span>Volumen u odnosu na plan</span>
                </label>
              </div>
              <div className="flex justify-end mb-1">
                <button type="button" onClick={() => setVolumeVsPlan(undefined)} className="text-[11px] text-slate-500 hover:text-white">Poništi odabir</button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'less', label: 'Manje (-)' },
                    { id: 'as_planned', label: 'Po planu' },
                    { id: 'exceeded', label: 'Više (+)' },
                  ] as const
                ).map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setVolumeVsPlan(opt.id)}
                    className={`py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      volumeVsPlan === opt.id
                        ? opt.id === 'exceeded'
                          ? 'bg-sky-500/20 text-sky-300 border-sky-400/60'
                          : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {volumeVsPlan === 'exceeded' && (
                <p className="text-[11px] text-sky-300/90">
                  Zabilježen veći volumen — 72h nadzor opterećenja pratit će eventualnu upalu ili reakciju zglobova.
                </p>
              )}

              {isRepChallenge && (
                <div className="pt-1">
                  <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                    Ukupno odrađenih ponavljanja (opcionalno)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={5000}
                    inputMode="numeric"
                    value={challengeRepsStr}
                    onChange={e => setChallengeRepsStr(e.target.value)}
                    placeholder="npr. 100"
                    className="w-full h-9 bg-slate-950 border border-slate-800 rounded-xl px-3 text-xs font-mono text-white placeholder-slate-600 focus:outline-none focus:border-amber-500/50"
                  />
                </div>
              )}
            </div>
          )}

          {/* Difficulty Feedback */}
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-slate-400 block mb-2">
              Kako ti je legao trening?
            </label>
            <div className="flex justify-end mb-1">
              <button type="button" onClick={() => setDifficulty(undefined)} className="text-[11px] text-slate-500 hover:text-white">Poništi odabir</button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'too_easy', label: 'Pre-lagano' },
                { id: 'just_right', label: 'Taman' },
                { id: 'too_hard', label: 'Pre-teško' },
              ].map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDifficulty(opt.id as 'too_easy' | 'just_right' | 'too_hard')}
                  className={`py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    difficulty === opt.id
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/50 shadow-sm'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Compact Session RPE Scale (1-10, strictly optional — never pre-selected) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Gauge className="w-3.5 h-3.5 text-amber-400" />
                <span>Osjećaj napora sesije (RPE)</span>
              </label>
              {rpe !== undefined ? (
                <span className="text-[11px] font-mono font-bold text-amber-300">
                  {rpe}/10 · {selectedRpeHint}
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">
                  Opcionalno · nije odabrano
                </span>
              )}
            </div>
            <div className="grid grid-cols-10 gap-1">
              {RPE_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`session-rpe-${opt.value}`}
                  aria-pressed={rpe === opt.value}
                  onClick={() => setRpe(rpe === opt.value ? undefined : opt.value)}
                  className={`h-9 rounded-xl font-mono font-bold text-xs border transition-all cursor-pointer ${
                    rpe === opt.value
                      ? opt.value >= 9
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-emerald-500/25 text-emerald-300 border-emerald-400'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
                  }`}
                  title={`RPE ${opt.value} — ${opt.hint}`}
                >
                  {opt.value}
                </button>
              ))}
            </div>
          </div>

          {/* Pain Scale (Crucial for Spondylitis and Back health) */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <HeartPulse className="w-4 h-4 text-emerald-400" />
                <span>Status leđa & zglobova (1-5)</span>
              </label>
              <div className="flex items-center gap-2">
                {painRating !== undefined ? (
                  <>
                    <span className={`text-xs font-bold ${painLabels[painRating].color}`}>{painRating}/5</span>
                    <button
                      type="button"
                      onClick={() => {
                        setPainRating(undefined);
                        setSoreAreas([]);
                      }}
                      className="text-[10px] text-slate-500 hover:text-white"
                    >
                      Poništi
                    </button>
                  </>
                ) : (
                  <span className="text-[11px] text-slate-500">Nije odabrano</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 mb-1.5">
              {[1, 2, 3, 4, 5].map(rating => (
                <button
                  key={rating}
                  type="button"
                  onClick={() => setPainRating(rating)}
                  className={`flex-1 h-10 rounded-xl font-mono font-bold text-sm border transition-all cursor-pointer ${
                    painRating === rating
                      ? rating <= 2
                        ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                        : rating === 3
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-rose-500 text-white border-rose-400'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  {rating}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-400 italic">
              {painRating !== undefined ? painLabels[painRating].title : 'Opcionalno — odaberi samo ako želiš zabilježiti stanje.'}
            </p>

            {/* Optional Sore Area Quick Chips when discomfort >= 2 */}
            {painRating !== undefined && painRating >= 2 && (
              <div className="mt-2.5 pt-2 border-t border-slate-800/80">
                <span className="text-[11px] font-semibold text-slate-400 block mb-1.5">
                  Gdje si osjetio zatezanje ili nelagodu? (opcionalno)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {SORE_AREA_OPTIONS.map(area => {
                    const active = soreAreas.includes(area);
                    return (
                      <button
                        key={area}
                        type="button"
                        onClick={() => toggleSoreArea(area)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                          active
                            ? 'bg-rose-500/20 text-rose-200 border-rose-400/60'
                            : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                        }`}
                      >
                        {area}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Optional Notes */}
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-slate-400 block mb-1.5">
              Bilješka (Beba, oporavak, dojmovi)
            </label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder={
                isRunning
                  ? 'Npr. Osjećao sam se super pa produžio na 2 km, stopala i kuk potpuno mirni...'
                  : 'Npr. Odradio u 2 sekcije dok je beba spavala. Leđa stabilna...'
              }
              className="w-full h-18 bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500/50 resize-none"
            />
          </div>

          {/* Canonical Exercise Execution Status Summary (before saving) */}
          {!isEditing && resolvedTotalExercises > 0 && (
            <div
              data-testid="completion-status-summary"
              className="rounded-2xl bg-slate-950/85 border border-slate-800 p-3.5 space-y-2.5"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold uppercase tracking-wider text-slate-400">
                  Sažetak vježbi
                </span>
                <span className="font-mono font-bold tabular-nums text-slate-300">
                  {resolvedConfirmedExercises} / {resolvedTotalExercises} odrađeno
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl bg-slate-900/90 border border-slate-800/80 px-2.5 py-2 text-center">
                  <div className="inline-flex items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                    <span>Odrađeno</span>
                  </div>
                  <div
                    data-testid="completion-summary-completed"
                    className="text-base font-mono font-extrabold tabular-nums text-white mt-0.5"
                  >
                    {resolvedConfirmedExercises}
                  </div>
                </div>

                <div className="rounded-xl bg-slate-900/90 border border-slate-800/80 px-2.5 py-2 text-center">
                  <div className="inline-flex items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wider text-rose-300">
                    <SkipForward className="w-3 h-3 shrink-0" />
                    <span>Preskočeno</span>
                  </div>
                  <div
                    data-testid="completion-summary-skipped"
                    className="text-base font-mono font-extrabold tabular-nums text-white mt-0.5"
                  >
                    {resolvedSkippedExercises}
                  </div>
                </div>

                <div className="rounded-xl bg-slate-900/90 border border-slate-800/80 px-2.5 py-2 text-center">
                  <div className="inline-flex items-center justify-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    <Circle className="w-3 h-3 shrink-0" />
                    <span>Nepotvrđeno</span>
                  </div>
                  <div
                    data-testid="completion-summary-unconfirmed"
                    className="text-base font-mono font-extrabold tabular-nums text-white mt-0.5"
                  >
                    {resolvedUnconfirmedExercises}
                  </div>
                </div>
              </div>

              {hasIndividualTracking && resolvedUnconfirmedExercises > 0 && (
                <p className="text-[11px] leading-relaxed text-slate-400">
                  Nepotvrđene vježbe ostat će zabilježene kao nepotvrđene — sustav ih neće automatski označiti kao preskočene niti odrađene.
                </p>
              )}
            </div>
          )}

          {/* Explicit whole-session confirmation: ONLY when zero individual exercise tracking exists */}
          {showWholeSessionConfirmationControl && (
            <div
              className={`rounded-2xl border p-3.5 transition-colors ${
                sessionConfirmedWithoutExerciseTracking
                  ? 'bg-emerald-950/35 border-emerald-500/45'
                  : 'bg-slate-950/90 border-slate-800'
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="confirm-whole-session-checkbox"
                  checked={sessionConfirmedWithoutExerciseTracking}
                  onChange={e => setSessionConfirmedWithoutExerciseTracking(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500/50 cursor-pointer shrink-0"
                />
                <div className="space-y-1">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <CheckCircle2
                      className={`w-3.5 h-3.5 shrink-0 ${
                        sessionConfirmedWithoutExerciseTracking ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    />
                    <span>Potvrđujem da sam odradio cijelu sesiju</span>
                  </span>
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    {`Nisi pojedinačno pratio vježbe (0 / ${resolvedTotalExercises}). Označi ovo samo ako želiš potvrditi trening kao cjelinu — pojedinačne vježbe ostat će nepotvrđene i sustav neće izmišljati volumen.`}
                  </p>
                </div>
              </label>
            </div>
          )}

          {isEditing && existingLog?.sessionConfirmedWithoutExerciseTracking === true && (
            <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3 py-2 text-[11px] text-slate-400 flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Sesija je izvorno potvrđena kao cjelina bez pojedinačnog označavanja svih vježbi.</span>
            </div>
          )}

          <button
            type="submit"
            className="w-full h-12 rounded-xl bg-gradient-to-r from-amber-500 to-emerald-500 text-slate-950 font-extrabold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/10 hover:opacity-95 transition-opacity cursor-pointer"
          >
            <Sparkles className="w-5 h-5 fill-slate-950" />
            <span>{isEditing ? 'Spremi Promjene' : 'Spremi Trening & Preuzmi XP'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
