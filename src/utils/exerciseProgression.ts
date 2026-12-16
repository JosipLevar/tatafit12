import {
  DailyWorkout,
  ExerciseItem,
  ExerciseMetadata,
  ExerciseProgressionRecommendation,
  WorkoutLog,
} from '../types/workout';
import { getExerciseMetadata } from '../data/exerciseCatalog';

interface VerifiedExerciseExposure {
  dateKey: string;
  completedSets: number | null;
  actualCount: number | null;
  rpe: number | null;
  executionQuality: 'clean' | 'solid' | 'compromised' | null;
  painRating: number | null;
  difficultyFeedback: 'too_easy' | 'just_right' | 'too_hard';
  soreAreas: string[];
  isTimed: boolean;
}

function daysBetweenDateKeys(olderDateKey: string, newerDateKey: string): number {
  const [oy, om, od] = olderDateKey.split('-').map(Number);
  const [ny, nm, nd] = newerDateKey.split('-').map(Number);
  if (!oy || !om || !od || !ny || !nm || !nd) return 0;
  const olderUtc = Date.UTC(oy, om - 1, od);
  const newerUtc = Date.UTC(ny, nm - 1, nd);
  return Math.max(0, Math.round((newerUtc - olderUtc) / (1000 * 60 * 60 * 24)));
}

function hasRelevantSoreArea(soreAreas: string[], meta: ExerciseMetadata): boolean {
  if (!soreAreas.length) return false;
  const joined = soreAreas.join(' ').toLowerCase();

  const touchesBack =
    meta.primaryCategory === 'spine_thoracic_mobility' ||
    meta.primaryCategory === 'hip_dominant' ||
    meta.primaryCategory === 'anti_extension' ||
    meta.primaryCategory === 'anti_rotation' ||
    meta.primaryCategory === 'lateral_trunk_stability' ||
    meta.conservativeProgression === true;

  if (touchesBack && /(leđ|kraljež|lumbal|donja|spine|back)/i.test(joined)) {
    return true;
  }

  const touchesHip =
    meta.primaryCategory === 'hip_mobility' ||
    meta.primaryCategory === 'unilateral_lower_body' ||
    meta.primaryCategory === 'knee_dominant' ||
    meta.primaryCategory === 'gluteus';

  if (touchesHip && /(kuk|prepon|hip)/i.test(joined)) {
    return true;
  }

  const touchesShoulder =
    meta.primaryCategory === 'horizontal_push' ||
    meta.primaryCategory === 'vertical_push' ||
    meta.primaryCategory === 'horizontal_pull' ||
    meta.primaryCategory === 'vertical_pull' ||
    meta.primaryCategory === 'shoulder_stability';

  if (touchesShoulder && /(rame|shoulder|lopatic|lakat)/i.test(joined)) {
    return true;
  }

  return false;
}

/**
 * Extracts strictly verified historical exposures of `targetExerciseId` from workout logs.
 *
 * Strict Integrity Rules (Phase 3 / Section 6):
 * - Only `status === 'completed'` workout logs are inspected.
 * - For structured v2 logs (`performedExercises` present):
 *   - ONLY records where `rec.status === 'completed'` AND `rec.exerciseId === targetExerciseId` count.
 *   - `skipped`, `unconfirmed`, and `replaced` records are NEVER credited.
 *   - If an exercise was replaced (`originalExerciseId === targetExerciseId`), progression credit
 *     goes ONLY to the replacement exercise ID, NEVER to the original exercise ID.
 * - Never fabricates `completedSets` from `plannedSets` and never fabricates `rpe`.
 */
export function extractVerifiedExerciseExposures(
  targetExerciseId: string,
  logs: WorkoutLog[],
  asOfDate?: string
): VerifiedExerciseExposure[] {
  const exposures: VerifiedExerciseExposure[] = [];

  const sortedLogs = [...logs]
    .filter(l => l.status === 'completed' && (!asOfDate || l.dateKey <= asOfDate))
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  for (const log of sortedLogs) {
    // Explicit session confirmation without exercise tracking provides zero per-exercise evidence
    if (log.sessionConfirmedWithoutExerciseTracking === true) {
      continue;
    }

    if (Array.isArray(log.performedExercises) && log.performedExercises.length > 0) {
      for (const rec of log.performedExercises) {
        if (rec.status !== 'completed') continue;
        if (rec.exerciseId !== targetExerciseId) continue;

        const rpe =
          typeof rec.rpe === 'number' && !Number.isNaN(rec.rpe)
            ? rec.rpe
            : typeof log.rpe === 'number' && !Number.isNaN(log.rpe)
            ? log.rpe
            : null;

        exposures.push({
          dateKey: log.dateKey,
          completedSets:
            typeof rec.completedSets === 'number' && !Number.isNaN(rec.completedSets)
              ? rec.completedSets
              : null,
          actualCount:
            typeof rec.actualCount === 'number' && !Number.isNaN(rec.actualCount)
              ? rec.actualCount
              : null,
          rpe,
          executionQuality: rec.executionQuality ?? null,
          painRating: typeof log.painRating === 'number' ? log.painRating : null,
          difficultyFeedback: log.difficultyFeedback,
          soreAreas: Array.isArray(log.metrics?.soreAreas) ? log.metrics!.soreAreas : [],
          isTimed: Boolean(rec.isTimed),
        });
      }
      continue;
    }

    // Legacy v1 log fallback: only if explicitly in completedExerciseIds and NOT in skipped/replaced
    const wasSkipped = Array.isArray(log.skippedExerciseIds) && log.skippedExerciseIds.includes(targetExerciseId);
    const wasReplacedOriginal =
      Array.isArray(log.replacedExercises) &&
      log.replacedExercises.some(r => r.originalExerciseId === targetExerciseId);

    if (
      !wasSkipped &&
      !wasReplacedOriginal &&
      Array.isArray(log.completedExerciseIds) &&
      log.completedExerciseIds.includes(targetExerciseId)
    ) {
      exposures.push({
        dateKey: log.dateKey,
        completedSets: null,
        actualCount: null,
        rpe: typeof log.rpe === 'number' && !Number.isNaN(log.rpe) ? log.rpe : null,
        executionQuality: null,
        painRating: typeof log.painRating === 'number' ? log.painRating : null,
        difficultyFeedback: log.difficultyFeedback,
        soreAreas: Array.isArray(log.metrics?.soreAreas) ? log.metrics!.soreAreas : [],
        isTimed: false,
      });
    }
  }

  return exposures;
}

/**
 * Transparent, deterministic, rule-based progression evaluator for a single exercise.
 *
 * Rules:
 * 1. Missing verified history -> `maintain_insufficient_data` (never fabricates or assumes progression).
 * 2. Conservative exercises (Jefferson Curl `back_jefferson_curl` / `conservativeProgression: true`):
 *    - Separate ultra-conservative rule: NEVER increases load or pushes reps aggressively.
 *    - Any pain >= 2, compromised form, RPE >= 7.5, or back soreness -> `hold_or_regress`.
 *    - Requires >= 3 verified pain-free (`painRating === 1`), clean/solid, low-RPE (<= 6.5) exposures
 *      spanning >= 14 days just to suggest a micro-refinement of tempo/control.
 * 3. General exercises:
 *    - Pain >= 3, compromised execution, `too_hard`, RPE >= 9, or relevant joint soreness -> `hold_or_regress`.
 *    - Missing BOTH verified effort (`rpe` / `too_easy`) OR verified volume (`completedSets` / `actualCount`) -> `maintain_insufficient_data`.
 *    - Clean/solid execution + pain <= 2 + appropriate intensity (RPE <= 7.5 or `too_easy`) + verified volume -> `small_progression`.
 *    - Productive working effort (RPE 8–8.5, solid/clean, pain <= 2) -> `maintain`.
 */
export function evaluateExerciseProgression(
  exerciseOrId: ExerciseItem | string,
  logs: WorkoutLog[],
  asOfDate?: string
): ExerciseProgressionRecommendation {
  const exerciseId = typeof exerciseOrId === 'string' ? exerciseOrId : exerciseOrId.id;
  const meta = getExerciseMetadata(exerciseOrId);
  const isConservative = Boolean(
    meta.conservativeProgression === true || exerciseId === 'back_jefferson_curl'
  );
  const isTimedExercise =
    typeof exerciseOrId !== 'string' ? Boolean(exerciseOrId.isTimed) : false;

  const exposures = extractVerifiedExerciseExposures(exerciseId, logs, asOfDate);

  if (exposures.length === 0) {
    return {
      exerciseId,
      action: 'maintain_insufficient_data',
      isConservativeRule: isConservative,
      evidenceSessionsCount: 0,
      lastPerformedDate: null,
      lastRpe: null,
      lastPainRating: null,
      lastExecutionQuality: null,
      lastActualCount: null,
      lastCompletedSets: null,
      suggestionHr: isConservative
        ? 'Konzervativni start: vlastita težina, spori tempo 4-2-4 i strogo bezbolni opseg.'
        : 'Zadrži zadani plan i zabilježi stvarne serije/ponavljanja i RPE za buduću progresiju.',
      reasonHr: 'Nema prethodno potvrđenog zapisa ove vježbe u povijesti treninga.',
    };
  }

  const latest = exposures[0];
  const baseFields = {
    exerciseId,
    isConservativeRule: isConservative,
    evidenceSessionsCount: exposures.length,
    lastPerformedDate: latest.dateKey,
    lastRpe: latest.rpe,
    lastPainRating: latest.painRating,
    lastExecutionQuality: latest.executionQuality,
    lastActualCount: latest.actualCount,
    lastCompletedSets: latest.completedSets,
  };

  // =========================================================================
  // SEPARATE ULTRA-CONSERVATIVE RULE FOR JEFFERSON CURL & SENSITIVE EXERCISES
  // =========================================================================
  if (isConservative) {
    const hasPainOrStrain =
      (latest.painRating !== null && latest.painRating >= 2) ||
      latest.executionQuality === 'compromised' ||
      latest.difficultyFeedback === 'too_hard' ||
      (latest.rpe !== null && latest.rpe >= 7.5) ||
      hasRelevantSoreArea(latest.soreAreas, meta);

    if (hasPainOrStrain) {
      return {
        ...baseFields,
        action: 'hold_or_regress',
        suggestionHr:
          'Zadrži ili smanji opseg pokreta (bez opterećenja); po potrebi napravi regresiju na Cat-Cow.',
        reasonHr:
          'Konzervativno pravilo za Jefferson Curl: zabilježena je ukočenost/bol, viši RPE ili osjetljivost leđa.',
      };
    }

    const recentThree = exposures.slice(0, 3);
    const hasThreeCleanLowRpe =
      recentThree.length >= 3 &&
      recentThree.every(
        e =>
          e.painRating === 1 &&
          e.executionQuality !== 'compromised' &&
          e.difficultyFeedback !== 'too_hard' &&
          e.rpe !== null &&
          e.rpe <= 6.5 &&
          (e.completedSets !== null || e.actualCount !== null)
      );

    const spanDays =
      recentThree.length >= 3
        ? daysBetweenDateKeys(recentThree[recentThree.length - 1].dateKey, recentThree[0].dateKey)
        : 0;

    if (hasThreeCleanLowRpe && spanDays >= 14) {
      return {
        ...baseFields,
        action: 'small_progression',
        suggestionHr:
          'Mikro-progresija kontrole: zadrži vlastitu težinu i 6–8 ponavljanja, dodaj 1s duži mirni izdah u donjoj točki bez forsiranja dubine.',
        reasonHr:
          'Konzervativno pravilo: 3 uzastopne potpuno bezbolne sesije (bol 1/5, RPE ≤ 6.5) kroz najmanje 14 dana.',
      };
    }

    return {
      ...baseFields,
      action: 'maintain',
      suggestionHr:
        'Zadrži vlastitu težinu, 2×6–8 ponavljanja i tempo 4-2-4 bez dodavanja opterećenja.',
      reasonHr:
        'Konzervativno pravilo za Jefferson Curl: progresija se predlaže tek nakon ≥3 potpuno bezbolne sesije niskog RPE-a kroz ≥14 dana.',
    };
  }

  // =========================================================================
  // GENERAL EVIDENCE-BASED PROGRESSION RULES
  // =========================================================================
  const hasNegativeSignal =
    (latest.painRating !== null && latest.painRating >= 3) ||
    latest.executionQuality === 'compromised' ||
    latest.difficultyFeedback === 'too_hard' ||
    (latest.rpe !== null && latest.rpe >= 9) ||
    hasRelevantSoreArea(latest.soreAreas, meta);

  if (hasNegativeSignal) {
    return {
      ...baseFields,
      action: 'hold_or_regress',
      suggestionHr:
        'Zadrži isto opterećenje, smanji za 1 seriju ili odaberi lakšu regresiju dok se tehnika i oporavak ne stabiliziraju.',
      reasonHr:
        'Zadnja izvedba imala je visok napor (RPE ≥ 9 / teško), kompromitiranu tehniku ili pojačanu osjetljivost/bol.',
    };
  }

  const hasVerifiedVolume = latest.completedSets !== null || latest.actualCount !== null;
  const hasEffortSignal = latest.rpe !== null || latest.difficultyFeedback === 'too_easy';

  if (!hasVerifiedVolume || !hasEffortSignal) {
    return {
      ...baseFields,
      action: 'maintain_insufficient_data',
      suggestionHr:
        'Zadrži trenutni plan — unesi stvarne serije/ponavljanja i RPE kako bi sustav mogao pouzdano predložiti pomak.',
      reasonHr:
        'Nedovoljno zabilježenih podataka (nedostaje stvarni volumen ili RPE/intenzitet) — progresija se nikad ne nagađa.',
    };
  }

  const readyForSmallStep =
    (latest.painRating === null || latest.painRating <= 2) &&
    latest.executionQuality !== 'compromised' &&
    latest.difficultyFeedback !== 'too_hard' &&
    ((latest.rpe !== null && latest.rpe <= 7.5) || latest.difficultyFeedback === 'too_easy');

  if (readyForSmallStep) {
    let suggestionHr: string;
    if (meta.activityType === 'mobility') {
      suggestionHr =
        'Mali pomak kontrole: zadrži bezbolan opseg i dodaj 1–2s aktivne zadrške u krajnjoj točki pokreta.';
    } else if (isTimedExercise || latest.isTimed) {
      suggestionHr =
        'Mali pomak: produži kvalitetan izdržaj za +5s po seriji uz mirno disanje i neutralnu kralježnicu.';
    } else if (latest.completedSets !== null && latest.completedSets <= 2) {
      suggestionHr =
        'Mali pomak: zadrži isti broj ponavljanja uz 1s pauzu u teškoj točki ili dodaj +1 čistu seriju.';
    } else {
      suggestionHr =
        'Mali pomak: dodaj +1–2 čista ponavljanja po seriji ili uspori ekscentričnu fazu (tempo 3-1-1).';
    }

    return {
      ...baseFields,
      action: 'small_progression',
      suggestionHr,
      reasonHr: `Kvalitetna izvedba bez jake boli (${latest.rpe !== null ? `RPE ${latest.rpe}` : 'lagan osjećaj'}) uz potvrđen stvarni volumen.`,
    };
  }

  return {
    ...baseFields,
    action: 'maintain',
    suggestionHr:
      'Zadrži trenutni broj serija i ponavljanja — cilj je učvrstiti kontrolu na ovom intenzitetu.',
    reasonHr: `Zadnja izvedba bila je u produktivnoj zoni napora (${latest.rpe !== null ? `RPE ${latest.rpe}` : 'taman'}) — zadrži razinu prije sljedećeg pomaka.`,
  };
}

/**
 * Evaluates all exercises in a DailyWorkout and attaches concise, transparent progressionNotes
 * ONLY when real historical evidence exists (never overwriting conservative safety notes blindly).
 */
export function applyTransparentProgressionToWorkout(
  workout: DailyWorkout,
  logs: WorkoutLog[],
  asOfDate?: string
): {
  workout: DailyWorkout;
  recommendations: Record<string, ExerciseProgressionRecommendation>;
} {
  const recommendations: Record<string, ExerciseProgressionRecommendation> = {};

  const annotateExercise = (ex: ExerciseItem): ExerciseItem => {
    const rec = evaluateExerciseProgression(ex, logs, asOfDate);
    recommendations[ex.id] = rec;

    // Only attach dynamic history note when we have verified past exposure or conservative guidance
    if (rec.evidenceSessionsCount === 0) {
      return ex;
    }

    const prefix =
      rec.action === 'small_progression'
        ? '↑ Progresija: '
        : rec.action === 'hold_or_regress'
        ? '↓ Oprez/Regresija: '
        : rec.action === 'maintain'
        ? '→ Zadrži: '
        : '• Plan: ';

    const existingNote = ex.progressionNote ? `${ex.progressionNote} · ` : '';
    return {
      ...ex,
      progressionNote: `${existingNote}${prefix}${rec.suggestionHr}`,
    };
  };

  const updatedExercises = workout.exercises.map(annotateExercise);
  const byId = new Map(updatedExercises.map(ex => [ex.id, ex]));

  const updatedSections = workout.sections?.map(sec => ({
    ...sec,
    exercises: sec.exercises.map(ex => byId.get(ex.id) ?? annotateExercise(ex)),
  }));

  return {
    workout: {
      ...workout,
      exercises: updatedExercises,
      sections: updatedSections,
    },
    recommendations,
  };
}
