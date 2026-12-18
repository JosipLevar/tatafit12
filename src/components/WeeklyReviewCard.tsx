import React, { useMemo, useState } from 'react';
import { UserProgression, WorkoutLog } from '../types/workout';
import { getZagrebDateString } from '../utils/dateUtils';
import {
  computeWeeklyReview,
  TrendDirection,
  WeeklyExerciseProgressStatus,
  WeeklyPillarComparison,
} from '../utils/weeklyReviewEngine';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  Minus,
  Sparkles,
  Target,
  TrendingUp,
  Trophy,
} from 'lucide-react';

interface WeeklyReviewCardProps {
  progression: UserProgression;
  logs: WorkoutLog[];
  asOfDateKey?: string;
}

const MAX_HISTORY_WEEK_OFFSET = 12;

function formatSignedDelta(delta: number, suffix = ''): string {
  if (delta > 0) return `+${delta}${suffix}`;
  if (delta < 0) return `${delta}${suffix}`;
  return `0${suffix}`;
}

function formatSessionsValue(value: number): string {
  return Number.isInteger(value) ? `${value}` : value.toFixed(1);
}

function getDeltaToneClass(delta: number): string {
  if (delta > 0) return 'text-emerald-400';
  if (delta < 0) return 'text-amber-400';
  return 'text-slate-400';
}

function renderTrendIcon(direction: TrendDirection) {
  switch (direction) {
    case 'up':
      return <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    case 'down':
      return <ArrowDownRight className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    case 'same':
      return <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
    case 'no_activity':
    default:
      return <Minus className="w-3.5 h-3.5 text-slate-600 shrink-0" />;
  }
}

function getPillarStatusMeta(status: WeeklyPillarComparison['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'neglected':
      return {
        label: 'Nedostaje',
        className: 'bg-rose-500/10 text-rose-300 border-rose-500/30',
      };
    case 'underrepresented':
      return {
        label: 'Nisko',
        className: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
      };
    case 'balanced':
      return {
        label: 'Uravnoteženo',
        className: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
      };
    case 'high_recent':
      return {
        label: 'Visoko',
        className: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
      };
  }
}

function getExerciseStatusMeta(status: WeeklyExerciseProgressStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'improved':
      return {
        label: 'Napredak',
        className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      };
    case 'caution':
      return {
        label: 'Oprez',
        className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      };
    case 'maintained':
    default:
      return {
        label: 'Stabilno',
        className: 'bg-slate-800 text-slate-300 border-slate-700',
      };
  }
}

export const WeeklyReviewCard: React.FC<WeeklyReviewCardProps> = ({
  progression,
  logs,
  asOfDateKey,
}) => {
  const [weekOffset, setWeekOffset] = useState(0);
  const effectiveAsOf = asOfDateKey || getZagrebDateString();

  const report = useMemo(
    () =>
      computeWeeklyReview(progression, logs, effectiveAsOf, {
        weekOffset,
      }),
    [progression, logs, effectiveAsOf, weekOffset]
  );

  const { window, activity, pillars, exerciseProgression, xpAndChallenges, recommendation } =
    report;

  return (
    <section
      aria-label="Tjedni pregled"
      className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-5"
    >
      {/* Header & Historical Week Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base font-extrabold text-white flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-emerald-400" />
              <span>Tjedni pregled</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-400 bg-slate-950 border border-slate-800 px-2 py-0.5 rounded-lg">
              {window.labelHr}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            {weekOffset === 0
              ? 'Zadnjih 7 dana u usporedbi s prethodnih 7 dana'
              : `Povijesni pregled (${weekOffset} ${weekOffset === 1 ? 'tjedan' : 'tjedna'} ranije)`}
          </p>
        </div>

        <div className="flex items-center gap-1.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setWeekOffset(prev => Math.min(MAX_HISTORY_WEEK_OFFSET, prev + 1))}
            disabled={weekOffset >= MAX_HISTORY_WEEK_OFFSET}
            className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-slate-700 disabled:opacity-40 text-xs font-bold text-slate-200 flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-default"
            title="Prikaži prethodni tjedan"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prethodni</span>
          </button>

          {weekOffset > 0 && (
            <button
              type="button"
              onClick={() => setWeekOffset(0)}
              className="px-2.5 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 text-xs font-bold text-emerald-300 transition-colors cursor-pointer"
            >
              Zadnjih 7d
            </button>
          )}

          <button
            type="button"
            onClick={() => setWeekOffset(prev => Math.max(0, prev - 1))}
            disabled={weekOffset === 0}
            className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-slate-700 disabled:opacity-40 text-xs font-bold text-slate-200 flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-default"
            title="Prikaži noviji tjedan"
          >
            <span>Noviji</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 1. Activity Analysis (Last 7d vs Previous 7d) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3.5">
          <div className="text-[11px] font-semibold text-slate-400">
            Potvrđene aktivnosti
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-black font-mono text-white">
              {activity.current.confirmedActivities}
            </span>
            <span className={`text-xs font-mono font-bold ${getDeltaToneClass(activity.activitiesDelta)}`}>
              {formatSignedDelta(activity.activitiesDelta)} vs pret. 7d
            </span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Prethodnih 7 dana: {activity.previous.confirmedActivities}
          </div>
        </div>

        <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3.5">
          <div className="text-[11px] font-semibold text-slate-400">
            Aktivni dani
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-black font-mono text-white">
              {activity.current.activeDays}
              <span className="text-sm text-slate-500 font-bold"> / 7</span>
            </span>
            <span className={`text-xs font-mono font-bold ${getDeltaToneClass(activity.activeDaysDelta)}`}>
              {formatSignedDelta(activity.activeDaysDelta)} vs pret. 7d
            </span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Prethodnih 7 dana: {activity.previous.activeDays} / 7
          </div>
        </div>

        <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3.5">
          <div className="text-[11px] font-semibold text-slate-400 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-sky-400" />
            <span>Ukupno trajanje</span>
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            {activity.current.totalDurationMinutes !== null ? (
              <>
                <span className="text-2xl font-black font-mono text-sky-300">
                  {activity.current.totalDurationMinutes} min
                </span>
                {activity.durationMinutesDelta !== null && (
                  <span
                    className={`text-xs font-mono font-bold ${getDeltaToneClass(
                      activity.durationMinutesDelta
                    )}`}
                  >
                    {formatSignedDelta(activity.durationMinutesDelta, ' min')}
                  </span>
                )}
              </>
            ) : (
              <span className="text-sm font-bold text-slate-500 pt-1">
                Nema pouzdanog trajanja
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {activity.current.isDurationPartial
              ? `Zabilježeno za ${activity.current.reliableDurationCount}/${activity.current.confirmedActivities} aktivnosti`
              : activity.previous.totalDurationMinutes !== null
              ? `Prethodnih 7 dana: ${activity.previous.totalDurationMinutes} min`
              : 'Računaju se samo potvrđene aktivnosti'}
          </div>
        </div>
      </div>

      {/* 2. Five Development Pillars (Training Balance Engine) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
            Pet razvojnih stupova
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            Aktivno {pillars.coveredPillarsCount}/5 (pret. 7d: {pillars.previousCoveredPillarsCount}/5)
          </span>
        </div>

        <div className="divide-y divide-slate-800/80 bg-slate-950 border border-slate-800/90 rounded-2xl overflow-hidden">
          {pillars.pillars.map(pillar => {
            const statusMeta = getPillarStatusMeta(pillar.status);
            return (
              <div
                key={pillar.domain}
                className="px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">
                    {pillar.labelHr}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {pillar.labelEn}
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <div className="text-right font-mono">
                    <div className="text-xs font-bold text-slate-100 flex items-center justify-end gap-1">
                      <span>{formatSessionsValue(pillar.currentSessions7d)}</span>
                      {renderTrendIcon(pillar.direction)}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      pret. {formatSessionsValue(pillar.previousSessions7d)}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-lg border min-w-[78px] text-center ${statusMeta.className}`}
                  >
                    {statusMeta.label}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] bg-slate-950/60 border border-slate-800/70 rounded-xl px-3 py-2">
          <div className="text-slate-300">
            <span className="text-slate-500">Najzastupljeniji: </span>
            <strong className="text-emerald-300">
              {pillars.mostRepresented ? pillars.mostRepresented.labelHr : 'Nema aktivnosti'}
            </strong>
          </div>
          <div className="text-slate-300">
            <span className="text-slate-500">Najmanje zastupljen: </span>
            <strong className="text-amber-300">
              {pillars.leastRepresented ? pillars.leastRepresented.labelHr : '—'}
            </strong>
          </div>
        </div>
      </div>

      {/* 3. Exercise Progression (Evidence-Strict) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
            <span>Napredak vježbi</span>
          </h3>
          {exerciseProgression.hasComparableData && (
            <span className="text-[11px] font-mono text-slate-400">
              {exerciseProgression.totalEvaluatedCount} usporedivo
            </span>
          )}
        </div>

        {!exerciseProgression.hasComparableData ? (
          <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3.5 text-xs text-slate-400 leading-relaxed">
            {exerciseProgression.unavailableReasonHr}
          </div>
        ) : (
          <div className="space-y-2">
            {exerciseProgression.items.map(item => {
              const badge = getExerciseStatusMeta(item.status);
              return (
                <div
                  key={item.exerciseId}
                  className="bg-slate-950 border border-slate-800/90 rounded-2xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">
                      {item.exerciseName}
                    </div>
                    <div className="text-[11px] font-mono text-slate-300 mt-0.5">
                      {item.evidenceSummaryHr}
                    </div>
                  </div>
                  <span
                    className={`self-start sm:self-center text-[10px] font-bold px-2 py-0.5 rounded-lg border shrink-0 ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. XP, Level & Challenges */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {/* XP & Level */}
        <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-white flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>XP i Level</span>
            </span>
            <span className="text-xs font-mono font-black text-amber-300">
              +{xpAndChallenges.xpEarned7d} XP (7d)
            </span>
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
            <span>
              Level <strong className="text-white">{xpAndChallenges.levelInfo.level}</strong>
            </span>
            <span>
              {xpAndChallenges.levelInfo.xpIntoLevel} / {xpAndChallenges.levelInfo.xpRequiredForNextLevel} XP
            </span>
          </div>

          <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-all duration-300"
              style={{ width: `${xpAndChallenges.levelInfo.progressPercent}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {xpAndChallenges.bonusXp7d > 0 || xpAndChallenges.challengeXp7d > 0
                ? `Akt. ${xpAndChallenges.activityXp7d} · Bon. ${xpAndChallenges.bonusXp7d} · Izaz. ${xpAndChallenges.challengeXp7d}`
                : `Ukupno XP: ${xpAndChallenges.levelInfo.totalXp}`}
            </span>
            <span className={`font-mono font-bold ${getDeltaToneClass(xpAndChallenges.xpDelta7d)}`}>
              {formatSignedDelta(xpAndChallenges.xpDelta7d, ' XP')}
            </span>
          </div>
        </div>

        {/* Challenges */}
        <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-white flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 text-emerald-400" />
              <span>Izazovi</span>
            </span>
            <span className="text-[11px] font-mono text-slate-400">
              Završeno: {xpAndChallenges.completedChallengesInWindow.length} · Aktivno:{' '}
              {xpAndChallenges.activeChallenges.length}
            </span>
          </div>

          {xpAndChallenges.completedChallengesInWindow.length === 0 &&
          xpAndChallenges.activeChallenges.length === 0 ? (
            <p className="text-xs text-slate-500">
              Nema završenih ni aktivnih izazova u ovom razdoblju.
            </p>
          ) : (
            <div className="space-y-1.5">
              {xpAndChallenges.completedChallengesInWindow.map(ch => (
                <div
                  key={ch.id}
                  className="flex items-center justify-between gap-2 text-xs bg-emerald-950/30 border border-emerald-500/25 rounded-xl px-2.5 py-1.5"
                >
                  <span className="text-emerald-200 font-semibold flex items-center gap-1.5 truncate">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">{ch.title}</span>
                  </span>
                  <span className="text-[11px] font-mono font-bold text-amber-300 shrink-0">
                    +{ch.xpReward} XP
                  </span>
                </div>
              ))}

              {xpAndChallenges.activeChallenges.map(ch => (
                <div
                  key={ch.id}
                  className="flex items-center justify-between gap-2 text-xs bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5"
                >
                  <span className="text-slate-200 font-semibold flex items-center gap-1.5 truncate">
                    <Target className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span className="truncate">{ch.title}</span>
                  </span>
                  <span className="text-[11px] font-mono text-sky-300 shrink-0">
                    {ch.progress}/{ch.target} · {ch.remainingDays}d
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 5. Concrete Next-Week Recommendation */}
      <div
        className={`rounded-2xl p-4 border space-y-2.5 ${
          recommendation.hasPainCaution
            ? 'bg-amber-950/25 border-amber-500/35'
            : 'bg-emerald-950/20 border-emerald-500/30'
        }`}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5 text-white">
            {recommendation.hasPainCaution ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Compass className="w-3.5 h-3.5 text-emerald-400" />
            )}
            <span>Preporuka za sljedeći tjedan</span>
          </h3>
          <span className="text-[10px] font-mono text-slate-300 bg-slate-950/80 border border-slate-800 px-2 py-0.5 rounded-lg">
            Sljedeći slot: {recommendation.nextStrengthSlot}
          </span>
        </div>

        <p className="text-sm font-bold text-white leading-snug">
          {recommendation.headlineHr}
        </p>

        <ul className="space-y-1.5 text-xs text-slate-200">
          {recommendation.actionStepsHr.map((step, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span className="text-emerald-400 font-bold mt-0.5">•</span>
              <span>{step}</span>
            </li>
          ))}
        </ul>

        <p className="text-[11px] text-slate-400 leading-relaxed pt-1 border-t border-slate-800/70">
          {recommendation.rationaleHr}
        </p>
      </div>
    </section>
  );
};
