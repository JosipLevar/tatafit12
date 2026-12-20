import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import {
  InclineHeightPreset,
  PushupRegressionCalibration,
} from '../types/workout';
import {
  BenchmarkScaling,
  formatInclineCalibrationSurfaceHr,
  INCLINE_HEIGHT_PRESET_LABELS_HR,
  INCLINE_HEIGHT_PRESETS,
  validatePushupRegressionCalibration,
} from '../utils/benchmarkProgression';

export interface PushupCalibrationCardProps {
  scaling: BenchmarkScaling;
  todayDateKey: string;
  onSaveCalibration: (calibration: PushupRegressionCalibration) => void;
  /** Optional default expanded state for the calibration form. */
  defaultExpanded?: boolean;
}

/**
 * Explicit 3-state pain confirmation model for incline push-up calibration:
 * - `null`: unanswered (MUST NOT allow saving or imply pain-free)
 * - `false`: explicitly confirmed pain-free during execution (ONLY state allowed to save)
 * - `true`: reported pain during execution (MUST block saving)
 */
export type CalibrationPainSelection = null | false | true;

/**
 * Resolves the initial 3-state pain selection.
 * ALWAYS returns `null` (unanswered) on every form open/re-open/reset,
 * even when an active calibration previously had `hadExercisePain: false`.
 * Previous pain-free state MUST NEVER be carried over as current pain status.
 */
export function resolveInitialCalibrationPainSelection(
  _activeCalibration: PushupRegressionCalibration | null
): CalibrationPainSelection {
  return null;
}

/**
 * Pure guard: only explicit `false` (confirmed pain-free) is eligible for saving.
 */
export function canSubmitCalibrationPainSelection(selection: CalibrationPainSelection): boolean {
  return selection === false;
}

/**
 * Pure state transition helper for opening/closing/resetting the calibration form.
 * Guarantees that every open/re-open starts with painSelection = null.
 */
export function getCalibrationPainSelectionOnFormToggle(
  _nextExpanded: boolean,
  _activeCalibration: PushupRegressionCalibration | null
): CalibrationPainSelection {
  return resolveInitialCalibrationPainSelection(_activeCalibration);
}

const CALIBRATION_RIR_OPTIONS = [0, 1, 2, 3, 4, 5, 6] as const;

const QUALITY_OPTIONS: Array<{
  value: 'clean' | 'solid' | 'compromised';
  labelHr: string;
}> = [
  { value: 'clean', labelHr: 'Čista tehnika' },
  { value: 'solid', labelHr: 'Solidna tehnika' },
  { value: 'compromised', labelHr: 'Kompromitirana' },
];

export const PushupCalibrationCard: React.FC<PushupCalibrationCardProps> = ({
  scaling,
  todayDateKey,
  onSaveCalibration,
  defaultExpanded,
}) => {
  const status = scaling.pushupRegressionStatus;
  const activeCal = scaling.activePushupCalibration;
  const staleCal = scaling.stalePushupCalibration;
  const legacyCal = scaling.legacyUnconfirmedPushupCalibration;
  const seedCal = activeCal || staleCal || legacyCal;

  const isFormInitiallyOpen =
    defaultExpanded !== undefined ? defaultExpanded : status !== 'calibrated';

  const [isExpanded, setIsExpanded] = useState<boolean>(isFormInitiallyOpen);
  const [heightPreset, setHeightPreset] = useState<InclineHeightPreset>(
    seedCal?.heightPreset ?? 'counter_table'
  );
  const [heightCmText, setHeightCmText] = useState<string>(
    seedCal?.heightCm !== undefined ? String(seedCal.heightCm) : ''
  );
  const [surfaceLabel, setSurfaceLabel] = useState<string>(seedCal?.surfaceLabel ?? '');
  const [repsText, setRepsText] = useState<string>(
    activeCal ? String(activeCal.calibratedWorkingReps) : ''
  );
  const [rir, setRir] = useState<number | null>(activeCal ? activeCal.calibratedRir : null);
  const [executionQuality, setExecutionQuality] = useState<'clean' | 'solid' | 'compromised'>(
    activeCal ? activeCal.executionQuality : 'clean'
  );
  const [painSelection, setPainSelection] = useState<CalibrationPainSelection>(() =>
    resolveInitialCalibrationPainSelection(activeCal)
  );
  const [errorHr, setErrorHr] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);

  useEffect(() => {
    setIsExpanded(defaultExpanded !== undefined ? defaultExpanded : status !== 'calibrated');
    setPainSelection(resolveInitialCalibrationPainSelection(activeCal));
    setErrorHr(null);
  }, [
    status,
    activeCal,
    defaultExpanded,
    scaling.pushupsSource.sourceDateKey,
    scaling.pushupsSource.rawValue,
  ]);

  if (scaling.pushupSubZone !== 'low_incline') {
    return null;
  }

  const benchmarkDateKey = scaling.pushupsSource.sourceDateKey || todayDateKey;
  const benchmarkMaxPushups = scaling.pushupsSource.rawValue ?? scaling.effectiveMaxPushups;
  const canSubmitWithPain = canSubmitCalibrationPainSelection(painSelection);

  const handleToggleExpanded = () => {
    setIsExpanded(prev => {
      const next = !prev;
      setPainSelection(getCalibrationPainSelectionOnFormToggle(next, activeCal));
      setErrorHr(null);
      if (next) {
        setSavedNotice(false);
      }
      return next;
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorHr(null);
    setSavedNotice(false);

    if (!canSubmitCalibrationPainSelection(painSelection)) {
      setErrorHr(
        painSelection === true
          ? 'Prijavljena je bol tijekom izvođenja. Ne spremaj ovu visinu kao radnu — podigni površinu ili prekini izvođenje.'
          : 'Potvrdi je li tijekom kalibracije bilo boli prije spremanja.'
      );
      return;
    }

    const parsedReps = repsText.trim() === '' ? Number.NaN : Number.parseInt(repsText.trim(), 10);
    const parsedHeightCm =
      heightCmText.trim() === '' ? undefined : Number.parseInt(heightCmText.trim(), 10);

    const validation = validatePushupRegressionCalibration({
      variant: 'incline_pushup',
      heightPreset,
      ...(parsedHeightCm !== undefined ? { heightCm: parsedHeightCm } : {}),
      ...(surfaceLabel.trim() ? { surfaceLabel: surfaceLabel.trim() } : {}),
      calibratedWorkingReps: parsedReps,
      calibratedRir: rir ?? Number.NaN,
      executionQuality,
      hadExercisePain: painSelection,
      calibratedAt: todayDateKey,
      benchmarkDateKey,
      benchmarkMaxPushups,
    });

    if (!validation.valid || !validation.calibration) {
      setErrorHr(validation.errorHr || 'Kalibracija nije valjana.');
      return;
    }

    onSaveCalibration(validation.calibration);
    setSavedNotice(true);
    setPainSelection(resolveInitialCalibrationPainSelection(null));
    setIsExpanded(false);
  };

  return (
    <div
      data-testid="pushup-calibration-card"
      data-calibration-status={status}
      className={`rounded-2xl border p-4 space-y-3 ${
        status === 'calibrated'
          ? 'bg-emerald-950/20 border-emerald-500/35'
          : 'bg-amber-950/25 border-amber-500/40'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {status === 'calibrated' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <SlidersHorizontal className="w-4 h-4 text-amber-400 shrink-0" />
            )}
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-white">
              {status === 'calibrated'
                ? 'Kalibrirana povišena varijanta (Zona 1–4)'
                : status === 'reconfirmation_needed'
                  ? 'Potrebna ponovna potvrda povišenja (Zona 1–4)'
                  : 'Individualna kalibracija povišenih sklekova (Zona 1–4)'}
            </h4>
          </div>

          {status === 'calibrated' && activeCal ? (
            <p className="text-xs text-emerald-200/90 leading-relaxed">
              Aktivna površina:{' '}
              <strong className="text-white">{formatInclineCalibrationSurfaceHr(activeCal)}</strong> ·{' '}
              <span className="font-mono font-bold">
                {activeCal.calibratedWorkingReps} pon. @ {activeCal.calibratedRir} RIR
              </span>{' '}
              ({activeCal.executionQuality === 'clean' ? 'čista' : 'solidna'} tehnika · bez boli ·{' '}
              {activeCal.calibratedAt}).
            </p>
          ) : (
            <p className="text-xs text-amber-200/90 leading-relaxed">
              {status === 'reconfirmation_needed' && scaling.pushupReconfirmationReasonHr
                ? scaling.pushupReconfirmationReasonHr
                : 'Privremeno stanje prije kalibracije: pronađi stabilnu povišenu površinu na kojoj možeš izvesti 8–12 tehnički čistih ponavljanja uz 2–3 RIR bez boli. Standardni sklek na podu ostaje jedina benchmark mjera.'}
            </p>
          )}

          {status === 'reconfirmation_needed' && (staleCal || legacyCal) && (
            <p className="text-[11px] text-slate-400">
              Prethodna površina ({(staleCal || legacyCal)!.calibratedAt}):{' '}
              <span className="text-slate-300 font-semibold">
                {formatInclineCalibrationSurfaceHr((staleCal || legacyCal)!)} (
                {(staleCal || legacyCal)!.calibratedWorkingReps} pon. @{' '}
                {(staleCal || legacyCal)!.calibratedRir} RIR)
              </span>
            </p>
          )}
        </div>

        <button
          type="button"
          data-testid="pushup-calibration-toggle-btn"
          onClick={handleToggleExpanded}
          className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-slate-500 text-[11px] font-bold text-slate-200 inline-flex items-center gap-1 shrink-0 cursor-pointer"
        >
          <span>{isExpanded ? 'Sakrij' : status === 'calibrated' ? 'Promijeni' : 'Kalibriraj'}</span>
          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {savedNotice && (
        <div className="text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-500/35 rounded-xl px-3 py-2 font-semibold">
          Kalibracija spremljena! Radne serije i Dnevni izazov sada prate tvoju potvrđenu povišenu varijantu.
        </div>
      )}

      {isExpanded && (
        <form onSubmit={handleSubmit} className="space-y-3 pt-2 border-t border-slate-800/80">
          {/* Height preset */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
              1. Odaberi povišenu površinu
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {INCLINE_HEIGHT_PRESETS.map(preset => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setHeightPreset(preset)}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold text-left border transition-colors cursor-pointer ${
                    heightPreset === preset
                      ? 'bg-emerald-500/20 border-emerald-400/60 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {INCLINE_HEIGHT_PRESET_LABELS_HR[preset]}
                </button>
              ))}
            </div>
          </div>

          {/* Optional cm + custom surface label */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">
                Visina u cm (opcionalno, 10–180 cm)
              </label>
              <input
                type="number"
                inputMode="numeric"
                min={10}
                max={180}
                placeholder="npr. 85"
                value={heightCmText}
                onChange={e => setHeightCmText(e.target.value.replace(/[^\d]/g, ''))}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-emerald-400 outline-none text-xs text-white font-mono"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">
                Naziv površine {heightPreset === 'custom' ? '(obavezno)' : '(opcionalno)'}
              </label>
              <input
                type="text"
                maxLength={60}
                placeholder="npr. Kuhinjski otok / stabilni stol"
                value={surfaceLabel}
                onChange={e => setSurfaceLabel(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-emerald-400 outline-none text-xs text-white"
              />
            </div>
          </div>

          {/* Reps + RIR */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">
                2. Broj čistih ponavljanja (cilj 8–12)
              </label>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={30}
                placeholder="8–12"
                value={repsText}
                onChange={e => setRepsText(e.target.value.replace(/[^\d]/g, ''))}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-emerald-400 outline-none text-xs text-white font-mono font-bold"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">
                3. Rezerva ponavljanja – RIR (cilj 2–3)
              </label>
              <div className="flex flex-wrap gap-1">
                {CALIBRATION_RIR_OPTIONS.map(val => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setRir(val)}
                    className={`w-8 h-8 rounded-lg text-xs font-mono font-bold border cursor-pointer ${
                      rir === val
                        ? 'bg-emerald-500/25 border-emerald-400 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {val}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Execution Quality */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
              4. Kvaliteta izvedbe (obavezna provjera)
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {QUALITY_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setExecutionQuality(opt.value)}
                  className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border cursor-pointer transition-colors ${
                    executionQuality === opt.value
                      ? opt.value === 'compromised'
                        ? 'bg-rose-500/25 border-rose-400 text-rose-100'
                        : 'bg-emerald-500/20 border-emerald-400 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.labelHr}
                </button>
              ))}
            </div>
          </div>

          {/* Explicit 3-state pain confirmation (null = unanswered, false = pain-free, true = had pain) */}
          <div
            className="space-y-1.5"
            data-testid="calibration-pain-confirmation"
            data-pain-state={
              painSelection === null ? 'unanswered' : painSelection === false ? 'pain_free' : 'had_pain'
            }
          >
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
              5. Potvrda boli tijekom kalibracije (obavezan odabir)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="calibration-pain-free-btn"
                aria-pressed={painSelection === false}
                onClick={() => {
                  setPainSelection(false);
                  setErrorHr(null);
                }}
                className={`px-3 py-2 rounded-xl text-xs font-bold border text-left transition-colors cursor-pointer ${
                  painSelection === false
                    ? 'bg-emerald-500/20 border-emerald-400 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                Bez boli tijekom izvođenja
              </button>
              <button
                type="button"
                data-testid="calibration-had-pain-btn"
                aria-pressed={painSelection === true}
                onClick={() => {
                  setPainSelection(true);
                  setErrorHr(null);
                }}
                className={`px-3 py-2 rounded-xl text-xs font-bold border text-left transition-colors cursor-pointer ${
                  painSelection === true
                    ? 'bg-rose-500/25 border-rose-400 text-rose-100'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                Osjetio sam bol tijekom izvođenja
              </button>
            </div>
            {painSelection === null && (
              <p
                data-testid="calibration-pain-unanswered-hint"
                className="text-[11px] text-amber-300/90"
              >
                Odaberi jednu opciju iznad — spremanje zahtijeva eksplicitnu potvrdu da nije bilo boli.
              </p>
            )}
            {painSelection === true && (
              <p
                data-testid="calibration-pain-reported-warning"
                className="text-[11px] text-rose-300 font-medium"
              >
                Prijavljena je bol tijekom izvođenja — ova visina se ne može spremiti kao valjana kalibracija. Podigni površinu ili prekini izvođenje.
              </p>
            )}
          </div>

          {errorHr && (
            <div
              data-testid="pushup-calibration-error"
              className="flex items-start gap-2 text-xs text-rose-200 bg-rose-950/40 border border-rose-500/40 rounded-xl px-3 py-2.5 leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorHr}</span>
            </div>
          )}

          <button
            type="submit"
            data-testid="pushup-calibration-save-btn"
            disabled={!canSubmitWithPain}
            aria-disabled={!canSubmitWithPain}
            className={`w-full py-2.5 rounded-xl font-extrabold text-xs transition-colors ${
              canSubmitWithPain
                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 cursor-pointer'
                : 'bg-slate-800 text-slate-400 border border-slate-700 cursor-not-allowed'
            }`}
          >
            Potvrdi i spremi kalibraciju povišenih sklekova
          </button>
        </form>
      )}
    </div>
  );
};

