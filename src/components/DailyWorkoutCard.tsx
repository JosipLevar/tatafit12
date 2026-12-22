import React, { useState, useEffect } from 'react';
import {
  DailyReadiness,
  DailyWorkout,
  EquipmentId,
  ExerciseItem,
  LateralityMode,
  PerformedSetRecord,
  TataWorkoutMode,
  WorkoutLog,
  WorkoutType,
} from '../types/workout';
import { getTimeUntilZagrebMidnight } from '../utils/dateUtils';
import { getExerciseAlternatives, getWorkoutWarmup } from '../data/workouts';
import type { BenchmarkScaling } from '../utils/benchmarkProgression';
import {
  getEffectiveDailyTarget,
  getWorkoutDurationInfo,
} from '../utils/exerciseTarget';
import {
  resolveActiveWorkoutExercises,
  ResolvedWorkoutExercise,
  summarizePerformedSets,
  summarizeResolvedWorkoutExecution,
} from '../utils/workoutExecution';
import { WarmupSection } from './WarmupSection';
import { formatLogMetricsLine } from '../utils/loadMonitor';
import {
  Dumbbell,
  Clock,
  CheckCircle2,
  ShieldCheck,
  Baby,
  ArrowRight,
  ChevronRight,
  Sparkles,
  Trophy,
  HeartPulse,
  RotateCcw,
  Flame,
  AlertTriangle,
  XCircle,
  RefreshCw,
  X,
  Zap,
  ArrowLeftRight,
  TrendingUp,
  SkipForward,
} from 'lucide-react';

interface DailyWorkoutCardProps {
  workout: DailyWorkout;
  completedExerciseIds: string[];
  exerciseReps: Record<string, number>;
  exerciseSets?: Record<string, PerformedSetRecord[]>;
  onSelectExercise: (ex: ExerciseItem) => void;
  onToggleExercise: (exId: string) => void;
  onCompleteWorkout: () => void;
  onSkipWorkout?: () => void;
  isDadMode: boolean;
  isWorkoutAlreadyLogged: boolean;
  todayLog?: WorkoutLog;
  onOpenTimer?: (sectionId?: string) => void;
  onCompleteSection?: (exerciseIds: string[], targetState: boolean) => void;
  onSwapExercise?: (originalExercise: ExerciseItem, replacement: ExerciseItem) => void;
  isExerciseAlternativeAllowed?: (exercise: ExerciseItem) => boolean;
  onResetExercise?: (exerciseId: string) => void;
  exerciseReplacements?: Record<string, ExerciseItem>;
  tataWorkoutMode?: TataWorkoutMode;
  onChangeTataWorkoutMode?: (mode: TataWorkoutMode) => void;
  todayReadiness?: DailyReadiness;
  onOpenBenchmarkModal?: () => void;
  onLogRestDay?: () => void;
  onToggleDadMode?: () => void;
  customWorkoutSwap?: WorkoutType | null;
  onResetWorkoutSwap?: () => void;
  isWarmupCompleted?: boolean;
  onSetWarmupCompleted?: (completed: boolean) => void;
  canMoveTodayToYesterday?: boolean;
  yesterdayDateLabel?: string;
  onMoveTodayLogToYesterday?: () => void;
  ownedEquipment?: EquipmentId[];
  benchmarkScale?: BenchmarkScaling;
  skippedExerciseIds?: string[];
  onToggleSkipExercise?: (exId: string) => void;
  resolvedExercises?: ResolvedWorkoutExercise[];
  initialShowExerciseReview?: boolean;
  onExitExerciseReview?: () => void;
}

export const DailyWorkoutCard: React.FC<DailyWorkoutCardProps> = ({
  workout,
  completedExerciseIds,
  exerciseReps,
  exerciseSets,
  onSelectExercise,
  onToggleExercise,
  onCompleteWorkout,
  onSkipWorkout,
  isDadMode,
  isWorkoutAlreadyLogged,
  todayLog,
  onOpenTimer,
  onCompleteSection,
  onSwapExercise,
  isExerciseAlternativeAllowed = () => true,
  onResetExercise,
  exerciseReplacements = {},
  tataWorkoutMode = 'standard',
  onChangeTataWorkoutMode,
  todayReadiness,
  onOpenBenchmarkModal,
  onLogRestDay,
  onToggleDadMode,
  customWorkoutSwap = null,
  onResetWorkoutSwap,
  isWarmupCompleted = false,
  onSetWarmupCompleted,
  canMoveTodayToYesterday = false,
  yesterdayDateLabel,
  onMoveTodayLogToYesterday,
  ownedEquipment,
  benchmarkScale,
  skippedExerciseIds = [],
  onToggleSkipExercise,
  resolvedExercises,
  initialShowExerciseReview = false,
  onExitExerciseReview,
}) => {
  const [showExerciseReview, setShowExerciseReview] = useState<boolean>(initialShowExerciseReview);
  const [showSkipConfirm, setShowSkipConfirm] = useState<boolean>(false);
  const [exerciseToSwap, setExerciseToSwap] = useState<ExerciseItem | null>(null);
  const [countdown, setCountdown] = useState(getTimeUntilZagrebMidnight());

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(getTimeUntilZagrebMidnight());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const isBenchmark = workout.type === 'benchmark';
  const isMicroMode = tataWorkoutMode === 'micro' && !isBenchmark;
  const isFullMode =
    tataWorkoutMode === 'full' && !isBenchmark && workout.type !== 'recovery_choice';
  const isVolumeReduced = !!todayReadiness?.isVolumeReduced;
  const durationInfo = getWorkoutDurationInfo(workout, tataWorkoutMode, isVolumeReduced);
  const warmup = getWorkoutWarmup(workout.type, tataWorkoutMode);
  const showWarmupStep = !isWorkoutAlreadyLogged && Boolean(warmup) && !isWarmupCompleted;

  const canonicalExercises: ResolvedWorkoutExercise[] =
    resolvedExercises ??
    resolveActiveWorkoutExercises({
      workout,
      mode: tataWorkoutMode,
      isVolumeReduced,
      exerciseReplacements,
      completedExerciseIds,
      skippedExerciseIds,
    });

  const displayedExercises = canonicalExercises.map(item => item.exercise);
  const executionSummary = summarizeResolvedWorkoutExecution(canonicalExercises);
  const totalExercises = executionSummary.totalCount;
  const completedCount = executionSummary.completedCount;
  const skippedCount = executionSummary.skippedCount;
  const progressPercent = Math.round((completedCount / (totalExercises || 1)) * 100);
  const nextExerciseToOpen = canonicalExercises.find(item => !item.isCompleted && !item.isSkipped);
  const startOrResumeLabel = showWarmupStep
    ? 'Otvori zagrijavanje'
    : nextExerciseToOpen
      ? completedCount > 0 ? 'Nastavi trening' : 'Započni trening'
      : 'Završi & Spremi Trening';
  const handleStartOrResumeWorkout = () => {
    if (showWarmupStep) {
      document.getElementById(`daily-warmup-step-${workout.id}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
      return;
    }
    if (nextExerciseToOpen) {
      onSelectExercise(nextExerciseToOpen.exercise);
      return;
    }
    onCompleteWorkout();
  };

  const sectionMetadataById = new Map(
    (workout.sections || []).map(sec => [sec.id, sec])
  );

  // Group canonical exercises into ordered section blocks for split/Dad mode
  const canonicalSectionBlocks = (() => {
    const blocks: Array<{
      id: string;
      title: string;
      recommendedTime: string;
      timerSectionId?: string;
      items: ResolvedWorkoutExercise[];
    }> = [];
    const blockById = new Map<string, (typeof blocks)[number]>();

    for (const item of canonicalExercises) {
      const secId = item.sectionId || 'sec_unsectioned';
      let block = blockById.get(secId);
      if (!block) {
        const rawSec = item.sectionId ? sectionMetadataById.get(item.sectionId) : undefined;
        block = {
          id: secId,
          title: item.sectionTitle || rawSec?.title || 'Dodatne vježbe',
          recommendedTime:
            rawSec?.recommendedTime ||
            (item.isFullBonus ? 'Završni blok · 2 min' : 'Po rasporedu'),
          timerSectionId: rawSec?.id,
          items: [],
        };
        blockById.set(secId, block);
        blocks.push(block);
      }
      block.items.push(item);
    }

    return blocks;
  })();

  const getWorkoutTypeTheme = (type: string) => {
    switch (type) {
      case 'emom':
        return { bg: 'from-amber-950/60 via-slate-900 to-slate-900', border: 'border-amber-500/40', accent: 'text-amber-400' };
      case 'pyramid':
        return { bg: 'from-purple-950/60 via-slate-900 to-slate-900', border: 'border-purple-500/40', accent: 'text-purple-400' };
      case 'shadow_boxing':
        return { bg: 'from-orange-950/60 via-slate-900 to-slate-900', border: 'border-orange-500/40', accent: 'text-orange-400' };
      case 'walking_challenge':
        return { bg: 'from-emerald-950/60 via-slate-900 to-slate-900', border: 'border-emerald-500/40', accent: 'text-emerald-400' };
      case 'core_challenge':
        return { bg: 'from-indigo-950/60 via-slate-900 to-slate-900', border: 'border-indigo-500/40', accent: 'text-indigo-400' };
      case 'animal_flow':
        return { bg: 'from-amber-950/50 via-emerald-950/30 to-slate-900', border: 'border-amber-500/40', accent: 'text-amber-400' };
      case 'tabata':
        return { bg: 'from-rose-950/55 via-slate-900 to-slate-900', border: 'border-rose-500/40', accent: 'text-rose-400' };
      case 'isometrics':
        return { bg: 'from-cyan-950/55 via-slate-900 to-slate-900', border: 'border-cyan-500/40', accent: 'text-cyan-400' };
      case 'back_bulletproof':
        return { bg: 'from-emerald-950/60 via-slate-900 to-slate-900', border: 'border-emerald-500/40', accent: 'text-emerald-400' };
      case 'challenge':
        return { bg: 'from-amber-950/55 via-slate-900 to-slate-900', border: 'border-amber-500/40', accent: 'text-amber-400' };
      case 'benchmark':
        return { bg: 'from-amber-950/70 via-emerald-950/40 to-slate-900', border: 'border-amber-400/50', accent: 'text-amber-300' };
      case 'running':
        return { bg: 'from-sky-950/55 via-slate-900 to-slate-900', border: 'border-sky-500/40', accent: 'text-sky-400' };
      case 'squat_challenge':
        return { bg: 'from-teal-950/55 via-slate-900 to-slate-900', border: 'border-teal-500/40', accent: 'text-teal-400' };
      case 'strength_a':
        return { bg: 'from-teal-950/60 via-slate-900 to-slate-900', border: 'border-teal-500/40', accent: 'text-teal-400' };
      case 'strength_b':
        return { bg: 'from-indigo-950/60 via-slate-900 to-slate-900', border: 'border-indigo-500/40', accent: 'text-indigo-400' };
      case 'strength_c':
        return { bg: 'from-amber-950/60 via-slate-900 to-slate-900', border: 'border-amber-500/40', accent: 'text-amber-400' };
      case 'strength_d':
        return { bg: 'from-violet-950/55 via-slate-900 to-slate-900', border: 'border-violet-500/40', accent: 'text-violet-300' };
      case 'hip_mobility':
        return { bg: 'from-cyan-950/60 via-slate-900 to-slate-900', border: 'border-cyan-500/40', accent: 'text-cyan-400' };
      case 'spine_thoracic':
        return { bg: 'from-emerald-950/60 via-slate-900 to-slate-900', border: 'border-emerald-500/40', accent: 'text-emerald-400' };
      default:
        return { bg: 'from-indigo-950/50 via-slate-900 to-slate-900', border: 'border-indigo-500/40', accent: 'text-indigo-400' };
    }
  };

  const theme = getWorkoutTypeTheme(workout.type);

  // COMPLETED / SKIPPED LOGGED DAY VIEW
  if (isWorkoutAlreadyLogged && !showExerciseReview) {
    const isSkippedLog = todayLog?.status === 'skipped';
    return (
      <div
        data-testid={isSkippedLog ? 'daily-skipped-card' : 'daily-logged-card'}
        className={`bg-gradient-to-br ${
          isSkippedLog
            ? 'from-slate-900 via-slate-900 to-slate-950 border-slate-700/70'
            : 'from-emerald-950/75 via-slate-900 to-slate-950 border-emerald-500/40'
        } border rounded-3xl p-6 shadow-2xl space-y-5`}
      >
        <div className="flex items-center gap-4">
          <div
            className={`w-14 h-14 rounded-2xl flex items-center justify-center font-black shadow-lg shrink-0 ${
              isSkippedLog
                ? 'bg-slate-800 text-slate-300 border border-slate-700'
                : 'bg-emerald-500 text-slate-950 shadow-emerald-500/20'
            }`}
          >
            {isSkippedLog ? <XCircle className="w-7 h-7" /> : <Trophy className="w-8 h-8" />}
          </div>
          <div>
            <span
              className={`text-xs font-bold uppercase tracking-wider block ${
                isSkippedLog ? 'text-slate-400' : 'text-emerald-400'
              }`}
            >
              {isSkippedLog
                ? `Preskočeno za danas · ${workout.typeLabel}`
                : `Odrađeno za danas · ${workout.typeLabel}`}
            </span>
            <h2 className="text-xl sm:text-2xl font-black text-white mt-0.5">
              {isSkippedLog ? 'Današnji trening je preskočen' : 'Današnja aktivnost je završena'}
            </h2>
          </div>
        </div>

        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
          {isSkippedLog ? (
            <>
              Današnji planirani trening <strong>"{todayLog?.title || workout.title}"</strong> označen je kao preskočen. Novi trening se otključava u ponoć.
            </>
          ) : (
            <>
              Sjajan posao! Odradio si <strong>"{todayLog?.title || workout.title}"</strong>. Odmori leđa i posveti se obitelji. Novi trening se otključava u ponoć.
            </>
          )}
        </p>

        {todayLog && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-3 gap-3 bg-slate-950/80 border border-slate-800 rounded-2xl p-4">
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Leđa</span>
                <span className="text-sm font-bold text-emerald-400 mt-0.5 block">
                  {todayLog.painRating}/5
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Trajanje</span>
                <span className="text-sm font-bold text-white font-mono mt-0.5 block">
                  {todayLog.durationMinutes} min
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Osjećaj</span>
                <span className="text-xs font-bold text-amber-300 mt-1 block">
                  {todayLog.difficultyFeedback === 'just_right'
                    ? 'Taman'
                    : todayLog.difficultyFeedback === 'too_easy'
                    ? 'Lagano'
                    : 'Teško'}
                </span>
              </div>
            </div>
            {formatLogMetricsLine(todayLog) && (
              <div className="bg-slate-950/70 border border-sky-500/25 rounded-2xl px-4 py-2.5 text-xs text-sky-200 font-mono">
                {formatLogMetricsLine(todayLog)}
              </div>
            )}
          </div>
        )}

        <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Clock className="w-5 h-5 text-amber-400 shrink-0" />
            <div>
              <h4 className="text-xs font-bold text-white">Novi trening u ponoć</h4>
              <p className="text-[11px] text-slate-400">Zagrebačko vrijeme</p>
            </div>
          </div>
          <span className="text-lg font-bold font-mono text-amber-400">{countdown.formatted}</span>
        </div>

        {canMoveTodayToYesterday && onMoveTodayLogToYesterday && (
          <div className="bg-sky-950/35 border border-sky-500/35 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="font-bold text-sky-300 flex items-center gap-1.5 mb-0.5">
                <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                <span>Odradio si iza ponoći?</span>
              </span>
              Prebaci ovaj trening na jučer ({yesterdayDateLabel || 'jučer'}) kako bi ti današnji dan ostao slobodan za novi trening.
            </div>
            <button
              type="button"
              onClick={onMoveTodayLogToYesterday}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-extrabold text-xs shrink-0 transition-colors cursor-pointer"
            >
              Prebaci na {yesterdayDateLabel || 'jučer'}
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 pt-1">
          <button
            onClick={() => setShowExerciseReview(true)}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Dumbbell className="w-4 h-4 text-amber-400" />
            <span>Pregledaj vježbe</span>
          </button>

          <button
            onClick={onCompleteWorkout}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4 text-emerald-400" />
            <span>Ažuriraj bilješku i parametre</span>
          </button>
        </div>
      </div>
    );
  }

  // ACTIVE DAILY WORKOUT VIEW (CLEAN & FOCUSED)
  return (
    <div className="space-y-4">
      {isWorkoutAlreadyLogged && showExerciseReview && (
        <div className="flex items-center justify-between gap-2 bg-slate-900/90 border border-slate-800 rounded-2xl px-4 py-2.5">
          <span className="text-xs font-bold text-slate-300">
            Pregled zabilježenih vježbi
          </span>
          <button
            type="button"
            data-testid="exit-exercise-review-btn"
            onClick={() => {
              if (onExitExerciseReview) {
                onExitExerciseReview();
              } else {
                setShowExerciseReview(false);
              }
            }}
            className="text-xs font-bold text-emerald-400 hover:text-emerald-300 cursor-pointer"
          >
            Natrag na sažetak dana
          </button>
        </div>
      )}

      {/* Benchmark Action Strip (only on Benchmark day) */}
      {!isWorkoutAlreadyLogged && workout.type === 'benchmark' && onOpenBenchmarkModal && (() => {
        const recordedBenchCount = [
          exerciseReps.bench_wall_sit,
          exerciseReps.bench_plank,
          exerciseReps.bench_max_pushups,
          exerciseReps.bench_upper_back_hold,
        ].filter(v => (v || 0) > 0).length;
        return (
          <div className="p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 to-emerald-500/15 border border-amber-400/40 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Trophy className="w-5 h-5 text-amber-300 shrink-0" />
              <div className="min-w-0">
                <span className="text-xs font-extrabold text-amber-300 block">
                  Mjesečni Benchmark Dan · do 120 XP
                </span>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  {recordedBenchCount === 4
                    ? 'Sva 4 rezultata su zabilježena — pregledaj i spremi.'
                    : recordedBenchCount > 0
                    ? `Zabilježeno ${recordedBenchCount}/4 rezultata (automatski se povlače u završni unos).`
                    : 'Odradi mjerenje — rezultati štoperice automatski se spremaju.'}
                </p>
              </div>
            </div>
            <button
              onClick={onOpenBenchmarkModal}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-xs shrink-0 transition-colors cursor-pointer"
            >
              {recordedBenchCount === 4 ? 'Spremi' : 'Pregled'}
            </button>
          </div>
        );
      })()}

      {/* Main Workout Overview Header Card */}
      <div
        className={`relative overflow-hidden bg-gradient-to-br ${theme.bg} border ${theme.border} rounded-3xl p-5 sm:p-6 shadow-xl space-y-4`}
      >
        {/* Unboxed inline metadata row */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs font-semibold flex-wrap">
            <span className={`uppercase tracking-wider font-extrabold ${theme.accent}`}>
              {workout.typeLabel}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-300 font-mono">{durationInfo.label}</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400">Nivo {workout.level}</span>
            {isVolumeReduced && (
              <>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="text-sky-300 font-mono">
                  -{todayReadiness?.volumeReductionPercentage || 30}% vol.
                </span>
              </>
            )}
          </div>

          {!isWorkoutAlreadyLogged && customWorkoutSwap && onResetWorkoutSwap && (
            <button
              type="button"
              onClick={onResetWorkoutSwap}
              className="text-xs font-semibold text-slate-400 hover:text-amber-300 flex items-center gap-1 transition-colors cursor-pointer"
              title="Vrati na izvorni dnevni raspored"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Izvorni plan</span>
            </button>
          )}
        </div>

        {/* Title & Concise Description */}
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            {workout.title}
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 mt-1.5 leading-relaxed">
            {workout.description}
          </p>
          {workout.progressionSummary && (
            <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-emerald-300/90">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{workout.progressionSummary}</span>
            </div>
          )}
        </div>

        {!isWorkoutAlreadyLogged && (
          <button
            type="button"
            data-testid="start-resume-workout-btn"
            onClick={handleStartOrResumeWorkout}
            className="w-full min-h-12 rounded-2xl bg-gradient-to-r from-amber-400 to-emerald-400 px-5 py-3 text-sm font-extrabold text-slate-950 shadow-md shadow-emerald-500/10 transition-opacity hover:opacity-95 inline-flex items-center justify-center gap-2"
          >
            {showWarmupStep ? <Flame className="h-4 w-4" /> : <ArrowRight className="h-4 w-4" />}
            <span>{startOrResumeLabel}</span>
          </button>
        )}

        {/* Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400 font-medium">
              {showWarmupStep ? 'Korak 1 od 2 · Zagrijavanje' : 'Napredak vježbi'}
            </span>
            <span className="font-mono font-bold text-white">
              {completedCount}/{totalExercises} ({progressPercent}%)
              {skippedCount > 0 && (
                <span className="text-slate-400 font-normal"> · {skippedCount} presk.</span>
              )}
            </span>
          </div>
          <div className="w-full h-2.5 bg-slate-950/80 rounded-full overflow-hidden border border-slate-800/80">
            <div
              className="h-full bg-gradient-to-r from-amber-500 to-emerald-500 rounded-full transition-all duration-300"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>

        {/* Compact Mode & Sections Bar */}
        {!isWorkoutAlreadyLogged && !isBenchmark && onChangeTataWorkoutMode && (
          <div className="pt-3 border-t border-slate-800/70 flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center p-1 rounded-xl bg-slate-950/85 border border-slate-800 gap-1">
              {(
                [
                  { id: 'micro', label: 'Micro', time: durationInfo.microLabel },
                  { id: 'standard', label: 'Standard', time: durationInfo.standardLabel },
                  { id: 'full', label: 'Full', time: durationInfo.fullLabel },
                ] as const
              ).map(m => {
                const active = tataWorkoutMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onChangeTataWorkoutMode(m.id)}
                    className={`min-h-[36px] px-2.5 sm:px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      active
                        ? 'bg-amber-500 text-slate-950 shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                    title={`${m.label} (${m.time})`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {onToggleDadMode && !isMicroMode && (
              <button
                type="button"
                onClick={onToggleDadMode}
                className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-colors cursor-pointer ${
                  isDadMode
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                    : 'bg-slate-950/70 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
                title="Podijeli trening u sekcije kroz dan"
              >
                <Baby className="w-3.5 h-3.5" />
                <span>Sekcije</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* STEP 1: WARMUP ONLY (hides exercises until user finishes warmup) */}
      {showWarmupStep && warmup && (
        <div id={`daily-warmup-step-${workout.id}`} className="scroll-mt-24">
        <WarmupSection
          warmup={warmup}
          workoutId={`${workout.id}_${tataWorkoutMode}`}
          onCompleteWarmup={() => onSetWarmupCompleted && onSetWarmupCompleted(true)}
        />
        </div>
      )}

      {/* STEP 2: MAIN WORKOUT EXERCISES (shown after warmup is done or when no warmup needed) */}
      {!showWarmupStep && (
        <div className="bg-slate-900 border border-slate-800/80 rounded-3xl p-5 shadow-lg">
          {/* Concise active mode / volume reduction note (single clean line if relevant) */}
          {isVolumeReduced && (
            <div className="mb-4 text-xs text-sky-200/90 border-l-2 border-sky-400/60 pl-3 py-0.5 leading-relaxed">
              <strong className="text-sky-300">Prilagođen volumen:</strong> Serije su smanjene za ~
              {todayReadiness?.volumeReductionPercentage || 30}% — radi kontrolirano s 2–3 ponavljanja u rezervi (RIR 2–3).
            </div>
          )}

          {isMicroMode && !isVolumeReduced && (
            <div className="mb-4 text-xs text-amber-200/90 border-l-2 border-amber-400/60 pl-3 py-0.5 flex items-center gap-2">
              <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>
                <strong>Micro ({durationInfo.microLabel}):</strong> Brza skraćena verzija za kontinuitet niza.
              </span>
            </div>
          )}

          {isFullMode && (
            <div className="mb-4 text-xs text-purple-200/90 border-l-2 border-purple-400/60 pl-3 py-0.5 flex items-center gap-2">
              <Flame className="w-3.5 h-3.5 text-purple-400 shrink-0" />
              <span>
                <strong>Full ({durationInfo.fullLabel}):</strong>{' '}
                {durationInfo.addsExtraSetsInFull
                  ? '+1 dodatna serija na glavne vježbe + završni Full Bonus blok.'
                  : 'Puni volumen protokola + završni Full Bonus blok.'}
              </span>
            </div>
          )}

          {/* Section Header */}
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <Dumbbell className="w-4 h-4 text-amber-400" />
              <h3 className="text-base font-bold text-white">Vježbe za Danas</h3>
            </div>

            <div className="flex items-center gap-2">
              {warmup && !isWorkoutAlreadyLogged && onSetWarmupCompleted && (
                <button
                  type="button"
                  onClick={() => onSetWarmupCompleted(false)}
                  className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-orange-500/40 text-slate-400 hover:text-orange-300 font-semibold text-xs flex items-center gap-1 transition-colors cursor-pointer"
                  title="Prikaži ponovno korak zagrijavanja"
                >
                  <Flame className="w-3.5 h-3.5 text-orange-400" />
                  <span>Zagrijavanje</span>
                </button>
              )}

              {onOpenTimer && !isWorkoutAlreadyLogged && (
                <button
                  type="button"
                  onClick={() => onOpenTimer()}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-950 border border-amber-500/40 hover:border-amber-400 text-amber-300 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="Otvori zvučni intervalni timer"
                >
                  <Clock className="w-3.5 h-3.5 text-amber-400" />
                  <span>Timer</span>
                </button>
              )}

              {isWorkoutAlreadyLogged && (
                <button
                  onClick={() => setShowExerciseReview(false)}
                  className="text-xs text-amber-400 font-semibold underline cursor-pointer"
                >
                  Zatvori pregled
                </button>
              )}
            </div>
          </div>

          {/* Exercise List: Split Sections vs Standard List (strictly in canonical resolver order) */}
          {!isMicroMode && isDadMode && workout.sections && workout.sections.length > 0 ? (
            <div className="space-y-4">
              {canonicalSectionBlocks.map(sec => {
                const secDoneCount = sec.items.filter(item => item.isCompleted).length;
                const isSecDone = sec.items.length > 0 && secDoneCount === sec.items.length;

                return (
                  <div
                    key={sec.id}
                    className="space-y-2.5 bg-slate-950/40 border border-slate-800/80 rounded-2xl p-3.5"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                      <div>
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-bold text-amber-400 uppercase tracking-wider">
                            {sec.title}
                          </span>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span
                            className={`font-mono font-bold tabular-nums ${
                              isSecDone ? 'text-emerald-400' : 'text-slate-400'
                            }`}
                          >
                            {secDoneCount}/{sec.items.length}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400 block mt-0.5">
                          {sec.recommendedTime}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 self-start sm:self-auto flex-wrap">
                        {onOpenTimer && !isWorkoutAlreadyLogged && sec.timerSectionId && (
                          <button
                            onClick={() => onOpenTimer(sec.timerSectionId)}
                            className="min-h-[36px] px-2.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1 bg-slate-900 border border-amber-500/30 hover:border-amber-400 text-amber-300 cursor-pointer"
                            title={`Pokreni timer za ${sec.title}`}
                          >
                            <Clock className="w-3 h-3 text-amber-400" />
                            <span>Timer</span>
                          </button>
                        )}
                        {onCompleteSection && !isWorkoutAlreadyLogged && (
                          <button
                            onClick={() =>
                              onCompleteSection(
                                sec.items.map(item => item.exerciseId),
                                !isSecDone
                              )
                            }
                            className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                              isSecDone
                                ? 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                                : 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 border border-emerald-500/40'
                            }`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{isSecDone ? 'Poništi' : 'Označi sekciju'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-2">
                      {sec.items.map(item => {
                        const ex = item.exercise;
                        const isReplaced =
                          item.isReplaced ||
                          !!exerciseReplacements[ex.id] ||
                          ex.id.includes('_replaced_') ||
                          ex.id.includes('_alt_');
                        return (
                          <ExerciseRow
                            key={item.exerciseId}
                            exercise={ex}
                            laterality={item.laterality}
                            isCompleted={item.isCompleted}
                            isSkipped={item.isSkipped}
                            accumulatedReps={exerciseReps[item.exerciseId] || 0}
                            recordedSets={exerciseSets?.[item.exerciseId]}
                            onSelect={() => onSelectExercise(ex)}
                            onToggle={() => onToggleExercise(item.exerciseId)}
                            onToggleSkip={
                              onToggleSkipExercise
                                ? () => onToggleSkipExercise(item.exerciseId)
                                : undefined
                            }
                            isReplaced={isReplaced}
                            canSwap={!isWorkoutAlreadyLogged && !item.isFullBonus}
                            onSwapClick={() => setExerciseToSwap(ex)}
                            onResetClick={() => onResetExercise && onResetExercise(item.exerciseId)}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {canonicalExercises.map(item => {
                const ex = item.exercise;
                const isReplaced =
                  item.isReplaced ||
                  !!exerciseReplacements[ex.id] ||
                  ex.id.includes('_replaced_') ||
                  ex.id.includes('_alt_');
                return (
                  <ExerciseRow
                    key={item.exerciseId}
                    exercise={ex}
                    laterality={item.laterality}
                    isCompleted={item.isCompleted}
                    isSkipped={item.isSkipped}
                    accumulatedReps={exerciseReps[item.exerciseId] || 0}
                    recordedSets={exerciseSets?.[item.exerciseId]}
                    onSelect={() => onSelectExercise(ex)}
                    onToggle={() => onToggleExercise(item.exerciseId)}
                    onToggleSkip={
                      onToggleSkipExercise
                        ? () => onToggleSkipExercise(item.exerciseId)
                        : undefined
                    }
                    isReplaced={isReplaced}
                    canSwap={!isWorkoutAlreadyLogged && !item.isFullBonus}
                    onSwapClick={() => setExerciseToSwap(ex)}
                    onResetClick={() => onResetExercise && onResetExercise(item.exerciseId)}
                  />
                );
              })}
            </div>
          )}

          {/* Optional Cooldown / Finishing Mobility Block */}
          {!isMicroMode && workout.cooldownSteps && workout.cooldownSteps.length > 0 && (
            <div className="mt-4 pt-3.5 border-t border-slate-800/80 space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Hlađenje & završna mobilnost (3–5 min)
              </div>
              <ul className="space-y-1.5 text-xs text-slate-300 leading-relaxed">
                {workout.cooldownSteps.map((step, idx) => (
                  <li key={step.id || idx} className="flex items-start gap-2">
                    <span className="text-emerald-400 font-mono shrink-0">{idx + 1}.</span>
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-200">{step.name}</span>
                      <span className="text-slate-500 mx-1.5" aria-hidden="true">·</span>
                      <span className="font-mono text-amber-300/90">{step.durationOrReps}</span>
                      {step.cue && (
                        <span className="block text-[11px] text-slate-400 mt-0.5">{step.cue}</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Completion & Secondary Actions */}
          <div className="mt-6 pt-4 border-t border-slate-800 flex flex-col gap-3">
            {workout.type === 'benchmark' && !isWorkoutAlreadyLogged && onOpenBenchmarkModal ? (
              <button
                onClick={onOpenBenchmarkModal}
                className="w-full min-h-[48px] px-6 py-3 rounded-2xl font-extrabold text-sm flex items-center justify-center gap-2 transition-all shadow-md bg-gradient-to-r from-amber-400 to-emerald-400 text-slate-950 hover:opacity-95 cursor-pointer"
              >
                <Trophy className="w-5 h-5" />
                <span>
                  {[
                    exerciseReps.bench_wall_sit,
                    exerciseReps.bench_plank,
                    exerciseReps.bench_max_pushups,
                    exerciseReps.bench_upper_back_hold,
                  ].filter(v => (v || 0) > 0).length === 4
                    ? 'Pregledaj & Spremi Benchmark (do 120 XP)'
                    : 'Završi Benchmark & Spremi (do 120 XP)'}
                </span>
              </button>
            ) : (
              <button
                onClick={onCompleteWorkout}
                className={`w-full min-h-[48px] px-6 py-3 rounded-2xl font-extrabold text-sm flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer ${
                  isWorkoutAlreadyLogged
                    ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    : completedCount === totalExercises
                    ? 'bg-gradient-to-r from-amber-500 to-emerald-500 text-slate-950 hover:opacity-95 shadow-emerald-500/20'
                    : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                }`}
              >
                <CheckCircle2 className="w-5 h-5" />
                <span>
                  {isWorkoutAlreadyLogged ? 'Ažuriraj Dnevnik Treninga' : 'Završi & Spremi Trening'}
                </span>
              </button>
            )}

            {!isWorkoutAlreadyLogged && (onLogRestDay || onSkipWorkout) && (
              <div className="flex items-center justify-between gap-2">
                {onLogRestDay && (
                  <button
                    onClick={onLogRestDay}
                    className="flex-1 min-h-[44px] px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-emerald-500/40 text-slate-300 hover:text-emerald-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    title="Zabilježi dan odmora – čuva niz (streak) bez forsiranja!"
                  >
                    <HeartPulse className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Pametan Odmor (čuva niz)</span>
                  </button>
                )}

                {onSkipWorkout && (
                  <button
                    onClick={() => setShowSkipConfirm(true)}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-400 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    title="Preskoči trening danas"
                  >
                    <XCircle className="w-4 h-4" />
                    <span>Preskoči</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Skip Confirmation Modal */}
      {showSkipConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200">
          <div className="w-full max-w-sm bg-slate-900 border border-rose-500/40 rounded-3xl p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-500/20 text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">Želiš preskočiti trening?</h3>
                <p className="text-[11px] text-slate-400">Posljedice preskakanja:</p>
              </div>
            </div>

            <ul className="text-xs text-rose-200 space-y-1.5 bg-slate-950 p-3 rounded-xl border border-rose-500/20 list-disc list-inside font-medium">
              <li>Nema napretka u nivoima za danas.</li>
              <li>Troši se 1 zaštita niza (ako je imaš).</li>
              <li>Ako nemaš zaštite, niz (streak) se vraća na 0!</li>
            </ul>

            <div className="p-2.5 rounded-xl bg-emerald-950/30 border border-emerald-500/30 text-[11px] text-emerald-300 leading-normal">
              <strong>Bolja opcija:</strong> Ako si umoran, klikni <strong>"Pametan Odmor"</strong> — čuva niz bez forsiranja.
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                onClick={() => setShowSkipConfirm(false)}
                className="flex-1 min-h-[44px] rounded-xl bg-slate-800 text-slate-200 font-bold text-xs hover:bg-slate-700 cursor-pointer"
              >
                Ipak ću odraditi
              </button>
              <button
                onClick={() => {
                  setShowSkipConfirm(false);
                  if (onSkipWorkout) onSkipWorkout();
                }}
                className="flex-1 min-h-[44px] rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs cursor-pointer"
              >
                Preskoči danas
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single Exercise Swap Modal */}
      {exerciseToSwap && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200">
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center">
                  <RefreshCw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Zamijeni Vježbu</h3>
                  <p className="text-[11px] text-slate-400">
                    {exerciseToSwap.croatianName || exerciseToSwap.name}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setExerciseToSwap(null)}
                className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-300">
              Odaberi drugu vježbu za istu ili srodnu mišićnu skupinu:
            </p>

            <div className="space-y-2.5">
              {getExerciseAlternatives(
                exerciseToSwap,
                displayedExercises,
                ownedEquipment,
                benchmarkScale
              ).filter(isExerciseAlternativeAllowed).map(alt => (
                <div
                  key={alt.id}
                  className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 hover:border-emerald-500/40 transition-all flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-bold text-emerald-400">
                        {alt.croatianName || alt.name}
                      </h4>
                      <span className="text-[11px] font-mono font-bold text-amber-400">
                        {alt.sets}x {alt.reps}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                      {alt.description}
                    </p>
                    <div className="text-[10px] text-emerald-400/90 mt-1.5 flex items-start gap-1">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      <span>{alt.backFriendlyTip}</span>
                    </div>
                  </div>

                  <button
                    onClick={() => {
                      if (onSwapExercise) {
                        onSwapExercise(exerciseToSwap, alt);
                      }
                      setExerciseToSwap(null);
                    }}
                    className="w-full min-h-[42px] px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <span>Odaberi ovu zamjenu</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {getExerciseAlternatives(exerciseToSwap, displayedExercises, ownedEquipment, benchmarkScale).filter(isExerciseAlternativeAllowed).length === 0 && (
                <p className="text-xs text-slate-400 rounded-xl border border-slate-800 bg-slate-950 p-3">
                  Nema sigurnih alternativa koje su kompatibilne s opremom i trenutačnim prijavljenim simptomima.
                </p>
              )}
            </div>

            <button
              onClick={() => setExerciseToSwap(null)}
              className="w-full min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs transition-colors cursor-pointer"
            >
              Zatvori
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

interface ExerciseRowProps {
  exercise: ExerciseItem;
  laterality?: LateralityMode;
  isCompleted: boolean;
  isSkipped?: boolean;
  accumulatedReps: number;
  recordedSets?: PerformedSetRecord[];
  onSelect: () => void;
  onToggle: () => void;
  onToggleSkip?: () => void;
  isReplaced?: boolean;
  onSwapClick?: () => void;
  onResetClick?: () => void;
  canSwap?: boolean;
}

const ExerciseRow: React.FC<ExerciseRowProps> = ({
  exercise,
  laterality = 'bilateral',
  isCompleted,
  isSkipped = false,
  accumulatedReps,
  recordedSets,
  onSelect,
  onToggle,
  onToggleSkip,
  isReplaced = false,
  onSwapClick,
  onResetClick,
  canSwap = true,
}) => {
  return (
    <div
      className={`group flex items-center justify-between gap-3 p-3.5 rounded-2xl border transition-all ${
        isCompleted
          ? 'bg-slate-950/80 border-emerald-500/30 text-slate-400'
          : isSkipped
          ? 'bg-slate-950/50 border-slate-800/60 text-slate-500 opacity-75'
          : isReplaced
          ? 'bg-slate-950 border-emerald-500/40 text-white'
          : 'bg-slate-950 border-slate-800/80 hover:border-slate-700 text-white'
      }`}
    >
      {/* Left Checkbox */}
      <button
        onClick={onToggle}
        className={`rounded-xl flex items-center justify-center shrink-0 transition-colors min-h-[44px] min-w-[44px] cursor-pointer ${
          isCompleted
            ? 'bg-emerald-500 text-slate-950 font-bold'
            : 'bg-slate-900 border border-slate-700 text-slate-500 hover:text-white hover:border-amber-500'
        }`}
      >
        {isCompleted ? (
          <CheckCircle2 className="w-5 h-5" />
        ) : (
          <div className="w-3.5 h-3.5 rounded-full border border-slate-600" />
        )}
      </button>

      {/* Middle Clickable Details */}
      <div onClick={onSelect} className="flex-1 cursor-pointer min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <h4
            className={`text-sm font-bold truncate ${
              isCompleted || isSkipped
                ? 'line-through text-slate-400'
                : 'text-slate-100 group-hover:text-amber-300'
            }`}
          >
            {exercise.croatianName || exercise.name}
          </h4>
          {isReplaced && (
            <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-label="Zamijenjeno" />
          )}
          {isSkipped && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-rose-300">
              <SkipForward className="w-3 h-3 shrink-0" />
              <span>Preskočeno</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400 mt-0.5">
          <span className="font-mono text-amber-400 font-bold">
            {exercise.sets}x {exercise.reps}
          </span>
          {(() => {
            if (Array.isArray(recordedSets) && recordedSets.length > 0) {
              const s = summarizePerformedSets(recordedSets, laterality);
              const doneOrPartial = s.completedSetsCount + s.partialSetsCount;
              return (
                <span className="text-[11px] font-mono tabular-nums text-emerald-400">
                  ({doneOrPartial}/{exercise.sets} ser.)
                </span>
              );
            }
            if (accumulatedReps <= 0) return null;
            if (exercise.id.startsWith('bench_')) {
              return (
                <span className="text-[11px] font-mono text-emerald-400">
                  (Rezultat: {accumulatedReps}
                  {exercise.isTimed ? 's' : ' pon.'})
                </span>
              );
            }
            const effectiveTarget = getEffectiveDailyTarget(exercise);
            if (!effectiveTarget) return null;
            return (
              <span className="text-[11px] font-mono text-emerald-400">
                ({accumulatedReps}
                {exercise.isTimed ? 's' : ''}/{effectiveTarget}
                {exercise.isTimed ? 's' : ''})
              </span>
            );
          })()}
          {exercise.targetRpeRange && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-300 shrink-0">{exercise.targetRpeRange}</span>
            </>
          )}
          {exercise.tempo && (
            <>
              <span aria-hidden="true">·</span>
              <span className="truncate">{exercise.tempo}</span>
            </>
          )}
        </div>
        {exercise.progressionNote && !isCompleted && !isSkipped && (
          <div className="text-[11px] text-emerald-400/85 mt-0.5 truncate">
            {exercise.progressionNote}
          </div>
        )}
      </div>

      {/* Action Buttons: Skip, Swap / Reset & Chevron */}
      <div className="flex items-center gap-1 shrink-0">
        {canSwap && !isCompleted && onToggleSkip && (
          <button
            onClick={e => {
              e.stopPropagation();
              onToggleSkip();
            }}
            className={`min-h-[36px] px-2 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer ${
              isSkipped
                ? 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25'
                : 'bg-slate-900 border-slate-800 hover:border-rose-500/40 text-slate-500 hover:text-rose-300'
            }`}
            title={isSkipped ? 'Vrati vježbu u plan' : 'Označi ovu vježbu kao preskočenu'}
          >
            {isSkipped ? 'Vrati' : 'Presk.'}
          </button>
        )}

        {canSwap &&
          !isCompleted &&
          !isSkipped &&
          (isReplaced ? (
            <button
              onClick={e => {
                e.stopPropagation();
                if (onResetClick) onResetClick();
              }}
              className="min-h-[36px] px-2.5 text-[11px] font-semibold rounded-lg bg-slate-900 border border-slate-700 hover:border-amber-500/50 text-slate-300 hover:text-white transition-colors cursor-pointer"
              title="Vrati originalnu vježbu"
            >
              Poništi
            </button>
          ) : (
            <button
              onClick={e => {
                e.stopPropagation();
                if (onSwapClick) onSwapClick();
              }}
              className="min-h-[36px] px-2.5 text-[11px] font-semibold rounded-lg bg-slate-900 border border-slate-800 hover:border-emerald-500/50 text-slate-400 hover:text-emerald-400 transition-colors flex items-center gap-1 cursor-pointer"
              title="Zamijeni ovu vježbu sigurnom alternativom"
            >
              <RefreshCw className="w-3 h-3" />
              <span className="hidden xs:inline">Zamijeni</span>
            </button>
          ))}

        <button
          onClick={onSelect}
          className="p-2 text-slate-500 hover:text-amber-400 transition-colors shrink-0 min-h-[44px] min-w-[36px] flex items-center justify-center cursor-pointer"
          title="Upute & Savjet za leđa"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
};
