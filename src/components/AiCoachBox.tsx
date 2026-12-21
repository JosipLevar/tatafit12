import React, { useState, useEffect, useRef } from 'react';
import {
  Bot,
  Sparkles,
  Send,
  RefreshCw,
  Check,
  ArrowRight,
  Trash2,
  AlertCircle,
  MessageSquare,
} from 'lucide-react';
import { sendAiCoachChatMessage, AiChatMessage } from '../utils/aiCoach';
import type { BenchmarkScaling } from '../utils/benchmarkProgression';
import {
  WorkoutType,
  EquipmentId,
  ExerciseItem,
  ExerciseReplacement,
  DailyReadiness,
  DailyWorkout,
  TataWorkoutMode,
  WorkoutLog,
  ProfileId,
} from '../types/workout';

const WORKOUT_TYPE_LABELS: Record<string, string> = {
  strength_a: 'Trening A — Donji dio & Stražnji lanac',
  strength_b: 'Trening B — Gornji dio & Ravnoteža leđa',
  strength_c: 'Trening C — Cijelo tijelo & Kontrola pokreta',
  strength_d: 'Trening D — Opcionalna specijalizacija',
  hip_mobility: 'Hip Mobility & Resilience',
  spine_thoracic: 'Spine & Thoracic Resilience',
  calisthenics: 'Gornji Dio Snaga (Bez nogu)',
  pyramid: 'Piramida Snage — Gornji Dio & Ruke',
  emom: 'EMOM 16 Min: Trup & Noge',
  tabata: 'Tabata 20/10 (Bez skakanja)',
  squat_challenge: 'Donji Dio & Gluteus Snaga',
  isometrics: 'Izometrija Cijelog Tijela',
  animal_flow: 'Animal Flow & Trup',
  shadow_boxing: 'Shadow Boxing Kardio',
  challenge: 'Dnevni Izazov Sklekova',
  core_challenge: 'Dnevni Izazov Trup & Yoga Blok',
  walking_challenge: 'Šetnja & Koraci',
  running: 'Lagano Trčanje',
  back_bulletproof: 'Spine & Hip Resilience (Klasik)',
  recovery_choice: 'Pametni Oporavak',
};

interface AiCoachBoxProps {
  profileId?: ProfileId;
  onApplyWorkoutSwap: (type: WorkoutType) => void;
  onApplyCustomAiWorkout?: (workout: DailyWorkout) => void;
  currentStreak: number;
  currentDateStr: string;
  currentWorkout?: {
    id: string;
    title: string;
    type: WorkoutType;
    exercises: ExerciseItem[];
  };
  todayReadiness?: DailyReadiness;
  activeTataMode?: TataWorkoutMode;
  isDadMode?: boolean;
  recentWorkouts?: WorkoutLog[];
  benchmarkSummary?: string;
  benchmarkScale?: BenchmarkScaling;
  loadMonitorContext?: string;
  equipmentInventory?: EquipmentId[];
  onApplyExerciseReplacement?: (replacement: ExerciseReplacement) => void;
  appliedReplacementIds?: string[];
  onNavigateToDaily?: () => void;
}

export const AiCoachBox: React.FC<AiCoachBoxProps> = ({
  profileId = 'joza',
  onApplyWorkoutSwap,
  onApplyCustomAiWorkout,
  currentStreak,
  currentDateStr,
  currentWorkout,
  todayReadiness,
  activeTataMode = 'standard',
  isDadMode = true,
  recentWorkouts = [],
  benchmarkSummary = '',
  benchmarkScale,
  loadMonitorContext = '',
  equipmentInventory,
  onApplyExerciseReplacement,
  appliedReplacementIds = [],
  onNavigateToDaily,
}) => {
  const storageKey = `tatafit_ai_chat_${profileId}_${currentDateStr}`;

  const [messages, setMessages] = useState<AiChatMessage[]>(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [inputText, setInputText] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [appliedSwapMessageIds, setAppliedSwapMessageIds] = useState<string[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      setMessages(saved ? JSON.parse(saved) : []);
    } catch {
      setMessages([]);
    }
  }, [storageKey]);

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(messages));
    } catch {}
  }, [messages, storageKey]);

  useEffect(() => {
    if (messages.length > 0) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [messages, loading]);

  const quickPrompts = [
    'Složi mi današnji trening za gornji dio tijela bez nogu (ručke, ručnik, yoga blok).',
    'Imam upalu nogu, možeš li mi složiti piramidu snage za prsa, ramena i ruke?',
    'Imam umor od smjena uz bebu, koju vježbu da danas prilagodim?',
    'Kako da najbolje zaštitim desni kuk i leđa u današnjim vježbama?',
  ];

  const handleSendMessage = async (textOverride?: string, replaceErrorId?: string) => {
    const trimmed = (textOverride ?? inputText).trim();
    if (!trimmed || loading) return;

    const historyBase = replaceErrorId
      ? messages.filter(m => m.id !== replaceErrorId)
      : messages;

    const userMsg: AiChatMessage = {
      id: `user_${Date.now()}`,
      role: 'user',
      text: trimmed,
      timestamp: new Date().toISOString(),
    };

    const nextMessages = replaceErrorId ? historyBase : [...historyBase, userMsg];
    const historyBeforeSend = replaceErrorId ? historyBase.slice(0, -1) : historyBase;

    setMessages(nextMessages);
    if (!replaceErrorId) {
      setInputText('');
    }
    setLoading(true);

    try {
      const res = await sendAiCoachChatMessage(trimmed, historyBeforeSend, {
        profileId,
        currentStreak,
        todayWorkout: currentWorkout,
        todayReadiness,
        activeTataMode,
        isDadMode,
        recentWorkouts,
        benchmarkSummary,
        benchmarkScale,
        loadMonitorContext,
        equipmentInventory,
      });

      if (res.error) {
        const errMsg: AiChatMessage = {
          id: `err_${Date.now()}`,
          role: 'assistant',
          text: res.error,
          timestamp: new Date().toISOString(),
          isError: true,
          failedPrompt: trimmed,
        };
        setMessages(prev => [...prev, errMsg]);
      } else {
        const aiMsg: AiChatMessage = {
          id: `ai_${Date.now()}`,
          role: 'assistant',
          text: res.advice,
          timestamp: new Date().toISOString(),
          recommendedWorkoutType: res.recommendedWorkoutType,
          exerciseReplacement: res.exerciseReplacement,
          customWorkout: res.customWorkout,
        };
        setMessages(prev => [...prev, aiMsg]);
      }
    } catch (e) {
      console.error(e);
      setMessages(prev => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          text: 'Došlo je do neočekivane greške pri slanju poruke. Pokušaj ponovno.',
          timestamp: new Date().toISOString(),
          isError: true,
          failedPrompt: trimmed,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleClearChat = () => {
    setMessages([]);
    setAppliedSwapMessageIds([]);
    try {
      sessionStorage.removeItem(storageKey);
    } catch {}
  };

  const readinessLabel = !todayReadiness
    ? 'Čeka procjenu'
    : todayReadiness.level === 'green'
    ? 'Zelena zona'
    : todayReadiness.level === 'yellow'
    ? 'Žuta zona'
    : 'Crvena zona';

  const readinessDotClass = !todayReadiness
    ? 'bg-slate-500'
    : todayReadiness.level === 'green'
    ? 'bg-emerald-400'
    : todayReadiness.level === 'yellow'
    ? 'bg-amber-400'
    : 'bg-rose-500';

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-xl flex flex-col min-h-[calc(100vh-11rem)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-amber-500 to-emerald-500 flex items-center justify-center text-slate-950 font-bold shadow-md shrink-0">
            <Bot className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-extrabold text-white">AI Trener</h2>
            <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-0.5 flex-wrap">
              <span className={`w-2 h-2 rounded-full ${readinessDotClass}`} />
              <span>{readinessLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="uppercase font-mono text-[11px] text-slate-300">
                {activeTataMode}
              </span>
              {currentWorkout?.title && (
                <>
                  <span aria-hidden="true" className="hidden sm:inline">·</span>
                  <span className="hidden sm:inline truncate max-w-[220px]">
                    {currentWorkout.title}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={handleClearChat}
            className="w-10 h-10 rounded-xl bg-slate-950 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-300 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            title="Započni novi razgovor"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Main Scrollable Chat Body */}
      <div className="flex-1 overflow-y-auto py-4 space-y-3">
        {messages.length === 0 && (
          <div className="space-y-3">
            <div className="text-xs text-slate-300 leading-relaxed bg-slate-950/70 border border-slate-800/80 rounded-2xl p-4">
              <div className="flex items-center gap-1.5 text-emerald-400 font-bold mb-1">
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Tu sam kad god trebaš zamjenu ili savjet</span>
              </div>
              Pitaj me da zamijenim današnji trening, prilagodim pojedinu vježbu ili prokomentiram tehniku i oporavak.
            </div>

            <div className="space-y-2">
              <span className="text-[11px] font-semibold text-slate-400 block">
                Brza pitanja:
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {quickPrompts.map((pill, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSendMessage(pill)}
                    className="text-xs bg-slate-950 hover:bg-slate-800/90 text-slate-300 hover:text-white border border-slate-800 hover:border-amber-500/40 p-3 rounded-2xl transition-colors text-left leading-snug cursor-pointer"
                  >
                    {pill}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {messages.map(msg => {
          const isUser = msg.role === 'user';
          const isSwapApplied =
            appliedSwapMessageIds.includes(msg.id) ||
            (msg.exerciseReplacement &&
              appliedReplacementIds.includes(msg.exerciseReplacement.originalExerciseId));

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[90%] sm:max-w-[82%] rounded-2xl px-4 py-3 text-xs sm:text-[13px] leading-relaxed ${
                  isUser
                    ? 'bg-amber-500 text-slate-950 font-semibold rounded-br-sm'
                    : msg.isError
                    ? 'bg-rose-950/60 border border-rose-500/40 text-rose-200 rounded-bl-sm'
                    : 'bg-slate-950 border border-slate-800 text-slate-200 rounded-bl-sm'
                }`}
              >
                {!isUser && (
                  <div
                    className={`flex items-center gap-1.5 font-bold text-[11px] mb-1 ${
                      msg.isError ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {msg.isError ? (
                      <AlertCircle className="w-3.5 h-3.5" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{msg.isError ? 'Greška' : 'AI Trener'}</span>
                  </div>
                )}

                <div className="whitespace-pre-line">{msg.text}</div>

                {msg.isError && (
                  <div className="mt-3 pt-2.5 border-t border-rose-500/30 space-y-2.5">
                    {msg.failedPrompt && (
                      <button
                        type="button"
                        onClick={() => handleSendMessage(msg.failedPrompt, msg.id)}
                        disabled={loading}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Pokušaj ponovno</span>
                      </button>
                    )}
                    <div className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-rose-200/80 block">
                        Brza zamjena treninga:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          { type: 'recovery_choice' as WorkoutType, label: 'Pametni Oporavak' },
                          { type: 'hip_mobility' as WorkoutType, label: 'Hip Mobility' },
                          { type: 'spine_thoracic' as WorkoutType, label: 'Spine & Thoracic' },
                          { type: 'animal_flow' as WorkoutType, label: 'Animal Flow' },
                        ].map(opt => (
                          <button
                            key={opt.type}
                            type="button"
                            onClick={() => {
                              onApplyWorkoutSwap(opt.type);
                              if (onNavigateToDaily) onNavigateToDaily();
                            }}
                            className="min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-emerald-400 text-[11px] font-semibold text-emerald-300 transition-colors cursor-pointer"
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Exercise Replacement CTA */}
                {msg.exerciseReplacement && (
                  <div className="mt-3 pt-2.5 border-t border-slate-800 space-y-2">
                    <div className="bg-slate-900 border border-emerald-500/40 rounded-xl p-3 space-y-2">
                      <div className="flex items-center gap-1.5 flex-wrap text-xs">
                        <span className="text-slate-400 line-through">
                          {msg.exerciseReplacement.originalExerciseName}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span className="text-emerald-300 font-bold">
                          {msg.exerciseReplacement.replacementExercise.name}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {msg.exerciseReplacement.reason}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          if (msg.exerciseReplacement && onApplyExerciseReplacement) {
                            onApplyExerciseReplacement(msg.exerciseReplacement);
                            setAppliedSwapMessageIds(prev => [...prev, msg.id]);
                          }
                        }}
                        disabled={Boolean(isSwapApplied)}
                        className={`w-full min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          isSwapApplied
                            ? 'bg-slate-800 text-emerald-400 border border-emerald-500/40'
                            : 'bg-gradient-to-r from-amber-500 to-emerald-500 text-slate-950 hover:brightness-110'
                        }`}
                      >
                        {isSwapApplied ? (
                          <>
                            <Check className="w-4 h-4" />
                            <span>Zamijenjeno u današnjem treningu</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>Primijeni zamjenu vježbe</span>
                          </>
                        )}
                      </button>
                      {isSwapApplied && onNavigateToDaily && (
                        <button
                          type="button"
                          onClick={onNavigateToDaily}
                          className="w-full min-h-[38px] rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <span>Idi na današnji trening</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Custom AI Workout Preview & Apply CTA */}
                {msg.customWorkout && (
                  <div className="mt-3 pt-2.5 border-t border-slate-800 space-y-2">
                    <div className="bg-slate-900 border border-amber-500/40 rounded-xl p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div>
                          <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-400 block">
                            AI Prilagođeni Trening · {msg.customWorkout.durationMin} min
                          </span>
                          <h4 className="text-xs font-extrabold text-white mt-0.5">
                            {msg.customWorkout.title}
                          </h4>
                        </div>
                      </div>

                      <ul className="space-y-1 text-[11px] text-slate-300 border-t border-slate-800 pt-2">
                        {msg.customWorkout.exercises.map(ex => (
                          <li key={ex.id} className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-slate-200">
                              • {ex.croatianName || ex.name}
                            </span>
                            <span className="font-mono text-amber-300 font-bold shrink-0">
                              {ex.sets}x {ex.reps}
                            </span>
                          </li>
                        ))}
                      </ul>

                      <button
                        type="button"
                        onClick={() => {
                          if (msg.customWorkout && onApplyCustomAiWorkout) {
                            onApplyCustomAiWorkout(msg.customWorkout);
                            setAppliedSwapMessageIds(prev => [...prev, msg.id]);
                          }
                        }}
                        disabled={Boolean(isSwapApplied)}
                        className={`w-full min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          isSwapApplied
                            ? 'bg-slate-800 text-emerald-400 border border-emerald-500/40'
                            : 'bg-gradient-to-r from-amber-500 to-emerald-500 text-slate-950 hover:brightness-110'
                        }`}
                      >
                        {isSwapApplied ? (
                          <>
                            <Check className="w-4 h-4" />
                            <span>Prilagođeni AI trening je aktivan danas</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>Primijeni ovaj AI trening za danas</span>
                          </>
                        )}
                      </button>

                      {isSwapApplied && onNavigateToDaily && (
                        <button
                          type="button"
                          onClick={onNavigateToDaily}
                          className="w-full min-h-[38px] rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <span>Idi na današnji trening</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Full Workout Swap CTA */}
                {msg.recommendedWorkoutType && !msg.customWorkout && (
                  <div className="mt-3 pt-2.5 border-t border-slate-800 space-y-2">
                    <div className="text-xs text-amber-300">
                      Predloženi protokol:{' '}
                      <strong className="text-white">
                        {WORKOUT_TYPE_LABELS[msg.recommendedWorkoutType] || 'Prilagođeni Protokol'}
                      </strong>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (msg.recommendedWorkoutType) {
                          onApplyWorkoutSwap(msg.recommendedWorkoutType);
                          setAppliedSwapMessageIds(prev => [...prev, msg.id]);
                        }
                      }}
                      disabled={Boolean(isSwapApplied)}
                      className={`w-full min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        isSwapApplied
                          ? 'bg-slate-800 text-emerald-400 border border-emerald-500/40'
                          : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                      }`}
                    >
                      {isSwapApplied ? (
                        <>
                          <Check className="w-4 h-4" />
                          <span>Trening prebačen</span>
                        </>
                      ) : (
                        <>
                          <span>Prebaci današnji trening</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>
                    {isSwapApplied && onNavigateToDaily && (
                      <button
                        type="button"
                        onClick={onNavigateToDaily}
                        className="w-full min-h-[38px] rounded-xl bg-slate-950 border border-slate-700 hover:border-amber-400 text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <span>Idi na današnji trening</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {loading && (
          <div className="flex items-start">
            <div className="bg-slate-950 border border-slate-800 rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-xs text-slate-400 flex items-center gap-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" />
              <span>Trener razmišlja...</span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input Bar */}
      <div className="flex items-center gap-2 pt-3 border-t border-slate-800 shrink-0">
        <input
          type="text"
          value={inputText}
          onChange={e => setInputText(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleSendMessage()}
          placeholder="Napiši treneru (npr. zamijeni trening, prilagodi vježbu...)"
          className="flex-1 min-h-[44px] bg-slate-950 border border-slate-800 rounded-xl px-3.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500/50"
        />
        <button
          type="button"
          onClick={() => handleSendMessage()}
          disabled={loading || !inputText.trim()}
          className="min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shrink-0 disabled:opacity-50 transition-colors cursor-pointer"
        >
          {loading ? (
            <RefreshCw className="w-4 h-4 animate-spin" />
          ) : (
            <>
              <span className="hidden xs:inline">Pošalji</span>
              <Send className="w-4 h-4" />
            </>
          )}
        </button>
      </div>
    </div>
  );
};
