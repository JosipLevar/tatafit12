import React from 'react';
import {
  DailyWorkout,
  EquipmentId,
  ExerciseItem,
  PushupRegressionCalibration,
  ReadinessLevel,
  TataWorkoutMode,
  UserProgression,
  WorkoutLog,
} from '../types/workout';
import {
  EQUIPMENT_CATALOG,
  getAvailableCatalogMetadata,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { formatZagrebDateNice, getZagrebDateString, isSameZagrebWeek } from '../utils/dateUtils';
import {
  buildBenchmarkComparison,
  computeBenchmarkScaling,
  formatBenchmarkValue,
  sortBenchmarkHistory,
} from '../utils/benchmarkProgression';
import { analyzeLoadAndJointReaction, formatLogMetricsLine } from '../utils/loadMonitor';
import { WorkoutCalendar } from './WorkoutCalendar';
import { WeeklyReviewCard } from './WeeklyReviewCard';
import { PushupCalibrationCard } from './PushupCalibrationCard';
import {
  Dumbbell,
  ShieldCheck,
  Footprints,
  Flame,
  TrendingUp,
  Zap,
  Calendar,
  XCircle,
  CheckCircle2,
  Baby,
  Info,
  Cloud,
  Trophy,
  Activity,
  Lock
} from 'lucide-react';

export type ProgressSectionId = 'overview' | 'weekly' | 'benchmarks' | 'load';
export type MoreSectionId = 'overview' | 'equipment' | 'backup' | 'guide' | 'account';

interface ProgressionStatsProps {
  moreSection: MoreSectionId;
  onSelectMoreSection: (section: MoreSectionId) => void;
  profileLabel?: string;
  onSwitchProfile?: () => void;
  progressSection: ProgressSectionId;
  onSelectProgressSection: (section: ProgressSectionId) => void;
  selectedDateKey?: string;
  onSelectedDateChange?: (dateKey: string) => void;
  view: 'diary' | 'progress' | 'more';
  progression: UserProgression;
  logs: WorkoutLog[];
  todayReadinessLevel?: ReadinessLevel;
  activeTataMode: TataWorkoutMode;
  onSelectExercise: (ex: ExerciseItem) => void;
  onRequestCompleteDate: (dateKey: string, workout: DailyWorkout, mode: TataWorkoutMode) => void;
  onRequestBenchmarkDate: (dateKey: string) => void;
  onLogRestDayForDate: (dateKey: string) => void;
  onMoveTodayLogToYesterday?: () => void;
  onOpenDadGuide?: () => void;
  onOpenBackupSync?: () => void;
  onUpdateEquipmentInventory?: (equipment: EquipmentId[]) => void;
  onSavePushupCalibration?: (calibration: PushupRegressionCalibration) => void;
}

export const ProgressionStats: React.FC<ProgressionStatsProps> = ({
  view,
  progressSection,
  onSelectProgressSection,
  moreSection,
  onSelectMoreSection,
  profileLabel,
  onSwitchProfile,
  selectedDateKey,
  onSelectedDateChange,
  progression,
  logs,
  todayReadinessLevel,
  activeTataMode,
  onSelectExercise,
  onRequestCompleteDate,
  onRequestBenchmarkDate,
  onLogRestDayForDate,
  onMoveTodayLogToYesterday,
  onOpenDadGuide,
  onOpenBackupSync,
  onUpdateEquipmentInventory,
  onSavePushupCalibration
}) => {
  const ownedEquipment = normalizeUserEquipmentInventory(progression.equipmentInventory);
  const ownedEquipmentSet = new Set<EquipmentId>(ownedEquipment);
  const availableCatalogCount = getAvailableCatalogMetadata(ownedEquipment).length;

  const toggleEquipmentItem = (id: EquipmentId) => {
    if (!onUpdateEquipmentInventory) return;
    const next = ownedEquipmentSet.has(id)
      ? ownedEquipment.filter(item => item !== id)
      : [...ownedEquipment, id];
    onUpdateEquipmentInventory(next);
  };
  const benchmarkHistory = sortBenchmarkHistory(progression.benchmarkHistory).reverse();
  const todayStr = getZagrebDateString();
  const scaling = computeBenchmarkScaling(progression, logs, todayStr);
  const weeklyWorkoutsCount = logs.filter(
    l => l.status === 'completed' && isSameZagrebWeek(l.dateKey, todayStr)
  ).length;
  const loadAnalysis = analyzeLoadAndJointReaction(logs, progression.readinessHistory, todayStr);

  return (
    <div className="space-y-6">
      {view === 'more' && (
        <nav aria-label="Navigacija dodatnih postavki" className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {([
            { id: 'overview', label: 'Pregled' },
            { id: 'equipment', label: 'Oprema' },
            { id: 'backup', label: 'Sigurnosna kopija' },
            { id: 'guide', label: 'Vodič' },
            { id: 'account', label: 'Profil' },
          ] as const).map(item => (
            <button
              key={item.id}
              type="button"
              data-testid={`more-section-${item.id}`}
              aria-current={moreSection === item.id ? 'page' : undefined}
              onClick={() => onSelectMoreSection(item.id)}
              className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                moreSection === item.id
                  ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      )}
      {view === 'progress' && (
        <nav aria-label="Navigacija napretka" className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {([
            { id: 'overview', label: 'Pregled' },
            { id: 'weekly', label: 'Tjedni pregled' },
            { id: 'benchmarks', label: 'Benchmark' },
            { id: 'load', label: 'Opterećenje' },
          ] as const).map(item => (
            <button
              key={item.id}
              type="button"
              data-testid={`progress-section-${item.id}`}
              aria-current={progressSection === item.id ? 'page' : undefined}
              onClick={() => onSelectProgressSection(item.id)}
              className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                progressSection === item.id
                  ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      )}
      {view === 'progress' && progressSection === 'weekly' && (
        <>
      {/* TataFit 2.0 Korak 3B.3: Weekly Review (last 7 days vs previous 7 days) */}
      <WeeklyReviewCard
        progression={progression}
        logs={logs}
        asOfDateKey={todayStr}
      />

        </>
      )}

      {view === 'diary' && (
        <>
      {/* Interactive Monthly Calendar & Day Workout Inspector */}
      <WorkoutCalendar
        selectedDateKey={selectedDateKey}
        onSelectedDateChange={onSelectedDateChange}
        progression={progression}
        logs={logs}
        todayReadinessLevel={todayReadinessLevel}
        defaultMode={activeTataMode}
        onSelectExercise={onSelectExercise}
        onRequestCompleteDate={onRequestCompleteDate}
        onRequestBenchmarkDate={onRequestBenchmarkDate}
        onLogRestDayForDate={onLogRestDayForDate}
        onMoveTodayLogToYesterday={onMoveTodayLogToYesterday}
      />

        </>
      )}

      {view === 'progress' && progressSection === 'load' && (
        <>
      {/* 14-day load and joint-reaction monitor */}
      <div className="bg-slate-900 border border-sky-500/35 rounded-3xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-sky-400" />
            <span>72h Nadzor Opterećenja & Zglobova</span>
          </h3>
          <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
            {loadAnalysis.activeWatchEvents.length > 0 ? 'Aktivni nadzor' : 'Bez aktivnog nadzora'}
          </span>
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          Pregled skokova volumena i naknadnih reakcija na bol ili mišićnu upalu. Aktivni nadzor obuhvaća prva 72 sata; povijest prikazuje zadnjih 14 dana.
        </p>
        {loadAnalysis.recentOverloadEvents.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-950/70 px-4 py-5 text-center">
            <p className="text-sm font-semibold text-slate-200">Nema detektiranih skokova opterećenja</p>
            <p className="mt-1 text-xs text-slate-400">U zadnjih 14 dana nije zabilježeno povećanje volumena ili napor koji bi aktivirao ovaj nadzor.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {loadAnalysis.recentOverloadEvents.map(ev => {
              const whenLabel =
                ev.daysAgo === 0
                  ? 'Danas'
                  : ev.daysAgo === 1
                  ? 'Jučer'
                  : `Prije ${ev.daysAgo} dana`;
              const isActive = ev.daysAgo <= 3;
              return (
                <div
                  key={`${ev.dateKey}_${ev.workoutType}`}
                  className={`rounded-2xl p-3.5 border text-xs space-y-1 ${
                    ev.hasNegativeReaction
                      ? 'bg-amber-950/30 border-amber-500/35 text-amber-100'
                      : 'bg-slate-950 border-slate-800 text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-bold text-white">{ev.workoutTitle}</span>
                    <span className="text-[11px] font-mono text-sky-300">
                      {whenLabel} · {isActive ? '72h nadzor' : 'Arhiva 14d'}
                    </span>
                  </div>
                  <p className="text-slate-300">{ev.summary}</p>
                  {ev.followUpSignals.length > 0 ? (
                    <p className="text-[11px] text-amber-300 pt-0.5">
                      Naknadne reakcije: {ev.followUpSignals.join(' · ')}
                    </p>
                  ) : (
                    <p className="text-[11px] text-emerald-300/90 pt-0.5">
                      {isActive ? 'Zasad nema negativnih signala — nadzor se nastavlja do 72 sata.' : 'Nije zabilježena negativna naknadna reakcija.'}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

        </>
      )}

      {view === 'more' && moreSection === 'overview' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onSelectMoreSection('equipment')}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-left transition-colors hover:border-amber-500/40"
          >
            <Dumbbell className="h-5 w-5 text-amber-400" />
            <h3 className="mt-3 text-sm font-bold text-white">Oprema</h3>
            <p className="mt-1 text-xs text-slate-400">{ownedEquipment.length} komada · {availableCatalogCount} dostupnih vježbi</p>
          </button>
          <button
            type="button"
            onClick={() => onSelectMoreSection('backup')}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-left transition-colors hover:border-sky-500/40"
          >
            <Cloud className="h-5 w-5 text-sky-400" />
            <h3 className="mt-3 text-sm font-bold text-white">Sigurnosna kopija i sinkronizacija</h3>
            <p className="mt-1 text-xs text-slate-400">Cloud povezivanje, izvoz i obnova podataka.</p>
          </button>
          <button
            type="button"
            onClick={() => onSelectMoreSection('guide')}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-left transition-colors hover:border-emerald-500/40"
          >
            <Baby className="h-5 w-5 text-emerald-400" />
            <h3 className="mt-3 text-sm font-bold text-white">Vodič</h3>
            <p className="mt-1 text-xs text-slate-400">Upute za korištenje i sigurniji trening.</p>
          </button>
          <button
            type="button"
            onClick={() => onSelectMoreSection('account')}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-left transition-colors hover:border-rose-500/40"
          >
            <Lock className="h-5 w-5 text-rose-400" />
            <h3 className="mt-3 text-sm font-bold text-white">Profil i sigurnost</h3>
            <p className="mt-1 text-xs text-slate-400">Aktivni profil i zaključavanje pristupa.</p>
          </button>
        </div>
      )}

      {view === 'more' && moreSection === 'account' && (
        <div className="rounded-3xl border border-slate-800 bg-slate-900 p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-slate-700 bg-slate-950 text-slate-300">
              <Lock className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-white">Profil i sigurnost</h3>
              <p className="mt-1 break-all text-xs text-slate-400">{profileLabel || 'Lokalni profil'}</p>
            </div>
          </div>
          {onSwitchProfile && (
            <button
              type="button"
              onClick={onSwitchProfile}
              className="min-h-11 w-full rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm font-bold text-amber-200 transition-colors hover:bg-amber-500/20"
            >
              Zaključaj aktivni profil
            </button>
          )}
        </div>
      )}

      {view === 'more' && moreSection === 'guide' && (
        <>
      {/* Integrated Tata Vodič Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
            <Baby className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-extrabold text-white">Vodič za Tate & Spondiloartritis</h3>
            <p className="text-xs text-slate-400">Savjeti za leđa, kućni trening bez opreme i organizaciju uz bebu</p>
          </div>
        </div>

        {onOpenDadGuide && (
          <button
            onClick={onOpenDadGuide}
            className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center justify-center gap-1.5 transition-colors shrink-0"
          >
            <Info className="w-4 h-4" />
            <span>Otvori Vodič</span>
          </button>
        )}
      </div>

        </>
      )}

      {view === 'more' && moreSection === 'backup' && (
        <>
      {/* Cloud Sync & Backup Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-sky-500/15 text-sky-400 flex items-center justify-center shrink-0">
            <Cloud className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-extrabold text-white">Trajna Pohrana & Sigurnosna Kopija</h3>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                Aktivno
              </span>
            </div>
            <p className="text-xs text-slate-400">Podaci su automatski spremljeni na poslužitelj i u preglednik</p>
          </div>
        </div>

        {onOpenBackupSync && (
          <button
            onClick={onOpenBackupSync}
            className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-950 border border-sky-500/30 hover:border-sky-400 text-sky-300 font-extrabold text-xs flex items-center justify-center gap-1.5 transition-colors shrink-0 shadow-sm"
          >
            <Cloud className="w-4 h-4 text-sky-400" />
            <span>Kopiraj / Uvezi JSON</span>
          </button>
        )}
      </div>

        </>
      )}

      {view === 'more' && moreSection === 'equipment' && (
        <>
      {/* Moja Oprema (Phase 1 Equipment Inventory) */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-3.5">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
              <Dumbbell className="w-4 h-4 text-emerald-400" />
              <span>Moja Oprema kod Kuće</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Zamjene vježbi i prilagodba treninga koriste isključivo označenu opremu (+ zid, ručnik, kauč).
            </p>
          </div>
          <span className="text-[11px] font-mono text-emerald-400 font-semibold">
            {ownedEquipment.length} kom · {availableCatalogCount} vježbi dostupno
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {EQUIPMENT_CATALOG.map(item => {
            const isOwned = ownedEquipmentSet.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => toggleEquipmentItem(item.id)}
                disabled={!onUpdateEquipmentInventory}
                className={`text-left p-3 rounded-2xl border transition-all flex items-start gap-2.5 cursor-pointer disabled:cursor-default ${
                  isOwned
                    ? 'bg-emerald-950/30 border-emerald-500/40 text-white'
                    : 'bg-slate-950/70 border-slate-800/80 text-slate-400 hover:border-slate-700'
                }`}
              >
                <div
                  className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                    isOwned
                      ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                      : 'bg-slate-900 border-slate-700 text-transparent'
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold leading-snug">
                    {item.croatianName}
                  </div>
                  <div className="text-[11px] text-slate-400 leading-snug mt-0.5">
                    {item.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

        </>
      )}

      {view === 'progress' && progressSection === 'overview' && (
        <>
      {/* Overview Stat Cards Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
            <span>Odrađeni treninzi</span>
            <Dumbbell className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-black font-mono text-white">
            {progression.totalWorkoutsCompleted}
          </div>
          <span className="text-[10px] text-emerald-400 font-semibold">
            Ovaj tjedan: {weeklyWorkoutsCount}x (uklj. Micro)
          </span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
            <span>Spine & Hip</span>
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-black font-mono text-emerald-400">
            {progression.backRehabCount}
          </div>
          <span className="text-[10px] text-slate-500">Protokola odrađeno</span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
            <span>Progresija Trčanja</span>
            <Footprints className="w-4 h-4 text-sky-400" />
          </div>
          <div className="text-2xl font-black font-mono text-sky-400">
            {progression.runningDistanceKm.toFixed(1)} km
          </div>
          <span className="text-[10px] text-slate-500">Uvezano s kardijem</span>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
            <span>Kardio Motor</span>
            <Flame className="w-4 h-4 text-orange-400" />
          </div>
          <div className="text-2xl font-black font-mono text-orange-400">
            Nivo {progression.cardioEngineLevel || 1}
          </div>
          <span className="text-[10px] text-slate-500">Shadow Box & Trčanje</span>
        </div>
      </div>

        </>
      )}

      {view === 'progress' && progressSection === 'overview' && (
        <>
      {/* Progressive Levels Overview */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5">
        <h3 className="text-base font-bold text-white mb-4 flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-emerald-400" />
          <span>Pametna Uvezana Progresija</span>
        </h3>

        <div className="space-y-4">
          {/* Cardio Engine */}
          <div>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-slate-300 font-semibold flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-orange-400" />
                Kardio Kapacitet (Borilački Kardio + Trčanje)
              </span>
              <span className="font-mono text-orange-400 font-bold">
                Distanca: {progression.runningDistanceKm.toFixed(1)} km
              </span>
            </div>
            <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-orange-500 to-sky-500 transition-all duration-300"
                style={{ width: `${Math.min(100, (progression.runningDistanceKm / 5.0) * 100)}%` }}
              />
            </div>
          </div>

          {/* Calisthenics / Upper & Lower Strength Level */}
          <div>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-slate-300 font-semibold">Snaga (EMOM, Piramida & Izometrija)</span>
              <span className="font-mono text-amber-400 font-bold">Nivo {progression.calisthenicsLevel} / 10</span>
            </div>
            <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-all duration-300"
                style={{ width: `${(progression.calisthenicsLevel / 10) * 100}%` }}
              />
            </div>
          </div>

          {/* Shadow Boxing Level */}
          <div>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-slate-300 font-semibold">Shadow Boxing & Borilački Kardio</span>
              <span className="font-mono text-rose-400 font-bold">Nivo {progression.shadowBoxingLevel || 1} / 5</span>
            </div>
            <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden">
              <div
                className="h-full bg-rose-500 transition-all duration-300"
                style={{ width: `${((progression.shadowBoxingLevel || 1) / 5) * 100}%` }}
              />
            </div>
          </div>

          {/* Animal Flow Level */}
          <div>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-slate-300 font-semibold">Animal Flow & Primal Mobilnost</span>
              <span className="font-mono text-purple-400 font-bold">Nivo {progression.animalFlowLevel || 1} / 5</span>
            </div>
            <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden">
              <div
                className="h-full bg-purple-500 transition-all duration-300"
                style={{ width: `${((progression.animalFlowLevel || 1) / 5) * 100}%` }}
              />
            </div>
          </div>
        </div>
      </div>

        </>
      )}

      {view === 'progress' && progressSection === 'benchmarks' && (
        <>
      {/* Monthly Benchmark History & Active Scaling */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Trophy className="w-4 h-4 text-amber-400" />
            <span>Mjesečni Benchmark & Skaliranje Treninga</span>
          </h3>
          <p className="text-[11px] text-emerald-300/90 mt-1">{scaling.summaryTagline}</p>
        </div>

        {/* Live Direct-Only Benchmark Working Targets */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Sklekovi · {scaling.pushupsSource.sourceQuality === 'valid' ? 'Valjan' : scaling.pushupsSource.sourceQuality === 'legacy_unverified' ? 'Stari zapis' : 'Osnovna baza'}
            </span>
            <span className="text-sm font-black font-mono text-rose-300 mt-0.5 block">
              {scaling.pushupSubZone === 'low_incline' &&
              scaling.pushupRegressionStatus !== 'calibrated'
                ? 'Čeka kalibraciju'
                : `${scaling.pushWorkingReps} pon. / ser.`}
            </span>
            <span className="text-[10px] text-slate-400 block mt-0.5">
              {scaling.pushupSubZone === 'low_incline'
                ? scaling.pushupRegressionStatus === 'calibrated'
                  ? `${scaling.pushupVariantLabel} · Izazov ${scaling.pushupChallengePlan.sets}×${scaling.pushupChallengePlan.repsPerSet}`
                  : 'Povišeni sklekovi (privremeno 3×5)'
                : scaling.pushupSubZone === 'low_floor'
                  ? `Na podu · Izazov ${scaling.pushupChallengePlan.sets}×${scaling.pushupChallengePlan.repsPerSet}`
                  : `Piramida 1–${scaling.pyramidPeak}–1 · EMOM ${scaling.emomPushReps}`}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Wall Sit · {scaling.wallSitSource.sourceQuality === 'valid' ? 'Valjan' : scaling.wallSitSource.sourceQuality === 'legacy_unverified' ? 'Stari zapis' : 'Osnovna baza'}
            </span>
            <span className="text-sm font-black font-mono text-amber-300 mt-0.5 block">
              Radno {scaling.wallSitWorkSec}s
            </span>
            <span className="text-[10px] text-slate-400 block mt-0.5">
              EMOM {scaling.emomWallSitSec}s · Samo Wall Sit
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Prednji Plank · {scaling.plankSource.sourceQuality === 'valid' ? 'Valjan' : scaling.plankSource.sourceQuality === 'legacy_unverified' ? 'Stari zapis' : 'Osnovna baza'}
            </span>
            <span className="text-sm font-black font-mono text-emerald-300 mt-0.5 block">
              Radno {scaling.plankWorkSec}s
            </span>
            <span className="text-[10px] text-slate-400 block mt-0.5">
              EMOM {scaling.emomPlankWorkSec}s · Samo prednji plank
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-3">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Prone W-Hold · {scaling.upperBackSource.sourceQuality === 'valid' ? 'Valjan' : scaling.upperBackSource.sourceQuality === 'legacy_unverified' ? 'Stari zapis' : 'Nije mjereno'}
            </span>
            <span className="text-sm font-black font-mono text-indigo-300 mt-0.5 block">
              {scaling.upperBackSource.rawValue ? `${scaling.upperBackSource.rawValue}s` : 'Nije mjereno'}
            </span>
            <span className="text-[10px] text-slate-400 block mt-0.5">
              Samo praćenje napretka (ne skalira vježbe)
            </span>
          </div>
        </div>

        {scaling.pushupSubZone === 'low_incline' && onSavePushupCalibration && (
          <PushupCalibrationCard
            scaling={scaling}
            todayDateKey={todayStr}
            onSaveCalibration={onSavePushupCalibration}
          />
        )}

        {benchmarkHistory.length === 0 ? (
          <p className="text-xs text-slate-400 leading-relaxed">
            Još nema zabilježenih testova. Algoritam automatski aktivira Benchmark test na sljedeći dan kad jutarnja procjena bude u <strong className="text-emerald-400">Zelenoj zoni</strong> (Wall Sit, Prednji Plank, Max Sklekovi & Prone W-Hold). Samo valjani rezultati ulaze u izravno skaliranje.
          </p>
        ) : (
          <div className="space-y-2.5">
            {benchmarkHistory.map(b => {
              const report = buildBenchmarkComparison(b, progression.benchmarkHistory);
              return (
                <div key={b.id} className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-bold text-amber-300 font-mono">
                        {formatZagrebDateNice(b.dateKey)} ({b.dateKey})
                      </span>
                      {report.isLegacyCurrent && (
                        <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-400">
                          Stari zapis (kvaliteta nije bila evidentirana)
                        </span>
                      )}
                      {b.notes && <p className="text-[11px] text-slate-400 mt-0.5 italic">"{b.notes}"</p>}
                    </div>
                    <span className="text-[10px] font-mono text-slate-400">
                      {report.isFirstBenchmark
                        ? 'Početna baza'
                        : `Valjani: ${report.validCount}/4`}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs font-mono">
                    {report.rows.map(row => {
                      const deltaColor =
                        row.direction === 'improved'
                          ? 'text-emerald-400'
                          : row.direction === 'declined'
                            ? 'text-rose-400'
                            : row.direction === 'same'
                              ? 'text-amber-300'
                              : 'text-slate-500';
                      return (
                        <div
                          key={row.testId}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-between gap-2"
                        >
                          <span className="text-slate-200 truncate">
                            {row.shortLabel}:{' '}
                            <strong>
                              {row.currentQuality === 'not_performed'
                                ? '—'
                                : formatBenchmarkValue(row.currentValue, row.unit)}
                            </strong>
                          </span>
                          <span className={`text-[10px] font-bold shrink-0 ${deltaColor}`}>
                            {row.comparable && row.delta !== null
                              ? `${row.delta > 0 ? `+${row.delta}` : row.delta}${row.unit === 's' ? 's' : ''}`
                              : row.currentQuality === 'not_performed'
                                ? 'Nije odrađeno'
                                : row.direction === 'baseline'
                                  ? 'Baza'
                                  : row.statusLabelHr}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

        </>
      )}

      {view === 'diary' && (
        <>
      {/* Workout Logs History & Pain Tracker */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5">
        <h3 className="text-base font-bold text-white mb-4 flex items-center gap-2">
          <Calendar className="w-4 h-4 text-amber-400" />
          <span>Dnevnik Treninga & Status Boli Leđa</span>
        </h3>

        {logs.length === 0 ? (
          <div className="text-center py-8 text-slate-500 text-xs">
            Još nema zabilježenih treninga. Odradi svoj prvi trening danas!
          </div>
        ) : (
          <div className="space-y-3">
            {logs.map((log, idx) => {
              const isSkipped = log.status === 'skipped';
              const isRestDay = log.status === 'rest_day';
              return (
                <div
                  key={`${log.dateKey}_${idx}`}
                  className={`border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    isSkipped
                      ? 'bg-rose-950/20 border-rose-500/30 text-slate-400'
                      : isRestDay
                      ? 'bg-emerald-950/25 border-emerald-500/40 text-slate-300'
                      : 'bg-slate-950 border-slate-800/80'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 text-sm font-bold font-mono ${
                        isSkipped
                          ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                          : isRestDay
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                          : typeof log.painRating !== 'number'
                          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                          : log.painRating <= 2
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                          : log.painRating === 3
                          ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                          : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                      }`}
                    >
                      {isSkipped
                        ? 'X'
                        : isRestDay
                          ? '🌱'
                          : typeof log.painRating === 'number'
                            ? `${log.painRating}/5`
                            : log.type === 'benchmark'
                              ? 'BM'
                              : '—'}
                    </div>

                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="text-sm font-bold text-white">{log.title}</h4>
                        <span className="text-[10px] bg-slate-900 text-slate-400 px-2 py-0.5 rounded font-mono">
                          {formatZagrebDateNice(log.dateKey)}
                        </span>
                        {log.modeUsed && log.status === 'completed' && (
                          <span className="text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30 px-1.5 py-0.5 rounded font-bold uppercase">
                            {log.modeUsed === 'micro' ? 'Micro' : log.modeUsed === 'full' ? 'Full' : 'Standard'}
                          </span>
                        )}
                      </div>

                      {log.status === 'completed' && formatLogMetricsLine(log) && (
                        <p className="text-[11px] font-mono text-sky-300/95 mt-1">
                          {formatLogMetricsLine(log)}
                        </p>
                      )}

                      {log.status === 'completed' &&
                        ((log.replacedExercises && log.replacedExercises.length > 0) ||
                          (log.skippedExerciseIds && log.skippedExerciseIds.length > 0)) && (
                          <p className="text-[11px] text-amber-300/85 mt-1 font-mono">
                            {[
                              log.completedExerciseIds?.length
                                ? `Odrađeno ${log.completedExerciseIds.length} vj.`
                                : null,
                              log.replacedExercises && log.replacedExercises.length > 0
                                ? `Zamijenjeno ${log.replacedExercises.length}`
                                : null,
                              log.skippedExerciseIds && log.skippedExerciseIds.length > 0
                                ? `Preskočeno ${log.skippedExerciseIds.length}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}

                      {log.userNotes && (
                        <p className="text-xs text-slate-400 mt-1 italic">
                          "{log.userNotes}"
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 text-xs text-slate-400 shrink-0">
                    {isSkipped ? (
                      <span className="text-rose-400 font-bold flex items-center gap-1">
                        <XCircle className="w-3.5 h-3.5" />
                        Preskočeno
                      </span>
                    ) : isRestDay ? (
                      <span className="text-emerald-400 font-bold flex items-center gap-1 bg-emerald-500/10 px-2.5 py-1 rounded-lg border border-emerald-500/30">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Pametan Odmor
                      </span>
                    ) : (
                      <>
                        {typeof log.durationMinutes === 'number' && log.durationMinutes > 0 && (
                          <>
                            <span className="font-mono">{log.durationMinutes} min</span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        <span className="text-emerald-400 font-bold flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Odrađeno
                        </span>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
        </>
      )}

    </div>
  );
};
