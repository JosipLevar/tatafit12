import {
  BodyLocationId,
  BodySide,
  ExerciseExecutionFeedback,
  ExercisePainEvent,
  PainOnset,
  PerformedSetRecord,
} from '../types/workout';
import {
  ALLOWED_BODY_LOCATIONS,
  ALLOWED_BODY_SIDES,
  ALLOWED_PAIN_ONSETS,
  MAX_PAIN_EVENTS_PER_EXERCISE,
  MAX_PAIN_NOTE_LENGTH,
  MAX_SETS_PER_EXERCISE,
} from './workoutLogSanitizer';

export interface LabeledOption<T extends string> {
  value: T;
  labelHr: string;
}

export interface PainOnsetOption extends LabeledOption<PainOnset> {
  shortLabelHr: string;
  descriptionHr: string;
}

export const BODY_LOCATION_OPTIONS: readonly LabeledOption<BodyLocationId>[] = [
  { value: 'neck_cervical', labelHr: 'Vrat' },
  { value: 'upper_back_thoracic', labelHr: 'Gornji dio leđa' },
  { value: 'lower_back_lumbar', labelHr: 'Donji dio leđa' },
  { value: 'si_joint_pelvis', labelHr: 'SI zglob / zdjelica' },
  { value: 'hip', labelHr: 'Kuk' },
  { value: 'groin_adductor', labelHr: 'Prepona / aduktori' },
  { value: 'glute_piriformis', labelHr: 'Gluteus / piriformis' },
  { value: 'knee', labelHr: 'Koljeno' },
  { value: 'hamstring', labelHr: 'Stražnja loža' },
  { value: 'quad', labelHr: 'Kvadriceps' },
  { value: 'calf_achilles', labelHr: 'List / Ahilova tetiva' },
  { value: 'ankle_foot', labelHr: 'Gležanj / stopalo' },
  { value: 'shoulder', labelHr: 'Rame' },
  { value: 'elbow', labelHr: 'Lakat' },
  { value: 'wrist_hand', labelHr: 'Ručni zglob / šaka' },
] as const;

export const BODY_SIDE_OPTIONS: readonly LabeledOption<BodySide>[] = [
  { value: 'left', labelHr: 'Lijevo' },
  { value: 'right', labelHr: 'Desno' },
  { value: 'bilateral', labelHr: 'Obostrano' },
  { value: 'midline', labelHr: 'Središnja linija' },
] as const;

export const PAIN_ONSET_OPTIONS: readonly PainOnsetOption[] = [
  {
    value: 'before_exercise',
    labelHr: 'Prije vježbe',
    shortLabelHr: 'Prije vježbe',
    descriptionHr: 'Postojala prije početka ove vježbe (ne pripisuje se vježbi)',
  },
  {
    value: 'during_exercise',
    labelHr: 'Tijekom vježbe',
    shortLabelHr: 'Tijekom vježbe',
    descriptionHr: 'Pojavila se ili pojačala za vrijeme izvođenja ove vježbe',
  },
  {
    value: 'after_exercise',
    labelHr: 'Nakon vježbe',
    shortLabelHr: 'Nakon vježbe',
    descriptionHr: 'Pojavila se nakon završetka ove vježbe',
  },
] as const;

export const PAIN_INTENSITY_UI_VALUES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

export const PAIN_INTENSITY_LEGEND_HR: readonly string[] = [
  '0 = bez boli',
  '1–3 = blaga',
  '4–6 = umjerena',
  '7–8 = jaka',
  '9–10 = vrlo jaka',
] as const;

export const EXPLICIT_PAIN_FREE_CONFIRMATION_LABEL_HR =
  'Potvrđujem da sam ovu vježbu izveo bez boli (0/10).';

const BODY_LOCATION_LABELS: Record<BodyLocationId, string> = BODY_LOCATION_OPTIONS.reduce(
  (acc, item) => {
    acc[item.value] = item.labelHr;
    return acc;
  },
  {} as Record<BodyLocationId, string>
);

const BODY_SIDE_LABELS: Record<BodySide, string> = BODY_SIDE_OPTIONS.reduce(
  (acc, item) => {
    acc[item.value] = item.labelHr;
    return acc;
  },
  {} as Record<BodySide, string>
);

const PAIN_ONSET_LABELS: Record<PainOnset, string> = PAIN_ONSET_OPTIONS.reduce(
  (acc, item) => {
    acc[item.value] = item.labelHr;
    return acc;
  },
  {} as Record<PainOnset, string>
);

export function getBodyLocationLabelHr(location: BodyLocationId): string {
  return BODY_LOCATION_LABELS[location] || location;
}

export function getBodySideLabelHr(side: BodySide): string {
  return BODY_SIDE_LABELS[side] || side;
}

export function getPainOnsetLabelHr(onset: PainOnset): string {
  return PAIN_ONSET_LABELS[onset] || onset;
}

export function getPainIntensityBandLabelHr(intensity: number): string {
  if (intensity <= 0) return 'bez boli';
  if (intensity <= 3) return 'blaga';
  if (intensity <= 6) return 'umjerena';
  if (intensity <= 8) return 'jaka';
  return 'vrlo jaka';
}

export function isExerciseInducedPositivePainEvent(
  event: Pick<ExercisePainEvent, 'onset' | 'intensity'> | undefined
): boolean {
  if (!event) return false;
  return (
    (event.onset === 'during_exercise' || event.onset === 'after_exercise') &&
    typeof event.intensity === 'number' &&
    Number.isFinite(event.intensity) &&
    event.intensity > 0
  );
}

export function hasExerciseInducedPositivePain(
  painEvents?: readonly ExercisePainEvent[]
): boolean {
  if (!Array.isArray(painEvents) || painEvents.length === 0) return false;
  return painEvents.some(ev => isExerciseInducedPositivePainEvent(ev));
}

export interface PainEventDraftInput {
  onset?: PainOnset | string;
  location?: BodyLocationId | string;
  side?: BodySide | string;
  intensity?: number | string;
  setNumber?: number | string;
  note?: string;
}

export interface ValidatePainEventOptions {
  /**
   * Defaults to `false` for UI pain event creation (positive pain events use 1–10;
   * pain-free confirmation uses `explicitPainFreeConfirmed: true`).
   * Set `true` only when validating generic 0–10 records programmatically.
   */
  allowZeroIntensity?: boolean;
}

export type PainEventValidationResult =
  | { ok: true; event: ExercisePainEvent }
  | { ok: false; errorHr: string };

/**
 * Strictly validates user input for an `ExercisePainEvent` before saving.
 * Never fabricates defaults, never silently accepts invalid values or overflowing notes.
 */
export function validateExercisePainEventInput(
  raw: PainEventDraftInput | Record<string, unknown> | null | undefined,
  options?: ValidatePainEventOptions
): PainEventValidationResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errorHr: 'Unesi podatke za događaj boli.' };
  }

  const onsetRaw = (raw as Record<string, unknown>).onset;
  if (typeof onsetRaw !== 'string' || !ALLOWED_PAIN_ONSETS.has(onsetRaw as PainOnset)) {
    return { ok: false, errorHr: 'Odaberi kada se bol pojavila (prije, tijekom ili nakon vježbe).' };
  }

  const locationRaw = (raw as Record<string, unknown>).location;
  if (
    typeof locationRaw !== 'string' ||
    !ALLOWED_BODY_LOCATIONS.has(locationRaw as BodyLocationId)
  ) {
    return { ok: false, errorHr: 'Odaberi lokaciju boli.' };
  }

  const sideRaw = (raw as Record<string, unknown>).side;
  if (typeof sideRaw !== 'string' || !ALLOWED_BODY_SIDES.has(sideRaw as BodySide)) {
    return { ok: false, errorHr: 'Odaberi stranu tijela.' };
  }

  const intensityRaw = (raw as Record<string, unknown>).intensity;
  const parsedIntensity =
    typeof intensityRaw === 'number'
      ? intensityRaw
      : typeof intensityRaw === 'string' && intensityRaw.trim() !== ''
        ? Number(intensityRaw)
        : Number.NaN;

  const minIntensity = options?.allowZeroIntensity ? 0 : 1;
  if (!Number.isFinite(parsedIntensity) || parsedIntensity < minIntensity || parsedIntensity > 10) {
    return {
      ok: false,
      errorHr:
        minIntensity === 1
          ? 'Odaberi intenzitet boli od 1 do 10.'
          : 'Intenzitet boli mora biti između 0 i 10.',
    };
  }
  const normalizedIntensity = Math.round(parsedIntensity * 10) / 10;

  const setNumberRaw = (raw as Record<string, unknown>).setNumber;
  let normalizedSetNumber: number | undefined;
  if (setNumberRaw !== undefined && setNumberRaw !== null && setNumberRaw !== '') {
    const parsedSet =
      typeof setNumberRaw === 'number'
        ? setNumberRaw
        : typeof setNumberRaw === 'string'
          ? Number(setNumberRaw)
          : Number.NaN;
    if (
      !Number.isFinite(parsedSet) ||
      !Number.isInteger(parsedSet) ||
      parsedSet < 1 ||
      parsedSet > MAX_SETS_PER_EXERCISE
    ) {
      return {
        ok: false,
        errorHr: `Broj serije mora biti cijeli broj između 1 i ${MAX_SETS_PER_EXERCISE}.`,
      };
    }
    normalizedSetNumber = parsedSet;
  }

  const noteRaw = (raw as Record<string, unknown>).note;
  let normalizedNote: string | undefined;
  if (noteRaw !== undefined && noteRaw !== null) {
    if (typeof noteRaw !== 'string') {
      return { ok: false, errorHr: 'Napomena mora biti tekst.' };
    }
    const trimmed = noteRaw.trim();
    if (trimmed.length > MAX_PAIN_NOTE_LENGTH) {
      return {
        ok: false,
        errorHr: `Napomena može imati najviše ${MAX_PAIN_NOTE_LENGTH} znakova.`,
      };
    }
    if (trimmed.length > 0) {
      normalizedNote = trimmed;
    }
  }

  const event: ExercisePainEvent = {
    location: locationRaw as BodyLocationId,
    side: sideRaw as BodySide,
    intensity: normalizedIntensity,
    onset: onsetRaw as PainOnset,
    ...(normalizedSetNumber !== undefined ? { setNumber: normalizedSetNumber } : {}),
    ...(normalizedNote !== undefined ? { note: normalizedNote } : {}),
  };

  return { ok: true, event };
}

export type FeedbackMutationResult =
  | { ok: true; feedback: ExerciseExecutionFeedback }
  | { ok: false; errorHr: string };

function cloneFeedbackBase(feedback?: ExerciseExecutionFeedback): ExerciseExecutionFeedback {
  if (!feedback) return {};
  return {
    ...(feedback.rpe !== undefined ? { rpe: feedback.rpe } : {}),
    ...(feedback.executionQuality !== undefined
      ? { executionQuality: feedback.executionQuality }
      : {}),
    ...(feedback.painRating !== undefined ? { painRating: feedback.painRating } : {}),
    ...(feedback.explicitPainFreeConfirmed === true ? { explicitPainFreeConfirmed: true } : {}),
    ...(Array.isArray(feedback.painEvents) && feedback.painEvents.length > 0
      ? { painEvents: feedback.painEvents.map(e => ({ ...e })) }
      : {}),
  };
}

/**
 * Adds a validated `ExercisePainEvent` to an exercise's `ExerciseExecutionFeedback`.
 * - Enforces `MAX_PAIN_EVENTS_PER_EXERCISE` (20).
 * - Preserves `rpe`, `executionQuality`, legacy `painRating`, and existing events.
 * - Automatically removes `explicitPainFreeConfirmed` ONLY when the new event has
 *   `intensity > 0` and `onset` is `during_exercise` or `after_exercise`.
 * - A `before_exercise` event NEVER removes `explicitPainFreeConfirmed`.
 */
export function addPainEventToFeedback(
  feedback: ExerciseExecutionFeedback | undefined,
  candidate: PainEventDraftInput | Record<string, unknown>,
  options?: ValidatePainEventOptions
): FeedbackMutationResult {
  const existingEvents = Array.isArray(feedback?.painEvents) ? feedback.painEvents : [];
  if (existingEvents.length >= MAX_PAIN_EVENTS_PER_EXERCISE) {
    return {
      ok: false,
      errorHr: `Možeš zabilježiti najviše ${MAX_PAIN_EVENTS_PER_EXERCISE} događaja boli po vježbi.`,
    };
  }

  const validated = validateExercisePainEventInput(candidate, options);
  if (!validated.ok) return validated;

  const next = cloneFeedbackBase(feedback);
  next.painEvents = [...existingEvents.map(e => ({ ...e })), validated.event];

  if (isExerciseInducedPositivePainEvent(validated.event)) {
    delete next.explicitPainFreeConfirmed;
  }

  return { ok: true, feedback: next };
}

/**
 * Updates an existing `ExercisePainEvent` in place by index without duplicating it.
 * - Preserves `rpe`, `executionQuality`, legacy `painRating`, and other events.
 * - Automatically removes `explicitPainFreeConfirmed` ONLY when the updated event has
 *   `intensity > 0` and `onset` is `during_exercise` or `after_exercise`.
 * - Changing an event to `before_exercise` preserves `explicitPainFreeConfirmed` (if already set)
 *   and NEVER auto-sets it to `true`.
 */
export function updatePainEventInFeedback(
  feedback: ExerciseExecutionFeedback | undefined,
  eventIndex: number,
  candidate: PainEventDraftInput | Record<string, unknown>,
  options?: ValidatePainEventOptions
): FeedbackMutationResult {
  const existingEvents = Array.isArray(feedback?.painEvents) ? feedback.painEvents : [];
  if (!Number.isInteger(eventIndex) || eventIndex < 0 || eventIndex >= existingEvents.length) {
    return { ok: false, errorHr: 'Odabrani događaj boli nije pronađen.' };
  }

  const validated = validateExercisePainEventInput(candidate, options);
  if (!validated.ok) return validated;

  const next = cloneFeedbackBase(feedback);
  const nextEvents = existingEvents.map(e => ({ ...e }));
  nextEvents[eventIndex] = validated.event;
  next.painEvents = nextEvents;

  if (isExerciseInducedPositivePainEvent(validated.event)) {
    delete next.explicitPainFreeConfirmed;
  }

  return { ok: true, feedback: next };
}

/**
 * Deletes a single `ExercisePainEvent` by index.
 * - Preserves all other events, `rpe`, `executionQuality`, legacy `painRating`, and `explicitPainFreeConfirmed`.
 * - NEVER auto-sets `explicitPainFreeConfirmed: true`.
 */
export function deletePainEventFromFeedback(
  feedback: ExerciseExecutionFeedback | undefined,
  eventIndex: number
): ExerciseExecutionFeedback {
  const next = cloneFeedbackBase(feedback);
  const existingEvents = Array.isArray(next.painEvents) ? next.painEvents : [];
  if (!Number.isInteger(eventIndex) || eventIndex < 0 || eventIndex >= existingEvents.length) {
    return next;
  }

  const remaining = existingEvents.filter((_, idx) => idx !== eventIndex);
  if (remaining.length > 0) {
    next.painEvents = remaining;
  } else {
    delete next.painEvents;
  }
  return next;
}

/**
 * Clears all `painEvents` for an exercise.
 * - Preserves `rpe`, `executionQuality`, legacy `painRating`, and existing `explicitPainFreeConfirmed`.
 * - NEVER auto-sets `explicitPainFreeConfirmed: true`.
 */
export function clearAllPainEventsFromFeedback(
  feedback: ExerciseExecutionFeedback | undefined
): ExerciseExecutionFeedback {
  const next = cloneFeedbackBase(feedback);
  delete next.painEvents;
  return next;
}

/**
 * Sets or clears `explicitPainFreeConfirmed` without fabricating any `ExercisePainEvent`
 * and without altering `rpe`, `executionQuality`, or `painEvents`.
 * - Disallows confirming 0/10 pain-free while positive `during_exercise`/`after_exercise` pain exists.
 * - Allows confirming 0/10 pain-free when there are no events or only `before_exercise` events.
 */
export function setExplicitPainFreeConfirmedInFeedback(
  feedback: ExerciseExecutionFeedback | undefined,
  confirmed: boolean
): FeedbackMutationResult {
  const next = cloneFeedbackBase(feedback);
  if (confirmed) {
    if (hasExerciseInducedPositivePain(next.painEvents)) {
      return {
        ok: false,
        errorHr:
          'Ne možeš potvrditi bezbolno izvođenje dok je zabilježena bol tijekom ili nakon ove vježbe.',
      };
    }
    next.explicitPainFreeConfirmed = true;
  } else {
    delete next.explicitPainFreeConfirmed;
  }
  return { ok: true, feedback: next };
}

/**
 * Clears ONLY the legacy `painRating` field while preserving `rpe`, `executionQuality`,
 * `painEvents`, and `explicitPainFreeConfirmed`.
 */
export function clearLegacyPainRatingFromFeedback(
  feedback: ExerciseExecutionFeedback | undefined
): ExerciseExecutionFeedback {
  const next = cloneFeedbackBase(feedback);
  delete next.painRating;
  return next;
}

/**
 * Unlinks `setNumber` ONLY for sets that were actually removed when an exercise's
 * saved sets are updated.
 * - NEVER deletes a pain event.
 * - NEVER modifies `intensity`, `location`, `side`, `onset`, `note`, or other feedback fields.
 * - Preserves `setNumber` when the linked set still exists (e.g. after editing reps/load/RIR).
 */
export function unlinkDeletedSetsFromFeedback(
  feedback: ExerciseExecutionFeedback | undefined,
  previousSets: readonly PerformedSetRecord[] | undefined,
  nextSets: readonly PerformedSetRecord[] | undefined
): ExerciseExecutionFeedback | undefined {
  if (!feedback || !Array.isArray(feedback.painEvents) || feedback.painEvents.length === 0) {
    return feedback;
  }
  if (!Array.isArray(previousSets) || previousSets.length === 0) {
    return feedback;
  }

  const nextSetNumbers = new Set<number>();
  if (Array.isArray(nextSets)) {
    for (const s of nextSets) {
      if (s && typeof s.setNumber === 'number') {
        nextSetNumbers.add(s.setNumber);
      }
    }
  }

  const deletedSetNumbers = new Set<number>();
  for (const prev of previousSets) {
    if (prev && typeof prev.setNumber === 'number' && !nextSetNumbers.has(prev.setNumber)) {
      deletedSetNumbers.add(prev.setNumber);
    }
  }

  if (deletedSetNumbers.size === 0) {
    return feedback;
  }

  let changed = false;
  const updatedEvents = feedback.painEvents.map(ev => {
    if (ev.setNumber !== undefined && deletedSetNumbers.has(ev.setNumber)) {
      changed = true;
      const copy: ExercisePainEvent = { ...ev };
      delete copy.setNumber;
      return copy;
    }
    return ev;
  });

  if (!changed) {
    return feedback;
  }

  return {
    ...feedback,
    painEvents: updatedEvents,
  };
}

/**
 * Returns sorted unique set numbers available from an exercise's Phase 5.3 saved sets.
 * Never fabricates set numbers when no sets have been saved.
 */
export function getAvailableSetNumbersForPainLink(
  sets?: readonly PerformedSetRecord[]
): number[] {
  if (!Array.isArray(sets) || sets.length === 0) return [];
  const nums = new Set<number>();
  for (const s of sets) {
    if (
      s &&
      typeof s.setNumber === 'number' &&
      Number.isInteger(s.setNumber) &&
      s.setNumber >= 1 &&
      s.setNumber <= MAX_SETS_PER_EXERCISE
    ) {
      nums.add(s.setNumber);
    }
  }
  return Array.from(nums).sort((a, b) => a - b);
}

/**
 * Concise Croatian human-readable summary of a single `ExercisePainEvent`.
 */
export function formatPainEventSummaryHr(event: ExercisePainEvent): string {
  const parts: string[] = [
    getPainOnsetLabelHr(event.onset),
    getBodyLocationLabelHr(event.location),
    getBodySideLabelHr(event.side),
    `${event.intensity}/10`,
  ];
  if (event.setNumber !== undefined) {
    parts.push(`Serija ${event.setNumber}`);
  }
  return parts.join(' · ');
}
