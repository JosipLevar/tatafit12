import { BenchmarkResult, UserProgression } from '../types/workout';

export interface BenchmarkScaling {
  hasBenchmark: boolean;
  latestBenchmark: BenchmarkResult | null;
  previousBenchmark: BenchmarkResult | null;
  latestBenchmarkDate: string | null;

  // Push / Upper Chest & Triceps (based on maxPushups)
  effectiveMaxPushups: number;
  pushTier: 1 | 2 | 3 | 4;
  pushWorkingReps: number;      // ~55% of max, clamped 6-22
  emomPushReps: number;         // ~45% of max, clamped 6-16
  tricepsReps: number;          // scaled for dips / close-grip pushups
  pyramidPeak: number;          // 5, 6, 7, or 8
  pyramidSetsCount: number;     // 2 * peak - 1
  pyramidTotalReps: number;     // peak * peak
  pyramidSequenceLabel: string; // e.g. "1-2-3-4-5-6-5-4-3-2-1"
  pushVariationName: string;
  pushVariationTip: string;
  pushTempo: string;

  // Legs / Lower Chain (based on wallSitSeconds)
  effectiveWallSitSec: number;
  legsTier: 1 | 2 | 3;
  wallSitWorkSec: number;       // ~70% of max, rounded to 5s, clamped 30-90
  emomWallSitSec: number;       // clamped 30-45 (fits 60s EMOM minute with rest)
  squatWorkingReps: number;     // 10-20
  splitSquatReps: number;       // 8-14 per leg
  gluteBridgeReps: number;      // 14-22
  legVariationLabel: string;

  // Core (based on plankSeconds)
  effectivePlankSec: number;
  coreTier: 1 | 2 | 3;
  plankWorkSec: number;         // ~68% of max, rounded to 5s, clamped 30-80
  sidePlankWorkSec: number;     // ~72% of plankWorkSec, rounded to 5s, clamped 25-55
  deadBugPerSide: number;       // 8-14 per side
  beastHoldSec: number;         // 35-65s
  coreVariationLabel: string;

  // Upper Back & Pull (based on upperBackHoldSeconds)
  effectiveUpperBackSec: number;
  pullTier: 1 | 2 | 3;
  pullHoldSec: number;          // ~75% of max, rounded to 5s, clamped 30-75
  pullWorkingReps: number;      // 10-18
  towelCurlReps: number;        // 8-14 per arm / bilateral
  pullVariationLabel: string;

  // Human-readable summary line for cards & AI Coach
  summaryTagline: string;
  aiPromptSummary: string;
}

function roundToFive(n: number): number {
  return Math.round(n / 5) * 5;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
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
  Partial<Pick<UserProgression, 'animalFlowLevel' | 'shadowBoxingLevel'>>;

/**
 * Dynamically scales reps, hold times, pyramid peaks, and exercise progressions
 * directly from Joža's latest monthly Benchmark test (plus subtle between-test nudges
 * from calisthenicsLevel so progression is always visible and progressive).
 */
export function computeBenchmarkScaling(progression: BenchmarkScalingInput): BenchmarkScaling {
  const sorted = [...(progression.benchmarkHistory || [])].sort((a, b) =>
    b.dateKey.localeCompare(a.dateKey)
  );
  const latest = sorted[0] || null;
  const previous = sorted[1] || null;
  const hasBenchmark = Boolean(latest);

  const calLvl = clamp(progression.calisthenicsLevel || 2, 1, 10);
  // Small progressive nudge (+1..+3) between monthly benchmarks as level grows
  const levelNudge = Math.max(0, calLvl - 2);

  const rawPushups = latest?.maxPushups ?? 15;
  const rawWallSit = latest?.wallSitSeconds ?? 45;
  const rawPlank = latest?.plankSeconds ?? 45;
  const rawUpperBack = latest?.upperBackHoldSeconds ?? 40;

  const effectiveMaxPushups = hasBenchmark
    ? rawPushups
    : clamp(14 + Math.round(levelNudge * 1.5), 10, 35);
  const effectiveWallSitSec = hasBenchmark
    ? rawWallSit
    : clamp(45 + levelNudge * 5, 35, 110);
  const effectivePlankSec = hasBenchmark
    ? rawPlank
    : clamp(45 + levelNudge * 5, 35, 110);
  const effectiveUpperBackSec = hasBenchmark
    ? rawUpperBack
    : clamp(40 + levelNudge * 4, 30, 95);

  // --- PUSH SCALING ---
  let pushTier: 1 | 2 | 3 | 4 = 1;
  if (effectiveMaxPushups >= 30) pushTier = 4;
  else if (effectiveMaxPushups >= 20) pushTier = 3;
  else if (effectiveMaxPushups >= 12) pushTier = 2;

  const pushWorkingReps = clamp(Math.round(effectiveMaxPushups * 0.55) + Math.min(2, Math.floor(levelNudge / 3)), 6, 22);
  const emomPushReps = clamp(Math.round(effectiveMaxPushups * 0.45), 6, 16);
  const tricepsReps = clamp(Math.round(effectiveMaxPushups * 0.5), 8, 18);

  const pyramidPeak =
    effectiveMaxPushups >= 28 ? 8 : effectiveMaxPushups >= 20 ? 7 : effectiveMaxPushups >= 12 ? 6 : 5;
  const pyramidSetsCount = pyramidPeak * 2 - 1;
  const pyramidTotalReps = pyramidPeak * pyramidPeak;
  const pyramidSequenceLabel = buildPyramidSequence(pyramidPeak);

  const pushVariationName =
    pushTier === 4
      ? 'Duboki sklekovi na ručkama s podignutim stopalima (Decline / 3-1-1 tempo)'
      : pushTier === 3
      ? 'Duboki sklekovi na ručkama s 1s pauzom na dnu (Deficit Pause)'
      : pushTier === 2
      ? 'Duboki sklekovi na ručkama (pun opseg pokreta)'
      : 'Kontrolirani sklekovi na ručkama ili s blagog povišenja';

  const pushVariationTip =
    pushTier === 4
      ? 'Stopala osloni na yoga blokove ili rub kauča uz ručke za maksimalan stimulus prsa i gornjeg dijela tijela.'
      : pushTier === 3
      ? 'Koristi obje ručke za sklekove i spusti prsa ispod razine dlanova uz 1 sekundu mrtve pauze na dnu (bez odbijanja).'
      : pushTier === 2
      ? 'Ručke za sklekove čuvaju zapešća u neutralnom položaju i daju dublje istezanje prsnih mišića.'
      : 'Ručke za sklekove na podu ili dlanovi na rubu kauča za čistu formu bez propadanja donjih leđa.';

  const pushTempo =
    pushTier >= 3 ? '3s spuštanje · 1s pauza dolje · eksplozivan potisak' : '2s kontrolirano spuštanje · 1s gore';

  // --- LEGS SCALING ---
  let legsTier: 1 | 2 | 3 = 1;
  if (effectiveWallSitSec >= 80) legsTier = 3;
  else if (effectiveWallSitSec >= 55) legsTier = 2;

  const wallSitWorkSec = clamp(roundToFive(effectiveWallSitSec * 0.72), 30, 90);
  const emomWallSitSec = clamp(roundToFive(effectiveWallSitSec * 0.62), 30, 45);
  const squatWorkingReps = legsTier === 3 ? 18 : legsTier === 2 ? 15 : 12;
  const splitSquatReps = legsTier === 3 ? 12 : legsTier === 2 ? 10 : 8;
  const gluteBridgeReps = legsTier === 3 ? 20 : legsTier === 2 ? 16 : 14;
  const legVariationLabel =
    legsTier === 3
      ? 'Napredni tempo (3-1-1) + jednonožne varijante'
      : legsTier === 2
      ? 'Kontrolirani puni tempo s 2s pauzom'
      : 'Stabilna baza s osloncem po potrebi';

  // --- CORE SCALING ---
  let coreTier: 1 | 2 | 3 = 1;
  if (effectivePlankSec >= 80) coreTier = 3;
  else if (effectivePlankSec >= 55) coreTier = 2;

  const plankWorkSec = clamp(roundToFive(effectivePlankSec * 0.68), 30, 80);
  const sidePlankWorkSec = clamp(roundToFive(plankWorkSec * 0.75), 25, 55);
  const deadBugPerSide = coreTier === 3 ? 12 : coreTier === 2 ? 10 : 8;
  const beastHoldSec = clamp(roundToFive(effectivePlankSec * 0.7), 35, 65);
  const coreVariationLabel =
    coreTier === 3
      ? 'Visoka izdržljivost (duži izdržaji + pritisak yoga bloka)'
      : coreTier === 2
      ? 'Srednja progresija (pritisak yoga bloka i dulja pauza)'
      : 'Temeljna neutralna stabilizacija';

  // --- UPPER BACK / PULL SCALING ---
  let pullTier: 1 | 2 | 3 = 1;
  if (effectiveUpperBackSec >= 65) pullTier = 3;
  else if (effectiveUpperBackSec >= 45) pullTier = 2;

  const pullHoldSec = clamp(roundToFive(effectiveUpperBackSec * 0.75), 30, 75);
  const pullWorkingReps = pullTier === 3 ? 16 : pullTier === 2 ? 14 : 12;
  const towelCurlReps = pullTier === 3 ? 12 : pullTier === 2 ? 10 : 8;
  const pullVariationLabel =
    pullTier === 3
      ? '3s izometrijski stisak lopatica + jaki otpor ručnikom'
      : pullTier === 2
      ? '2s stisak lopatica + umjeren otpor ručnikom'
      : 'Čista aktivacija romboida i lopatica';

  const summaryTagline = hasBenchmark
    ? `Skalirano prema Benchmarku (${latest!.dateKey}): Sklekovi ${rawPushups} → rad ${pushWorkingReps} pon. / Piramida 1-${pyramidPeak}-1 · Wall Sit ${wallSitWorkSec}s · Plank ${plankWorkSec}s · Leđa ${pullHoldSec}s`
    : `Osnovno skaliranje (Nivo ${calLvl}): radni sklekovi ${pushWorkingReps} pon. · Piramida 1-${pyramidPeak}-1 · izdržaji ${wallSitWorkSec}s`;

  const aiPromptSummary = hasBenchmark
    ? `Zadnji Benchmark (${latest!.dateKey}): Max Sklekovi=${rawPushups} (radne serije ~${pushWorkingReps} pon., Piramida 1-${pyramidPeak}-1, Razina guranja ${pushTier}/4) | Wall Sit=${rawWallSit}s (radno ${wallSitWorkSec}s) | Plank=${rawPlank}s (radno ${plankWorkSec}s, bočni ${sidePlankWorkSec}s) | Prone W-Hold gornja leđa=${rawUpperBack}s (radno ${pullHoldSec}s).`
    : `Benchmark još nije unesen (procjena za Nivo ${calLvl}: ~${effectiveMaxPushups} sklekova, ~${effectiveWallSitSec}s Wall Sit, ~${effectivePlankSec}s Plank, ~${effectiveUpperBackSec}s W-Hold).`;

  return {
    hasBenchmark,
    latestBenchmark: latest,
    previousBenchmark: previous,
    latestBenchmarkDate: latest?.dateKey || null,
    effectiveMaxPushups,
    pushTier,
    pushWorkingReps,
    emomPushReps,
    tricepsReps,
    pyramidPeak,
    pyramidSetsCount,
    pyramidTotalReps,
    pyramidSequenceLabel,
    pushVariationName,
    pushVariationTip,
    pushTempo,
    effectiveWallSitSec,
    legsTier,
    wallSitWorkSec,
    emomWallSitSec,
    squatWorkingReps,
    splitSquatReps,
    gluteBridgeReps,
    legVariationLabel,
    effectivePlankSec,
    coreTier,
    plankWorkSec,
    sidePlankWorkSec,
    deadBugPerSide,
    beastHoldSec,
    coreVariationLabel,
    effectiveUpperBackSec,
    pullTier,
    pullHoldSec,
    pullWorkingReps,
    towelCurlReps,
    pullVariationLabel,
    summaryTagline,
    aiPromptSummary,
  };
}
