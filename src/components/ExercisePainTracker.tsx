import React, { useEffect, useState } from 'react';
import { Check, Pencil, Plus, Trash2, Info } from 'lucide-react';
import {
  BodyLocationId,
  BodySide,
  ExerciseExecutionFeedback,
  PainOnset,
  PerformedSetRecord,
} from '../types/workout';
import {
  MAX_PAIN_EVENTS_PER_EXERCISE,
  MAX_PAIN_NOTE_LENGTH,
} from '../utils/workoutLogSanitizer';
import {
  addPainEventToFeedback,
  BODY_LOCATION_OPTIONS,
  BODY_SIDE_OPTIONS,
  clearAllPainEventsFromFeedback,
  clearLegacyPainRatingFromFeedback,
  deletePainEventFromFeedback,
  EXPLICIT_PAIN_FREE_CONFIRMATION_LABEL_HR,
  getAvailableSetNumbersForPainLink,
  getBodyLocationLabelHr,
  getBodySideLabelHr,
  getPainIntensityBandLabelHr,
  getPainOnsetLabelHr,
  hasExerciseInducedPositivePain,
  PAIN_INTENSITY_LEGEND_HR,
  PAIN_INTENSITY_UI_VALUES,
  PAIN_ONSET_OPTIONS,
  setExplicitPainFreeConfirmedInFeedback,
  updatePainEventInFeedback,
} from '../utils/painTracking';

export interface ExercisePainTrackerProps {
  exerciseId: string;
  feedback?: ExerciseExecutionFeedback;
  onUpdateFeedback: (exerciseId: string, nextFeedback: ExerciseExecutionFeedback) => void;
  sets?: PerformedSetRecord[];
  /** Optional initial form visibility (defaults to false; used in UI tests). */
  initialFormOpen?: boolean;
}

interface PainFormDraft {
  onset: PainOnset | '';
  location: BodyLocationId | '';
  side: BodySide | '';
  intensity: number | null;
  setNumber: string;
  note: string;
}

const EMPTY_DRAFT: PainFormDraft = {
  onset: '',
  location: '',
  side: '',
  intensity: null,
  setNumber: '',
  note: '',
};

export const ExercisePainTracker: React.FC<ExercisePainTrackerProps> = ({
  exerciseId,
  feedback,
  onUpdateFeedback,
  sets,
  initialFormOpen = false,
}) => {
  const [isFormOpen, setIsFormOpen] = useState<boolean>(initialFormOpen);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [draft, setDraft] = useState<PainFormDraft>(EMPTY_DRAFT);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Reset local form draft whenever switching to a different exercise in the modal.
  useEffect(() => {
    setIsFormOpen(initialFormOpen);
    setEditingIndex(null);
    setDraft(EMPTY_DRAFT);
    setErrorMsg(null);
  }, [exerciseId, initialFormOpen]);

  const painEvents = Array.isArray(feedback?.painEvents) ? feedback.painEvents : [];
  const availableSetNumbers = getAvailableSetNumbersForPainLink(sets);
  const hasInducedPain = hasExerciseInducedPositivePain(painEvents);
  const isPainFreeConfirmed = feedback?.explicitPainFreeConfirmed === true;
  const hasLegacyPainRating = feedback?.painRating !== undefined;
  const reachedEventLimit = painEvents.length >= MAX_PAIN_EVENTS_PER_EXERCISE;

  const openAddForm = () => {
    if (reachedEventLimit) return;
    setEditingIndex(null);
    setDraft(EMPTY_DRAFT);
    setErrorMsg(null);
    setIsFormOpen(true);
  };

  const openEditForm = (index: number) => {
    const target = painEvents[index];
    if (!target) return;
    setEditingIndex(index);
    setDraft({
      onset: target.onset,
      location: target.location,
      side: target.side,
      intensity: target.intensity,
      setNumber: target.setNumber !== undefined ? String(target.setNumber) : '',
      note: target.note || '',
    });
    setErrorMsg(null);
    setIsFormOpen(true);
  };

  const closeForm = () => {
    setIsFormOpen(false);
    setEditingIndex(null);
    setDraft(EMPTY_DRAFT);
    setErrorMsg(null);
  };

  const handleSaveForm = () => {
    const candidate = {
      onset: draft.onset || undefined,
      location: draft.location || undefined,
      side: draft.side || undefined,
      intensity: draft.intensity !== null ? draft.intensity : undefined,
      setNumber:
        draft.onset === 'during_exercise' && draft.setNumber !== ''
          ? Number(draft.setNumber)
          : undefined,
      note: draft.note,
    };

    const allowZeroForExistingEdit =
      editingIndex !== null && painEvents[editingIndex]?.intensity === 0 && draft.intensity === 0;

    const result =
      editingIndex !== null
        ? updatePainEventInFeedback(feedback, editingIndex, candidate, {
            allowZeroIntensity: allowZeroForExistingEdit,
          })
        : addPainEventToFeedback(feedback, candidate);

    if (!result.ok) {
      setErrorMsg(result.errorHr);
      return;
    }

    onUpdateFeedback(exerciseId, result.feedback);
    closeForm();
  };

  const handleDeleteEvent = (index: number) => {
    const next = deletePainEventFromFeedback(feedback, index);
    onUpdateFeedback(exerciseId, next);
    if (editingIndex === index) {
      closeForm();
    } else if (editingIndex !== null && editingIndex > index) {
      setEditingIndex(editingIndex - 1);
    }
  };

  const handleClearAllEvents = () => {
    const next = clearAllPainEventsFromFeedback(feedback);
    onUpdateFeedback(exerciseId, next);
    closeForm();
  };

  const handleTogglePainFree = () => {
    const nextConfirmed = !isPainFreeConfirmed;
    const result = setExplicitPainFreeConfirmedInFeedback(feedback, nextConfirmed);
    if (!result.ok) {
      setErrorMsg(result.errorHr);
      return;
    }
    setErrorMsg(null);
    onUpdateFeedback(exerciseId, result.feedback);
  };

  const handleClearLegacyRating = () => {
    const next = clearLegacyPainRatingFromFeedback(feedback);
    onUpdateFeedback(exerciseId, next);
  };

  const getOnsetBadgeClasses = (onset: PainOnset): string => {
    if (onset === 'before_exercise') {
      return 'bg-sky-500/15 border-sky-500/35 text-sky-300';
    }
    if (onset === 'during_exercise') {
      return 'bg-rose-500/15 border-rose-500/35 text-rose-300';
    }
    return 'bg-amber-500/15 border-amber-500/35 text-amber-300';
  };

  return (
    <div
      data-testid="exercise-pain-tracker"
      className="pt-2.5 border-t border-slate-800/80 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
          Bol i nelagoda – opcionalno
        </span>
        {painEvents.length > 0 && (
          <button
            type="button"
            data-testid="pain-clear-all-btn"
            onClick={handleClearAllEvents}
            className="text-[10px] font-semibold text-slate-400 hover:text-rose-300 cursor-pointer"
          >
            Očisti sve
          </button>
        )}
      </div>

      <p className="text-[11px] text-slate-500 leading-snug">
        Odnosi se isključivo na ovu vježbu. Bol koja je postojala prije vježbe bilježi se odvojeno i
        ne pripisuje se ovoj vježbi.
      </p>

      {/* Legacy painRating notice (read-compatible, never fabricated into PainEvents) */}
      {hasLegacyPainRating && (
        <div
          data-testid="legacy-pain-rating-notice"
          className="flex items-center justify-between gap-2 rounded-xl bg-slate-900/90 border border-slate-700/80 px-3 py-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
            <span className="text-[11px] text-slate-300 leading-snug">
              Starija opća procjena boli ({feedback?.painRating}/5) bez strukturiranih detalja.
            </span>
          </div>
          <button
            type="button"
            data-testid="clear-legacy-pain-rating-btn"
            onClick={handleClearLegacyRating}
            className="shrink-0 text-[10px] font-bold px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
          >
            Očisti staru procjenu
          </button>
        </div>
      )}

      {/* Explicit Pain-Free Confirmation (strictly unselected by default) */}
      <button
        type="button"
        role="checkbox"
        aria-checked={isPainFreeConfirmed}
        disabled={hasInducedPain}
        data-testid="explicit-pain-free-toggle"
        onClick={handleTogglePainFree}
        className={`w-full flex items-start gap-2.5 text-left rounded-xl border px-3 py-2.5 transition-colors ${
          hasInducedPain
            ? 'bg-slate-900/40 border-slate-800/70 text-slate-500 cursor-not-allowed'
            : isPainFreeConfirmed
              ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-200 cursor-pointer'
              : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700 cursor-pointer'
        }`}
      >
        <span
          className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
            isPainFreeConfirmed
              ? 'bg-emerald-500 border-emerald-400 text-slate-950'
              : 'bg-slate-950 border-slate-700 text-transparent'
          }`}
        >
          <Check className="w-3 h-3 stroke-[3]" />
        </span>
        <span className="space-y-0.5 min-w-0">
          <span className="block text-xs font-semibold leading-snug">
            {EXPLICIT_PAIN_FREE_CONFIRMATION_LABEL_HR}
          </span>
          {hasInducedPain && (
            <span className="block text-[10px] text-slate-500 leading-snug">
              Isključeno jer je zabilježena bol tijekom ili nakon ove vježbe.
            </span>
          )}
          {!hasInducedPain && isPainFreeConfirmed && painEvents.length > 0 && (
            <span className="block text-[10px] text-emerald-300/80 leading-snug">
              Prethodna bol prije vježbe ostaje zabilježena odvojeno.
            </span>
          )}
        </span>
      </button>

      {/* Recorded Pain Events List */}
      {painEvents.length > 0 && (
        <div data-testid="pain-events-list" className="space-y-1.5">
          {painEvents.map((ev, idx) => (
            <div
              key={`${ev.onset}-${ev.location}-${ev.side}-${idx}`}
              data-testid={`pain-event-row-${idx}`}
              className="rounded-xl bg-slate-900/85 border border-slate-800 px-3 py-2 space-y-1"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-bold ${getOnsetBadgeClasses(
                      ev.onset
                    )}`}
                  >
                    {getPainOnsetLabelHr(ev.onset)}
                  </span>
                  <span className="text-xs font-bold text-slate-100">
                    {getBodyLocationLabelHr(ev.location)}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    ({getBodySideLabelHr(ev.side)})
                  </span>
                  <span className="text-xs font-mono font-extrabold text-amber-300">
                    {ev.intensity}/10
                  </span>
                  <span className="text-[10px] text-slate-400">
                    · {getPainIntensityBandLabelHr(ev.intensity)}
                  </span>
                  {ev.setNumber !== undefined && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                      Serija {ev.setNumber}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    data-testid={`pain-event-edit-${idx}`}
                    onClick={() => openEditForm(idx)}
                    className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    title="Uredi događaj boli"
                    aria-label="Uredi događaj boli"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid={`pain-event-delete-${idx}`}
                    onClick={() => handleDeleteEvent(idx)}
                    className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                    title="Obriši događaj boli"
                    aria-label="Obriši događaj boli"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {ev.onset === 'before_exercise' && (
                <p className="text-[10px] text-sky-300/80 leading-snug">
                  Postojala prije ove vježbe · ne utječe na njezinu progresiju
                </p>
              )}

              {ev.note && (
                <p className="text-[11px] text-slate-300 leading-snug break-words">{ev.note}</p>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Add Pain Event Trigger or Form */}
      {!isFormOpen ? (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="pain-add-event-btn"
            disabled={reachedEventLimit}
            onClick={openAddForm}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-colors ${
              reachedEventLimit
                ? 'bg-slate-900/40 border-slate-800 text-slate-500 cursor-not-allowed'
                : 'bg-slate-900 border-slate-700 text-slate-200 hover:border-amber-400/50 hover:text-amber-200 cursor-pointer'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Dodaj događaj boli</span>
          </button>
          {painEvents.length > 0 && (
            <span className="text-[10px] font-mono text-slate-500">
              {painEvents.length}/{MAX_PAIN_EVENTS_PER_EXERCISE}
            </span>
          )}
        </div>
      ) : (
        <div
          data-testid="pain-event-form"
          className="rounded-xl bg-slate-900/95 border border-slate-700/80 p-3 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-100">
              {editingIndex !== null ? 'Uredi događaj boli' : 'Novi događaj boli'}
            </span>
            <button
              type="button"
              data-testid="pain-cancel-btn"
              onClick={closeForm}
              className="text-[11px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Odustani
            </button>
          </div>

          {/* 1. Onset */}
          <div className="space-y-1.5">
            <span className="text-[10px] font-semibold text-slate-400 block">
              Kada se bol pojavila (u odnosu na ovu vježbu)? *
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
              {PAIN_ONSET_OPTIONS.map(opt => {
                const active = draft.onset === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`pain-onset-${opt.value}`}
                    aria-pressed={active}
                    onClick={() => {
                      setDraft(prev => ({
                        ...prev,
                        onset: opt.value,
                        setNumber: opt.value === 'during_exercise' ? prev.setNumber : '',
                      }));
                      setErrorMsg(null);
                    }}
                    className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                      active
                        ? opt.value === 'before_exercise'
                          ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                          : opt.value === 'during_exercise'
                            ? 'bg-rose-500/20 border-rose-400 text-rose-200'
                            : 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <span className="block text-[11px] font-bold">{opt.labelHr}</span>
                    <span className="block text-[10px] text-slate-400 leading-tight mt-0.5">
                      {opt.descriptionHr}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Location */}
          <div className="space-y-1">
            <label
              htmlFor={`pain-location-${exerciseId}`}
              className="text-[10px] font-semibold text-slate-400 block"
            >
              Lokacija boli *
            </label>
            <select
              id={`pain-location-${exerciseId}`}
              data-testid="pain-location-select"
              value={draft.location}
              onChange={e => {
                setDraft(prev => ({
                  ...prev,
                  location: e.target.value as BodyLocationId | '',
                }));
                setErrorMsg(null);
              }}
              className="w-full rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 px-2.5 py-2 focus:outline-none focus:border-amber-400"
            >
              <option value="">Odaberi lokaciju...</option>
              {BODY_LOCATION_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.labelHr}
                </option>
              ))}
            </select>
          </div>

          {/* 3. Side */}
          <div className="space-y-1">
            <span className="text-[10px] font-semibold text-slate-400 block">
              Strana tijela *
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {BODY_SIDE_OPTIONS.map(opt => {
                const active = draft.side === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`pain-side-${opt.value}`}
                    aria-pressed={active}
                    onClick={() => {
                      setDraft(prev => ({ ...prev, side: opt.value }));
                      setErrorMsg(null);
                    }}
                    className={`py-1.5 px-2 rounded-lg border text-[11px] font-bold transition-colors cursor-pointer ${
                      active
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.labelHr}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Intensity (1-10) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-slate-400">
                Intenzitet (1–10) *
              </span>
              {draft.intensity !== null && (
                <span className="text-[10px] font-mono font-bold text-amber-300">
                  {draft.intensity}/10 · {getPainIntensityBandLabelHr(draft.intensity)}
                </span>
              )}
            </div>
            <div className="grid grid-cols-5 sm:grid-cols-10 gap-1">
              {PAIN_INTENSITY_UI_VALUES.map(val => {
                const active = draft.intensity === val;
                return (
                  <button
                    key={val}
                    type="button"
                    data-testid={`pain-intensity-${val}`}
                    aria-pressed={active}
                    onClick={() => {
                      setDraft(prev => ({ ...prev, intensity: val }));
                      setErrorMsg(null);
                    }}
                    className={`py-1.5 rounded-lg border text-xs font-mono font-bold transition-colors cursor-pointer ${
                      active
                        ? val >= 7
                          ? 'bg-rose-500/25 border-rose-400 text-rose-200'
                          : val >= 4
                            ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                            : 'bg-sky-500/20 border-sky-400 text-sky-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {val}
                  </button>
                );
              })}
            </div>
            <p className="text-[10px] text-slate-500 leading-snug">
              {PAIN_INTENSITY_LEGEND_HR.join(' · ')}
            </p>
          </div>

          {/* 5. Optional Set Link (only when onset is during_exercise and sets exist) */}
          {draft.onset === 'during_exercise' && availableSetNumbers.length > 0 && (
            <div className="space-y-1">
              <label
                htmlFor={`pain-set-${exerciseId}`}
                className="text-[10px] font-semibold text-slate-400 block"
              >
                Povezana serija (opcionalno)
              </label>
              <select
                id={`pain-set-${exerciseId}`}
                data-testid="pain-set-select"
                value={draft.setNumber}
                onChange={e => {
                  setDraft(prev => ({ ...prev, setNumber: e.target.value }));
                  setErrorMsg(null);
                }}
                className="w-full rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 px-2.5 py-2 focus:outline-none focus:border-amber-400"
              >
                <option value="">Bez povezane serije</option>
                {availableSetNumbers.map(num => (
                  <option key={num} value={String(num)}>
                    Serija {num}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* 6. Optional Note */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`pain-note-${exerciseId}`}
                className="text-[10px] font-semibold text-slate-400"
              >
                Kratka napomena (opcionalno)
              </label>
              <span className="text-[10px] font-mono text-slate-500">
                {draft.note.length}/{MAX_PAIN_NOTE_LENGTH}
              </span>
            </div>
            <input
              id={`pain-note-${exerciseId}`}
              type="text"
              data-testid="pain-note-input"
              maxLength={MAX_PAIN_NOTE_LENGTH}
              value={draft.note}
              onChange={e => {
                setDraft(prev => ({ ...prev, note: e.target.value }));
                setErrorMsg(null);
              }}
              placeholder="npr. zatezanje na dnu pokreta..."
              className="w-full rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 px-2.5 py-2 placeholder:text-slate-600 focus:outline-none focus:border-amber-400"
            />
          </div>

          {errorMsg && (
            <p
              data-testid="pain-form-error"
              role="alert"
              className="text-[11px] font-semibold text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-2.5 py-1.5"
            >
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={closeForm}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-bold text-slate-300 hover:text-white cursor-pointer"
            >
              Odustani
            </button>
            <button
              type="button"
              data-testid="pain-save-btn"
              onClick={handleSaveForm}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold cursor-pointer"
            >
              {editingIndex !== null ? 'Spremi izmjene' : 'Spremi događaj'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
