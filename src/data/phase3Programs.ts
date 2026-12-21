import {
  BalanceCategory,
  BenchmarkResult,
  DailyWorkout,
  ExerciseItem,
  MuscleGroupKey,
  PushupRegressionCalibration,
  WarmupStep,
  WorkoutLog,
  WorkoutType,
  WorkoutWarmup,
} from '../types/workout';
import {
  BenchmarkScaling,
  computeBenchmarkScaling,
  enforceBenchmarkPushupConstraintsOnWorkout,
} from '../utils/benchmarkProgression';
import { enrichWorkoutWithMetadata } from './exerciseCatalog';

/**
 * Helper to look up a preserved ExerciseItem from SPINE_HIP_RESILIENCE_EXERCISES
 * without duplicating metadata or altering existing exercise IDs.
 */
function pickPreservedExercise(
  pool: ExerciseItem[],
  id: string,
  overrides: Partial<ExerciseItem> = {}
): ExerciseItem {
  const found = pool.find(ex => ex.id === id);
  if (!found) {
    throw new Error(`Expected preserved exercise "${id}" in SPINE_HIP_RESILIENCE_EXERCISES`);
  }
  return {
    ...found,
    ...overrides,
  };
}

export interface Phase3ProgramBuildContext {
  spineHipExercises: ExerciseItem[];
  calisthenicsLevel: number;
  benchmarkHistory?: BenchmarkResult[];
  pushupRegressionCalibration?: PushupRegressionCalibration;
  workoutLogs?: WorkoutLog[];
  asOfDateKey?: string;
  precomputedScale?: BenchmarkScaling;
}

/**
 * Builds the reconstructed TataFit 2.0 Phase 3 structured programs:
 * - Rolling Strength Program: Trening A (`strength_a`), Trening B (`strength_b`),
 *   Trening C (`strength_c`), and Optional Trening D (`strength_d`)
 * - Split Mobility Pillars: Hip Mobility & Resilience (`hip_mobility`) and
 *   Spine & Thoracic Resilience (`spine_thoracic`)
 *
 * Strictly enforces:
 * - Only owned home equipment (`yoga_mat`, `yoga_blocks`, `mini_parallettes`,
 *   `light_open_band`, `wall`, `towel`, `chair_couch`, `bodyweight`).
 * - Zero `band_anchor` exercises and zero unavailable gym gear.
 * - Distinct volume/rest/RPE by exercise role (`main`, `accessory`, `stabilization`).
 * - 100% preservation of existing exercise IDs and `back_jefferson_curl`.
 */
export function buildPhase3Workouts(ctx: Phase3ProgramBuildContext): DailyWorkout[] {
  const {
    spineHipExercises,
    calisthenicsLevel,
    benchmarkHistory,
    pushupRegressionCalibration,
    workoutLogs,
    asOfDateKey,
    precomputedScale,
  } = ctx;
  const pLevel = Math.min(10, Math.max(1, calisthenicsLevel || 1));
  const scale =
    precomputedScale ||
    computeBenchmarkScaling(
      {
        calisthenicsLevel: pLevel,
        benchmarkHistory,
        pushupRegressionCalibration,
      },
      workoutLogs,
      asOfDateKey
    );

  // =========================================================================
  // TRENING A – LOWER BODY & POSTERIOR CHAIN (~48 min incl. warm-up & cooldown)
  // =========================================================================
  const strengthAExercises: ExerciseItem[] = [
    {
      id: 'legs_tempo_box_squat',
      name: 'Tempo Box Squat do kauča / stolice (3-1-1)',
      croatianName: 'Tempo Box Čučanj (kontrolirani kvadriceps & gluteus)',
      sets: 4,
      reps: '10-12 ponavljanja',
      targetCount: 12,
      tempo: '3s spuštanje, 1s pauza bez opuštanja, 1s uspon',
      restSeconds: 90,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7.5–8.5 (2 RIR)',
      description:
        'Stani ispred kauča ili stolice sa stopalima u širini ramena (desno stopalo blago otvoreno ~10° prema van za slobodan desni kuk). Spuštaj se 3 sekunde do laganog dodira ruba, zadrži tenziju 1 sekundu bez bacanja težine unatrag i snažno ustani kroz cijelo stopalo.',
      backFriendlyTip:
        'Kauč daje ponovljivu, sigurnu dubinu i štiti donja leđa te prednji dio desnog kuka od prevelike fleksije.',
      targetMuscles: ['Kvadriceps', 'Gluteus', 'Duboki trup'],
    },
    {
      id: 'hip_hinge_b_stance_rdl',
      name: 'B-Stance Hip Hinge / RDL (otvorena traka pod stopalom ili bodyweight)',
      croatianName: 'B-Stance Hip Hinge (stražnji lanac: zadnja loža & gluteus)',
      sets: 3,
      reps: '8-10 po nozi',
      targetCount: 10,
      tempo: '3s pretklon iz kuka, 1s pauza, 1s snažno zaključavanje',
      restSeconds: 75,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7–8 (2–3 RIR)',
      description:
        'Postavi 80% težine na prednje stopalo (po želji stani prednjim stopalom na sredinu otvorene elastične trake i uhvati krajeve rukama), dok su prsti stražnje noge samo lagani oslonac za ravnotežu. S ravnom kralježnicom i blago savijenim prednjim koljenom guraj kukove ravno unatrag dok ne osjetiš čisto istezanje zadnje lože, pa stiskom gluteusa vrati trup u uspravan položaj.',
      backFriendlyTip:
        'Kretanje dolazi isključivo iz zgloba kuka bez savijanja lumbalne kralježnice; na desnoj nozi ostani u potpuno bezbolnom opsegu bez rotacije zdjelice.',
      targetMuscles: ['Zadnja loža (hamstrings)', 'Gluteus maximus', 'Stabilnost kuka'],
    },
    {
      id: 'legs_split_squat_block',
      name: 'Split Čučanj do Yoga Bloka (unilateralna snaga)',
      croatianName: 'Split čučanj do yoga bloka (kvadriceps & stabilnost kuka)',
      sets: 3,
      reps: '8-10 po nozi',
      targetCount: 10,
      tempo: '3s kontrolirano spuštanje, 1s lagani dodir',
      restSeconds: 75,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7.5–8 (2 RIR)',
      description:
        'Postavi yoga blok ispod stražnjeg koljena kao graničnik dubine. Prednje stopalo je potpuno na podu (desno blago 5–10° van). Spuštaj se kontrolirano dok stražnje koljeno nježno ne dotakne blok, pa se podigni kroz prednju petu. Po potrebi koristi lagani oslonac jednom rukom o zid.',
      backFriendlyTip:
        'Yoga blok jamči jednaku, bezbolnu dubinu svakog ponavljanja i štiti desni kuk od predubokog pritiska u preponi.',
      targetMuscles: ['Kvadriceps', 'Gluteus', 'Stabilnost kuka'],
    },
    {
      id: 'hamstring_walkouts',
      name: 'Hamstring Walkouts iz mosta (ekscentrična snaga zadnje lože)',
      croatianName: 'Iskoraci petama iz mosta za zadnju ložu',
      sets: 3,
      reps: '6-8 kontroliranih ciklusa',
      targetCount: 8,
      tempo: 'Mali spori koraci petama, kukovi mirni i visoko',
      restSeconds: 60,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7–8 (2 RIR)',
      description:
        'Podigni kukove u čvrst Glute Bridge na yoga strunjači. Držeći rebra spuštena i gluteuse aktivne, napravi 3–4 mala kontrolirana koraka petama prema naprijed dok koljena ne budu gotovo ispružena (bez bolnog zatezanja donjih leđa), zatim se malim koracima vrati natrag u početni most. To je 1 ponavljanje.',
      backFriendlyTip:
        'Gradi ozbiljnu ekscentričnu snagu zadnje lože na podu uz nula aksijalnog opterećenja kralježnice.',
      targetMuscles: ['Zadnja loža (hamstrings)', 'Gluteus maximus', 'Duboki trup'],
    },
    {
      id: 'legs_calf_tibialis_superset',
      name: 'Superset: Podizanje listova + Tibialis Raise uz zid',
      croatianName: 'Listovi (15) + Tibialis Raise (20) za otpornost stopala',
      sets: 2,
      reps: '15 listovi + 20 tibialis',
      targetCount: 15,
      tempo: '2s gore, 1s pauza, 2s dolje',
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 7',
      description:
        'Napravi 15 sporih podizanja na prste uz lagani oslonac dlanom o zid (puna kontrola spuštanja), pa odmah nasloni leđa na zid i odradi 20 Tibialis Raise ponavljanja za prednju potkoljenicu.',
      backFriendlyTip:
        'Uravnotežena snaga listova i prednje potkoljenice čuva stopala, Ahilovu tetivu i skočni zglob kod hodanja i trčanja.',
      targetMuscles: ['Listovi', 'Tibialis anterior', 'Stopala i gležnjevi'],
    },
    pickPreservedExercise(spineHipExercises, 'back_side_plank_knees', {
      sets: 2,
      reps: '30-35 sekundi po strani',
      targetCount: 35,
      durationSeconds: 35,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 7',
    }),
  ];

  const strengthACooldown: WarmupStep[] = [
    {
      id: 'cd_a_9090',
      name: '90/90 Dekompresija nogu na kauču + polagano disanje',
      durationOrReps: '2 minute',
      durationSeconds: 120,
      cue: 'Potkoljenice odmori na kauču, 6 sporih izdaha na usta za opuštanje lumbalnog dijela i kukova.',
    },
    {
      id: 'cd_a_hip_sway',
      name: 'Nježno ljuljanje koljena ležeći na leđima (bezbolan opseg)',
      durationOrReps: '1 minuta',
      durationSeconds: 60,
      cue: 'Samo mali opušteni pokreti lijevo-desno za smirivanje zglobova kuka.',
    },
  ];

  const strengthAWorkout: DailyWorkout = {
    id: 'program_strength_a_lower_posterior',
    dateKey: '',
    title: 'Trening A: Donji dio tijela & Stražnji lanac',
    type: 'strength_a',
    typeLabel: 'Snaga · Trening A',
    tagline: 'Kvadriceps, zadnja loža, gluteus, unilateralna snaga i bočna stabilnost (~48 min)',
    durationMin: 48,
    intensity: 'Umjeren',
    level: pLevel,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    programSlot: 'A',
    primaryGoalHr:
      'Razviti uravnoteženu snagu prednjeg i stražnjeg lanca nogu (knee-dominant + hip-dominant + unilateralno) uz zaštitu desnog kuka i stabilan trup.',
    targetCategories: [
      'knee_dominant',
      'hip_dominant',
      'unilateral_lower_body',
      'gluteus',
      'hamstrings',
      'calves',
      'tibialis',
      'lateral_trunk_stability',
    ] as BalanceCategory[],
    muscleGroups: ['quads', 'glutes_hams', 'core'] as MuscleGroupKey[],
    description:
      'Prvi glavni trening snage u Rolling Queue sustavu. Spaja kontrolirani čučanj (Box Squat), dominantni hip hinge (B-Stance RDL), unilateralni Split Čučanj do yoga bloka, ekscentričnu zadnju ložu (Hamstring Walkouts), otpornost potkoljenice i bočnu stabilizaciju trupa.',
    dadTip:
      'Cijeli trening traje ~48 min sa zagrijavanjem i hlađenjem, a u Tata Modu možeš ga podijeliti u 2 jasna bloka bez gubitka kvalitete.',
    exercises: strengthAExercises,
    cooldownSteps: strengthACooldown,
    microExercises: [
      { ...strengthAExercises[0], sets: 2, reps: '10 ponavljanja', targetCount: 10, restSeconds: 60 },
      { ...strengthAExercises[1], sets: 2, reps: '8 po nozi', targetCount: 8, restSeconds: 60 },
    ],
    sections: [
      {
        id: 'sec_str_a_main',
        title: 'Glavne vježbe: Čučanj & Hip Hinge (20 min)',
        recommendedTime: 'Glavni blok snage (odmor 75–90s)',
        exercises: strengthAExercises.slice(0, 2),
      },
      {
        id: 'sec_str_a_acc',
        title: 'Dodatne vježbe: Unilateralno & Zadnja loža (14 min)',
        recommendedTime: 'Drugi blok (odmor 60–75s)',
        exercises: strengthAExercises.slice(2, 4),
      },
      {
        id: 'sec_str_a_stab',
        title: 'Stabilizacija: Potkoljenice, Stopala & Bočni trup (8 min)',
        recommendedTime: 'Završni blok stabilizacije',
        exercises: strengthAExercises.slice(4),
      },
    ],
  };

  // =========================================================================
  // TRENING B – UPPER BODY & BACK BALANCE (~50 min incl. warm-up & cooldown)
  // =========================================================================
  const isLowIncline = scale.pushupSubZone === 'low_incline';
  const isLowFloor = scale.pushupSubZone === 'low_floor';
  const pushWorkingReps =
    scale.pushupsSource.sourceQuality !== 'none'
      ? Math.min(15, scale.pushWorkingReps)
      : Math.max(8, Math.min(15, scale.pushWorkingReps));
  const strengthCPushReps = scale.strengthCPushReps;
  // Pike push-ups (vertikalni potisak) NE smiju se skalirati iz testa horizontalnih sklekova;
  // koriste konzervativnu bazu i stvarnu evidenciju serija iz Exercise Progression Enginea.
  const pikeWorkingReps = 8;

  const strengthBPushName = isLowIncline
    ? scale.pushVariationName
    : isLowFloor
      ? 'Standardni sklekovi na podu'
      : 'Duboki Sklekovi na Mini Paralettama (Ručkama)';
  const strengthBPushCroatianName = isLowIncline
    ? `${scale.pushupVariantLabel} (${pushWorkingReps} pon.)`
    : isLowFloor
      ? `Standardni sklekovi na podu (${pushWorkingReps} pon. · submaksimalno)`
      : 'Duboki sklekovi na ručkama (prsa, ramena & triceps)';
  const strengthBPushDescription = isLowIncline
    ? `${scale.pushVariationTip} Postavi dlanove čvrsto na odabranu povišenu površinu u širini ramena, drži ravnu liniju tijela i spuštaj prsa kontrolirano s laktovima pod ~45° bez propadanja donjih leđa.`
    : isLowFloor
      ? 'Postavi dlanove ravno na pod u širini ramena (bez ručki i bez deficita). Spuštaj prsa kontrolirano prema podu uz laktove pod ~45° i čvrst trup, pa potisni natrag u puni izbačaj bez propadanja donjih leđa.'
      : 'Postavi mini parallette u širini malo većoj od ramena. Spuštaj prsa kontrolirano dublje između ručki uz laktove pod ~45° od trupa i zategnut gluteus/trbuh, pa snažno potisni u početni položaj bez propadanja donjih leđa.';
  const strengthBPushTip = isLowIncline
    ? 'Povišeni položaj čuva ramena i donja leđa te omogućuje gradnju čiste tehnike u rasponu 8–12 ponavljanja bez dubokog deficita.'
    : isLowFloor
      ? 'Standardna varijanta na podu gradi čistu horizontalnu snagu bez dodatnog deficita. Ako zapešća osjete nelagodu, rastereti ih blagim kutem šake ili podigni dlanove na povišenje.'
      : 'Neutralni hvat na ručkama čuva zapešća, a aktivan trup drži lumbalnu kralježnicu stabilnom. Ako RPE prelazi 8.5, podigni ruke na kauč.';
  const strengthBPushProgressionNote = isLowIncline
    ? scale.pushupRegressionStatus === 'calibrated' && scale.activePushupCalibration
      ? `Kalibrirana povišena varijanta (Benchmark ${scale.pushupsSource.rawValue} max standardnih sklekova → ${scale.pushupVariantLabel})`
      : `Privremena kalibracijska meta (Benchmark ${scale.pushupsSource.rawValue} · pronađi visinu za 8–12 čistih pon. @ 2–3 RIR)`
    : isLowFloor
      ? `Benchmark baza: ${scale.pushupsSource.rawValue} max sklekova (zona 5–10 · standardni sklekovi na podu)`
      : scale.pushupsSource.sourceQuality !== 'none'
        ? `Benchmark baza: ${scale.pushupsSource.rawValue} max sklekova${
            scale.pushupsSource.sourceQuality === 'legacy_unverified' ? ' (stari zapis)' : ''
          }`
        : 'Konzervativna baza (bez valjanog benchmarka sklekova)';

  const strengthBExercises: ExerciseItem[] = [
    {
      id: 'band_seated_row',
      name: 'Sjedeće veslanje otvorenom elastičnom trakom preko stopala',
      croatianName: 'Sjedeće veslanje elastičnom trakom (stvarno povlačenje leđa)',
      sets: 4,
      reps: '15-18 ponavljanja',
      targetCount: 16,
      tempo: '2s povlačenje, 2s snažan stisak lopatica, 2s spuštanje',
      restSeconds: 75,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7.5–8.5 (2 RIR)',
      description:
        'Sjedni na strunjaču uspravnih leđa, noge blago savijene. Omotaj otvorenu elastičnu traku sigurno oko sredine oba stopala (bez vanjskog sidrišta!) i skrati hvat bliže stopalima za veći otpor. Povlači laktove uz rebra prema natrag spajajući lopatice i zadrži 2 sekunde na vrhu svakog ponavljanja.',
      backFriendlyTip:
        'Koncentrično horizontalno povlačenje koje izravno jača latissimus, romboide i srednji trapez bez kompresije kralježnice i bez potrebe za sidrištem.',
      targetMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez', 'Biceps'],
    },
    {
      id: 'upper_deep_pushups_handles',
      name: strengthBPushName,
      croatianName: strengthBPushCroatianName,
      sets: 4,
      reps: `${pushWorkingReps} ponavljanja`,
      targetCount: pushWorkingReps,
      tempo: scale.pushTempo,
      restSeconds: 75,
      exerciseRole: 'main',
      targetRpeRange: isLowIncline ? 'RPE 7–8 (2–3 RIR)' : 'RPE 7.5–8.5 (2 RIR)',
      description: strengthBPushDescription,
      backFriendlyTip: strengthBPushTip,
      targetMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps', 'Trup'],
      progressionNote: strengthBPushProgressionNote,
      ...(scale.pushLoadMetadata ? { defaultLoadMetadata: scale.pushLoadMetadata } : {}),
      variantSignature: scale.pushupVariantSignature,
    },
    {
      id: 'band_split_stance_row',
      name: 'Jednoručno veslanje otvorenom trakom pod prednjim stopalom (oslonac na kauč)',
      croatianName: 'Jednoručno veslanje trakom uz oslonac (stvarno povlačenje)',
      sets: 3,
      reps: '12-15 po ruci',
      targetCount: 14,
      tempo: '2s povlačenje do kuka, 2s pauza, 2s kontrola',
      restSeconds: 60,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7.5–8 (2 RIR)',
      description:
        'Zauzmi stabilan iskorak pokraj kauča ili stolice. Sredinu otvorene trake čvrsto pričvrsti ISPOD vlastitog prednjeg stopala (bez vanjskog sidrišta), slobodnu ruku osloni na kauč radi stabilizacije kralježnice, a radnom rukom skrati hvat trake i vuci lakat prema kuku uz snažan stisak leđa.',
      backFriendlyTip:
        'Oslonac slobodne ruke na kauču potpuno rasterećuje donja leđa i omogućava čisto unilateralno povlačenje i anti-rotacijsku kontrolu trupa.',
      targetMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez', 'Biceps', 'Trup'],
    },
    {
      id: 'upper_pike_shoulder_pushup',
      name: 'Pike Sklekovi za Ramena (vertikalni potisak)',
      croatianName: 'Pike potisak za ramena (ciljaj yoga blok)',
      sets: 3,
      reps: `${pikeWorkingReps} ponavljanja`,
      targetCount: pikeWorkingReps,
      tempo: '3s spuštanje, 1s kontrola, 1s potisak',
      restSeconds: 75,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7.5–8.5 (2 RIR)',
      description:
        'Zauzmi obrnuto slovo V (kukovi visoko, koljena blago savijena ako zadnja loža zateže). Spuštaj tjeme ispred linije dlanova prema yoga bloku i snažno potiskuj natrag kroz ramena i triceps.',
      backFriendlyTip:
        'Gradi vertikalnu snagu ramena vlastitom težinom bez stojećeg preopterećenja lumbalne kralježnice.',
      targetMuscles: ['Deltoidi (ramena)', 'Triceps', 'Gornja prsa'],
    },
    {
      id: 'band_pull_apart',
      name: 'Band Pull-Apart otvorenom trakom (kontrola lopatica)',
      croatianName: 'Razvlačenje trake ispred prsa (stražnje rame & lopatice)',
      sets: 3,
      reps: '15-20 ponavljanja',
      targetCount: 16,
      tempo: '2s otvaranje, 1s stisak lopatica, 2s povratak',
      restSeconds: 45,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7 (2–3 RIR)',
      description:
        'Uhvati otvorenu elastičnu traku ispred prsa u širini ramena s gotovo ispruženim laktovima i spuštenim ramenima (daleko od ušiju). Kontrolirano razvlači traku dok ne dodirne prsa stišćući lopatice zajedno. Ovo je podrška lopaticama uz stvarna veslanja, ne zamjena za njih.',
      backFriendlyTip:
        'Održava zdravlje ramena, stražnjeg deltoida i torakalnog držanja — osobito nakon nošenja bebe.',
      targetMuscles: ['Stražnje rame', 'Romboidi', 'Srednji i donji trapez'],
    },
    {
      id: 'upper_towel_biceps_curl',
      name: 'Biceps Pregib Ručnikom uz Otpor Vlastite Noge',
      croatianName: 'Biceps pregib ručnikom (samodozirani koncentrični otpor)',
      sets: 3,
      reps: '8-10 sporih ponavljanja',
      targetCount: 10,
      tempo: '3s gore, 1s vrh, 3s dolje',
      restSeconds: 50,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7.5–8',
      description:
        'Sjedi na rub kauča uspravnih leđa, provuci ručnik ispod jednog bedra i čvrsto ga uhvati objema rukama. Noga pruža ujednačen otpor prema dolje dok bicepsima savijaš laktove uz rebra u sporom 3-1-3 tempu.',
      backFriendlyTip:
        'Sjedeći položaj i neutralna kralježnica izoliraju biceps i podlaktice bez ljuljanja leđima.',
      targetMuscles: ['Biceps brachii', 'Brachialis', 'Podlaktice'],
    },
    {
      id: 'upper_triceps_dips_couch',
      name: 'Triceps Propadanja na Rubu Kauča / Stolice',
      croatianName: 'Triceps propadanja na kauču (kontrola do 90°)',
      sets: 3,
      reps: '10-12 ponavljanja',
      targetCount: 12,
      tempo: '2s spuštanje, 1s pauza, 2s potisak',
      restSeconds: 50,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7.5–8',
      description:
        'Dlanovi na stabilnom rubu kauča uz kukove, leđa blizu ruba. Spuštaj se kontrolirano samo dok laktovi ne dosegnu 90° (ramena povučena natrag i dolje), pa ispruži ruke snažnim stiskom tricepsa.',
      backFriendlyTip:
        'Zaustavljanje na 90° štiti prednju kapsulu ramena i fokusira opterećenje čisto na triceps.',
      targetMuscles: ['Triceps', 'Prednje rame'],
    },
    pickPreservedExercise(spineHipExercises, 'back_dead_bug', {
      sets: 2,
      reps: '10 po strani (20 ukupno)',
      targetCount: 20,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6.5–7',
    }),
  ];

  const strengthBCooldown: WarmupStep[] = [
    {
      id: 'cd_b_open_book',
      name: 'Thoracic Open Book (opušteno otvaranje prsnog koša)',
      durationOrReps: '5 po strani',
      cue: 'Polagani izdisaj u rotaciji da se prsa i gornja leđa opuste nakon potisaka i veslanja.',
    },
    {
      id: 'cd_b_breathing',
      name: 'Dijafragmalno disanje na leđima',
      durationOrReps: '1 minuta (6 sporih udaha/izdaha)',
      durationSeconds: 60,
      cue: 'Spusti ramena daleko od ušiju i opusti vrat.',
    },
  ];

  const strengthBWorkout: DailyWorkout = {
    id: 'program_strength_b_upper_back_balance',
    dateKey: '',
    title: 'Trening B: Gornji dio tijela & Balans leđa',
    type: 'strength_b',
    typeLabel: 'Snaga · Trening B',
    tagline: 'Horizontalni/vertikalni potisak, 2 stvarna veslanja trakom, lopatice i ruke (~50 min)',
    durationMin: 50,
    intensity: 'Umjeren',
    level: pLevel,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    programSlot: 'B',
    primaryGoalHr:
      'Izgraditi uravnoteženu snagu gornjeg dijela tijela uz naglasak na stvarno horizontalno povlačenje (omjer push/pull ≥ 1:1), stabilnost lopatica, ramena, ruke i neutralan trup.',
    targetCategories: [
      'horizontal_pull',
      'horizontal_push',
      'vertical_push',
      'shoulder_stability',
      'elbow_flexion',
      'elbow_extension',
      'anti_extension',
    ] as BalanceCategory[],
    muscleGroups: ['upper_back', 'chest', 'shoulders', 'arms', 'core'] as MuscleGroupKey[],
    description: isLowIncline
      ? 'Drugi glavni trening snage u Rolling Queue sustavu. Kreće stvarnim koncentričnim povlačenjem (Sjedeće i Jednoručno veslanje elastičnom trakom bez sidrišta) u ravnoteži s individualno kalibriranim povišenim sklekovima i Pike potiskom, uz dodatak kontrole lopatica, bicepsa, tricepsa i Dead Buga. Napomena: vertikalno povlačenje ostaje realno ograničeno do dodavanja šipke/karika/sidrišta.'
      : isLowFloor
        ? 'Drugi glavni trening snage u Rolling Queue sustavu. Kreće stvarnim koncentričnim povlačenjem (Sjedeće i Jednoručno veslanje elastičnom trakom bez sidrišta) u ravnoteži sa standardnim sklekovima na podu i Pike potiskom, uz dodatak kontrole lopatica, bicepsa, tricepsa i Dead Buga. Napomena: vertikalno povlačenje ostaje realno ograničeno do dodavanja šipke/karika/sidrišta.'
        : 'Drugi glavni trening snage u Rolling Queue sustavu. Kreće stvarnim koncentričnim povlačenjem (Sjedeće i Jednoručno veslanje elastičnom trakom bez sidrišta) u ravnoteži s dubokim sklekovima na ručkama i Pike potiskom, uz dodatak kontrole lopatica, bicepsa, tricepsa i Dead Buga. Napomena: vertikalno povlačenje ostaje realno ograničeno do dodavanja šipke/karika/sidrišta.',
    dadTip: isLowIncline || isLowFloor
      ? 'Sve vježbe rade s opremom koju stvarno imaš (otvorena traka, ručnik, kauč, strunjača). Može se podijeliti u blok glavnih vježbi i blok za ruke/stabilizaciju.'
      : 'Sve vježbe rade s opremom koju stvarno imaš (ručke, otvorena traka, ručnik, kauč, strunjača). Može se podijeliti u blok glavnih vježbi i blok za ruke/stabilizaciju.',
    exercises: strengthBExercises,
    cooldownSteps: strengthBCooldown,
    microExercises: [
      { ...strengthBExercises[0], sets: 2, reps: '15 ponavljanja', targetCount: 15, restSeconds: 50 },
      { ...strengthBExercises[1], sets: 2, reps: `${Math.min(12, pushWorkingReps)} ponavljanja`, targetCount: Math.min(12, pushWorkingReps), restSeconds: 50 },
    ],
    sections: [
      {
        id: 'sec_str_b_main',
        title: 'Glavne vježbe: Stvarno povlačenje & Potisci (25 min)',
        recommendedTime: 'Glavni blok (odmor 60–75s)',
        exercises: strengthBExercises.slice(0, 4),
      },
      {
        id: 'sec_str_b_acc',
        title: 'Dodatne vježbe: Lopatice, Biceps & Triceps (14 min)',
        recommendedTime: 'Drugi blok (odmor 45–50s)',
        exercises: strengthBExercises.slice(4, 7),
      },
      {
        id: 'sec_str_b_stab',
        title: 'Stabilizacija trupa (4 min)',
        recommendedTime: 'Završna stabilizacija',
        exercises: strengthBExercises.slice(7),
      },
    ],
  };

  // =========================================================================
  // TRENING C – FULL BODY & MOVEMENT (~48 min incl. warm-up & cooldown)
  // =========================================================================
  const strengthCExercises: ExerciseItem[] = [
    pickPreservedExercise(spineHipExercises, 'back_adapted_split_squat', {
      sets: 3,
      reps: '8-10 po nozi',
      targetCount: 10,
      restSeconds: 75,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7–8 (2–3 RIR)',
    }),
    {
      id: 'band_hinge_row',
      name: 'Veslanje u pretklonu otvorenom trakom pod oba stopala',
      croatianName: 'Hip-Hinge veslanje elastičnom trakom (leđa & stražnji lanac)',
      sets: 3,
      reps: '14-16 ponavljanja',
      targetCount: 15,
      tempo: '2s povlačenje, 2s stisak lopatica, 2s kontrolirano spuštanje',
      restSeconds: 75,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7.5–8 (2 RIR)',
      description:
        'Stani s oba stopala na sredinu otvorene elastične trake u širini kukova, spusti kukove u blagi hip-hinge pretklon s potpuno ravnom kralježnicom i čvrstim trupom. Skrati hvat trake prema stopalima i povlači laktove uz rebra prema kukovima bez njihanja leđima.',
      backFriendlyTip:
        'Istovremeno razvija stvarnu snagu povlačenja i izometrijsku kontrolu stražnjeg lanca bez vanjskog sidrišta. Ako donja leđa osjete zamor, prijeđi na Sjedeće veslanje trakom.',
      targetMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez', 'Erektori kralježnice'],
    },
    {
      id: 'upper_deep_pushups_handles',
      name: isLowIncline
        ? `Kontrolirani ${scale.pushupVariantLabel} s 1s pauzom na dnu`
        : isLowFloor
          ? 'Kontrolirani standardni sklekovi na podu s 1s pauzom na dnu'
          : 'Kontrolirani Sklekovi na Ručkama s 1s pauzom na dnu',
      croatianName: isLowIncline
        ? `Tempo ${scale.pushupVariantLabel} (1s pauza · ${strengthCPushReps} pon.)`
        : isLowFloor
          ? `Tempo standardni sklekovi na podu (1s pauza · ${strengthCPushReps} pon.)`
          : 'Tempo sklekovi na ručkama (1s pauza u dnu)',
      sets: 3,
      reps: `${strengthCPushReps} ponavljanja`,
      targetCount: strengthCPushReps,
      tempo: '3s spuštanje, 1s čista pauza na dnu, 1s potisak',
      restSeconds: 60,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7–7.5 (2–3 RIR)',
      description: isLowIncline
        ? `Izvodi ${scale.pushupVariantLabel.toLowerCase()} u strogo kontroliranom tempu s 1s pauzom na dnu. Fokus je na kvaliteti pokreta, stabilnim lopaticama i čvrstom trupu (bez ručki i deficita).`
        : isLowFloor
          ? 'Izvodi standardne sklekove na podu u strogo kontroliranom tempu s kratkom pauzom u donjoj točki (bez ručki i bez deficita). Fokus je na kvaliteti pokreta, stabilnim lopaticama i čvrstom trupu.'
          : 'Izvodi sklekove na mini paralettama u strogo kontroliranom tempu s kratkom pauzom u donjoj točki. Fokus je na kvaliteti pokreta, stabilnim lopaticama i čvrstom trupu umjesto maksimalnog umora.',
      backFriendlyTip:
        'Pauza na dnu uklanja zamah i drži zglobove ramena i lumbalnu kralježnicu pod potpunom kontrolom.',
      targetMuscles: ['Prsa', 'Triceps', 'Prednje rame', 'Trup'],
      progressionNote: strengthBPushProgressionNote,
      ...(scale.pushLoadMetadata ? { defaultLoadMetadata: scale.pushLoadMetadata } : {}),
      variantSignature: scale.pushupVariantSignature,
    },
    {
      id: 'legs_marching_glute_bridge',
      name: 'Naizmjenični Glute Bridge (Marching / Unilateralna kontrola zdjelice)',
      croatianName: 'Marching Glute Bridge (kontrola gluteusa i zdjelice)',
      sets: 3,
      reps: '12-16 izmjena (6-8 po nozi)',
      targetCount: 14,
      tempo: '2s kontrola svake izmjene bez spuštanja kuka',
      restSeconds: 60,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7–7.5',
      description:
        'Podigni kukove u stabilan Glute Bridge na strunjači. Zadržavajući zdjelicu potpuno vodoravnom (bez propadanja jedne strane), polako podigni jedno koljeno prema prsima na 2 sekunde, vrati stopalo i zamijeni nogu.',
      backFriendlyTip:
        'Jača gluteus maximus i medius te stabilizira sakroilijakalne zglobove u unilateralnom osloncu bez ikakve boli za kuk.',
      targetMuscles: ['Gluteus maximus', 'Gluteus medius', 'Zadnja loža', 'Zdjelica'],
    },
    {
      id: 'af_crab_reach',
      name: 'Rakov Most (Crab Reach — koordinacija, torakalna ekstenzija & gluteus)',
      croatianName: 'Crab Reach: koordinacija cijelog tijela & torakalno otvaranje',
      sets: 3,
      reps: '6 po strani (12 ukupno)',
      targetCount: 12,
      tempo: 'Sporo i fluidno, 2s otvaranje u vrhu',
      restSeconds: 50,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 6.5–7.5',
      description:
        'Iz položaja raka na strunjači guraj kukove prema stropu kroz pete i aktiviraj gluteus dok jednom rukom posežeš iznad glave otvarajući prsni koš i prateći pogledom dlan. Polako se vrati i zamijeni stranu.',
      backFriendlyTip:
        'Namjenski spaja mobilnost prsnog koša, stabilnost ramena i ekstenziju kuka u jednoj fluidnoj vještini pokreta.',
      targetMuscles: ['Torakalna kralježnica', 'Gluteus', 'Ramena', 'Gornja leđa'],
    },
    pickPreservedExercise(spineHipExercises, 'back_bird_dog', {
      sets: 2,
      reps: '8 po strani (16 ukupno)',
      targetCount: 16,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6.5–7',
    }),
    {
      id: 'tabata_fast_punches',
      name: 'Kontrolirani kondicijski finiš: Brzi boksački udarci bez skakanja (4x20s/10s)',
      croatianName: 'Kondicijski finiš: Brzi direktni udarci (4x 20s rad / 10s odmor)',
      sets: 4,
      reps: '20s rad / 10s odmor',
      targetCount: 20,
      isTimed: true,
      durationSeconds: 20,
      tempo: 'Živahno, opuštena ramena, čvrst stav',
      restSeconds: 10,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 7–8 (niskoudarno)',
      description:
        'U blagom borilačkom stavu s koljenima mekanim i stopalima mirnim na podu izvodi brze, tehnički čiste direktne udarce 20 sekundi pa odmori 10 sekundi, ukupno 4 runde (2 minute).',
      backFriendlyTip:
        'Podiže rad srca i koordinaciju trupa bez skakanja i bez udarnog opterećenja stopala, koljena ili desnog kuka.',
      targetMuscles: ['Kardiovaskularni sustav', 'Ramena', 'Kosi trbušni mišići'],
    },
  ];

  const strengthCCooldown: WarmupStep[] = [
    {
      id: 'cd_c_catcow',
      name: 'Spori segmentni Cat-Cow (smirivanje kralježnice)',
      durationOrReps: '6 sporih ponavljanja',
      cue: 'Poveži spori izdisaj sa zaobljavanjem leđa i smiri puls.',
    },
    {
      id: 'cd_c_breath',
      name: 'Opuštanje na leđima s podignutim koljenima',
      durationOrReps: '90 sekundi',
      durationSeconds: 90,
      cue: 'Nos udah 4s, usta izdah 6s za prijelaz u oporavak.',
    },
  ];

  const strengthCWorkout: DailyWorkout = {
    id: 'program_strength_c_full_body_movement',
    dateKey: '',
    title: 'Trening C: Cijelo tijelo & Pokret',
    type: 'strength_c',
    typeLabel: 'Snaga · Trening C',
    tagline: 'Unilateralna snaga, veslanje u pretklonu, tempo potisak, Animal Flow & kontrolirani kondicijski blok (~48 min)',
    durationMin: 48,
    intensity: 'Umjeren',
    level: pLevel,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    programSlot: 'C',
    primaryGoalHr:
      'Integrirati snagu gornjeg i donjeg dijela tijela kroz unilateralne obrasce, koordinaciju pokreta (Crab Reach), anti-rotacijsku kontrolu kralježnice i kratki niskoudarni kondicijski blok.',
    targetCategories: [
      'unilateral_lower_body',
      'horizontal_pull',
      'horizontal_push',
      'gluteus',
      'movement_skills',
      'anti_rotation',
      'conditioning_intervals',
    ] as BalanceCategory[],
    muscleGroups: ['quads', 'glutes_hams', 'upper_back', 'chest', 'core', 'cardio'] as MuscleGroupKey[],
    description: isLowIncline
      ? 'Treći osnovni trening snage u Rolling Queue sustavu. Namjenski popunjava praznine između A i B: povezuje prilagođeni split čučanj, hip-hinge veslanje trakom, tempo povišene sklekove, unilateralni Marching Glute Bridge, Crab Reach koordinaciju, Bird Dog i kratki 2-minutni niskoudarni kondicijski finiš.'
      : isLowFloor
        ? 'Treći osnovni trening snage u Rolling Queue sustavu. Namjenski popunjava praznine između A i B: povezuje prilagođeni split čučanj, hip-hinge veslanje trakom, tempo standardne sklekove na podu, unilateralni Marching Glute Bridge, Crab Reach koordinaciju, Bird Dog i kratki 2-minutni niskoudarni kondicijski finiš.'
        : 'Treći osnovni trening snage u Rolling Queue sustavu. Namjenski popunjava praznine između A i B: povezuje prilagođeni split čučanj, hip-hinge veslanje trakom, tempo sklekove na ručkama, unilateralni Marching Glute Bridge, Crab Reach koordinaciju, Bird Dog i kratki 2-minutni niskoudarni kondicijski finiš.',
    dadTip:
      'Odličan cjeloviti trening koji zatvara tjedni ciklus A → B → C i pokriva snagu, koordinaciju i kratki kardio poticaj.',
    exercises: strengthCExercises,
    cooldownSteps: strengthCCooldown,
    microExercises: [
      { ...strengthCExercises[0], sets: 2, reps: '8 po nozi', targetCount: 8, restSeconds: 50 },
      { ...strengthCExercises[1], sets: 2, reps: '14 ponavljanja', targetCount: 14, restSeconds: 50 },
    ],
    sections: [
      {
        id: 'sec_str_c_main',
        title: 'Glavne vježbe: Cijelo tijelo (22 min)',
        recommendedTime: 'Glavni blok (odmor 60–75s)',
        exercises: strengthCExercises.slice(0, 3),
      },
      {
        id: 'sec_str_c_acc',
        title: 'Pokret & Unilateralna kontrola (12 min)',
        recommendedTime: 'Srednji blok (odmor 50–60s)',
        exercises: strengthCExercises.slice(3, 5),
      },
      {
        id: 'sec_str_c_stab',
        title: 'Anti-rotacija & Kontrolirani kondicijski finiš (6 min)',
        recommendedTime: 'Završni blok',
        exercises: strengthCExercises.slice(5),
      },
    ],
  };

  // =========================================================================
  // TRENING D – OPTIONAL SPECIALIZATION (~40 min, NEVER MANDATORY, ZERO DEBT)
  // =========================================================================
  const strengthDExercises: ExerciseItem[] = [
    {
      id: 'band_split_stance_row',
      name: 'Jednoručno veslanje otvorenom trakom pod prednjim stopalom',
      croatianName: 'Dodatno stvarno povlačenje: Jednoručno veslanje trakom',
      sets: 3,
      reps: '12-15 po ruci',
      targetCount: 14,
      tempo: '2s povlačenje, 2s stisak, 2s spuštanje',
      restSeconds: 60,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7–8 (2–3 RIR)',
      description:
        'Dodatni tjedni volumen pravog horizontalnog povlačenja bez vanjskog sidrišta: traka čvrsto ispod prednjeg stopala, druga ruka na kauču, fokus na puni stisak latissimusa i romboida.',
      backFriendlyTip:
        'Pomaže dugoročno popraviti omjer povlačenja i potisaka bez opterećivanja donjih leđa.',
      targetMuscles: ['Latissimus dorsi', 'Romboidi', 'Srednji trapez', 'Biceps'],
    },
    {
      id: 'band_overhead_pull_apart',
      name: 'Overhead Band Pull-Apart otvorenom trakom (donji trapez & priprema za vertikalno povlačenje)',
      croatianName: 'Overhead razvlačenje trake iznad glave (lopatice & ramena)',
      sets: 3,
      reps: '12-15 ponavljanja',
      targetCount: 14,
      tempo: '2s spuštanje u Y/W luk, 2s pauza, 2s povratak',
      restSeconds: 50,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 7 (2–3 RIR)',
      description:
        'Podigni ruke iznad glave držeći otvorenu elastičnu traku (bez vanjskog sidrišta!). Spuštaj ruke u širokom luku prema ramenima/lopaticama aktivirajući donji trapez i stražnje rame bez savijanja lumbalnog dijela.',
      backFriendlyTip:
        'Gradi overhead kontrolu lopatica i donjeg trapeza dok nema šipke za zgibove — pritom ostaje jasno evidentirano kao kontrola lopatica, ne kao puni zgib.',
      targetMuscles: ['Donji trapez', 'Romboidi', 'Stražnje rame', 'Serratus anterior'],
    },
    {
      id: 'band_biceps_curl',
      name: 'Biceps pregib otvorenom elastičnom trakom pod stopalima',
      croatianName: 'Stojeći biceps pregib elastičnom trakom',
      sets: 3,
      reps: '14-16 sporih ponavljanja',
      targetCount: 15,
      tempo: '2s gore, 1s stisak, 3s spuštanje',
      restSeconds: 45,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7.5',
      description:
        'Stani na sredinu otvorene elastične trake s oba stopala, laktovi mirno uz rebra. Izvodi kontrolirani pregib podlaktica prema ramenima bez ljuljanja trupom.',
      backFriendlyTip:
        'Stisni gluteus i trbuh kako bi lumbalna kralježnica ostala potpuno mirna.',
      targetMuscles: ['Biceps brachii', 'Podlaktice'],
    },
    pickPreservedExercise(spineHipExercises, 'back_reverse_step_up', {
      sets: 2,
      reps: '12-15 po nozi',
      targetCount: 14,
      restSeconds: 50,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7',
    }),
    {
      id: 'bent_knee_soleus_raise',
      name: 'Soleus podizanje na prste sa savijenim koljenima uz zid',
      croatianName: 'Soleus podizanje za duboki list, Ahilovu tetivu i stopalo',
      sets: 2,
      reps: '15-20 sporih ponavljanja',
      targetCount: 18,
      tempo: '2s gore, 1s pauza, 2s dolje',
      restSeconds: 45,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 7',
      description:
        'Lagano se osloni dlanovima o zid, blago savij koljena (20–30°) i zadrži taj kut koljena dok polako podižeš pete prema gore i kontrolirano ih spuštaš natrag.',
      backFriendlyTip:
        'Savijeno koljeno ciljano jača soleus i Ahilovu tetivu, ključne za zdravlje stopala kod šetnji i trčanja.',
      targetMuscles: ['Soleus', 'Ahilova tetiva', 'Svod stopala'],
    },
    pickPreservedExercise(spineHipExercises, 'back_side_bend', {
      sets: 2,
      reps: '10-12 po strani',
      targetCount: 12,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6.5',
    }),
    {
      id: 'af_side_kick_through',
      name: 'BJJ Sit-Out / Side Kickthrough (koordinacija, kukovi & trup)',
      croatianName: 'Side Kickthrough: kontrola ramena, rotacija i koordinacija',
      sets: 2,
      reps: '6-8 po strani',
      targetCount: 12,
      tempo: 'Sporo, kontrolirano bez žurbe',
      restSeconds: 50,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 7',
      description:
        'Iz položaja medvjeda na strunjači (koljena 2 cm iznad poda) kontrolirano zarotiraj kuk i provuci suprotnu nogu u stranu dok je potporno rame čvrsto stabilizirano. Vrati se u sredinu i ponovi na drugu stranu.',
      backFriendlyTip:
        'Razvija koordinaciju cijelog tijela, anti-rotacijsku snagu i kontrolu ramena u zatvorenom kinetičkom lancu.',
      targetMuscles: ['Kosi trbušni mišići', 'Ramena', 'Kukovi', 'Koordinacija'],
    },
  ];

  const strengthDCooldown: WarmupStep[] = [
    {
      id: 'cd_d_decompress',
      name: 'Opuštanje ramena i kratko istezanje listova uz zid',
      durationOrReps: '2 minute',
      durationSeconds: 120,
      cue: 'Bez forsiranja — lagano smirivanje disanja i zglobova.',
    },
  ];

  const strengthDWorkout: DailyWorkout = {
    id: 'program_strength_d_optional_specialization',
    dateKey: '',
    title: 'Trening D: Opcionalna specijalizacija (Leđa, Ruke, Stopala & Pokret)',
    type: 'strength_d',
    typeLabel: 'Snaga · Opcionalni D',
    tagline: 'Bonus 4. trening bez ikakve obveze — dodatno povlačenje, lopatice, ruke, soleus i vještine pokreta (~40 min)',
    durationMin: 40,
    intensity: 'Lagan',
    level: pLevel,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    programSlot: 'D',
    primaryGoalHr:
      'Opcionalno dopuniti slabije zastupljene kategorije (dodatno horizontalno povlačenje, kontrola lopatica, biceps, soleus/stopalo, bočni trup i koordinacija) kad imaš viška energije — bez stvaranja duga ako se preskoči.',
    targetCategories: [
      'horizontal_pull',
      'shoulder_stability',
      'elbow_flexion',
      'calves',
      'foot_strength',
      'lateral_trunk_stability',
      'movement_skills',
    ] as BalanceCategory[],
    muscleGroups: ['upper_back', 'arms', 'core', 'mobility'] as MuscleGroupKey[],
    description:
      'Četvrti, potpuno opcionalni trening snage u 7-dnevnom prozoru. Nikad nije obavezan i ako ga preskočiš ne nastaje nikakav trening dug. Namijenjen je za dane kad si odradio A, B i C i želiš dodatni rad na povlačenju, rukama, stopalima i kontroli pokreta.',
    dadTip:
      'Ako si umoran ili nemaš vremena — slobodno ga preskoči ili odaberi odmor. Glavni napredak nose treninzi A, B i C!',
    exercises: strengthDExercises,
    cooldownSteps: strengthDCooldown,
    microExercises: [
      { ...strengthDExercises[0], sets: 2, reps: '12 po ruci', targetCount: 12, restSeconds: 45 },
      { ...strengthDExercises[1], sets: 2, reps: '12 ponavljanja', targetCount: 12, restSeconds: 45 },
    ],
    sections: [
      {
        id: 'sec_str_d_main',
        title: 'Fokus povlačenje & lopatice (15 min)',
        recommendedTime: 'Prvi blok (odmor 50–60s)',
        exercises: strengthDExercises.slice(0, 2),
      },
      {
        id: 'sec_str_d_acc',
        title: 'Ruke, koljena & soleus/stopala (14 min)',
        recommendedTime: 'Drugi blok (odmor 45–50s)',
        exercises: strengthDExercises.slice(2, 5),
      },
      {
        id: 'sec_str_d_stab',
        title: 'Bočni trup & priprema pokreta (8 min)',
        recommendedTime: 'Završni blok',
        exercises: strengthDExercises.slice(5),
      },
    ],
  };

  // =========================================================================
  // ODVOJENI PROGRAM 1: HIP MOBILITY & RESILIENCE (~26 min, NE POMIČE QUEUE!)
  // =========================================================================
  const hipMobilityExercises: ExerciseItem[] = [
    {
      id: 'hip_cars_controlled',
      name: 'Kontrolirani Hip CARs (aktivni krugovi kukom)',
      croatianName: 'Hip CARs: aktivna kontrola punog bezbolnog opsega kuka',
      sets: 2,
      reps: '4 spora kruga po kuku (oba smjera)',
      targetCount: 8,
      tempo: 'Ultra-sporo uz mirnu zdjelicu',
      restSeconds: 30,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 5–6 (bezbolan opseg)',
      description:
        'Stojeći s laganim osloncem jedne ruke o zid ili na sve četiri na strunjači, polako opisuj najveći mogući bezbolni krug jednim kukom (fleksija → abdukcija → ekstenzija → povratak) dok donja leđa i zdjelica ostaju potpuno mirni.',
      backFriendlyTip:
        'Hrani zglobnu čahuru kuka i gradi aktivnu kontrolu bez forsiranja desnog kuka u bolnu unutarnju rotaciju.',
      targetMuscles: ['Kapsula kuka', 'Rotatori kuka', 'Gluteus medius'],
    },
    {
      id: 'hip_90_90_controlled_rotations',
      name: 'Kontrolirane 90/90 rotacije kukova (unutarnja & vanjska rotacija)',
      croatianName: '90/90 kontrolirane rotacije kukova (bezbolni raspon)',
      sets: 2,
      reps: '6-8 sporih prijelaza po strani',
      targetCount: 12,
      tempo: '3s spora promjena, 1s kontrola u krajnjem položaju',
      restSeconds: 35,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 5–6 (strogo bez štipanja)',
      description:
        'Sjedi na yoga strunjaču (ili na yoga blok ako su kukovi ukočeni) s dlanovima lagano oslonjenima iza leđa. Koljena su savijena pod ~90° ispred tebe. Polako prebacuj oba koljena s jedne strane na drugu kontrolirajući unutarnju i vanjsku rotaciju bez naglog padanja.',
      backFriendlyTip:
        'VAŽNO ZA DESNI KUK: zaustavi pokret čim osjetiš kraj ugodnog opsega bez štipanja u preponi. Oslonac rukama i sjedenje na yoga bloku čine pokret sigurnim i ugodnim.',
      targetMuscles: ['Unutarnji i vanjski rotatori kuka', 'Aduktori', 'Gluteus medius'],
    },
    {
      id: 'adductor_rockbacks',
      name: 'Adductor Rockbacks (mobilnost aduktora i prepona)',
      croatianName: 'Ljujanje unatrag za aduktore i pokretljivost kuka',
      sets: 2,
      reps: '8-10 sporih ponavljanja po strani',
      targetCount: 16,
      tempo: '2s unatrag uz izdah, 1s pauza, 2s povratak',
      restSeconds: 30,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 5–6',
      description:
        'Na sve četiri na strunjači ispruži jednu nogu ravno u stranu s punim stopalom na podu. Držeći neutralnu kralježnicu bez zaobljavanja donjih leđa, polako guraj kukove unatrag prema peti potporne noge dok ne osjetiš ugodno istezanje unutarnje strane bedra.',
      backFriendlyTip:
        'Oslobađa zategnute aduktore bez uvijanja lumbalnog dijela kralježnice.',
      targetMuscles: ['Aduktori', 'Unutarnja loža', 'Kapsula kuka'],
    },
    {
      id: 'back_hip_flexor_kick_out',
      name: 'Aktivno podizanje / ispružanje za pregibače kuka (Hip Flexor Kick-Out)',
      croatianName: 'Aktivna kontrola pregibača kuka (iliopsoas)',
      sets: 2,
      reps: '8-10 po nozi',
      targetCount: 16,
      tempo: '2s podizanje, 1s kontrola, 2s spuštanje',
      restSeconds: 40,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 6–7',
      description:
        'Ležeći na leđima na strunjači (ili sjedeći uspravno oslonjenih leđa o zid), drži neutralnu zdjelicu i aktivno podiži i kontrolirano ispružaj jednu nogu bez podizanja donjih leđa s podloge.',
      backFriendlyTip:
        'Jača pregibače kuka u skraćenom i izduženom položaju, što dugoročno smanjuje osjećaj zatezanja u prednjem dijelu kuka.',
      targetMuscles: ['Pregibači kuka (iliopsoas)', 'Kvadriceps', 'Duboki trup'],
    },
    pickPreservedExercise(spineHipExercises, 'back_glute_bridge', {
      sets: 2,
      reps: '15 ponavljanja (2s izometrija)',
      targetCount: 15,
      restSeconds: 45,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 6.5–7',
    }),
    {
      id: 'hip_side_lying_glute_med_lift',
      name: 'Bočna abdukcija kuka ležeći (Gluteus Medius kontrola)',
      croatianName: 'Bočno podizanje noge za gluteus medius i stabilnost zdjelice',
      sets: 2,
      reps: '12-15 sporih ponavljanja po strani',
      targetCount: 12,
      tempo: '2s podizanje, 2s zadrška na vrhu, 2s spuštanje',
      restSeconds: 40,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6.5–7',
      description:
        'Lezi na bok uz zid ili na strunjaču (donja noga blago savijena radi stabilnosti). Gornju nogu ispruži blago iza linije kuka sa stopalom okrenutim ravno naprijed i polako je podiži bočno bez naginjanja zdjelice unatrag.',
      backFriendlyTip:
        'Snažan gluteus medius čuva ravnotežu zdjelice pri svakom koraku i skida pritisak sa SI zgloba i desnog kuka.',
      targetMuscles: ['Gluteus medius', 'Stabilizatori zdjelice'],
    },
    pickPreservedExercise(spineHipExercises, 'back_adapted_split_squat', {
      sets: 2,
      reps: '8 po nozi',
      targetCount: 8,
      restSeconds: 50,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6–7',
    }),
    pickPreservedExercise(spineHipExercises, 'back_reverse_step_up', {
      sets: 2,
      reps: '12 po nozi',
      targetCount: 12,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6',
    }),
    pickPreservedExercise(spineHipExercises, 'back_tibialis_raise', {
      sets: 2,
      reps: '20 ponavljanja',
      targetCount: 20,
      restSeconds: 40,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6–7',
    }),
    {
      id: 'short_foot_arch_control',
      name: 'Short Foot (aktivna kontrola svoda stopala)',
      croatianName: 'Short Foot: aktivno jačanje svoda stopala',
      sets: 2,
      reps: '8x 5s aktivacije po stopalu',
      targetCount: 8,
      tempo: '5s aktivno podizanje svoda bez grčenja prstiju',
      restSeconds: 30,
      exerciseRole: 'cooldown',
      targetRpeRange: 'RPE 5–6',
      description:
        'Bosonog u sjedećem ili stojećem položaju, povuci bazu nožnog palca lagano prema peti podižući svod stopala dok prsti ostaju opušteni i dugi na podu. Zadrži 5 sekundi i opusti.',
      backFriendlyTip:
        'Izravno jača intrinzične mišiće stopala koji čuvaju gležanj, koljeno i kuk pri hodanju i trčanju.',
      targetMuscles: ['Intrinzični mišići stopala', 'Svod stopala', 'Gležanj'],
    },
  ];

  const hipMobilityWorkout: DailyWorkout = {
    id: 'program_hip_mobility_resilience',
    dateKey: '',
    title: 'Hip Mobility & Resilience (Kukovi, Zdjelica & Stopala)',
    type: 'hip_mobility',
    typeLabel: 'Mobilnost · Kukovi',
    tagline: 'Aktivni opseg kukova, rotacije, pregibači, aduktori, gluteus i kontrola stopala (~26 min)',
    durationMin: 26,
    intensity: 'Lagan',
    level: 1,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    programSlot: 'hip_mobility',
    primaryGoalHr:
      'Razviti aktivnu mobilnost kukova (unutarnja/vanjska rotacija, CARs, aduktori, pregibači), stabilnost zdjelice, unilateralnu kontrolu i otpornost stopala bez pomicanja Strength Queuea.',
    targetCategories: [
      'hip_mobility',
      'gluteus',
      'unilateral_lower_body',
      'tibialis',
      'foot_strength',
    ] as BalanceCategory[],
    muscleGroups: ['mobility', 'glutes_hams', 'quads'] as MuscleGroupKey[],
    description:
      'Zaseban program nastao razdvajanjem Spine & Hip Resilience sustava. Pokriva aktivnu pokretljivost kukova (Hip CARs, 90/90, aduktori, pregibači kuka), glutealnu stabilnost zdjelice, prilagođenu unilateralnu kontrolu za desni kuk i otpornost potkoljenice/stopala. Može se raditi bilo koji dan neovisno o treninzima snage.',
    dadTip:
      'Ovaj program nikad ne remeti redoslijed A/B/C treninga snage — slobodno ga ubaci na dan odmora, uz šetnju ili kao 6-minutnu Micro verziju ujutro.',
    exercises: hipMobilityExercises,
    microExercises: [
      { ...hipMobilityExercises[0], sets: 1, reps: '4 spora kruga po kuku', targetCount: 4, restSeconds: 20 },
      { ...hipMobilityExercises[1], sets: 2, reps: '5 sporih prijelaza po strani', targetCount: 10, restSeconds: 30 },
      { ...hipMobilityExercises[4], sets: 2, reps: '12 ponavljanja', targetCount: 12, restSeconds: 35 },
    ],
    sections: [
      {
        id: 'sec_hip_mob_1',
        title: 'Sekcija 1: Aktivni opseg, rotacije, aduktori & pregibači kuka (12 min)',
        recommendedTime: 'Jutro ili dan odmora',
        exercises: hipMobilityExercises.slice(0, 4),
      },
      {
        id: 'sec_hip_mob_2',
        title: 'Sekcija 2: Gluteus, unilateralna kontrola & stopala (14 min)',
        recommendedTime: 'Popodne ili nakon šetnje',
        exercises: hipMobilityExercises.slice(4),
      },
    ],
  };

  // =========================================================================
  // ODVOJENI PROGRAM 2: SPINE & THORACIC RESILIENCE (~25 min, JEFFERSON CURL SAČUVAN!)
  // =========================================================================
  const spineThoracicExercises: ExerciseItem[] = [
    {
      id: 'cat_cow',
      name: 'Segmentni Cat-Cow (kralježak po kralježak)',
      croatianName: 'Segmentna Mačka-Krava (priprema i kontrola kralježnice)',
      sets: 2,
      reps: '8 ultra-sporih ponavljanja',
      targetCount: 8,
      tempo: 'Sporo disanje, val od zdjelice prema vratu',
      restSeconds: 30,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 4–5',
      description:
        'Na sve četiri polako pokreći kralježnicu segment po segment — od zdjelice kroz lumbalni i torakalni dio do glave, prateći svaki pokret mirnim udahom i izdahom.',
      backFriendlyTip:
        'Skida jutarnju ukočenost kod spondiloartritisa i služi kao idealna priprema (ili sigurna regresija) za Jefferson Curl.',
      targetMuscles: ['Cijela kralježnica', 'Torakalna kralježnica', 'Lumbalni dio'],
    },
    pickPreservedExercise(spineHipExercises, 'back_thoracic_open_book', {
      sets: 2,
      reps: '8 po strani',
      targetCount: 8,
      restSeconds: 35,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 5–6',
    }),
    pickPreservedExercise(spineHipExercises, 'back_jefferson_curl', {
      sets: 2,
      reps: '6-8 ultra-sporih ponavljanja (konzervativno)',
      targetCount: 6,
      restSeconds: 50,
      exerciseRole: 'main',
      targetRpeRange: 'RPE 5–6 (strogo bez boli i bez forsiranja)',
    }),
    pickPreservedExercise(spineHipExercises, 'back_side_bend', {
      sets: 2,
      reps: '10 po strani',
      targetCount: 10,
      restSeconds: 40,
      exerciseRole: 'accessory',
      targetRpeRange: 'RPE 5–6',
    }),
    pickPreservedExercise(spineHipExercises, 'back_dead_bug', {
      sets: 2,
      reps: '10 po strani (20 ukupno)',
      targetCount: 20,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6.5–7',
    }),
    pickPreservedExercise(spineHipExercises, 'back_bird_dog', {
      sets: 2,
      reps: '8 po strani (16 ukupno)',
      targetCount: 16,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6.5–7',
    }),
    pickPreservedExercise(spineHipExercises, 'back_side_plank_knees', {
      sets: 2,
      reps: '30-35 sekundi po strani',
      targetCount: 35,
      durationSeconds: 35,
      restSeconds: 50,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 7',
    }),
    pickPreservedExercise(spineHipExercises, 'back_trap_raise', {
      sets: 2,
      reps: '12-15 ponavljanja (2s stisak)',
      targetCount: 12,
      restSeconds: 45,
      exerciseRole: 'stabilization',
      targetRpeRange: 'RPE 6.5–7',
    }),
  ];

  const spineThoracicWorkout: DailyWorkout = {
    id: 'program_spine_thoracic_resilience',
    dateKey: '',
    title: 'Spine & Thoracic Resilience (Kralježnica, Torakalni dio & Trup)',
    type: 'spine_thoracic',
    typeLabel: 'Mobilnost · Kralježnica',
    tagline: 'Torakalna rotacija, segmentna kontrola (Jefferson Curl), anti-ekstenzija, anti-rotacija i lateralni trup (~25 min)',
    durationMin: 25,
    intensity: 'Lagan',
    level: 1,
    isSplitFriendly: true,
    isMandatoryBackRoutine: false,
    programSlot: 'spine_thoracic',
    primaryGoalHr:
      'Održavati dugoročnu mobilnost torakalne i segmentne kralježnice (uključujući konzervativni Jefferson Curl) te stabilnost dubokog i bočnog trupa bez pomicanja Strength Queuea.',
    targetCategories: [
      'spine_thoracic_mobility',
      'anti_extension',
      'anti_rotation',
      'lateral_trunk_stability',
      'shoulder_stability',
    ] as BalanceCategory[],
    muscleGroups: ['lower_back', 'upper_back', 'core', 'mobility'] as MuscleGroupKey[],
    description:
      'Zaseban program nastao razdvajanjem Spine & Hip Resilience sustava. Čuva sve ključne vježbe za kralježnicu i trup (Cat-Cow, Open Book, Jefferson Curl s konzervativnim pravilom progresije, Side Bend, Dead Bug, Bird Dog, Bočni plank i Y-W povlačenje lopatica) dostupne fleksibilno bilo koji dan.',
    dadTip:
      'Idealan nakon ukočenog jutra ili na dan odmora između A/B/C treninga. Ne pomiče Strength Queue — a Micro verzija traje svega 6 minuta!',
    exercises: spineThoracicExercises,
    microExercises: [
      { ...spineThoracicExercises[1], sets: 2, reps: '6 po strani', targetCount: 6, restSeconds: 30 },
      { ...spineThoracicExercises[2], sets: 2, reps: '6 ultra-sporih ponavljanja', targetCount: 6, restSeconds: 45 },
      { ...spineThoracicExercises[4], sets: 2, reps: '8 po strani (16 ukupno)', targetCount: 16, restSeconds: 40 },
    ],
    sections: [
      {
        id: 'sec_spine_th_1',
        title: 'Sekcija 1: Segmentna & Torakalna mobilnost (12 min)',
        recommendedTime: 'Jutarnje razgibavanje ili prva pauza',
        exercises: spineThoracicExercises.slice(0, 4),
      },
      {
        id: 'sec_spine_th_2',
        title: 'Sekcija 2: Stabilnost trupa & Gornja leđa (13 min)',
        recommendedTime: 'Popodne ili navečer',
        exercises: spineThoracicExercises.slice(4),
      },
    ],
  };

  return [
    strengthAWorkout,
    strengthBWorkout,
    strengthCWorkout,
    strengthDWorkout,
    hipMobilityWorkout,
    spineThoracicWorkout,
  ].map(w => enrichWorkoutWithMetadata(enforceBenchmarkPushupConstraintsOnWorkout(w, scale)));
}

/**
 * Dedicated structured warm-ups for the 6 Phase 3 programs.
 */
export const PHASE3_WORKOUT_WARMUPS: Partial<Record<WorkoutType, WorkoutWarmup>> = {
  strength_a: {
    title: 'Zagrijavanje za Trening A (Donji dio & Stražnji lanac)',
    durationMinLabel: '5 min',
    targetFocus: 'Gležnjevi, desni kuk, gluteus & hip hinge',
    whyNote:
      'Podmaži skočni zglob i kukove, probudi gluteus i pripremi obrazac čučnja i hip-hingea bez zamaranja prije 4 glavne serije.',
    steps: [
      {
        id: 'wu_sa_ankles',
        name: 'Kruženje gležnjevima + 12 Tibialis Raise uz zid',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Budi stopala i prednju potkoljenicu za stabilan oslonac.',
      },
      {
        id: 'wu_sa_bridge',
        name: 'Lagani Glute Bridge (aktivacija bez zamora)',
        durationOrReps: '10 ponavljanja',
        cue: 'Aktiviraj gluteus kako donja leđa ne bi preuzimala teret.',
      },
      {
        id: 'wu_sa_hips',
        name: 'Kruženje kukovima + 6 laganih hip-hinge pretklona',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Provjeri neutralnu kralježnicu i bezbolan kut desnog stopala (~10° van).',
      },
      {
        id: 'wu_sa_squats',
        name: '6 plitkih probnih čučnjeva do kauča',
        durationOrReps: '6 ponavljanja',
        cue: 'Samo zagrijavanje zglobova prije radnih serija.',
      },
    ],
  },
  strength_b: {
    title: 'Zagrijavanje za Trening B (Gornji dio & Balans leđa)',
    durationMinLabel: '5 min',
    targetFocus: 'Zapešća, ramena, lopatice & torakalna ekstenzija',
    whyNote:
      'Aktiviraj lopatice i stražnje rame prije veslanja i pripremi zapešća za duboke sklekove na ručkama i Pike potisak.',
    steps: [
      {
        id: 'wu_sb_wrists',
        name: 'Kruženje zapešćima + kruženje ramenima unazad',
        durationOrReps: '40 sekundi',
        durationSeconds: 40,
        cue: 'Priprema zglobove za neutralan hvat na ručkama i traci.',
      },
      {
        id: 'wu_sb_band',
        name: 'Lagani Band Pull-Apart otvorenom trakom',
        durationOrReps: '10 sporih ponavljanja',
        cue: 'Probudi romboide i srednji trapez bez zamora.',
      },
      {
        id: 'wu_sb_push',
        name: '5 laganih sklekova s povišenja (kauč) + 6 Cat-Cow',
        durationOrReps: '60 sekundi',
        durationSeconds: 60,
        cue: 'Podmazuje prsa, laktove i torakalnu kralježnicu.',
      },
    ],
  },
  strength_c: {
    title: 'Zagrijavanje za Trening C (Cijelo tijelo & Pokret)',
    durationMinLabel: '5 min',
    targetFocus: 'Kralježnica, kukovi, zapešća & puls',
    whyNote:
      'Trening C spaja noge, povlačenje, potisak i Animal Flow — kratko otvori cijeli lanac prije prve serije.',
    steps: [
      {
        id: 'wu_sc_catcow',
        name: 'Mačka-Krava + zagrijavanje zapešća na sve četiri',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Priprema kralježnicu i dlanove za Crab Reach i ručke.',
      },
      {
        id: 'wu_sc_hips',
        name: 'Kruženje kukovima + 6 laganih iskoraka bez opterećenja',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Provjeri stabilnost koljena i ugodan kut desnog kuka.',
      },
      {
        id: 'wu_sc_scap',
        name: 'Stojeće W-T stiskanje lopatica + 30s laganog koračanja',
        durationOrReps: '60 sekundi',
        durationSeconds: 60,
        cue: 'Blago podiže temperaturu i aktivira gornja leđa.',
      },
    ],
  },
  strength_d: {
    title: 'Zagrijavanje za Trening D (Opcionalna specijalizacija)',
    durationMinLabel: '3–4 min',
    targetFocus: 'Lopatice, laktovi, gležnjevi & kukovi',
    whyNote:
      'Kratka cirkulacija i priprema zglobova za dodatni rad na povlačenju, rukama, soleusu i kontroli pokreta.',
    steps: [
      {
        id: 'wu_sd_scap',
        name: 'Kruženje ramenima + 10 laganih razvlačenja trake',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Budi stražnje rame i lopatice bez napora.',
      },
      {
        id: 'wu_sd_lower',
        name: 'Kruženje gležnjevima + 8 laganih podizanja na prste',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Priprema stopala, Ahilovu tetivu i koljena.',
      },
    ],
  },
  hip_mobility: {
    title: 'Uvodno opuštanje za Hip Mobility & Resilience',
    durationMinLabel: '2 min',
    targetFocus: 'Disanje, zdjelica & skočni zglob',
    whyNote:
      'Kratko smiri tonus oko kukova prije aktivnih rotacija kako bi opseg bio gladak i potpuno bezbolan.',
    steps: [
      {
        id: 'wu_hip_pelvis',
        name: 'Nježni nagibi zdjelice ležeći + 5 sporih izdaha',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Opušta donja leđa i priprema zdjelicu za kontroliran rad.',
      },
      {
        id: 'wu_hip_ankles',
        name: 'Kruženje gležnjevima i lagano ljuljanje koljena',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Blago zagrijava zglobove kuka i stopala.',
      },
    ],
  },
  spine_thoracic: {
    title: 'Uvodno disanje za Spine & Thoracic Resilience',
    durationMinLabel: '2 min',
    targetFocus: 'Rebra, dijafragma & vratna/torakalna kralježnica',
    whyNote:
      'Mirno disanje u rebra smanjuje jutarnju ukočenost prije segmentne fleksije i torakalnih rotacija.',
    steps: [
      {
        id: 'wu_sp_breath',
        name: 'Duboko disanje u bočna rebra ležeći na leđima',
        durationOrReps: '6 sporih udaha/izdaha',
        cue: 'Osjeti širenje rebara u stranu bez dizanja ramena prema ušima.',
      },
      {
        id: 'wu_sp_neck',
        name: 'Nježno kruženje ramenima i opušteno spuštanje brade',
        durationOrReps: '40 sekundi',
        durationSeconds: 40,
        cue: 'Bez naglih pokreta — priprema gornju kralježnicu za Cat-Cow i Open Book.',
      },
    ],
  },
};
