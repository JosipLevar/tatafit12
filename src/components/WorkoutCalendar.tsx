import React, { useEffect, useMemo, useState } from 'react';
import {
  DailyWorkout,
  ExerciseItem,
  ReadinessLevel,
  TataWorkoutMode,
  UserProgression,
  WorkoutLog,
} from '../types/workout';
import {
  CROATIAN_DAYS,
  formatZagrebDateNice,
  getZagrebDateString,
  getZagrebYesterdayDateString,
} from '../utils/dateUtils';
import { generateWorkoutForDate } from '../utils/dailyWorkoutGenerator';
import { getWorkoutDurationInfo, transformExerciseForMode } from '../utils/exerciseTarget';
import { formatLogMetricsLine } from '../utils/loadMonitor';
import { getCanonicalWorkoutLogIdentity } from '../utils/workoutLogSanitizer';
import {
  ArrowLeftRight,
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  HeartPulse,
  Lock,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';

const CROATIAN_MONTHS = [
  'Siječanj',
  'Veljača',
  'Ožujak',
  'Travanj',
  'Svibanj',
  'Lipanj',
  'Srpanj',
  'Kolovoz',
  'Rujan',
  'Listopad',
  'Studeni',
  'Prosinac',
];

interface WorkoutCalendarProps {
  selectedDateKey?: string;
  onSelectedDateChange?: (dateKey: string) => void;
  progression: UserProgression;
  logs: WorkoutLog[];
  todayReadinessLevel?: ReadinessLevel;
  defaultMode: TataWorkoutMode;
  onSelectExercise: (exercise: ExerciseItem) => void;
  onRequestCompleteDate: (dateKey: string, workout: DailyWorkout, mode: TataWorkoutMode) => void;
  onRequestBenchmarkDate: (dateKey: string) => void;
  onLogRestDayForDate: (dateKey: string) => void;
  onMoveTodayLogToYesterday?: () => void;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function buildMonthGrid(year: number, monthIndex0: number): Array<{ dateKey: string | null; dayNum: number | null }> {
  const firstDayUtc = new Date(Date.UTC(year, monthIndex0, 1));
  // Convert Sunday=0..Saturday=6 into Monday=0..Sunday=6
  const startOffset = (firstDayUtc.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();

  const cells: Array<{ dateKey: string | null; dayNum: number | null }> = [];
  for (let i = 0; i < startOffset; i++) {
    cells.push({ dateKey: null, dayNum: null });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      dateKey: `${year}-${pad2(monthIndex0 + 1)}-${pad2(d)}`,
      dayNum: d,
    });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ dateKey: null, dayNum: null });
  }
  return cells;
}

export const WorkoutCalendar: React.FC<WorkoutCalendarProps> = ({
  selectedDateKey: selectedDateKeyProp,
  onSelectedDateChange,
  progression,
  logs,
  todayReadinessLevel,
  defaultMode,
  onSelectExercise,
  onRequestCompleteDate,
  onRequestBenchmarkDate,
  onLogRestDayForDate,
  onMoveTodayLogToYesterday,
}) => {
  const todayStr = getZagrebDateString();
  const yesterdayStr = getZagrebYesterdayDateString(todayStr);

  const [todayYear, todayMonth] = todayStr.split('-').map(Number);
  const initialDateKey = selectedDateKeyProp || todayStr;
  const [initialYear, initialMonth] = initialDateKey.split('-').map(Number);
  const [viewYear, setViewYear] = useState<number>(initialYear || todayYear);
  const [viewMonth0, setViewMonth0] = useState<number>((initialMonth || todayMonth) - 1);
  const [internalSelectedDateKey, setInternalSelectedDateKey] = useState<string>(initialDateKey);
  const selectedDateKey = selectedDateKeyProp || internalSelectedDateKey;
  const setSelectedDateKey = (dateKey: string) => {
    setInternalSelectedDateKey(dateKey);
    onSelectedDateChange?.(dateKey);
    const [year, month] = dateKey.split('-').map(Number);
    if (year && month >= 1 && month <= 12) {
      setViewYear(year);
      setViewMonth0(month - 1);
    }
  };
  const [selectedMode, setSelectedMode] = useState<TataWorkoutMode>(defaultMode);

  useEffect(() => {
    if (!selectedDateKeyProp) return;
    setInternalSelectedDateKey(selectedDateKeyProp);
    const [year, month] = selectedDateKeyProp.split('-').map(Number);
    if (year && month >= 1 && month <= 12) {
      setViewYear(year);
      setViewMonth0(month - 1);
    }
  }, [selectedDateKeyProp]);

  // Keep every session for a date. The primary log is only a display choice;
  // distinct sessionIds must never disappear from the calendar's day summary.
  const logsByDate = useMemo(() => {
    const map = new Map<string, WorkoutLog[]>();
    const priority = (s: WorkoutLog['status']) =>
      s === 'completed' ? 3 : s === 'rest_day' ? 2 : 1;

    const uniqueByIdentity = new Map<string, WorkoutLog>();
    logs.forEach(log => {
      const identity = getCanonicalWorkoutLogIdentity(log);
      const previous = uniqueByIdentity.get(identity);
      if (!previous || (log.completedAt || '').localeCompare(previous.completedAt || '') >= 0) {
        uniqueByIdentity.set(identity, log);
      }
    });
    uniqueByIdentity.forEach(log => {
      const list = map.get(log.dateKey) || [];
      list.push(log);
      map.set(log.dateKey, list);
    });

    for (const list of map.values()) {
      list.sort((a, b) => {
        const byStatus = priority(b.status) - priority(a.status);
        if (byStatus !== 0) return byStatus;
        return (b.completedAt || '').localeCompare(a.completedAt || '');
      });
    }
    return map;
  }, [logs]);

  const logByDate = useMemo(() => {
    const primaryByDate = new Map<string, WorkoutLog>();
    logsByDate.forEach((dayLogs, dateKey) => {
      if (dayLogs[0]) primaryByDate.set(dateKey, dayLogs[0]);
    });
    return primaryByDate;
  }, [logsByDate]);

  const monthCells = useMemo(() => buildMonthGrid(viewYear, viewMonth0), [viewYear, viewMonth0]);

  const handlePrevMonth = () => {
    if (viewMonth0 === 0) {
      setViewYear(y => y - 1);
      setViewMonth0(11);
    } else {
      setViewMonth0(m => m - 1);
    }
  };

  const isViewingCurrentOrFutureMonth =
    viewYear > todayYear || (viewYear === todayYear && viewMonth0 >= todayMonth - 1);

  const handleNextMonth = () => {
    if (isViewingCurrentOrFutureMonth) return;
    if (viewMonth0 === 11) {
      setViewYear(y => y + 1);
      setViewMonth0(0);
    } else {
      setViewMonth0(m => m + 1);
    }
  };

  const handleJumpToday = () => {
    setViewYear(todayYear);
    setViewMonth0(todayMonth - 1);
    setSelectedDateKey(todayStr);
  };

  const selectedLogs = logsByDate.get(selectedDateKey) || [];
  const selectedLog = selectedLogs[0];
  const isFutureDate = selectedDateKey > todayStr;
  const isTodaySelected = selectedDateKey === todayStr;
  const isYesterdaySelected = selectedDateKey === yesterdayStr;

  const selectedWorkout = useMemo(
    () =>
      isFutureDate
        ? null
        : generateWorkoutForDate(
            selectedDateKey,
            todayStr,
            progression,
            logs,
            todayReadinessLevel
          ),
    [isFutureDate, selectedDateKey, todayStr, progression, logs, todayReadinessLevel]
  );

  // Check if today's unlogged workout is back/benchmark and yesterday shares the same type
  const todayPlannedWorkout = useMemo(
    () =>
      generateWorkoutForDate(todayStr, todayStr, progression, logs, todayReadinessLevel),
    [todayStr, progression, logs, todayReadinessLevel]
  );

  const todayHasCompletedOrRest = Boolean(
    logByDate.get(todayStr) &&
      (logByDate.get(todayStr)?.status === 'completed' || logByDate.get(todayStr)?.status === 'rest_day')
  );
  const yesterdayHasCompletedOrRest = Boolean(
    logByDate.get(yesterdayStr) &&
      (logByDate.get(yesterdayStr)?.status === 'completed' ||
        logByDate.get(yesterdayStr)?.status === 'rest_day')
  );

  const willUnlockNewTodayWorkout =
    Boolean(selectedWorkout) &&
    isYesterdaySelected &&
    !selectedLog?.status?.match(/completed|rest_day/) &&
    !todayHasCompletedOrRest &&
    (selectedWorkout!.type === 'back_bulletproof' || selectedWorkout!.type === 'benchmark') &&
    todayPlannedWorkout.type === selectedWorkout!.type;

  const effectiveMode: TataWorkoutMode =
    selectedLog?.status === 'completed' && selectedLog.modeUsed
      ? selectedLog.modeUsed
      : selectedWorkout?.type === 'benchmark'
      ? 'standard'
      : selectedMode;

  const isMicro =
    Boolean(selectedWorkout) && effectiveMode === 'micro' && selectedWorkout!.type !== 'benchmark';
  const durationInfo = selectedWorkout
    ? getWorkoutDurationInfo(selectedWorkout, effectiveMode, false)
    : null;

  const baseExercises = !selectedWorkout
    ? []
    : isMicro && selectedWorkout.microExercises && selectedWorkout.microExercises.length > 0
    ? selectedWorkout.microExercises
    : selectedWorkout.exercises;

  const displayedExercises = selectedWorkout
    ? baseExercises.map(ex =>
        transformExerciseForMode(ex, effectiveMode, false, selectedWorkout.type)
      )
    : [];

  const completedExSet = new Set(selectedLog?.completedExerciseIds || []);

  const canMarkCompleted =
    !isFutureDate && (!selectedLog || selectedLog.status === 'skipped');

  const canMoveTodayToYesterday =
    isTodaySelected &&
    todayHasCompletedOrRest &&
    !yesterdayHasCompletedOrRest &&
    Boolean(onMoveTodayLogToYesterday);

  const shortYesterdayLabel = `${yesterdayStr.slice(8, 10)}.${yesterdayStr.slice(5, 7)}.`;

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 space-y-5 shadow-xl">
      {/* Calendar Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
            <CalendarIcon className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-white leading-tight">
              Kalendar Treninga
            </h3>
            <p className="text-[11px] text-slate-400">
              Klikni bilo koji datum za pregled vježbi ili naknadni unos
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {(viewYear !== todayYear || viewMonth0 !== todayMonth - 1 || selectedDateKey !== todayStr) && (
            <button
              type="button"
              onClick={handleJumpToday}
              className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-amber-500/40 text-[11px] font-bold text-amber-300 transition-colors cursor-pointer"
            >
              Danas
            </button>
          )}
          <button
            type="button"
            onClick={handlePrevMonth}
            className="w-8 h-8 rounded-xl bg-slate-950 border border-slate-800 hover:border-slate-700 text-slate-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            aria-label="Prethodni mjesec"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="min-w-[116px] text-center text-xs sm:text-sm font-extrabold text-white">
            {CROATIAN_MONTHS[viewMonth0]} {viewYear}
          </span>
          <button
            type="button"
            onClick={handleNextMonth}
            disabled={isViewingCurrentOrFutureMonth}
            className={`w-8 h-8 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center transition-colors ${
              isViewingCurrentOrFutureMonth
                ? 'text-slate-600 opacity-40 cursor-not-allowed'
                : 'hover:border-slate-700 text-slate-300 hover:text-white cursor-pointer'
            }`}
            aria-label="Sljedeći mjesec"
            title={
              isViewingCurrentOrFutureMonth
                ? 'Budući dani otključavaju se u ponoć'
                : 'Sljedeći mjesec'
            }
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Weekday Labels + Calendar Grid */}
      <div className="space-y-1.5">
        <div className="grid grid-cols-7 gap-1 text-center">
          {CROATIAN_DAYS.map(day => (
            <div
              key={day}
              className="text-[10px] font-bold uppercase tracking-wider text-slate-500 py-1"
            >
              {day}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {monthCells.map((cell, idx) => {
            if (!cell.dateKey || cell.dayNum === null) {
              return <div key={`empty_${idx}`} className="min-h-[48px] sm:min-h-[52px]" />;
            }

            const log = logByDate.get(cell.dateKey);
            const isSelected = cell.dateKey === selectedDateKey;
            const isToday = cell.dateKey === todayStr;
            const isFuture = cell.dateKey > todayStr;
            const isCompleted = log?.status === 'completed';
            const isRest = log?.status === 'rest_day';
            const isSkipped = log?.status === 'skipped';
            const isBench = isCompleted && log?.type === 'benchmark';

            return (
              <button
                key={cell.dateKey}
                type="button"
                data-testid={`calendar-day-${cell.dateKey}`}
                aria-label={`Odaberi ${cell.dateKey}`}
                aria-pressed={isSelected}
                disabled={isFuture}
                onClick={() => {
                  if (!isFuture) setSelectedDateKey(cell.dateKey!);
                }}
                title={isFuture ? 'Trening za ovaj dan otključava se u ponoć' : undefined}
                className={`relative min-h-[48px] sm:min-h-[52px] rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-all ${
                  isFuture
                    ? 'bg-slate-950/35 border-slate-800/40 opacity-35 cursor-not-allowed'
                    : isSelected
                    ? 'bg-slate-800 border-amber-400 shadow-md shadow-amber-500/15 cursor-pointer'
                    : isCompleted
                    ? 'bg-emerald-950/35 border-emerald-500/30 hover:border-emerald-400/60 cursor-pointer'
                    : isRest
                    ? 'bg-teal-950/30 border-teal-500/30 hover:border-teal-400/60 cursor-pointer'
                    : isSkipped
                    ? 'bg-rose-950/20 border-rose-500/25 hover:border-rose-400/50 cursor-pointer'
                    : 'bg-slate-950/70 border-slate-800/80 hover:border-slate-700 cursor-pointer'
                } ${isToday && !isSelected ? 'ring-1 ring-amber-400/70' : ''}`}
              >
                <span
                  className={`text-xs font-mono font-bold leading-none ${
                    isFuture
                      ? 'text-slate-600'
                      : isSelected
                      ? 'text-amber-300'
                      : isToday
                      ? 'text-amber-400'
                      : isCompleted
                      ? 'text-white'
                      : 'text-slate-300'
                  }`}
                >
                  {cell.dayNum}
                </span>

                {/* Status Marker */}
                <div className="h-4 flex items-center justify-center">
                  {isFuture ? (
                    <Lock className="w-2.5 h-2.5 text-slate-600" />
                  ) : isCompleted ? (
                    <span
                      className="w-4 h-4 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center"
                      title={isBench ? 'Odrađen Benchmark' : 'Trening odrađen'}
                    >
                      <Check className="w-3 h-3 stroke-[3]" />
                    </span>
                  ) : isRest ? (
                    <span className="text-xs leading-none" title="Pametan odmor">
                      🌱
                    </span>
                  ) : isSkipped ? (
                    <X className="w-3 h-3 text-rose-400" />
                  ) : isToday ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                  ) : null}
                </div>

                {isBench && !isFuture && (
                  <span
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-400"
                    title="Mjesečni Benchmark"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Compact Legend */}
        <div className="flex items-center justify-center gap-4 pt-2 text-[11px] text-slate-400 flex-wrap">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 h-3.5 rounded-full bg-emerald-500 text-slate-950 inline-flex items-center justify-center">
              <Check className="w-2.5 h-2.5 stroke-[3]" />
            </span>
            <span>Odrađen trening</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span>🌱</span>
            <span>Pametan odmor</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <X className="w-3 h-3 text-rose-400" />
            <span>Preskočeno</span>
          </span>
        </div>
      </div>

      {/* Selected Day Full Workout Detail Card (Mirrors "Danas" View) */}
      <div className="bg-slate-950/90 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        {isFutureDate || !selectedWorkout ? (
          <div className="py-6 text-center space-y-2">
            <div className="w-10 h-10 rounded-2xl bg-slate-900 border border-slate-800 text-slate-400 mx-auto flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <h4 className="text-sm font-bold text-white">Trening se otključava u ponoć</h4>
            <p className="text-xs text-slate-400 max-w-xs mx-auto">
              Nadolazeći treninzi su zaključani do tog dana kako bi svaki dan u ponoć dobio svježi plan prilagođen tvojoj spremnosti.
            </p>
          </div>
        ) : (
        <>
        {/* Selected Date Header */}
        <div className="flex items-start justify-between gap-3 flex-wrap border-b border-slate-800/80 pb-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-extrabold uppercase tracking-wider text-amber-400">
                {formatZagrebDateNice(selectedDateKey)}
              </span>
              <span className="text-[11px] font-mono text-slate-500">{selectedDateKey}</span>
            </div>
            <h4 className="text-base sm:text-lg font-black text-white mt-0.5 leading-snug">
              {selectedLog?.status === 'rest_day'
                ? '🌱 Pametan Odmor & Regeneracija'
                : selectedWorkout.title}
            </h4>
            {selectedLog?.status !== 'rest_day' && durationInfo && (
              <div className="flex items-center gap-2 text-xs text-slate-400 mt-1 flex-wrap">
                <span className="font-semibold text-emerald-400">{selectedWorkout.typeLabel}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-slate-300">{durationInfo.label}</span>
                <span aria-hidden="true">·</span>
                <span>Nivo {selectedWorkout.level}</span>
              </div>
            )}
          </div>

          <div className="shrink-0">
            {selectedLog?.status === 'completed' ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-xs font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Odrađeno</span>
              </span>
            ) : selectedLog?.status === 'rest_day' ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-teal-500/15 border border-teal-500/35 text-teal-300 text-xs font-bold">
                <span>🌱</span>
                <span>Pametan odmor</span>
              </span>
            ) : selectedLog?.status === 'skipped' ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-300 text-xs font-bold">
                <X className="w-3.5 h-3.5" />
                <span>Preskočeno</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-semibold">
                <span>Nije odrađeno</span>
              </span>
            )}
          </div>
        </div>

        {/* One-Click Move Today's After-Midnight Workout to Yesterday */}
        {canMoveTodayToYesterday && (
          <div className="p-3.5 rounded-2xl bg-sky-950/35 border border-sky-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-sky-300 flex items-center gap-1.5">
                <ArrowLeftRight className="w-4 h-4 shrink-0" />
                <span>Odradio si iza ponoći?</span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                Prebaci ovaj trening na jučer (<strong>{shortYesterdayLabel}</strong>) kako bi ti današnji dan ostao slobodan za novi popodnevni trening.
              </p>
            </div>
            <button
              type="button"
              onClick={onMoveTodayLogToYesterday}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-extrabold text-xs shrink-0 transition-colors cursor-pointer"
            >
              Prebaci na {shortYesterdayLabel}
            </button>
          </div>
        )}

        {/* Notice when marking yesterday's Back or Benchmark will unlock a new workout today */}
        {willUnlockNewTodayWorkout && (
          <div className="p-3 rounded-xl bg-emerald-950/35 border border-emerald-500/35 text-xs text-emerald-200 flex items-start gap-2 leading-relaxed">
            <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Ako označiš ovaj <strong>{selectedWorkout.type === 'benchmark' ? 'Benchmark' : 'Spine & Hip'}</strong> trening kao odrađen za jučer, za <strong>Danas</strong> će se odmah preračunati i ponuditi novi trening.
            </span>
          </div>
        )}

        {/* Logged Summary Strip (when completed) */}
        {selectedLog?.status === 'completed' && (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2 bg-slate-900 border border-slate-800 rounded-xl p-3 text-center">
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Leđa</span>
                <span className="text-sm font-bold text-emerald-400 font-mono">
                  {typeof selectedLog.painRating === 'number' ? `${selectedLog.painRating}/5` : 'Nije zabilježeno'}
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Trajanje</span>
                <span className="text-sm font-bold text-white font-mono">
                  {selectedLog.durationMinutes > 0 ? `${selectedLog.durationMinutes} min` : 'Nije zabilježeno'}
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Osjećaj</span>
                <span className="text-xs font-bold text-amber-300">
                  {selectedLog.difficultyFeedback === 'just_right'
                    ? 'Taman'
                    : selectedLog.difficultyFeedback === 'too_easy'
                    ? 'Lagano'
                    : selectedLog.difficultyFeedback === 'too_hard'
                    ? 'Teško'
                    : 'Nije zabilježeno'}
                </span>
              </div>
            </div>
            {formatLogMetricsLine(selectedLog) && (
              <div className="text-[11px] font-mono text-sky-300 bg-slate-900 border border-sky-500/25 rounded-xl px-3 py-2">
                {formatLogMetricsLine(selectedLog)}
              </div>
            )}
            {selectedLog.userNotes && (
              <p className="text-xs text-slate-400 italic bg-slate-900/60 border border-slate-800/70 rounded-xl px-3 py-2">
                "{selectedLog.userNotes}"
              </p>
            )}
          </div>
        )}

        {selectedLogs.length > 1 && (
          <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="text-[10px] uppercase tracking-wider font-bold text-slate-500">
              Sve aktivnosti ovog dana ({selectedLogs.length})
            </div>
            {selectedLogs.slice(1).map(log => (
              <div key={log.sessionId || `${log.dateKey}_${log.workoutId}`} className="flex items-start justify-between gap-3 border-t border-slate-800 pt-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-200">{log.title}</div>
                  <div className="text-[10px] text-slate-500">
                    {log.status === 'completed' ? 'Odrađeno' : log.status === 'rest_day' ? 'Dan odmora' : 'Preskočeno'}
                    {log.durationMinutes > 0 ? ` · ${log.durationMinutes} min` : ''}
                  </div>
                </div>
                <div className="text-[10px] text-slate-400 shrink-0">
                  {typeof log.painRating === 'number' ? `Bol ${log.painRating}/5` : 'Bol —'}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Rest Day Explanation */}
        {selectedLog?.status === 'rest_day' ? (
          <p className="text-xs text-slate-300 leading-relaxed">
            Svjesno odabran dan oporavka i regeneracije (niz sačuvan).
            {selectedLog.userNotes ? ` „${selectedLog.userNotes}”` : ''}
          </p>
        ) : (
          <>
            <p className="text-xs text-slate-300 leading-relaxed">
              {selectedWorkout.description}
            </p>

            {/* Mode Selector for unlogged actionable days */}
            {canMarkCompleted &&
              selectedWorkout.type !== 'benchmark' &&
              selectedWorkout.type !== 'recovery_choice' && (
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] font-semibold text-slate-400">
                    Režim za ovaj dan:
                  </span>
                  <div className="inline-flex items-center p-1 rounded-xl bg-slate-900 border border-slate-800 gap-1">
                    {(['micro', 'standard', 'full'] as const).map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setSelectedMode(m)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                          selectedMode === m
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {m === 'micro' ? 'Micro' : m === 'standard' ? 'Standard' : 'Full'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

            {/* Exercise List (clickable to open full ExerciseModal) */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
                <Dumbbell className="w-3.5 h-3.5 text-amber-400" />
                <span>Vježbe ({displayedExercises.length})</span>
              </div>

              <div className="space-y-1.5">
                {displayedExercises.map(ex => {
                  const wasDone =
                    selectedLog?.status === 'completed' &&
                    (completedExSet.has(ex.id) || selectedLog?.sessionConfirmedWithoutExerciseTracking === true);
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      onClick={() => onSelectExercise(ex)}
                      className={`w-full text-left flex items-center justify-between gap-3 p-3 rounded-xl border transition-all cursor-pointer ${
                        wasDone
                          ? 'bg-slate-900/70 border-emerald-500/25 hover:border-emerald-500/50'
                          : 'bg-slate-900 border-slate-800 hover:border-amber-500/40'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {wasDone && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          )}
                          <span className="text-xs sm:text-sm font-bold text-slate-100 truncate">
                            {ex.croatianName || ex.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-400 mt-0.5">
                          <span className="font-mono text-amber-400 font-bold">
                            {ex.sets}x {ex.reps}
                          </span>
                          {ex.tempo && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate">{ex.tempo}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* Action Buttons for Unlogged Past / Today Dates */}
        {canMarkCompleted && (
          <div className="pt-3 border-t border-slate-800/80 flex flex-col sm:flex-row gap-2">
            {selectedWorkout.type === 'benchmark' ? (
              <button
                type="button"
                onClick={() => onRequestBenchmarkDate(selectedDateKey)}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-emerald-400 hover:opacity-95 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 transition-opacity cursor-pointer"
              >
                <Trophy className="w-4 h-4" />
                <span>Unesi Benchmark za ovaj dan (do 120 XP)</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  onRequestCompleteDate(selectedDateKey, selectedWorkout, effectiveMode)
                }
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Označi trening odrađenim za ovaj dan</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onLogRestDayForDate(selectedDateKey)}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 hover:border-teal-500/40 text-slate-200 hover:text-teal-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <HeartPulse className="w-4 h-4 text-teal-400 shrink-0" />
              <span>Pametan Odmor 🌱</span>
            </button>
          </div>
        )}

        </>
        )}
      </div>
    </div>
  );
};
