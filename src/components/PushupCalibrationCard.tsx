import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  PlusCircle,
  SlidersHorizontal,
} from 'lucide-react';
import {
  InclineHeightPreset,
  PushupRegressionCalibration,
} from '../types/workout';
import {
  BenchmarkScaling,
  formatInclineCalibrationSurfaceHr,
  INCLINE_HEIGHT_PRESET_LABELS_HR,
  INCLINE_HEIGHT_PRESETS,
  LegacyUnconfirmedPushupCalibration,
  PushupCalibrationValidationResult,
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
 * Explicit separation between creating a NEW calibration and EDITING an existing active calibration.
 */
export type CalibrationFormMode = 'new' | 'edit';

export type CalibrationQualitySelection = 'clean' | 'solid' | 'compromised' | null;

export interface PushupCalibrationFormDraft {
  mode: CalibrationFormMode;
  heightPreset: InclineHeightPreset;
  heightCmText: string;
  surfaceLabel: string;
  repsText: string;
  rir: number | null;
  executionQuality: CalibrationQualitySelection;
  painSelection: CalibrationPainSelection;
  /**
   * Required ONLY in `edit` mode while prefilled measurements remain intact.
   * User MUST explicitly confirm that they accept the prefilled reps/RIR/quality before saving.
   */
  acceptedPrefilledMeasurements: boolean;
  /**
   * True when the user changed height/surface during `edit` mode, invalidating prior
   * prefilled measurements and requiring fresh reps, RIR, execution quality, and pain confirmation.
   */
  prefillInvalidatedBySurfaceChange: boolean;
}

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

/**
 * Pure initializer that strictly separates:
 * - `mode: 'new'` (or when no active calibration exists):
 *   - `repsText = ''` (blank)
 *   - `rir = null` (unselected)
 *   - `executionQuality = null` (unselected)
 *   - `painSelection = null` (unanswered)
 *   - Height preset / cm / surface label MAY prefill from a previous calibration for convenience.
 * - `mode: 'edit'` (ONLY when an active confirmed calibration exists):
 *   - Prefills existing surface, reps, RIR, and execution quality for inspection.
 *   - `painSelection = null` (ALWAYS unanswered — pain-free status is NEVER inherited).
 *   - `acceptedPrefilledMeasurements = false` (saving blocked until user explicitly confirms).
 */
export function createInitialCalibrationDraft(
  requestedMode: CalibrationFormMode,
  activeCalibration: PushupRegressionCalibration | null,
  fallbackSeed?: PushupRegressionCalibration | LegacyUnconfirmedPushupCalibration | null
): PushupCalibrationFormDraft {
  const effectiveMode: CalibrationFormMode =
    requestedMode === 'edit' && activeCalibration ? 'edit' : 'new';
  const surfaceSeed = activeCalibration || fallbackSeed || null;

  if (effectiveMode === 'edit' && activeCalibration) {
    return {
      mode: 'edit',
      heightPreset: activeCalibration.heightPreset,
      heightCmText:
        activeCalibration.heightCm !== undefined ? String(activeCalibration.heightCm) : '',
      surfaceLabel: activeCalibration.surfaceLabel ?? '',
      repsText: String(activeCalibration.calibratedWorkingReps),
      rir: activeCalibration.calibratedRir,
      executionQuality: activeCalibration.executionQuality,
      painSelection: resolveInitialCalibrationPainSelection(activeCalibration),
      acceptedPrefilledMeasurements: false,
      prefillInvalidatedBySurfaceChange: false,
    };
  }

  return {
    mode: 'new',
    heightPreset: surfaceSeed?.heightPreset ?? 'counter_table',
    heightCmText: surfaceSeed?.heightCm !== undefined ? String(surfaceSeed.heightCm) : '',
    surfaceLabel: surfaceSeed?.surfaceLabel ?? '',
    repsText: '',
    rir: null,
    executionQuality: null,
    painSelection: resolveInitialCalibrationPainSelection(activeCalibration),
    acceptedPrefilledMeasurements: false,
    prefillInvalidatedBySurfaceChange: false,
  };
}

/**
 * Pure handler for height preset, height cm, or surface label changes.
 * In `edit` mode, changing the surface/height invalidates previously prefilled measurements
 * (clears reps, RIR, execution quality, pain confirmation, and prefill-acceptance) because
 * capacity measured at one height/surface cannot silently carry over to another.
 */
export function applyCalibrationSurfaceChange(
  draft: PushupCalibrationFormDraft,
  patch: Partial<Pick<PushupCalibrationFormDraft, 'heightPreset' | 'heightCmText' | 'surfaceLabel'>>
): PushupCalibrationFormDraft {
  const nextHeightPreset = patch.heightPreset ?? draft.heightPreset;
  const nextHeightCmText = patch.heightCmText ?? draft.heightCmText;
  const nextSurfaceLabel = patch.surfaceLabel ?? draft.surfaceLabel;

  const didSurfaceChange =
    nextHeightPreset !== draft.heightPreset ||
    nextHeightCmText !== draft.heightCmText ||
    nextSurfaceLabel !== draft.surfaceLabel;

  if (!didSurfaceChange) {
    return draft;
  }

  if (draft.mode === 'edit') {
    return {
      ...draft,
      heightPreset: nextHeightPreset,
      heightCmText: nextHeightCmText,
      surfaceLabel: nextSurfaceLabel,
      repsText: '',
      rir: null,
      executionQuality: null,
      painSelection: null,
      acceptedPrefilledMeasurements: false,
      prefillInvalidatedBySurfaceChange: true,
    };
  }

  return {
    ...draft,
    heightPreset: nextHeightPreset,
    heightCmText: nextHeightCmText,
    surfaceLabel: nextSurfaceLabel,
    painSelection: null,
  };
}

/**
 * Pure guard determining whether the calibration submit button may be enabled.
 */
export function canSubmitCalibrationDraft(draft: PushupCalibrationFormDraft): boolean {
  if (!canSubmitCalibrationPainSelection(draft.painSelection)) return false;
  if (draft.repsText.trim() === '') return false;
  if (draft.rir === null) return false;
  if (draft.executionQuality === null) return false;
  if (
    draft.mode === 'edit' &&
    !draft.prefillInvalidatedBySurfaceChange &&
    !draft.acceptedPrefilledMeasurements
  ) {
    return false;
  }
  return true;
}

/**
 * Pure end-to-end form submission validator enforcing all Benchmark 2.0 calibration rules.
 */
export function evaluateCalibrationFormSubmission(params: {
  draft: PushupCalibrationFormDraft;
  todayDateKey: string;
  benchmarkDateKey: string;
  benchmarkMaxPushups: number;
}): PushupCalibrationValidationResult {
  const { draft, todayDateKey, benchmarkDateKey, benchmarkMaxPushups } = params;

  if (
    draft.mode === 'edit' &&
    !draft.prefillInvalidatedBySurfaceChange &&
    !draft.acceptedPrefilledMeasurements
  ) {
    return {
      valid: false,
      errorHr:
        'Prije spremanja uređene kalibracije eksplicitno potvrdi da prihvaćaš prethodno ispunjena mjerenja (ponavljanja, RIR i tehniku).',
    };
  }

  if (draft.repsText.trim() === '') {
    return {
      valid: false,
      errorHr: 'Upiši broj tehnički čistih ponavljanja (cilj 8–12) prije spremanja.',
    };
  }

  if (draft.rir === null) {
    return {
      valid: false,
      errorHr: 'Odaberi RIR rezervu ponavljanja (cilj 2–3 RIR) prije spremanja.',
    };
  }

  if (draft.executionQuality === null) {
    return {
      valid: false,
      errorHr: 'Odaberi kvalitetu izvedbe (čista / solidna / kompromitirana) prije spremanja.',
    };
  }

  if (!canSubmitCalibrationPainSelection(draft.painSelection)) {
    return {
      valid: false,
      errorHr:
        draft.painSelection === true
          ? 'Prijavljena je bol tijekom izvođenja. Ne spremaj ovu visinu kao radnu — podigni površinu ili prekini izvođenje.'
          : 'Potvrdi je li tijekom kalibracije bilo boli prije spremanja.',
    };
  }

  const parsedReps = Number.parseInt(draft.repsText.trim(), 10);
  const parsedHeightCm =
    draft.heightCmText.trim() === '' ? undefined : Number.parseInt(draft.heightCmText.trim(), 10);

  return validatePushupRegressionCalibration({
    variant: 'incline_pushup',
    heightPreset: draft.heightPreset,
    ...(parsedHeightCm !== undefined ? { heightCm: parsedHeightCm } : {}),
    ...(draft.surfaceLabel.trim() ? { surfaceLabel: draft.surfaceLabel.trim() } : {}),
    calibratedWorkingReps: parsedReps,
    calibratedRir: draft.rir,
    executionQuality: draft.executionQuality,
    hadExercisePain: draft.painSelection,
    calibratedAt: todayDateKey,
    benchmarkDateKey,
    benchmarkMaxPushups,
  });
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
  const fallbackSeed = staleCal || legacyCal;

  const isFormInitiallyOpen =
    defaultExpanded !== undefined ? defaultExpanded : status !== 'calibrated';

  const [isExpanded, setIsExpanded] = useState<boolean>(isFormInitiallyOpen);
  const [draft, setDraft] = useState<PushupCalibrationFormDraft>(() =>
    createInitialCalibrationDraft('new', activeCal, fallbackSeed)
  );
  const [errorHr, setErrorHr] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);

  useEffect(() => {
    setIsExpanded(defaultExpanded !== undefined ? defaultExpanded : status !== 'calibrated');
    setDraft(createInitialCalibrationDraft('new', activeCal, fallbackSeed));
    setErrorHr(null);
  }, [
    status,
    activeCal,
    fallbackSeed,
    defaultExpanded,
    scaling.pushupsSource.sourceDateKey,
    scaling.pushupsSource.rawValue,
  ]);

  if (scaling.pushupSubZone !== 'low_incline') {
    return null;
  }

  const benchmarkDateKey = scaling.pushupsSource.sourceDateKey || todayDateKey;
  const benchmarkMaxPushups = scaling.pushupsSource.rawValue ?? scaling.effectiveMaxPushups;
  const canSubmit = canSubmitCalibrationDraft(draft);

  const openFormInMode = (mode: CalibrationFormMode) => {
    setDraft(createInitialCalibrationDraft(mode, activeCal, fallbackSeed));
    setErrorHr(null);
    setSavedNotice(false);
    setIsExpanded(true);
  };

  const closeForm = () => {
    setIsExpanded(false);
    setDraft(createInitialCalibrationDraft('new', activeCal, fallbackSeed));
    setErrorHr(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorHr(null);
    setSavedNotice(false);

    const validation = evaluateCalibrationFormSubmission({
      draft,
      todayDateKey,
      benchmarkDateKey,
      benchmarkMaxPushups,
    });

    if (!validation.valid || !validation.calibration) {
      setErrorHr(validation.errorHr || 'Kalibracija nije valjana.');
      return;
    }

    onSaveCalibration(validation.calibration);
    setSavedNotice(true);
    setDraft(createInitialCalibrationDraft('new', validation.calibration, fallbackSeed));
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
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1 min-w-0 flex-1">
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

        {/* Distinct action controls: New calibration vs Edit existing calibration */}
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          {isExpanded ? (
            <button
              type="button"
              data-testid="pushup-calibration-close-btn"
              onClick={closeForm}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-slate-500 text-[11px] font-bold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Sakrij</span>
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
          ) : status === 'calibrated' && activeCal ? (
            <>
              <button
                type="button"
                data-testid="pushup-calibration-new-btn"
                onClick={() => openFormInMode('new')}
                className="px-2.5 py-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/50 hover:bg-emerald-500/30 text-[11px] font-bold text-emerald-100 inline-flex items-center gap-1 cursor-pointer"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                <span>Nova kalibracija</span>
              </button>
              <button
                type="button"
                data-testid="pushup-calibration-edit-btn"
                onClick={() => openFormInMode('edit')}
                className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-slate-500 text-[11px] font-bold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Uredi postojeću</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="pushup-calibration-new-btn"
              onClick={() => openFormInMode('new')}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-slate-500 text-[11px] font-bold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Nova kalibracija</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {savedNotice && (
        <div className="text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-500/35 rounded-xl px-3 py-2 font-semibold">
          Kalibracija spremljena! Radne serije i Dnevni izazov sada prate tvoju potvrđenu povišenu varijantu.
        </div>
      )}

      {isExpanded && (
        <form onSubmit={handleSubmit} className="space-y-3 pt-2 border-t border-slate-800/80">
          {/* Unambiguous mode banner + mode switcher when an active calibration exists */}
          <div
            data-testid="calibration-mode-banner"
            data-calibration-mode={draft.mode}
            className={`rounded-xl border px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              draft.mode === 'edit'
                ? 'bg-sky-950/35 border-sky-500/40 text-sky-100'
                : 'bg-emerald-950/30 border-emerald-500/35 text-emerald-100'
            }`}
          >
            <div className="space-y-0.5">
              <p className="text-xs font-extrabold uppercase tracking-wider">
                {draft.mode === 'edit'
                  ? 'Uređivanje postojeće kalibracije'
                  : 'Nova kalibracija povišenih sklekova'}
              </p>
              <p className="text-[11px] text-slate-300 leading-snug">
                {draft.mode === 'edit'
                  ? 'Prikazane su postojeće vrijednosti. Prije spremanja potvrdi mjerenja i svježi status boli. Promjena visine ili površine briše stara mjerenja.'
                  : 'Sva mjerenja (ponavljanja, RIR, kvaliteta i bol) počinju prazna i moraš ih svježe odabrati.'}
              </p>
            </div>
            {status === 'calibrated' && activeCal && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  data-testid="calibration-switch-new-btn"
                  onClick={() => openFormInMode('new')}
                  className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                    draft.mode === 'new'
                      ? 'bg-emerald-500/25 border-emerald-400 text-white'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                >
                  Nova
                </button>
                <button
                  type="button"
                  data-testid="calibration-switch-edit-btn"
                  onClick={() => openFormInMode('edit')}
                  className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                    draft.mode === 'edit'
                      ? 'bg-sky-500/25 border-sky-400 text-white'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                >
                  Uredi postojeću
                </button>
              </div>
            )}
          </div>

          {draft.mode === 'edit' && draft.prefillInvalidatedBySurfaceChange && (
            <div
              data-testid="calibration-surface-changed-notice"
              className="text-[11px] text-amber-200 bg-amber-950/35 border border-amber-500/40 rounded-xl px-3 py-2"
            >
              Promijenio si visinu ili površinu — prethodna mjerenja (ponavljanja, RIR, tehnika i bol) su poništena i moraš unijeti nova za ovu površinu.
            </div>
          )}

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
                  onClick={() => {
                    setDraft(prev => applyCalibrationSurfaceChange(prev, { heightPreset: preset }));
                    setErrorHr(null);
                  }}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold text-left border transition-colors cursor-pointer ${
                    draft.heightPreset === preset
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
                value={draft.heightCmText}
                onChange={e => {
                  const cleaned = e.target.value.replace(/[^\d]/g, '');
                  setDraft(prev => applyCalibrationSurfaceChange(prev, { heightCmText: cleaned }));
                  setErrorHr(null);
                }}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-emerald-400 outline-none text-xs text-white font-mono"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">
                Naziv površine {draft.heightPreset === 'custom' ? '(obavezno)' : '(opcionalno)'}
              </label>
              <input
                type="text"
                maxLength={60}
                placeholder="npr. Kuhinjski otok / stabilni stol"
                value={draft.surfaceLabel}
                onChange={e => {
                  setDraft(prev =>
                    applyCalibrationSurfaceChange(prev, { surfaceLabel: e.target.value })
                  );
                  setErrorHr(null);
                }}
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
                value={draft.repsText}
                onChange={e => {
                  const cleaned = e.target.value.replace(/[^\d]/g, '');
                  setDraft(prev => ({ ...prev, repsText: cleaned }));
                  setErrorHr(null);
                }}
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
                    aria-pressed={draft.rir === val}
                    onClick={() => {
                      setDraft(prev => ({ ...prev, rir: val }));
                      setErrorHr(null);
                    }}
                    className={`w-8 h-8 rounded-lg text-xs font-mono font-bold border cursor-pointer ${
                      draft.rir === val
                        ? 'bg-emerald-500/25 border-emerald-400 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {val}
                  </button>
                ))}
              </div>
              {draft.rir === null && (
                <p className="text-[10px] text-amber-300/90 mt-1">
                  Odaberi RIR vrijednost iznad.
                </p>
              )}
            </div>
          </div>

          {/* Execution Quality */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
              4. Kvaliteta izvedbe (obavezan odabir)
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {QUALITY_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={draft.executionQuality === opt.value}
                  onClick={() => {
                    setDraft(prev => ({ ...prev, executionQuality: opt.value }));
                    setErrorHr(null);
                  }}
                  className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border cursor-pointer transition-colors ${
                    draft.executionQuality === opt.value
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
            {draft.executionQuality === null && (
              <p className="text-[10px] text-amber-300/90">
                Odaberi kvalitetu izvedbe prije spremanja.
              </p>
            )}
          </div>

          {/* Explicit confirmation of prefilled measurements required in Edit mode */}
          {draft.mode === 'edit' && !draft.prefillInvalidatedBySurfaceChange && (
            <label
              data-testid="calibration-edit-confirm-box"
              className="flex items-start gap-2.5 p-3 rounded-xl bg-sky-950/30 border border-sky-500/40 cursor-pointer"
            >
              <input
                type="checkbox"
                data-testid="calibration-edit-confirm-checkbox"
                checked={draft.acceptedPrefilledMeasurements}
                onChange={e => {
                  setDraft(prev => ({
                    ...prev,
                    acceptedPrefilledMeasurements: e.target.checked,
                  }));
                  setErrorHr(null);
                }}
                className="mt-0.5 accent-sky-400 w-4 h-4 shrink-0"
              />
              <span className="text-xs text-sky-100 leading-snug">
                Potvrđujem da su prikazana mjerenja (ponavljanja, RIR i kvaliteta izvedbe) provjerena i točna za ovu kalibraciju.
              </span>
            </label>
          )}

          {/* Explicit 3-state pain confirmation (null = unanswered, false = pain-free, true = had pain) */}
          <div
            className="space-y-1.5"
            data-testid="calibration-pain-confirmation"
            data-pain-state={
              draft.painSelection === null
                ? 'unanswered'
                : draft.painSelection === false
                  ? 'pain_free'
                  : 'had_pain'
            }
          >
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
              5. Potvrda boli tijekom kalibracije (obavezan svježi odabir)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="calibration-pain-free-btn"
                aria-pressed={draft.painSelection === false}
                onClick={() => {
                  setDraft(prev => ({ ...prev, painSelection: false }));
                  setErrorHr(null);
                }}
                className={`px-3 py-2 rounded-xl text-xs font-bold border text-left transition-colors cursor-pointer ${
                  draft.painSelection === false
                    ? 'bg-emerald-500/20 border-emerald-400 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                Bez boli tijekom izvođenja
              </button>
              <button
                type="button"
                data-testid="calibration-had-pain-btn"
                aria-pressed={draft.painSelection === true}
                onClick={() => {
                  setDraft(prev => ({ ...prev, painSelection: true }));
                  setErrorHr(null);
                }}
                className={`px-3 py-2 rounded-xl text-xs font-bold border text-left transition-colors cursor-pointer ${
                  draft.painSelection === true
                    ? 'bg-rose-500/25 border-rose-400 text-rose-100'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                Osjetio sam bol tijekom izvođenja
              </button>
            </div>
            {draft.painSelection === null && (
              <p
                data-testid="calibration-pain-unanswered-hint"
                className="text-[11px] text-amber-300/90"
              >
                Odaberi jednu opciju iznad — spremanje zahtijeva eksplicitnu potvrdu da nije bilo boli.
              </p>
            )}
            {draft.painSelection === true && (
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
            disabled={!canSubmit}
            aria-disabled={!canSubmit}
            className={`w-full py-2.5 rounded-xl font-extrabold text-xs transition-colors ${
              canSubmit
                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 cursor-pointer'
                : 'bg-slate-800 text-slate-400 border border-slate-700 cursor-not-allowed'
            }`}
          >
            {draft.mode === 'edit'
              ? 'Potvrdi i spremi uređenu kalibraciju'
              : 'Potvrdi i spremi novu kalibraciju'}
          </button>
        </form>
      )}
    </div>
  );
};
