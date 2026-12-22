import React, { useEffect, useState } from 'react';
import { useDialogAccessibility } from '../hooks/useDialogAccessibility';
import {
  X,
  Clock,
  Zap,
  Activity,
  CheckCircle2,
  ShieldCheck,
  HeartPulse,
} from 'lucide-react';
import { DailyReadiness, ReadinessLevel, TataWorkoutMode } from '../types/workout';
import { getZagrebDateString } from '../utils/dateUtils';

interface ReadinessModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentReadiness?: DailyReadiness;
  /** Active Zagreb calendar date; prevents a stale draft crossing midnight/date navigation. */
  dateKey?: string;
  isHealthProfile?: boolean;
  onSave: (readiness: DailyReadiness) => void;
}

export type SleepBucketId = 'under3' | '3to4_5' | '4_5to6' | '6to7_5' | 'over7_5';

export interface SleepBucket {
  id: SleepBucketId;
  label: string;
  sublabel: string;
  hours: number;
  sleepQuality: DailyReadiness['sleepQuality'];
}

export const SLEEP_BUCKETS: SleepBucket[] = [
  { id: 'under3', label: '< 3h', sublabel: 'Teški manjak', hours: 2.5, sleepQuality: 'terrible' },
  { id: '3to4_5', label: '3 – 4.5h', sublabel: 'Smjene', hours: 4, sleepQuality: 'poor' },
  { id: '4_5to6', label: '4.5 – 6h', sublabel: 'Podnošljivo', hours: 5.5, sleepQuality: 'normal' },
  { id: '6to7_5', label: '6 – 7.5h', sublabel: 'Solidno', hours: 6.5, sleepQuality: 'normal' },
  { id: 'over7_5', label: '7.5h+', sublabel: 'Naspavan', hours: 8, sleepQuality: 'good' },
];

export function deriveBucketFromReadiness(r?: DailyReadiness): SleepBucketId {
  if (r?.sleepHours24h !== undefined) {
    if (r.sleepHours24h < 3) return 'under3';
    if (r.sleepHours24h < 4.5) return '3to4_5';
    if (r.sleepHours24h < 6) return '4_5to6';
    if (r.sleepHours24h < 7.5) return '6to7_5';
    return 'over7_5';
  }
  if (r?.sleepQuality === 'terrible') return 'under3';
  if (r?.sleepQuality === 'poor') return '3to4_5';
  if (r?.sleepQuality === 'good') return 'over7_5';
  return '4_5to6';
}

export interface ReadinessFormValues {
  sleepBucketId: SleepBucketId;
  energy: DailyReadiness['energyLevel'];
  jointPain: DailyReadiness['jointOrSpinePain'];
  muscleSoreness: DailyReadiness['muscleSoreness'];
}

/** Pure defaulting function shared by initial render, prop resync and tests. */
export function deriveReadinessFormValues(
  readiness?: DailyReadiness,
  activeDateKey?: string
): ReadinessFormValues {
  const activeAssessment = activeDateKey && readiness?.dateKey !== activeDateKey ? undefined : readiness;
  return {
    sleepBucketId: deriveBucketFromReadiness(activeAssessment),
    energy: activeAssessment?.energyLevel || 'average',
    jointPain: activeAssessment?.jointOrSpinePain || 'none',
    muscleSoreness: activeAssessment?.muscleSoreness || 'none',
  };
}

export interface DeterministicReadinessInput {
  sleepBucketId: SleepBucketId;
  energyLevel: DailyReadiness['energyLevel'];
  jointOrSpinePain: DailyReadiness['jointOrSpinePain'];
  muscleSoreness: DailyReadiness['muscleSoreness'];
  isHealthProfile?: boolean;
}

export interface DeterministicReadinessAnalysis {
  level: ReadinessLevel;
  recommendedMode: TataWorkoutMode;
  recommendedSplit: boolean;
  recommendationReason: string;
  isVolumeReduced: boolean;
  volumeReductionPercentage: number;
}

/**
 * Deterministic 24h-sleep-aware readiness analysis (zero AI dependency).
 */
export function calculateDeterministicReadinessAnalysis(
  input: DeterministicReadinessInput
): DeterministicReadinessAnalysis {
  const {
    sleepBucketId,
    energyLevel: energy,
    jointOrSpinePain: jointPain,
    muscleSoreness,
    isHealthProfile = true,
  } = input;

  const selectedBucket =
    SLEEP_BUCKETS.find(b => b.id === sleepBucketId) || SLEEP_BUCKETS[2];
  const hours = selectedBucket.hours;

  // 1. CRVENA ZONA: Umjerena/jaka bol u zglobovima/leđima, totalna iscrpljenost, ili <3h uz umor
  if (
    jointPain === 'severe' ||
    jointPain === 'moderate' ||
    energy === 'exhausted' ||
    (hours < 3 && energy === 'tired')
  ) {
    return {
      level: 'red',
      recommendedMode: 'micro',
      recommendedSplit: true,
      recommendationReason:
        jointPain === 'severe' || jointPain === 'moderate'
          ? 'Osjetljivost u zglobovima ili leđima: Prioritet je lagana dekompresija ili pametan odmor bez forsiranja.'
          : `Samo ${selectedBucket.label} sna u zadnja 24h uz iscrpljenost: Fokus na oporavak, Micro režim ili pametan odmor bez stresa na živčani sustav.`,
      isVolumeReduced: true,
      volumeReductionPercentage: 50,
    };
  }

  // 2. ŽUTA ZONA: Teški manjak sna (<3h), umor, blaga ukočenost ili jača mišićna upala
  const hasModerateOrSevereSoreness =
    muscleSoreness === 'moderate' || muscleSoreness === 'severe';
  const hasMildJoint = jointPain === 'mild';

  if (hours < 3) {
    return {
      level: 'yellow',
      recommendedMode: 'micro',
      recommendedSplit: true,
      recommendationReason:
        'Manje od 3h sna u zadnja 24h: Iako se subjektivno držiš dobro, aktiviran je Micro režim (-30% volumena) da sačuvaš koncentraciju i zglobove.',
      isVolumeReduced: true,
      volumeReductionPercentage: 30,
    };
  }

  if (hours < 4.5) {
    if (energy === 'good' && !hasMildJoint && !hasModerateOrSevereSoreness) {
      return {
        level: 'yellow',
        recommendedMode: 'standard',
        recommendedSplit: true,
        recommendationReason:
          '3–4.5h sna u zadnja 24h, ali energija i leđa su dobri: Standard režim sa smanjenim volumenom (-20%) i 2–3 ponavljanja u rezervi (RIR 2–3).',
        isVolumeReduced: true,
        volumeReductionPercentage: 20,
      };
    }
    return {
      level: 'yellow',
      recommendedMode: 'micro',
      recommendedSplit: true,
      recommendationReason:
        '3–4.5h sna u zadnja 24h uz umor ili zatezanje: Aktiviran je Micro režim (-30%) za održavanje kontinuiteta bez pretreniranosti.',
      isVolumeReduced: true,
      volumeReductionPercentage: 30,
    };
  }

  if (energy === 'tired' || hasModerateOrSevereSoreness || hasMildJoint) {
    const mode: TataWorkoutMode =
      energy === 'tired' && hasModerateOrSevereSoreness ? 'micro' : 'standard';
    return {
      level: 'yellow',
      recommendedMode: mode,
      recommendedSplit: true,
      recommendationReason: hasModerateOrSevereSoreness
        ? 'Mišićna upala (DOMS) ili umor: Volumen je smanjen (-25% do -30%) uz rad u sekcijama i RIR 2–3 bez odlaska do otkaza.'
        : isHealthProfile && hasMildJoint
        ? 'Blaga ukočenost zglobova/leđa: Kontrolirani tempo, produženo zagrijavanje i blago smanjeni volumen (-20%).'
        : `${selectedBucket.label} sna uz umor: Pametan ritam sa smanjenim volumenom (-25%) da trening donese energiju, a ne iscrpljenost.`,
      isVolumeReduced: true,
      volumeReductionPercentage: mode === 'micro' ? 30 : 25,
    };
  }

  if (hours < 6 && energy === 'average') {
    return {
      level: 'yellow',
      recommendedMode: 'standard',
      recommendedSplit: true,
      recommendationReason:
        '4.5–6h sna u zadnja 24h uz stabilnu energiju: Standard režim s blagom prilagodbom (-20%) — idealno za odraditi u sekcijama između smjena.',
      isVolumeReduced: true,
      volumeReductionPercentage: 20,
    };
  }

  // 3. ZELENA ZONA: Dovoljno sna u zadnja 24h + dobra/stabilna energija + mirna leđa
  const recommendFull =
    hours >= 7.5 && energy === 'good' && muscleSoreness === 'none' && jointPain === 'none';

  return {
    level: 'green',
    recommendedMode: recommendFull ? 'full' : 'standard',
    recommendedSplit: false,
    recommendationReason: recommendFull
      ? '7.5h+ sna u zadnja 24h, odlična energija i mirna leđa: Zeleno svjetlo za Full ili Standard trening u punom kapacitetu!'
      : `${selectedBucket.label} sna u zadnja 24h, stabilna energija i mirni zglobovi: Zeleno svjetlo za Standardni trening bez redukcije volumena.`,
    isVolumeReduced: false,
    volumeReductionPercentage: 0,
  };
}

export function buildDeterministicDailyReadiness(
  input: DeterministicReadinessInput,
  dateKey: string = getZagrebDateString(),
  timestamp: string = new Date().toISOString()
): DailyReadiness {
  const selectedBucket =
    SLEEP_BUCKETS.find(b => b.id === input.sleepBucketId) || SLEEP_BUCKETS[2];
  const analysis = calculateDeterministicReadinessAnalysis(input);

  return {
    dateKey,
    sleepHours24h: selectedBucket.hours,
    sleepQuality: selectedBucket.sleepQuality,
    energyLevel: input.energyLevel,
    jointOrSpinePain: input.jointOrSpinePain,
    muscleSoreness: input.muscleSoreness,
    level: analysis.level,
    recommendedMode: analysis.recommendedMode,
    recommendedSplit: analysis.recommendedSplit,
    recommendationReason: analysis.recommendationReason,
    isVolumeReduced: analysis.isVolumeReduced,
    volumeReductionPercentage: analysis.volumeReductionPercentage,
    timestamp,
  };
}

export const ReadinessModal: React.FC<ReadinessModalProps> = ({
  isOpen,
  onClose,
  currentReadiness,
  dateKey = getZagrebDateString(),
  isHealthProfile = true,
  onSave,
}) => {
  const dialogRef = useDialogAccessibility(isOpen, onClose);
  const initialValues = deriveReadinessFormValues(currentReadiness, dateKey);
  const [sleepBucketId, setSleepBucketId] = useState<SleepBucketId>(initialValues.sleepBucketId);
  const [energy, setEnergy] = useState<DailyReadiness['energyLevel']>(initialValues.energy);
  const [jointPain, setJointPain] = useState<DailyReadiness['jointOrSpinePain']>(initialValues.jointPain);
  const [muscleSoreness, setMuscleSoreness] = useState<DailyReadiness['muscleSoreness']>(initialValues.muscleSoreness);

  useEffect(() => {
    if (!isOpen) return;
    const values = deriveReadinessFormValues(currentReadiness, dateKey);
    setSleepBucketId(values.sleepBucketId);
    setEnergy(values.energy);
    setJointPain(values.jointPain);
    setMuscleSoreness(values.muscleSoreness);
  }, [
    isOpen,
    dateKey,
    currentReadiness?.dateKey,
    currentReadiness?.timestamp,
    currentReadiness?.sleepHours24h,
    currentReadiness?.sleepQuality,
    currentReadiness?.energyLevel,
    currentReadiness?.jointOrSpinePain,
    currentReadiness?.muscleSoreness,
  ]);

  if (!isOpen) return null;

  const analysis = calculateDeterministicReadinessAnalysis({
    sleepBucketId,
    energyLevel: energy,
    jointOrSpinePain: jointPain,
    muscleSoreness,
    isHealthProfile,
  });

  const handleSave = () => {
    const readiness = buildDeterministicDailyReadiness({
      sleepBucketId,
      energyLevel: energy,
      jointOrSpinePain: jointPain,
      muscleSoreness,
      isHealthProfile,
    }, dateKey);
    onSave(readiness);
    onClose();
  };

  const zoneTitle = (lvl: ReadinessLevel) =>
    lvl === 'green'
      ? 'Zelena zona'
      : lvl === 'yellow'
      ? 'Žuta zona'
      : 'Crvena zona';

  const modeLabel = (m?: TataWorkoutMode) =>
    m === 'micro' ? 'Micro' : m === 'full' ? 'Full' : 'Standard';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/85 backdrop-blur-md overflow-y-auto animate-in fade-in duration-200">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="readiness-modal-title"
        className="relative w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl text-slate-100 my-auto max-h-[92vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <h2 id="readiness-modal-title" className="text-lg font-extrabold tracking-tight text-white">
                Procjena Spremnosti
              </h2>
              <p className="text-xs text-slate-400">
                Prilagođeno 24h ritmu sna i oporavka
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center transition-colors cursor-pointer"
            aria-label="Zatvori"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Deterministic Readiness Assessment (24h Sleep, Energy, Joints, DOMS) */}
        <div className="overflow-y-auto space-y-5 pr-0.5 flex-1">
          {/* 1. San u zadnja 24 sata */}
          <div>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-200 mb-2">
              <Clock className="w-4 h-4 text-indigo-400" />
              <span>1. Koliko si ukupno spavao u zadnja 24 sata?</span>
            </label>
            <div className="grid grid-cols-5 gap-1.5">
              {SLEEP_BUCKETS.map(bucket => {
                const selected = sleepBucketId === bucket.id;
                return (
                  <button
                    key={bucket.id}
                    type="button"
                    onClick={() => setSleepBucketId(bucket.id)}
                    className={`py-2.5 px-1 rounded-xl border text-center transition-all cursor-pointer min-h-[56px] flex flex-col items-center justify-center ${
                      selected
                        ? 'bg-indigo-600/25 border-indigo-400 text-white ring-1 ring-indigo-400'
                        : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <span className="text-xs font-mono font-extrabold leading-tight">
                      {bucket.label}
                    </span>
                    <span className="text-[9px] text-slate-400 mt-0.5 leading-tight">
                      {bucket.sublabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Energija */}
          <div>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-200 mb-2">
              <Zap className="w-4 h-4 text-amber-400" />
              <span>2. Kako se osjećaš energetski?</span>
            </label>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                { val: 'good', label: 'Dobro i fokusirano' },
                { val: 'average', label: 'Stabilno / prosječno' },
                { val: 'tired', label: 'Umorno' },
                { val: 'exhausted', label: 'Potpuno iscrpljeno' },
              ].map(opt => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() => setEnergy(opt.val as DailyReadiness['energyLevel'])}
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                    energy === opt.val
                      ? 'bg-amber-500/20 border-amber-400 text-white font-semibold'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 3. Zglobovi, kuk i leđa */}
          <div>
            <label className="flex items-center gap-2 text-xs font-semibold text-rose-300 mb-2">
              <HeartPulse className="w-4 h-4 text-rose-400" />
              <span>3. Leđa, kukovi i zglobovi?</span>
            </label>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                { val: 'none', label: 'Sve mirno' },
                { val: 'mild', label: 'Blaga ukočenost' },
                { val: 'moderate', label: 'Umjerena nelagoda' },
                { val: 'severe', label: 'Jača bol / flare' },
              ].map(opt => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() =>
                    setJointPain(opt.val as DailyReadiness['jointOrSpinePain'])
                  }
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                    jointPain === opt.val
                      ? 'bg-rose-500/20 border-rose-400 text-white font-semibold'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 4. Mišićna upala */}
          <div>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-200 mb-2">
              <ShieldCheck className="w-4 h-4 text-sky-400" />
              <span>4. Mišićna upala (DOMS)?</span>
            </label>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                { val: 'none', label: 'Mišići odmorni' },
                { val: 'mild', label: 'Blaga upala' },
                { val: 'moderate', label: 'Umjerena upala' },
                { val: 'severe', label: 'Jaka upala' },
              ].map(opt => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() =>
                    setMuscleSoreness(opt.val as DailyReadiness['muscleSoreness'])
                  }
                  className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                    muscleSoreness === opt.val
                      ? 'bg-sky-500/20 border-sky-400 text-white font-semibold'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Live Recommendation Preview */}
          <div
            className={`p-4 rounded-2xl border ${
              analysis.level === 'green'
                ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-100'
                : analysis.level === 'yellow'
                ? 'bg-amber-950/30 border-amber-500/40 text-amber-100'
                : 'bg-rose-950/30 border-rose-500/40 text-rose-100'
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="flex items-center gap-2 font-bold text-sm">
                <span
                  className={`w-3 h-3 rounded-full shrink-0 ${
                    analysis.level === 'green'
                      ? 'bg-emerald-400'
                      : analysis.level === 'yellow'
                      ? 'bg-amber-400'
                      : 'bg-rose-500'
                  }`}
                />
                <span>{zoneTitle(analysis.level)}</span>
              </div>
              <span className="text-xs font-mono font-bold text-slate-200">
                {modeLabel(analysis.recommendedMode)}
                {analysis.isVolumeReduced
                  ? ` · -${analysis.volumeReductionPercentage}%`
                  : ''}
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {analysis.recommendationReason}
            </p>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl border border-slate-800 hover:bg-slate-800 text-xs font-semibold text-slate-300 transition-colors cursor-pointer"
            >
              Preskoči
            </button>
            <button
              type="button"
              onClick={handleSave}
              className={`min-h-[44px] px-5 rounded-xl text-xs font-extrabold text-slate-950 flex items-center gap-2 transition-all cursor-pointer ${
                analysis.level === 'green'
                  ? 'bg-emerald-400 hover:bg-emerald-300'
                  : analysis.level === 'yellow'
                  ? 'bg-amber-400 hover:bg-amber-300'
                  : 'bg-rose-400 hover:bg-rose-300'
              }`}
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Spremi procjenu</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
