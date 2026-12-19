import React, { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Dumbbell,
  HeartPulse,
  ListChecks,
  Moon,
  RotateCcw,
  Trophy,
  Zap,
} from 'lucide-react';
import { BenchmarkResult } from '../types/workout';
import {
  buildBenchmarkComparison,
  formatBenchmarkValue,
  getBenchmarkForDate,
} from '../utils/benchmarkProgression';
import { DailyActivityStatus } from '../utils/dailyActivityStatus';
import {
  formatActivityTypeLabelHr,
  formatCompletedLogQuickSummaryHr,
  formatCompletionTimeZagreb,
} from '../utils/dailyActivityStatus';
import { getTimeUntilZagrebMidnight } from '../utils/dateUtils';
import { formatLogMetricsLine } from '../utils/loadMonitor';
import {
  deriveMicroCompletionStatus,
  formatMicroCompletionStatusHr,
} from '../utils/tataModeEngine';

export interface DailyCompletionCardProps {
  activityStatus: DailyActivityStatus;
  benchmarkHistory?: BenchmarkResult[];
  onReviewExercises?: () => void;
  onEditPrimaryLog?: () => void;
  canMoveTodayToYesterday?: boolean;
  yesterdayDateLabel?: string;
  onMoveTodayLogToYesterday?: () => void;
}

export const DailyCompletionCard: React.FC<DailyCompletionCardProps> = ({
  activityStatus,
  benchmarkHistory,
  onReviewExercises,
  onEditPrimaryLog,
  canMoveTodayToYesterday = false,
  yesterdayDateLabel,
  onMoveTodayLogToYesterday,
}) => {
  const [countdown, setCountdown] = useState(getTimeUntilZagrebMidnight());
  const [showTataExercises, setShowTataExercises] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(getTimeUntilZagrebMidnight());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const primaryLog = activityStatus.primaryLog;

  // Dedicated Rest Day View (NOT presented as a completed training session)
  if (activityStatus.status === 'rest_day' && primaryLog) {
    const loggedAt = formatCompletionTimeZagreb(primaryLog.completedAt);
    return (
      <section
        data-testid="daily-rest-day-card"
        aria-label="Dan odmora"
        className="bg-gradient-to-br from-sky-950/65 via-slate-900 to-slate-950 border border-sky-500/35 rounded-3xl p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-sky-500/20 border border-sky-400/40 text-sky-300 flex items-center justify-center shrink-0">
            <Moon className="w-7 h-7" />
          </div>
          <div className="min-w-0">
            <span className="text-xs font-bold uppercase tracking-wider text-sky-300 block">
              Pametan odmor · Regeneracija{loggedAt ? ` · ${loggedAt}` : ''}
            </span>
            <h2 className="text-xl sm:text-2xl font-black text-white mt-0.5">
              Danas je odabran dan odmora.
            </h2>
          </div>
        </div>

        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
          Svjesna regeneracija čuva leđa, zglobove i tvoj kontinuitet bez forsiranja. Novi trening otključava se sutra u ponoć.
        </p>

        {primaryLog.userNotes && primaryLog.userNotes.trim().length > 0 && (
          <div className="bg-slate-950/75 border border-slate-800 rounded-2xl px-4 py-3 text-xs text-slate-300 leading-relaxed">
            <span className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
              Napomena
            </span>
            {primaryLog.userNotes}
          </div>
        )}

        <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <HeartPulse className="w-5 h-5 text-sky-400 shrink-0" />
            <div>
              <h4 className="text-xs font-bold text-white">Sljedeći trening u ponoć</h4>
              <p className="text-[11px] text-slate-400">Zagrebačko vrijeme</p>
            </div>
          </div>
          <span className="text-lg font-bold font-mono text-sky-300">{countdown.formatted}</span>
        </div>

        {canMoveTodayToYesterday && onMoveTodayLogToYesterday && (
          <div className="bg-sky-950/35 border border-sky-500/35 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="font-bold text-sky-300 flex items-center gap-1.5 mb-0.5">
                <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                <span>Zabilježeno iza ponoći?</span>
              </span>
              Prebaci ovaj dan odmora na jučer ({yesterdayDateLabel || 'jučer'}) kako bi današnji dan ostao slobodan.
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
      </section>
    );
  }

  if (activityStatus.status !== 'completed_training' || !primaryLog) {
    return null;
  }

  const activityTypeLabel = formatActivityTypeLabelHr(primaryLog);
  const completedTimeHr = formatCompletionTimeZagreb(primaryLog.completedAt);
  const metricsLine = formatLogMetricsLine(primaryLog);
  const isTataPrimary = activityStatus.isPrimaryStandaloneTataMode;
  const isBenchmarkPrimary = activityStatus.isPrimaryBenchmark;
  const doneExercisesCount = Array.isArray(primaryLog.completedExerciseIds)
    ? primaryLog.completedExerciseIds.length
    : 0;
  const plannedExercisesCount = Array.isArray(primaryLog.plannedExerciseIds)
    ? primaryLog.plannedExerciseIds.length
    : Array.isArray(primaryLog.performedExercises)
      ? primaryLog.performedExercises.length
      : 0;
  const hasPainRating = typeof primaryLog.painRating === 'number';
  const difficultyLabel =
    primaryLog.difficultyFeedback === 'just_right'
      ? 'Taman'
      : primaryLog.difficultyFeedback === 'too_easy'
        ? 'Lagano'
        : primaryLog.difficultyFeedback === 'too_hard'
          ? 'Teško'
          : null;

  const benchmarkRecordForDay = isBenchmarkPrimary
    ? getBenchmarkForDate(benchmarkHistory, primaryLog.dateKey)
    : null;
  const benchmarkComparison = benchmarkRecordForDay
    ? buildBenchmarkComparison(benchmarkRecordForDay, benchmarkHistory)
    : null;

  return (
    <section
      data-testid="daily-completion-card"
      aria-label="Današnja aktivnost je završena"
      className="bg-gradient-to-br from-emerald-950/75 via-slate-900 to-slate-950 border border-emerald-500/40 rounded-3xl p-6 shadow-2xl space-y-5"
    >
      {/* Header */}
      <div className="flex items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-emerald-500 text-slate-950 flex items-center justify-center font-black shadow-lg shadow-emerald-500/20 shrink-0">
          {isTataPrimary ? <Zap className="w-7 h-7" /> : <Trophy className="w-8 h-8" />}
        </div>
        <div className="min-w-0">
          <span className="text-xs font-bold uppercase tracking-wider text-emerald-400 block">
            {activityTypeLabel}
            {completedTimeHr ? ` · Završeno u ${completedTimeHr}` : ''}
          </span>
          <h2 className="text-xl sm:text-2xl font-black text-white mt-0.5">
            Današnja aktivnost je završena
          </h2>
        </div>
      </div>

      {/* Primary activity title & status */}
      <div className="space-y-1.5">
        <p className="text-sm sm:text-base font-bold text-white leading-snug">
          {primaryLog.title}
        </p>
        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
          {isBenchmarkPrimary
            ? 'Rezultati mjerenja su spremljeni. Ispod vidiš stvarnu usporedbu s prethodnim valjanim mjerenjima — bez skrivenih pretpostavki.'
            : 'Odličan posao! Za danas je trening završen. Odmori leđa i posveti se obitelji — novi trening se otključava u ponoć.'}
        </p>
      </div>

      {/* Post-save Benchmark 2.0 Comparison Report */}
      {isBenchmarkPrimary && benchmarkComparison ? (
        <div
          data-testid="benchmark-comparison-report"
          className="bg-slate-950/85 border border-amber-500/30 rounded-2xl p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-[10px] uppercase font-bold tracking-wider text-amber-300 block">
                Izvještaj Benchmark 2.0
              </span>
              <p className="text-xs text-slate-300 mt-0.5">
                {benchmarkComparison.isFirstBenchmark
                  ? 'Prvi benchmark — postavljena je početna baza za buduće usporedbe.'
                  : `Valjanih testova: ${benchmarkComparison.validCount}/4 · Pokušano: ${benchmarkComparison.attemptedCount}/4`}
              </p>
            </div>
            {benchmarkComparison.hasLegacyComparison && (
              <span className="text-[10px] font-semibold px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-300">
                Uključuje stari zapis (kvaliteta nije bila evidentirana)
              </span>
            )}
          </div>

          <div className="space-y-2">
            {benchmarkComparison.rows.map(row => {
              const deltaTone =
                row.direction === 'improved'
                  ? 'text-emerald-400'
                  : row.direction === 'declined'
                    ? 'text-rose-400'
                    : row.direction === 'same'
                      ? 'text-amber-300'
                      : 'text-slate-400';

              return (
                <div
                  key={row.testId}
                  data-testid={`benchmark-report-row-${row.testId}`}
                  className="bg-slate-900/80 border border-slate-800 rounded-xl px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-white">{row.shortLabel}</span>
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                          row.currentQuality === 'valid'
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                            : row.currentQuality === 'pain_stopped'
                              ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                              : row.currentQuality === 'not_performed'
                                ? 'bg-slate-800 border-slate-700 text-slate-400'
                                : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                        }`}
                      >
                        {row.statusLabelHr}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                      Sada:{' '}
                      <strong className="text-slate-100">
                        {row.currentQuality === 'not_performed'
                          ? '—'
                          : formatBenchmarkValue(row.currentValue, row.unit)}
                      </strong>
                      {' · '}
                      Prethodni:{' '}
                      <span className="text-slate-300">
                        {row.previousValue !== null
                          ? `${formatBenchmarkValue(row.previousValue, row.unit)}${
                              row.previousIsLegacyUnverified ? ' (stari zapis)' : ''
                            }`
                          : 'nema'}
                      </span>
                    </div>
                  </div>
                  <span className={`text-[11px] font-bold font-mono shrink-0 ${deltaTone}`}>
                    {row.comparisonLabelHr}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* Key Metrics Grid for regular/non-benchmark workouts */
        <div className="space-y-2.5">
          {(primaryLog.durationMinutes > 0 || hasPainRating || difficultyLabel) && (
            <div className="grid grid-cols-3 gap-3 bg-slate-950/80 border border-slate-800 rounded-2xl p-4">
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Trajanje</span>
                <span className="text-sm font-bold text-white font-mono mt-0.5 block">
                  {typeof primaryLog.durationMinutes === 'number' && primaryLog.durationMinutes > 0
                    ? `${primaryLog.durationMinutes} min`
                    : '—'}
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Leđa / bol</span>
                <span className="text-sm font-bold text-emerald-400 font-mono mt-0.5 block">
                  {hasPainRating ? `${primaryLog.painRating}/5` : '—'}
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Osjećaj</span>
                <span className="text-xs font-bold text-amber-300 mt-1 block">
                  {difficultyLabel || '—'}
                </span>
              </div>
            </div>
          )}

          {/* Completed exercises / Tata Mode result summary */}
          {(doneExercisesCount > 0 ||
            isTataPrimary ||
            primaryLog.sessionConfirmedWithoutExerciseTracking) && (
            <div className="bg-slate-950/75 border border-emerald-500/25 rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-emerald-300 font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {isTataPrimary
                    ? formatMicroCompletionStatusHr(deriveMicroCompletionStatus(primaryLog))
                    : doneExercisesCount > 0 && plannedExercisesCount > 0
                      ? `Završeno ${doneExercisesCount}/${plannedExercisesCount} vježbi`
                      : doneExercisesCount > 0
                        ? `Završeno ${doneExercisesCount} vježbi`
                        : 'Sesija potvrđena kao cjelina'}
                </span>
              </span>
              {isTataPrimary && doneExercisesCount > 0 && plannedExercisesCount > 0 && (
                <span className="font-mono text-slate-300">
                  {doneExercisesCount}/{plannedExercisesCount} vježbi
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Metrics line & User notes */}
      <div className="space-y-2.5">

        {/* Cardio / Challenge / Benchmark metrics line */}
        {metricsLine && (
          <div className="bg-slate-950/70 border border-sky-500/25 rounded-2xl px-4 py-2.5 text-xs text-sky-200 font-mono">
            {metricsLine}
          </div>
        )}

        {/* User notes */}
        {primaryLog.userNotes && primaryLog.userNotes.trim().length > 0 && (
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl px-4 py-3 text-xs text-slate-300 leading-relaxed">
            <span className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
              Napomena
            </span>
            {primaryLog.userNotes}
          </div>
        )}
      </div>

      {/* Read-only exercise list toggle for standalone Tata Mode primary log */}
      {isTataPrimary &&
        Array.isArray(primaryLog.performedExercises) &&
        primaryLog.performedExercises.length > 0 && (
          <div className="space-y-2">
            <button
              type="button"
              data-testid="tata-mode-review-exercises-btn"
              onClick={() => setShowTataExercises(prev => !prev)}
              className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <ListChecks className="w-4 h-4 text-emerald-400" />
              <span>
                {showTataExercises ? 'Sakrij pregled vježbi' : 'Pregledaj zabilježene vježbe'}
              </span>
            </button>
            {showTataExercises && (
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3.5 space-y-2">
                {primaryLog.performedExercises.map((ex, idx) => (
                  <div
                    key={`${ex.exerciseId}-${idx}`}
                    className="flex items-center justify-between gap-2 text-xs border-b border-slate-800/70 last:border-b-0 pb-1.5 last:pb-0"
                  >
                    <span className="text-slate-200 font-semibold truncate">{ex.name}</span>
                    <span
                      className={`text-[10px] font-bold uppercase shrink-0 ${
                        ex.status === 'completed'
                          ? 'text-emerald-400'
                          : ex.status === 'skipped'
                            ? 'text-rose-300'
                            : 'text-slate-400'
                      }`}
                    >
                      {ex.status === 'completed'
                        ? 'Odrađeno'
                        : ex.status === 'skipped'
                          ? 'Preskočeno'
                          : 'Nepotvrđeno'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

      {/* Additional completed logs on the same date (strictly inside the single daily completion card) */}
      {activityStatus.additionalLogs.length > 0 && (
        <div
          data-testid="daily-additional-activities"
          className="bg-slate-950/75 border border-slate-800 rounded-2xl p-3.5 space-y-2"
        >
          <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block">
            Dodatni zapisi danas ({activityStatus.additionalLogs.length})
          </span>
          <div className="space-y-1.5">
            {activityStatus.additionalLogs.map(extra => {
              const summary = formatCompletedLogQuickSummaryHr(extra);
              const extraTime = formatCompletionTimeZagreb(extra.completedAt);
              return (
                <div
                  key={`${extra.dateKey}_${extra.workoutId}`}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 bg-slate-900/80 border border-slate-800/80 rounded-xl px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-bold text-slate-100 block truncate">{extra.title}</span>
                    <span className="text-[11px] text-slate-400">
                      {formatActivityTypeLabelHr(extra)}
                      {extraTime ? ` · ${extraTime}` : ''}
                    </span>
                  </div>
                  {summary && (
                    <span className="text-[11px] font-mono text-emerald-300 shrink-0">
                      {summary}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Midnight Countdown */}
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

      {/* Move to yesterday helper (only when applicable for main slot log) */}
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

      {/* Review & Update actions for non-standalone primary logs (never a new training CTA) */}
      {!isTataPrimary && (onReviewExercises || onEditPrimaryLog) && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 pt-1">
          {onReviewExercises && (
            <button
              type="button"
              data-testid="daily-review-exercises-btn"
              onClick={onReviewExercises}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Dumbbell className="w-4 h-4 text-amber-400" />
              <span>Pregledaj vježbe</span>
            </button>
          )}

          {onEditPrimaryLog && (
            <button
              type="button"
              data-testid="daily-edit-log-btn"
              onClick={onEditPrimaryLog}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4 text-emerald-400" />
              <span>
                {isBenchmarkPrimary
                  ? 'Ažuriraj benchmark rezultate'
                  : 'Ažuriraj bilješku i parametre'}
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  );
};
