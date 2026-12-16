import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  Clock,
  Zap,
  Activity,
  CheckCircle2,
  ShieldCheck,
  HeartPulse,
  Sparkles,
  Bot,
  Send,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { DailyReadiness, ReadinessLevel, TataWorkoutMode } from '../types/workout';
import { getZagrebDateString } from '../utils/dateUtils';
import { AiReadinessMessage, sendAiReadinessMessage } from '../utils/aiCoach';

interface ReadinessModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentReadiness?: DailyReadiness;
  todayWorkoutTitle?: string;
  loadMonitorContext?: string;
  isHealthProfile?: boolean;
  onSave: (readiness: DailyReadiness) => void;
}

type SleepBucketId = 'under3' | '3to4_5' | '4_5to6' | '6to7_5' | 'over7_5';

interface SleepBucket {
  id: SleepBucketId;
  label: string;
  sublabel: string;
  hours: number;
  sleepQuality: DailyReadiness['sleepQuality'];
}

const SLEEP_BUCKETS: SleepBucket[] = [
  { id: 'under3', label: '< 3h', sublabel: 'Teški manjak', hours: 2.5, sleepQuality: 'terrible' },
  { id: '3to4_5', label: '3 – 4.5h', sublabel: 'Smjene', hours: 4, sleepQuality: 'poor' },
  { id: '4_5to6', label: '4.5 – 6h', sublabel: 'Podnošljivo', hours: 5.5, sleepQuality: 'normal' },
  { id: '6to7_5', label: '6 – 7.5h', sublabel: 'Solidno', hours: 6.5, sleepQuality: 'normal' },
  { id: 'over7_5', label: '7.5h+', sublabel: 'Naspavan', hours: 8, sleepQuality: 'good' },
];

function deriveBucketFromReadiness(r?: DailyReadiness): SleepBucketId {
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

const INITIAL_AI_GREETING =
  'Bok Joža! Znam da se sa suprugom mijenjaš u smjenama uz bebu pa nema klasične razlike dana i noći. Reci mi kratko: koliko si otprilike ukupno spavao u zadnja 24 sata, kakva ti je energija i jesu li leđa i desni kuk mirni?';

export const ReadinessModal: React.FC<ReadinessModalProps> = ({
  isOpen,
  onClose,
  currentReadiness,
  todayWorkoutTitle,
  loadMonitorContext = '',
  isHealthProfile = true,
  onSave,
}) => {
  const [activeMode, setActiveMode] = useState<'quick' | 'ai'>('quick');

  // Quick assessment state (24h sleep aware)
  const [sleepBucketId, setSleepBucketId] = useState<SleepBucketId>(() =>
    deriveBucketFromReadiness(currentReadiness)
  );
  const [energy, setEnergy] = useState<DailyReadiness['energyLevel']>(
    currentReadiness?.energyLevel || 'average'
  );
  const [jointPain, setJointPain] = useState<DailyReadiness['jointOrSpinePain']>(
    currentReadiness?.jointOrSpinePain || 'none'
  );
  const [muscleSoreness, setMuscleSoreness] = useState<DailyReadiness['muscleSoreness']>(
    currentReadiness?.muscleSoreness || 'none'
  );

  // AI-guided readiness chat state
  const [aiMessages, setAiMessages] = useState<AiReadinessMessage[]>([
    {
      id: 'ai_init',
      role: 'assistant',
      text: INITIAL_AI_GREETING,
    },
  ]);
  const [aiInput, setAiInput] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiRecommendation, setAiRecommendation] = useState<DailyReadiness | null>(null);
  const aiScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeMode === 'ai') {
      aiScrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [aiMessages, aiLoading, activeMode]);

  if (!isOpen) return null;

  const selectedBucket =
    SLEEP_BUCKETS.find(b => b.id === sleepBucketId) || SLEEP_BUCKETS[2];

  // Pametna analiza prilagođena smjenskom spavanju u zadnja 24 sata
  const calculateAnalysis = (): {
    level: ReadinessLevel;
    recommendedMode: TataWorkoutMode;
    recommendedSplit: boolean;
    recommendationReason: string;
    isVolumeReduced: boolean;
    volumeReductionPercentage: number;
  } => {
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
            ? 'Osjetljivost u zglobovima ili leđima: Prioritet je lagana dekompresija ili pametan odmor (+25 XP) bez forsiranja.'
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
  };

  const analysis = calculateAnalysis();

  const handleSaveQuick = () => {
    const readiness: DailyReadiness = {
      dateKey: getZagrebDateString(),
      sleepHours24h: selectedBucket.hours,
      sleepQuality: selectedBucket.sleepQuality,
      energyLevel: energy,
      jointOrSpinePain: jointPain,
      muscleSoreness: muscleSoreness,
      level: analysis.level,
      recommendedMode: analysis.recommendedMode,
      recommendedSplit: analysis.recommendedSplit,
      recommendationReason: analysis.recommendationReason,
      isVolumeReduced: analysis.isVolumeReduced,
      volumeReductionPercentage: analysis.volumeReductionPercentage,
      timestamp: new Date().toISOString(),
    };
    onSave(readiness);
    onClose();
  };

  const handleSendAi = async (overrideText?: string) => {
    const text = (overrideText ?? aiInput).trim();
    if (!text || aiLoading) return;

    const userMsg: AiReadinessMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text,
    };
    const nextHistory = [...aiMessages, userMsg];
    setAiMessages(nextHistory);
    setAiInput('');
    setAiLoading(true);

    try {
      const res = await sendAiReadinessMessage(
        text,
        aiMessages,
        getZagrebDateString(),
        todayWorkoutTitle,
        loadMonitorContext
      );

      if (res.error) {
        setAiMessages(prev => [
          ...prev,
          { id: `e_${Date.now()}`, role: 'assistant', text: res.error!, isError: true },
        ]);
      } else {
        const assistantMsg: AiReadinessMessage = {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: res.reply,
          readinessRecommendation: res.readinessRecommendation,
        };
        setAiMessages(prev => [...prev, assistantMsg]);
        if (res.readinessRecommendation) {
          setAiRecommendation(res.readinessRecommendation);
        }
      }
    } finally {
      setAiLoading(false);
    }
  };

  const handleApplyAiRecommendation = (rec: DailyReadiness) => {
    onSave(rec);
    onClose();
  };

  const aiQuickPrompts = [
    'Spavao sam oko 4h u komadima, malo umoran ali leđa su super.',
    'Oko 6h sna u zadnja 24h, osjećam se stabilno i spreman za trening.',
    'Jedva 2.5h sna i malo me zatežu donja leđa.',
  ];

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
      <div className="relative w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl text-slate-100 my-auto max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold tracking-tight text-white">
                Procjena Spremnosti
              </h2>
              <p className="text-xs text-slate-400">
                Prilagođeno 24h smjenama uz bebu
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

        {/* Mode Switcher: Brza procjena vs AI Procjena */}
        <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-950 border border-slate-800 rounded-2xl my-4 shrink-0">
          <button
            type="button"
            onClick={() => setActiveMode('quick')}
            className={`min-h-[40px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              activeMode === 'quick'
                ? 'bg-slate-800 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
            <span>Brza procjena</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveMode('ai')}
            className={`min-h-[40px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              activeMode === 'ai'
                ? 'bg-slate-800 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Bot className="w-3.5 h-3.5 text-emerald-400" />
            <span>AI Procjena</span>
          </button>
        </div>

        {/* TAB 1: BRZA PROCJENA (24h Sleep) */}
        {activeMode === 'quick' && (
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
                <span>3. Leđa, desni kuk i zglobovi?</span>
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
                onClick={handleSaveQuick}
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
        )}

        {/* TAB 2: AI VOĐENA PROCJENA */}
        {activeMode === 'ai' && (
          <div className="flex flex-col flex-1 min-h-[340px] max-h-[65vh]">
            <div className="flex-1 overflow-y-auto space-y-3 pr-1 pb-2">
              {aiMessages.map(msg => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                        isUser
                          ? 'bg-amber-500 text-slate-950 font-semibold rounded-br-sm'
                          : msg.isError
                          ? 'bg-rose-950/60 border border-rose-500/40 text-rose-200 rounded-bl-sm'
                          : 'bg-slate-950 border border-slate-800 text-slate-200 rounded-bl-sm'
                      }`}
                    >
                      {!isUser && (
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-400 mb-1">
                          <Sparkles className="w-3 h-3" />
                          <span>AI Trener</span>
                        </div>
                      )}
                      <div className="whitespace-pre-line">{msg.text}</div>
                    </div>
                  </div>
                );
              })}

              {aiMessages.length === 1 && !aiLoading && (
                <div className="space-y-1.5 pt-1">
                  <span className="text-[11px] text-slate-400 block">
                    Brzi odgovori ili napiši svojim riječima:
                  </span>
                  <div className="flex flex-col gap-1.5">
                    {aiQuickPrompts.map((prompt, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleSendAi(prompt)}
                        className="text-left text-xs px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-amber-500/40 text-slate-300 hover:text-white transition-colors cursor-pointer"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {aiLoading && (
                <div className="flex items-start">
                  <div className="bg-slate-950 border border-slate-800 rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-slate-400 flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                    <span>AI Trener procjenjuje...</span>
                  </div>
                </div>
              )}

              {/* Structured AI Recommendation Card */}
              {aiRecommendation && (
                <div
                  className={`p-4 rounded-2xl border space-y-3 ${
                    aiRecommendation.level === 'green'
                      ? 'bg-emerald-950/35 border-emerald-500/45'
                      : aiRecommendation.level === 'yellow'
                      ? 'bg-amber-950/35 border-amber-500/45'
                      : 'bg-rose-950/35 border-rose-500/45'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3 h-3 rounded-full ${
                          aiRecommendation.level === 'green'
                            ? 'bg-emerald-400'
                            : aiRecommendation.level === 'yellow'
                            ? 'bg-amber-400'
                            : 'bg-rose-500'
                        }`}
                      />
                      <span className="text-sm font-extrabold text-white">
                        {zoneTitle(aiRecommendation.level)}
                      </span>
                    </div>
                    <span className="text-xs font-mono font-bold text-amber-300">
                      {modeLabel(aiRecommendation.recommendedMode)}
                      {aiRecommendation.isVolumeReduced &&
                      aiRecommendation.volumeReductionPercentage
                        ? ` · -${aiRecommendation.volumeReductionPercentage}%`
                        : ''}
                    </span>
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">
                    {aiRecommendation.recommendationReason}
                  </p>
                  <button
                    type="button"
                    onClick={() => handleApplyAiRecommendation(aiRecommendation)}
                    className={`w-full min-h-[44px] rounded-xl text-xs font-extrabold text-slate-950 flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                      aiRecommendation.level === 'green'
                        ? 'bg-emerald-400 hover:bg-emerald-300'
                        : aiRecommendation.level === 'yellow'
                        ? 'bg-amber-400 hover:bg-amber-300'
                        : 'bg-rose-400 hover:bg-rose-300'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Primijeni AI procjenu za danas</span>
                  </button>
                </div>
              )}

              <div ref={aiScrollRef} />
            </div>

            {/* Chat Input */}
            <div className="pt-3 border-t border-slate-800 flex items-center gap-2 shrink-0">
              <input
                type="text"
                value={aiInput}
                onChange={e => setAiInput(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleSendAi()}
                placeholder="Npr. spavao 4.5h, malo umoran ali leđa ok..."
                className="flex-1 min-h-[44px] bg-slate-950 border border-slate-800 rounded-xl px-3.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
              />
              <button
                type="button"
                onClick={() => handleSendAi()}
                disabled={aiLoading || !aiInput.trim()}
                className="min-h-[44px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shrink-0 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span className="hidden xs:inline">Pošalji</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
