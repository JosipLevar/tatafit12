import {
  DailyWorkout,
  ExerciseItem,
  ExerciseMetadata,
  ExerciseProgressionRecommendation,
  WorkoutLog,
} from '../types/workout';
import { getExerciseMetadata } from '../data/exerciseCatalog';
import { dedupeWorkoutLogsByCanonicalIdentity } from './workoutLogSanitizer';

export interface VerifiedExerciseExposure {
  dateKey: string;
  completedSets: number | null;
  actualCount: number | null;
  /** Strictly exercise-level RPE from `PerformedExerciseRecord.rpe`; NEVER copied from session `log.rpe`. */
  rpe: number | null;
  /** Session-level RPE kept strictly separate from exercise-level RPE (context/safety only). */
  sessionRpe: number | null;
  /** Strictly exercise-level quality (`clean` | `solid` | `compromised`); `null` when not explicitly recorded. */
  executionQuality: 'clean' | 'solid' | 'compromised' | null;
  /** Strictly exercise-level explicitly confirmed pain rating (1–5); NEVER inferred from default session painRating=1. */
  exercisePainRating: number | null;
  /** Global session pain rating (1–5); used ONLY as conservative stop/regress signal, never as pain-free confirmation. */
  sessionPainRating: number | null;
  difficultyFeedback?: 'too_easy' | 'just_right' | 'too_hard';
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
    meta.primaryCategory === 'hip_dominant' ||
    meta.primaryCategory === 'unilateral_lower_body' ||
    meta.primaryCategory === 'knee_dominant' ||
    meta.primaryCategory === 'gluteus' ||
    meta.secondaryCategories.some(
      contribution =>
        (contribution.category === 'hip_mobility' ||
          contribution.category === 'hip_dominant') &&
        contribution.weight >= 0.3
    );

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

  // The completion modal explicitly offers knee and foot/Achilles soreness chips.
  // These must affect progression for exercises that load those regions.
  const touchesKnee =
    meta.primaryCategory === 'knee_dominant' ||
    meta.primaryCategory === 'unilateral_lower_body' ||
    meta.secondaryCategories.some(
      contribution =>
        (contribution.category === 'knee_dominant' ||
          contribution.category === 'unilateral_lower_body') &&
        contribution.weight >= 0.3
    );

  if (touchesKnee && /(koljen|knee)/i.test(joined)) return true;

  const footCategories = new Set(['calves', 'tibialis', 'foot_strength']);
  const touchesFootOrAchilles =
    footCategories.has(meta.primaryCategory) ||
    meta.secondaryCategories.some(
      contribution =>
        footCategories.has(contribution.category) && contribution.weight >= 0.3
    );

  if (touchesFootOrAchilles && /(stopal|ahilov|gležanj|ankle|foot|achilles|calf)/i.test(joined)) {
    return true;
  }

  return false;
}

/**
 * Extracts strictly verified historical exposures of `targetExerciseId` from workout logs.
 *
 * Strict Integrity Rules (Phase 3 + Corrective Phase 3.1):
 * - Only `status === 'completed'` workout logs are inspected.
 * - For structured v2 logs (`performedExercises` present):
 *   - ONLY records where `rec.status === 'completed'` AND `rec.exerciseId === targetExerciseId` count.
 *   - `skipped`, `unconfirmed`, and `replaced` records are NEVER credited.
 *   - If an exercise was replaced (`originalExerciseId === targetExerciseId`), progression credit
 *     goes ONLY to the replacement exercise ID, NEVER to the original exercise ID.
 * - NEVER copies session `log.rpe` into exercise-level `rpe`! If `rec.rpe` is missing, `rpe` MUST remain `null`.
 * - NEVER treats default session `log.painRating === 1` as confirmed exercise-level pain-free execution;
 *   `exercisePainRating` comes strictly from `rec.painRating`, while `sessionPainRating` is kept separate.
 * - NEVER fabricates `completedSets` from `plannedSets` or `executionQuality` when absent.
 */
export function extractVerifiedExerciseExposures(
  targetExerciseId: string,
  logs: WorkoutLog[],
  asOfDate?: string
): VerifiedExerciseExposure[] {
  const exposures: VerifiedExerciseExposure[] = [];

  const sortedLogs = dedupeWorkoutLogsByCanonicalIdentity(logs).filter(
    l => l.status === 'completed' && (!asOfDate || l.dateKey <= asOfDate)
  );

  for (const log of sortedLogs) {
    // Explicit session confirmation without exercise tracking provides zero per-exercise evidence
    if (log.sessionConfirmedWithoutExerciseTracking === true) {
      continue;
    }

    const sessionRpe =
      typeof log.rpe === 'number' && !Number.isNaN(log.rpe) ? log.rpe : null;
    const sessionPainRating =
      typeof log.painRating === 'number' && !Number.isNaN(log.painRating) ? log.painRating : null;
    const soreAreas = Array.isArray(log.metrics?.soreAreas) ? log.metrics!.soreAreas : [];

    if (Array.isArray(log.performedExercises) && log.performedExercises.length > 0) {
      for (const rec of log.performedExercises) {
        if (rec.status !== 'completed') continue;
        if (rec.exerciseId !== targetExerciseId) continue;

        // Phase 3.1: STRICTLY exercise-level RPE (NEVER fall back to log.rpe!)
        const exerciseRpe =
          typeof rec.rpe === 'number' && !Number.isNaN(rec.rpe) ? rec.rpe : null;

        // Phase 3.1: STRICTLY exercise-level confirmed pain rating (NEVER copy default session painRating!)
        const exercisePainRating =
          typeof rec.painRating === 'number' && !Number.isNaN(rec.painRating)
            ? rec.painRating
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
          rpe: exerciseRpe,
          sessionRpe,
          executionQuality: rec.executionQuality ?? null,
          exercisePainRating,
          sessionPainRating,
          difficultyFeedback: log.difficultyFeedback,
          soreAreas,
          isTimed: Boolean(rec.isTimed),
        });
      }
      continue;
    }

    // Legacy v1 log fallback: safe backward-compatible reading with NO fabricated exercise-level RPE, quality, or pain confirmation
    const wasSkipped =
      Array.isArray(log.skippedExerciseIds) && log.skippedExerciseIds.includes(targetExerciseId);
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
        rpe: null,
        sessionRpe,
        executionQuality: null,
        exercisePainRating: null,
        sessionPainRating,
        difficultyFeedback: log.difficultyFeedback,
        soreAreas,
        isTimed: false,
      });
    }
  }

  return exposures;
}

/**
 * Transparent, deterministic, evidence-strict progression evaluator for a single exercise (Phase 3.1).
 *
 * Rules:
 * 1. Missing verified history -> `maintain_insufficient_data`.
 * 2. Negative / stop / regress signals (conservative: EITHER exercise-level OR global session-level):
 *    - Conservative exercises (Jefferson Curl / `conservativeProgression: true`):
 *      exercisePainRating >= 2 OR sessionPainRating >= 2 OR compromised quality OR `too_hard`
 *      OR exerciseRpe >= 7.5 OR relevant back soreness -> `hold_or_regress`.
 *    - General exercises:
 *      exercisePainRating >= 3 OR sessionPainRating >= 3 OR compromised quality OR `too_hard`
 *      OR exerciseRpe >= 9 OR relevant joint soreness -> `hold_or_regress`.
 * 3. Positive progression (`small_progression`) NEVER fabricates or guesses from session defaults:
 *    - Requires explicit exercise-level `rpe` (session `log.rpe` and `difficultyFeedback === 'too_easy'` NEVER suffice).
 *    - Requires explicit `executionQuality` (`'clean'` or `'solid'`; `null` NEVER passes).
 *    - Requires explicit exercise-level confirmed pain-free rating (`exercisePainRating === 1`; default session `painRating === 1` NEVER suffices, and `exercisePainRating === 2` holds at `maintain`).
 *    - Requires verified volume (`completedSets` or `actualCount`).
 *    - For Jefferson Curl: requires >= 3 qualifying exposures over >= 14 days with explicit `exercisePainRating === 1`,
 *      no elevated `sessionPainRating`, `executionQuality` in (`clean`, `solid`), and `exerciseRpe <= 6.5`.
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
        : 'Zadrži zadani plan i zabilježi stvarne serije/ponavljanja, RPE i kvalitetu izvedbe za buduću progresiju.',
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
    lastPainRating: latest.exercisePainRating,
    lastExecutionQuality: latest.executionQuality,
    lastActualCount: latest.actualCount,
    lastCompletedSets: latest.completedSets,
  };

  // =========================================================================
  // SEPARATE ULTRA-CONSERVATIVE RULE FOR JEFFERSON CURL & SENSITIVE EXERCISES
  // =========================================================================
  if (isConservative) {
    const hasPainOrStrain =
      (latest.exercisePainRating !== null && latest.exercisePainRating >= 2) ||
      (latest.sessionPainRating !== null && latest.sessionPainRating >= 2) ||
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

    const latestHasExplicitEvidence =
      (latest.completedSets !== null || latest.actualCount !== null) &&
      latest.rpe !== null &&
      (latest.executionQuality === 'clean' || latest.executionQuality === 'solid') &&
      latest.exercisePainRating !== null;

    if (!latestHasExplicitEvidence) {
      return {
        ...baseFields,
        action: 'maintain_insufficient_data',
        suggestionHr:
          'Zadrži vlastitu težinu, 2×6–8 ponavljanja i tempo 4-2-4 — za procjenu napretka unesi RPE vježbe, kvalitetu izvedbe i potvrdu bezbolnosti.',
        reasonHr:
          'Konzervativno pravilo za Jefferson Curl: nedostaju eksplicitni podaci na razini vježbe (RPE, kvaliteta izvedbe ili potvrda bezbolnosti) — nikad se ne pretpostavlja napredak.',
      };
    }

    const recentThree = exposures.slice(0, 3);
    const hasThreeExplicitCleanPainFreeLowRpe =
      recentThree.length >= 3 &&
      recentThree.every(
        e =>
          e.exercisePainRating === 1 &&
          (e.sessionPainRating === null || e.sessionPainRating === 1) &&
          (e.executionQuality === 'clean' || e.executionQuality === 'solid') &&
          e.difficultyFeedback !== 'too_hard' &&
          e.rpe !== null &&
          e.rpe <= 6.5 &&
          (e.completedSets !== null || e.actualCount !== null)
      );

    const spanDays =
      recentThree.length >= 3
        ? daysBetweenDateKeys(recentThree[recentThree.length - 1].dateKey, recentThree[0].dateKey)
        : 0;

    if (hasThreeExplicitCleanPainFreeLowRpe && spanDays >= 14) {
      return {
        ...baseFields,
        action: 'small_progression',
        suggestionHr:
          'Mikro-progresija kontrole: zadrži vlastitu težinu i 6–8 ponavljanja, dodaj 1s duži mirni izdah u donjoj točki bez forsiranja dubine.',
        reasonHr:
          'Konzervativno pravilo: 3 uzastopne eksplicitno potvrđene bezbolne sesije (vježba bol 1/5, kvaliteta čisto/solidno, RPE ≤ 6.5) kroz najmanje 14 dana.',
      };
    }

    return {
      ...baseFields,
      action: 'maintain',
      suggestionHr:
        'Zadrži vlastitu težinu, 2×6–8 ponavljanja i tempo 4-2-4 bez dodavanja opterećenja.',
      reasonHr:
        'Konzervativno pravilo za Jefferson Curl: progresija se predlaže tek nakon ≥3 eksplicitno potvrđene bezbolne sesije niskog RPE-a kroz ≥14 dana.',
    };
  }

  // =========================================================================
  // GENERAL EVIDENCE-BASED PROGRESSION RULES (STRICT PHASE 3.1 INTEGRITY)
  // =========================================================================
  const hasNegativeSignal =
    (latest.exercisePainRating !== null && latest.exercisePainRating >= 3) ||
    (latest.sessionPainRating !== null && latest.sessionPainRating >= 3) ||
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

  // Phase 3.1.1: Explicit mild pain (2/5) NEVER allows positive progression — hold at current level
  if (latest.exercisePainRating === 2) {
    return {
      ...baseFields,
      action: 'maintain',
      suggestionHr:
        'Zadrži postojeću razinu bez povećanja opterećenja ili ponavljanja dok izvedba ne bude potpuno bezbolna (1/5).',
      reasonHr:
        'Prijavljena je blaga bol tijekom vježbe (2/5) — pozitivna progresija se ne predlaže dok ne potvrdiš bezbolnu izvedbu (1/5).',
    };
  }

  const hasVerifiedVolume = latest.completedSets !== null || latest.actualCount !== null;
  const hasExerciseRpe = latest.rpe !== null;
  const hasExplicitQuality =
    latest.executionQuality === 'clean' || latest.executionQuality === 'solid';
  const hasConfirmedPainStatus = latest.exercisePainRating !== null;

  if (!hasVerifiedVolume || !hasExerciseRpe || !hasExplicitQuality || !hasConfirmedPainStatus) {
    return {
      ...baseFields,
      action: 'maintain_insufficient_data',
      suggestionHr:
        'Zadrži trenutni plan — unesi stvarne serije/ponavljanja, RPE vježbe, kvalitetu izvedbe i status bezbolnosti za pouzdanu progresiju.',
      reasonHr:
        'Nedovoljno eksplicitnih podataka na razini vježbe (volumen, RPE vježbe, kvaliteta izvedbe ili potvrda boli) — progresija se nikad ne nagađa iz sesijskih zadanih vrijednosti.',
    };
  }

  const readyForSmallStep =
    latest.exercisePainRating === 1 &&
    (latest.sessionPainRating === null || latest.sessionPainRating <= 2) &&
    (latest.executionQuality === 'clean' || latest.executionQuality === 'solid') &&
    latest.difficultyFeedback !== 'too_hard' &&
    latest.rpe! <= 7.5;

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
      reasonHr: `Eksplicitno potvrđena kvalitetna izvedba (${latest.executionQuality}, RPE ${latest.rpe}, bol ${latest.exercisePainRating}/5) uz potvrđen stvarni volumen.`,
    };
  }

  return {
    ...baseFields,
    action: 'maintain',
    suggestionHr:
      'Zadrži trenutni broj serija i ponavljanja — cilj je učvrstiti kontrolu na ovom intenzitetu.',
    reasonHr: `Zadnja izvedba bila je u produktivnoj zoni napora (RPE ${latest.rpe}, ${latest.executionQuality}) — zadrži razinu prije sljedećeg pomaka.`,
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

    // Only attach dynamic history note when we have verified past exposure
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

  // Annotate section copies independently. Sections may intentionally carry a different
  // prescription for the same exercise ID (e.g. a shortened block); reusing the main-list
  // object by ID would silently overwrite those sets/reps/load details.
  const updatedSections = workout.sections?.map(sec => ({
    ...sec,
    exercises: sec.exercises.map(annotateExercise),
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
