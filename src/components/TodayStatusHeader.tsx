import React from 'react';
import type { DailyReadiness } from '../types/workout';
import type { DailyActivityStatusKind } from '../utils/dailyActivityStatus';
import { formatZagrebDateNice } from '../utils/dateUtils';
import { Activity, CheckCircle2, Moon, ShieldCheck, XCircle } from 'lucide-react';

interface TodayStatusHeaderProps {
  dateKey: string;
  activityStatus: DailyActivityStatusKind;
  readiness?: DailyReadiness;
  isWorkoutInProgress: boolean;
  onOpenReadiness: () => void;
}

export const TodayStatusHeader: React.FC<TodayStatusHeaderProps> = ({
  dateKey,
  activityStatus,
  readiness,
  isWorkoutInProgress,
  onOpenReadiness,
}) => {
  const readinessMeta = !readiness
    ? {
        label: 'Nije procijenjena',
        detail: 'Procijeni današnju spremnost',
        className: 'border-slate-700 bg-slate-900 text-slate-300',
        dotClassName: 'bg-slate-500',
      }
    : readiness.level === 'green'
      ? {
          label: 'Zelena zona',
          detail: 'Spremnost dobra',
          className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
          dotClassName: 'bg-emerald-400',
        }
      : readiness.level === 'yellow'
        ? {
            label: 'Žuta zona',
            detail: 'Prilagodi intenzitet',
            className: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
            dotClassName: 'bg-amber-400',
          }
        : {
            label: 'Crvena zona',
            detail: 'Prioritet je oporavak',
            className: 'border-rose-500/30 bg-rose-500/10 text-rose-200',
            dotClassName: 'bg-rose-400',
          };

  const activityMeta = activityStatus === 'completed_training'
    ? { label: 'Aktivnost završena', icon: CheckCircle2, className: 'text-emerald-300' }
    : activityStatus === 'rest_day'
      ? { label: 'Dan odmora', icon: Moon, className: 'text-sky-300' }
      : activityStatus === 'skipped'
        ? { label: 'Trening preskočen', icon: XCircle, className: 'text-slate-300' }
        : isWorkoutInProgress
          ? { label: 'Trening u tijeku', icon: Activity, className: 'text-amber-300' }
          : { label: 'Trening dostupan', icon: ShieldCheck, className: 'text-slate-300' };

  const ActivityIcon = activityMeta.icon;
  const volumeReduction = readiness?.isVolumeReduced
    ? readiness.volumeReductionPercentage || 30
    : null;

  return (
    <section
      aria-label="Stanje dana"
      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-1"
    >
      <div className="min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">
          Danas
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
            {formatZagrebDateNice(dateKey)}
          </h2>
          <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${activityMeta.className}`}>
            <ActivityIcon className="h-3.5 w-3.5" />
            {activityMeta.label}
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenReadiness}
        aria-label={`Procjena spremnosti: ${readinessMeta.label}. Otvori procjenu.`}
        className={`inline-flex min-h-11 items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors hover:brightness-110 ${readinessMeta.className}`}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${readinessMeta.dotClassName}`} />
          <span className="min-w-0">
            <span className="block text-xs font-bold">{readinessMeta.label}</span>
            <span className="block text-[10px] opacity-80">{readinessMeta.detail}</span>
          </span>
        </span>
        {volumeReduction && (
          <span className="shrink-0 rounded-lg bg-slate-950/40 px-2 py-1 text-[10px] font-bold">
            Volumen −{volumeReduction}%
          </span>
        )}
      </button>
    </section>
  );
};
