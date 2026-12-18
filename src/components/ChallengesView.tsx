import React, { useState } from 'react';
import {
  ChallengeId,
  UserProgression,
  WorkoutLog,
} from '../types/workout';
import {
  CHALLENGE_CATALOG,
  CHALLENGE_MAP,
  MAX_ACTIVE_CHALLENGES,
  canAcceptChallenge,
  evaluateChallengeProgress,
  getRemainingChallengeDays,
  normalizeChallengeState,
} from '../utils/challengeEngine';
import { Target, CheckCircle2, Clock, Plus, X, Award } from 'lucide-react';

interface ChallengesViewProps {
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  currentDateStr: string;
  onAcceptChallenge: (challengeId: ChallengeId) => void;
  onAbandonChallenge: (instanceId: string) => void;
}

function formatShortDate(dateKey?: string): string {
  if (!dateKey || dateKey.length !== 10) return '';
  return `${dateKey.slice(8, 10)}.${dateKey.slice(5, 7)}.${dateKey.slice(0, 4)}.`;
}

function formatDayMonth(dateKey?: string): string {
  if (!dateKey || dateKey.length !== 10) return '';
  return `${dateKey.slice(8, 10)}.${dateKey.slice(5, 7)}.`;
}

function formatRemainingDaysHr(days: number): string {
  if (days <= 0) return 'Isteklo';
  if (days === 1) return 'Zadnji dan';
  return `Preostalo: ${days} dana`;
}

export const ChallengesView: React.FC<ChallengesViewProps> = ({
  progression,
  workoutLogs,
  currentDateStr,
  onAcceptChallenge,
  onAbandonChallenge,
}) => {
  const [confirmAbandonId, setConfirmAbandonId] = useState<string | null>(null);

  const challengeState = normalizeChallengeState(progression.challengeState);
  const activeChallengeIds = new Set(challengeState.active.map(c => c.challengeId));
  const completedHistory = challengeState.history.filter(h => h.status === 'completed');
  const totalChallengeXp = completedHistory.reduce((sum, item) => sum + item.xpReward, 0);

  const availableDefinitions = CHALLENGE_CATALOG.filter(
    def => !activeChallengeIds.has(def.id)
  );

  return (
    <div className="space-y-6">
      {/* Simple Overview Header */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
              <Target className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-white">Izazovi</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Odaberi do {MAX_ACTIVE_CHALLENGES} kratkoročna cilja. Računaju se samo potvrđene
                aktivnosti, bez kazne za odmor ili napuštanje.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 bg-slate-950/80 border border-slate-800 rounded-2xl px-4 py-2.5 shrink-0">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-500 block">Aktivni</span>
              <span className="text-base font-bold font-mono text-white">
                {challengeState.active.length} / {MAX_ACTIVE_CHALLENGES}
              </span>
            </div>
            <div className="w-px h-7 bg-slate-800" />
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-500 block">Završeni</span>
              <span className="text-base font-bold font-mono text-emerald-400">
                {completedHistory.length}
              </span>
            </div>
            <div className="w-px h-7 bg-slate-800" />
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-500 block">Challenge XP</span>
              <span className="text-base font-bold font-mono text-amber-400">
                +{totalChallengeXp}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Section 1: Active Challenges */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-white uppercase tracking-wider">
            Aktivni izazovi ({challengeState.active.length}/{MAX_ACTIVE_CHALLENGES})
          </h3>
        </div>

        {challengeState.active.length === 0 ? (
          <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 text-xs text-slate-400">
            Trenutačno nemaš aktivnih izazova. Odaberi do {MAX_ACTIVE_CHALLENGES} izazova s popisa
            ispod kad ti odgovara.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {challengeState.active.map(instance => {
              const def = CHALLENGE_MAP[instance.challengeId];
              const liveEval = evaluateChallengeProgress(instance, workoutLogs);
              const progress = liveEval.progress;
              const target = liveEval.target;
              const pct = Math.min(100, Math.round((progress / Math.max(1, target)) * 100));
              const remainingDays = getRemainingChallengeDays(instance, currentDateStr);
              const isConfirmingAbandon = confirmAbandonId === instance.id;

              return (
                <div
                  key={instance.id}
                  className="bg-slate-900 border border-amber-500/35 rounded-2xl p-4 space-y-3.5 flex flex-col justify-between"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h4 className="text-base font-extrabold text-white">{def.title}</h4>
                        <p className="text-xs text-slate-300 mt-0.5">{def.conditionHr}</p>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-bold font-mono shrink-0">
                        +{def.xpReward} XP
                      </span>
                    </div>

                    {/* Progress bar */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-200">
                          Napredak: {progress} / {target} {def.unitLabelHr}
                        </span>
                        <span className="font-mono text-amber-300 font-bold">{pct}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-emerald-500 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        {formatRemainingDaysHr(remainingDays)}
                      </span>
                      <span className="font-mono">
                        {formatDayMonth(instance.startDateKey)} – {formatDayMonth(instance.endDateKey)}
                      </span>
                    </div>
                  </div>

                  {/* Abandon without penalty */}
                  <div className="pt-2 border-t border-slate-800/80">
                    {isConfirmingAbandon ? (
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-[11px] text-slate-300">
                          Napustiti bez kazne?
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmAbandonId(null)}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                          >
                            Odustani
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmAbandonId(null);
                              onAbandonChallenge(instance.id);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold cursor-pointer"
                          >
                            Da, napusti
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmAbandonId(instance.id)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        Napusti izazov
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Available Challenges */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-white uppercase tracking-wider">
            Dostupni izazovi
          </h3>
          {challengeState.active.length >= MAX_ACTIVE_CHALLENGES && (
            <span className="text-xs text-slate-400">
              Aktivna su već {MAX_ACTIVE_CHALLENGES} izazova
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {availableDefinitions.map(def => {
            const check = canAcceptChallenge(def.id, challengeState, currentDateStr);
            return (
              <div
                key={def.id}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h4 className="text-sm font-extrabold text-white">{def.title}</h4>
                    <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-bold font-mono shrink-0">
                      +{def.xpReward} XP
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">{def.conditionHr}</p>
                  <p className="text-[11px] text-slate-400">
                    Trajanje: {def.durationDays} dana
                  </p>
                </div>

                <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2">
                  {check.allowed ? (
                    <button
                      type="button"
                      onClick={() => onAcceptChallenge(def.id)}
                      className="w-full px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Prihvati izazov
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="w-full px-3.5 py-2 rounded-xl bg-slate-800/80 text-slate-400 text-xs font-semibold cursor-not-allowed"
                    >
                      {check.reasonHr || 'Nedostupno'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 3: Completed Challenges */}
      <section className="space-y-3">
        <h3 className="text-sm font-extrabold text-white uppercase tracking-wider flex items-center gap-2">
          <Award className="w-4 h-4 text-emerald-400" />
          <span>Završeni izazovi ({completedHistory.length})</span>
        </h3>

        {completedHistory.length === 0 ? (
          <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 text-xs text-slate-400">
            Još nema završenih izazova. Kad ispuniš uvjet aktivnog izazova, ovdje će se zabilježiti
            završetak i dodijeljeni XP.
          </div>
        ) : (
          <div className="space-y-2">
            {completedHistory.map(item => {
              const def = CHALLENGE_MAP[item.challengeId];
              return (
                <div
                  key={item.id}
                  className="bg-slate-900 border border-emerald-500/25 rounded-2xl px-4 py-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-white truncate">{def.title}</div>
                      <div className="text-[11px] text-slate-400">
                        Završeno: {formatShortDate(item.completedDateKey || item.endedDateKey)}
                      </div>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold font-mono shrink-0">
                    +{item.xpReward} XP
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
