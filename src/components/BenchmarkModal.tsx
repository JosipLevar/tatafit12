import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDialogAccessibility } from '../hooks/useDialogAccessibility';
import {
  BenchmarkEffectiveQuality,
  BenchmarkResult,
  BenchmarkStopReason,
  BenchmarkTestAssessment,
  BenchmarkTestId,
  BenchmarkTestQuality,
  BodyLocationId,
  BodySide,
  ExercisePainEvent,
  PainOnset,
  PushupRegressionCalibration,
  UserProgression,
} from '../types/workout';
import {
  BENCHMARK_PROTOCOL_GUIDANCE,
  BENCHMARK_QUALITY_LABELS_HR,
  BENCHMARK_STOP_REASONS,
  BENCHMARK_STOP_REASON_LABELS_HR,
  BENCHMARK_TEST_IDS,
  BENCHMARK_TEST_META,
  BENCHMARK_TEST_QUALITIES,
  computeBenchmarkScaling,
  formatBenchmarkValue,
  getBenchmarkForDate,
  getBenchmarkTestValue,
  getEffectiveBenchmarkTestQuality,
  hasAnyAttemptedBenchmarkTest,
  isBenchmarkTestUsableForScaling,
  isStopReasonAllowedForValidTest,
  resolveQualityWithStopReason,
  sortBenchmarkHistory,
} from '../utils/benchmarkProgression';
import { PushupCalibrationCard } from './PushupCalibrationCard';
import {
  BODY_LOCATION_OPTIONS,
  BODY_SIDE_OPTIONS,
  PAIN_INTENSITY_UI_VALUES,
  PAIN_ONSET_OPTIONS,
} from '../utils/painTracking';
import { formatZagrebDateNice, getZagrebDateString } from '../utils/dateUtils';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Dumbbell,
  Flame,
  Info,
  Shield,
  Timer,
  Trophy,
  X,
} from 'lucide-react';

export interface BenchmarkTestDraft {
  valueText: string;
  quality: BenchmarkEffectiveQuality;
  stopReason?: BenchmarkStopReason;
  note: string;
  hasPainEvent: boolean;
  painLocation: BodyLocationId;
  painSide: BodySide;
  painIntensity: number;
  painOnset: PainOnset;
  painNote: string;
  pulledFromToday: boolean;
}

export interface BenchmarkModalDraft {
  existingId: string | null;
  isEditingExisting: boolean;
  /** True when the loaded existing benchmark had no `testAssessments` (pre-2.0 legacy record). */
  sourceWasLegacyWithoutAssessments: boolean;
  dateKey: string;
  notes: string;
  tests: Record<BenchmarkTestId, BenchmarkTestDraft>;
}

const DEFAULT_PAIN_LOCATION_BY_TEST: Record<BenchmarkTestId, BodyLocationId> = {
  bench_wall_sit: 'knee',
  bench_plank: 'lower_back_lumbar',
  bench_max_pushups: 'shoulder',
  bench_upper_back_hold: 'upper_back_thoracic',
};

function makeEmptyTestDraft(testId: BenchmarkTestId): BenchmarkTestDraft {
  return {
    valueText: '',
    quality: 'not_performed',
    stopReason: undefined,
    note: '',
    hasPainEvent: false,
    painLocation: DEFAULT_PAIN_LOCATION_BY_TEST[testId],
    painSide: 'bilateral',
    painIntensity: 3,
    painOnset: 'during_exercise',
    painNote: '',
    pulledFromToday: false,
  };
}

/**
 * Pure draft initializer for `BenchmarkModal` (Benchmark 2.0):
 * - Editing an existing date prefills ONLY that exact date's `BenchmarkResult` and preserves its `id`.
 * - Legacy pre-2.0 benchmarks without `testAssessments` KEEP `legacy_unverified` per positive test;
 *   opening/editing NEVER silently upgrades `legacy_unverified` to `valid`.
 * - Creating a NEW benchmark starts empty (`not_performed`) — NEVER copies prior benchmark values.
 * - Optional auto-pull from today's session applies ONLY to tests explicitly present in `confirmedTodayValues`.
 */
export function buildInitialBenchmarkDraft(params: {
  history?: BenchmarkResult[];
  targetDateKey: string;
  confirmedTodayValues?: Partial<Record<BenchmarkTestId, number>>;
}): BenchmarkModalDraft {
  const { history, targetDateKey, confirmedTodayValues } = params;
  const existingForDate = getBenchmarkForDate(history, targetDateKey);

  const tests = {} as Record<BenchmarkTestId, BenchmarkTestDraft>;

  if (existingForDate) {
    for (const testId of BENCHMARK_TEST_IDS) {
      const value = getBenchmarkTestValue(existingForDate, testId);
      const effectiveQuality = getEffectiveBenchmarkTestQuality(existingForDate, testId);
      const assessment = existingForDate.testAssessments?.[testId];
      const painEvent = assessment?.painEvent;

      tests[testId] = {
        valueText: value > 0 ? String(value) : '',
        quality: effectiveQuality,
        stopReason: assessment?.stopReason,
        note: assessment?.note || '',
        hasPainEvent: Boolean(painEvent),
        painLocation: painEvent?.location || DEFAULT_PAIN_LOCATION_BY_TEST[testId],
        painSide: painEvent?.side || 'bilateral',
        painIntensity: painEvent?.intensity ?? 3,
        painOnset: painEvent?.onset || 'during_exercise',
        painNote: painEvent?.note || '',
        pulledFromToday: false,
      };
    }

    return {
      existingId: existingForDate.id,
      isEditingExisting: true,
      sourceWasLegacyWithoutAssessments: !existingForDate.testAssessments,
      dateKey: targetDateKey,
      notes: existingForDate.notes || '',
      tests,
    };
  }

  for (const testId of BENCHMARK_TEST_IDS) {
    const todayConfirmedVal = confirmedTodayValues?.[testId];
    if (
      typeof todayConfirmedVal === 'number' &&
      Number.isFinite(todayConfirmedVal) &&
      todayConfirmedVal > 0
    ) {
      tests[testId] = {
        ...makeEmptyTestDraft(testId),
        valueText: String(Math.round(todayConfirmedVal)),
        quality: 'valid',
        pulledFromToday: true,
      };
    } else {
      tests[testId] = makeEmptyTestDraft(testId);
    }
  }

  return {
    existingId: null,
    isEditingExisting: false,
    sourceWasLegacyWithoutAssessments: false,
    dateKey: targetDateKey,
    notes: '',
    tests,
  };
}

/**
 * Converts a `BenchmarkModalDraft` into a clean `BenchmarkResult` ready for saving.
 * Never fabricates values for unperformed tests, preserves stable `id` on edit,
 * and NEVER silently upgrades `legacy_unverified` tests into `valid`.
 */
export function buildBenchmarkResultFromDraft(draft: BenchmarkModalDraft): BenchmarkResult {
  const testAssessments: Partial<Record<BenchmarkTestId, BenchmarkTestAssessment>> = {};
  const numericValues: Record<BenchmarkTestId, number> = {
    bench_wall_sit: 0,
    bench_plank: 0,
    bench_max_pushups: 0,
    bench_upper_back_hold: 0,
  };
  let hasAnyExplicitNonLegacyAssessment = false;

  for (const testId of BENCHMARK_TEST_IDS) {
    const meta = BENCHMARK_TEST_META[testId];
    const row = draft.tests[testId];
    const parsed = Number(row.valueText);
    const cleanNum =
      row.valueText.trim() !== '' && Number.isFinite(parsed) && parsed > 0
        ? Math.min(meta.maxSanityValue, Math.round(parsed))
        : 0;

    let resolvedQuality: BenchmarkEffectiveQuality = row.quality;
    let painEvent: ExercisePainEvent | undefined;

    if (row.hasPainEvent && resolvedQuality !== 'not_performed') {
      painEvent = {
        location: row.painLocation,
        side: row.painSide,
        intensity: Math.max(0, Math.min(10, Math.round(row.painIntensity * 2) / 2)),
        onset: row.painOnset,
        ...(row.painNote.trim() ? { note: row.painNote.trim().slice(0, 200) } : {}),
      };

      // Exercise-attributed pain during/after test cannot be saved as a valid or legacy_unverified scaling result
      if (
        (painEvent.onset === 'during_exercise' || painEvent.onset === 'after_exercise') &&
        painEvent.intensity > 0 &&
        (resolvedQuality === 'valid' || resolvedQuality === 'legacy_unverified')
      ) {
        resolvedQuality = 'pain_stopped';
      }
    }

    // Reconcile quality with stopReason so voluntary_stop/setup_problem/pain/other never pass as valid
    resolvedQuality = resolveQualityWithStopReason(resolvedQuality, row.stopReason);

    if (resolvedQuality === 'not_performed') {
      numericValues[testId] = 0;
      testAssessments[testId] = { quality: 'not_performed' };
      continue;
    }

    if (
      (resolvedQuality === 'valid' ||
        resolvedQuality === 'legacy_unverified' ||
        resolvedQuality === 'submaximal' ||
        resolvedQuality === 'modified') &&
      cleanNum <= 0
    ) {
      numericValues[testId] = 0;
      testAssessments[testId] = { quality: 'not_performed' };
      continue;
    }

    numericValues[testId] = cleanNum;
    const stopReason: BenchmarkStopReason | undefined =
      resolvedQuality === 'pain_stopped' ? row.stopReason || 'pain' : row.stopReason;
    const trimmedNote = row.note.trim() ? row.note.trim().slice(0, 300) : undefined;

    if (
      resolvedQuality !== 'legacy_unverified' ||
      stopReason !== undefined ||
      trimmedNote !== undefined ||
      painEvent !== undefined
    ) {
      hasAnyExplicitNonLegacyAssessment = true;
    }

    testAssessments[testId] = {
      quality: resolvedQuality,
      ...(stopReason ? { stopReason } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      ...(painEvent ? { painEvent } : {}),
    };
  }

  // If the record started as a pure legacy benchmark without `testAssessments` and the user
  // did NOT explicitly confirm/modify any test's quality or per-test details (e.g. only opened
  // or edited general notes), keep `testAssessments` omitted so legacy status stays 100% intact.
  const keepLegacyWithoutAssessments =
    draft.sourceWasLegacyWithoutAssessments && !hasAnyExplicitNonLegacyAssessment;

  return {
    id: draft.existingId || `bench_${draft.dateKey}`,
    dateKey: draft.dateKey,
    wallSitSeconds: numericValues.bench_wall_sit,
    plankSeconds: numericValues.bench_plank,
    maxPushups: numericValues.bench_max_pushups,
    upperBackHoldSeconds: numericValues.bench_upper_back_hold,
    notes: draft.notes.trim(),
    ...(keepLegacyWithoutAssessments ? {} : { testAssessments }),
  };
}

interface BenchmarkModalProps {
  isOpen: boolean;
  onClose: () => void;
  progression: UserProgression;
  confirmedTodayValues?: Partial<Record<BenchmarkTestId, number>>;
  targetDateKey?: string;
  onSaveBenchmarkResult: (result: BenchmarkResult) => void;
  onSavePushupCalibration?: (calibration: PushupRegressionCalibration) => void;
}

const TEST_ICONS: Record<BenchmarkTestId, React.ReactNode> = {
  bench_wall_sit: <Timer className="w-4 h-4 text-amber-400" />,
  bench_plank: <Shield className="w-4 h-4 text-emerald-400" />,
  bench_max_pushups: <Flame className="w-4 h-4 text-rose-400" />,
  bench_upper_back_hold: <Dumbbell className="w-4 h-4 text-indigo-400" />,
};

export const BenchmarkModal: React.FC<BenchmarkModalProps> = ({
  isOpen,
  onClose,
  progression,
  confirmedTodayValues,
  targetDateKey,
  onSaveBenchmarkResult,
  onSavePushupCalibration,
}) => {
  const dialogRef = useDialogAccessibility(isOpen, onClose);
  const effectiveDateKey = targetDateKey || getZagrebDateString();
  const isRetroactive = effectiveDateKey !== getZagrebDateString();

  const [draft, setDraft] = useState<BenchmarkModalDraft>(() =>
    buildInitialBenchmarkDraft({
      history: progression.benchmarkHistory,
      targetDateKey: effectiveDateKey,
      confirmedTodayValues,
    })
  );
  const [showProtocol, setShowProtocol] = useState(false);
  const [postSaveLowPushupResult, setPostSaveLowPushupResult] = useState<BenchmarkResult | null>(
    null
  );
  const hasSubmittedRef = useRef(false);

  // Reinitialize cleanly whenever the modal opens or targetDateKey changes
  useEffect(() => {
    if (!isOpen) {
      hasSubmittedRef.current = false;
      return;
    }
    hasSubmittedRef.current = false;
    setPostSaveLowPushupResult(null);
    setDraft(
      buildInitialBenchmarkDraft({
        history: progression.benchmarkHistory,
        targetDateKey: effectiveDateKey,
        confirmedTodayValues,
      })
    );
  }, [isOpen, effectiveDateKey, progression.benchmarkHistory, confirmedTodayValues]);

  // Read-only per-test previous comparable reference (strictly before effectiveDateKey)
  const previousReferenceByTest = useMemo(() => {
    const earlier = sortBenchmarkHistory(progression.benchmarkHistory).filter(
      b => b.dateKey < effectiveDateKey
    );
    const refs: Partial<
      Record<
        BenchmarkTestId,
        { value: number; dateKey: string; isLegacy: boolean }
      >
    > = {};

    for (const testId of BENCHMARK_TEST_IDS) {
      for (let i = earlier.length - 1; i >= 0; i -= 1) {
        const cand = earlier[i];
        if (isBenchmarkTestUsableForScaling(cand, testId)) {
          refs[testId] = {
            value: getBenchmarkTestValue(cand, testId),
            dateKey: cand.dateKey,
            isLegacy: getEffectiveBenchmarkTestQuality(cand, testId) === 'legacy_unverified',
          };
          break;
        }
      }
    }
    return refs;
  }, [progression.benchmarkHistory, effectiveDateKey]);

  const previewResult = useMemo(() => buildBenchmarkResultFromDraft(draft), [draft]);
  const canSave = hasAnyAttemptedBenchmarkTest(previewResult);

  if (!isOpen) return null;

  const updateTest = (
    testId: BenchmarkTestId,
    updater: (prev: BenchmarkTestDraft) => BenchmarkTestDraft
  ) => {
    setDraft(prev => ({
      ...prev,
      tests: {
        ...prev.tests,
        [testId]: updater(prev.tests[testId]),
      },
    }));
  };

  const handleValueChange = (testId: BenchmarkTestId, rawVal: string) => {
    const cleaned = rawVal.replace(/[^\d]/g, '');
    updateTest(testId, prev => {
      const num = cleaned === '' ? 0 : Number(cleaned);
      let nextQuality: BenchmarkEffectiveQuality = prev.quality;
      if (num > 0 && prev.quality === 'not_performed') {
        nextQuality = 'valid';
      } else if (num <= 0 && prev.quality !== 'pain_stopped') {
        nextQuality = 'not_performed';
      }
      // Note: if prev.quality === 'legacy_unverified' and num > 0, NEVER silently upgrade to 'valid'.
      return {
        ...prev,
        valueText: cleaned,
        quality: nextQuality,
        pulledFromToday: false,
      };
    });
  };

  const handleQualityChange = (testId: BenchmarkTestId, quality: BenchmarkTestQuality) => {
    updateTest(testId, prev => {
      if (quality === 'not_performed') {
        return {
          ...prev,
          quality,
          valueText: '',
          stopReason: undefined,
          hasPainEvent: false,
          pulledFromToday: false,
        };
      }
      if (quality === 'pain_stopped') {
        return {
          ...prev,
          quality,
          stopReason: 'pain',
          hasPainEvent: true,
          painOnset:
            prev.painOnset === 'before_exercise' ? 'during_exercise' : prev.painOnset,
        };
      }
      return {
        ...prev,
        quality,
        // Clear incompatible stopReason when user explicitly switches back to valid
        stopReason:
          quality === 'valid' && !isStopReasonAllowedForValidTest(prev.stopReason)
            ? 'technical_limit'
            : prev.stopReason,
      };
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave || hasSubmittedRef.current) return;
    hasSubmittedRef.current = true;
    onSaveBenchmarkResult(previewResult);
    const pushupsValidInLowIncline =
      Boolean(onSavePushupCalibration) &&
      getEffectiveBenchmarkTestQuality(previewResult, 'bench_max_pushups') === 'valid' &&
      typeof previewResult.maxPushups === 'number' &&
      previewResult.maxPushups >= 1 &&
      previewResult.maxPushups <= 4;
    if (pushupsValidInLowIncline) {
      setPostSaveLowPushupResult(previewResult);
      return;
    }
    onClose();
  };

  const postSaveScaling = useMemo(() => {
    if (!postSaveLowPushupResult) return null;
    const mergedHistory = [
      ...(progression.benchmarkHistory || []).filter(
        b => b.dateKey !== postSaveLowPushupResult.dateKey
      ),
      postSaveLowPushupResult,
    ];
    return computeBenchmarkScaling({
      ...progression,
      benchmarkHistory: mergedHistory,
    });
  }, [postSaveLowPushupResult, progression]);

  const validCount = BENCHMARK_TEST_IDS.filter(
    id => getEffectiveBenchmarkTestQuality(previewResult, id) === 'valid'
  ).length;
  const attemptedCount = BENCHMARK_TEST_IDS.filter(
    id => getEffectiveBenchmarkTestQuality(previewResult, id) !== 'not_performed'
  ).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/85 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      ref={dialogRef}
      tabIndex={-1}
      aria-modal="true"
      aria-labelledby="benchmark-modal-title"
    >
      <div className="bg-slate-900 border border-amber-500/40 rounded-3xl max-w-2xl w-full shadow-2xl overflow-hidden my-4">
        {/* Header */}
        <div className="p-5 sm:p-6 bg-gradient-to-r from-amber-950/60 via-slate-900 to-slate-900 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0">
              <Trophy className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h2 id="benchmark-modal-title" className="text-lg font-black text-white leading-tight">
                {draft.isEditingExisting
                  ? `Uredi Benchmark (${formatZagrebDateNice(effectiveDateKey)})`
                  : isRetroactive
                    ? `Retroaktivni Benchmark (${formatZagrebDateNice(effectiveDateKey)})`
                    : 'Mjesečni Benchmark 2.0'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {draft.isEditingExisting
                  ? 'Uređuješ postojeći zapis za ovaj datum.'
                  : 'Polja počinju prazna — upiši samo testove koje si stvarno odradio.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zatvori benchmark prozor"
            className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {postSaveLowPushupResult && postSaveScaling && onSavePushupCalibration ? (
          <div className="p-5 sm:p-6 space-y-4 max-h-[78vh] overflow-y-auto">
            <div className="bg-emerald-950/30 border border-emerald-500/35 rounded-2xl p-4 space-y-1">
              <p className="text-sm font-extrabold text-emerald-300">
                Benchmark spremljen ({formatZagrebDateNice(postSaveLowPushupResult.dateKey)})
              </p>
              <p className="text-xs text-slate-300 leading-relaxed">
                Izmjereni maksimum standardnih sklekova je{' '}
                <strong className="text-white">{postSaveLowPushupResult.maxPushups}</strong> (zona
                1–4). Za siguran trening bez dubokih ručki sada možeš odmah kalibrirati visinu
                povišenih sklekova ili zatvoriti prozor i kalibrirati kasnije.
              </p>
            </div>

            <PushupCalibrationCard
              scaling={postSaveScaling}
              todayDateKey={getZagrebDateString()}
              defaultExpanded={true}
              onSaveCalibration={cal => {
                onSavePushupCalibration(cal);
                onClose();
              }}
            />

            <button
              type="button"
              onClick={onClose}
              className="w-full py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer transition-colors"
            >
              Zatvori (kalibrirat ću kasnije)
            </button>
          </div>
        ) : (
        <form onSubmit={handleSave} className="p-5 sm:p-6 space-y-5 max-h-[78vh] overflow-y-auto">
          {/* Standardized Protocol Guidance (collapsible) */}
          <div className="bg-slate-950/90 border border-slate-800 rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setShowProtocol(prev => !prev)}
              className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-slate-900/60 transition-colors"
            >
              <span className="text-xs font-bold text-amber-300 flex items-center gap-2">
                <Info className="w-4 h-4 shrink-0" />
                <span>Standardizirani protokol testiranja (pauza ≥ 3 min, uvjeti i granice)</span>
              </span>
              {showProtocol ? (
                <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              )}
            </button>
            {showProtocol && (
              <div className="px-4 pb-4 pt-1 border-t border-slate-800/80 space-y-1.5 text-[11px] text-slate-300 leading-relaxed">
                <p>• {BENCHMARK_PROTOCOL_GUIDANCE.warmup}</p>
                <p>• {BENCHMARK_PROTOCOL_GUIDANCE.restBetweenTests}</p>
                <p>• {BENCHMARK_PROTOCOL_GUIDANCE.readiness}</p>
                <p>• {BENCHMARK_PROTOCOL_GUIDANCE.consistency}</p>
                <p className="text-amber-300/90">• {BENCHMARK_PROTOCOL_GUIDANCE.stopRule}</p>
              </div>
            )}
          </div>

          {/* 4 Per-Test Cards */}
          <div className="space-y-4">
            {BENCHMARK_TEST_IDS.map((testId, index) => {
              const meta = BENCHMARK_TEST_META[testId];
              const row = draft.tests[testId];
              const prevRef = previousReferenceByTest[testId];
              const isNonValidAttempt =
                row.quality !== 'valid' && row.quality !== 'not_performed';
              const isExercisePainSelected =
                row.hasPainEvent &&
                (row.painOnset === 'during_exercise' || row.painOnset === 'after_exercise') &&
                row.painIntensity > 0;

              return (
                <div
                  key={testId}
                  data-testid={`benchmark-test-card-${testId}`}
                  className={`rounded-2xl border p-4 space-y-3 transition-colors ${
                    row.quality === 'valid'
                      ? 'bg-slate-950/90 border-emerald-500/35'
                      : row.quality === 'pain_stopped'
                        ? 'bg-rose-950/15 border-rose-500/35'
                        : row.quality === 'not_performed'
                          ? 'bg-slate-950/60 border-slate-800'
                          : 'bg-amber-950/15 border-amber-500/35'
                  }`}
                >
                  {/* Test Title & Scope */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        {TEST_ICONS[testId]}
                        <h3 className="text-sm font-extrabold text-white">
                          {index + 1}. {meta.title}
                        </h3>
                        {row.pulledFromToday && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            Učitano iz današnjeg treninga
                          </span>
                        )}
                        {row.quality === 'legacy_unverified' && (
                          <span
                            data-testid={`benchmark-legacy-badge-${testId}`}
                            className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-200 border border-amber-500/35"
                          >
                            Stari zapis · kvaliteta nije potvrđena
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 leading-snug">
                        {meta.whatItMeasures}{' '}
                        <span className="text-slate-500">{meta.whatItDoesNotProve}</span>
                      </p>
                    </div>

                    {/* Read-only reference to prior comparable value (NEVER copied into input) */}
                    {prevRef && (
                      <div
                        data-testid={`benchmark-prev-ref-${testId}`}
                        className="text-[11px] font-mono text-slate-400 bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5 shrink-0"
                      >
                        Prethodni: <strong className="text-slate-200">{formatBenchmarkValue(prevRef.value, meta.unit)}</strong>
                        <span className="text-slate-500 ml-1">
                          ({prevRef.dateKey}{prevRef.isLegacy ? ' · stari zapis' : ''})
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Numeric Input + Quality Selector */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                    <div className="sm:col-span-4">
                      <label
                        htmlFor={`bench-input-${testId}`}
                        className="text-[11px] font-bold text-slate-300 block mb-1"
                      >
                        Rezultat ({meta.unit})
                      </label>
                      <div className="relative">
                        <input
                          id={`bench-input-${testId}`}
                          data-testid={`benchmark-input-${testId}`}
                          type="text"
                          inputMode="numeric"
                          placeholder={row.quality === 'not_performed' ? 'Nije odrađeno' : '0'}
                          value={row.valueText}
                          onChange={e => handleValueChange(testId, e.target.value)}
                          className="w-full bg-slate-900 border border-slate-700 focus:border-amber-400 focus:outline-none rounded-xl px-3 py-2 text-sm font-mono font-bold text-white pr-12"
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono text-slate-500">
                          {meta.unit}
                        </span>
                      </div>
                    </div>

                    <div className="sm:col-span-8">
                      <span className="text-[11px] font-bold text-slate-300 block mb-1">
                        Status kvalitete mjerenja
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {BENCHMARK_TEST_QUALITIES.map(q => {
                          const active = row.quality === q;
                          return (
                            <button
                              key={q}
                              type="button"
                              data-testid={`benchmark-quality-${testId}-${q}`}
                              onClick={() => handleQualityChange(testId, q)}
                              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                                active
                                  ? q === 'valid'
                                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                                    : q === 'pain_stopped'
                                      ? 'bg-rose-500/20 border-rose-400 text-rose-200'
                                      : q === 'not_performed'
                                        ? 'bg-slate-800 border-slate-500 text-slate-200'
                                        : 'bg-amber-500/20 border-amber-400 text-amber-200'
                                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                              }`}
                            >
                              {BENCHMARK_QUALITY_LABELS_HR[q]}
                            </button>
                          );
                        })}
                      </div>
                      {row.quality === 'legacy_unverified' && (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 bg-amber-950/35 border border-amber-500/35 rounded-xl px-3 py-2">
                          <span className="text-[11px] text-amber-200/95">
                            Ovaj stari zapis ostaje konzervativno skaliran (90%) dok ga ručno ne potvrdiš.
                          </span>
                          <button
                            type="button"
                            data-testid={`benchmark-confirm-legacy-${testId}`}
                            onClick={() => handleQualityChange(testId, 'valid')}
                            className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-[11px] font-bold text-emerald-200 cursor-pointer shrink-0"
                          >
                            Potvrdi kao valjan
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Additional details when test was attempted */}
                  {row.quality !== 'not_performed' && (
                    <div className="pt-2 border-t border-slate-800/80 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
                            Razlog prekida (opcionalno)
                          </label>
                          <select
                            value={row.stopReason || ''}
                            onChange={e => {
                              const nextStopReason = (e.target.value || undefined) as
                                | BenchmarkStopReason
                                | undefined;
                              updateTest(testId, prev => ({
                                ...prev,
                                stopReason: nextStopReason,
                                quality: resolveQualityWithStopReason(prev.quality, nextStopReason),
                              }));
                            }}
                            className="w-full bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-2 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
                          >
                            <option value="">— Nije navedeno —</option>
                            {BENCHMARK_STOP_REASONS.map(sr => (
                              <option key={sr} value={sr}>
                                {BENCHMARK_STOP_REASON_LABELS_HR[sr]}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
                            Kratka napomena uz test (opcionalno)
                          </label>
                          <input
                            type="text"
                            maxLength={240}
                            placeholder="Npr. ručke, umor, klizava podloga..."
                            value={row.note}
                            onChange={e =>
                              updateTest(testId, prev => ({ ...prev, note: e.target.value }))
                            }
                            className="w-full bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-2 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* Structured Pain Toggle & Entry (reusing Phase 5.5 ExercisePainEvent model) */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              updateTest(testId, prev => ({
                                ...prev,
                                hasPainEvent: !prev.hasPainEvent,
                              }))
                            }
                            className="text-[11px] font-bold text-rose-300 hover:text-rose-200 flex items-center gap-1.5 cursor-pointer"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>
                              {row.hasPainEvent
                                ? 'Ukloni zapis boli za ovaj test'
                                : 'Zabilježi bol / nelagodu (prije, tijekom ili nakon testa)'}
                            </span>
                          </button>
                        </div>

                        {row.hasPainEvent && (
                          <div className="bg-slate-900/90 border border-rose-500/30 rounded-xl p-3 space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
                                  Lokacija
                                </label>
                                <select
                                  value={row.painLocation}
                                  onChange={e =>
                                    updateTest(testId, prev => ({
                                      ...prev,
                                      painLocation: e.target.value as BodyLocationId,
                                    }))
                                  }
                                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                                >
                                  {BODY_LOCATION_OPTIONS.map(opt => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.labelHr}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div>
                                <label className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
                                  Strana
                                </label>
                                <select
                                  value={row.painSide}
                                  onChange={e =>
                                    updateTest(testId, prev => ({
                                      ...prev,
                                      painSide: e.target.value as BodySide,
                                    }))
                                  }
                                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                                >
                                  {BODY_SIDE_OPTIONS.map(opt => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.labelHr}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div>
                                <label className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
                                  Kada se pojavila
                                </label>
                                <select
                                  value={row.painOnset}
                                  onChange={e => {
                                    const onset = e.target.value as PainOnset;
                                    updateTest(testId, prev => ({
                                      ...prev,
                                      painOnset: onset,
                                      quality:
                                        (onset === 'during_exercise' ||
                                          onset === 'after_exercise') &&
                                        prev.painIntensity > 0 &&
                                        prev.quality === 'valid'
                                          ? 'pain_stopped'
                                          : prev.quality,
                                    }));
                                  }}
                                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                                >
                                  {PAIN_ONSET_OPTIONS.map(opt => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.labelHr}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] uppercase font-bold text-slate-500 block mb-1">
                                Intenzitet boli: <strong className="text-rose-300">{row.painIntensity}/10</strong>
                              </span>
                              <div className="flex flex-wrap gap-1">
                                {PAIN_INTENSITY_UI_VALUES.map(val => (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() =>
                                      updateTest(testId, prev => ({
                                        ...prev,
                                        painIntensity: val,
                                        quality:
                                          (prev.painOnset === 'during_exercise' ||
                                            prev.painOnset === 'after_exercise') &&
                                          val > 0 &&
                                          prev.quality === 'valid'
                                            ? 'pain_stopped'
                                            : prev.quality,
                                      }))
                                    }
                                    className={`w-7 h-7 rounded-lg text-xs font-mono font-bold border cursor-pointer ${
                                      row.painIntensity === val
                                        ? 'bg-rose-500/30 border-rose-400 text-white'
                                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                                    }`}
                                  >
                                    {val}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {row.painOnset === 'before_exercise' ? (
                              <p className="text-[11px] text-sky-300">
                                Bol prije testa bilježi se informativno i ne pripisuje se ovom testu.
                              </p>
                            ) : (
                              <p className="text-[11px] text-rose-300">
                                Bol tijekom ili nakon testa isključuje ovaj test iz skaliranja i usporedbe napretka.
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      {row.quality !== 'legacy_unverified' &&
                        (isNonValidAttempt || isExercisePainSelected) && (
                          <p className="text-[11px] text-amber-300/90 bg-amber-950/30 border border-amber-500/25 rounded-xl px-3 py-2">
                            Ovaj pokušaj se sprema u povijest radi iskrene evidencije, ali ne ulazi u skaliranje niti u lažnu usporedbu napretka.
                          </p>
                        )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Session Notes (no generic RPE/difficulty/pain rating form) */}
          <div>
            <label className="text-xs font-bold text-slate-300 block mb-1.5">
              Opća napomena sesije (uvjeti, oprema, zapažanja)
            </label>
            <textarea
              rows={2}
              placeholder="Npr. Testirano ujutro nakon 5 min zagrijavanja, sklekovi na ručkama, pauza 3 min..."
              value={draft.notes}
              onChange={e => setDraft(prev => ({ ...prev, notes: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
            />
          </div>

          {/* Summary Bar + Save */}
          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="text-slate-300">
              <span className="font-bold text-white">
                Valjani testovi: {validCount}/4
              </span>
              <span className="text-slate-500 mx-1.5">·</span>
              <span className="text-slate-400">
                Pokušano: {attemptedCount}/4 (proporcionalni XP: {Math.round(120 * (validCount / 4))} XP)
              </span>
            </div>
            {!canSave && (
              <span className="text-[11px] text-amber-300 font-semibold">
                Unesi barem 1 test za spremanje
              </span>
            )}
          </div>

          <button
            type="submit"
            disabled={!canSave}
            data-testid="benchmark-save-btn"
            className={`w-full py-3.5 rounded-2xl font-extrabold text-sm flex items-center justify-center gap-2 transition-all ${
              canSave
                ? 'bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 shadow-lg shadow-amber-500/20 cursor-pointer'
                : 'bg-slate-800 text-slate-500 cursor-not-allowed'
            }`}
          >
            <CheckCircle2 className="w-5 h-5" />
            <span>
              {draft.isEditingExisting
                ? 'Spremi ažurirani Benchmark'
                : 'Spremi Benchmark rezultate'}
            </span>
          </button>
        </form>
        )}
      </div>
    </div>
  );
};
