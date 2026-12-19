import React, { useState, useEffect, useRef } from 'react';
import { X, Trophy, ShieldCheck, CheckCircle2, Clock, Flame, Dumbbell, Calendar } from 'lucide-react';
import { BenchmarkResult, UserProgression } from '../types/workout';
import { formatZagrebDateNice, getZagrebDateString } from '../utils/dateUtils';

interface BenchmarkModalProps {
  isOpen: boolean;
  onClose: () => void;
  progression: UserProgression;
  todayExerciseReps?: Record<string, number>;
  targetDateKey?: string;
  onSaveBenchmarkResult: (result: BenchmarkResult) => void;
}

export const BenchmarkModal: React.FC<BenchmarkModalProps> = ({
  isOpen,
  onClose,
  progression,
  todayExerciseReps,
  targetDateKey,
  onSaveBenchmarkResult,
}) => {
  const lastBenchmark = (progression.benchmarkHistory || []).slice(-1)[0];
  const [wallSitSec, setWallSitSec] = useState<number>(lastBenchmark?.wallSitSeconds || 45);
  const [plankSec, setPlankSec] = useState<number>(lastBenchmark?.plankSeconds || 40);
  const [maxPushups, setMaxPushups] = useState<number>(lastBenchmark?.maxPushups || 15);
  const [upperBackHoldSec, setUpperBackHoldSec] = useState<number>(
    lastBenchmark?.upperBackHoldSeconds || 40
  );
  const [notes, setNotes] = useState<string>('Forma čista, bez nelagode u leđima ili desnom kuku.');
  const wasOpenRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);

  const wallSitAuto = Boolean(todayExerciseReps?.bench_wall_sit && todayExerciseReps.bench_wall_sit > 0);
  const plankAuto = Boolean(todayExerciseReps?.bench_plank && todayExerciseReps.bench_plank > 0);
  const pushupsAuto = Boolean(todayExerciseReps?.bench_max_pushups && todayExerciseReps.bench_max_pushups > 0);
  const upperBackAuto = Boolean(
    todayExerciseReps?.bench_upper_back_hold && todayExerciseReps.bench_upper_back_hold > 0
  );
  const autoPulledCount = [wallSitAuto, plankAuto, pushupsAuto, upperBackAuto].filter(Boolean).length;

  // Auto-prefill from today's recorded benchmark exercises ONLY when modal opens (prevents overwriting edits)
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      isSubmittingRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    isSubmittingRef.current = false;

    if (todayExerciseReps?.bench_wall_sit && todayExerciseReps.bench_wall_sit > 0) {
      setWallSitSec(todayExerciseReps.bench_wall_sit);
    } else if (lastBenchmark?.wallSitSeconds) {
      setWallSitSec(lastBenchmark.wallSitSeconds);
    }

    if (todayExerciseReps?.bench_plank && todayExerciseReps.bench_plank > 0) {
      setPlankSec(todayExerciseReps.bench_plank);
    } else if (lastBenchmark?.plankSeconds) {
      setPlankSec(lastBenchmark.plankSeconds);
    }

    if (todayExerciseReps?.bench_max_pushups && todayExerciseReps.bench_max_pushups > 0) {
      setMaxPushups(todayExerciseReps.bench_max_pushups);
    } else if (lastBenchmark?.maxPushups) {
      setMaxPushups(lastBenchmark.maxPushups);
    }

    if (todayExerciseReps?.bench_upper_back_hold && todayExerciseReps.bench_upper_back_hold > 0) {
      setUpperBackHoldSec(todayExerciseReps.bench_upper_back_hold);
    } else if (lastBenchmark?.upperBackHoldSeconds) {
      setUpperBackHoldSec(lastBenchmark.upperBackHoldSeconds);
    }
  }, [isOpen, todayExerciseReps, lastBenchmark]);

  if (!isOpen) return null;

  const parseNonNegative = (raw: string): number => {
    if (raw === '') return 0;
    const n = parseInt(raw, 10);
    return Number.isNaN(n) ? 0 : Math.max(0, Math.min(9999, n));
  };

  const handleSave = () => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    const effectiveDateKey = targetDateKey || getZagrebDateString();
    const result: BenchmarkResult = {
      id: `bench_${Date.now()}`,
      dateKey: effectiveDateKey,
      wallSitSeconds: wallSitSec,
      plankSeconds: plankSec,
      maxPushups,
      upperBackHoldSeconds: upperBackHoldSec,
      notes,
    };

    onSaveBenchmarkResult(result);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md overflow-y-auto animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-6 md:p-8 shadow-2xl text-slate-100 my-8">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Trophy className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-bold tracking-tight text-white">
                  Mjesečni Benchmark Test
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  Zelena Zona
                </span>
              </div>
              <p className="text-xs text-slate-400">
                4 objektivna testa bez gornjeg limita (noge, trup, guranje, gornja leđa)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Target Date Indicator when logging retroactively from Calendar */}
        {targetDateKey && targetDateKey !== getZagrebDateString() && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 text-xs font-bold flex items-center gap-2">
            <Calendar className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Spremi Benchmark pod datum: {formatZagrebDateNice(targetDateKey)} ({targetDateKey})</span>
          </div>
        )}

        {/* Info Banner */}
        <div
          className={`rounded-2xl p-4 mb-6 text-xs leading-relaxed border ${
            autoPulledCount === 4
              ? 'bg-emerald-950/35 border-emerald-500/35 text-emerald-100'
              : 'bg-slate-950/60 border-slate-800 text-slate-300'
          }`}
        >
          {autoPulledCount === 4 ? (
            <span>
              <strong className="text-emerald-300">Sva 4 rezultata povučena automatski!</strong>{' '}
              Brojke iz tvojih odrađenih vježbi i štoperice su već upisane ispod — samo provjeri i stisni <strong>Spremi</strong> (+120 XP).
            </span>
          ) : autoPulledCount > 0 ? (
            <span>
              <strong className="text-amber-300">Automatski povučeno {autoPulledCount}/4 rezultata</strong>{' '}
              iz današnjih vježbi i štoperice. Provjeri ih i po potrebi dopuni preostale (+120 XP).
            </span>
          ) : (
            <span>
              Upiši svoje točne maksimalne čiste rezultate za ovaj mjesec (+120 XP) bez ikakvog gornjeg ograničenja.
            </span>
          )}
        </div>

        {lastBenchmark && (
          <div className="mb-5 p-3 rounded-xl bg-slate-800/40 border border-slate-700/60 text-xs text-slate-400 flex items-center justify-between gap-2 flex-wrap">
            <span>Prethodni rekord ({lastBenchmark.dateKey}):</span>
            <span className="font-mono text-slate-200">
              Wall Sit: {lastBenchmark.wallSitSeconds}s · Plank: {lastBenchmark.plankSeconds}s
              {lastBenchmark.maxPushups !== undefined ? ` · Sklekovi: ${lastBenchmark.maxPushups}` : ''}
              {lastBenchmark.upperBackHoldSeconds !== undefined ? ` · W-Hold: ${lastBenchmark.upperBackHoldSeconds}s` : ''}
            </span>
          </div>
        )}

        {/* 4 Disciplines (exact numeric input + quick slider) */}
        <div className="space-y-5">
          {/* 1. Wall Sit */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5 flex-wrap">
                <Clock className="w-4 h-4 text-amber-400 shrink-0" />
                <span>1. Wall Sit (Zidni čučanj 90°)</span>
                {wallSitAuto && (
                  <span className="text-[10px] font-bold text-emerald-400">✓ iz štoperice</span>
                )}
              </label>
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={9999}
                  value={wallSitSec === 0 ? '' : wallSitSec}
                  onChange={e => setWallSitSec(parseNonNegative(e.target.value))}
                  className="w-20 px-2 py-1 rounded-lg bg-slate-950 border border-amber-500/40 focus:border-amber-400 outline-none text-right font-mono text-sm font-bold text-amber-400"
                />
                <span className="text-xs font-mono text-slate-400">s</span>
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(240, wallSitSec)}
              step={1}
              value={wallSitSec}
              onChange={e => setWallSitSec(Number(e.target.value))}
              className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-amber-400"
            />
          </div>

          {/* 2. Plank */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5 flex-wrap">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>2. Plank na podlakticama</span>
                {plankAuto && (
                  <span className="text-[10px] font-bold text-emerald-400">✓ iz štoperice</span>
                )}
              </label>
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={9999}
                  value={plankSec === 0 ? '' : plankSec}
                  onChange={e => setPlankSec(parseNonNegative(e.target.value))}
                  className="w-20 px-2 py-1 rounded-lg bg-slate-950 border border-emerald-500/40 focus:border-emerald-400 outline-none text-right font-mono text-sm font-bold text-emerald-400"
                />
                <span className="text-xs font-mono text-slate-400">s</span>
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(240, plankSec)}
              step={1}
              value={plankSec}
              onChange={e => setPlankSec(Number(e.target.value))}
              className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-emerald-400"
            />
          </div>

          {/* 3. Max Clean Pushups */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5 flex-wrap">
                <Flame className="w-4 h-4 text-rose-400 shrink-0" />
                <span>3. Maksimalni čisti sklekovi (u 1 seriji)</span>
                {pushupsAuto && (
                  <span className="text-[10px] font-bold text-emerald-400">✓ iz vježbe</span>
                )}
              </label>
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={9999}
                  value={maxPushups === 0 ? '' : maxPushups}
                  onChange={e => setMaxPushups(parseNonNegative(e.target.value))}
                  className="w-20 px-2 py-1 rounded-lg bg-slate-950 border border-rose-500/40 focus:border-rose-400 outline-none text-right font-mono text-sm font-bold text-rose-400"
                />
                <span className="text-xs font-mono text-slate-400">pon.</span>
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(100, maxPushups)}
              step={1}
              value={maxPushups}
              onChange={e => setMaxPushups(Number(e.target.value))}
              className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-rose-400"
            />
          </div>

          {/* 4. Prone W-Hold Upper Back */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5 flex-wrap">
                <Dumbbell className="w-4 h-4 text-indigo-400 shrink-0" />
                <span>4. Prone W-Hold (gornja leđa na podu)</span>
                {upperBackAuto && (
                  <span className="text-[10px] font-bold text-emerald-400">✓ iz štoperice</span>
                )}
              </label>
              <div className="flex items-center gap-1 shrink-0">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={9999}
                  value={upperBackHoldSec === 0 ? '' : upperBackHoldSec}
                  onChange={e => setUpperBackHoldSec(parseNonNegative(e.target.value))}
                  className="w-20 px-2 py-1 rounded-lg bg-slate-950 border border-indigo-500/40 focus:border-indigo-400 outline-none text-right font-mono text-sm font-bold text-indigo-400"
                />
                <span className="text-xs font-mono text-slate-400">s</span>
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(180, upperBackHoldSec)}
              step={1}
              value={upperBackHoldSec}
              onChange={e => setUpperBackHoldSec(Number(e.target.value))}
              className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-400"
            />
          </div>

          {/* Notes */}
          <div>
            <label className="text-xs font-semibold text-slate-200 block mb-1">
              Napomena uz mjerenje:
            </label>
            <input
              type="text"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-amber-500"
              placeholder="Npr. Sklekovi i plank bez pada forme, gornja leđa super..."
            />
          </div>
        </div>

        {/* Actions */}
        <div className="mt-6 flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-slate-800 hover:bg-slate-800 text-xs font-semibold text-slate-300 transition-colors cursor-pointer"
          >
            Natrag na štopericu
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-5 py-2.5 rounded-xl text-xs font-bold bg-amber-400 hover:bg-amber-300 text-slate-950 flex items-center gap-2 transition-all shadow-lg shadow-amber-500/10 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            Spremi Benchmark & Završi Dan (+120 XP)
          </button>
        </div>
      </div>
    </div>
  );
};
