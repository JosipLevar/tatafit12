import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  HelpCircle,
  Layers,
  Plus,
  SkipForward,
  Trash2,
} from 'lucide-react';
import {
  ExerciseItem,
  LateralityMode,
  LoadType,
  PerformedSetLoad,
  PerformedSetRecord,
  SetStatus,
} from '../types/workout';
import {
  deletePerformedSetFromList,
  formatPerformedSetCompactHr,
  shouldShowRirForExercise,
  summarizePerformedSets,
  upsertPerformedSetInList,
} from '../utils/workoutExecution';
import {
  MAX_SETS_PER_EXERCISE,
  validatePerformedSetLoad,
} from '../utils/workoutLogSanitizer';
import { ExerciseSetSavedEvent } from '../utils/restTimerEngine';

export interface ExerciseSetTrackerProps {
  exercise: ExerciseItem;
  laterality: LateralityMode;
  sets: PerformedSetRecord[];
  onUpdateSets: (exerciseId: string, nextSets: PerformedSetRecord[]) => void;
  /** Optional Phase 5.4 hook emitted immediately after a set is saved (never emitted on delete). */
  onSetSaved?: (event: ExerciseSetSavedEvent) => void;
  /** Optional initial expanded set (defaults to null; used in UI tests). */
  initialExpandedSetNumber?: number | null;
}

const LOAD_OPTIONS: Array<{ type: LoadType; label: string }> = [
  { type: 'bodyweight', label: 'Vlastita težina' },
  { type: 'band', label: 'Elastična traka' },
  { type: 'weight_kg', label: 'Teret (kg)' },
  { type: 'assisted', label: 'Potpomognuto' },
];

const RIR_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

function parseOptionalNonNegativeInt(raw: string, max: number): { valid: boolean; value?: number } {
  const trimmed = raw.trim();
  if (trimmed === '') return { valid: true, value: undefined };
  if (!/^\d+$/.test(trimmed)) return { valid: false };
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) return { valid: false };
  return { valid: true, value: parsed };
}

function parseOptionalPositiveDecimal(raw: string): { valid: boolean; value?: number } {
  const normalized = raw.trim().replace(',', '.');
  if (normalized === '') return { valid: false };
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 500) return { valid: false };
  return { valid: true, value: Math.round(parsed * 100) / 100 };
}

export const ExerciseSetTracker: React.FC<ExerciseSetTrackerProps> = ({
  exercise,
  laterality,
  sets,
  onUpdateSets,
  onSetSaved,
  initialExpandedSetNumber = null,
}) => {
  const isTimed = Boolean(exercise.isTimed);
  const showRir = shouldShowRirForExercise(exercise);
  const plannedSets = Math.max(1, Math.min(MAX_SETS_PER_EXERCISE, exercise.sets || 1));

  const [extraSlots, setExtraSlots] = useState<number>(0);
  const [expandedSetNumber, setExpandedSetNumber] = useState<number | null>(
    initialExpandedSetNumber
  );
  const [showRirLegend, setShowRirLegend] = useState<boolean>(false);

  // Draft editor state (strictly scoped to expanded set; NEVER prefilled from previous set/workout)
  const [bilateralInput, setBilateralInput] = useState<string>('');
  const [leftInput, setLeftInput] = useState<string>('');
  const [rightInput, setRightInput] = useState<string>('');
  const [draftRir, setDraftRir] = useState<number | undefined>(undefined);
  const [draftLoadType, setDraftLoadType] = useState<LoadType | undefined>(undefined);
  const [draftLoadKg, setDraftLoadKg] = useState<string>('');
  const [draftLoadLabel, setDraftLoadLabel] = useState<string>('');
  const [validationError, setValidationError] = useState<string | null>(null);

  // Reset local editor draft whenever the active exercise changes so exercises never cross-contaminate
  useEffect(() => {
    setExtraSlots(0);
    setExpandedSetNumber(null);
    setShowRirLegend(false);
    setBilateralInput('');
    setLeftInput('');
    setRightInput('');
    setDraftRir(undefined);
    setDraftLoadType(undefined);
    setDraftLoadKg('');
    setDraftLoadLabel('');
    setValidationError(null);
  }, [exercise.id]);

  const setsByNumber = new Map<number, PerformedSetRecord>();
  let highestSavedSetNumber = 0;
  for (const s of sets) {
    if (!s) continue;
    setsByNumber.set(s.setNumber, s);
    if (s.setNumber > highestSavedSetNumber) {
      highestSavedSetNumber = s.setNumber;
    }
  }

  const baseSlots = Math.max(plannedSets, highestSavedSetNumber);
  const visibleSlotCount = Math.min(MAX_SETS_PER_EXERCISE, baseSlots + extraSlots);
  const canAddMoreSets = visibleSlotCount < MAX_SETS_PER_EXERCISE;

  const summary = summarizePerformedSets(sets, laterality);

  const loadDraftFromRecord = (record?: PerformedSetRecord) => {
    setValidationError(null);
    if (!record || record.status === 'skipped') {
      setBilateralInput('');
      setLeftInput('');
      setRightInput('');
      setDraftRir(undefined);
      setDraftLoadType(undefined);
      setDraftLoadKg('');
      setDraftLoadLabel('');
      return;
    }

    if (laterality === 'unilateral') {
      const leftVal = isTimed ? record.leftDurationSeconds : record.leftReps;
      const rightVal = isTimed ? record.rightDurationSeconds : record.rightReps;
      setBilateralInput('');
      setLeftInput(leftVal !== undefined ? String(leftVal) : '');
      setRightInput(rightVal !== undefined ? String(rightVal) : '');
    } else {
      const val = isTimed ? record.durationSeconds : record.reps;
      setBilateralInput(val !== undefined ? String(val) : '');
      setLeftInput('');
      setRightInput('');
    }

    setDraftRir(record.rir);
    setDraftLoadType(record.load?.type);
    setDraftLoadKg(
      record.load?.valueKg !== undefined ? String(record.load.valueKg) : ''
    );
    setDraftLoadLabel(record.load?.label ?? '');
  };

  const handleToggleExpand = (setNumber: number) => {
    if (expandedSetNumber === setNumber) {
      setExpandedSetNumber(null);
      setValidationError(null);
      return;
    }
    loadDraftFromRecord(setsByNumber.get(setNumber));
    setExpandedSetNumber(setNumber);
  };

  const handleAddSetSlot = () => {
    if (!canAddMoreSets) return;
    const nextSlotNumber = visibleSlotCount + 1;
    setExtraSlots(prev => prev + 1);
    loadDraftFromRecord(undefined);
    setExpandedSetNumber(nextSlotNumber);
  };

  const handleSaveSet = (setNumber: number, targetStatus: Exclude<SetStatus, 'pending'>) => {
    setValidationError(null);

    const previousRecord = setsByNumber.get(setNumber);
    const previousStatus: SetStatus = previousRecord?.status ?? 'pending';
    const isNewRecord = !previousRecord;

    if (targetStatus === 'skipped') {
      const res = upsertPerformedSetInList({
        existingSets: sets,
        candidate: {
          setNumber,
          status: 'skipped',
          completedAt: new Date().toISOString(),
        },
        laterality,
        isTimed,
      });
      if (!res.ok || !res.sets) {
        setValidationError(res.errorHr || 'Nije moguće spremiti seriju.');
        return;
      }
      onUpdateSets(exercise.id, res.sets);
      onSetSaved?.({
        exerciseId: exercise.id,
        setNumber,
        previousStatus,
        nextStatus: 'skipped',
        isNewRecord,
        totalSetSlots: visibleSlotCount,
        updatedSets: res.sets,
      });
      setExpandedSetNumber(null);
      return;
    }

    // Validate load if user selected a load type
    let parsedLoad: PerformedSetLoad | undefined;
    if (draftLoadType !== undefined) {
      const trimmedLabel = draftLoadLabel.trim().slice(0, 60);
      if (draftLoadType === 'weight_kg' || draftLoadType === 'assisted') {
        const kgCheck = parseOptionalPositiveDecimal(draftLoadKg);
        if (!kgCheck.valid || kgCheck.value === undefined) {
          setValidationError(
            draftLoadType === 'assisted'
              ? 'Unesi pozitivnu vrijednost potpore u kilogramima (veću od 0, maks. 500 kg).'
              : 'Unesi pozitivno opterećenje u kilogramima (veće od 0, maks. 500 kg).'
          );
          return;
        }
        const loadValidation = validatePerformedSetLoad({
          type: draftLoadType,
          valueKg: kgCheck.value,
          ...(trimmedLabel ? { label: trimmedLabel } : {}),
        });
        if (!loadValidation.valid || !loadValidation.load) {
          setValidationError(loadValidation.errorHr || 'Neispravno opterećenje.');
          return;
        }
        parsedLoad = loadValidation.load;
      } else {
        const loadValidation = validatePerformedSetLoad({
          type: draftLoadType,
          ...(trimmedLabel ? { label: trimmedLabel } : {}),
        });
        if (!loadValidation.valid || !loadValidation.load) {
          setValidationError(loadValidation.errorHr || 'Neispravno opterećenje.');
          return;
        }
        parsedLoad = loadValidation.load;
      }
    } else if (exercise.defaultLoadMetadata) {
      const defaultLoadCheck = validatePerformedSetLoad(exercise.defaultLoadMetadata);
      if (defaultLoadCheck.valid && defaultLoadCheck.load) {
        parsedLoad = defaultLoadCheck.load;
      }
    }

    // Validate rep / duration inputs strictly matching exercise laterality & isTimed
    const maxMetric = isTimed ? 86400 : 10000;
    const candidate: PerformedSetRecord = {
      setNumber,
      status: targetStatus,
      ...(showRir && draftRir !== undefined ? { rir: draftRir } : {}),
      ...(parsedLoad ? { load: parsedLoad } : {}),
      completedAt: new Date().toISOString(),
    };

    if (laterality === 'unilateral') {
      const leftCheck = parseOptionalNonNegativeInt(leftInput, maxMetric);
      const rightCheck = parseOptionalNonNegativeInt(rightInput, maxMetric);
      if (!leftCheck.valid || !rightCheck.valid) {
        setValidationError(
          isTimed
            ? 'Unesi cijeli broj sekundi (0–86400) za lijevu i/ili desnu stranu.'
            : 'Unesi cijeli broj ponavljanja (0–10000) za lijevu i/ili desnu stranu.'
        );
        return;
      }
      if (isTimed) {
        if (leftCheck.value !== undefined) candidate.leftDurationSeconds = leftCheck.value;
        if (rightCheck.value !== undefined) candidate.rightDurationSeconds = rightCheck.value;
      } else {
        if (leftCheck.value !== undefined) candidate.leftReps = leftCheck.value;
        if (rightCheck.value !== undefined) candidate.rightReps = rightCheck.value;
      }
    } else {
      const valCheck = parseOptionalNonNegativeInt(bilateralInput, maxMetric);
      if (!valCheck.valid) {
        setValidationError(
          isTimed
            ? 'Unesi cijeli broj sekundi (0–86400).'
            : 'Unesi cijeli broj ponavljanja (0–10000).'
        );
        return;
      }
      if (isTimed) {
        if (valCheck.value !== undefined) candidate.durationSeconds = valCheck.value;
      } else if (valCheck.value !== undefined) {
        candidate.reps = valCheck.value;
      }
    }

    const res = upsertPerformedSetInList({
      existingSets: sets,
      candidate,
      laterality,
      isTimed,
    });

    if (!res.ok || !res.sets) {
      setValidationError(res.errorHr || 'Podaci serije nisu valjani.');
      return;
    }

    onUpdateSets(exercise.id, res.sets);
    onSetSaved?.({
      exerciseId: exercise.id,
      setNumber,
      previousStatus,
      nextStatus: targetStatus,
      isNewRecord,
      totalSetSlots: visibleSlotCount,
      updatedSets: res.sets,
    });
    setExpandedSetNumber(null);
  };

  const handleDeleteSet = (setNumber: number) => {
    const nextSets = deletePerformedSetFromList(sets, setNumber);
    onUpdateSets(exercise.id, nextSets);
    setExpandedSetNumber(null);
    setValidationError(null);
    if (setNumber > plannedSets && extraSlots > 0) {
      setExtraSlots(prev => Math.max(0, prev - 1));
    }
  };

  // Summary volume text (strictly separates bilateral from unilateral L/R; NEVER adds L + R)
  let volumeSummaryText: string | null = null;
  if (laterality === 'unilateral') {
    if (isTimed && (summary.leftDurationSeconds > 0 || summary.rightDurationSeconds > 0)) {
      volumeSummaryText = `L ${summary.leftDurationSeconds}s / D ${summary.rightDurationSeconds}s`;
    } else if (!isTimed && (summary.leftReps > 0 || summary.rightReps > 0)) {
      volumeSummaryText = `L ${summary.leftReps} / D ${summary.rightReps} pon.`;
    }
  } else if (isTimed && summary.bilateralDurationSeconds > 0) {
    volumeSummaryText = `Ukupno ${summary.bilateralDurationSeconds}s`;
  } else if (!isTimed && summary.bilateralReps > 0) {
    volumeSummaryText = `Ukupno ${summary.bilateralReps} pon.`;
  }

  return (
    <div
      data-testid="exercise-set-tracker"
      data-laterality={laterality}
      data-timed={isTimed ? 'true' : 'false'}
      className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-amber-400 shrink-0" />
            <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
              Praćenje serija
            </h4>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Plan: <span className="text-slate-200 font-mono font-semibold">{plannedSets} × {exercise.reps}</span>
            {laterality === 'unilateral' && (
              <span className="text-sky-300 font-semibold"> · Lijeva / Desna strana</span>
            )}
          </p>
          {exercise.defaultLoadMetadata?.label && (
            <p
              data-testid="set-tracker-variant-label"
              className="text-[11px] text-emerald-300/90 mt-1 font-medium"
            >
              Varijanta: {exercise.defaultLoadMetadata.label}
            </p>
          )}
        </div>

        <div className="text-right shrink-0">
          <div
            data-testid="set-tracker-progress"
            className="text-xs font-mono font-extrabold tabular-nums text-white"
          >
            {summary.completedSetsCount} / {plannedSets} ser.
          </div>
          {volumeSummaryText && (
            <div
              data-testid="set-tracker-volume-summary"
              className="text-[11px] font-mono tabular-nums text-emerald-300"
            >
              {volumeSummaryText}
            </div>
          )}
        </div>
      </div>

      {/* Set Rows */}
      <div className="space-y-2">
        {Array.from({ length: visibleSlotCount }, (_, idx) => {
          const setNumber = idx + 1;
          const saved = setsByNumber.get(setNumber);
          const status: SetStatus = saved?.status ?? 'pending';
          const isExpanded = expandedSetNumber === setNumber;

          return (
            <div
              key={setNumber}
              data-testid={`set-row-${setNumber}`}
              data-set-status={status}
              className={`rounded-xl border transition-colors ${
                isExpanded
                  ? 'bg-slate-900 border-amber-500/50'
                  : status === 'completed'
                  ? 'bg-emerald-950/20 border-emerald-500/35'
                  : status === 'partial'
                  ? 'bg-amber-950/20 border-amber-500/35'
                  : status === 'skipped'
                  ? 'bg-rose-950/20 border-rose-500/30'
                  : 'bg-slate-900/70 border-slate-800 hover:border-slate-700'
              }`}
            >
              {/* Compact Row Trigger (44px+ touch target; opening NEVER marks completed) */}
              <button
                type="button"
                data-testid={`set-row-toggle-${setNumber}`}
                onClick={() => handleToggleExpand(setNumber)}
                className="w-full min-h-[48px] px-3 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono font-extrabold text-xs tabular-nums text-slate-200 shrink-0">
                    Serija {setNumber}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-bold shrink-0 ${
                      status === 'completed'
                        ? 'text-emerald-400'
                        : status === 'partial'
                        ? 'text-amber-300'
                        : status === 'skipped'
                        ? 'text-rose-300'
                        : 'text-slate-400'
                    }`}
                  >
                    {status === 'completed' ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Odrađeno</span>
                      </>
                    ) : status === 'partial' ? (
                      <>
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>Djelomično</span>
                      </>
                    ) : status === 'skipped' ? (
                      <>
                        <SkipForward className="w-3.5 h-3.5 shrink-0" />
                        <span>Preskočeno</span>
                      </>
                    ) : (
                      <>
                        <Circle className="w-3 h-3 shrink-0" />
                        <span>Nepotvrđeno</span>
                      </>
                    )}
                  </span>
                </div>

                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[11px] font-mono tabular-nums text-slate-300 truncate max-w-[165px]">
                    {saved
                      ? formatPerformedSetCompactHr(saved, laterality, isTimed)
                      : 'Unesi'}
                  </span>
                  {isExpanded ? (
                    <ChevronUp className="w-4 h-4 text-amber-400 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                </div>
              </button>

              {/* Expanded Per-Set Editor */}
              {isExpanded && (
                <div
                  data-testid={`set-editor-${setNumber}`}
                  className="px-3 pb-3 pt-2 border-t border-slate-800/80 space-y-3"
                >
                  {/* Bilateral vs Unilateral Metric Inputs */}
                  {laterality === 'unilateral' ? (
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-300 block">
                          {isTimed ? 'Lijeva strana (s)' : 'Lijeva strana (pon.)'}
                        </span>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={isTimed ? 86400 : 10000}
                          data-testid={isTimed ? 'set-input-left-duration' : 'set-input-left-reps'}
                          value={leftInput}
                          onChange={e => {
                            setLeftInput(e.target.value);
                            setValidationError(null);
                          }}
                          placeholder={isTimed ? 'npr. 30' : 'npr. 10'}
                          className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-400 outline-none font-mono font-bold text-sm tabular-nums text-white"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-300 block">
                          {isTimed ? 'Desna strana (s)' : 'Desna strana (pon.)'}
                        </span>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={isTimed ? 86400 : 10000}
                          data-testid={isTimed ? 'set-input-right-duration' : 'set-input-right-reps'}
                          value={rightInput}
                          onChange={e => {
                            setRightInput(e.target.value);
                            setValidationError(null);
                          }}
                          placeholder={isTimed ? 'npr. 30' : 'npr. 10'}
                          className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-400 outline-none font-mono font-bold text-sm tabular-nums text-white"
                        />
                      </label>
                    </div>
                  ) : (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-300 block">
                        {isTimed ? 'Stvarno trajanje (sekunde)' : 'Stvarna ponavljanja'}
                      </span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={isTimed ? 86400 : 10000}
                        data-testid={isTimed ? 'set-input-duration' : 'set-input-reps'}
                        value={bilateralInput}
                        onChange={e => {
                          setBilateralInput(e.target.value);
                          setValidationError(null);
                        }}
                        placeholder={isTimed ? 'npr. 40' : 'npr. 10'}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-400 outline-none font-mono font-bold text-sm tabular-nums text-white"
                      />
                    </label>
                  )}

                  {/* Per-Set RIR (0-10) — ONLY for rep-based strength exercises; unselected by default */}
                  {showRir && (
                    <div data-testid="set-rir-section" className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-300">
                          RIR – rezerva ponavljanja (opcionalno)
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowRirLegend(prev => !prev)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-300 hover:text-sky-200 cursor-pointer"
                        >
                          <HelpCircle className="w-3.5 h-3.5" />
                          <span>{showRirLegend ? 'Sakrij opis' : 'Što je RIR?'}</span>
                        </button>
                      </div>

                      {showRirLegend && (
                        <div
                          data-testid="set-rir-legend"
                          className="text-[11px] text-slate-300 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 leading-relaxed"
                        >
                          <strong className="text-amber-300">0</strong> = nije ostalo nijedno kvalitetno ponavljanje ·{' '}
                          <strong className="text-amber-300">1</strong> = ostalo ~1 ·{' '}
                          <strong className="text-amber-300">2</strong> = ostala ~2 ·{' '}
                          <strong className="text-amber-300">3</strong> = ostala ~3 ·{' '}
                          veće vrijednosti = veća rezerva.
                        </div>
                      )}

                      <div className="grid grid-cols-6 gap-1">
                        {RIR_VALUES.map(val => {
                          const selected = draftRir === val;
                          return (
                            <button
                              key={val}
                              type="button"
                              data-testid={`set-rir-btn-${val}`}
                              aria-pressed={selected}
                              onClick={() => setDraftRir(selected ? undefined : val)}
                              className={`min-h-[40px] rounded-lg border font-mono text-xs font-bold tabular-nums transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                                  : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                              }`}
                            >
                              {val}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Per-Set Load (Optional, strictly unselected by default) */}
                  <div data-testid="set-load-section" className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-300">
                        Opterećenje (opcionalno)
                      </span>
                      {draftLoadType && (
                        <button
                          type="button"
                          onClick={() => {
                            setDraftLoadType(undefined);
                            setDraftLoadKg('');
                            setDraftLoadLabel('');
                            setValidationError(null);
                          }}
                          className="text-[11px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          Očisti
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      {LOAD_OPTIONS.map(opt => {
                        const selected = draftLoadType === opt.type;
                        return (
                          <button
                            key={opt.type}
                            type="button"
                            data-testid={`set-load-type-${opt.type}`}
                            aria-pressed={selected}
                            onClick={() => {
                              setValidationError(null);
                              if (selected) {
                                setDraftLoadType(undefined);
                                setDraftLoadKg('');
                                setDraftLoadLabel('');
                              } else {
                                setDraftLoadType(opt.type);
                                if (opt.type === 'bodyweight' || opt.type === 'band') {
                                  setDraftLoadKg('');
                                }
                              }
                            }}
                            className={`min-h-[44px] px-2.5 py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                              selected
                                ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                                : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    {draftLoadType && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(draftLoadType === 'weight_kg' || draftLoadType === 'assisted') && (
                          <label className="block space-y-1">
                            <span className="text-[11px] font-semibold text-slate-300 block">
                              {draftLoadType === 'assisted' ? 'Potpora (kg)' : 'Težina (kg)'}
                            </span>
                            <input
                              type="number"
                              inputMode="decimal"
                              step="0.5"
                              min={0.1}
                              max={500}
                              data-testid="set-load-kg-input"
                              value={draftLoadKg}
                              onChange={e => {
                                setDraftLoadKg(e.target.value);
                                setValidationError(null);
                              }}
                              placeholder="npr. 12"
                              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-sky-400 outline-none font-mono font-bold text-sm tabular-nums text-white"
                            />
                          </label>
                        )}

                        <label
                          className={`block space-y-1 ${
                            draftLoadType === 'bodyweight' || draftLoadType === 'band'
                              ? 'sm:col-span-2'
                              : ''
                          }`}
                        >
                          <span className="text-[11px] font-semibold text-slate-300 block">
                            Oznaka (opcionalno)
                          </span>
                          <input
                            type="text"
                            maxLength={60}
                            data-testid="set-load-label-input"
                            value={draftLoadLabel}
                            onChange={e => setDraftLoadLabel(e.target.value)}
                            placeholder={
                              draftLoadType === 'band'
                                ? 'npr. lagana otvorena traka'
                                : draftLoadType === 'bodyweight'
                                ? 'npr. ručke za sklekove'
                                : 'npr. ruksak ili girja'
                            }
                            className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-sky-400 outline-none text-xs text-white"
                          />
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Validation Error */}
                  {validationError && (
                    <div
                      data-testid="set-validation-error"
                      className="flex items-center gap-1.5 text-xs font-semibold text-rose-300 bg-rose-950/40 border border-rose-500/40 rounded-xl px-3 py-2"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                      <span>{validationError}</span>
                    </div>
                  )}

                  {/* Per-Set Save / Status Actions */}
                  <div className="space-y-2 pt-1">
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        data-testid={`set-save-completed-${setNumber}`}
                        onClick={() => handleSaveSet(setNumber, 'completed')}
                        className="min-h-[44px] px-2 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Odrađeno</span>
                      </button>

                      <button
                        type="button"
                        data-testid={`set-save-partial-${setNumber}`}
                        onClick={() => handleSaveSet(setNumber, 'partial')}
                        className="min-h-[44px] px-2 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-amber-200 text-xs font-bold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                      >
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>Djelomično</span>
                      </button>

                      <button
                        type="button"
                        data-testid={`set-save-skipped-${setNumber}`}
                        onClick={() => handleSaveSet(setNumber, 'skipped')}
                        className="min-h-[44px] px-2 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-bold flex items-center justify-center gap-1 transition-colors cursor-pointer"
                      >
                        <SkipForward className="w-3.5 h-3.5 shrink-0" />
                        <span>Preskoči</span>
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      {saved ? (
                        <button
                          type="button"
                          data-testid={`set-delete-${setNumber}`}
                          onClick={() => handleDeleteSet(setNumber)}
                          className="min-h-[40px] px-3 rounded-xl text-xs font-semibold text-rose-300 hover:text-rose-200 hover:bg-rose-950/40 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Obriši seriju</span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-500">
                          Prazna serija se ne sprema automatski.
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setExpandedSetNumber(null);
                          setValidationError(null);
                        }}
                        className="min-h-[40px] px-3 rounded-xl text-xs font-semibold text-slate-400 hover:text-white cursor-pointer"
                      >
                        Zatvori
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Add Extra Set (up to 30) */}
      <div className="pt-0.5">
        {canAddMoreSets ? (
          <button
            type="button"
            data-testid="add-set-button"
            onClick={handleAddSetSlot}
            className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-dashed border-slate-700 hover:border-amber-500/50 text-xs font-bold text-amber-300 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Dodaj seriju ({visibleSlotCount + 1} / {MAX_SETS_PER_EXERCISE})</span>
          </button>
        ) : (
          <div
            data-testid="max-sets-reached-notice"
            className="text-center text-[11px] font-semibold text-slate-400 py-1.5"
          >
            Dosegnut je maksimum od {MAX_SETS_PER_EXERCISE} serija za ovu vježbu.
          </div>
        )}
      </div>
    </div>
  );
};
