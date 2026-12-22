import { getZagrebDateString, isValidDateKey } from './dateUtils';
import {
  BenchmarkEffectiveQuality,
  BenchmarkResult,
  BenchmarkStopReason,
  BenchmarkTestAssessment,
  BenchmarkTestId,
  BenchmarkTestQuality,
  DailyWorkout,
  ExerciseItem,
  InclineHeightPreset,
  PerformedExerciseRecord,
  PerformedSetLoad,
  PushupCalibrationExecutionQuality,
  PushupRegressionCalibration,
  UserProgression,
  WorkoutLog,
} from '../types/workout';
import type { TodayState } from './storage';
import {
  getCanonicalWorkoutLogIdentity,
  sanitizeExercisePainEvent,
} from './workoutLogSanitizer';

// ============================================================================
// Benchmark 2.0 Constants, Protocol Metadata & Labels
// ============================================================================

export const BENCHMARK_TEST_IDS: readonly BenchmarkTestId[] = [
  'bench_wall_sit',
  'bench_plank',
  'bench_max_pushups',
  'bench_upper_back_hold',
] as const;

export const BENCHMARK_TEST_QUALITIES: readonly BenchmarkTestQuality[] = [
  'valid',
  'submaximal',
  'pain_stopped',
  'modified',
  'not_performed',
] as const;

export const BENCHMARK_STOP_REASONS: readonly BenchmarkStopReason[] = [
  'technical_limit',
  'voluntary_stop',
  'pain',
  'setup_problem',
  'other',
] as const;

export const BENCHMARK_QUALITY_LABELS_HR: Record<BenchmarkEffectiveQuality, string> = {
  valid: 'Valjan test',
  submaximal: 'Submaksimalan',
  pain_stopped: 'Prekinuto zbog boli',
  modified: 'Modificirano',
  not_performed: 'Nije odrađeno',
  legacy_unverified: 'Stari zapis (kvaliteta nije evidentirana)',
};

export const BENCHMARK_STOP_REASON_LABELS_HR: Record<BenchmarkStopReason, string> = {
  technical_limit: 'Tehnički limit / pad forme',
  voluntary_stop: 'Dobrovoljni prekid prije limita',
  pain: 'Bol ili nelagoda',
  setup_problem: 'Problem s podlogom / uvjetima',
  other: 'Drugi razlog',
};

export const BENCHMARK_PROTOCOL_GUIDANCE = {
  warmup: 'Kratko zagrijavanje 3–5 min (lagana mobilnost kukova, ramena i kralježnice, bez zamaranja).',
  restBetweenTests: 'Obavezno najmanje 3 minute (180 s) pauze između maksimalnih testova.',
  readiness: 'Testiraj se odmoran (po mogućnosti na ZELENI dan spremnosti) kako bi rezultati bili usporedivi.',
  consistency: 'Koristi istu podlogu, isti kut zgloba, isti standard forme i isti način mjerenja pri svakom testiranju.',
  stopRule: 'Prekini čim forma popusti ili se pojavi bol. Djelomični, modificirani ili bolni pokušaji NE ulaze u skaliranje.',
} as const;

export interface BenchmarkTestMeta {
  id: BenchmarkTestId;
  field: 'wallSitSeconds' | 'plankSeconds' | 'maxPushups' | 'upperBackHoldSeconds';
  title: string;
  shortLabel: string;
  unit: 's' | 'pon.';
  isTimed: boolean;
  restMinSeconds: number;
  maxSanityValue: number;
  whatItMeasures: string;
  whatItDoesNotProve: string;
  protocolSummary: string;
  stopCriteria: string;
}

export const BENCHMARK_TEST_META: Record<BenchmarkTestId, BenchmarkTestMeta> = {
  bench_wall_sit: {
    id: 'bench_wall_sit',
    field: 'wallSitSeconds',
    title: 'Wall Sit (izometrija kvadricepsa)',
    shortLabel: 'Wall Sit',
    unit: 's',
    isTimed: true,
    restMinSeconds: 180,
    maxSanityValue: 600,
    whatItMeasures: 'Mjeri izometrijsku izdržljivost kvadricepsa pod 90° u kukovima i koljenima.',
    whatItDoesNotProve:
      'Ne dokazuje snagu dinamičkog čučnja, split čučnja, gluteusa niti cijelog donjeg lanca.',
    protocolSummary:
      'Leđa ravno uz zid, kukovi i koljena pod 90°, ruke uz tijelo ili na prsima (ne na bedrima). Mjeri čistu izometriju.',
    stopCriteria:
      'Prekini čim kukovi kliznu iz 90°, osloniš ruke na noge ili osjetiš bol u koljenu/kuku/leđima.',
  },
  bench_plank: {
    id: 'bench_plank',
    field: 'plankSeconds',
    title: 'Prednji Plank na podlakticama',
    shortLabel: 'Plank',
    unit: 's',
    isTimed: true,
    restMinSeconds: 180,
    maxSanityValue: 600,
    whatItMeasures: 'Mjeri izometrijsku anti-ekstenzijsku izdržljivost prednjeg trupa.',
    whatItDoesNotProve:
      'Ne mjeri bočnu stabilnost (Side Plank), rotacijsku kontrolu (Dead Bug) niti izdržljivost ramena u Beast Holdu.',
    protocolSummary:
      'Laktovi točno ispod ramena, ravna linija od glave do peta, zdjelica neutralna, disanje mirno bez zadržavanja daha.',
    stopCriteria:
      'Prekini čim donja leđa propadnu, kukovi odu visoko ili se pojavi napetost/bol u lumbalnom dijelu.',
  },
  bench_max_pushups: {
    id: 'bench_max_pushups',
    field: 'maxPushups',
    title: 'Maksimalni čisti sklekovi (AMRAP)',
    shortLabel: 'Sklekovi',
    unit: 'pon.',
    isTimed: false,
    restMinSeconds: 180,
    maxSanityValue: 200,
    whatItMeasures: 'Mjeri izdržljivost snage u standardnom horizontalnom potisku (skleku).',
    whatItDoesNotProve:
      'Ne mjeri vertikalni potisak (Pike sklekovi) niti izoliranu snagu tricepsa na propadanjima (Dips).',
    protocolSummary:
      'Jedna neprekinuta serija čistih sklekova s istom postavkom (pod ili ručke), prsa do punog opsega i kontroliran potisak bez pauze dulje od 2s.',
    stopCriteria:
      'Broji samo čista ponavljanja — stani čim kukovi propadnu, opseg se skrati ili osjetiš bol u ramenu/zapešću.',
  },
  bench_upper_back_hold: {
    id: 'bench_upper_back_hold',
    field: 'upperBackHoldSeconds',
    title: 'Prone W-Hold (gornja leđa)',
    shortLabel: 'W-Hold',
    unit: 's',
    isTimed: true,
    restMinSeconds: 180,
    maxSanityValue: 600,
    whatItMeasures: 'Mjeri izometrijsku izdržljivost lopatičnih mišića i gornjih leđa u ležećem položaju na prsima bez vanjskog opterećenja.',
    whatItDoesNotProve:
      'Ne mjeri pravu snagu povlačenja (veslanja), bicepsa, prsa niti zatvoreno-lančanog podnog mosta laktovima — služi isključivo za praćenje i usporedbu napretka bez automatskog skaliranja vježbi.',
    protocolSummary:
      'Lezi na prsa, čelo osloni na smotani ručnik, ruke podigni od poda u položaju slova W uz stabilan stisak lopatica.',
    stopCriteria:
      'Prekini čim laktovi/dlanovi padnu prema podu, ramena odu prema ušima ili se pojavi bol u vratu/donjim leđima.',
  },
};

// ============================================================================
// Validation & Sanitization Helpers
// ============================================================================

const ALLOWED_BENCHMARK_QUALITIES = new Set<string>([
  ...BENCHMARK_TEST_QUALITIES,
  'legacy_unverified',
]);
const ALLOWED_STOP_REASONS = new Set<string>(BENCHMARK_STOP_REASONS);

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function roundToFive(n: number): number {
  return Math.round(n / 5) * 5;
}

export function sanitizeBenchmarkTestAssessment(
  raw: unknown
): BenchmarkTestAssessment | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.quality !== 'string' || !ALLOWED_BENCHMARK_QUALITIES.has(obj.quality)) {
    return undefined;
  }
  const quality = obj.quality as BenchmarkEffectiveQuality;
  const stopReason =
    typeof obj.stopReason === 'string' && ALLOWED_STOP_REASONS.has(obj.stopReason)
      ? (obj.stopReason as BenchmarkStopReason)
      : undefined;
  const note =
    typeof obj.note === 'string' && obj.note.trim().length > 0
      ? obj.note.trim().slice(0, 300)
      : undefined;
  const painEvent =
    obj.painEvent !== undefined ? sanitizeExercisePainEvent(obj.painEvent) || undefined : undefined;

  return {
    quality,
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(painEvent !== undefined ? { painEvent } : {}),
  };
}

export function sanitizeBenchmarkResult(raw: unknown): BenchmarkResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const dateKey = typeof obj.dateKey === 'string' ? obj.dateKey.trim() : '';
  if (!isValidDateKey(dateKey)) return null;

  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 128)
      : `bench_${dateKey}`;

  const parseValue = (v: unknown, max: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
    return clamp(Math.round(v), 0, max);
  };

  const wallSitSeconds = parseValue(
    obj.wallSitSeconds,
    BENCHMARK_TEST_META.bench_wall_sit.maxSanityValue
  );
  const plankSeconds = parseValue(
    obj.plankSeconds,
    BENCHMARK_TEST_META.bench_plank.maxSanityValue
  );
  const maxPushups =
    obj.maxPushups !== undefined
      ? parseValue(obj.maxPushups, BENCHMARK_TEST_META.bench_max_pushups.maxSanityValue)
      : undefined;
  const upperBackHoldSeconds =
    obj.upperBackHoldSeconds !== undefined
      ? parseValue(
          obj.upperBackHoldSeconds,
          BENCHMARK_TEST_META.bench_upper_back_hold.maxSanityValue
        )
      : undefined;
  const hipMobilityScore =
    typeof obj.hipMobilityScore === 'number' && Number.isFinite(obj.hipMobilityScore)
      ? clamp(Math.round(obj.hipMobilityScore), 0, 10)
      : undefined;
  const notes = typeof obj.notes === 'string' ? obj.notes.slice(0, 1000) : '';

  let testAssessments: Partial<Record<BenchmarkTestId, BenchmarkTestAssessment>> | undefined;
  if (
    obj.testAssessments &&
    typeof obj.testAssessments === 'object' &&
    !Array.isArray(obj.testAssessments)
  ) {
    const rawMap = obj.testAssessments as Record<string, unknown>;
    const cleaned: Partial<Record<BenchmarkTestId, BenchmarkTestAssessment>> = {};
    for (const testId of BENCHMARK_TEST_IDS) {
      if (rawMap[testId] !== undefined) {
        const sanitized = sanitizeBenchmarkTestAssessment(rawMap[testId]);
        if (sanitized) {
          cleaned[testId] = sanitized;
        }
      }
    }
    if (Object.keys(cleaned).length > 0) {
      testAssessments = cleaned;
    }
  }

  return {
    id,
    dateKey,
    wallSitSeconds,
    plankSeconds,
    ...(maxPushups !== undefined ? { maxPushups } : {}),
    ...(upperBackHoldSeconds !== undefined ? { upperBackHoldSeconds } : {}),
    ...(hipMobilityScore !== undefined ? { hipMobilityScore } : {}),
    notes,
    ...(testAssessments !== undefined ? { testAssessments } : {}),
  };
}

export function sanitizeBenchmarkHistory(raw: unknown): BenchmarkResult[] {
  if (!Array.isArray(raw)) return [];
  const byDate = new Map<string, BenchmarkResult>();
  for (const item of raw) {
    const clean = sanitizeBenchmarkResult(item);
    if (!clean) continue;
    byDate.set(clean.dateKey, clean);
  }
  return sortBenchmarkHistory(Array.from(byDate.values()));
}

// ============================================================================
// Deterministic Shared Benchmark History Helpers
// ============================================================================

/**
 * Deterministic ascending sort by `dateKey` (oldest -> newest), tie-broken by `id`.
 * Never mutates the input array.
 */
export function sortBenchmarkHistory(history?: BenchmarkResult[]): BenchmarkResult[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  return [...history]
    .filter(item => Boolean(item && typeof item.dateKey === 'string' && item.dateKey.length > 0))
    .sort((a, b) => {
      const dateCmp = a.dateKey.localeCompare(b.dateKey);
      if (dateCmp !== 0) return dateCmp;
      return (a.id || '').localeCompare(b.id || '');
    });
}

export function getLatestBenchmark(history?: BenchmarkResult[]): BenchmarkResult | null {
  const sorted = sortBenchmarkHistory(history);
  return sorted.length > 0 ? sorted[sorted.length - 1] : null;
}

export function getBenchmarkForDate(
  history: BenchmarkResult[] | undefined,
  dateKey: string
): BenchmarkResult | null {
  if (!dateKey) return null;
  const matches = sortBenchmarkHistory(history).filter(b => b.dateKey === dateKey);
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

export function getPreviousBenchmarkBeforeDate(
  history: BenchmarkResult[] | undefined,
  dateKey: string
): BenchmarkResult | null {
  const earlier = sortBenchmarkHistory(history).filter(b => b.dateKey < dateKey);
  return earlier.length > 0 ? earlier[earlier.length - 1] : null;
}

// ============================================================================
// Per-Test Value & Quality Evaluation
// ============================================================================

export function getBenchmarkTestValue(result: BenchmarkResult, testId: BenchmarkTestId): number {
  const raw =
    testId === 'bench_wall_sit'
      ? result.wallSitSeconds
      : testId === 'bench_plank'
        ? result.plankSeconds
        : testId === 'bench_max_pushups'
          ? result.maxPushups ?? 0
          : result.upperBackHoldSeconds ?? 0;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
}

export function hasExerciseAttributedPain(assessment?: BenchmarkTestAssessment): boolean {
  const ev = assessment?.painEvent;
  if (!ev) return false;
  return (ev.onset === 'during_exercise' || ev.onset === 'after_exercise') && ev.intensity > 0;
}

export function hasPreExistingPainOnly(assessment?: BenchmarkTestAssessment): boolean {
  const ev = assessment?.painEvent;
  if (!ev) return false;
  return ev.onset === 'before_exercise' && ev.intensity > 0;
}

/**
 * Returns true ONLY for stop reasons compatible with a true maximal, standardized `valid` test:
 * - `undefined` (not explicitly filled, assuming standard maximal protocol)
 * - `'technical_limit'` (true technical / muscular limit under clean form)
 *
 * All other stop reasons (`'voluntary_stop'`, `'pain'`, `'setup_problem'`, `'other'`)
 * disqualify a test from being treated as a maximal `valid` benchmark.
 */
export function isStopReasonAllowedForValidTest(stopReason?: BenchmarkStopReason): boolean {
  return stopReason === undefined || stopReason === 'technical_limit';
}

/**
 * Reconciles a recorded `quality` with its `stopReason` according to strict Benchmark 2.0 rules:
 * - `valid` + `undefined` or `'technical_limit'` -> `'valid'`
 * - `valid` + `'pain'` -> `'pain_stopped'`
 * - `valid` + `'voluntary_stop'` -> `'submaximal'`
 * - `valid` + `'setup_problem'` -> `'modified'`
 * - `valid` + `'other'` -> `'submaximal'`
 * - Non-`valid` qualities (`submaximal`, `pain_stopped`, `modified`, `not_performed`) are preserved
 *   (with `pain` stopReason never upgrading anything into `valid`).
 */
export function resolveQualityWithStopReason(
  quality: BenchmarkEffectiveQuality,
  stopReason?: BenchmarkStopReason
): BenchmarkEffectiveQuality {
  if (quality === 'legacy_unverified') {
    if (isStopReasonAllowedForValidTest(stopReason)) return 'legacy_unverified';
    if (stopReason === 'pain') return 'pain_stopped';
    if (stopReason === 'setup_problem') return 'modified';
    return 'submaximal';
  }
  if (quality !== 'valid') return quality;
  if (isStopReasonAllowedForValidTest(stopReason)) return 'valid';
  if (stopReason === 'pain') return 'pain_stopped';
  if (stopReason === 'setup_problem') return 'modified';
  // voluntary_stop & other: stopped before verified maximal technical limit
  return 'submaximal';
}

/**
 * Resolves the effective quality status for a single test in a `BenchmarkResult`.
 *
 * Rules:
 * - Legacy records without `testAssessments`: positive values are marked `legacy_unverified`
 *   (handled conservatively), 0/missing are `not_performed`.
 * - Benchmark 2.0 records with `testAssessments`: missing test entries default to `not_performed`;
 *   untouched legacy entries explicitly marked `legacy_unverified` stay `legacy_unverified`
 *   (never silently upgraded to `valid`).
 * - A test with value <= 0 can NEVER be `valid` or `legacy_unverified`.
 * - A test with exercise-attributed pain (`during_exercise` or `after_exercise`, intensity > 0)
 *   can NEVER be `valid` or `legacy_unverified` (elevated to `pain_stopped`).
 * - Pre-existing pain (`before_exercise`) is NOT attributed to the test and does NOT automatically
 *   invalidate a `valid` test.
 * - A `valid` test MUST have `stopReason` equal to `undefined` or `'technical_limit'`.
 *   Disqualifying stop reasons (`voluntary_stop`, `pain`, `setup_problem`, `other`) downgrade
 *   effective quality so the result NEVER enters scaling or comparison.
 */
export function getEffectiveBenchmarkTestQuality(
  result: BenchmarkResult,
  testId: BenchmarkTestId
): BenchmarkEffectiveQuality {
  const value = getBenchmarkTestValue(result, testId);

  if (!result.testAssessments) {
    return value > 0 ? 'legacy_unverified' : 'not_performed';
  }

  const assessment = result.testAssessments[testId];
  if (!assessment || assessment.quality === 'not_performed') {
    return 'not_performed';
  }

  if (hasExerciseAttributedPain(assessment)) {
    return assessment.quality === 'valid' || assessment.quality === 'legacy_unverified'
      ? 'pain_stopped'
      : assessment.quality;
  }

  const reconciledQuality = resolveQualityWithStopReason(
    assessment.quality,
    assessment.stopReason
  );

  if (reconciledQuality === 'valid' || reconciledQuality === 'legacy_unverified') {
    return value > 0 ? reconciledQuality : 'not_performed';
  }

  if (reconciledQuality === 'submaximal' || reconciledQuality === 'modified') {
    return value > 0 ? reconciledQuality : 'not_performed';
  }

  return reconciledQuality;
}

/**
 * True ONLY for a strictly valid, positive Benchmark 2.0 measurement (excludes legacy unverified).
 */
export function isBenchmarkTestStrictlyValid(
  result: BenchmarkResult,
  testId: BenchmarkTestId
): boolean {
  return (
    getBenchmarkTestValue(result, testId) > 0 &&
    getEffectiveBenchmarkTestQuality(result, testId) === 'valid'
  );
}

/**
 * True if this test measurement may enter scaling or comparison:
 * ONLY `valid` (new) or `legacy_unverified` (historical pre-2.0) with value > 0.
 * NEVER `submaximal`, `pain_stopped`, `modified`, `not_performed`, or `0`.
 */
export function isBenchmarkTestUsableForScaling(
  result: BenchmarkResult,
  testId: BenchmarkTestId
): boolean {
  const value = getBenchmarkTestValue(result, testId);
  if (value <= 0) return false;
  const quality = getEffectiveBenchmarkTestQuality(result, testId);
  return quality === 'valid' || quality === 'legacy_unverified';
}

/**
 * True if the user genuinely attempted this test (even if stopped due to pain, submaximal, or modified).
 */
export function isBenchmarkTestAttempted(
  result: BenchmarkResult,
  testId: BenchmarkTestId
): boolean {
  const quality = getEffectiveBenchmarkTestQuality(result, testId);
  if (quality === 'not_performed') return false;
  if (quality === 'pain_stopped') return true;
  return getBenchmarkTestValue(result, testId) > 0;
}

export function hasAnyAttemptedBenchmarkTest(result: BenchmarkResult): boolean {
  return BENCHMARK_TEST_IDS.some(testId => isBenchmarkTestAttempted(result, testId));
}

export function countValidBenchmarkTests(result: BenchmarkResult): number {
  return BENCHMARK_TEST_IDS.filter(testId => isBenchmarkTestStrictlyValid(result, testId)).length;
}

export function countUsableBenchmarkTests(result: BenchmarkResult): number {
  return BENCHMARK_TEST_IDS.filter(testId => isBenchmarkTestUsableForScaling(result, testId)).length;
}

/**
 * True ONLY when all 4 benchmark tests are strictly `valid` with positive values.
 * Used to gate `badge_benchmark_champion` so partial/invalid benchmarks never earn the champion badge.
 */
export function areAllBenchmarkTestsValid(result: BenchmarkResult): boolean {
  return countValidBenchmarkTests(result) === BENCHMARK_TEST_IDS.length;
}

/**
 * Resolves confirmed today's benchmark exercise results for optional auto-pull into BenchmarkModal.
 *
 * Rules:
 * - NEVER auto-pulls into a retroactive date (`targetDateKey !== currentDateStr`).
 * - NEVER auto-pulls if `todayState.dateKey !== currentDateStr`.
 * - ONLY pulls a specific benchmark test if it was genuinely confirmed/recorded in today's state
 *   (`completedExerciseIds.includes(testId)` and positive recorded `exerciseReps[testId]`).
 */
export function resolveConfirmedTodayBenchmarkValues(params: {
  todayState?: Pick<TodayState, 'dateKey' | 'completedExerciseIds' | 'exerciseReps'> | null;
  targetDateKey: string;
  currentDateStr: string;
}): Partial<Record<BenchmarkTestId, number>> {
  const { todayState, targetDateKey, currentDateStr } = params;
  if (!todayState) return {};
  if (targetDateKey !== currentDateStr) return {};
  if (todayState.dateKey !== currentDateStr) return {};

  const completed = new Set(todayState.completedExerciseIds || []);
  const reps = todayState.exerciseReps || {};
  const confirmed: Partial<Record<BenchmarkTestId, number>> = {};

  for (const testId of BENCHMARK_TEST_IDS) {
    const val = reps[testId];
    if (completed.has(testId) && typeof val === 'number' && Number.isFinite(val) && val > 0) {
      confirmed[testId] = clamp(Math.round(val), 1, BENCHMARK_TEST_META[testId].maxSanityValue);
    }
  }

  return confirmed;
}

// ============================================================================
// Post-Save & History Benchmark Comparison Engine
// ============================================================================

export type BenchmarkComparisonDirection =
  | 'improved'
  | 'same'
  | 'declined'
  | 'baseline'
  | 'not_comparable';

export interface BenchmarkTestComparisonRow {
  testId: BenchmarkTestId;
  title: string;
  shortLabel: string;
  unit: 's' | 'pon.';
  isTimed: boolean;
  currentValue: number;
  currentQuality: BenchmarkEffectiveQuality;
  currentAssessment?: BenchmarkTestAssessment;
  previousValue: number | null;
  previousDateKey: string | null;
  previousQuality: 'valid' | 'legacy_unverified' | null;
  previousIsLegacyUnverified: boolean;
  comparable: boolean;
  delta: number | null;
  direction: BenchmarkComparisonDirection;
  statusLabelHr: string;
  comparisonLabelHr: string;
}

export interface BenchmarkComparisonReport {
  currentDateKey: string;
  isFirstBenchmark: boolean;
  isLegacyCurrent: boolean;
  attemptedCount: number;
  validCount: number;
  usableCount: number;
  hasPainStoppedTest: boolean;
  hasPreExistingPainNote: boolean;
  hasLegacyComparison: boolean;
  rows: BenchmarkTestComparisonRow[];
}

export function formatBenchmarkValue(value: number, unit: 's' | 'pon.'): string {
  return unit === 's' ? `${value}s` : `${value} pon.`;
}

/**
 * Builds a complete, honest per-test comparison report for `current` against prior
 * comparable results in `history`.
 *
 * Guarantees:
 * - Each test independently looks up its latest prior comparable (`valid` or `legacy_unverified`)
 *   result with `dateKey < current.dateKey`, so a partial benchmark NEVER erases older valid
 *   results of other tests.
 * - Non-valid current tests (`submaximal`, `pain_stopped`, `modified`, `not_performed`) NEVER
 *   produce fake progress or decline deltas.
 * - First benchmark is clearly flagged as initial baseline (`direction: 'baseline'`).
 * - Legacy records without `testAssessments` are explicitly flagged as `legacy_unverified`.
 */
export function buildBenchmarkComparison(
  current: BenchmarkResult,
  history?: BenchmarkResult[]
): BenchmarkComparisonReport {
  const earlierRecords = sortBenchmarkHistory(history).filter(b => b.dateKey < current.dateKey);
  const isFirstBenchmark = earlierRecords.length === 0;
  const isLegacyCurrent =
    !current.testAssessments ||
    BENCHMARK_TEST_IDS.some(
      id => getEffectiveBenchmarkTestQuality(current, id) === 'legacy_unverified'
    );

  let attemptedCount = 0;
  let validCount = 0;
  let usableCount = 0;
  let hasPainStoppedTest = false;
  let hasPreExistingPainNote = false;
  let hasLegacyComparison = isLegacyCurrent;

  const rows: BenchmarkTestComparisonRow[] = BENCHMARK_TEST_IDS.map(testId => {
    const meta = BENCHMARK_TEST_META[testId];
    const currentValue = getBenchmarkTestValue(current, testId);
    const currentQuality = getEffectiveBenchmarkTestQuality(current, testId);
    const currentAssessment = current.testAssessments?.[testId];

    if (isBenchmarkTestAttempted(current, testId)) attemptedCount += 1;
    if (currentQuality === 'valid' && currentValue > 0) validCount += 1;
    if ((currentQuality === 'valid' || currentQuality === 'legacy_unverified') && currentValue > 0) {
      usableCount += 1;
    }
    if (currentQuality === 'pain_stopped') hasPainStoppedTest = true;
    if (hasPreExistingPainOnly(currentAssessment)) hasPreExistingPainNote = true;

    // Walk backwards through earlier records to find the newest comparable value for THIS test
    let previousValue: number | null = null;
    let previousDateKey: string | null = null;
    let previousQuality: 'valid' | 'legacy_unverified' | null = null;

    for (let i = earlierRecords.length - 1; i >= 0; i -= 1) {
      const candidate = earlierRecords[i];
      if (isBenchmarkTestUsableForScaling(candidate, testId)) {
        previousValue = getBenchmarkTestValue(candidate, testId);
        previousDateKey = candidate.dateKey;
        previousQuality =
          getEffectiveBenchmarkTestQuality(candidate, testId) === 'valid'
            ? 'valid'
            : 'legacy_unverified';
        break;
      }
    }

    const previousIsLegacyUnverified = previousQuality === 'legacy_unverified';
    if (previousIsLegacyUnverified) hasLegacyComparison = true;

    const currentIsComparable =
      currentValue > 0 &&
      (currentQuality === 'valid' || currentQuality === 'legacy_unverified');

    const statusLabelHr = BENCHMARK_QUALITY_LABELS_HR[currentQuality];

    if (!currentIsComparable) {
      return {
        testId,
        title: meta.title,
        shortLabel: meta.shortLabel,
        unit: meta.unit,
        isTimed: meta.isTimed,
        currentValue,
        currentQuality,
        currentAssessment,
        previousValue,
        previousDateKey,
        previousQuality,
        previousIsLegacyUnverified,
        comparable: false,
        delta: null,
        direction: 'not_comparable',
        statusLabelHr,
        comparisonLabelHr:
          currentQuality === 'not_performed'
            ? 'Nije testirano u ovoj sesiji'
            : 'Nije usporedivo (ne ulazi u progresiju)',
      };
    }

    if (previousValue === null) {
      return {
        testId,
        title: meta.title,
        shortLabel: meta.shortLabel,
        unit: meta.unit,
        isTimed: meta.isTimed,
        currentValue,
        currentQuality,
        currentAssessment,
        previousValue: null,
        previousDateKey: null,
        previousQuality: null,
        previousIsLegacyUnverified: false,
        comparable: false,
        delta: null,
        direction: 'baseline',
        statusLabelHr,
        comparisonLabelHr: isFirstBenchmark
          ? 'Početna baza (prvi benchmark)'
          : 'Nema usporedive prethodne vrijednosti',
      };
    }

    const delta = currentValue - previousValue;
    const direction: BenchmarkComparisonDirection =
      delta > 0 ? 'improved' : delta < 0 ? 'declined' : 'same';
    const signedDelta =
      delta > 0
        ? `+${delta}${meta.unit === 's' ? 's' : ''}`
        : `${delta}${meta.unit === 's' ? 's' : ''}`;
    const directionWord =
      direction === 'improved' ? 'napredak' : direction === 'declined' ? 'pad' : 'stagnacija';

    return {
      testId,
      title: meta.title,
      shortLabel: meta.shortLabel,
      unit: meta.unit,
      isTimed: meta.isTimed,
      currentValue,
      currentQuality,
      currentAssessment,
      previousValue,
      previousDateKey,
      previousQuality,
      previousIsLegacyUnverified,
      comparable: true,
      delta,
      direction,
      statusLabelHr,
      comparisonLabelHr: `${signedDelta} (${directionWord})`,
    };
  });

  return {
    currentDateKey: current.dateKey,
    isFirstBenchmark,
    isLegacyCurrent,
    attemptedCount,
    validCount,
    usableCount,
    hasPainStoppedTest,
    hasPreExistingPainNote,
    hasLegacyComparison,
    rows,
  };
}

// ============================================================================
// Benchmark 2.0 Narrow, Direct-Only Scaling Engine
// ============================================================================

export type BenchmarkScalingZone = 'none' | 'low' | 'mid' | 'high';

export type PushupSubZone =
  | 'default_no_benchmark'
  | 'low_incline'
  | 'low_floor'
  | 'mid'
  | 'high';

export type PushupRegressionStatus =
  | 'not_applicable'
  | 'uncalibrated'
  | 'reconfirmation_needed'
  | 'calibrated';

export type PushupChallengeMode =
  | 'calibration_temporary'
  | 'calibrated_incline'
  | 'standard_floor'
  | 'standard_mid_high';

export type PushupChallengeVolumeAction =
  | 'calibration_hold'
  | 'maintain'
  | 'increase'
  | 'regress_tolerance'
  | 'regress_pain_stop';

export interface PushupChallengePlan {
  mode: PushupChallengeMode;
  /** False during temporary pre-calibration 3x5 phase; true only for normal confirmed challenge dosing. */
  isConfirmedNormalChallenge: boolean;
  sets: number;
  repsPerSet: number;
  dailyTarget: number;
  baseSets: number;
  minSets: number;
  maxSets: number;
  volumeStep: number;
  volumeAction: PushupChallengeVolumeAction;
  /** Consecutive verified sessions meeting ALL increase rules (clean/solid, pain-free, >=90% target, explicit min RIR >= 4). */
  consecutiveQualifiedSessions: number;
  /** True when user reached top of calibrated incline challenge and should consider lowering elevation. */
  suggestLowerElevation: boolean;
  /** True when moderate/severe exercise-attributed pain occurred on recent session. */
  painStopRecommended: boolean;
  variantLabel: string;
  variantSignature: string;
  loadMetadata?: PerformedSetLoad;
  explanationHr: string;
}

export interface BenchmarkTestScalingSource {
  testId: BenchmarkTestId;
  rawValue: number | null;
  effectiveValue: number;
  sourceDateKey: string | null;
  sourceQuality: 'valid' | 'legacy_unverified' | 'none';
  scalingZone: BenchmarkScalingZone;
}

export interface BenchmarkScaling {
  hasBenchmark: boolean;
  /** True ONLY when at least one of the 3 directly-scaled tests (Pushups, Wall Sit, Plank) has a usable result. */
  hasAnyScalingBenchmark: boolean;
  hasLegacyUnverifiedSource: boolean;
  latestBenchmark: BenchmarkResult | null;
  previousBenchmark: BenchmarkResult | null;
  latestBenchmarkDate: string | null;

  // Per-test provenance (independent per test; partial newer benchmark never erases older valid tests)
  pushupsSource: BenchmarkTestScalingSource;
  wallSitSource: BenchmarkTestScalingSource;
  plankSource: BenchmarkTestScalingSource;
  /** Tracked for longitudinal comparison only — Prone W-Hold does NOT auto-scale workout exercises. */
  upperBackSource: BenchmarkTestScalingSource;

  // 1. Pushups (ONLY standard pushups, calibrated incline regression for 1–4, floor for 5–10, mid/high for 11+)
  effectiveMaxPushups: number;
  pushTier: 1 | 2 | 3 | 4;
  pushupSubZone: PushupSubZone;
  pushupRegressionStatus: PushupRegressionStatus;
  /** Active validated calibration ONLY when status === 'calibrated' (null when uncalibrated, reconfirmation_needed, or >= 5). */
  activePushupCalibration: PushupRegressionCalibration | null;
  /** Stale calibration preserved for UI reconfirmation prompt ONLY when status === 'reconfirmation_needed'. */
  stalePushupCalibration: PushupRegressionCalibration | null;
  /** Legacy pre-fix calibration missing explicit `hadExercisePain === false`; NEVER active, only for reconfirmation prompt. */
  legacyUnconfirmedPushupCalibration: LegacyUnconfirmedPushupCalibration | null;
  pushupReconfirmationReasonHr: string | null;
  /** Short human-readable label of active working pushup variant & height (never assumes height before calibration). */
  pushupVariantLabel: string;
  /** Canonical variant signature for progression matching. */
  pushupVariantSignature: string;
  /** Propagated into PerformedSetRecord.load when not overridden by the user. */
  pushLoadMetadata?: PerformedSetLoad;
  pushWorkingReps: number;
  /** Tempo pushups with 1s bottom pause (Trening C). */
  strengthCPushReps: number;
  emomPushReps: number;
  pyramidPeak: number;
  pyramidSetsCount: number;
  pyramidTotalReps: number;
  pyramidSequenceLabel: string;
  pushVariationName: string;
  pushVariationTip: string;
  pushTempo: string;
  pushupChallengeDailyTarget: number;
  pushupChallengePlan: PushupChallengePlan;

  // 2. Wall Sit (ONLY direct Wall Sit holds & Wall Sit EMOM — NEVER squats, split squats, glute bridges)
  effectiveWallSitSec: number;
  wallSitWorkSec: number;       // Low (1-40s): conservative <= max; Mid (41-120s): ~70% (30-85s); High (>120s): 90s cap
  emomWallSitSec: number;       // Always <= wallSitWorkSec, <= effectiveWallSitSec, and <= 45s

  // 3. Front Plank (ONLY standard front plank & direct front plank variants — NEVER Dead Bug, Side Plank, Beast Hold)
  effectivePlankSec: number;
  plankWorkSec: number;         // Low (1-40s): conservative <= max; Mid (41-115s): ~68% (30-75s); High (>=116s): 80s cap
  emomPlankWorkSec: number;     // Always <= plankWorkSec, <= effectivePlankSec, and <= 45s

  // 4. Prone W-Hold (longitudinal tracking only — NEVER auto-scales workouts)
  effectiveUpperBackSec: number;

  // Human-readable summary line for cards & AI Coach
  summaryTagline: string;
  aiPromptSummary: string;
}

function buildPyramidSequence(peak: number): string {
  const up: number[] = [];
  for (let i = 1; i <= peak; i++) up.push(i);
  const down: number[] = [];
  for (let i = peak - 1; i >= 1; i--) down.push(i);
  return [...up, ...down].join('-');
}

export type BenchmarkScalingInput = Pick<
  UserProgression,
  'calisthenicsLevel' | 'benchmarkHistory'
> &
  Partial<
    Pick<
      UserProgression,
      'animalFlowLevel' | 'shadowBoxingLevel' | 'challengePushups' | 'pushupRegressionCalibration'
    >
  >;

// ============================================================================
// Low-Zone Pushup Regression Calibration (Benchmark 1–4) & Daily Challenge Plan
// ============================================================================

export const INCLINE_HEIGHT_PRESETS: readonly InclineHeightPreset[] = [
  'wall_high',
  'counter_table',
  'couch_bench',
  'low_step',
  'custom',
] as const;

export const INCLINE_HEIGHT_PRESET_LABELS_HR: Record<InclineHeightPreset, string> = {
  wall_high: 'Zid / vrlo visoko povišenje',
  counter_table: 'Kuhinjski pult / stabilan stol',
  couch_bench: 'Rub kauča / klupica',
  low_step: 'Niska stepenica / 2 yoga bloka',
  custom: 'Vlastita površina',
};

const VALID_INCLINE_PRESETS = new Set<string>(INCLINE_HEIGHT_PRESETS);
const VALID_CAL_QUALITIES = new Set<string>(['clean', 'solid', 'compromised']);
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function buildInclineVariantSignature(
  heightPreset: InclineHeightPreset,
  heightCm?: number,
  surfaceLabel?: string
): string {
  const heightPart =
    typeof heightCm === 'number' && Number.isFinite(heightCm) && heightCm >= 10 && heightCm <= 180
      ? `${Math.round(heightCm)}cm`
      : 'unspecified';
  if (heightPreset === 'custom') {
    const slug = (surfaceLabel || 'custom')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9čćžšđ]+/gi, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24);
    return `incline:custom:${slug || 'surface'}:${heightPart}`.slice(0, 80);
  }
  return `incline:${heightPreset}:${heightPart}`.slice(0, 80);
}

export function formatInclineCalibrationSurfaceHr(
  cal: Pick<PushupRegressionCalibration, 'heightPreset' | 'heightCm' | 'surfaceLabel'>
): string {
  const baseLabel =
    cal.surfaceLabel && cal.surfaceLabel.trim().length > 0
      ? cal.surfaceLabel.trim()
      : INCLINE_HEIGHT_PRESET_LABELS_HR[cal.heightPreset];
  if (typeof cal.heightCm === 'number' && Number.isFinite(cal.heightCm) && cal.heightCm > 0) {
    return `${baseLabel} · ${Math.round(cal.heightCm)} cm`;
  }
  return baseLabel;
}

export function formatInclineLoadLabel(
  cal: Pick<PushupRegressionCalibration, 'heightPreset' | 'heightCm' | 'surfaceLabel'>
): string {
  const surface = formatInclineCalibrationSurfaceHr(cal);
  return `Povišeno: ${surface}`.slice(0, 60);
}

export interface PushupCalibrationValidationResult {
  valid: boolean;
  errorHr?: string;
  calibration?: PushupRegressionCalibration;
}

export interface PushupCalibrationCandidateInput {
  heightPreset: InclineHeightPreset;
  heightCm?: number;
  surfaceLabel?: string;
  calibratedWorkingReps: number;
  calibratedRir: number;
  executionQuality: PushupCalibrationExecutionQuality;
  hadExercisePain?: unknown;
  calibratedAt: string;
  benchmarkDateKey: string;
  benchmarkMaxPushups: number;
}

/**
 * Canonical, display-name-independent variant identifiers persisted on push-up exercises
 * (`ExerciseItem.variantSignature` -> `PerformedExerciseRecord.variantSignature`).
 */
export const PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR = 'standard:floor_low';
export const PUSHUP_VARIANT_SIGNATURE_HANDLES_MID_HIGH = 'standard:handles_mid_high';
export const PUSHUP_VARIANT_SIGNATURE_DEFAULT = 'standard:default';
export const PUSHUP_VARIANT_SIGNATURE_INCLINE_UNCALIBRATED = 'incline:uncalibrated';
export const STANDARD_FLOOR_LOAD_LABEL = 'Standardni sklekovi na podu';

/**
 * Strictly validates a single per-set RIR sample.
 * Missing, null, NaN, Infinity, non-number, or out-of-range (< 0 or > 10) values are rejected.
 * NEVER defaults missing RIR to 0, 4, or an average.
 */
export function isValidSetRir(rir: unknown): rir is number {
  return typeof rir === 'number' && Number.isFinite(rir) && rir >= 0 && rir <= 10;
}

/**
 * Read-only metadata extracted from a pre-fix legacy calibration that had all valid fields
 * EXCEPT explicit `hadExercisePain === false`. NEVER treated as active and NEVER fabricates
 * `hadExercisePain: false`.
 */
export interface LegacyUnconfirmedPushupCalibration {
  variant: 'incline_pushup';
  heightPreset: InclineHeightPreset;
  heightCm?: number;
  surfaceLabel?: string;
  calibratedWorkingReps: number;
  calibratedRir: number;
  executionQuality: 'clean' | 'solid';
  calibratedAt: string;
  benchmarkDateKey: string;
  benchmarkMaxPushups: number;
  variantSignature: string;
}

/**
 * Strictly validates an individual incline push-up calibration candidate.
 * Does NOT trust RIR alone: requires reps in 8..12, RIR in 2..4, clean/solid quality,
 * AND explicit boolean confirmation `hadExercisePain === false`.
 * Rejects compromised form, excessive effort, pain (`true`), or missing/non-boolean `hadExercisePain`.
 */
export function validatePushupRegressionCalibration(
  raw: unknown
): PushupCalibrationValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errorHr: 'Neispravan zapis kalibracije povišenih sklekova.' };
  }
  const obj = raw as Record<string, unknown>;

  if (obj.variant !== undefined && obj.variant !== 'incline_pushup') {
    return { valid: false, errorHr: 'Podržana je samo kalibracija povišenih sklekova.' };
  }
  if (typeof obj.heightPreset !== 'string' || !VALID_INCLINE_PRESETS.has(obj.heightPreset)) {
    return { valid: false, errorHr: 'Odaberi stabilnu povišenu površinu.' };
  }
  const heightPreset = obj.heightPreset as InclineHeightPreset;

  const surfaceLabel =
    typeof obj.surfaceLabel === 'string' && obj.surfaceLabel.trim().length > 0
      ? obj.surfaceLabel.trim().slice(0, 60)
      : undefined;

  if (heightPreset === 'custom' && !surfaceLabel) {
    return { valid: false, errorHr: 'Za vlastitu površinu upiši kratki naziv (npr. rub stola).' };
  }

  let heightCm: number | undefined;
  if (obj.heightCm !== undefined && obj.heightCm !== null && obj.heightCm !== '') {
    const parsedCm = typeof obj.heightCm === 'number' ? obj.heightCm : Number(obj.heightCm);
    if (!Number.isFinite(parsedCm) || parsedCm < 10 || parsedCm > 180) {
      return { valid: false, errorHr: 'Visina povišenja mora biti između 10 i 180 cm.' };
    }
    heightCm = Math.round(parsedCm);
  }

  if (obj.hadExercisePain === true) {
    return {
      valid: false,
      errorHr:
        'Kalibracija nije prihvaćena zbog boli tijekom vježbe. Odaberi višu površinu ili pričekaj smirivanje simptoma.',
    };
  }
  if (obj.hadExercisePain !== false) {
    return {
      valid: false,
      errorHr:
        'Potrebno je eksplicitno potvrditi odsutnost boli tijekom izvođenja prije spremanja kalibracije.',
    };
  }

  if (typeof obj.executionQuality !== 'string' || !VALID_CAL_QUALITIES.has(obj.executionQuality)) {
    return { valid: false, errorHr: 'Označi kvalitetu izvedbe kalibracijske serije.' };
  }
  if (obj.executionQuality === 'compromised') {
    return {
      valid: false,
      errorHr:
        'Kalibracija nije prihvaćena jer je kvaliteta izvedbe kompromitirana. Podigni ruke na višu površinu za čist pokret.',
    };
  }
  const executionQuality = obj.executionQuality as 'clean' | 'solid';

  const reps =
    typeof obj.calibratedWorkingReps === 'number'
      ? Math.round(obj.calibratedWorkingReps)
      : Number.NaN;
  if (!Number.isFinite(reps) || reps < 8) {
    return {
      valid: false,
      errorHr:
        'Premalo ponavljanja za radnu kalibraciju (cilj je 8–12 čistih ponavljanja uz 2–3 RIR). Odaberi višu površinu.',
    };
  }
  if (reps > 12) {
    return {
      valid: false,
      errorHr:
        'Više od 12 ponavljanja ukazuje da je površina previsoka. Odaberi nešto nižu površinu da uđeš u raspon 8–12 pon. uz 2–3 RIR.',
    };
  }

  const rir = typeof obj.calibratedRir === 'number' ? Math.round(obj.calibratedRir) : Number.NaN;
  if (!Number.isFinite(rir) || rir < 2) {
    return {
      valid: false,
      errorHr:
        'Napor je previsok (RIR < 2). Odaberi višu površinu kako bi ostalo barem 2–3 ponavljanja u rezervi.',
    };
  }
  if (rir > 4) {
    return {
      valid: false,
      errorHr:
        'Rezerva je prevelika (RIR > 4) za radnu kalibraciju. Odaberi nešto nižu površinu tako da ciljaš 2–3 RIR.',
    };
  }

  const calibratedAt =
    typeof obj.calibratedAt === 'string' && DATE_KEY_PATTERN.test(obj.calibratedAt)
      ? obj.calibratedAt
      : '';
  const benchmarkDateKey =
    typeof obj.benchmarkDateKey === 'string' && DATE_KEY_PATTERN.test(obj.benchmarkDateKey)
      ? obj.benchmarkDateKey
      : '';
  if (!calibratedAt || !benchmarkDateKey) {
    return { valid: false, errorHr: 'Nedostaje valjani datum kalibracije ili benchmarka.' };
  }

  const benchmarkMaxPushups =
    typeof obj.benchmarkMaxPushups === 'number' ? Math.round(obj.benchmarkMaxPushups) : Number.NaN;
  if (!Number.isFinite(benchmarkMaxPushups) || benchmarkMaxPushups < 1 || benchmarkMaxPushups > 4) {
    return {
      valid: false,
      errorHr: 'Kalibracija povišenih sklekova vrijedi isključivo za benchmark zonu 1–4 skleka.',
    };
  }

  const variantSignature = buildInclineVariantSignature(heightPreset, heightCm, surfaceLabel);

  return {
    valid: true,
    calibration: {
      variant: 'incline_pushup',
      heightPreset,
      ...(heightCm !== undefined ? { heightCm } : {}),
      ...(surfaceLabel ? { surfaceLabel } : {}),
      calibratedWorkingReps: reps,
      calibratedRir: rir,
      executionQuality,
      hadExercisePain: false,
      calibratedAt,
      benchmarkDateKey,
      benchmarkMaxPushups,
      variantSignature,
    },
  };
}

/**
 * Recognizes a legacy persisted calibration that predates mandatory `hadExercisePain === false`
 * (i.e. `hadExercisePain` is absent/`undefined`, while all other calibration fields are valid).
 * NEVER promotes or fabricates `hadExercisePain: false`.
 */
export function parseLegacyUnconfirmedPushupCalibration(
  raw: unknown
): LegacyUnconfirmedPushupCalibration | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  // Only genuine pre-fix records where hadExercisePain was omitted/undefined qualify as legacy;
  // explicit `true`, `null`, `"false"`, etc. are invalid and NOT treated as legacy.
  if (obj.hadExercisePain !== undefined) return null;

  if (obj.variant !== undefined && obj.variant !== 'incline_pushup') return null;
  if (typeof obj.heightPreset !== 'string' || !VALID_INCLINE_PRESETS.has(obj.heightPreset)) {
    return null;
  }
  const heightPreset = obj.heightPreset as InclineHeightPreset;

  const surfaceLabel =
    typeof obj.surfaceLabel === 'string' && obj.surfaceLabel.trim().length > 0
      ? obj.surfaceLabel.trim().slice(0, 60)
      : undefined;
  if (heightPreset === 'custom' && !surfaceLabel) return null;

  let heightCm: number | undefined;
  if (obj.heightCm !== undefined && obj.heightCm !== null && obj.heightCm !== '') {
    const parsedCm = typeof obj.heightCm === 'number' ? obj.heightCm : Number(obj.heightCm);
    if (!Number.isFinite(parsedCm) || parsedCm < 10 || parsedCm > 180) return null;
    heightCm = Math.round(parsedCm);
  }

  if (obj.executionQuality !== 'clean' && obj.executionQuality !== 'solid') return null;
  const executionQuality = obj.executionQuality;

  const reps =
    typeof obj.calibratedWorkingReps === 'number'
      ? Math.round(obj.calibratedWorkingReps)
      : Number.NaN;
  if (!Number.isFinite(reps) || reps < 8 || reps > 12) return null;

  const rir = typeof obj.calibratedRir === 'number' ? Math.round(obj.calibratedRir) : Number.NaN;
  if (!Number.isFinite(rir) || rir < 2 || rir > 4) return null;

  const calibratedAt =
    typeof obj.calibratedAt === 'string' && DATE_KEY_PATTERN.test(obj.calibratedAt)
      ? obj.calibratedAt
      : '';
  const benchmarkDateKey =
    typeof obj.benchmarkDateKey === 'string' && DATE_KEY_PATTERN.test(obj.benchmarkDateKey)
      ? obj.benchmarkDateKey
      : '';
  if (!calibratedAt || !benchmarkDateKey) return null;

  const benchmarkMaxPushups =
    typeof obj.benchmarkMaxPushups === 'number' ? Math.round(obj.benchmarkMaxPushups) : Number.NaN;
  if (!Number.isFinite(benchmarkMaxPushups) || benchmarkMaxPushups < 1 || benchmarkMaxPushups > 4) {
    return null;
  }

  return {
    variant: 'incline_pushup',
    heightPreset,
    ...(heightCm !== undefined ? { heightCm } : {}),
    ...(surfaceLabel ? { surfaceLabel } : {}),
    calibratedWorkingReps: reps,
    calibratedRir: rir,
    executionQuality,
    calibratedAt,
    benchmarkDateKey,
    benchmarkMaxPushups,
    variantSignature: buildInclineVariantSignature(heightPreset, heightCm, surfaceLabel),
  };
}

/**
 * Preserves either a strictly valid confirmed calibration (`hadExercisePain === false`)
 * OR an untouched historical legacy calibration (strictly absent `hadExercisePain`).
 * - NEVER fabricates `hadExercisePain: false` on legacy records.
 * - Rejects/drops malformed records and any record with `hadExercisePain === true` or non-boolean pain flags.
 * - Legacy records returned here remain strictly INACTIVE in `evaluatePushupRegressionCalibrationStatus()`.
 */
export function preserveStoredOrLegacyPushupCalibration(
  raw: unknown
): PushupRegressionCalibration | LegacyUnconfirmedPushupCalibration | undefined {
  const validConfirmed = sanitizePushupRegressionCalibration(raw);
  if (validConfirmed) return validConfirmed;
  const legacyUnconfirmed = parseLegacyUnconfirmedPushupCalibration(raw);
  if (legacyUnconfirmed) return legacyUnconfirmed;
  return undefined;
}

/**
 * Merges two calibration candidates safely:
 * - Any confirmed valid calibration (`hadExercisePain === false`) ALWAYS wins over legacy records.
 * - If neither is confirmed, preserves a valid untouched legacy calibration as historical data
 *   (strictly WITHOUT fabricating `hadExercisePain: false`, remaining inactive until re-confirmed).
 * - Malformed records or `hadExercisePain === true` are always discarded.
 */
export function mergePushupRegressionCalibrations(
  primaryRaw: unknown,
  secondaryRaw: unknown,
  preferSecondaryOnTie: boolean
): PushupRegressionCalibration | LegacyUnconfirmedPushupCalibration | undefined {
  const primaryConfirmed = sanitizePushupRegressionCalibration(primaryRaw);
  const secondaryConfirmed = sanitizePushupRegressionCalibration(secondaryRaw);

  if (primaryConfirmed || secondaryConfirmed) {
    if (primaryConfirmed && secondaryConfirmed) {
      if (secondaryConfirmed.calibratedAt > primaryConfirmed.calibratedAt) {
        return secondaryConfirmed;
      }
      if (primaryConfirmed.calibratedAt > secondaryConfirmed.calibratedAt) {
        return primaryConfirmed;
      }
      return preferSecondaryOnTie ? secondaryConfirmed : primaryConfirmed;
    }
    return primaryConfirmed || secondaryConfirmed;
  }

  const primaryLegacy = parseLegacyUnconfirmedPushupCalibration(primaryRaw);
  const secondaryLegacy = parseLegacyUnconfirmedPushupCalibration(secondaryRaw);
  if (primaryLegacy || secondaryLegacy) {
    if (primaryLegacy && secondaryLegacy) {
      if (secondaryLegacy.calibratedAt > primaryLegacy.calibratedAt) {
        return secondaryLegacy;
      }
      if (primaryLegacy.calibratedAt > secondaryLegacy.calibratedAt) {
        return primaryLegacy;
      }
      return preferSecondaryOnTie ? secondaryLegacy : primaryLegacy;
    }
    return primaryLegacy || secondaryLegacy || undefined;
  }

  return undefined;
}

/**
 * Sanitizes persisted `PushupRegressionCalibration` safely; returns `undefined` if absent,
 * invalid, or missing explicit `hadExercisePain === false`.
 * Deterministic & idempotent: NEVER fabricates `hadExercisePain: false` for legacy records.
 */
export function sanitizePushupRegressionCalibration(
  raw: unknown
): PushupRegressionCalibration | undefined {
  if (!raw) return undefined;
  const res = validatePushupRegressionCalibration(raw);
  return res.valid ? res.calibration : undefined;
}

/**
 * Determines whether a stored incline push-up calibration is active, needs reconfirmation,
 * or is not applicable for the current benchmark state.
 *
 * Lifecycle rules:
 * - Active ONLY when current usable pushup benchmark is in zone 1–4 AND `hadExercisePain === false`.
 * - Legacy records lacking explicit `hadExercisePain === false` are NEVER active; they transition
 *   to `reconfirmation_needed` without fabricating `hadExercisePain: false`.
 * - Inactive (`not_applicable`) when benchmark >= 5 or no pushup benchmark exists.
 * - Any newer benchmark in 1–4 (different dateKey or value) requires reconfirmation (`reconfirmation_needed`).
 * - Returning to 1–4 after ANY intermediate benchmark >= 5 ALWAYS requires reconfirmation (`reconfirmation_needed`).
 */
export function evaluatePushupRegressionCalibrationStatus(params: {
  pushupsSource: BenchmarkTestScalingSource;
  sortedHistoryAsc: BenchmarkResult[];
  storedCalibration?: PushupRegressionCalibration | Record<string, unknown>;
}): {
  status: PushupRegressionStatus;
  activeCalibration: PushupRegressionCalibration | null;
  staleCalibration: PushupRegressionCalibration | null;
  legacyUnconfirmedCalibration: LegacyUnconfirmedPushupCalibration | null;
  reconfirmationReasonHr: string | null;
} {
  const { pushupsSource, sortedHistoryAsc, storedCalibration } = params;

  if (pushupsSource.sourceQuality === 'none' || pushupsSource.effectiveValue > 4) {
    return {
      status: 'not_applicable',
      activeCalibration: null,
      staleCalibration: null,
      legacyUnconfirmedCalibration: null,
      reconfirmationReasonHr: null,
    };
  }

  const cleanCal = sanitizePushupRegressionCalibration(storedCalibration);
  if (!cleanCal) {
    const legacyCal = parseLegacyUnconfirmedPushupCalibration(storedCalibration);
    if (legacyCal) {
      return {
        status: 'reconfirmation_needed',
        activeCalibration: null,
        staleCalibration: null,
        legacyUnconfirmedCalibration: legacyCal,
        reconfirmationReasonHr:
          'Prethodna kalibracija nema eksplicitnu potvrdu odsutnosti boli. Potrebno je ponovno potvrditi visinu povišenja i eksplicitno označiti da nema boli tijekom izvođenja.',
      };
    }
    return {
      status: 'uncalibrated',
      activeCalibration: null,
      staleCalibration: null,
      legacyUnconfirmedCalibration: null,
      reconfirmationReasonHr: null,
    };
  }

  // Check if user ever reached >= 5 AFTER this calibration was bound
  const reachedFiveOrMoreAfterCalibration = sortedHistoryAsc.some(entry => {
    if (entry.dateKey <= cleanCal.benchmarkDateKey) return false;
    if (!isBenchmarkTestUsableForScaling(entry, 'bench_max_pushups')) return false;
    const rawVal = getBenchmarkTestValue(entry, 'bench_max_pushups');
    const q = getEffectiveBenchmarkTestQuality(entry, 'bench_max_pushups');
    const eff = q === 'legacy_unverified' ? Math.max(1, Math.round(rawVal * 0.9)) : rawVal;
    return eff >= 5;
  });

  if (reachedFiveOrMoreAfterCalibration) {
    return {
      status: 'reconfirmation_needed',
      activeCalibration: null,
      staleCalibration: cleanCal,
      legacyUnconfirmedCalibration: null,
      reconfirmationReasonHr:
        'Nakon ranijeg prelaska na standardne sklekove (≥5) vratio si se u zonu 1–4. Potrebno je ponovno potvrditi ili kalibrirati visinu povišenja prije nastavka.',
    };
  }

  if (
    pushupsSource.sourceDateKey !== cleanCal.benchmarkDateKey ||
    pushupsSource.rawValue !== cleanCal.benchmarkMaxPushups
  ) {
    return {
      status: 'reconfirmation_needed',
      activeCalibration: null,
      staleCalibration: cleanCal,
      legacyUnconfirmedCalibration: null,
      reconfirmationReasonHr:
        'Spremljen je novi benchmark u zoni 1–4. Provjeri i ponovno potvrdi odgovara li dosadašnja visina povišenja (8–12 čistih pon. uz 2–3 RIR).',
    };
  }

  return {
    status: 'calibrated',
    activeCalibration: cleanCal,
    staleCalibration: null,
    legacyUnconfirmedCalibration: null,
    reconfirmationReasonHr: null,
  };
}

function diffCalendarDays(laterDateKey: string, earlierDateKey: string): number {
  const [y1, m1, d1] = laterDateKey.split('-').map(Number);
  const [y2, m2, d2] = earlierDateKey.split('-').map(Number);
  if (!y1 || !m1 || !d1 || !y2 || !m2 || !d2) return 0;
  return Math.max(0, Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86400000));
}

const NON_STANDARD_FLOOR_MARKERS = [
  'povišen',
  'povisen',
  'incline',
  'ručk',
  'ruck',
  'paralett',
  'deficit',
  'decline',
];

function containsNonStandardFloorMarker(text: string): boolean {
  const lower = text.toLowerCase();
  return NON_STANDARD_FLOOR_MARKERS.some(marker => lower.includes(marker));
}

/**
 * Strictly fail-closed matcher checking whether a persisted `chal_pushups` record
 * positively matches the currently active push-up variant & elevation.
 *
 * Rules:
 * 1. When canonical `rec.variantSignature` is persisted (display-name independent):
 *    - `standard_floor` accepts ONLY `'standard:floor_low'`.
 *    - `calibrated_incline` accepts ONLY exact `activeCalibration.variantSignature`.
 *    - Any set carrying a contradicting `load.label` still disqualifies the record.
 * 2. When `rec.variantSignature` is absent (pre-existing v2 or legacy records):
 *    - FAIL-CLOSED: never accepts unlabeled legacy logs, handles/deficit, incline, or unknown variants.
 *    - `standard_floor` accepts ONLY when `rec.name` has no handle/deficit/incline markers AND
 *      every completed/partial set (at least 1) carries `load.type === 'bodyweight'` with exact
 *      canonical label `'Standardni sklekovi na podu'`.
 *    - `calibrated_incline` accepts ONLY when every completed/partial set (at least 1) carries
 *      `load.type === 'bodyweight'` with exact canonical elevation label matching `activeCalibration`.
 */
export function doesChallengeRecordMatchActiveVariant(
  rec: PerformedExerciseRecord,
  mode: 'calibrated_incline' | 'standard_floor',
  expectedLoadLabel: string,
  activeCalibration: PushupRegressionCalibration | null
): boolean {
  const activeSets = (rec.sets || []).filter(
    s => s && (s.status === 'completed' || s.status === 'partial')
  );
  const expectedLower = expectedLoadLabel.trim().toLowerCase();
  const rawSig =
    typeof rec.variantSignature === 'string' && rec.variantSignature.trim().length > 0
      ? rec.variantSignature.trim().toLowerCase()
      : null;

  // 1. Primary path: canonical display-name-independent variantSignature
  if (rawSig !== null) {
    if (mode === 'standard_floor') {
      if (rawSig !== PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR) return false;
      // Verify no individual set overrides or contradicts standard_floor
      for (const s of activeSets) {
        if (!s.load) continue;
        if (s.load.type !== 'bodyweight') return false;
        const lbl = (s.load.label || '').trim();
        if (lbl.length > 0 && (containsNonStandardFloorMarker(lbl) || lbl.toLowerCase() !== expectedLower)) {
          return false;
        }
      }
      return true;
    }

    if (mode === 'calibrated_incline') {
      if (!activeCalibration) return false;
      if (rawSig !== activeCalibration.variantSignature.trim().toLowerCase()) return false;
      // Verify no individual set overrides to a different elevation/load
      for (const s of activeSets) {
        if (!s.load) continue;
        if (s.load.type !== 'bodyweight') return false;
        const lbl = (s.load.label || '').trim();
        if (lbl.length > 0 && lbl.toLowerCase() !== expectedLower) {
          return false;
        }
      }
      return true;
    }

    return false;
  }

  // 2. Fallback path for pre-existing logs without variantSignature: STRICT FAIL-CLOSED
  if (activeSets.length === 0) return false;

  if (mode === 'calibrated_incline') {
    if (!activeCalibration) return false;
    return activeSets.every(
      s =>
        s.load?.type === 'bodyweight' &&
        typeof s.load.label === 'string' &&
        s.load.label.trim().toLowerCase() === expectedLower
    );
  }

  // mode === 'standard_floor' without variantSignature:
  // Reject any handle/deficit/incline/decline exercise name AND require EVERY active set
  // to positively confirm canonical bodyweight label 'Standardni sklekovi na podu'.
  if (containsNonStandardFloorMarker(rec.name || '')) return false;
  return activeSets.every(
    s =>
      s.load?.type === 'bodyweight' &&
      typeof s.load.label === 'string' &&
      s.load.label.trim().toLowerCase() === STANDARD_FLOOR_LOAD_LABEL.toLowerCase()
  );
}

function classifyChallengeExercisePain(
  rec: PerformedExerciseRecord
): 'none' | 'mild' | 'moderate_or_severe' {
  let maxAttributedIntensity = 0;
  let hasExplicitPainEvents = false;

  if (Array.isArray(rec.painEvents) && rec.painEvents.length > 0) {
    hasExplicitPainEvents = true;
    for (const ev of rec.painEvents) {
      if (!ev) continue;
      // Phase 5.5 rule: pre-existing pain is NEVER attributed to this exercise
      if (ev.onset === 'before_exercise') continue;
      if (typeof ev.intensity === 'number' && Number.isFinite(ev.intensity)) {
        if (ev.intensity > maxAttributedIntensity) {
          maxAttributedIntensity = ev.intensity;
        }
      }
    }
  }

  if (maxAttributedIntensity >= 4) return 'moderate_or_severe';
  if (maxAttributedIntensity >= 2) return 'mild';

  // Fallback to legacy per-exercise painRating only when not explicitly projected from before_exercise-only events
  if (!hasExplicitPainEvents && typeof rec.painRating === 'number' && Number.isFinite(rec.painRating)) {
    if (rec.painRating >= 3) return 'moderate_or_severe';
    if (rec.painRating >= 2) return 'mild';
  }

  return 'none';
}

/**
 * Canonical deduplication identity for Pushup Challenge sessions:
 * - When `log.sessionId` is present (all newly logged sessions), keys by `session::<sessionId>`,
 *   so duplicate saves/syncs/updates of the same execution ALWAYS collapse to 1 session while
 *   two distinct executions on the same date + workoutId remain distinct.
 * - When `log.sessionId` is absent (legacy logs), deterministically keys by `legacy::<dateKey>__<workoutId>`
 *   without ever generating random IDs on load or fabricating new sessions.
 */
export function getCanonicalPushupChallengeSessionKey(log: WorkoutLog): string {
  return getCanonicalWorkoutLogIdentity(log);
}

export function computePushupChallengePlan(params: {
  pushupSubZone: PushupSubZone;
  regressionStatus: PushupRegressionStatus;
  activeCalibration: PushupRegressionCalibration | null;
  effectiveMaxPushups: number;
  pushWorkingReps: number;
  emomPushReps: number;
  midHighDailyTarget: number;
  workoutLogs?: WorkoutLog[];
  asOfDateKey?: string;
}): PushupChallengePlan {
  const {
    pushupSubZone,
    regressionStatus,
    activeCalibration,
    effectiveMaxPushups,
    pushWorkingReps,
    emomPushReps,
    midHighDailyTarget,
    workoutLogs = [],
    asOfDateKey,
  } = params;

  // 1. Temporary pre-calibration phase (benchmark 1–4 without confirmed active calibration)
  if (pushupSubZone === 'low_incline' && regressionStatus !== 'calibrated') {
    const isReconfirm = regressionStatus === 'reconfirmation_needed';
    return {
      mode: 'calibration_temporary',
      isConfirmedNormalChallenge: false,
      sets: 3,
      repsPerSet: 5,
      dailyTarget: 15,
      baseSets: 3,
      minSets: 3,
      maxSets: 3,
      volumeStep: 0,
      volumeAction: 'calibration_hold',
      consecutiveQualifiedSessions: 0,
      suggestLowerElevation: false,
      painStopRecommended: false,
      variantLabel: isReconfirm
        ? 'Povišeni sklekovi (potrebna ponovna potvrda visine)'
        : 'Povišeni sklekovi (privremena kalibracija visine)',
      variantSignature: PUSHUP_VARIANT_SIGNATURE_INCLINE_UNCALIBRATED,
      loadMetadata: {
        type: 'bodyweight',
        label: isReconfirm
          ? 'Povišeni sklekovi (potvrdi visinu)'
          : 'Povišeni sklekovi (kalibracija)',
      },
      explanationHr: isReconfirm
        ? 'Privremeni kalibracijski volumen (3×5 = 15) dok ponovno ne potvrdiš visinu povišenja (8–12 čistih pon. @ 2–3 RIR). Ne tretira se kao normalni Dnevni izazov.'
        : 'Privremeni kalibracijski volumen (3×5 = 15) za pronalazak stabilne visine povišenja (8–12 čistih pon. @ 2–3 RIR). Normalno doziranje Dnevnog izazova kreće nakon potvrde kalibracije.',
    };
  }

  // 2. Mid / High / No benchmark: existing daily target with strictly consistent dynamic sets
  if (
    pushupSubZone === 'mid' ||
    pushupSubZone === 'high' ||
    pushupSubZone === 'default_no_benchmark'
  ) {
    const repsPerSet = clamp(Math.min(pushWorkingReps, emomPushReps), 5, 15);
    const sets = Math.max(1, Math.ceil(midHighDailyTarget / repsPerSet));
    return {
      mode: 'standard_mid_high',
      isConfirmedNormalChallenge: true,
      sets,
      repsPerSet,
      dailyTarget: midHighDailyTarget,
      baseSets: sets,
      minSets: Math.max(1, sets - 2),
      maxSets: sets + 2,
      volumeStep: 0,
      volumeAction: 'maintain',
      consecutiveQualifiedSessions: 0,
      suggestLowerElevation: false,
      painStopRecommended: false,
      variantLabel:
        pushupSubZone === 'default_no_benchmark'
          ? 'Sklekovi na ručkama ili podu'
          : 'Duboki sklekovi na ručkama',
      variantSignature:
        pushupSubZone === 'default_no_benchmark'
          ? PUSHUP_VARIANT_SIGNATURE_DEFAULT
          : PUSHUP_VARIANT_SIGNATURE_HANDLES_MID_HIGH,
      explanationHr: `Cilj kroz dan: ${midHighDailyTarget} ponavljanja u čistim serijama (~${repsPerSet} pon., RIR ≥ 4).`,
    };
  }

  // 3. Low zone: either calibrated incline (1–4) or standard floor (5–10)
  const isCalibratedIncline = pushupSubZone === 'low_incline' && activeCalibration !== null;
  const mode: 'calibrated_incline' | 'standard_floor' = isCalibratedIncline
    ? 'calibrated_incline'
    : 'standard_floor';

  const repsPerSet = isCalibratedIncline
    ? clamp(Math.round(activeCalibration!.calibratedWorkingReps * 0.5), 4, 6)
    : clamp(Math.floor(effectiveMaxPushups * 0.4), 2, 4);

  const baseSets = isCalibratedIncline ? 4 : 5;
  const minSets = isCalibratedIncline ? 3 : 4;
  const maxSets = isCalibratedIncline
    ? 6
    : effectiveMaxPushups <= 6
      ? 8
      : effectiveMaxPushups <= 9
        ? 9
        : 10;

  const variantLabel = isCalibratedIncline
    ? `Povišeni sklekovi (${formatInclineCalibrationSurfaceHr(activeCalibration!)})`
    : STANDARD_FLOOR_LOAD_LABEL;
  const variantSignature = isCalibratedIncline
    ? activeCalibration!.variantSignature
    : PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR;
  const loadMetadata: PerformedSetLoad = {
    type: 'bodyweight',
    label: isCalibratedIncline
      ? formatInclineLoadLabel(activeCalibration!)
      : STANDARD_FLOOR_LOAD_LABEL,
  };

  // Deduplicate completed challenge logs by canonical session identity
  // (`session::<sessionId>` for new logs, deterministic `legacy::<dateKey>__<workoutId>` for legacy logs)
  // so duplicate saves, updates, or repeated syncs NEVER count the same session twice,
  // while two genuinely distinct sessions with different sessionIds on the same day remain separate.
  const deduplicatedBySession = new Map<string, WorkoutLog>();
  for (const log of workoutLogs) {
    if (!log || log.status !== 'completed') continue;
    if (log.sessionConfirmedWithoutExerciseTracking === true) continue;
    if (asOfDateKey && log.dateKey > asOfDateKey) continue;
    if (isCalibratedIncline && log.dateKey < activeCalibration!.calibratedAt) continue;

    const sessionKey = getCanonicalPushupChallengeSessionKey(log);
    const existing = deduplicatedBySession.get(sessionKey);
    if (!existing) {
      deduplicatedBySession.set(sessionKey, log);
    } else {
      const existingTs = existing.completedAt || '';
      const incomingTs = log.completedAt || '';
      if (incomingTs > existingTs) {
        deduplicatedBySession.set(sessionKey, log);
      } else if (incomingTs === existingTs) {
        // Deterministically prefer richer v2 structured record when timestamps tie
        const existingHasPerformed = Array.isArray(existing.performedExercises) && existing.performedExercises.length > 0;
        const incomingHasPerformed = Array.isArray(log.performedExercises) && log.performedExercises.length > 0;
        if (incomingHasPerformed || !existingHasPerformed) {
          deduplicatedBySession.set(sessionKey, log);
        }
      }
    }
  }

  const relevantLogs = Array.from(deduplicatedBySession.values()).sort((a, b) => {
    const byDate = a.dateKey.localeCompare(b.dateKey);
    if (byDate !== 0) return byDate;
    const byCompletedAt = (a.completedAt || '').localeCompare(b.completedAt || '');
    if (byCompletedAt !== 0) return byCompletedAt;
    return getCanonicalPushupChallengeSessionKey(a).localeCompare(
      getCanonicalPushupChallengeSessionKey(b)
    );
  });

  const referenceDate =
    asOfDateKey ||
    (relevantLogs.length > 0 ? relevantLogs[relevantLogs.length - 1].dateKey : undefined);

  let step = 0;
  const minStep = minSets - baseSets; // -1
  const maxStep = maxSets - baseSets;
  let consecutiveQualified = 0;
  let lastAction: PushupChallengeVolumeAction = 'maintain';
  let painStopRecommended = false;

  for (const log of relevantLogs) {
    if (referenceDate && diffCalendarDays(referenceDate, log.dateKey) > 28) continue;
    if (!Array.isArray(log.performedExercises)) continue;

    const rec = log.performedExercises.find(
      p => p.exerciseId === 'chal_pushups' && p.status === 'completed'
    );
    if (!rec) continue;
    if (!doesChallengeRecordMatchActiveVariant(rec, mode, loadMetadata.label!, activeCalibration)) {
      continue;
    }

    const painLevel = classifyChallengeExercisePain(rec);
    const quality = rec.executionQuality ?? null;

    const allSets = Array.isArray(rec.sets) ? rec.sets.filter(Boolean) : [];
    const completedSets = allSets.filter(s => s.status === 'completed');
    const activeSets = allSets.filter(s => s.status === 'completed' || s.status === 'partial');

    const plannedSetsForLog =
      typeof rec.plannedSets === 'number' && Number.isFinite(rec.plannedSets) && rec.plannedSets >= 1
        ? Math.round(rec.plannedSets)
        : clamp(baseSets + step, minSets, maxSets);

    // Check set completeness strictly for volume increase:
    // - zero skipped, partial, or pending sets
    // - zero extra sets outside prescribed 1..plannedSetsForLog
    // - exact plannedSetsForLog distinct completed set numbers
    const hasIncompleteOrSkippedSets = allSets.some(s => s.status !== 'completed');
    const hasOutOfBoundsOrExtraSets =
      allSets.length > plannedSetsForLog ||
      allSets.some(
        s => !Number.isInteger(s.setNumber) || s.setNumber < 1 || s.setNumber > plannedSetsForLog
      );
    const uniqueCompletedSetNumbers = new Set(completedSets.map(s => s.setNumber));
    const allExpectedSetsCompleted =
      plannedSetsForLog > 0 &&
      !hasIncompleteOrSkippedSets &&
      !hasOutOfBoundsOrExtraSets &&
      completedSets.length === plannedSetsForLog &&
      uniqueCompletedSetNumbers.size === plannedSetsForLog;

    // Strict per-set RIR completeness for volume increase:
    // EVERY completed set MUST have an explicitly recorded valid RIR (0..10);
    // qualification uses MINIMUM RIR across all completed sets (NEVER average or default).
    const allCompletedSetsHaveValidRir =
      allExpectedSetsCompleted && completedSets.every(s => isValidSetRir(s.rir));
    const completeSessionMinRir = allCompletedSetsHaveValidRir
      ? Math.min(...completedSets.map(s => s.rir as number))
      : null;

    // For safety tolerance regression (RIR <= 1), still inspect any valid recorded RIR sample
    // across completed/partial sets so excessive effort on an incomplete session still regresses safely.
    const recordedValidRirs = activeSets.map(s => s.rir).filter(isValidSetRir);
    const lowestRecordedRir =
      recordedValidRirs.length > 0 ? Math.min(...recordedValidRirs) : null;

    const setsTotalReps = activeSets.reduce((acc, s) => acc + (s.reps || 0), 0);
    const achievedReps =
      setsTotalReps > 0
        ? setsTotalReps
        : typeof rec.actualCount === 'number' && rec.actualCount > 0
          ? rec.actualCount
          : 0;
    const expectedTargetForLog = plannedSetsForLog * repsPerSet;
    const metTargetVolume = achievedReps >= Math.ceil(expectedTargetForLog * 0.9);

    // 1. Moderate/severe exercise-attributed pain -> immediate stop/regress to minSets
    if (painLevel === 'moderate_or_severe') {
      consecutiveQualified = 0;
      step = minStep;
      lastAction = 'regress_pain_stop';
      painStopRecommended = true;
      continue;
    }

    // 2. Mild pain, compromised quality, too_hard, or confirmed low RIR (<= 1) -> step down 1 set
    if (
      painLevel === 'mild' ||
      quality === 'compromised' ||
      log.difficultyFeedback === 'too_hard' ||
      (lowestRecordedRir !== null && lowestRecordedRir <= 1)
    ) {
      consecutiveQualified = 0;
      step = Math.max(minStep, step - 1);
      lastAction = 'regress_tolerance';
      painStopRecommended = false;
      continue;
    }

    painStopRecommended = false;

    // 3. Strict increase eligibility:
    //    - ALL prescribed working sets completed (no skipped/partial/pending/extra sets)
    //    - completed >= 90% target volume
    //    - no exercise-attributed pain (before_exercise ignored)
    //    - explicit clean or solid executionQuality
    //    - EVERY completed set has an explicit valid RIR (0..10)
    //    - MINIMUM RIR across all completed sets >= 4
    const qualifiesForIncrease =
      allExpectedSetsCompleted &&
      metTargetVolume &&
      (quality === 'clean' || quality === 'solid') &&
      allCompletedSetsHaveValidRir &&
      completeSessionMinRir !== null &&
      completeSessionMinRir >= 4;

    if (qualifiesForIncrease) {
      consecutiveQualified += 1;
      if (consecutiveQualified >= 2 && step < maxStep) {
        step += 1;
        consecutiveQualified = 0;
        lastAction = 'increase';
      } else {
        lastAction = 'maintain';
      }
    } else {
      // Missing RIR on any set, incomplete sets, RIR < 4, or insufficient volume -> hold & reset streak
      consecutiveQualified = 0;
      lastAction = 'maintain';
    }
  }

  const finalSets = clamp(baseSets + step, minSets, maxSets);
  const dailyTarget = finalSets * repsPerSet;
  const suggestLowerElevation =
    isCalibratedIncline &&
    finalSets >= maxSets &&
    activeCalibration!.calibratedWorkingReps >= 12 &&
    !painStopRecommended &&
    lastAction !== 'regress_tolerance' &&
    lastAction !== 'regress_pain_stop';

  let explanationHr: string;
  if (lastAction === 'regress_pain_stop') {
    explanationHr =
      'Volumen je smanjen na minimum zbog umjerene/jače boli na zadnjoj sesiji. Preporučuje se viša površina (lakša regresija) ili preskakanje potisaka dok se simptomi ne smire.';
  } else if (lastAction === 'regress_tolerance') {
    explanationHr = `Volumen je privremeno smanjen na ${finalSets}×${repsPerSet} (${dailyTarget}) zbog pada kvalitete ili nelagode na zadnjoj sesiji. Fokus na čistu tehniku i RIR ≥ 4.`;
  } else if (suggestLowerElevation) {
    explanationHr = `Dosegnut je gornji volumen u ovoj povišenoj varijanti (${finalSets}×${repsPerSet} = ${dailyTarget}). Sljedeći korak je spuštanje visine površine i kratka rekalibracija.`;
  } else if (lastAction === 'increase') {
    explanationHr = `Volumen povećan na ${finalSets}×${repsPerSet} (${dailyTarget}) nakon 2 uzastopne čiste, bezbolne sesije s potvrđenim RIR ≥ 4 na svim serijama iste varijante.`;
  } else {
    explanationHr = `Konzervativni submaksimalni volumen: ${finalSets} serija × ${repsPerSet} pon. (${dailyTarget} ukupno, cilj RIR ≥ 4). Povećanje (+1 serija) tek nakon 2 uzastopne potpune, čiste sesije bez boli s evidentiranim RIR ≥ 4 na svakoj seriji.`;
  }

  return {
    mode,
    isConfirmedNormalChallenge: true,
    sets: finalSets,
    repsPerSet,
    dailyTarget,
    baseSets,
    minSets,
    maxSets,
    volumeStep: step,
    volumeAction: lastAction,
    consecutiveQualifiedSessions: consecutiveQualified,
    suggestLowerElevation,
    painStopRecommended,
    variantLabel,
    variantSignature,
    loadMetadata,
    explanationHr,
  };
}

const LEGACY_CONSERVATIVE_FACTOR = 0.9;

function classifyScalingZone(
  testId: BenchmarkTestId,
  sourceQuality: 'valid' | 'legacy_unverified' | 'none',
  effectiveValue: number
): BenchmarkScalingZone {
  if (sourceQuality === 'none' || testId === 'bench_upper_back_hold') return 'none';
  if (testId === 'bench_max_pushups') {
    if (effectiveValue <= 10) return 'low';
    if (effectiveValue < 30) return 'mid';
    return 'high';
  }
  if (testId === 'bench_wall_sit') {
    if (effectiveValue <= 40) return 'low';
    if (effectiveValue <= 120) return 'mid';
    return 'high';
  }
  // bench_plank
  if (effectiveValue <= 40) return 'low';
  if (effectiveValue <= 115) return 'mid';
  return 'high';
}

function resolveTestScalingSource(
  sortedAsc: BenchmarkResult[],
  testId: BenchmarkTestId,
  fallbackValue: number
): BenchmarkTestScalingSource {
  for (let i = sortedAsc.length - 1; i >= 0; i -= 1) {
    const entry = sortedAsc[i];
    if (!isBenchmarkTestUsableForScaling(entry, testId)) continue;
    const rawValue = getBenchmarkTestValue(entry, testId);
    const quality = getEffectiveBenchmarkTestQuality(entry, testId);
    if (quality === 'valid') {
      return {
        testId,
        rawValue,
        effectiveValue: rawValue,
        sourceDateKey: entry.dateKey,
        sourceQuality: 'valid',
        scalingZone: classifyScalingZone(testId, 'valid', rawValue),
      };
    }
    if (quality === 'legacy_unverified') {
      const damped = Math.max(1, Math.round(rawValue * LEGACY_CONSERVATIVE_FACTOR));
      return {
        testId,
        rawValue,
        effectiveValue: damped,
        sourceDateKey: entry.dateKey,
        sourceQuality: 'legacy_unverified',
        scalingZone: classifyScalingZone(testId, 'legacy_unverified', damped),
      };
    }
  }

  return {
    testId,
    rawValue: null,
    effectiveValue: fallbackValue,
    sourceDateKey: null,
    sourceQuality: 'none',
    scalingZone: 'none',
  };
}

/**
 * Computes Pushups working targets across:
 * - No benchmark: conservative default from calisthenicsLevel
 * - Low Incline (1–4): individual incline calibration (temporary calibration targets before calibration; calibrated W=8..12 after)
 * - Low Floor (5–10): standard floor pushups (NO deep handles!), strictly submaximal (< max)
 * - Mid (11–29) & High (30+): existing mid/high scaling with deep handles / deficit / decline
 */
function computePushupTargets(params: {
  effectiveMaxPushups: number;
  sourceQuality: 'valid' | 'legacy_unverified' | 'none';
  regressionStatus: PushupRegressionStatus;
  activeCalibration: PushupRegressionCalibration | null;
  fallbackChallengePushups?: number;
}): {
  pushTier: 1 | 2 | 3 | 4;
  pushupSubZone: PushupSubZone;
  pushWorkingReps: number;
  strengthCPushReps: number;
  emomPushReps: number;
  pyramidPeak: number;
  midHighDailyTarget: number;
} {
  const {
    effectiveMaxPushups,
    sourceQuality,
    regressionStatus,
    activeCalibration,
    fallbackChallengePushups,
  } = params;

  if (sourceQuality === 'none') {
    const pushWorkingReps = clamp(Math.round(effectiveMaxPushups * 0.55), 8, 14);
    const strengthCPushReps = Math.max(6, Math.round(pushWorkingReps * 0.85));
    const emomPushReps = clamp(Math.round(effectiveMaxPushups * 0.45), 5, 11);
    const pyramidPeak = effectiveMaxPushups >= 14 ? 6 : 5;
    return {
      pushTier: 1,
      pushupSubZone: 'default_no_benchmark',
      pushWorkingReps,
      strengthCPushReps,
      emomPushReps,
      pyramidPeak,
      midHighDailyTarget: fallbackChallengePushups || 100,
    };
  }

  // Low Incline sub-zone (benchmark 1–4): NEVER use standard floor 1RM attempts or deep handles
  if (effectiveMaxPushups <= 4) {
    if (regressionStatus === 'calibrated' && activeCalibration) {
      const W = clamp(activeCalibration.calibratedWorkingReps, 8, 12);
      return {
        pushTier: 1,
        pushupSubZone: 'low_incline',
        pushWorkingReps: W,
        strengthCPushReps: clamp(Math.round(W * 0.8), 6, 10),
        emomPushReps: clamp(Math.round(W * 0.6), 5, 7),
        pyramidPeak: W >= 10 ? 4 : 3,
        midHighDailyTarget: 20,
      };
    }

    // Temporary pre-calibration state ('uncalibrated' or 'reconfirmation_needed')
    return {
      pushTier: 1,
      pushupSubZone: 'low_incline',
      pushWorkingReps: 8,
      strengthCPushReps: 6,
      emomPushReps: 5,
      pyramidPeak: 3,
      midHighDailyTarget: 15,
    };
  }

  // Low Floor sub-zone (benchmark 5–10): standard floor pushups, NO deep handles, strictly submaximal
  if (effectiveMaxPushups <= 10) {
    const pushWorkingReps = Math.min(
      effectiveMaxPushups - 1,
      Math.max(3, Math.round(effectiveMaxPushups * 0.6))
    );
    const strengthCPushReps = Math.max(
      2,
      Math.min(pushWorkingReps - 1, Math.round(pushWorkingReps * 0.8))
    );
    const emomPushReps = Math.min(
      pushWorkingReps,
      Math.max(2, Math.floor(effectiveMaxPushups * 0.4))
    );
    const pyramidPeak =
      effectiveMaxPushups <= 5 ? 2 : effectiveMaxPushups <= 7 ? 3 : 4;

    return {
      pushTier: 1,
      pushupSubZone: 'low_floor',
      pushWorkingReps,
      strengthCPushReps,
      emomPushReps,
      pyramidPeak,
      midHighDailyTarget: clamp(Math.round((effectiveMaxPushups * 3) / 5) * 5, 10, 40),
    };
  }

  // Mid zone (11..29): standard ~55% working reps, ~45% EMOM reps
  if (effectiveMaxPushups < 30) {
    let pushTier: 1 | 2 | 3 | 4 = 1;
    if (effectiveMaxPushups >= 20) pushTier = 3;
    else if (effectiveMaxPushups >= 12) pushTier = 2;

    const pushWorkingReps = clamp(Math.round(effectiveMaxPushups * 0.55), 6, 16);
    const strengthCPushReps = Math.max(6, Math.round(Math.min(15, pushWorkingReps) * 0.85));
    const emomPushReps = clamp(Math.round(effectiveMaxPushups * 0.45), 5, 13);
    const pyramidPeak =
      effectiveMaxPushups >= 28
        ? 8
        : effectiveMaxPushups >= 20
          ? 7
          : effectiveMaxPushups >= 14
            ? 6
            : 5;
    const midHighDailyTarget = clamp(Math.round((effectiveMaxPushups * 4) / 10) * 10, 40, 120);

    return {
      pushTier,
      pushupSubZone: 'mid',
      pushWorkingReps,
      strengthCPushReps,
      emomPushReps,
      pyramidPeak,
      midHighDailyTarget,
    };
  }

  // High zone (30+): cap rep volume and shift stimulus to tempo/deficit/decline
  const pushWorkingReps = clamp(Math.round(effectiveMaxPushups * 0.55), 16, 22);
  const strengthCPushReps = Math.max(6, Math.round(Math.min(15, pushWorkingReps) * 0.85));
  const emomPushReps = clamp(Math.round(effectiveMaxPushups * 0.45), 13, 16);
  const pyramidPeak = 8;
  const midHighDailyTarget = clamp(Math.round((effectiveMaxPushups * 4) / 10) * 10, 120, 150);

  return {
    pushTier: 4,
    pushupSubZone: 'high',
    pushWorkingReps,
    strengthCPushReps,
    emomPushReps,
    pyramidPeak,
    midHighDailyTarget,
  };
}

/**
 * Computes Wall Sit working targets across Low (1-40s), Mid (41-120s), and High (>120s) zones.
 * Monotonic across all positive integers; NEVER exceeds `effectiveWallSitSec`.
 */
function computeWallSitTargets(effectiveWallSitSec: number): {
  wallSitWorkSec: number;
  emomWallSitSec: number;
} {
  if (effectiveWallSitSec <= 40) {
    // Low zone: exact conservative rounding below 15s, 5s increments for 15..40s, never > max
    const wallSitWorkSec =
      effectiveWallSitSec < 15
        ? Math.max(1, Math.min(effectiveWallSitSec, Math.round(effectiveWallSitSec * 0.7)))
        : Math.min(effectiveWallSitSec, Math.max(10, roundToFive(effectiveWallSitSec * 0.7)));
    const emomWallSitSec =
      effectiveWallSitSec < 15
        ? Math.max(1, Math.min(wallSitWorkSec, Math.round(effectiveWallSitSec * 0.6)))
        : Math.min(wallSitWorkSec, Math.max(10, roundToFive(effectiveWallSitSec * 0.6)));
    return { wallSitWorkSec, emomWallSitSec };
  }

  if (effectiveWallSitSec <= 120) {
    // Mid zone (41..120s): ~70% working hold (30..85s), ~60% EMOM (25..45s)
    const wallSitWorkSec = clamp(roundToFive(effectiveWallSitSec * 0.7), 30, 85);
    const emomWallSitSec = clamp(roundToFive(effectiveWallSitSec * 0.6), 25, 45);
    return { wallSitWorkSec, emomWallSitSec };
  }

  // High zone (>120s): safe upper cap (90s regular / 45s EMOM to preserve >=15s EMOM rest)
  return { wallSitWorkSec: 90, emomWallSitSec: 45 };
}

/**
 * Computes Front Plank working targets across Low (1-40s), Mid (41-115s), and High (>=116s) zones.
 * Monotonic across all positive integers; NEVER exceeds `effectivePlankSec`.
 */
function computePlankTargets(effectivePlankSec: number): {
  plankWorkSec: number;
  emomPlankWorkSec: number;
} {
  if (effectivePlankSec <= 40) {
    const plankWorkSec =
      effectivePlankSec < 15
        ? Math.max(1, Math.min(effectivePlankSec, Math.round(effectivePlankSec * 0.68)))
        : Math.min(effectivePlankSec, Math.max(10, roundToFive(effectivePlankSec * 0.68)));
    const emomPlankWorkSec =
      effectivePlankSec < 15
        ? Math.max(1, Math.min(plankWorkSec, Math.round(effectivePlankSec * 0.58)))
        : Math.min(plankWorkSec, Math.max(10, roundToFive(effectivePlankSec * 0.58)));
    return { plankWorkSec, emomPlankWorkSec };
  }

  if (effectivePlankSec <= 115) {
    const plankWorkSec = clamp(roundToFive(effectivePlankSec * 0.68), 30, 75);
    const emomPlankWorkSec = clamp(roundToFive(effectivePlankSec * 0.58), 25, 45);
    return { plankWorkSec, emomPlankWorkSec };
  }

  // High zone (>=116s): cap at 80s regular / 45s EMOM
  return { plankWorkSec: 80, emomPlankWorkSec: 45 };
}

/**
 * Computes conservative, direct-only workout scaling from valid Benchmark results.
 *
 * Key Benchmark 2.0 invariants:
 * 1. Resolves each of the 4 tests independently by walking sorted history backwards for the latest
 *    usable (`valid`, or conservative `legacy_unverified`) measurement. A partial newer benchmark
 *    NEVER wipes an older valid result of another test.
 * 2. Ignores `submaximal`, `pain_stopped`, `modified`, `not_performed`, disqualifying `stopReason`s,
 *    exercise-attributed pain (`during_exercise` / `after_exercise`), and `0` values.
 * 3. Respects actual measured capability across Low / Mid / High zones — NEVER inflates working
 *    targets above measured capability.
 * 4. Only scales directly tied exercises (Pushups, Wall Sit, Front Plank). Prone W-Hold is tracked
 *    for longitudinal progress comparison ONLY and does NOT auto-scale workout exercises.
 */
export function computeBenchmarkScaling(
  progression: BenchmarkScalingInput,
  workoutLogs: WorkoutLog[] = [],
  asOfDateKey?: string
): BenchmarkScaling {
  const effectiveAsOfDateKey =
    asOfDateKey && isValidDateKey(asOfDateKey) ? asOfDateKey : getZagrebDateString();
  const sortedAsc = sortBenchmarkHistory(progression.benchmarkHistory).filter(
    item => isValidDateKey(item.dateKey) && item.dateKey <= effectiveAsOfDateKey
  );
  const latest = sortedAsc.length > 0 ? sortedAsc[sortedAsc.length - 1] : null;
  const previous = sortedAsc.length > 1 ? sortedAsc[sortedAsc.length - 2] : null;
  const hasBenchmark = Boolean(latest);

  // Conservative defaults when no usable measurement exists for a specific test.
  // These are intentionally independent of the global calisthenics program level:
  // unrelated strength/conditioning completions are not evidence of push-up, Wall Sit,
  // plank, or upper-back-hold capacity. Only a usable test result may raise these targets.
  const defaultPushups = 12;
  const defaultWallSitSec = 45;
  const defaultPlankSec = 45;
  const defaultUpperBackSec = 35;

  const pushupsSource = resolveTestScalingSource(sortedAsc, 'bench_max_pushups', defaultPushups);
  const wallSitSource = resolveTestScalingSource(sortedAsc, 'bench_wall_sit', defaultWallSitSec);
  const plankSource = resolveTestScalingSource(sortedAsc, 'bench_plank', defaultPlankSec);
  const upperBackSource = resolveTestScalingSource(
    sortedAsc,
    'bench_upper_back_hold',
    defaultUpperBackSec
  );

  // Only the 3 directly-scaled tests drive workout scaling (W-Hold is tracking/comparison only)
  const scaledSources = [pushupsSource, wallSitSource, plankSource];
  const allSources = [pushupsSource, wallSitSource, plankSource, upperBackSource];
  const hasAnyScalingBenchmark = scaledSources.some(s => s.sourceQuality !== 'none');
  const hasLegacyUnverifiedSource = allSources.some(s => s.sourceQuality === 'legacy_unverified');

  // --- 1. PUSHUPS (horizontal push only) ---
  const effectiveMaxPushups = pushupsSource.effectiveValue;
  const calibrationEval = evaluatePushupRegressionCalibrationStatus({
    pushupsSource,
    sortedHistoryAsc: sortedAsc,
    storedCalibration: progression.pushupRegressionCalibration,
  });

  const {
    pushTier,
    pushupSubZone,
    pushWorkingReps,
    strengthCPushReps,
    emomPushReps,
    pyramidPeak,
    midHighDailyTarget,
  } = computePushupTargets({
    effectiveMaxPushups,
    sourceQuality: pushupsSource.sourceQuality,
    regressionStatus: calibrationEval.status,
    activeCalibration: calibrationEval.activeCalibration,
    fallbackChallengePushups: progression.challengePushups,
  });

  const pushupChallengePlan = computePushupChallengePlan({
    pushupSubZone,
    regressionStatus: calibrationEval.status,
    activeCalibration: calibrationEval.activeCalibration,
    effectiveMaxPushups,
    pushWorkingReps,
    emomPushReps,
    midHighDailyTarget,
    workoutLogs,
    asOfDateKey,
  });

  const pushupChallengeDailyTarget = pushupChallengePlan.dailyTarget;
  const pyramidSetsCount = pyramidPeak * 2 - 1;
  const pyramidTotalReps = pyramidPeak * pyramidPeak;
  const pyramidSequenceLabel = buildPyramidSequence(pyramidPeak);

  let pushVariationName: string;
  let pushVariationTip: string;
  let pushupVariantLabel: string;
  let pushLoadMetadata: PerformedSetLoad | undefined;

  if (pushupSubZone === 'low_incline') {
    if (calibrationEval.status === 'calibrated' && calibrationEval.activeCalibration) {
      const surfaceHr = formatInclineCalibrationSurfaceHr(calibrationEval.activeCalibration);
      pushupVariantLabel = `Povišeni sklekovi (${surfaceHr})`;
      pushVariationName = `Povišeni sklekovi (${surfaceHr})`;
      pushVariationTip = `Individualno kalibrirana povišena varijanta (${surfaceHr}; baza ${calibrationEval.activeCalibration.calibratedWorkingReps} pon. @ ${calibrationEval.activeCalibration.calibratedRir} RIR). Zadrži ravnu liniju tijela i čisti pokret bez propadanja lumbalnog dijela.`;
      pushLoadMetadata = {
        type: 'bodyweight',
        label: formatInclineLoadLabel(calibrationEval.activeCalibration),
      };
    } else if (calibrationEval.status === 'reconfirmation_needed') {
      pushupVariantLabel = 'Povišeni sklekovi (potrebna potvrda visine)';
      pushVariationName = 'Povišeni sklekovi – ponovna potvrda visine (kalibracija)';
      pushVariationTip =
        calibrationEval.reconfirmationReasonHr ||
        'Ponovno potvrdi visinu povišenja na kojoj možeš izvesti 8–12 tehnički čistih ponavljanja uz 2–3 RIR bez boli.';
      pushLoadMetadata = {
        type: 'bodyweight',
        label: 'Povišeni sklekovi (potvrdi visinu)',
      };
    } else {
      pushupVariantLabel = 'Povišeni sklekovi (kalibracija visine)';
      pushVariationName = 'Povišeni sklekovi – individualna kalibracija visine';
      pushVariationTip =
        'Benchmark je 1–4 standardna skleka: odaberi stabilnu povišenu površinu (zid, kuhinjski pult, stol ili kauč) na kojoj možeš napraviti 8–12 tehnički čistih ponavljanja uz 2–3 RIR i spremi kalibraciju. Duboki deficit se ne koristi u ovoj zoni.';
      pushLoadMetadata = {
        type: 'bodyweight',
        label: 'Povišeni sklekovi (kalibracija)',
      };
    }
  } else if (pushupSubZone === 'low_floor') {
    pushupVariantLabel = 'Standardni sklekovi na podu';
    pushVariationName = 'Standardni sklekovi na podu (submaksimalna gradnja snage)';
    pushVariationTip =
      'Benchmark je 5–10 standardnih sklekova: radi isključivo standardne sklekove na podu u submaksimalnim serijama (bez dodatnog deficita dok benchmark ne prijeđe 10).';
    pushLoadMetadata = {
      type: 'bodyweight',
      label: 'Standardni sklekovi na podu',
    };
  } else if (pushTier === 4) {
    pushupVariantLabel = 'Duboki sklekovi na ručkama (Decline)';
    pushVariationName = 'Duboki sklekovi na ručkama s podignutim stopalima (Decline / 3-1-1 tempo)';
    pushVariationTip =
      'Stopala osloni na yoga blokove ili rub kauča uz ručke za veći stimulans prsa i gornjeg dijela tijela.';
  } else if (pushTier === 3) {
    pushupVariantLabel = 'Duboki sklekovi na ručkama (Deficit Pause)';
    pushVariationName = 'Duboki sklekovi na ručkama s 1s pauzom na dnu (Deficit Pause)';
    pushVariationTip =
      'Koristi obje ručke za sklekove i spusti prsa ispod razine dlanova uz 1 sekundu mrtve pauze na dnu (bez odbijanja).';
  } else if (pushTier === 2) {
    pushupVariantLabel = 'Duboki sklekovi na ručkama';
    pushVariationName = 'Duboki sklekovi na ručkama (pun opseg pokreta)';
    pushVariationTip =
      'Ručke za sklekove čuvaju zapešća u neutralnom položaju i daju dublje istezanje prsnih mišića.';
  } else {
    pushupVariantLabel = 'Kontrolirani sklekovi na ručkama ili podu';
    pushVariationName = 'Kontrolirani sklekovi na ručkama ili s blagog povišenja';
    pushVariationTip =
      'Ručke za sklekove na podu ili dlanovi na rubu kauča za čistu formu bez propadanja donjih leđa.';
  }

  const pushTempo =
    pushTier >= 3
      ? '3s spuštanje · 1s pauza dolje · kontroliran potisak'
      : '2s kontrolirano spuštanje · 1s gore';

  // --- 2. WALL SIT (Wall Sit holds only) ---
  const effectiveWallSitSec = wallSitSource.effectiveValue;
  const { wallSitWorkSec, emomWallSitSec } = computeWallSitTargets(effectiveWallSitSec);

  // --- 3. FRONT PLANK (front plank holds only) ---
  const effectivePlankSec = plankSource.effectiveValue;
  const { plankWorkSec, emomPlankWorkSec } = computePlankTargets(effectivePlankSec);

  // --- 4. PRONE W-HOLD (tracked for comparison only; no automatic workout scaling) ---
  const effectiveUpperBackSec = upperBackSource.effectiveValue;

  const activeParts: string[] = [];
  if (pushupsSource.sourceQuality !== 'none') {
    const pushDetail =
      pushupSubZone === 'low_incline'
        ? calibrationEval.status === 'calibrated' && calibrationEval.activeCalibration
          ? `Sklekovi ${pushupsSource.rawValue} → Povišeni (${formatInclineCalibrationSurfaceHr(
              calibrationEval.activeCalibration
            )}) ${pushWorkingReps} pon.`
          : `Sklekovi ${pushupsSource.rawValue} → Povišeni (čeka kalibraciju visine)`
        : pushupSubZone === 'low_floor'
          ? `Sklekovi ${pushupsSource.rawValue} → Standardni na podu ${pushWorkingReps} pon.`
          : `Sklekovi ${pushupsSource.rawValue} → rad ${pushWorkingReps} pon. / Piramida 1-${pyramidPeak}-1`;
    activeParts.push(
      `${pushDetail}${pushupsSource.sourceQuality === 'legacy_unverified' ? ' (stari zapis)' : ''}`
    );
  }
  if (wallSitSource.sourceQuality !== 'none') {
    activeParts.push(
      `Wall Sit ${wallSitSource.rawValue}s → rad ${wallSitWorkSec}s${
        wallSitSource.sourceQuality === 'legacy_unverified' ? ' (stari zapis)' : ''
      }`
    );
  }
  if (plankSource.sourceQuality !== 'none') {
    activeParts.push(
      `Plank ${plankSource.rawValue}s → rad ${plankWorkSec}s${
        plankSource.sourceQuality === 'legacy_unverified' ? ' (stari zapis)' : ''
      }`
    );
  }
  if (upperBackSource.sourceQuality !== 'none') {
    activeParts.push(
      `W-Hold ${upperBackSource.rawValue}s (samo praćenje)${
        upperBackSource.sourceQuality === 'legacy_unverified' ? ' [stari zapis]' : ''
      }`
    );
  }

  const summaryTagline =
    activeParts.length > 0
      ? `Izravno benchmark skaliranje: ${activeParts.join(' · ')}`
      : 'Bez valjanog benchmarka za izravno skaliranje — koriste se konzervativne osnovne mete i stvarna evidencija treninga.';

  const formatAiSource = (s: BenchmarkTestScalingSource, label: string, unit: string, work: string) => {
    if (s.sourceQuality === 'none') return `${label}: nema valjanog mjerenja (konzervativna baza)`;
    const tag =
      s.sourceQuality === 'legacy_unverified'
        ? `stari zapis ${s.sourceDateKey}, kvaliteta nije evidentirana`
        : `valjan ${s.sourceDateKey}`;
    return `${label}=${s.rawValue}${unit} [${tag}] → ${work}`;
  };

  const pushAiWorkLabel =
    pushupSubZone === 'low_incline'
      ? calibrationEval.status === 'calibrated' && calibrationEval.activeCalibration
        ? `povišeni sklekovi (${formatInclineCalibrationSurfaceHr(
            calibrationEval.activeCalibration
          )}) ${pushWorkingReps} pon., Dnevni izazov ${pushupChallengePlan.sets}×${pushupChallengePlan.repsPerSet}`
        : 'povišeni sklekovi — potrebna kalibracija visine (8–12 čistih pon. @ 2–3 RIR)'
      : pushupSubZone === 'low_floor'
        ? `standardni sklekovi na podu ${pushWorkingReps} pon. (bez dubokih ručki), Dnevni izazov ${pushupChallengePlan.sets}×${pushupChallengePlan.repsPerSet}`
        : `radni sklekovi ~${pushWorkingReps} pon., Piramida 1-${pyramidPeak}-1`;

  const aiPromptSummary =
    hasAnyScalingBenchmark || upperBackSource.sourceQuality !== 'none'
      ? `Izravno Benchmark skaliranje (ne primjenjuje se na nepovezane vježbe): ${formatAiSource(
          pushupsSource,
          'Max Sklekovi',
          '',
          pushAiWorkLabel
        )} | ${formatAiSource(
          wallSitSource,
          'Wall Sit',
          's',
          `radni Wall Sit ${wallSitWorkSec}s`
        )} | ${formatAiSource(
          plankSource,
          'Plank',
          's',
          `prednji plank ${plankWorkSec}s`
        )} | ${formatAiSource(
          upperBackSource,
          'Prone W-Hold',
          's',
          'samo praćenje izdržljivosti lopatica (ne skalira treninge)'
        )}.`
      : 'Nema valjanog Benchmark rezultata za izravno skaliranje — vježbe koriste konzervativne osnovne mete i stvarnu evidenciju serija/ponavljanja.';

  return {
    hasBenchmark,
    hasAnyScalingBenchmark,
    hasLegacyUnverifiedSource,
    latestBenchmark: latest,
    previousBenchmark: previous,
    latestBenchmarkDate: latest?.dateKey || null,
    pushupsSource,
    wallSitSource,
    plankSource,
    upperBackSource,
    effectiveMaxPushups,
    pushTier,
    pushupSubZone,
    pushupRegressionStatus: calibrationEval.status,
    activePushupCalibration: calibrationEval.activeCalibration,
    stalePushupCalibration: calibrationEval.staleCalibration,
    legacyUnconfirmedPushupCalibration: calibrationEval.legacyUnconfirmedCalibration,
    pushupReconfirmationReasonHr: calibrationEval.reconfirmationReasonHr,
    pushWorkingReps,
    strengthCPushReps,
    emomPushReps,
    pyramidPeak,
    pyramidSetsCount,
    pyramidTotalReps,
    pyramidSequenceLabel,
    pushVariationName,
    pushVariationTip,
    pushupVariantLabel,
    pushupVariantSignature: pushupChallengePlan.variantSignature,
    pushLoadMetadata,
    pushTempo,
    pushupChallengeDailyTarget,
    pushupChallengePlan,
    effectiveWallSitSec,
    wallSitWorkSec,
    emomWallSitSec,
    effectivePlankSec,
    plankWorkSec,
    emomPlankWorkSec,
    effectiveUpperBackSec,
    summaryTagline,
    aiPromptSummary,
  };
}

// ============================================================================
// Single-Source Push-Up Constraint Enforcement Across All Workout Generators
// ============================================================================

const HANDLES_TEXT_PATTERN = /(na\s+ručkama|ručkama|ručke|parallet|deficit|duboki\s+sklek|dubokih\s+ručki|dubokih\s+sklek)/i;
const INCLINE_TEXT_PATTERN = /(incline|povišen|kosi\s+sklek|zid|kauč|stola|pult|klup)/i;
const HORIZONTAL_PUSHUP_PATTERN = /(push[\s_-]?up|sklek)/i;
const PIKE_PUSHUP_PATTERN = /\bpike\b/i;

/**
 * Identifies horizontal push-up exercises governed by Benchmark 2.0 low-zone push-up constraints.
 * Explicitly excludes:
 * - `bench_max_pushups` (the standardized floor benchmark test itself)
 * - `pike` shoulder presses (vertical overhead pressing pattern, not horizontal push-up)
 */
export function isHorizontalPushupExercise(
  exercise: Pick<ExerciseItem, 'id' | 'name' | 'croatianName'>
): boolean {
  const id = (exercise.id || '').toLowerCase();
  if (id === 'bench_max_pushups') return false;
  if (id.includes('triceps_dip')) return false;
  const combined = `${id} ${exercise.name || ''} ${exercise.croatianName || ''}`.toLowerCase();
  if (PIKE_PUSHUP_PATTERN.test(combined)) return false;
  return HORIZONTAL_PUSHUP_PATTERN.test(combined);
}

function stripHandlesFromMetadata(
  metadata?: ExerciseItem['metadata']
): ExerciseItem['metadata'] {
  if (!metadata || !Array.isArray(metadata.requiredEquipment)) return metadata;
  if (!metadata.requiredEquipment.includes('mini_parallettes')) return metadata;
  return {
    ...metadata,
    requiredEquipment: metadata.requiredEquipment.filter(eq => eq !== 'mini_parallettes'),
  };
}

function scrubHandlesMentionsHr(text: string, replacement: string): string {
  if (!text) return text;
  return text
    .replace(/dubokih\s+sklekova\s+na\s+ručkama/gi, replacement)
    .replace(/duboki\s+sklekovi\s+na\s+ručkama/gi, replacement)
    .replace(/sklekovi\s+na\s+ručkama/gi, replacement)
    .replace(/sklekova\s+na\s+ručkama/gi, replacement)
    .replace(/na\s+ručkama\s*\(parallettes\)/gi, '')
    .replace(/na\s+mini\s+parallettes/gi, '')
    .replace(/na\s+ručkama/gi, '')
    .replace(/s\s+ručkama/gi, '')
    .replace(/mini\s+parallettes/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Single source of truth enforcing Benchmark 2.0 push-up constraints on ANY `ExerciseItem`
 * regardless of origin (Phase 3 A/B/C/D, Daily Workout Generator, EMOM, Pyramid, Calisthenics,
 * Push-up Challenge, Tata Mode, Swap Alternatives, AI Coach Custom Workout / Replacement).
 *
 * Guarantees:
 * - Zone 1–4 (`low_incline`):
 *   - NEVER prescribes handles/deficit push-ups or floor push-ups.
 *   - NEVER leaves generic uncalibrated `incline_pushup` targets (e.g. 10–12) without calibration.
 *   - When calibrated: binds exact calibrated variant label, `variantSignature`, `defaultLoadMetadata`,
 *     and caps working reps to calibrated capacity (`scale.pushWorkingReps`).
 *   - When uncalibrated: binds temporary uncalibrated variant (`PUSHUP_VARIANT_SIGNATURE_INCLINE_UNCALIBRATED`),
 *     preserves 3×5=15 temporary Challenge protocol, and caps working reps to `scale.pushWorkingReps` (8).
 * - Zone 5–10 (`low_floor`):
 *   - NEVER prescribes handles/deficit push-ups (`mini_parallettes` stripped from metadata).
 *   - Standard push-ups use `PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR` with working reps strictly
 *     below `scale.effectiveMaxPushups` (`<= Math.min(scale.pushWorkingReps, scale.effectiveMaxPushups - 1)`).
 * - Zone 11+ (`mid` / `high`) or `default_no_benchmark`: returns exercise unchanged.
 */
export function enforceBenchmarkPushupConstraintsOnExercise(
  exercise: ExerciseItem,
  scale: BenchmarkScaling
): ExerciseItem {
  if (!isHorizontalPushupExercise(exercise)) {
    return exercise;
  }

  if (scale.pushupSubZone !== 'low_incline' && scale.pushupSubZone !== 'low_floor') {
    return exercise;
  }

  const idLower = (exercise.id || '').toLowerCase();
  const isChallengeMain = idLower === 'chal_pushups';
  const isChallengeMicro = idLower === 'chal_pushups_micro';
  const isPyramid = idLower.includes('pyr_pushup') || idLower.includes('pyramid_pushup');
  const isEmom = idLower.includes('emom_pushup');
  const cleanedMetadata = stripHandlesFromMetadata(exercise.metadata);
  const metadataPatch = cleanedMetadata ? { metadata: cleanedMetadata } : {};
  const loadPatch = scale.pushLoadMetadata ? { defaultLoadMetadata: scale.pushLoadMetadata } : {};
  const rawTarget =
    typeof exercise.targetCount === 'number' &&
    Number.isFinite(exercise.targetCount) &&
    exercise.targetCount > 0
      ? Math.round(exercise.targetCount)
      : undefined;

  if (scale.pushupSubZone === 'low_incline') {
    const isCalibrated =
      scale.pushupRegressionStatus === 'calibrated' && Boolean(scale.activePushupCalibration);
    const plan = scale.pushupChallengePlan;
    const safeVariantSig = isCalibrated
      ? scale.pushupVariantSignature
      : PUSHUP_VARIANT_SIGNATURE_INCLINE_UNCALIBRATED;
    const safeLabel = isCalibrated
      ? scale.pushupVariantLabel
      : 'Povišeni sklekovi (privremeno prije kalibracije)';
    const safeTip = scale.pushVariationTip;

    if (isChallengeMain) {
      return {
        ...exercise,
        name: safeLabel,
        croatianName: isCalibrated
          ? `${plan.variantLabel} (${plan.sets}×${plan.repsPerSet} = ${plan.dailyTarget} ukupno)`
          : `Privremena kalibracija: ${plan.sets}×${plan.repsPerSet} povišenih sklekova (${plan.dailyTarget} ukupno)`,
        sets: plan.sets,
        reps: `${plan.dailyTarget} ukupno (${plan.sets}×${plan.repsPerSet}, cilj RIR ≥ 4)`,
        targetCount: plan.dailyTarget,
        variantSignature: safeVariantSig,
        backFriendlyTip: safeTip,
        ...loadPatch,
        ...metadataPatch,
      };
    }

    if (isChallengeMicro) {
      const microReps = Math.min(12, plan.repsPerSet);
      const microSets = 2;
      const microTotal = microSets * microReps;
      return {
        ...exercise,
        name: isCalibrated
          ? `${plan.variantLabel} (${microSets}×${microReps})`
          : `Privremeni povišeni sklekovi (${microSets}×${microReps})`,
        croatianName: isCalibrated
          ? `${plan.variantLabel} (${microSets}×${microReps} = ${microTotal} ukupno)`
          : `Privremeni povišeni sklekovi (${microSets}×${microReps} = ${microTotal} ukupno)`,
        sets: microSets,
        reps: `${microTotal} ukupno (${microSets}×${microReps}, cilj RIR ≥ 4)`,
        targetCount: microTotal,
        variantSignature: safeVariantSig,
        backFriendlyTip: safeTip,
        ...loadPatch,
        ...metadataPatch,
      };
    }

    if (isPyramid) {
      const safeTotal =
        rawTarget !== undefined ? Math.min(rawTarget, scale.pyramidTotalReps) : scale.pyramidTotalReps;
      return {
        ...exercise,
        name:
          exercise.name && !HANDLES_TEXT_PATTERN.test(exercise.name) && INCLINE_TEXT_PATTERN.test(exercise.name)
            ? exercise.name
            : safeLabel,
        croatianName:
          exercise.croatianName &&
          !HANDLES_TEXT_PATTERN.test(exercise.croatianName) &&
          INCLINE_TEXT_PATTERN.test(exercise.croatianName) &&
          (!isCalibrated || exercise.croatianName.includes(scale.pushupVariantLabel))
            ? exercise.croatianName
            : `${safeLabel} (${safeTotal} ukupno)`,
        targetCount: safeTotal,
        variantSignature: safeVariantSig,
        backFriendlyTip: safeTip,
        ...loadPatch,
        ...metadataPatch,
      };
    }

    const maxAllowedReps = isEmom
      ? Math.max(1, scale.emomPushReps)
      : Math.max(1, scale.pushWorkingReps);
    const safeTarget =
      rawTarget !== undefined ? Math.max(1, Math.min(rawTarget, maxAllowedReps)) : maxAllowedReps;
    const repsLabel = isEmom
      ? `${safeTarget} ponavljanja (${isCalibrated ? 'kalibrirano povišenje' : 'privremeno povišenje'})`
      : `${safeTarget} ponavljanja (${isCalibrated ? 'kalibrirano povišenje' : 'privremeno prije kalibracije'})`;

    const existingDescription = exercise.description || '';
    const safeDescription =
      HANDLES_TEXT_PATTERN.test(existingDescription) ||
      !INCLINE_TEXT_PATTERN.test(existingDescription)
        ? isCalibrated
          ? `Izvodi ${safeTarget} tehnički čistih ponavljanja u kalibriranoj varijanti: ${safeLabel}. Bez dubokih ručki i bez spuštanja na pod dok benchmark sklekova ne dosegne 5+.`
          : `Privremeni režim (benchmark 1–4): izvodi ${safeTarget} kontroliranih povišenih sklekova bez dubokih ručki dok ne potvrdiš individualnu kalibraciju visine (8–12 čistih pon. @ 2–3 RIR bez boli).`
        : scrubHandlesMentionsHr(existingDescription, safeLabel);

    return {
      ...exercise,
      name: safeLabel,
      croatianName: `${safeLabel} (${safeTarget} pon.)`,
      reps: repsLabel,
      targetCount: safeTarget,
      variantSignature: safeVariantSig,
      description: safeDescription,
      backFriendlyTip: safeTip,
      ...loadPatch,
      ...metadataPatch,
    };
  }

  // Zone 5–10 (`low_floor`): standard floor push-ups ONLY — strictly NO handles/deficit,
  // and working set reps strictly below `effectiveMaxPushups`.
  const isExplicitInclineAlt =
    (idLower.includes('incline') ||
      (INCLINE_TEXT_PATTERN.test(exercise.croatianName || '') &&
        !HANDLES_TEXT_PATTERN.test(exercise.croatianName || ''))) &&
    !isChallengeMain &&
    !isChallengeMicro &&
    !isPyramid &&
    !isEmom;

  if (isExplicitInclineAlt) {
    // Voluntary incline regression alternative in zone 5–10: strip handles, keep conservative reps
    const safeAltTarget = rawTarget !== undefined ? Math.max(1, Math.min(rawTarget, 12)) : 8;
    return {
      ...exercise,
      reps: `${safeAltTarget} ponavljanja (povišena regresija)`,
      targetCount: safeAltTarget,
      description: scrubHandlesMentionsHr(exercise.description || '', 'povišeni sklekovi'),
      ...metadataPatch,
    };
  }

  const floorStrictCeiling = Math.max(1, scale.effectiveMaxPushups - 1);
  const floorWorkingCeiling = Math.max(
    1,
    Math.min(scale.pushWorkingReps, floorStrictCeiling)
  );
  const floorLabel = 'Standardni sklekovi na podu';

  if (isChallengeMain) {
    const plan = scale.pushupChallengePlan;
    return {
      ...exercise,
      name: floorLabel,
      croatianName: `${floorLabel} (${plan.sets}×${plan.repsPerSet} = ${plan.dailyTarget} ukupno)`,
      sets: plan.sets,
      reps: `${plan.dailyTarget} ukupno (${plan.sets}×${plan.repsPerSet}, cilj RIR ≥ 4)`,
      targetCount: plan.dailyTarget,
      variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
      backFriendlyTip: scale.pushVariationTip,
      ...loadPatch,
      ...metadataPatch,
    };
  }

  if (isChallengeMicro) {
    const plan = scale.pushupChallengePlan;
    const microReps = Math.min(12, Math.min(plan.repsPerSet, floorStrictCeiling));
    const microSets = 2;
    const microTotal = microSets * microReps;
    return {
      ...exercise,
      name: `${floorLabel} (${microSets}×${microReps})`,
      croatianName: `${floorLabel} (${microSets}×${microReps} = ${microTotal} ukupno)`,
      sets: microSets,
      reps: `${microTotal} ukupno (${microSets}×${microReps}, cilj RIR ≥ 4)`,
      targetCount: microTotal,
      variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
      backFriendlyTip: scale.pushVariationTip,
      ...loadPatch,
      ...metadataPatch,
    };
  }

  if (isPyramid) {
    const safeTotal =
      rawTarget !== undefined ? Math.min(rawTarget, scale.pyramidTotalReps) : scale.pyramidTotalReps;
    const cleanName = HANDLES_TEXT_PATTERN.test(exercise.name || '')
      ? scrubHandlesMentionsHr(exercise.name, floorLabel)
      : exercise.name;
    const cleanCroatianName =
      exercise.croatianName && HANDLES_TEXT_PATTERN.test(exercise.croatianName)
        ? scrubHandlesMentionsHr(exercise.croatianName, floorLabel)
        : exercise.croatianName;
    return {
      ...exercise,
      name: cleanName || floorLabel,
      croatianName: cleanCroatianName || `${floorLabel} (${safeTotal} ukupno)`,
      targetCount: safeTotal,
      variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
      backFriendlyTip: scale.pushVariationTip,
      ...loadPatch,
      ...metadataPatch,
    };
  }

  const maxAllowedReps = isEmom
    ? Math.max(1, Math.min(scale.emomPushReps, floorStrictCeiling))
    : floorWorkingCeiling;
  const safeTarget =
    rawTarget !== undefined ? Math.max(1, Math.min(rawTarget, maxAllowedReps)) : maxAllowedReps;
  const needsNameFix =
    HANDLES_TEXT_PATTERN.test(exercise.name || '') ||
    HANDLES_TEXT_PATTERN.test(exercise.croatianName || '');
  const needsRepsFix =
    needsNameFix ||
    rawTarget === undefined ||
    rawTarget > maxAllowedReps ||
    HANDLES_TEXT_PATTERN.test(exercise.reps || '');

  return {
    ...exercise,
    name: needsNameFix ? floorLabel : exercise.name,
    croatianName: needsNameFix ? `${floorLabel} (${safeTarget} pon.)` : exercise.croatianName,
    reps: needsRepsFix ? `${safeTarget} ponavljanja (standardni na podu)` : exercise.reps,
    targetCount: safeTarget,
    variantSignature: PUSHUP_VARIANT_SIGNATURE_STANDARD_FLOOR,
    description: HANDLES_TEXT_PATTERN.test(exercise.description || '')
      ? `Standardni sklekovi na podu (bez dubokih ručki): ${safeTarget} tehnički čistih ponavljanja uz rezervu ispod benchmark maksimuma (${scale.effectiveMaxPushups}).`
      : exercise.description,
    backFriendlyTip: HANDLES_TEXT_PATTERN.test(exercise.backFriendlyTip || '')
      ? scale.pushVariationTip
      : exercise.backFriendlyTip,
    ...loadPatch,
    ...metadataPatch,
  };
}

/**
 * Enforces Benchmark 2.0 push-up constraints across an entire `DailyWorkout`
 * (both `exercises` and `microExercises`, plus removing handles wording from metadata in low zones).
 */
export function enforceBenchmarkPushupConstraintsOnWorkout(
  workout: DailyWorkout,
  scale: BenchmarkScaling
): DailyWorkout {
  if (scale.pushupSubZone !== 'low_incline' && scale.pushupSubZone !== 'low_floor') {
    return workout;
  }

  const replacementPhrase =
    scale.pushupSubZone === 'low_incline'
      ? scale.pushupVariantLabel
      : 'standardnih sklekova na podu';

  const cleanText = (val?: string): string | undefined =>
    val && HANDLES_TEXT_PATTERN.test(val)
      ? scrubHandlesMentionsHr(val, replacementPhrase)
      : val;

  return {
    ...workout,
    title: cleanText(workout.title) || workout.title,
    tagline: cleanText(workout.tagline) || workout.tagline,
    description: cleanText(workout.description) || workout.description,
    dadTip: cleanText(workout.dadTip) || workout.dadTip,
    exercises: (workout.exercises || []).map(ex =>
      enforceBenchmarkPushupConstraintsOnExercise(ex, scale)
    ),
    ...(Array.isArray(workout.microExercises)
      ? {
          microExercises: workout.microExercises.map(ex =>
            enforceBenchmarkPushupConstraintsOnExercise(ex, scale)
          ),
        }
      : {}),
  };
}


