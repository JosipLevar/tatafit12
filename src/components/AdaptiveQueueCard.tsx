import React, { useState } from 'react';
import {
  AdaptiveRecommendation,
  WorkoutType,
} from '../types/workout';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Moon,
  RotateCcw,
} from 'lucide-react';
import { ALL_DEVELOPMENT_DOMAINS } from '../utils/trainingBalanceEngine';

interface AdaptiveQueueCardProps {
  recommendation: AdaptiveRecommendation;
  activeWorkoutType: WorkoutType;
  isSwappedByUser: boolean;
  isWorkoutAlreadyLogged: boolean;
  onSelectWorkoutType: (type: WorkoutType) => void;
  onResetToRecommended: () => void;
  onLogRestDay: () => void;
}

export const AdaptiveQueueCard: React.FC<AdaptiveQueueCardProps> = ({
  recommendation,
  activeWorkoutType,
  isSwappedByUser,
  isWorkoutAlreadyLogged,
  onSelectWorkoutType,
  onResetToRecommended,
  onLogRestDay,
}) => {
  const [showAlternatives, setShowAlternatives] = useState(false);
  const [showDomains, setShowDomains] = useState(false);

  const {
    queueState,
    balanceReport,
    headlineHr,
    explanationHr,
    secondaryHintHr,
    topUnderrepresentedAreas,
    alternativeOptions,
    recommendedSlot,
    recommendedDurationMin,
    recommendedGoalHr,
    recommendedCategoriesHr,
    volumeAdjustedForRecovery,
  } = recommendation;

  const strengthSessionsDisplay = Number.isInteger(queueState.strengthSessions7d)
    ? String(queueState.strengthSessions7d)
    : queueState.strengthSessions7d.toFixed(1);

  return (
    <section
      aria-label="Preporuka i ravnoteža treninga"
      className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3.5"
    >
      {/* Top quiet metadata row (zero pills, typographic separators) */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-xs text-slate-400 flex-wrap tabular-nums">
          <span className="font-semibold text-amber-300">
            {isSwappedByUser ? 'Vlastiti odabir' : 'Preporuka za danas'}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Snaga u 7d: <strong className="text-slate-200">{strengthSessionsDisplay}/3</strong>
          </span>
          {recommendedSlot && !isSwappedByUser && (
            <>
              <span aria-hidden="true">·</span>
              <span>
                Red snage: <strong className="text-slate-200">Trening {recommendedSlot}</strong>
              </span>
            </>
          )}
          {recommendedDurationMin && !isSwappedByUser && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-300">~{recommendedDurationMin} min</span>
            </>
          )}
          {queueState.lastCompletedSlot && (
            <>
              <span aria-hidden="true">·</span>
              <span>Zadnje snaga: {queueState.lastCompletedSlot}</span>
            </>
          )}
          {volumeAdjustedForRecovery && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-sky-300 font-medium">Prilagođeno oporavku</span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowDomains(prev => !prev)}
          className="min-h-[36px] px-2 text-xs font-medium text-slate-400 hover:text-slate-200 flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <span>5 područja</span>
          {showDomains ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Clear human explanation of why this workout is recommended */}
      <div className="space-y-1.5">
        {!isSwappedByUser && headlineHr && (
          <div className="text-sm font-bold text-white leading-snug">
            {headlineHr}
          </div>
        )}
        <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
          {explanationHr}
        </p>
        {!isSwappedByUser && recommendedGoalHr && (
          <p className="text-xs text-slate-300 leading-relaxed">
            <span className="text-slate-400 font-medium">Glavni cilj: </span>
            {recommendedGoalHr}
          </p>
        )}
        {!isSwappedByUser && recommendedCategoriesHr && recommendedCategoriesHr.length > 0 && (
          <p className="text-xs text-slate-400 leading-relaxed">
            <span className="text-slate-300 font-medium">Razvija: </span>
            {recommendedCategoriesHr.join(' · ')}
          </p>
        )}
        {isSwappedByUser && (
          <p className="text-xs text-amber-300/90 leading-relaxed">
            Danas si odabrao drugi trening — sustav će zabilježiti točno ono što odradiš, a prioriteti slabije zastupljenih područja ostaju sačuvani.
          </p>
        )}
        {secondaryHintHr && (
          <p className="text-xs text-slate-400 leading-relaxed">
            {secondaryHintHr}
          </p>
        )}
      </div>

      {/* Underrepresented areas inline summary (clean text, no pill boxes, no fake %) */}
      {topUnderrepresentedAreas.length > 0 && (
        <div className="text-xs text-slate-400 leading-relaxed border-t border-slate-800/80 pt-3">
          <span className="text-slate-300 font-semibold">Slabije zastupljeno (7d): </span>
          {topUnderrepresentedAreas.map((area, index) => (
            <React.Fragment key={area.key}>
              {index > 0 && (
                <span className="mx-1.5 text-slate-600" aria-hidden="true">
                  ·
                </span>
              )}
              <span className="text-slate-200">{area.labelHr}</span>{' '}
              <span className="text-slate-500">({area.detailHr})</span>
            </React.Fragment>
          ))}
        </div>
      )}

      {/* Optional 5 Development Domains breakdown (separate pillars, tabular-nums, no fake %) */}
      {showDomains && (
        <div className="border-t border-slate-800/80 pt-3 space-y-2">
          <div className="text-xs font-semibold text-slate-300">
            Pet razvojnih područja (pokretni prozor 7 dana)
          </div>
          <div className="divide-y divide-slate-800/70">
            {ALL_DEVELOPMENT_DOMAINS.map(cfg => {
              const d = balanceReport.domains[cfg.domain];
              const s7 = Number.isInteger(d.sessions7d) ? String(d.sessions7d) : d.sessions7d.toFixed(1);
              const statusText =
                d.status === 'balanced'
                  ? 'Uravnoteženo'
                  : d.status === 'high_recent'
                  ? 'Visok nedavni rad'
                  : d.status === 'underrepresented'
                  ? 'Slabije zastupljeno'
                  : 'Nije trenirano u 7d';
              const statusColor =
                d.status === 'balanced'
                  ? 'text-emerald-400'
                  : d.status === 'high_recent'
                  ? 'text-sky-300'
                  : d.status === 'underrepresented'
                  ? 'text-amber-300'
                  : 'text-slate-400';

              return (
                <div
                  key={cfg.domain}
                  className="py-2 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <span className="text-slate-200 font-medium block truncate">
                      {cfg.labelHr}
                    </span>
                    <span className={`text-[11px] ${statusColor}`}>{statusText}</span>
                  </div>
                  <div className="text-right font-mono tabular-nums text-slate-300 shrink-0">
                    {s7}/{cfg.targetSessions7d}
                    {cfg.optionalBonusTarget7d ? ' (+1 opc.)' : ''}
                  </div>
                </div>
              );
            })}
          </div>

          {balanceReport.equipmentLimitations.length > 0 && (
            <div className="pt-2 text-[11px] text-slate-400 leading-relaxed">
              <span className="font-semibold text-slate-300">Ograničenje opreme: </span>
              {balanceReport.equipmentLimitations.map(l => l.labelHr).join(', ')} — sustav ne predlaže neizvedive vježbe.
            </div>
          )}
        </div>
      )}

      {/* Action Controls: Choose another workout & Rest Day (no penalty / no debt) */}
      {!isWorkoutAlreadyLogged && (
        <div className="pt-2 border-t border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAlternatives(prev => !prev)}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ArrowLeftRight className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{showAlternatives ? 'Sakrij druge treninge' : 'Odaberi drugi trening'}</span>
            </button>

            <button
              type="button"
              onClick={onLogRestDay}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              title="Zabilježi Dan odmora — red treninga snage ostaje sačuvan bez kazne"
            >
              <Moon className="w-4 h-4 text-sky-300 shrink-0" />
              <span>Dan odmora</span>
            </button>

            {isSwappedByUser && (
              <button
                type="button"
                onClick={onResetToRecommended}
                className="min-h-[44px] px-3 py-2 rounded-xl text-amber-300 hover:text-amber-200 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>Vrati preporuku</span>
              </button>
            )}
          </div>

          {/* Direct separate access to Hip Mobility & Resilience and Spine & Thoracic Resilience */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-400">
              Mobilnost (zasebni programi — ne pomiču red snage):
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onSelectWorkoutType('hip_mobility')}
                className={`min-h-[44px] text-left px-3.5 py-2 rounded-xl border transition-colors cursor-pointer ${
                  activeWorkoutType === 'hip_mobility'
                    ? 'bg-cyan-500/15 border-cyan-400/50 text-white'
                    : 'bg-slate-950/75 border-slate-800 hover:border-cyan-500/40 text-slate-200'
                }`}
              >
                <div className="text-xs font-bold text-cyan-300">Hip Mobility &amp; Resilience</div>
                <div className="text-[11px] text-slate-400 truncate">
                  Kukovi, IR/ER, aduktori, gluteus i stopalo · ~26 min
                </div>
              </button>

              <button
                type="button"
                onClick={() => onSelectWorkoutType('spine_thoracic')}
                className={`min-h-[44px] text-left px-3.5 py-2 rounded-xl border transition-colors cursor-pointer ${
                  activeWorkoutType === 'spine_thoracic'
                    ? 'bg-emerald-500/15 border-emerald-400/50 text-white'
                    : 'bg-slate-950/75 border-slate-800 hover:border-emerald-500/40 text-slate-200'
                }`}
              >
                <div className="text-xs font-bold text-emerald-300">Spine &amp; Thoracic Resilience</div>
                <div className="text-[11px] text-slate-400 truncate">
                  Torakalna mobilnost, Jefferson Curl i stabilnost trupa · ~25 min
                </div>
              </button>
            </div>
          </div>

          {showAlternatives && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] text-slate-400">
                Slobodno odaberi što ti danas najviše odgovara (kardio i mobilnost ne pomiču red treninga snage):
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {alternativeOptions.map(opt => {
                  const isActive = opt.workoutType === activeWorkoutType;
                  return (
                    <button
                      key={opt.workoutType}
                      type="button"
                      onClick={() => {
                        onSelectWorkoutType(opt.workoutType);
                        setShowAlternatives(false);
                      }}
                      className={`min-h-[48px] text-left px-3.5 py-2.5 rounded-xl border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-amber-500/15 border-amber-400/50 text-white'
                          : 'bg-slate-950/75 border-slate-800 hover:border-slate-600 text-slate-200'
                      }`}
                    >
                      <div className="text-xs font-bold truncate">{opt.title}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                        {opt.shortReasonHr}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
