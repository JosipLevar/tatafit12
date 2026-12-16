import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  SkipForward,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import {
  DailyReadiness,
  EquipmentId,
  ExerciseItem,
  TataModeCategoryId,
  TataModeDurationMin,
  TataModeFinishMode,
  TataModeSessionPlan,
  TrainingBalanceReport,
  UserProgression,
  WorkoutLog,
} from '../types/workout';
import {
  TATA_MODE_CATEGORIES,
  TATA_MODE_DURATIONS,
  applyTataModeExerciseSwap,
  buildTataModeSession,
  buildTataModeWorkoutLog,
  deriveMicroCompletionStatus,
  formatMicroCompletionStatusHr,
  getRecommendedTataModeCategory,
  getTataModeSwapAlternatives,
} from '../utils/tataModeEngine';

export interface TataModeModalProps {
  isOpen: boolean;
  onClose: () => void;
  dateKey: string;
  workoutLogs: WorkoutLog[];
  ownedEquipment: EquipmentId[];
  progression: UserProgression;
  balanceReport?: TrainingBalanceReport;
  todayReadiness?: DailyReadiness;
  onSaveTataModeLog: (log: WorkoutLog) => void;
}

const ACCENT_RING_CLASSES: Record<string, string> = {
  teal: 'border-teal-500/50 bg-teal-500/10 text-teal-300',
  emerald: 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300',
  sky: 'border-sky-500/50 bg-sky-500/10 text-sky-300',
  amber: 'border-amber-500/50 bg-amber-500/10 text-amber-300',
  indigo: 'border-indigo-500/50 bg-indigo-500/10 text-indigo-300',
  rose: 'border-rose-500/50 bg-rose-500/10 text-rose-300',
  violet: 'border-violet-500/50 bg-violet-500/10 text-violet-300',
};

const PAIN_OPTIONS: { value: number; label: string }[] = [
  { value: 1, label: '1 · Bez boli' },
  { value: 2, label: '2 · Blago' },
  { value: 3, label: '3 · Nelagoda' },
  { value: 4, label: '4 · Umjereno' },
  { value: 5, label: '5 · Jaka bol' },
];

export const TataModeModal: React.FC<TataModeModalProps> = ({
  isOpen,
  onClose,
  dateKey,
  workoutLogs,
  ownedEquipment,
  progression,
  balanceReport,
  todayReadiness,
  onSaveTataModeLog,
}) => {
  const recommended = useMemo(
    () =>
      getRecommendedTataModeCategory({
        dateKey,
        workoutLogs,
        balanceReport,
        readiness: todayReadiness,
      }),
    [dateKey, workoutLogs, balanceReport, todayReadiness]
  );

  const [step, setStep] = useState<'configure' | 'session'>('configure');
  const [selectedDuration, setSelectedDuration] = useState<TataModeDurationMin>(5);
  const [selectedCategory, setSelectedCategory] = useState<TataModeCategoryId>(
    recommended.categoryId
  );
  const [session, setSession] = useState<TataModeSessionPlan | null>(null);
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [expandedInfoId, setExpandedInfoId] = useState<string | null>(null);
  const [swapPickerForId, setSwapPickerForId] = useState<string | null>(null);

  // Explicit user confirmation — ALWAYS starts false, NEVER auto-enabled
  const [confirmWholeSessionWithoutTracking, setConfirmWholeSessionWithoutTracking] =
    useState<boolean>(false);
  const [painRating, setPainRating] = useState<number>(1);
  const [difficulty, setDifficulty] = useState<'too_easy' | 'just_right' | 'too_hard'>(
    'just_right'
  );
  const [userNotes, setUserNotes] = useState<string>('');

  // Reset modal cleanly whenever opened
  useEffect(() => {
    if (isOpen) {
      setStep('configure');
      setSelectedCategory(recommended.categoryId);
      setSelectedDuration(todayReadiness?.level === 'red' ? 5 : 8);
      setSession(null);
      setCompletedIds([]);
      setSkippedIds([]);
      setExpandedInfoId(null);
      setSwapPickerForId(null);
      setConfirmWholeSessionWithoutTracking(false);
      setPainRating(1);
      setDifficulty('just_right');
      setUserNotes('');
    }
  }, [isOpen, recommended.categoryId, todayReadiness?.level]);

  const handleStartSession = () => {
    const built = buildTataModeSession({
      categoryId: selectedCategory,
      durationMin: selectedDuration,
      dateKey,
      workoutLogs,
      ownedEquipment,
      progression,
      balanceReport,
      readiness: todayReadiness,
    });
    setSession(built);
    setCompletedIds([]);
    setSkippedIds([]);
    setExpandedInfoId(null);
    setSwapPickerForId(null);
    setConfirmWholeSessionWithoutTracking(false);
    setStep('session');
  };

  const handleToggleCompleted = (exId: string) => {
    setCompletedIds(prev => {
      const exists = prev.includes(exId);
      const next = exists ? prev.filter(id => id !== exId) : [...prev, exId];
      if (!exists) {
        setSkippedIds(s => s.filter(id => id !== exId));
        setConfirmWholeSessionWithoutTracking(false);
      }
      return next;
    });
  };

  const handleToggleSkipped = (exId: string) => {
    setSkippedIds(prev => {
      const exists = prev.includes(exId);
      const next = exists ? prev.filter(id => id !== exId) : [...prev, exId];
      if (!exists) {
        setCompletedIds(c => c.filter(id => id !== exId));
      }
      return next;
    });
  };

  const handleSwapExercise = (currentExerciseId: string, replacement: ExerciseItem) => {
    if (!session) return;
    const updated = applyTataModeExerciseSwap(session, currentExerciseId, replacement);
    setSession(updated);
    setCompletedIds(prev => prev.filter(id => id !== currentExerciseId));
    setSkippedIds(prev => prev.filter(id => id !== currentExerciseId));
    setSwapPickerForId(null);
  };

  const handleFinish = (finishMode: TataModeFinishMode) => {
    if (!session) return;
    const log = buildTataModeWorkoutLog({
      session,
      completedExerciseIds: completedIds,
      skippedExerciseIds: skippedIds,
      finishMode,
      sessionConfirmedWithoutExerciseTracking:
        completedIds.length === 0 && finishMode === 'complete'
          ? confirmWholeSessionWithoutTracking
          : false,
      difficulty,
      painRating,
      userNotes,
      actualDurationMinutes: session.durationMin,
    });
    onSaveTataModeLog(log);
    onClose();
  };

  const swapAlternatives = useMemo(() => {
    if (!session || !swapPickerForId) return [];
    return getTataModeSwapAlternatives(swapPickerForId, session, {
      ownedEquipment,
      workoutLogs,
      progression,
      readiness: todayReadiness,
    });
  }, [session, swapPickerForId, ownedEquipment, workoutLogs, progression, todayReadiness]);

  if (!isOpen) return null;

  const totalExercises = session?.activeExercises.length || 0;
  const completedCount = completedIds.length;
  const skippedCount = skippedIds.length;
  const allCompleted = totalExercises > 0 && completedCount === totalExercises;
  const hasUnreachedExercises =
    totalExercises > 0 && completedCount + skippedCount < totalExercises;

  // Live preview of honest Option A status if user presses "Završi i spremi"
  const previewCompleteStatus = session
    ? deriveMicroCompletionStatus(
        buildTataModeWorkoutLog({
          session,
          completedExerciseIds: completedIds,
          skippedExerciseIds: skippedIds,
          finishMode: 'complete',
          sessionConfirmedWithoutExerciseTracking:
            completedCount === 0 ? confirmWholeSessionWithoutTracking : false,
          difficulty,
          painRating,
          userNotes,
        })
      )
    : 'unconfirmed';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Tata Mode mikro-trening"
    >
      <div className="bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        {/* Top Bar */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 bg-slate-900/95">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-white truncate">
                {step === 'configure'
                  ? 'Tata Mode — Mikro-trening'
                  : session?.titleHr || 'Tata Mode'}
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Kratka sesija po kućnoj opremi · ne pomiče glavni A/B/C/D redoslijed
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zatvori Tata Mode"
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {step === 'configure' ? (
            <>
              {/* Smart Recommendation Banner */}
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-3.5 flex items-start gap-3">
                <Sparkles className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-100 leading-relaxed">
                  <span className="font-bold text-emerald-300">Pametni prijedlog za danas: </span>
                  {recommended.reasonHr}
                </div>
              </div>

              {/* Duration Picker (3, 5, 8, 10, 15 min) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-emerald-400" />
                    Koliko minuta imaš?
                  </label>
                  <span className="text-xs text-slate-400">
                    Odabrano: <strong className="text-white">{selectedDuration} min</strong>
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-2">
                  {TATA_MODE_DURATIONS.map(min => {
                    const active = selectedDuration === min;
                    return (
                      <button
                        key={min}
                        type="button"
                        onClick={() => setSelectedDuration(min)}
                        className={`py-2.5 rounded-xl text-sm font-extrabold border transition-all ${
                          active
                            ? 'bg-emerald-500 text-slate-950 border-emerald-400 shadow-lg shadow-emerald-500/20'
                            : 'bg-slate-800/80 text-slate-200 border-slate-700 hover:border-slate-500'
                        }`}
                      >
                        {min} min
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 7 Category Picker */}
              <div className="space-y-2.5">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-400 block">
                  Odaberi fokus mikro-treninga
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {TATA_MODE_CATEGORIES.map(cat => {
                    const isSelected = selectedCategory === cat.id;
                    const isRecommended = recommended.categoryId === cat.id;
                    const accentStyle =
                      ACCENT_RING_CLASSES[cat.accentColor] || ACCENT_RING_CLASSES.emerald;

                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setSelectedCategory(cat.id)}
                        className={`text-left p-3.5 rounded-2xl border transition-all ${
                          isSelected
                            ? `${accentStyle} ring-1 ring-inset ring-white/20`
                            : 'bg-slate-800/50 border-slate-800 hover:border-slate-600 text-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-sm font-extrabold text-white">
                            {cat.titleHr}
                          </span>
                          {isRecommended && (
                            <span className="text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shrink-0">
                              Preporuka
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400 leading-snug">{cat.subtitleHr}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Queue & Equipment Guarantee Note */}
              <div className="rounded-2xl bg-slate-800/40 border border-slate-800 p-3 flex items-start gap-2.5 text-xs text-slate-400">
                <ShieldCheck className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                <span>
                  Vježbe se biraju isključivo za tvoju kućnu opremu. Tata Mode puni tjednu
                  ravnotežu pokreta, ali <strong className="text-slate-200">ne troši</strong> niti
                  pomiče tvoj glavni A/B/C/D program snage.
                </span>
              </div>
            </>
          ) : (
            session && (
              <>
                {/* Active Session Context Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('configure');
                      setSwapPickerForId(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 px-3 py-1.5 rounded-xl transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Promijeni trajanje / fokus
                  </button>
                  <span className="text-xs font-semibold text-slate-400">
                    {session.pacingHintHr}
                  </span>
                </div>

                {/* Why selected + Safety note */}
                <div className="space-y-2">
                  <div className="rounded-2xl bg-slate-800/60 border border-slate-700/70 px-3.5 py-2.5 text-xs text-slate-300">
                    {session.selectionReasonHr}
                  </div>
                  {session.safetyNoteHr && (
                    <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 px-3.5 py-2.5 flex items-start gap-2 text-xs text-amber-200">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>{session.safetyNoteHr}</span>
                    </div>
                  )}
                </div>

                {/* Exercise Checklist */}
                <div className="space-y-3">
                  {session.activeExercises.map((ex, idx) => {
                    const isDone = completedIds.includes(ex.id);
                    const isSkipped = skippedIds.includes(ex.id);
                    const isInfoOpen = expandedInfoId === ex.id;
                    const isSwapOpen = swapPickerForId === ex.id;
                    const plannedAtSlot = session.plannedExercises[idx];
                    const wasSwapped = Boolean(plannedAtSlot && plannedAtSlot.id !== ex.id);

                    return (
                      <div
                        key={ex.id}
                        className={`rounded-2xl border p-3.5 transition-all ${
                          isDone
                            ? 'bg-emerald-500/10 border-emerald-500/40'
                            : isSkipped
                              ? 'bg-slate-800/30 border-slate-800 opacity-70'
                              : 'bg-slate-800/60 border-slate-700/70'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => handleToggleCompleted(ex.id)}
                            className="flex items-start gap-3 text-left flex-1 min-w-0"
                          >
                            <span
                              className={`mt-0.5 w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                                isDone
                                  ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                                  : 'bg-slate-900 border-slate-600 text-transparent'
                              }`}
                            >
                              <Check className="w-4 h-4" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`text-sm font-bold ${
                                    isDone
                                      ? 'text-emerald-200 line-through decoration-emerald-500/60'
                                      : isSkipped
                                        ? 'text-slate-400 line-through'
                                        : 'text-white'
                                  }`}
                                >
                                  {idx + 1}. {ex.croatianName || ex.name}
                                </span>
                                {wasSwapped && (
                                  <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">
                                    Zamijenjeno
                                  </span>
                                )}
                                {isSkipped && (
                                  <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-700 text-slate-300">
                                    Preskočeno
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-slate-400 mt-0.5">
                                <strong className="text-slate-200">{ex.sets} ×</strong> {ex.reps}
                                {(ex.restSeconds ?? 0) > 0 ? ` · odmor ${ex.restSeconds}s` : ''}
                              </div>
                            </div>
                          </button>

                          {/* Per-exercise quick controls */}
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setSwapPickerForId(isSwapOpen ? null : ex.id)
                              }
                              title="Zamijeni vježbu"
                              className={`px-2 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 transition-colors ${
                                isSwapOpen
                                  ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                                  : 'bg-slate-900/80 text-slate-300 hover:text-white border border-slate-700'
                              }`}
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Zamijeni</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleSkipped(ex.id)}
                              title={isSkipped ? 'Vrati vježbu' : 'Preskoči vježbu'}
                              className={`px-2 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 transition-colors ${
                                isSkipped
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                  : 'bg-slate-900/80 text-slate-400 hover:text-slate-200 border border-slate-700'
                              }`}
                            >
                              <SkipForward className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">
                                {isSkipped ? 'Vrati' : 'Preskoči'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedInfoId(isInfoOpen ? null : ex.id)
                              }
                              aria-label="Upute za vježbu"
                              className="p-1.5 rounded-lg bg-slate-900/80 text-slate-400 hover:text-white border border-slate-700"
                            >
                              {isInfoOpen ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Expandable Description & Back-Friendly Tip */}
                        {isInfoOpen && (
                          <div className="mt-3 pt-3 border-t border-slate-700/60 space-y-1.5 text-xs text-slate-300">
                            <p>{ex.description}</p>
                            {ex.backFriendlyTip && (
                              <p className="text-emerald-300/90">
                                <strong>Savjet za leđa:</strong> {ex.backFriendlyTip}
                              </p>
                            )}
                          </div>
                        )}

                        {/* Inline Swap Picker */}
                        {isSwapOpen && (
                          <div className="mt-3 pt-3 border-t border-sky-500/30 space-y-2">
                            <div className="text-xs font-bold text-sky-300">
                              Odaberi zamjensku vježbu (usklađeno s tvojom opremom):
                            </div>
                            {swapAlternatives.length === 0 ? (
                              <p className="text-xs text-slate-400">
                                Nema dodatnih zamjena za ovu kombinaciju opreme i sigurnosti.
                              </p>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                {swapAlternatives.map(alt => (
                                  <button
                                    key={alt.id}
                                    type="button"
                                    onClick={() => handleSwapExercise(ex.id, alt)}
                                    className="text-left p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-sky-400/50 transition-colors"
                                  >
                                    <div className="text-xs font-bold text-white">
                                      {alt.croatianName || alt.name}
                                    </div>
                                    <div className="text-[11px] text-slate-400 mt-0.5">
                                      {alt.sets} × {alt.reps}
                                    </div>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Explicit Whole-Session Confirmation (ONLY when 0 exercises ticked, NEVER auto-true) */}
                {completedCount === 0 && (
                  <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-slate-700 bg-slate-800/50 cursor-pointer hover:border-emerald-500/40 transition-colors">
                    <input
                      type="checkbox"
                      checked={confirmWholeSessionWithoutTracking}
                      onChange={e =>
                        setConfirmWholeSessionWithoutTracking(e.target.checked)
                      }
                      className="mt-0.5 w-4 h-4 rounded accent-emerald-500 shrink-0"
                    />
                    <span className="text-xs text-slate-300 leading-relaxed">
                      <strong className="text-white block">
                        Potvrđujem da sam odradio cijelu mikro-sesiju bez pojedinačnog označavanja
                      </strong>
                      Ako ovo ne označiš i nijedna vježba nije označena, sesija će biti spremljena
                      iskreno kao <em>Nepotvrđeno</em>.
                    </span>
                  </label>
                )}

                {/* Compact Pain, Difficulty & Notes */}
                <div className="rounded-2xl bg-slate-800/40 border border-slate-800 p-3.5 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block mb-1.5">
                        Osjećaj boli (1–5)
                      </label>
                      <select
                        value={painRating}
                        onChange={e => setPainRating(Number(e.target.value))}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                      >
                        {PAIN_OPTIONS.map(opt => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block mb-1.5">
                        Dojam napora
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { val: 'too_easy', label: 'Lako' },
                            { val: 'just_right', label: 'Taman' },
                            { val: 'too_hard', label: 'Teško' },
                          ] as const
                        ).map(opt => (
                          <button
                            key={opt.val}
                            type="button"
                            onClick={() => setDifficulty(opt.val)}
                            className={`py-2 rounded-xl text-xs font-bold border transition-colors ${
                              difficulty === opt.val
                                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div>
                    <input
                      type="text"
                      value={userNotes}
                      onChange={e => setUserNotes(e.target.value)}
                      placeholder="Kratka bilješka (opcionalno, npr. odradio u pauzi)"
                      maxLength={240}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </>
            )
          )}
        </div>

        {/* Sticky Footer */}
        <div className="px-5 py-4 border-t border-slate-800 bg-slate-900/95">
          {step === 'configure' ? (
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300 transition-colors"
              >
                Odustani
              </button>
              <button
                type="button"
                onClick={handleStartSession}
                className="flex-1 sm:flex-initial px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors shadow-lg shadow-emerald-500/20"
              >
                <Zap className="w-4 h-4" />
                Pokreni mikro-sesiju ({selectedDuration} min)
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-400">
                  Odrađeno:{' '}
                  <strong className="text-white">
                    {completedCount}/{totalExercises}
                  </strong>
                  {skippedCount > 0 ? ` · Preskočeno: ${skippedCount}` : ''}
                </span>
                <span className="text-slate-300 font-semibold">
                  Status zapisa:{' '}
                  <span className="text-emerald-300">
                    {formatMicroCompletionStatusHr(previewCompleteStatus)}
                  </span>
                </span>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2">
                {!allCompleted && hasUnreachedExercises && (
                  <button
                    type="button"
                    onClick={() => handleFinish('interrupted')}
                    className="px-4 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <PauseCircle className="w-4 h-4" />
                    Prekini ranije (spremi odrađeno)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleFinish('complete')}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors shadow-lg shadow-emerald-500/20"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Završi i spremi mikro-sesiju
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
