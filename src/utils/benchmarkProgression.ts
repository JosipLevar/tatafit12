import {
  BenchmarkEffectiveQuality,
  BenchmarkResult,
  BenchmarkStopReason,
  BenchmarkTestAssessment,
  BenchmarkTestId,
  BenchmarkTestQuality,
  UserProgression,
} from '../types/workout';
import type { TodayState } from './storage';
import { sanitizeExercisePainEvent } from './workoutLogSanitizer';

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

const ALLOWED_BENCHMARK_QUALITIES = new Set<string>(BENCHMARK_TEST_QUALITIES);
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
  const quality = obj.quality as BenchmarkTestQuality;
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;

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
  quality: BenchmarkTestQuality,
  stopReason?: BenchmarkStopReason
): BenchmarkTestQuality {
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
 * - Benchmark 2.0 records with `testAssessments`: missing test entries default to `not_performed`.
 * - A test with value <= 0 can NEVER be `valid`.
 * - A test with exercise-attributed pain (`during_exercise` or `after_exercise`, intensity > 0)
 *   can NEVER be `valid` (elevated to `pain_stopped` if marked `valid`).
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
    return assessment.quality === 'valid' ? 'pain_stopped' : assessment.quality;
  }

  const reconciledQuality = resolveQualityWithStopReason(
    assessment.quality,
    assessment.stopReason
  );

  if (reconciledQuality === 'valid') {
    return value > 0 ? 'valid' : 'not_performed';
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
  const isLegacyCurrent = !current.testAssessments;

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

  // 1. Pushups (ONLY standard pushups, close horizontal push variants, pushup EMOM, pushup pyramid, pushup challenge)
  effectiveMaxPushups: number;
  pushTier: 1 | 2 | 3 | 4;
  pushWorkingReps: number;      // Low (1-10): conservative <= max; Mid (11-29): ~55% (6-16); High (30+): 16-22
  emomPushReps: number;         // Low (1-10): 1-5 (<= working); Mid (11-29): ~45% (5-13); High (30+): 13-16
  pyramidPeak: number;          // Low (1-10): 1-4 (never > max); Mid (11-29): 5-8; High (30+): 8
  pyramidSetsCount: number;     // 2 * peak - 1
  pyramidTotalReps: number;     // peak * peak
  pyramidSequenceLabel: string; // e.g. "1-2-3-4-5-6-5-4-3-2-1"
  pushVariationName: string;
  pushVariationTip: string;
  pushTempo: string;
  pushupChallengeDailyTarget: number;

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
  Partial<Pick<UserProgression, 'animalFlowLevel' | 'shadowBoxingLevel' | 'challengePushups'>>;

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
 * Computes Pushups working targets across Low (1-10), Mid (11-29), and High (30+) zones.
 * Invariant: when a benchmark exists, `pushWorkingReps`, `emomPushReps`, and `pyramidPeak`
 * NEVER exceed `effectiveMaxPushups`.
 */
function computePushupTargets(
  effectiveMaxPushups: number,
  sourceQuality: 'valid' | 'legacy_unverified' | 'none',
  fallbackChallengePushups?: number
): {
  pushTier: 1 | 2 | 3 | 4;
  pushWorkingReps: number;
  emomPushReps: number;
  pyramidPeak: number;
  pushupChallengeDailyTarget: number;
} {
  let pushTier: 1 | 2 | 3 | 4 = 1;
  if (effectiveMaxPushups >= 30) pushTier = 4;
  else if (effectiveMaxPushups >= 20) pushTier = 3;
  else if (effectiveMaxPushups >= 12) pushTier = 2;

  if (effectiveMaxPushups <= 10) {
    // Low zone (1..10): strictly conservative submaximal reps, NEVER exceeding measured max
    const pushWorkingReps =
      effectiveMaxPushups <= 2
        ? 1
        : Math.min(effectiveMaxPushups - 1, Math.max(2, Math.round(effectiveMaxPushups * 0.6)));
    const emomPushReps =
      effectiveMaxPushups <= 2
        ? 1
        : Math.min(pushWorkingReps, Math.max(1, Math.round(effectiveMaxPushups * 0.45)));
    const pyramidPeak =
      effectiveMaxPushups <= 2
        ? 1
        : effectiveMaxPushups <= 4
          ? 2
          : effectiveMaxPushups <= 7
            ? 3
            : 4;
    const pushupChallengeDailyTarget =
      sourceQuality !== 'none'
        ? clamp(Math.round((effectiveMaxPushups * 3) / 5) * 5, 5, 50)
        : fallbackChallengePushups || 100;

    return {
      pushTier: 1,
      pushWorkingReps,
      emomPushReps,
      pyramidPeak,
      pushupChallengeDailyTarget,
    };
  }

  if (effectiveMaxPushups < 30) {
    // Mid zone (11..29): standard ~55% working reps, ~45% EMOM reps
    const pushWorkingReps = clamp(Math.round(effectiveMaxPushups * 0.55), 6, 16);
    const emomPushReps = clamp(Math.round(effectiveMaxPushups * 0.45), 5, 13);
    const pyramidPeak =
      effectiveMaxPushups >= 28
        ? 8
        : effectiveMaxPushups >= 20
          ? 7
          : effectiveMaxPushups >= 14
            ? 6
            : 5;
    const pushupChallengeDailyTarget =
      sourceQuality !== 'none'
        ? clamp(Math.round((effectiveMaxPushups * 4) / 10) * 10, 40, 120)
        : fallbackChallengePushups || 100;

    return {
      pushTier,
      pushWorkingReps,
      emomPushReps,
      pyramidPeak,
      pushupChallengeDailyTarget,
    };
  }

  // High zone (30+): cap rep volume and shift stimulus to tempo/deficit/decline
  const pushWorkingReps = clamp(Math.round(effectiveMaxPushups * 0.55), 16, 22);
  const emomPushReps = clamp(Math.round(effectiveMaxPushups * 0.45), 13, 16);
  const pyramidPeak = 8;
  const pushupChallengeDailyTarget =
    sourceQuality !== 'none'
      ? clamp(Math.round((effectiveMaxPushups * 4) / 10) * 10, 120, 150)
      : fallbackChallengePushups || 100;

  return {
    pushTier: 4,
    pushWorkingReps,
    emomPushReps,
    pyramidPeak,
    pushupChallengeDailyTarget,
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
export function computeBenchmarkScaling(progression: BenchmarkScalingInput): BenchmarkScaling {
  const sortedAsc = sortBenchmarkHistory(progression.benchmarkHistory);
  const latest = sortedAsc.length > 0 ? sortedAsc[sortedAsc.length - 1] : null;
  const previous = sortedAsc.length > 1 ? sortedAsc[sortedAsc.length - 2] : null;
  const hasBenchmark = Boolean(latest);

  const calLvl = clamp(progression.calisthenicsLevel || 2, 1, 10);
  const levelNudge = Math.max(0, calLvl - 2);

  // Conservative defaults when no valid measurement exists for a specific test
  const defaultPushups = clamp(12 + Math.round(levelNudge * 1.5), 10, 26);
  const defaultWallSitSec = clamp(45 + levelNudge * 4, 45, 70);
  const defaultPlankSec = clamp(45 + levelNudge * 4, 45, 70);
  const defaultUpperBackSec = clamp(35 + levelNudge * 3, 30, 60);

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
  const {
    pushTier,
    pushWorkingReps,
    emomPushReps,
    pyramidPeak,
    pushupChallengeDailyTarget,
  } = computePushupTargets(
    effectiveMaxPushups,
    pushupsSource.sourceQuality,
    progression.challengePushups
  );
  const pyramidSetsCount = pyramidPeak * 2 - 1;
  const pyramidTotalReps = pyramidPeak * pyramidPeak;
  const pyramidSequenceLabel = buildPyramidSequence(pyramidPeak);

  const isLowPushupZone = pushupsSource.scalingZone === 'low';
  const pushVariationName =
    pushTier === 4
      ? 'Duboki sklekovi na ručkama s podignutim stopalima (Decline / 3-1-1 tempo)'
      : pushTier === 3
        ? 'Duboki sklekovi na ručkama s 1s pauzom na dnu (Deficit Pause)'
        : pushTier === 2
          ? 'Duboki sklekovi na ručkama (pun opseg pokreta)'
          : isLowPushupZone
            ? 'Povišeni sklekovi (ruke na rubu kauča ili ručkama) – gradnja čiste baze'
            : 'Kontrolirani sklekovi na ručkama ili s blagog povišenja';

  const pushVariationTip =
    pushTier === 4
      ? 'Stopala osloni na yoga blokove ili rub kauča uz ručke za veći stimulans prsa i gornjeg dijela tijela.'
      : pushTier === 3
        ? 'Koristi obje ručke za sklekove i spusti prsa ispod razine dlanova uz 1 sekundu mrtve pauze na dnu (bez odbijanja).'
        : pushTier === 2
          ? 'Ručke za sklekove čuvaju zapešća u neutralnom položaju i daju dublje istezanje prsnih mišića.'
          : isLowPushupZone
            ? 'Niski benchmark rezultat — cilj je strogo prilagođen stvarnom kapacitetu; za dodatnu kontrolu podigni dlanove na rub kauča.'
            : 'Ručke za sklekove na podu ili dlanovi na rubu kauča za čistu formu bez propadanja donjih leđa.';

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
    activeParts.push(
      `Sklekovi ${pushupsSource.rawValue} → rad ${pushWorkingReps} pon. / Piramida 1-${pyramidPeak}-1${
        pushupsSource.sourceQuality === 'legacy_unverified' ? ' (stari zapis)' : ''
      }`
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

  const aiPromptSummary =
    hasAnyScalingBenchmark || upperBackSource.sourceQuality !== 'none'
      ? `Izravno Benchmark skaliranje (ne primjenjuje se na nepovezane vježbe): ${formatAiSource(
          pushupsSource,
          'Max Sklekovi',
          '',
          `radni sklekovi ~${pushWorkingReps} pon., Piramida 1-${pyramidPeak}-1`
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
    pushWorkingReps,
    emomPushReps,
    pyramidPeak,
    pyramidSetsCount,
    pyramidTotalReps,
    pyramidSequenceLabel,
    pushVariationName,
    pushVariationTip,
    pushTempo,
    pushupChallengeDailyTarget,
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
