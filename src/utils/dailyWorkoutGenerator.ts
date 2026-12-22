import {
  AdaptiveRecommendation,
  DailyReadiness,
  DailyWorkout,
  ExerciseItem,
  ReadinessLevel,
  TataWorkoutMode,
  UserProgression,
  WorkoutLog,
} from '../types/workout';
import {
  BENCHMARK_WORKOUT_TEMPLATE,
  RECOVERY_CHOICE_TEMPLATE,
  SPINE_HIP_RESILIENCE_TEMPLATE,
  getWorkoutDatabase,
} from '../data/workouts';
import {
  DEFAULT_USER_EQUIPMENT,
  normalizeUserEquipmentInventory,
} from '../data/exerciseCatalog';
import { getZagrebYesterdayDateString } from './dateUtils';
import { getDailyActivityStatus } from './dailyActivityStatus';
import {
  adaptWorkoutForOwnedEquipment,
  computeAdaptiveRecommendation,
} from './trainingQueueEngine';
import { applyTransparentProgressionToWorkout } from './exerciseProgression';
import {
  computeBenchmarkScaling,
  enforceBenchmarkPushupConstraintsOnWorkout,
} from './benchmarkProgression';

export interface BackWorkoutStatus {
  daysSince: number | null;     // broj dana od zadnjeg treninga kralježnice i kukova
  isOverdue: boolean;           // true ako je prošlo > 7 dana
  daysRemaining: number;        // koliko dana preostaje do preporučene obnove protokola
  lastDateStr: string | null;   // datum zadnjeg odrađenog protokola
}

export interface BenchmarkScheduleStatus {
  daysSince: number | null;
  isDue: boolean;
  isCompletedToday: boolean;
  shouldRunToday: boolean;            // True SAMO ako je due + Zelena zona + nije već odrađeno danas
  isDeferredWaitingForGreen: boolean; // True ako je vrijeme za test, ali čeka Zeleni dan
  daysUntilNext: number;
  lastDateStr: string | null;
}

const BENCHMARK_INTERVAL_DAYS = 28; // cca jednom mjesečno

/**
 * Equipment-free rest-day fallback. It keeps the rest-day logging action but never
 * exposes walking or floor-mobility exercises that may require unavailable equipment.
 */
export function getEquipmentFreeRestDayWorkout(dateKey: string): DailyWorkout {
  const restDayExercise: ExerciseItem = RECOVERY_CHOICE_TEMPLATE.exercises.find(
    exercise => exercise.id === 'rec_rest_day_log'
  ) || {
    id: 'rec_rest_day_log',
    name: 'Potpuni mirni odmor',
    croatianName: 'Evidentiraj dan odmora',
    sets: 1,
    reps: 'Dan odmora',
    description: 'Evidentiraj dan odmora. Red treninga ostaje sačuvan.',
    backFriendlyTip: 'Odmor je valjana odluka kada nema sigurne izvedive aktivnosti.',
    targetMuscles: ['Regeneracija'],
  };
  return {
    ...RECOVERY_CHOICE_TEMPLATE,
    id: `equipment_free_rest_${dateKey}`,
    dateKey,
    title: 'Dan odmora – bez potrebne opreme',
    tagline: 'Nema sigurne izvedive aktivnosti s trenutačnom opremom',
    durationMin: 0,
    exercises: [restDayExercise],
    sections: undefined,
    microExercises: [],
    description: 'Nijedna aktivna varijanta treninga nije potpuno izvediva s trenutačno dostupnom opremom. Evidentiraj dan odmora; red treninga ostaje sačuvan.',
    dadTip: 'Odmor je bolji izbor od prikazivanja vježbe koju ne možeš sigurno izvesti.',
    equipmentAdaptation: {
      isFeasible: true,
      unresolvedExerciseIds: [],
      unresolvedExerciseNames: [],
    },
  };
}


function diffDaysBetweenDates(laterDateStr: string, earlierDateStr: string): number {
  const [y1, m1, d1] = laterDateStr.split('-').map(Number);
  const [y2, m2, d2] = earlierDateStr.split('-').map(Number);
  const date1 = new Date(Date.UTC(y1, m1 - 1, d1));
  const date2 = new Date(Date.UTC(y2, m2 - 1, d2));
  return Math.max(0, Math.floor((date1.getTime() - date2.getTime()) / (1000 * 60 * 60 * 24)));
}

/**
 * Prati koliko je dana prošlo od zadnjeg protokola za kralježnicu i kukove (Spine & Hip Resilience)
 */
export function getDaysSinceLastBackWorkout(
  currentDateStr: string,
  workoutLogs: WorkoutLog[]
): BackWorkoutStatus {
  const backLogs = workoutLogs
    .filter(
      l =>
        (l.type === 'back_bulletproof' ||
          l.type === 'spine_thoracic' ||
          l.type === 'hip_mobility') &&
        l.status === 'completed' &&
        l.dateKey < currentDateStr
    )
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  if (backLogs.length === 0) {
    return {
      daysSince: null,
      isOverdue: true,
      daysRemaining: 0,
      lastDateStr: null,
    };
  }

  const lastLog = backLogs[0];
  const daysSince = diffDaysBetweenDates(currentDateStr, lastLog.dateKey);
  const isOverdue = daysSince > 7;
  const daysRemaining = Math.max(0, 7 - daysSince);

  return {
    daysSince,
    isOverdue,
    daysRemaining,
    lastDateStr: lastLog.dateKey,
  };
}

/**
 * Automatsko zakazivanje mjesečnog Benchmark testa izdržljivosti:
 * - Aktivira se otprilike jednom mjesečno (svakih 28 dana) ili za polazno mjerenje nakon min. 5 treninga.
 * - MORA biti u Zelenoj zoni spremnosti.
 * - Ako nije Zeleni dan, odgađa se i aktivira čim idući put bude Zeleni dan!
 */
export function getBenchmarkScheduleStatus(
  currentDateStr: string,
  progression: UserProgression,
  readinessLevel?: ReadinessLevel
): BenchmarkScheduleStatus {
  const history = [...(progression.benchmarkHistory || [])]
    .filter(b => b.dateKey <= currentDateStr)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  if (history.length === 0) {
    const isDue = progression.totalWorkoutsCompleted >= 5;
    const shouldRunToday = isDue && readinessLevel === 'green';
    const isDeferredWaitingForGreen = isDue && readinessLevel !== 'green';
    return {
      daysSince: null,
      isDue,
      isCompletedToday: false,
      shouldRunToday,
      isDeferredWaitingForGreen,
      daysUntilNext: isDue ? 0 : BENCHMARK_INTERVAL_DAYS,
      lastDateStr: null,
    };
  }

  const latest = history[0];
  const isCompletedToday = latest.dateKey === currentDateStr;
  const daysSince = diffDaysBetweenDates(currentDateStr, latest.dateKey);
  const isDue = !isCompletedToday && daysSince >= BENCHMARK_INTERVAL_DAYS;
  const shouldRunToday = isDue && readinessLevel === 'green';
  const isDeferredWaitingForGreen = isDue && readinessLevel !== 'green';
  const daysUntilNext = isCompletedToday
    ? BENCHMARK_INTERVAL_DAYS
    : Math.max(0, BENCHMARK_INTERVAL_DAYS - daysSince);

  return {
    daysSince,
    isDue,
    isCompletedToday,
    shouldRunToday,
    isDeferredWaitingForGreen,
    daysUntilNext,
    lastDateStr: latest.dateKey,
  };
}

/**
 * Kompatibilnost za provjeru tjednog protokola leđa
 */
export function hasCompletedBackRoutineThisWeek(
  currentDateStr: string,
  workoutLogs: WorkoutLog[]
): boolean {
  const status = getDaysSinceLastBackWorkout(currentDateStr, workoutLogs);
  return !status.isOverdue && status.daysSince !== null;
}

/**
 * TataFit 2.0 – Faza 2:
 * Generira dnevni trening zajedno s punim obrazloženjem iz Rolling Training Queuea
 * i Training Balance Enginea, bez fiksnih dana u tjednu, prisilnog odmora ili duga.
 */
export function getAdaptiveDailyPlan(
  dateStr: string,
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  readinessLevel?: ReadinessLevel,
  readiness?: DailyReadiness,
  preferredMode?: TataWorkoutMode
): { workout: DailyWorkout; recommendation: AdaptiveRecommendation } {
  const isHealthProfile = progression.preferences?.backInjuryAwareness !== false;
  const ownedEquipment = normalizeUserEquipmentInventory(
    progression.equipmentInventory ?? DEFAULT_USER_EQUIPMENT
  );
  const effectiveLevel = readiness?.level ?? readinessLevel;
  const backStatus = getDaysSinceLastBackWorkout(dateStr, workoutLogs);
  const benchmarkStatus = getBenchmarkScheduleStatus(dateStr, progression, effectiveLevel);
  const database = getWorkoutDatabase(progression, workoutLogs, dateStr);

  const recommendation = computeAdaptiveRecommendation({
    dateKey: dateStr,
    progression,
    workoutLogs,
    readiness,
    readinessLevel: effectiveLevel,
    preferredMode,
    benchmarkShouldRunToday: benchmarkStatus.shouldRunToday,
    backDaysSince: backStatus.daysSince,
  });

  let bestType = recommendation.recommendedWorkoutType;
  let selectedTemplate: DailyWorkout;

  if (bestType === 'recovery_choice') {
    selectedTemplate = RECOVERY_CHOICE_TEMPLATE;
  } else if (bestType === 'benchmark') {
    selectedTemplate = BENCHMARK_WORKOUT_TEMPLATE;
  } else if (bestType === 'back_bulletproof') {
    selectedTemplate =
      database.find(w => w.type === 'back_bulletproof') || SPINE_HIP_RESILIENCE_TEMPLATE;
  } else {
    selectedTemplate = database.find(w => w.type === bestType) || database[0];
  }

  const benchmarkScale = computeBenchmarkScaling(progression, workoutLogs, dateStr);
  let equipmentSafeTemplate = adaptWorkoutForOwnedEquipment(
    selectedTemplate,
    ownedEquipment,
    benchmarkScale
  );
  let finalRecommendation = recommendation;
  const equipmentFallback = equipmentSafeTemplate.equipmentAdaptation?.isFeasible === false;
  if (equipmentFallback) {
    bestType = 'recovery_choice';
    selectedTemplate = RECOVERY_CHOICE_TEMPLATE;
    equipmentSafeTemplate = adaptWorkoutForOwnedEquipment(selectedTemplate, ownedEquipment, benchmarkScale);
    if (equipmentSafeTemplate.equipmentAdaptation?.isFeasible === false) {
      equipmentSafeTemplate = getEquipmentFreeRestDayWorkout(dateStr);
    }
    finalRecommendation = {
      ...recommendation,
      recommendedWorkoutType: 'recovery_choice',
      recommendedSlot: null,
      recommendedRole: 'recovery',
      headlineHr: 'Oporavak ili Dan odmora (nedostupna oprema)',
      explanationHr: 'Odabrani trening nema potpunu kompatibilnu prilagodbu za tvoju opremu. Umjesto neizvedivog treninga prikazana je sigurna opcija oporavka; red treninga ostaje sačuvan.',
    };
  }

  let description = equipmentFallback
    ? 'Trening nije moguće sigurno sastaviti s trenutačno dostupnom opremom. Odabrana je opcija oporavka bez gubitka mjesta u redu treninga.'
    : equipmentSafeTemplate.description;
  if (!equipmentFallback && bestType === 'recovery_choice' && effectiveLevel === 'red') {
    description = isHealthProfile
      ? 'Niska spremnost danas — prioritet je smirivanje umora i živčanog sustava. Izaberi laganu mobilnost ili Dan odmora (+25 XP) bez ikakvog gubitka prioriteta u redu.'
      : 'Niska spremnost danas — prioritet je oporavak od iscrpljenosti. Izaberi laganu šetnju, mobilnost ili Dan odmora (+25 XP).';
  } else if (!equipmentFallback && bestType === 'benchmark') {
    const sinceLabel =
      benchmarkStatus.daysSince !== null
        ? `Prošlo je ${benchmarkStatus.daysSince} dana od zadnjeg testiranja.`
        : 'Vrijeme je za polazno mjerenje tvoje bazne snage i izdržljivosti.';
    description = `Zelena zona aktivirana — Automatski Mjesečni Benchmark Test! ${sinceLabel} Testiraš 4 usko definirane discipline (Wall Sit, Prednji Plank, Max Sklekovi i Prone W-Hold) s najmanje 3 min odmora između maksimalnih testova. Donosi do 120 XP proporcionalno valjanim testovima (XP Engine Lite).`;
  } else if (!equipmentFallback && (effectiveLevel === 'yellow' || readiness?.isVolumeReduced)) {
    description = `${recommendation.explanationHr} ${equipmentSafeTemplate.description}`;
  }

  const baseWorkout: DailyWorkout = {
    ...equipmentSafeTemplate,
    id: `${equipmentSafeTemplate.id}_${dateStr}`,
    dateKey: dateStr,
    description,
    isMandatoryBackRoutine: isHealthProfile && equipmentSafeTemplate.type === 'back_bulletproof',
  };

  const { workout: progressedWorkout } = applyTransparentProgressionToWorkout(
    baseWorkout,
    workoutLogs.filter(l => l.dateKey < dateStr),
    dateStr
  );

  const workout = enforceBenchmarkPushupConstraintsOnWorkout(progressedWorkout, benchmarkScale);

  return { workout, recommendation: finalRecommendation };
}

/**
 * Backward-compatible daily workout generator backed by Rolling Training Queue & Balance Engine.
 */
export function generateDailyWorkout(
  dateStr: string,
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  readinessLevel?: ReadinessLevel,
  readiness?: DailyReadiness
): DailyWorkout {
  return getAdaptiveDailyPlan(dateStr, progression, workoutLogs, readinessLevel, readiness).workout;
}

/**
 * Resolves the exact workout for ANY calendar date (past, today, or future).
 */
export function generateWorkoutForDate(
  targetDateStr: string,
  todayDateStr: string,
  progression: UserProgression,
  workoutLogs: WorkoutLog[],
  todayReadinessLevel?: ReadinessLevel
): DailyWorkout {
  const database = getWorkoutDatabase(progression, workoutLogs, targetDateStr);
  const dailyStatus = getDailyActivityStatus(workoutLogs, targetDateStr);
  const completedLog = dailyStatus.primaryLog?.status === 'completed' ? dailyStatus.primaryLog : null;

  if (completedLog) {
    let matched: DailyWorkout | undefined;
    if (completedLog.type === 'benchmark') {
      matched = BENCHMARK_WORKOUT_TEMPLATE;
    } else if (completedLog.type === 'back_bulletproof') {
      matched = database.find(w => w.type === 'back_bulletproof') || SPINE_HIP_RESILIENCE_TEMPLATE;
    } else if (completedLog.type === 'recovery_choice') {
      matched = RECOVERY_CHOICE_TEMPLATE;
    } else {
      matched = database.find(w => w.id === completedLog.workoutId || w.type === completedLog.type);
    }

    if (matched) {
      return {
        ...matched,
        id: completedLog.workoutId,
        dateKey: targetDateStr,
        title: completedLog.title || matched.title,
        type: completedLog.type || matched.type,
      };
    }
  }

  if (targetDateStr === todayDateStr) {
    return generateDailyWorkout(todayDateStr, progression, workoutLogs, todayReadinessLevel);
  }

  if (targetDateStr < todayDateStr) {
    const logsBefore = workoutLogs.filter(l => l.dateKey < targetDateStr);
    const scopedProgression: UserProgression = {
      ...progression,
      benchmarkHistory: (progression.benchmarkHistory || []).filter(b => b.dateKey < targetDateStr),
    };
    let readinessForDate = progression.readinessHistory?.[targetDateStr]?.level;

    const yesterdayStr = getZagrebYesterdayDateString(todayDateStr);
    if (targetDateStr === yesterdayStr && !readinessForDate && todayReadinessLevel === 'green') {
      const todayPlanned = generateDailyWorkout(todayDateStr, progression, workoutLogs, todayReadinessLevel);
      if (todayPlanned.type === 'benchmark') {
        readinessForDate = 'green';
      }
    }

    return generateDailyWorkout(targetDateStr, scopedProgression, logsBefore, readinessForDate);
  }

  // Future date preview
  return generateDailyWorkout(targetDateStr, progression, workoutLogs, undefined);
}
