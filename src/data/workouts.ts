import {
  BenchmarkResult,
  DailyWorkout,
  EquipmentId,
  ExerciseItem,
  MuscleGroupKey,
  TataWorkoutMode,
  WorkoutType,
  WorkoutWarmup,
} from '../types/workout';
import { computeBenchmarkScaling } from '../utils/benchmarkProgression';
import {
  DEFAULT_USER_EQUIPMENT,
  enrichExerciseWithMetadata,
  enrichWorkoutWithMetadata,
  isExerciseCompatibleWithEquipment,
} from './exerciseCatalog';
import { buildPhase3Workouts, PHASE3_WORKOUT_WARMUPS } from './phase3Programs';

/**
 * Spine & Hip Resilience protokol (individualizirani program stabilnosti, mobilnosti i snage)
 * Prilagođeno: ankilozantni spondilitis / spondiloartritis, ograničenje unutarnje rotacije desnog kuka, osjetljiva stopala.
 */
export const SPINE_HIP_RESILIENCE_EXERCISES: ExerciseItem[] = [
  // 1. Stabilnost trupa (Neutralna kralježnica)
  {
    id: 'back_dead_bug',
    name: 'Dead Bug s pritiskom donjeg dijela leđa',
    croatianName: 'Mrtvi kukac (stabilnost trupa uz zalijepljena leđa)',
    sets: 2,
    reps: '10 po strani (20 ukupno)',
    targetCount: 20,
    tempo: 'Polagano, 1s zadrške pri ekstenziji',
    restSeconds: 45,
    description: 'Lezi na leđa, koljena i kukovi savijeni pod 90°, ruke prema stropu. Zalijepi lumbalni dio leđa za pod. Polagano spuštaj suprotnu ruku i nogu prema podu bez odvajanja donjih leđa od podloge. Vrati se i zamijeni strane.',
    backFriendlyTip: 'Zlatni standard za stabilnost sakroilijakalnih (SI) zglobova i dubokog trupa bez aksijalnog smicanja ili uvijanja.',
    targetMuscles: ['Transversus abdominis', 'Duboki stabilizatori trupa', 'Zdjelica']
  },
  // 2. Kontralateralna stabilnost & Ekstenzija kuka
  {
    id: 'back_bird_dog',
    name: 'Bird Dog s ravnom linijom trupa',
    croatianName: 'Ptica-pas (kontralateralna stabilizacija kralježnice)',
    sets: 2,
    reps: '8 po strani (16 ukupno)',
    targetCount: 16,
    tempo: '2s zadrška na vrhu, bez propadanja kukova',
    restSeconds: 45,
    description: 'Na sve četiri: dlanovi ispod ramena, koljena ispod kukova. Ispruži istovremeno suprotnu ruku i nogu u vodoravni položaj. Zamišljaj da petom guraš stražnji zid, a prstima ruke prednji. Ne dopusti zdjelici da se rotira.',
    backFriendlyTip: 'Gradi mišićnu izdržljivost erektora kralježnice i gluteusa bez hiperekstenzije koja može iritirati fasetne zglobove kod spondiloartritisa.',
    targetMuscles: ['Erektori kralježnice', 'Gluteus', 'Stražnje rame']
  },
  // 3. Ekstenzija kuka (Aktivacija gluteusa i zadnje lože)
  {
    id: 'back_glute_bridge',
    name: 'Glute Bridge s 2s izometrijom na vrhu',
    croatianName: 'Most za gluteus i zadnju ložu s pauzom',
    sets: 3,
    reps: '15 ponavljanja',
    targetCount: 15,
    tempo: '2s stisak gluteusa na vrhu',
    restSeconds: 45,
    description: 'Lezi na leđa, stopala ravno na podu u širini kukova (za jaču aktivaciju zadnje lože pomakni pete pola koraka dalje). Podiži zdjelicu gurajući kroz pete dok trup i bedra ne formiraju ravnu liniju. Stisni gluteuse na vrhu na 2 sekunde bez pretjeranog izvijanja slabinskog dijela.',
    backFriendlyTip: 'Glutealna amnezija prebacuje stres na donja leđa. Ovaj most budi gluteus i zadnju ložu te rasterećuje sakrum bez pritiska na kralješke.',
    targetMuscles: ['Gluteus maximus', 'Zadnja loža', 'Zdjelica']
  },
  // 4. Bočna stabilnost (Puni Bočni Plank na podlaktici)
  {
    id: 'back_side_plank_knees',
    name: 'Bočni plank (Puni Side Plank na podlaktici)',
    croatianName: 'Bočni plank (stabilnost QL mišića i bočnog trupa)',
    sets: 2,
    reps: '30-35 sekundi po strani',
    targetCount: 35,
    isTimed: true,
    durationSeconds: 35,
    tempo: 'Kontinuirana stabilna izometrija',
    restSeconds: 60,
    description: 'Lezi na bok s potpuno ispruženim nogama (stopala jedno na drugom ili jedno ispred drugog radi ravnoteže) i laktom točno ispod ramena. Podigni kukove tako da tijelo od glave do gležnjeva tvori potpuno ravnu liniju. Drži prsa otvorena, gluteuse stisnute i kukove visoko bez propadanja.',
    backFriendlyTip: 'Puni bočni plank snažno jača quadratus lumborum (QL), kose trbušne mišiće i gluteus medius te stabilizira zdjelicu i kralježnicu bez kompresije na diskove. (Ako ikad zatreba lakša varijanta, uvijek možeš saviti donje koljeno.)',
    targetMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići', 'Gluteus medius']
  },
  // 5. Dozirana torakalna mobilnost (Open Book rotacija)
  {
    id: 'back_thoracic_open_book',
    name: 'Thoracic Open Book (Otvaranje prsnog koša ležeći na boku)',
    croatianName: 'Open Book: Torakalna rotacija za rasterećenje spondilitisa',
    sets: 2,
    reps: '8 po strani',
    targetCount: 8,
    tempo: 'Lagano, povezano s izdisajem',
    restSeconds: 40,
    description: 'Lezi na bok s koljenima savijenim pod 90° (stavi jastuk između koljena da stabiliziraš zdjelicu). Ruke su ispružene ispred tebe. Polako otvaraj gornju ruku i prsni koš prema stropu i suprotnoj strani, prateći ruku pogledom. Koljena ostaju zalijepljena.',
    backFriendlyTip: 'Mobilizira rebra i torakalnu kralježnicu gdje spondiloartritis stvara jutarnju ukočenost, a lumbalni dio ostaje miran.',
    targetMuscles: ['Torakalna kralježnica', 'Prsni mišići', 'Gornja leđa']
  },
  // 6. Segmentna snaga i mobilnost kralježnice (Jefferson Curl)
  {
    id: 'back_jefferson_curl',
    name: 'Jefferson Curl (Segmentna fleksija kralježnice)',
    croatianName: 'Jefferson Curl: kralježak po kralježak za leđa i zadnju ložu',
    sets: 3,
    reps: '6-8 ultra-sporih ponavljanja',
    targetCount: 8,
    tempo: '4s spuštanje, 2s opušten vis, 4s vraćanje',
    restSeconds: 45,
    description: 'Stani uspravno sa stopalima u širini kukova (bez utega ili s vrlo laganim teretom od 1-3 kg / bocom vode; kasnije po želji s niske stepenice). Povuci bradu na prsa i polako se spuštaj KRALJEŽAK PO KRALJEŽAK — prvo vrat, zatim gornja, srednja pa donja leđa, dok ruke opušteno vise prema podu uz gotovo ispružena koljena (mikro-savijena bez zaključavanja). Zadrži 2 sekunde u donjoj točki uz duboki izdah, a zatim se obrnutim redom (zdjelica → donja → srednja → gornja leđa → glava) polagano odmotavaj u uspravan stav.',
    backFriendlyTip: 'U remisiji (bez akutne upale i boli) Jefferson Curl iznimno jača erektore kralježnice, vezivno tkivo duž cijelog stražnjeg lanca i segmentnu pokretljivost kralježaka. Ključ: nula trzaja, minimalan ili nikakav teret i polagani ritam. Ako osjetiš oštru bol ili akutnu ukočenost, smanji opseg pokreta ili klikni Zamijeni.',
    targetMuscles: ['Cijela kralježnica', 'Erektori kralježnice', 'Zadnja loža', 'Gornja leđa']
  },
  // 7. Bočna fleksija kralježnice & QL snaga (Side Bend s vlastitom težinom / yoga blokom)
  {
    id: 'back_side_bend',
    name: 'Kontrolirani Side Bend (Bočni otklon kralježnice i QL)',
    croatianName: 'Side Bend: Kontrolirani bočni otklon za QL i mobilnost struka',
    sets: 2,
    reps: '10-12 po strani',
    targetCount: 12,
    tempo: '3s spuštanje u stranu, 1s pauza, 2s povratak kroz kosi trup',
    restSeconds: 45,
    description: 'Stani uspravno sa stopalima u širini ramena (ili u visokom kleku na yoga strunjači za veću stabilnost zdjelice). Jednu ruku stavi iza glave ili podigni iznad glave s yoga blokom, a drugu klizi polagano niz vanjsku stranu bedra u čisti bočni otklon — BEZ naginjanja naprijed ili rotacije prsa. Aktiviraj suprotnu stranu struka (QL i kose trbušne mišiće) i kontrolirano se vrati u uspravan stav.',
    backFriendlyTip: 'Bočni otklon u remisiji hrani bočne strukture diskova, skida jutarnju bočnu ukočenost prsnog koša i jača quadratus lumborum (QL) bez ikakvih utega. Kreći se strogo u bočnoj ravnini i stani na ugodnom, bezbolnom opsegu.',
    targetMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići', 'Torakalna kralježnica', 'Bočni trup']
  },
  // 8. Srednja/Gornja leđa na podu (Prone Y-W-T Scapular Raises)
  {
    id: 'back_trap_raise',
    name: 'Ležeće Y-W povlačenje lopatica (Prone Y-W Trap Raise)',
    croatianName: 'Y-W povlačenje lopatica za gornja leđa i trapez',
    sets: 3,
    reps: '12-15 ponavljanja',
    targetCount: 15,
    tempo: '2s snažan stisak lopatica na vrhu',
    restSeconds: 50,
    description: 'Lezi na prsa, čelo osloni na smotani ručnik kako bi vrat ostao potpuno ravan. Ispruži ruke u obliku slova Y (palčevi gore), podigni ih par centimetara od poda i zatim povuci laktove uz rebra u obliku slova W snažno stišćući lopatice prema dolje i zajedno.',
    backFriendlyTip: 'Zamjenjuje sprave za povlačenje u teretani! Jača romboide, srednji i donji trapez te drži torakalnu kralježnicu uspravnom bez naprezanja lumbalnog dijela.',
    targetMuscles: ['Srednji i donji trapez', 'Romboidi', 'Stražnje rame', 'Gornja leđa']
  },
  // 9. Snaga prednje potkoljenice i kontrola stopala (Tibialis Raises)
  {
    id: 'back_tibialis_raise',
    name: 'Tibialis raise (Podizanje prstiju uz zid)',
    croatianName: 'Tibialis raise: snaga prednje potkoljenice i kontrola stopala',
    sets: 2,
    reps: '20-25 ponavljanja',
    targetCount: 25,
    tempo: 'Kontrolirano, 1s zadrške na vrhu',
    restSeconds: 45,
    description: 'Nasloni se leđima na zid, stopala postavi 30-40 cm ispred sebe. Držeći koljena ispružena, podigni prednji dio stopala i nožne prste prema potkoljenici. Zadrži 1 sekundu i polako spusti.',
    backFriendlyTip: 'Jača tibialis anterior, poboljšava dorzifleksiju gležnja i kontrolu spuštanja stopala pri hodu (osobito važno kod ranijih problema sa stopalima).',
    targetMuscles: ['Tibialis anterior', 'Skočni zglob', 'Prednja potkoljenica']
  },
  // 10. Prilagođeni split čučanj (Specifična prilagodba za desni kuk)
  {
    id: 'back_adapted_split_squat',
    name: 'Prilagođeni split squat uz oslonac na zid',
    croatianName: 'Prilagođeni split čučanj (slobodna rotacija desnog kuka & oslonac)',
    sets: 2,
    reps: '8-10 po nozi',
    targetCount: 10,
    tempo: '3s kontrolirano spuštanje, stabilan uspon',
    restSeconds: 60,
    description: 'Zauzmi stabilan iskorak s rukom lagano oslonjenom na zid ili naslon stolca. VAŽNO ZA DESNI KUK: stopalo prednje noge postavi u neutralan ili blago vanjski kut (5-10°) i ne forsiraj duboku unutarnju rotaciju. Spuštaj se do ugodne dubine bez kompresije u preponi.',
    backFriendlyTip: 'Prilagođeni kut rasterećuje prednji dio kuka i omogućava jačanje kvadricepsa i gluteusa bez izazivanja impingementa ili upale enteze.',
    targetMuscles: ['Kvadriceps', 'Gluteus', 'Pregibači kuka']
  },
  // 11. Kontrola koljena i donjeg lanca (Niski Reverse Step-up)
  {
    id: 'back_reverse_step_up',
    name: 'Reverse step-up s niskog povišenja (5-10 cm)',
    croatianName: 'Niski reverse step-up s laganim dodirom pete',
    sets: 2,
    reps: '15 po nozi',
    targetCount: 15,
    tempo: 'Sporo spuštanje, lagan dodir',
    restSeconds: 50,
    description: 'Stani na nisku stepenicu, deblju knjigu ili stabilno povišenje od samo 5 do 10 cm. Noga na povišenju nosi rad, a drugu nogu polagano spuštaj dok petom lagano ne dotakne pod. Koljeno radne noge putuje ravno preko drugog prsta stopala.',
    backFriendlyTip: 'Gradi kapacitet kvadricepsa oko patele i kontrolu koljena i stopala uz minimalno zglobno opterećenje.',
    targetMuscles: ['Kvadriceps', 'Koljena', 'Kontrola stopala']
  }
];

export const SPINE_HIP_RESILIENCE_TEMPLATE: DailyWorkout = enrichWorkoutWithMetadata({
  id: 'workout_back_bulletproof_primary',
  dateKey: '',
  title: 'Spine & Hip Resilience (Kralježnica, Gornja Leđa & Kukovi)',
  type: 'back_bulletproof',
  typeLabel: 'Stabilnost & Oporavak',
  tagline: 'Protokol stabilnosti, Jefferson Curla, Side Benda, gornjih leđa i mobilnosti kukova',
  durationMin: 28,
  intensity: 'Lagan',
  level: 1,
  isSplitFriendly: true,
  isMandatoryBackRoutine: true,
  muscleGroups: ['lower_back', 'upper_back', 'core', 'glutes_hams', 'mobility'],
  description: 'Kompletan protokol za otpornu kralježnicu, gornja leđa, kukove i stopala. Spaja duboku stabilizaciju trupa, segmentnu snagu kralježnice (Jefferson Curl), bočni otklon (Side Bend), jačanje međulopatične regije (Y-W) i kontrolu donjeg lanca uz uravnotežen broj serija.',
  dadTip: 'Ovaj protokol vraća snagu i pokretljivost cijeloj kralježnici te ispravlja držanje od nošenja bebe. Možeš ga odraditi u komadu (~28 min) ili podijeliti u dvije sekcije.',
  exercises: SPINE_HIP_RESILIENCE_EXERCISES,
  microExercises: [
    {
      ...SPINE_HIP_RESILIENCE_EXERCISES[5], // Jefferson Curl
      sets: 2,
      reps: '6 ultra-sporih ponavljanja',
      targetCount: 6,
      restSeconds: 45,
    },
    {
      ...SPINE_HIP_RESILIENCE_EXERCISES[6], // Side Bend
      sets: 2,
      reps: '10 po strani',
      targetCount: 10,
      restSeconds: 40,
    },
    {
      ...SPINE_HIP_RESILIENCE_EXERCISES[7], // Y-W Trap Raise
      sets: 2,
      reps: '12 ponavljanja',
      targetCount: 12,
      restSeconds: 45,
    },
  ],
  sections: [
    {
      id: 'sec_spine_1',
      title: 'Sekcija 1: Trup, sakroilijakalna stabilnost & gluteus (11 min)',
      recommendedTime: 'Jutro ili prva pauza uz bebu',
      exercises: SPINE_HIP_RESILIENCE_EXERCISES.slice(0, 4)
    },
    {
      id: 'sec_spine_2',
      title: 'Sekcija 2: Jefferson Curl, Side Bend, gornja leđa & donji lanac (17 min)',
      recommendedTime: 'Popodne ili predvečer',
      exercises: SPINE_HIP_RESILIENCE_EXERCISES.slice(4)
    }
  ]
});

export const RECOVERY_CHOICE_TEMPLATE: DailyWorkout = enrichWorkoutWithMetadata({
  id: 'workout_recovery_choice_adaptive',
  dateKey: '',
  title: 'Izbor Pametnog Oporavka',
  type: 'recovery_choice',
  typeLabel: 'Pametan Oporavak',
  tagline: 'Lagana šetnja ako stopala dopuštaju, 10 min mobilnosti ili miran dan odmora',
  durationMin: 15,
  intensity: 'Lagan',
  level: 1,
  isSplitFriendly: true,
  isMandatoryBackRoutine: false,
  description: 'Nakon dana fokusa na stabilnost ili u danima s manje sna, tijelu je potrebna regeneracija. Izaberi opciju koja najbolje odgovara tvojim stopalima, kukovima i razini energije.',
  dadTip: 'Odmor i regeneracija nisu propušten trening – to je aktivni dio tvoje dugovječnosti kao tate. Nema kazne za odmor!',
  exercises: [
    {
      id: 'rec_stroll',
      name: 'Lagana šetnja s kolicima (15-20 min)',
      croatianName: 'Lagana dekompresijska šetnja na svježem zraku',
      sets: 1,
      reps: '15-20 minuta',
      targetCount: 2000,
      tempo: 'Ugodan, bez žurbe',
      restSeconds: 0,
      description: 'Ako stopala i kukovi ne bole, lagana šetnja na ravnoj podlozi s kolicima potiče cirkulaciju i smanjuje upalnu ukočenost.',
      backFriendlyTip: 'Ako stopala osjećaju zamor, odmah skrati šetnju i prijeđi na podnu mobilnost.',
      targetMuscles: ['Cirkulacija', 'Opće zdravlje']
    },
    {
      id: 'rec_floor_mobility',
      name: '10-minutna podna mobilnost & disanje',
      croatianName: 'Opuštanje zdjelice, mačka-krava i dijafragmalno disanje',
      sets: 1,
      reps: '10 minuta',
      targetCount: 600,
      isTimed: true,
      durationSeconds: 600,
      tempo: 'Miran ritam disanja',
      restSeconds: 0,
      description: 'Ležeći na tepihu: lagana mačka-krava (cat-cow) s malim opsegom, polagano privlačenje koljena prsima i 5 minuta dubokog trbušnog disanja.',
      backFriendlyTip: 'Dijafragmalno disanje smanjuje simpatički tonus živčanog sustava i upalni odgovor tijela.',
      targetMuscles: ['Kralježnica', 'Živčani sustav', 'Zdjelica']
    },
    {
      id: 'rec_rest_day_log',
      name: 'Potpuni mirni odmor uz bebu (+25 XP)',
      croatianName: 'Potpuni pametno evidentirani dan odmora',
      sets: 1,
      reps: 'Dan regeneracije',
      tempo: 'Mirovanje',
      restSeconds: 0,
      description: 'Zabilježi dan odmora. Aplikacija bilježi tvoj kontinuitet i nagrađuje mudru odluku s +25 XP!',
      backFriendlyTip: 'San i odmor su temelj liječenja svake upale i spondiloartritisa.',
      targetMuscles: ['Regeneracija']
    }
  ],
  microExercises: [
    {
      id: 'rec_floor_mobility_micro',
      name: '5-minutno disanje i opuštanje kralježnice',
      croatianName: '5 minuta dekompresije uz disanje na leđima',
      sets: 1,
      reps: '5 minuta',
      targetCount: 300,
      isTimed: true,
      durationSeconds: 300,
      tempo: 'Duboko disanje',
      restSeconds: 0,
      description: 'Lezi na pod s nogama podignutim na kauč (90° u kukovima i koljenima). Zatvori oči i diši u trbuh 5 minuta.',
      backFriendlyTip: 'Potpuno dekomprimira lumbosakralni prijelaz.',
      targetMuscles: ['Kralježnica', 'Živčani sustav']
    }
  ]
});

/**
 * Mjesečni Benchmark Test Izdržljivosti & Snage (aktivira se automatski ~jednom mjesečno na ZELENI dan)
 * Testira uvijek iste 4 objektivne discipline: Noge (Wall Sit), Trup (Plank), Guranje (Max Sklekovi) i Gornja leđa (Prone W-Hold).
 */
export const BENCHMARK_WORKOUT_TEMPLATE: DailyWorkout = enrichWorkoutWithMetadata({
  id: 'monthly_green_benchmark',
  dateKey: '',
  title: 'Mjesečni Benchmark Test Snage & Izdržljivosti',
  type: 'benchmark',
  typeLabel: 'Mjesečni Benchmark',
  tagline: '4 objektivna testa napretka: Wall Sit, Plank, Max Sklekovi & Prone W-Hold (+75 bonus XP)',
  durationMin: 18,
  intensity: 'Visok',
  level: 1,
  isSplitFriendly: false,
  isMandatoryBackRoutine: false,
  description: 'Algoritam je prepoznao da si u Zelenoj zoni (stabilna remisija bez akutne upale) i da je vrijeme za mjesečno mjerenje stvarne forme. Testiraj maksimalne čiste rezultate u 4 discipline bez opreme – idući mjesec loviš vlastite rekorde!',
  dadTip: 'Obavezno odradi 3-4 min zagrijavanja iznad prije mjerenja, odmori pune 2 minute (120s) između svakog testa i upiši samo čista ponavljanja/sekunde.',
  exercises: [
    {
      id: 'bench_wall_sit',
      name: 'Test 1: Wall Sit (Maksimalni čisti izdržaj)',
      croatianName: 'Test 1: Zidni čučanj pod 90° (mjeri sekunde)',
      sets: 1,
      reps: 'Maksimalni čisti izdržaj (s)',
      targetCount: 60,
      isTimed: true,
      durationSeconds: 180,
      tempo: 'Čvrsta izometrija uz zid, koljena 90°',
      restSeconds: 120,
      description: 'Nasloni leđa ravno uz zid, spusti kukove pod 90° (stopala u širini ramena). Uključi štopericu i drži dokle god možeš zadržati kut od 90° bez dizanja kukova ili gubitka kontrole.',
      backFriendlyTip: 'Zid stabilizira trup pa možeš testirati čistu mišićnu izdržljivost nogu do prave granice.',
      targetMuscles: ['Kvadriceps', 'Gluteus']
    },
    {
      id: 'bench_plank',
      name: 'Test 2: Plank na podlakticama (Maksimalni izdržaj)',
      croatianName: 'Test 2: Čisti plank na podlakticama (mjeri sekunde)',
      sets: 1,
      reps: 'Maksimalni čisti izdržaj (s)',
      targetCount: 60,
      isTimed: true,
      durationSeconds: 180,
      tempo: 'Ravna linija, stisnuti trbuh i gluteus',
      restSeconds: 120,
      description: 'Laktovi točno ispod ramena, tijelo zategnuto kao daska. Zaustavi štopericu kad donji dio leđa krene propadati ili više ne možeš držati napetost trupa.',
      backFriendlyTip: 'Objektivno mjeri napredak izdržljivosti dubokog trupa iz mjeseca u mjesec.',
      targetMuscles: ['Transversus abdominis', 'Duboki trup', 'Ramena']
    },
    {
      id: 'bench_max_pushups',
      name: 'Test 3: Maksimalni čisti sklekovi (u jednoj seriji)',
      croatianName: 'Test 3: Sklekovi do tehničkog otkaza u 1 seriji (mjeri ponavljanja)',
      sets: 1,
      reps: 'AMRAP u 1 seriji (čista ponavljanja)',
      targetCount: 20,
      tempo: 'Kontrolirano spuštanje, puni potisak gore',
      restSeconds: 120,
      description: 'Izvedi što više čistih sklekova u JEDNOJ neprekinutoj seriji (prsa blizu poda, laktovi pod ~45° uz tijelo, bez propadanja kukova). Stani kad forma više nije čista i zapiši točan broj.',
      backFriendlyTip: 'Drži gluteus i trbuh stisnutima kao u planku da donja leđa ostanu zaključana i neutralna.',
      targetMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps', 'Trup']
    },
    {
      id: 'bench_upper_back_hold',
      name: 'Test 4: Prone W-Hold (Maksimalni izdržaj gornjih leđa)',
      croatianName: 'Test 4: Izdržaj lopatica u slovu W na podu (mjeri sekunde)',
      sets: 1,
      reps: 'Maksimalni čisti izdržaj (s)',
      targetCount: 45,
      isTimed: true,
      durationSeconds: 120,
      tempo: 'Snažan izometrijski stisak lopatica, čelo na ručniku',
      restSeconds: 0,
      description: 'Lezi na prsa, čelo osloni na smotani ručnik (vrat neutralan). Podigni podlaktice od poda u poziciju slova W (laktovi povučeni prema rebrima, palčevi prema stropu) i snažno stisni lopatice zajedno. Mjeri koliko sekundi držiš bez spuštanja laktova.',
      backFriendlyTip: 'Čisto testira izdržljivost romboida, srednjeg/donjeg trapeza i stražnjeg ramena bez opterećenja lumbalnih diskova.',
      targetMuscles: ['Romboidi', 'Srednji i donji trapez', 'Stražnje rame']
    }
  ]
});

/**
 * Dinamička baza treninga s Benchmark skaliranjem (vidljiva progresija iz mjeseca u mjesec),
 * čistim podjelama mišićnih skupina (bez opreme: samo strunjača, yoga blokovi, ručke za sklekove, ručnik, zid i kauč).
 */
export function getWorkoutDatabase(progression: {
  calisthenicsLevel: number;
  runningDistanceKm: number;
  cardioEngineLevel: number;
  challengePushups: number;
  walkingStepsTarget: number;
  coreChallengeReps: number;
  squatsChallengeReps?: number;
  shadowBoxingLevel: number;
  bjjFlowLevel: number;
  animalFlowLevel: number;
  benchmarkHistory?: BenchmarkResult[];
}): DailyWorkout[] {
  const scale = computeBenchmarkScaling({
    calisthenicsLevel: progression.calisthenicsLevel,
    benchmarkHistory: progression.benchmarkHistory,
    animalFlowLevel: progression.animalFlowLevel,
    shadowBoxingLevel: progression.shadowBoxingLevel,
  });

  const pLevel = progression.calisthenicsLevel || 2;
  const pushupChallengeCount = Math.max(
    progression.challengePushups || 100,
    Math.min(180, Math.round((scale.effectiveMaxPushups * 5) / 10) * 10)
  );
  const stepsTarget = progression.walkingStepsTarget || 10000;
  const coreReps = progression.coreChallengeReps || 100;
  const sbLevel = progression.shadowBoxingLevel || 1;
  const afLevel = progression.animalFlowLevel || 1;
  const cardioLvl = progression.cardioEngineLevel || 1;

  // PAMETNO PRESKAKANJE STEPENICA (Cross-Discipline Jump):
  const runDistCalculated = Math.max(progression.runningDistanceKm || 1.0, 1.0 + (cardioLvl - 1) * 0.3);

  const benchTag = scale.hasBenchmark ? `Benchmark (${scale.latestBenchmarkDate})` : `Nivo ${pLevel}`;

  // Skalirani Spine & Hip protokol (Side Bend uključen umjesto Wall Angels)
  const scaledSpineExercises: ExerciseItem[] = SPINE_HIP_RESILIENCE_EXERCISES.map(ex => {
    if (ex.id === 'back_dead_bug') {
      const total = scale.deadBugPerSide * 2;
      return {
        ...ex,
        reps: `${scale.deadBugPerSide} po strani (${total} ukupno)`,
        targetCount: total,
        progressionNote: `${benchTag} · Trup R${scale.coreTier}/3`,
      };
    }
    if (ex.id === 'back_glute_bridge') {
      return {
        ...ex,
        reps: `${scale.gluteBridgeReps} ponavljanja`,
        targetCount: scale.gluteBridgeReps,
        progressionNote: `${benchTag} · Donji lanac R${scale.legsTier}/3`,
      };
    }
    if (ex.id === 'back_side_plank_knees') {
      return {
        ...ex,
        reps: `${scale.sidePlankWorkSec} sekundi po strani`,
        targetCount: scale.sidePlankWorkSec,
        durationSeconds: scale.sidePlankWorkSec,
        progressionNote: `~75% Plank testa (${scale.effectivePlankSec}s)`,
      };
    }
    if (ex.id === 'back_trap_raise') {
      return {
        ...ex,
        reps: `${scale.pullWorkingReps} ponavljanja`,
        targetCount: scale.pullWorkingReps,
        progressionNote: `${benchTag} · W-Hold ${scale.effectiveUpperBackSec}s`,
      };
    }
    if (ex.id === 'back_adapted_split_squat') {
      return {
        ...ex,
        reps: `${scale.splitSquatReps} po nozi`,
        targetCount: scale.splitSquatReps,
        progressionNote: `${benchTag} · Wall Sit ${scale.effectiveWallSitSec}s`,
      };
    }
    return ex;
  });

  const scaledSpineHipTemplate: DailyWorkout = {
    ...SPINE_HIP_RESILIENCE_TEMPLATE,
    level: pLevel,
    progressionSummary: scale.summaryTagline,
    muscleGroups: ['lower_back', 'upper_back', 'core', 'glutes_hams', 'mobility'],
    exercises: scaledSpineExercises,
    sections: [
      {
        id: 'sec_spine_1',
        title: 'Sekcija 1: Trup, sakroilijakalna stabilnost & gluteus (11 min)',
        recommendedTime: 'Jutro ili prva pauza uz bebu',
        exercises: scaledSpineExercises.slice(0, 4),
      },
      {
        id: 'sec_spine_2',
        title: 'Sekcija 2: Jefferson Curl, Side Bend, gornja leđa & donji lanac (17 min)',
        recommendedTime: 'Popodne ili predvečer',
        exercises: scaledSpineExercises.slice(4),
      },
    ],
  };

  // --- NOVI TRENING 1: GORNJI DIO TIJELA (PRSA, RAMENA, BICEPS & TRICEPS — BEZ NOGU!) ---
  const upperBodyExercises: ExerciseItem[] = [
    {
      id: 'upper_deep_pushups_handles',
      name: scale.pushVariationName,
      croatianName: `Duboki sklekovi na ručkama (${scale.pushWorkingReps} ponavljanja)`,
      sets: 3,
      reps: `${scale.pushWorkingReps} ponavljanja`,
      targetCount: scale.pushWorkingReps,
      tempo: scale.pushTempo,
      restSeconds: 60,
      description: `${scale.pushVariationTip} Postavi ručke za sklekove u širini ramena na yoga strunjaču. Spuštaj prsa duboko između ručki uz laktove pod ~45° i snažno potisni gore bez propadanja kukova.`,
      backFriendlyTip: 'Ručke drže zapešća neutralnima, a čvrst gluteus i trbuh čuvaju lumbalnu kralježnicu bez opterećenja nogu.',
      targetMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps'],
      progressionNote: `Skalirano ~55% od max ${scale.effectiveMaxPushups} sklekova (Razina ${scale.pushTier}/4)`,
    },
    {
      id: 'upper_towel_biceps_curl',
      name: 'Biceps Pregib Ručnikom (otpor vlastitom nogom u sjedu)',
      croatianName: `Biceps pregib ručnikom uz otpor noge (${scale.towelCurlReps} po ruci / 3 serije)`,
      sets: 3,
      reps: `${scale.towelCurlReps} sporih ponavljanja`,
      targetCount: scale.towelCurlReps,
      tempo: '2s podizanje protiv otpora, 2s izometrija na vrhu, 3s spuštanje',
      restSeconds: 50,
      description: 'Sjedi uspravno na rub kauča ili na yoga strunjaču (leđa ravna). Provuci čvrst ručnik ispod bedra ili stopala podignute noge. Uhvati krajeve ručnika podhvatom (dlanovi gore), zalijepi laktove uz rebra i povlači ručnik prema ramenima dok nogom svjesno pružaš snažan protuotpor — radi kao pravi uteg koji sam doziraš!',
      backFriendlyTip: 'Sjedeći položaj potpuno rasterećuje donja leđa, kukove i stopala, a biceps i podlaktice dobivaju jak mehanički stimulus bez ijedne bučice.',
      targetMuscles: ['Biceps', 'Podlaktice', 'Stisak'],
      progressionNote: `${benchTag} · ${scale.pullVariationLabel}`,
    },
    {
      id: 'upper_pike_shoulder_pushup',
      name: 'Pike Push-up s Yoga Blokovima (Potisak za ramena)',
      croatianName: `Pike sklek za ramena (${Math.max(6, Math.round(scale.pushWorkingReps * 0.65))} ponavljanja)`,
      sets: 3,
      reps: `${Math.max(6, Math.round(scale.pushWorkingReps * 0.65))} ponavljanja`,
      targetCount: Math.max(6, Math.round(scale.pushWorkingReps * 0.65)),
      tempo: '3s spuštanje tjemena prema yoga bloku, 1s potisak',
      restSeconds: 60,
      description: 'Postavi yoga blok kao oznaku dubine na strunjaču. Iz visokog planka podigni kukove u oblik obrnutog slova V (koljena mogu biti blago savijena radi zadnje lože), ruke na podu ili ručkama. Kontrolirano spuštaj vrh glave ispred linije dlanova prema bloku pa snažno izguraj natrag gore.',
      backFriendlyTip: 'Odlična zamjena za potisak utegom iznad glave bez kompresije kralježnice! Ako osjetiš zatezanje zadnje lože, slobodno jače savij koljena.',
      targetMuscles: ['Ramena (deltoidi)', 'Gornja prsa', 'Triceps', 'Serratus anterior'],
      progressionNote: `Skalirano prema Razini guranja ${scale.pushTier}/4`,
    },
    {
      id: 'upper_triceps_dips_couch',
      name: 'Triceps Propadanja na kauču ili Uski sklekovi na ručkama',
      croatianName: `Triceps propadanja na rubu kauča (${scale.tricepsReps} ponavljanja)`,
      sets: 3,
      reps: `${scale.tricepsReps} ponavljanja`,
      targetCount: scale.tricepsReps,
      tempo: '2s spuštanje, 1s snažno ispružanje laktova',
      restSeconds: 50,
      description: 'Osloni dlanove na čvrsti rub kauča/stolca, prsa ponosno otvorena, ramena povučena dolje i natrag (ne prema ušima!). Spuštaj kukove uz rub kauča dok laktovi ne dođu do 90° (NE dublje da čuvaš prednje rame) pa snažno ispruži ruke. Za težu varijantu izvedi uske sklekove na ručkama uz tijelo.',
      backFriendlyTip: 'Kralježnica je potpuno ravna i rasterećena, a triceps dobiva izolirani rad bez naprezanja nogu ili kuka.',
      targetMuscles: ['Triceps', 'Prednje rame', 'Prsa'],
      progressionNote: `Skalirano od Benchmark sklekova (${scale.effectiveMaxPushups})`,
    },
    {
      id: 'upper_towel_pull_balance',
      name: 'Sjedeće veslanje ručnikom + stisak lopatica (Antagonist Pull)',
      croatianName: `Veslanje ručnikom za balans ramena i gornjih leđa (${scale.pullHoldSec}s)`,
      sets: 3,
      reps: `${scale.pullHoldSec} sekundi izdržaja`,
      targetCount: scale.pullHoldSec,
      isTimed: true,
      durationSeconds: scale.pullHoldSec,
      tempo: 'Kontinuirana maksimalna kontrakcija lopatica',
      restSeconds: 50,
      description: 'Sjedi na yoga strunjaču ispruženih ili blago savijenih koljena, prebaci ručnik preko stopala i povuci laktove snažno natrag uz rebra. Drži čvrstu tenziju kao da pokušavaš razvući ručnik i spojiti lopatice.',
      backFriendlyTip: 'Obavezna protuteža potiscima (prsa/ramena/triceps) koja otvara prsa, čuva rameni zglob i jača biceps i gornja leđa.',
      targetMuscles: ['Gornja leđa', 'Romboidi', 'Biceps', 'Stražnje rame'],
      progressionNote: `~75% W-Hold testa (${scale.effectiveUpperBackSec}s)`,
    },
  ];

  // --- NOVI TRENING 2: PIRAMIDA SNAGE — GORNJI DIO & RUKE (BEZ NOGU, SKALIRANA IZ BENCHMARKA!) ---
  const pyrLabel = scale.pyramidSequenceLabel;
  const pyrTotal = scale.pyramidTotalReps;
  const pyrSets = scale.pyramidSetsCount;
  const pyrPeak = scale.pyramidPeak;

  const pyramidExercises: ExerciseItem[] = [
    {
      id: 'pyramid_pushups',
      name: `Piramida dubokih sklekova na ručkama (${pyrLabel})`,
      croatianName: `Piramida sklekova na ručkama (vrh ${pyrPeak} · ${pyrTotal} ukupno)`,
      sets: pyrSets,
      reps: `${pyrLabel} (${pyrTotal} ukupno)`,
      targetCount: pyrTotal,
      isTotalDailyTarget: true,
      tempo: scale.pushTempo,
      restSeconds: 40,
      description: `Koristi obje ručke za dublje sklekove na strunjači. Odradi 1 ponavljanje, kratki predah (10-15s), pa 2, 3... sve do vrha ${pyrPeak}, pa natrag dolje do 1 (ukupno ${pyrTotal} čistih sklekova).`,
      backFriendlyTip: 'Ručke štite zapešća i omogućuju pun opseg za prsa bez opterećenja nogu i kuka. Stisni trbuh kao u planku.',
      targetMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps'],
      progressionNote: `Benchmark vrh 1-${pyrPeak}-1 (${scale.effectiveMaxPushups} max sklekova)`,
    },
    {
      id: 'pyramid_upper_back_wt',
      name: `Piramida W-T povlačenja lopatica na prsima (${pyrLabel})`,
      croatianName: `Piramida W-T povlačenja za gornja leđa (vrh ${pyrPeak} · ${pyrTotal} ukupno)`,
      sets: pyrSets,
      reps: `${pyrLabel} s 2s stiskom (${pyrTotal} ukupno)`,
      targetCount: pyrTotal,
      isTotalDailyTarget: true,
      tempo: '2s snažan stisak lopatica na svakom ponavljanju',
      restSeconds: 35,
      description: `Lezi na prsa na yoga strunjaču, čelo na smotanom ručniku. Odvoji ruke od poda i povlači laktove u slovo W pa T uz snažan stisak lopatica. Penji se 1 do ${pyrPeak} i spusti natrag do 1.`,
      backFriendlyTip: 'Izravna protuteža sklekovima za zdrava ramena i snažna gornja leđa uz nula stresa na lumbalne diskove.',
      targetMuscles: ['Romboidi', 'Srednji i donji trapez', 'Stražnje rame', 'Gornja leđa'],
      progressionNote: `Usklađeno s piramidom (vrh ${pyrPeak}) · W-Hold ${scale.effectiveUpperBackSec}s`,
    },
    {
      id: 'pyramid_triceps_dips',
      name: `Piramida Triceps propadanja / uskih sklekova (${pyrLabel})`,
      croatianName: `Piramida za triceps na rubu kauča (vrh ${pyrPeak} · ${pyrTotal} ukupno)`,
      sets: pyrSets,
      reps: `${pyrLabel} (${pyrTotal} ukupno)`,
      targetCount: pyrTotal,
      isTotalDailyTarget: true,
      tempo: 'Kontrolirano spuštanje do 90°, čist potisak',
      restSeconds: 40,
      description: `Na čvrstom rubu kauča (ili uski sklekovi na ručkama s laktovima uz rebra) penji se od 1 do ${pyrPeak} i natrag do 1. Kratke pauze od 10-20s daju odličan mišićni pump u tricepsu!`,
      backFriendlyTip: 'Drži ramena spuštenima i prsa otvorenima; donji dio tijela i noge potpuno odmaraju.',
      targetMuscles: ['Triceps', 'Prednje rame', 'Prsa'],
      progressionNote: `Vrh piramide 1-${pyrPeak}-1`,
    },
    {
      id: 'pyramid_towel_biceps',
      name: `Piramida Biceps pregiba ručnikom u sjedu (${pyrLabel})`,
      croatianName: `Piramida za biceps ručnikom protiv otpora noge (vrh ${pyrPeak} · ${pyrTotal} ukupno)`,
      sets: pyrSets,
      reps: `${pyrLabel} (${pyrTotal} ukupno)`,
      targetCount: pyrTotal,
      isTotalDailyTarget: true,
      tempo: '2s svjesni otpor nogom, 1s vršni stisak bicepsa',
      restSeconds: 35,
      description: `Sjedi uspravno na rub kauča ili strunjaču, provuci ručnik ispod stopala/bedra jedne noge i izvodi biceps pregib protiv snažnog otpora noge. Mijenjaj nogu između ljestvica dok se penješ 1 do ${pyrPeak} i natrag.`,
      backFriendlyTip: 'Čista izolacija bicepsa i podlaktica u sjedu — nula opterećenja za kralježnicu, kukove ili stopala.',
      targetMuscles: ['Biceps', 'Podlaktice', 'Stisak'],
      progressionNote: `Vrh piramide 1-${pyrPeak}-1`,
    },
  ];

  // --- NOVI TRENING 3: TABATA 16 MIN (ZGLOB-FRIENDLY KARDIO & TRUP BEZ SKAKANJA) ---
  const tabataExercises: ExerciseItem[] = [
    {
      id: 'tabata_fast_punches',
      name: 'Tabata Blok 1: Brzi Shadow Udarci u zraku (4x 20s / 10s)',
      croatianName: 'Blok 1: Brzi direktni udarci u zraku (4 runde · 20s rad / 10s odmor)',
      sets: 4,
      reps: '20s rad / 10s odmor',
      targetCount: 20,
      isTimed: true,
      durationSeconds: 20,
      tempo: 'Brz, opušten ritam ramena',
      restSeconds: 10,
      description: 'U čvrstom borilačkom stavu izbacuj brze, oštre direktne udarce (Jab-Cross) 20 sekundi bez prestanka, pa 10 sekundi duboko udahni na nos. Ponovi 4 puta (2 minute blok).',
      backFriendlyTip: 'Visok puls uz nula skakanja i nula udaraca na stopala, koljena ili donja leđa.',
      targetMuscles: ['Kardio', 'Ramena', 'Gornja leđa', 'Kosi trbušni mišići'],
      progressionNote: `Kardio motor Nivo ${cardioLvl}`,
    },
    {
      id: 'tabata_tempo_squat_reach',
      name: 'Tabata Blok 2: Brzi Polučučanj + Doseg rukama (4x 20s / 10s)',
      croatianName: 'Blok 2: Ritmični polučučanj s dosegom bez skoka (4 runde · 20s / 10s)',
      sets: 4,
      reps: '20s rad / 10s odmor',
      targetCount: 20,
      isTimed: true,
      durationSeconds: 20,
      tempo: 'Živahan tempo bez skoka, stopala blago vani',
      restSeconds: 10,
      description: 'Stopala u širini ramena (desno stopalo blago vani ~10° radi kuka). Spuštaj se u polučučanj i pri ustajanju energično podigni ruke iznad glave na 20 sekundi, pa 10 sekundi odmori.',
      backFriendlyTip: 'Radi u bezbolnom opsegu bez odvajanja peta; podiže puls bez ikakvog šoka na zglobove.',
      targetMuscles: ['Kvadriceps', 'Gluteus', 'Kardio', 'Ramena'],
      progressionNote: `Donji lanac R${scale.legsTier}/3`,
    },
    {
      id: 'tabata_mountain_climber_slow',
      name: 'Tabata Blok 3: Kontrolirani Planinar na rubu kauča (4x 20s / 10s)',
      croatianName: 'Blok 3: Planinar s dlanovima na kauču/ručkama (4 runde · 20s / 10s)',
      sets: 4,
      reps: '20s rad / 10s odmor',
      targetCount: 20,
      isTimed: true,
      durationSeconds: 20,
      tempo: 'Brza, ali čista izmjena koljena bez skakanja kukovima',
      restSeconds: 10,
      description: 'Dlanovi na stabilnom rubu kauča ili na ručkama za sklekove u visokom planku. Naizmjenično privlači koljena prema prsima u živahnom ritmu držeći donja leđa potpuno ravna.',
      backFriendlyTip: 'Povišenje na kauču čuva prednji dio desnog kuka i drži lumbalnu kralježnicu zaključanom u neutrali.',
      targetMuscles: ['Duboki trup', 'Ramena', 'Kardio', 'Pregibači kuka'],
      progressionNote: `Trup R${scale.coreTier}/3 (${scale.effectivePlankSec}s Plank)`,
    },
    {
      id: 'tabata_yoga_block_hollow',
      name: 'Tabata Blok 4: Stisak Yoga Bloka u Hollow/Dead-Bug položaju (4x 20s / 10s)',
      croatianName: 'Blok 4: Izometrijski stisak yoga bloka na leđima (4 runde · 20s / 10s)',
      sets: 4,
      reps: '20s rad / 10s odmor',
      targetCount: 20,
      isTimed: true,
      durationSeconds: 20,
      tempo: 'Maksimalni pritisak dlanova i koljena u yoga blok',
      restSeconds: 10,
      description: 'Lezi na strunjaču, podigni koljena na 90° i stavi yoga blok između dlanova i bedara. Snažno pritisni dlanove u blok, a koljenima guraj natrag uz zalijepljena donja leđa punih 20 sekundi!',
      backFriendlyTip: 'Ogromna aktivacija dubokog trupa uz 100% zaštićenu kralježnicu i opušten vrat.',
      targetMuscles: ['Transversus abdominis', 'Duboki trup', 'Prsa'],
      progressionNote: `Trup R${scale.coreTier}/3`,
    },
  ];

  // --- NOVI TRENING 4: DONJI LANAC & GLUTEUS (SNAGA NOGU BEZ UTEGA, SKALIRANA IZ BENCHMARKA) ---
  const lowerBodyExercises: ExerciseItem[] = [
    {
      id: 'legs_tempo_box_squat',
      name: 'Tempo Box Čučanj na rub kauča (3-1-1)',
      croatianName: `Tempo čučanj do dodira kauča (${scale.squatWorkingReps} ponavljanja)`,
      sets: 3,
      reps: `${scale.squatWorkingReps} ponavljanja`,
      targetCount: scale.squatWorkingReps,
      tempo: '3s sporo spuštanje · 1s dodir kauča · snažan ustanak',
      restSeconds: 60,
      description: 'Stani ispred kauča, stopala u širini ramena s prstima blago vani (~10°). Polagano se spuštaj 3 sekunde dok stražnjicom lagano ne dotakneš rub kauča (bez opuštanja!), zadrži 1 sekundu i snažno ustani gurajući kroz cijelo stopalo.',
      backFriendlyTip: 'Kauč garantira sigurnu dubinu za desni kuk i sprječava podvijanje donjih leđa (butt wink).',
      targetMuscles: ['Kvadriceps', 'Gluteus', 'Zadnja loža'],
      progressionNote: `${benchTag} · Wall Sit ${scale.effectiveWallSitSec}s (R${scale.legsTier}/3)`,
    },
    {
      id: 'legs_split_squat_block',
      name: 'Prilagođeni Split Squat s Yoga Blokom (za kontrolu dubine)',
      croatianName: `Split čučanj do yoga bloka (${scale.splitSquatReps} po nozi)`,
      sets: 3,
      reps: `${scale.splitSquatReps} po nozi`,
      targetCount: scale.splitSquatReps,
      tempo: '3s spuštanje stražnjeg koljena na blok · čist uspon',
      restSeconds: 60,
      description: 'Postavi yoga blok ispod stražnjeg koljena kao mekani graničnik dubine (slobodno se jednom rukom lagano osloni na zid). Prednje stopalo u ugodnom neutralnom ili blago vanjskom kutu radi desnog kuka.',
      backFriendlyTip: 'Yoga blok osigurava svaki put istu, za desni kuk sigurnu dubinu bez naglog propadanja.',
      targetMuscles: ['Kvadriceps', 'Gluteus', 'Stabilnost kuka'],
      progressionNote: `${benchTag} · ${scale.legVariationLabel}`,
    },
    {
      id: 'legs_marching_glute_bridge',
      name: scale.legsTier >= 3
        ? 'Jednonožni Glute Bridge (Single-Leg Bridge)'
        : 'Marching Glute Bridge (Most s podizanjem stopala)',
      croatianName: scale.legsTier >= 3
        ? 'Jednonožni most za gluteus (6–8 po nozi)'
        : `Most za gluteus s naizmjeničnim podizanjem noge (${scale.gluteBridgeReps} ukupno)`,
      sets: 3,
      reps: scale.legsTier >= 3
        ? '6–8 po nozi'
        : `${scale.gluteBridgeReps} izmjena`,
      targetCount: scale.legsTier >= 3 ? 14 : scale.gluteBridgeReps,
      tempo: '2s stabilizacija na vrhu bez naginjanja zdjelice',
      restSeconds: 60,
      description: scale.legsTier >= 3
        ? 'Lezi na strunjaču, jednu nogu savij sa stopalom čvrsto na podu, a drugu drži lagano podignutu. Guraj kroz petu potporne noge i podigni kukove bez uvijanja donjih leđa (zadrži 1–2s na vrhu). Kreni sa sigurnih 6 čistih ponavljanja po nozi i diži prema 8 tek kad zdjelica ostane potpuno mirna.'
        : 'Lezi na strunjaču i podigni kukove u čvrst most. Držeći zdjelicu savršeno vodoravno (bez propadanja jedne strane), polagano odvoji jedno stopalo par centimetara od poda na 2 sekunde, vrati pa zamijeni nogu.',
      backFriendlyTip: 'Snažno jača gluteus i zadnju ložu te štiti sakroilijakalni zglob bez tereta na leđima — ako osjetiš grč u zadnjoj loži ili uvijanje leđa, stani na 6 po strani ili prijeđi na dvonožni most.',
      targetMuscles: ['Gluteus maximus', 'Gluteus medius', 'Zadnja loža', 'Zdjelica'],
      progressionNote: `Donji lanac R${scale.legsTier}/3`,
    },
    {
      id: 'legs_calf_tibialis_superset',
      name: 'Podizanje na prste (Listovi na yoga bloku) + Tibialis Raise',
      croatianName: 'Listovi (15x) + Tibialis Raise uz zid (20x)',
      sets: 2,
      reps: '15 listovi + 20 tibialis',
      targetCount: 35,
      tempo: '2s gore · 1s zadrška · 2s spuštanje',
      restSeconds: 45,
      description: 'Odradi 15 sporih podizanja na prste na podu (ili rubu yoga strunjače ako stopala dopuštaju), zatim odmah nasloni leđa uz zid za 20 ponavljanja Tibialis Raisea.',
      backFriendlyTip: 'Uravnotežuje snagu stražnje i prednje potkoljenice te gradi otpornost svoda stopala i gležnjeva.',
      targetMuscles: ['Listovi', 'Tibialis anterior', 'Stopala i gležnjevi'],
      progressionNote: 'Otpornost stopala & potkoljenice',
    },
  ];

  // --- SHADOW BOXING (Skaliran kroz sbLevel) ---
  const sbExtraCue =
    sbLevel >= 3
      ? ' (Napredno: dodaj dupli Jab i brzi kutni korak svake 15s)'
      : '';

  const shadowBoxingEx: ExerciseItem[] = [
    {
      id: 'sb_round_1',
      name: 'Runda 1: Jab-Cross + Pivot kretanje (3 min)',
      croatianName: 'Runda 1: Osnovne kombinacije s rotacijom zdjelice',
      sets: 1,
      reps: '3 minute',
      targetCount: 180,
      isTimed: true,
      durationSeconds: 180,
      tempo: 'Lagan borilački ritam',
      restSeconds: 60,
      description: `Kreći se na prednjem dijelu stopala. Izbacuj opuštene kombinacije (Jab-Cross, Jab-Cross-Hook) naglašavajući rotaciju stražnjeg kuka i peta.${sbExtraCue}`,
      backFriendlyTip: 'Snaga udarca dolazi iz kuka i rotacije zdjelice, a ne uvijanjem slabinskog dijela leđa.',
      targetMuscles: ['Deltoidi', 'Kosi trbušni mišići', 'Gležnjevi', 'Kardio'],
      progressionNote: `Borilački Nivo ${sbLevel}/5`,
    },
    {
      id: 'sb_round_2',
      name: 'Runda 2: Slip & Weave kretanje glave (3 min)',
      croatianName: 'Runda 2: Izmak glave s radom nogu i kvadricepsa',
      sets: 1,
      reps: '3 minute',
      targetCount: 180,
      isTimed: true,
      durationSeconds: 180,
      tempo: 'Ritmičko savijanje u koljenima',
      restSeconds: 60,
      description: 'Zamisli da ti udarac ide prema glavi. Radi blage izmake s podignutim prsima i stisnutim donjim trbuhom.',
      backFriendlyTip: 'Zavlači se savijanjem u koljenima i kukovima, a ne savijanjem u struku.',
      targetMuscles: ['Kvadriceps', 'Trup', 'Kardio'],
    },
    {
      id: 'sb_round_3',
      name: 'Runda 3: Takedown Defense Sprawl simulator (3 min)',
      croatianName: 'Runda 3: BJJ obrana od rušenja u zraku',
      sets: 1,
      reps: '3 minute',
      targetCount: 180,
      isTimed: true,
      durationSeconds: 180,
      tempo: 'Eksplozivni ulazi',
      restSeconds: 60,
      description: `Kombiniraj udarce u zraku i svakih ${sbLevel >= 3 ? '15' : '20'} sekundi napravi brz izbačaj kukovima unazad u polustavu (zračni sprawl) bez pada na pod.`,
      backFriendlyTip: 'Zadrži gluteus zategnut u najnižoj točki sprawla.',
      targetMuscles: ['Gluteus', 'Pregibači kuka', 'Kardio'],
    },
    {
      id: 'sb_round_4_5',
      name: 'Runde 4 & 5: Puni Shadow Flow & Povlačenje lakta (2x3 min)',
      croatianName: 'Runde 4 & 5: Slobodni flow s naglašenim povlačenjem garda',
      sets: 2,
      reps: '3 minute po rundi',
      targetCount: 360,
      isTotalDailyTarget: true,
      isTimed: true,
      durationSeconds: 180,
      tempo: 'Slobodan ritam',
      restSeconds: 60,
      description: 'Spoji sve pokrete: udarce, povlačenje ruke natrag u gard (aktivno povlačenje lopatice!), slipping i rad nogu s dubokim disanjem na nos.',
      backFriendlyTip: 'Opuštena ramena i aktivno vraćanje lakta u gard drže vrat i gornja leđa aktivnima bez ukočenosti.',
      targetMuscles: ['Cijelo tijelo', 'Gornja leđa', 'Kardiovaskularni sustav'],
    },
  ];

  // --- EMOM 16 MIN (Bez ponavljanja Dead Buga i Reverse Step-upa — skaliran iz Benchmarka!) ---
  const emomPlankSec = Math.min(40, Math.max(25, Math.round(scale.plankWorkSec * 0.7 / 5) * 5));
  const emomExercises: ExerciseItem[] = [
    {
      id: 'emom_pushups_minute',
      name: 'Minuta 1: Duboki sklekovi na ručkama',
      croatianName: `Minuta 1: Sklekovi na ručkama (${scale.emomPushReps} ponavljanja)`,
      sets: 4,
      reps: `${scale.emomPushReps} ponavljanja`,
      targetCount: scale.emomPushReps,
      isTimed: false,
      durationSeconds: 35,
      tempo: '2s spuštanje, 1s potisak',
      restSeconds: 25,
      description: `Na početku minute odradi ${scale.emomPushReps} čistih sklekova na ručkama. Ostatak minute do gonga koristi za mirno disanje i oporavak!`,
      backFriendlyTip: 'Stisni gluteuse i donji trbuh tako da lumbalni dio ne visi; ručke rasterećuju zapešća.',
      targetMuscles: ['Prsa', 'Triceps', 'Prednje rame'],
      progressionNote: `~45% Benchmark sklekova (${scale.effectiveMaxPushups})`,
    },
    {
      id: 'emom_box_squat_minute',
      name: 'Minuta 2: Ritmični Box Čučanj (dodir kauča)',
      croatianName: `Minuta 2: Box čučanj do kauča (${scale.squatWorkingReps} ponavljanja)`,
      sets: 4,
      reps: `${scale.squatWorkingReps} ponavljanja`,
      targetCount: scale.squatWorkingReps,
      isTimed: false,
      durationSeconds: 35,
      tempo: 'Kontrolirani dodir kauča, snažan ustanak',
      restSeconds: 25,
      description: `Na početku 2. minute odradi ${scale.squatWorkingReps} čistih čučnjeva do laganog dodira ruba kauča (stopala blago vani za slobodu desnog kuka). Ostatak minute odmaraš.`,
      backFriendlyTip: 'Bez kompresije kralježnice i bez prekomjernog savijanja kuka.',
      targetMuscles: ['Kvadriceps', 'Gluteus'],
      progressionNote: `Donji lanac R${scale.legsTier}/3`,
    },
    {
      id: 'emom_plank_taps_minute',
      name: 'Minuta 3: Visoki Plank sa sporim dodirom ramena',
      croatianName: `Minuta 3: Plank Shoulder Taps (${emomPlankSec}s / bez njihanja kukova)`,
      sets: 4,
      reps: `${emomPlankSec} sekundi rada`,
      targetCount: emomPlankSec,
      isTimed: true,
      durationSeconds: emomPlankSec,
      tempo: 'Sporo, bez rotacije zdjelice',
      restSeconds: 60 - emomPlankSec,
      description: `Na početku 3. minute zauzmi visoki plank (stopala šire radi stabilnosti) i ${emomPlankSec} sekundi polako dotiči suprotno rame bez njihanja kukovima (možeš držati i čisti plank na podlakticama).`,
      backFriendlyTip: 'Antirotacijska snaga dubokog trupa — čuva SI zglob i donji dio leđa.',
      targetMuscles: ['Transversus abdominis', 'Duboki trup', 'Ramena'],
      progressionNote: `Skalirano od Plank testa (${scale.effectivePlankSec}s)`,
    },
    {
      id: 'emom_wallsit_minute',
      name: 'Minuta 4: Zidni izdržaj (Wall Sit)',
      croatianName: `Minuta 4: Zidni čučanj pod 90° (${scale.emomWallSitSec} sekundi)`,
      sets: 4,
      reps: `${scale.emomWallSitSec} sekundi rada`,
      targetCount: scale.emomWallSitSec,
      isTimed: true,
      durationSeconds: scale.emomWallSitSec,
      tempo: 'Statika',
      restSeconds: 60 - scale.emomWallSitSec,
      description: `Zauzmi položaj uza zid pod 90°. Drži ${scale.emomWallSitSec} sekundi, a preostalih ${60 - scale.emomWallSitSec} sekundi odmori prije sljedećeg kruga.`,
      backFriendlyTip: 'Izometrička kontrakcija nogu uz potporu zida minimizira aksijalno savijanje kralježnice.',
      targetMuscles: ['Kvadriceps', 'Gluteus'],
      progressionNote: `~62% Benchmark Wall Sita (${scale.effectiveWallSitSec}s)`,
    },
  ];

  // --- IZOMETRIJA (Skalirana iz Benchmarka + Yoga Block Chest Crush!) ---
  const isometricExercises: ExerciseItem[] = [
    {
      id: 'iso_wall_sit_40',
      name: 'Wall sit (Zidni čučanj)',
      croatianName: `Zidni čučanj s leđima uz zid (${scale.wallSitWorkSec}s)`,
      sets: 3,
      reps: `${scale.wallSitWorkSec} sekundi`,
      targetCount: scale.wallSitWorkSec,
      isTimed: true,
      durationSeconds: scale.wallSitWorkSec,
      tempo: 'Statika',
      restSeconds: 60,
      description: `Spusti se u čučanj uz zid pod 90°. Pritisni donji dio leđa ravno uz zid i drži punih ${scale.wallSitWorkSec} sekundi.`,
      backFriendlyTip: 'Zid nosi težinu kralježnice.',
      targetMuscles: ['Kvadriceps', 'Gluteus'],
      progressionNote: `~72% Benchmark Wall Sita (${scale.effectiveWallSitSec}s)`,
    },
    {
      id: 'iso_towel_row_upper_back',
      name: 'Towel Isometric Row & Scapular Pull (Veslanje ručnikom)',
      croatianName: `Izometričko veslanje ručnikom za gornja leđa i biceps (${scale.pullHoldSec}s)`,
      sets: 3,
      reps: `${scale.pullHoldSec} sekundi`,
      targetCount: scale.pullHoldSec,
      isTimed: true,
      durationSeconds: scale.pullHoldSec,
      tempo: 'Maksimalno povlačenje laktova unazad',
      restSeconds: 60,
      description: `Sjedi na yoga strunjaču s ispruženim ili blago savijenim nogama i prebaci čvrsti ručnik preko stopala. Leđa ravna, prsa otvorena: povuci krajeve ručnika laktovima snažno unazad i stisni lopatice prema kralježnici te drži punu tenziju ${scale.pullHoldSec} sekundi.`,
      backFriendlyTip: 'Sjedeća varijanta s ručnikom oko stopala daje brutalnu snagu romboidima, latisimusu i bicepsu uz 100% stabilna donja leđa.',
      targetMuscles: ['Gornja leđa', 'Romboidi', 'Latissimus', 'Biceps', 'Podlaktice'],
      progressionNote: `~75% Benchmark W-Holda (${scale.effectiveUpperBackSec}s)`,
    },
    {
      id: 'iso_yoga_block_chest_crush',
      name: 'Yoga Block Chest Crush (Izometrički stisak za prsa i ruke)',
      croatianName: `Izometrički stisak yoga bloka ispred prsa (${scale.pullHoldSec}s)`,
      sets: 3,
      reps: `${scale.pullHoldSec} sekundi`,
      targetCount: scale.pullHoldSec,
      isTimed: true,
      durationSeconds: scale.pullHoldSec,
      tempo: 'Kontinuirani maksimalni pritisak dlanovima u yoga blok',
      restSeconds: 50,
      description: `Stani ili sjedni uspravno, stavi yoga blok između dlanova ispred sredine prsa (laktovi lagano podignuti, ramena spuštena). Stišći blok najjače što možeš ${scale.pullHoldSec} sekundi kao da ga želiš zdrobiti — aktivira prsa, prednje rame i triceps bez ikakvog stresa na zglobove!`,
      backFriendlyTip: 'Čista izometrija prsa i ruku s nula opterećenja na zapešća, kukove ili kralježnicu.',
      targetMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps'],
      progressionNote: `Skalirano (${scale.pullHoldSec}s izdržaj)`,
    },
    {
      id: 'iso_supine_elbow_back_drive',
      name: 'Supine Elbow Back Drive (Podno otvaranje za romboide)',
      croatianName: `Podni most laktovima za gornja leđa (${scale.pullHoldSec}s)`,
      sets: 3,
      reps: `${scale.pullHoldSec} sekundi`,
      targetCount: scale.pullHoldSec,
      isTimed: true,
      durationSeconds: scale.pullHoldSec,
      tempo: 'Kontinuirani pritisak laktovima u pod',
      restSeconds: 50,
      description: 'Lezi na yoga strunjaču savijenih koljena (zdjelica mirno na podu). Savij laktove pod 90° uz tijelo, stisni šake prema stropu i snažno gurni laktove i stražnja ramena u pod, odižući prsni koš 2 cm dok lopatice spajaš prema kralježnici.',
      backFriendlyTip: 'Jedna od najpametnijih kućnih vježbi za gornja leđa i stražnje rame bez ikakvih sprava – lumbalna kralježnica ostaje potpuno rasterećena na podu.',
      targetMuscles: ['Romboidi', 'Srednji trapez', 'Stražnje rame'],
      progressionNote: `~75% Benchmark W-Holda (${scale.effectiveUpperBackSec}s)`,
    },
  ];

  // --- ANIMAL FLOW (Skaliran po afLevel + Benchmark Core) ---
  const afRepsBonus = Math.max(0, afLevel - 2);
  const afExercises: ExerciseItem[] = [
    {
      id: 'af_beast_hold',
      name: 'Beast Hold (Medvjeđi stav s izdržajem)',
      croatianName: `Medvjeđi stav — koljena 2 cm od poda (${scale.beastHoldSec}s)`,
      sets: 3,
      reps: `${scale.beastHoldSec} sekundi`,
      targetCount: scale.beastHoldSec,
      isTimed: true,
      durationSeconds: scale.beastHoldSec,
      tempo: 'Stabilna statika',
      restSeconds: 45,
      description: `Spusti se na sve četiri na yoga strunjaču: dlanovi točno ispod ramena, koljena ispod kukova pod 90°. Odvoji koljena 2 cm od poda i zadrži ravan trup punih ${scale.beastHoldSec} sekundi.`,
      backFriendlyTip: 'Donji dio leđa ostaje potpuno neutralan – nema propadanja trbuha prema podu.',
      targetMuscles: ['Transversus abdominis', 'Ramena', 'Kvadriceps'],
      progressionNote: `Animal Flow N${afLevel}/5 · Plank ${scale.effectivePlankSec}s`,
    },
    {
      id: 'af_crab_reach',
      name: 'Crab Reach (Rakov most s dijagonalnim otvaranjem)',
      croatianName: `Rakov most s otvaranjem prsnog koša (${6 + afRepsBonus} po strani)`,
      sets: 3,
      reps: `${6 + afRepsBonus} po strani (${(6 + afRepsBonus) * 2} ukupno)`,
      targetCount: (6 + afRepsBonus) * 2,
      tempo: '3s zadrške u gornjem dosegu',
      restSeconds: 45,
      description: 'Iz sjedećeg stava raka podigni jednu ruku u gard, stisni gluteuse i podigni kukove u stabilan most pa dosegni dijagonalno preko glave gledajući u potporni dlan.',
      backFriendlyTip: 'Ekstenzija dolazi iz torakalnog dijela, gornjih leđa i gluteusa, bez prelamanja u donjim leđima.',
      targetMuscles: ['Torakalni dio', 'Gornja leđa', 'Gluteus', 'Kukovi'],
    },
    {
      id: 'af_side_kick_through',
      name: 'Side Kick Through (BJJ Sit-out kretnja iz medvjeda)',
      croatianName: `BJJ Sit-out / Side Kick Through (${8 + afRepsBonus} po strani)`,
      sets: 3,
      reps: `${8 + afRepsBonus} po strani (${(8 + afRepsBonus) * 2} ukupno)`,
      targetCount: (8 + afRepsBonus) * 2,
      tempo: 'Kontrolirana rotacija',
      restSeconds: 50,
      description: 'Iz medvjeđeg stava rotiraj se i provuci nogu u stranu ispod tijela dok suprotni lakat snažno povlačiš uz rebra (kao veslanje u gard).',
      backFriendlyTip: 'Gradi bočni trup i stabilnost lopatice bez savijanja kralježnice pod opterećenjem.',
      targetMuscles: ['Bočni trbušni mišići', 'Ramena', 'Gornja leđa', 'Kukovi'],
    },
    {
      id: 'af_scorpion_reach',
      name: 'Scorpion Reach (Škorpion dekompresija kralježnice)',
      croatianName: `Škorpion doseg za rasterećenje SI zgloba (${5 + Math.min(2, afRepsBonus)} po strani)`,
      sets: 3,
      reps: `${5 + Math.min(2, afRepsBonus)} po strani`,
      targetCount: (5 + Math.min(2, afRepsBonus)) * 2,
      tempo: 'Duboko polagano disanje',
      restSeconds: 45,
      description: 'Iz položaja psa prema dolje podigni nogu gore, savij koljeno pod 90° i lagano otvori kuk rotirajući petu preko tijela na suprotnu stranu.',
      backFriendlyTip: 'Lagana 3D rotacija kuka godi SI zglobu i smanjuje ukočenost u donjim leđima.',
      targetMuscles: ['Pregibači kuka', 'SI zglob', 'Latissimus'],
    },
    {
      id: 'af_beast_wave',
      name: 'Loaded Beast to Wave (Dekompresijski val kralježnice)',
      croatianName: `Val kralježnice iz čučnja (${6 + afRepsBonus} punih valova)`,
      sets: 3,
      reps: `${6 + afRepsBonus} punih valova`,
      targetCount: 6 + afRepsBonus,
      tempo: 'Segmentni val kralježak po kralježak',
      restSeconds: 45,
      description: 'Sjedni kukovima prema petama s ispruženim rukama naprijed pa prenesi fluidan val kroz kralježnicu do visokog planka i natrag.',
      backFriendlyTip: 'Segmentno mobilizira kralježnicu bez opterećenja.',
      targetMuscles: ['Cijela kralježnica', 'Trup', 'Ramena'],
    },
  ];

  const stepsSections = [
    {
      id: 'sec_walk_1',
      title: `Sekcija 1: Jutarnja šetnja kolicima (${Math.round(stepsTarget * 0.4).toLocaleString()} koraka)`,
      recommendedTime: 'Jutarnji svježi zrak dok beba spava',
      exercises: [
        {
          id: 'walk_morning',
          name: `Jutarnja šetnja s kolicima (${Math.round(stepsTarget * 0.4).toLocaleString()} koraka)`,
          croatianName: `Jutarnja šetnja: ${Math.round(stepsTarget * 0.4).toLocaleString()} koraka uz kolica`,
          sets: 1,
          reps: `${Math.round(stepsTarget * 0.4).toLocaleString()} koraka`,
          targetCount: Math.round(stepsTarget * 0.4),
          tempo: 'Ujednačen tempo hoda',
          restSeconds: 0,
          description: 'Prva jutarnja šetnja dok beba spava. Drži ramena opuštena i lopatice lagano spuštene.',
          backFriendlyTip: 'Gazi s blagom aktivacijom gluteusa pri svakom odrivu stopala.',
          targetMuscles: ['Listovi', 'Gluteus', 'Kralježnica']
        }
      ]
    },
    {
      id: 'sec_walk_2',
      title: `Sekcija 2: Popodnevna šetnja parkom (${Math.round(stepsTarget * 0.4).toLocaleString()} koraka)`,
      recommendedTime: 'Popodne nakon hranjenja',
      exercises: [
        {
          id: 'walk_afternoon',
          name: `Popodnevna šetnja parkom (${Math.round(stepsTarget * 0.4).toLocaleString()} koraka)`,
          croatianName: `Popodnevna šetnja: ${Math.round(stepsTarget * 0.4).toLocaleString()} koraka`,
          sets: 1,
          reps: `${Math.round(stepsTarget * 0.4).toLocaleString()} koraka`,
          targetCount: Math.round(stepsTarget * 0.4),
          tempo: 'Ujednačen tempo hoda',
          restSeconds: 0,
          description: 'Druga šetnja nakon popodnevnog odmora. Dekompresija lumbalne kralježnice kroz kontinuirani ritmički pokret.',
          backFriendlyTip: 'Hodanje pumpa tekućinu u zglobove i smanjuje ukočenost.',
          targetMuscles: ['Listovi', 'Kukovi', 'Kralježnica']
        }
      ]
    },
    {
      id: 'sec_walk_3',
      title: `Sekcija 3: Večernji krug (${Math.round(stepsTarget * 0.2).toLocaleString()} koraka)`,
      recommendedTime: 'Predvečer',
      exercises: [
        {
          id: 'walk_evening',
          name: `Večernji krug & uspavljivanje (${Math.round(stepsTarget * 0.2).toLocaleString()} koraka)`,
          croatianName: `Večernji krug: ${Math.round(stepsTarget * 0.2).toLocaleString()} koraka`,
          sets: 1,
          reps: `${Math.round(stepsTarget * 0.2).toLocaleString()} koraka`,
          targetCount: Math.round(stepsTarget * 0.2),
          tempo: 'Lagan opuštajući tempo',
          restSeconds: 0,
          description: `Kratki večernji krug za uspavljivanje bebe i dosezanje cilja od ${stepsTarget.toLocaleString()} koraka.`,
          backFriendlyTip: 'Uspravno držanje, lagani koraci bez udaranja petama o tvrdu podlogu.',
          targetMuscles: ['Listovi', 'Opće zdravlje']
        }
      ]
    }
  ];

  const rawWorkouts: DailyWorkout[] = [
    // 1. GORNJI DIO TIJELA — PRSA, RAMENA, BICEPS & TRICEPS (BEZ NOGU!)
    {
      id: 'calisthenics_upper_body_strength',
      dateKey: '',
      title: 'Gornji Dio Tijela: Prsa, Ramena, Biceps & Triceps',
      type: 'calisthenics',
      typeLabel: 'Gornji Dio & Ruke',
      tagline: 'Čista snaga gornjeg dijela tijela BEZ nogu (ručke za sklekove, yoga blok & ručnik)',
      durationMin: 22,
      intensity: 'Umjeren',
      level: pLevel,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['chest', 'shoulders', 'arms', 'upper_back'] as MuscleGroupKey[],
      description: 'Ciljani trening za prsa, ramena, biceps, triceps i balans gornjih leđa — potpuno bez opterećenja nogu i donjih leđa! Koristi samo tvoje ručke za dublje sklekove, yoga blok, ručnik i rub kauča.',
      dadTip: 'Idealan izbor kad su ti noge ili donja leđa umorni od jučerašnjeg treninga ili puno stajanja uz bebu!',
      exercises: upperBodyExercises,
      microExercises: [
        { ...upperBodyExercises[0], sets: 2 },
        { ...upperBodyExercises[1], sets: 2 },
        { ...upperBodyExercises[4], sets: 2 },
      ],
      sections: [
        {
          id: 'sec_upper_1',
          title: 'Sekcija 1: Prsa & Biceps (Ručke + Ručnik · 10 min)',
          recommendedTime: 'Jutro ili prva pauza uz bebu',
          exercises: upperBodyExercises.slice(0, 2),
        },
        {
          id: 'sec_upper_2',
          title: 'Sekcija 2: Ramena, Triceps & Gornja Leđa (12 min)',
          recommendedTime: 'Popodne ili predvečer',
          exercises: upperBodyExercises.slice(2),
        },
      ],
    },

    // 2. PIRAMIDA SNAGE — GORNJI DIO & RUKE (BEZ NOGU, SKALIRANA IZ BENCHMARKA!)
    {
      id: 'pyramid_power_ladder',
      dateKey: '',
      title: `Piramida Snage 1-${pyrPeak}-1: Prsa, Leđa & Ruke`,
      type: 'pyramid',
      typeLabel: 'Piramida Snage',
      tagline: `Uspon do ${pyrPeak} i silazak (${pyrTotal} pon./vježbi) — prsa, gornja leđa, triceps & biceps`,
      durationMin: 22,
      intensity: 'Umjeren',
      level: pLevel,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['chest', 'arms', 'upper_back', 'shoulders'] as MuscleGroupKey[],
      description: `Mentalno vrhunski format (${pyrLabel}) potpuno bez opterećenja nogu! Duboki sklekovi na ručkama, W-T povlačenje lopatica, triceps propadanja i biceps pregib ručnikom — visina piramide automatski raste s tvojim mjesečnim Benchmarkom!`,
      dadTip: 'U Sekciji 1 odradi Prsa + Gornja leđa, a u Sekciji 2 Ruke (Triceps + Biceps) dok beba spava!',
      exercises: pyramidExercises,
      microExercises: [
        {
          ...pyramidExercises[0],
          name: 'Mini-piramida sklekova na ručkama (1-2-3-4-3-2-1)',
          croatianName: 'Mini-piramida sklekova na ručkama (16 ukupno)',
          sets: 7,
          reps: '1-2-3-4-3-2-1 (16 ukupno)',
          targetCount: 16,
          isTotalDailyTarget: true,
        },
        {
          ...pyramidExercises[1],
          name: 'Mini-piramida W-T za gornja leđa (1-2-3-4-3-2-1)',
          croatianName: 'Mini-piramida W-T za gornja leđa (16 ukupno)',
          sets: 7,
          reps: '1-2-3-4-3-2-1 (16 ukupno)',
          targetCount: 16,
          isTotalDailyTarget: true,
        },
      ],
      sections: [
        {
          id: 'sec_pyr_1',
          title: `Sekcija 1: Prsa & Gornja Leđa (Piramida 1-${pyrPeak}-1)`,
          recommendedTime: 'Prvi blok (11 min)',
          exercises: pyramidExercises.slice(0, 2),
        },
        {
          id: 'sec_pyr_2',
          title: `Sekcija 2: Triceps & Biceps ručnikom (Piramida 1-${pyrPeak}-1)`,
          recommendedTime: 'Drugi blok (11 min)',
          exercises: pyramidExercises.slice(2),
        },
      ],
    },

    // 3. EMOM 16 MIN (Bez dupliciranja Dead Bug / Step-Up!)
    {
      id: 'emom_16min_dad_engine',
      dateKey: '',
      title: 'EMOM 16 Min: Cijelo Tijelo protiv Štoperice',
      type: 'emom',
      typeLabel: 'EMOM Interval',
      tagline: 'Svake minute nova vježba (4 kruga x 4 min) — sklekovi na ručkama, box čučanj, plank & zid',
      durationMin: 16,
      intensity: 'Umjeren',
      level: pLevel,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['chest', 'quads', 'core', 'cardio'] as MuscleGroupKey[],
      description: 'Najbolji format protiv dosade! Svake minute odradiš zadani broj ponavljanja skaliran prema tvom Benchmarku, a ostatak minute do zvuka gonga odmaraš. Četiri kruga po četiri minute!',
      dadTip: 'Pokreni ugrađeni EMOM timer u aplikaciji. Ako beba traži pažnju, podijeli trening na 2 sekcije po 8 minuta!',
      exercises: emomExercises,
      microExercises: [
        { ...emomExercises[0], sets: 3 },
        { ...emomExercises[2], sets: 3 },
      ],
      sections: [
        {
          id: 'sec_emom_1',
          title: 'Sekcija 1: Krugovi 1 & 2 (8 minuta rada)',
          recommendedTime: 'Jutro ili prvi odmor dok beba drijema',
          exercises: emomExercises.slice(0, 2),
        },
        {
          id: 'sec_emom_2',
          title: 'Sekcija 2: Krugovi 3 & 4 (8 minuta rada)',
          recommendedTime: 'Popodne ili predvečer',
          exercises: emomExercises.slice(2),
        },
      ],
    },

    // 4. TABATA 16 MIN (Zglob-friendly kardio bez skakanja)
    {
      id: 'tabata_joint_friendly_engine',
      dateKey: '',
      title: 'Tabata 16 Min: Kardio & Trup bez Skakanja',
      type: 'tabata',
      typeLabel: 'Tabata 20/10',
      tagline: '4 kratka bloka (20s rad / 10s odmor) — visok puls uz nula udara na stopala i leđa',
      durationMin: 16,
      intensity: 'Visok',
      level: cardioLvl,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['cardio', 'core', 'shoulders'] as MuscleGroupKey[],
      description: 'Kratki, eksplozivni 20/10 intervali koji dižu kondiciju i troše stres bez ikakvog skakanja! Spaja brze shadow udarce, polučučanj s dosegom, planinara na kauču i snažni stisak yoga bloka za duboki trup.',
      dadTip: 'Ugrađeni Timer automatski odbrojava 20s rada i 10s odmora s glasovnim uputama na hrvatskom!',
      exercises: tabataExercises,
      microExercises: [tabataExercises[0], tabataExercises[3]],
      sections: [
        {
          id: 'sec_tab_1',
          title: 'Sekcija 1: Kardio udarci & Dinamični polučučanj (8 min)',
          recommendedTime: 'Prvi brzi blok',
          exercises: tabataExercises.slice(0, 2),
        },
        {
          id: 'sec_tab_2',
          title: 'Sekcija 2: Planinar na kauču & Yoga Block Trup (8 min)',
          recommendedTime: 'Drugi brzi blok',
          exercises: tabataExercises.slice(2),
        },
      ],
    },

    // 5. DONJI LANAC & GLUTEUS (SNAGA NOGU BEZ UTEGA)
    {
      id: 'squat_challenge_lower_power',
      dateKey: '',
      title: 'Donji Lanac & Gluteus: Snaga Nogu bez Utega',
      type: 'squat_challenge',
      typeLabel: 'Snaga Nogu & Gluteus',
      tagline: 'Tempo Box čučanj, Split Squat na yoga bloku, Most za gluteus & Listovi/Tibialis',
      durationMin: 20,
      intensity: 'Umjeren',
      level: pLevel,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['quads', 'glutes_hams'] as MuscleGroupKey[],
      description: 'Čisti dan za noge, gluteus i otpornost stopala potpuno bez utega — jasno odvojen od dana za gornji dio tijela! Tempo 3-1-1 i yoga blok daju ozbiljan podražaj kvadricepsu i stražnjem lancu uz punu zaštitu desnog kuka.',
      dadTip: 'Odradi čučnjeve i iskorake dok beba drijema, a most na strunjači i listove možeš i uz bebu na podu!',
      exercises: lowerBodyExercises,
      microExercises: [
        { ...lowerBodyExercises[0], sets: 2 },
        { ...lowerBodyExercises[2], sets: 2 },
      ],
      sections: [
        {
          id: 'sec_legs_1',
          title: 'Sekcija 1: Kvadriceps & Kuk (Box Čučanj + Split Squat)',
          recommendedTime: 'Jutro (10 min)',
          exercises: lowerBodyExercises.slice(0, 2),
        },
        {
          id: 'sec_legs_2',
          title: 'Sekcija 2: Stražnji lanac & Stopala (Most + Listovi/Tibialis)',
          recommendedTime: 'Popodne (10 min)',
          exercises: lowerBodyExercises.slice(2),
        },
      ],
    },

    // 6. SHADOW BOXING 5x3 MIN
    {
      id: 'shadow_boxing_fight_cardio',
      dateKey: '',
      title: 'Shadow Boxing: 5 Rundi Borilačkog Kardija',
      type: 'shadow_boxing',
      typeLabel: 'Borilački Kardio',
      tagline: '5 rundi po 3 minute s rotacijom kukova i aktivacijom trupa',
      durationMin: 20,
      intensity: 'Umjeren',
      level: sbLevel,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      muscleGroups: ['cardio', 'shoulders', 'core'] as MuscleGroupKey[],
      description: 'Zabavan borilački trening na tepihu bez kompresije na diskove! Rotacija kukova, rad nogu i aktivno vraćanje lakta u gard grade kondiciju i izdržljivost gornjeg dijela leđa.',
      dadTip: 'Možeš odraditi 2 runde ujutro i 3 runde popodne ako beba traži pažnju.',
      exercises: shadowBoxingEx,
      microExercises: [shadowBoxingEx[0], shadowBoxingEx[2]],
      sections: [
        {
          id: 'sec_sb_1',
          title: 'Sekcija 1: Runde 1 & 2 (Tehnika & rad nogu - 8 min)',
          recommendedTime: 'Jutro ili prva pauza',
          exercises: shadowBoxingEx.slice(0, 2),
        },
        {
          id: 'sec_sb_2',
          title: 'Sekcija 2: Runde 3, 4 & 5 (Sprawl obrana i flow - 12 min)',
          recommendedTime: 'Popodne ili navečer',
          exercises: shadowBoxingEx.slice(2),
        },
      ],
    },

    // 7. DNEVNI IZAZOV: 10,000 KORAKA
    {
      id: 'walking_challenge_10k_steps',
      dateKey: '',
      title: `Dnevni Izazov: ${stepsTarget.toLocaleString()} Koraka Danas`,
      type: 'walking_challenge',
      typeLabel: 'Hodajući Izazov',
      tagline: `Akumuliraj ${stepsTarget.toLocaleString()} koraka kroz dan uz šetnju s kolicima`,
      durationMin: 90,
      intensity: 'Lagan',
      level: 5,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      muscleGroups: ['cardio', 'mobility'] as MuscleGroupKey[],
      description: `Hodanje je odličan prirodni dekompresor kralježnice (ako stopala ne bole). Cilj je skupiti ${stepsTarget.toLocaleString()} koraka kroz 3 lagane šetnje s kolicima (~90 min ukupno kroz dan).`,
      dadTip: 'Šetnja s bebinim kolicima u parku donosi dvostruku pobjedu: beba spava na svježem zraku, a tvoja leđa se dekomprimiraju.',
      exercises: stepsSections.flatMap(s => s.exercises),
      microExercises: [
        {
          id: 'walk_micro_5min',
          name: 'Brza dekompresijska šetnja / koračanje (1.000 koraka)',
          croatianName: 'Micro šetnja ili koračanje u stanu (~8 min / 1.000 koraka)',
          sets: 1,
          reps: '1.000 koraka (~8 min)',
          targetCount: 1000,
          tempo: 'Ugodan, ritmičan hod',
          restSeconds: 0,
          description: 'Brza 8-minutna šetnja oko kvarta ili lagano koračanje s bebom u rukama po stanu za cirkulaciju i čuvanje niza.',
          backFriendlyTip: 'Uspravno držanje bez oslanjanja na jedan kuk ako nosiš bebu.',
          targetMuscles: ['Listovi', 'Cirkulacija', 'Kralježnica'],
        },
      ],
      sections: stepsSections,
    },

    // 8. DNEVNI IZAZOV: TRUP S YOGA BLOKOM & WALL ANGELS
    {
      id: 'core_challenge_100_reps',
      dateKey: '',
      title: `Dnevni Izazov: ${coreReps} Dead Bug (Yoga Blok) & Zidni Anđeli`,
      type: 'core_challenge',
      typeLabel: 'Trup & Leđa Izazov',
      tagline: `${coreReps} ponavljanja Dead Buga s pritiskom yoga bloka + 40 Wall Angels`,
      durationMin: 16,
      intensity: 'Umjeren',
      level: Math.round(coreReps / 20),
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['core', 'upper_back'] as MuscleGroupKey[],
      description: `Nadograđena verzija trupa bez klasičnih trbušnjaka! Stisak yoga bloka između koljena i dlana udvostručuje aktivaciju dubokog trupa, a 40 sporih Wall Angelsa otvara prsa i jača međulopatične mišiće.`,
      dadTip: 'Napravi 20 Dead Bugova s yoga blokom i 10 Wall Angels kad god imaš 2 minute na strunjači.',
      exercises: [
        {
          id: 'core_deadbug_accumulator',
          name: 'Dead Bug s pritiskom yoga bloka (aktivni pritisak)',
          croatianName: `Mrtvi kukac s yoga blokom (${coreReps} ukupno kroz dan)`,
          sets: 5,
          reps: `${coreReps} ukupno`,
          targetCount: coreReps,
          isTotalDailyTarget: true,
          tempo: 'Polagano s 2s pritiskom u blok',
          restSeconds: 45,
          description: 'Lezi na strunjaču, postavi yoga blok između desnog dlana i desnog koljena i snažno ih stišći zajedno dok ispružaš lijevu ruku i lijevu nogu (donja leđa zalijepljena za pod!). Zamijeni stranu nakon serije.',
          backFriendlyTip: 'Zlatni standard za stabilnost lumbalnih diskova — pritisak u yoga blok automatski zaključava duboki trup.',
          targetMuscles: ['Transversus abdominis', 'Duboki trbušni mišići'],
          progressionNote: `Trup R${scale.coreTier}/3 (${scale.effectivePlankSec}s Plank)`,
        },
        {
          id: 'core_wall_angels_pair',
          name: 'Wall Angels (4x10 uz zid za gornja leđa)',
          croatianName: 'Zidni anđeli za romboide i torakalno držanje (40 ukupno)',
          sets: 4,
          reps: '40 ukupno (4x10)',
          targetCount: 40,
          isTotalDailyTarget: true,
          tempo: 'Sporo uz zid',
          restSeconds: 45,
          description: 'Nasloni gornja leđa i potiljak na zid, klizi podlakticama iz W u Y poziciju uz snažan rad lopatica.',
          backFriendlyTip: 'Čuva torakalnu kralježnicu i gornja leđa između hranjenja i nošenja bebe.',
          targetMuscles: ['Romboidi', 'Donji trapez', 'Torakalna kralježnica'],
        },
      ],
      microExercises: [
        {
          id: 'core_deadbug_micro',
          name: 'Brzi Dead Bug s yoga blokom (3x12)',
          croatianName: 'Brzi Mrtvi Kukac s yoga blokom (36 ponavljanja)',
          sets: 3,
          reps: '36 ukupno',
          targetCount: 36,
          isTotalDailyTarget: true,
          tempo: 'Polagano',
          restSeconds: 45,
          description: '3 serije po 12 ponavljanja s pritiskom u yoga blok i leđima zalijepljenima za pod.',
          backFriendlyTip: 'Nula stresa za vrat i diskove.',
          targetMuscles: ['Transversus abdominis'],
        },
        {
          id: 'core_wall_angels_micro',
          name: 'Brzi Wall Angels (2x10 uz zid)',
          croatianName: 'Zidni anđeli za gornja leđa (2x10)',
          sets: 2,
          reps: '10 ponavljanja',
          targetCount: 10,
          tempo: 'Sporo uz zid',
          restSeconds: 45,
          description: '2 serije po 10 sporih klizanja rukama uza zid.',
          backFriendlyTip: 'Otvara prsa i aktivira međulopatične mišiće za 2 minute.',
          targetMuscles: ['Romboidi', 'Gornja leđa'],
        },
      ],
    },

    // 9. TRČANJE
    {
      id: 'running_spine_friendly_intervals',
      dateKey: '',
      title: `Trčanje & Hodanje: ${runDistCalculated.toFixed(1)} km (Progresivni Skok)`,
      type: 'running',
      typeLabel: 'Kardio / Trčanje',
      tagline: `Distanca prilagođena kardio formi (${runDistCalculated.toFixed(1)} km)`,
      durationMin: Math.max(15, Math.round(6 + runDistCalculated * 7)),
      intensity: 'Lagan',
      level: Math.round(runDistCalculated * 2),
      isSplitFriendly: false,
      isMandatoryBackRoutine: false,
      muscleGroups: ['cardio', 'quads', 'glutes_hams'] as MuscleGroupKey[],
      description: `Na temelju tvoje kardio pripreme u Shadow Boxingu / EMOM-u / Tabati, distanca je ${runDistCalculated.toFixed(1)} km. Koristi metodu trčanje-hodanje i prekini ako osjetiš zamor stopala ili desnog kuka.`,
      dadTip: 'Prošetaj 3 minute prije prvog trkačkog koraka i odradi par Tibialis Raise ponavljanja za zagrijavanje potkoljenice.',
      exercises: [
        {
          id: 'run_warmup_mobility',
          name: 'Zagrijavanje gležnjeva i prednjeg lanca',
          croatianName: 'Zagrijavanje prije trčanja (5 min)',
          sets: 1,
          reps: '5 minuta',
          isTimed: true,
          durationSeconds: 300,
          tempo: 'Lagano',
          restSeconds: 0,
          description: 'Kruženje gležnjevima, 15 Tibialis Raise i lagani hod.',
          backFriendlyTip: 'Nikad ne trči na hladne zglobove i stopala.',
          targetMuscles: ['Gležnjevi', 'Tibialis anterior', 'Kukovi'],
        },
        {
          id: 'run_main_distance',
          name: `Trčanje/hodanje ukupno ${runDistCalculated.toFixed(1)} km`,
          croatianName: `Progresivna distanca: ${runDistCalculated.toFixed(1)} km`,
          sets: 1,
          reps: `${runDistCalculated.toFixed(1)} km`,
          targetCount: Math.round(runDistCalculated * 1000),
          tempo: 'Konverzacijski tempo',
          restSeconds: 0,
          description: `Odradi ${runDistCalculated.toFixed(1)} km na mekšoj podlozi (staza/trava/asfalt s dobrim tenisicama).`,
          backFriendlyTip: 'Gazi sredinom stopala bez teškog udaranja petom.',
          targetMuscles: ['Kardio', 'Noge'],
        },
      ],
      microExercises: [
        {
          id: 'run_micro_600m',
          name: 'Brzi kardio blok: Aktivacija + 600m laganog hoda/trčanja',
          croatianName: 'Micro Kardio: 2 min zagrijavanja + 5 min laganog hoda/trčanja (~600 m)',
          sets: 1,
          reps: '7 min (~600 m)',
          targetCount: 420,
          isTimed: true,
          durationSeconds: 420,
          tempo: 'Lagan konverzacijski ritam',
          restSeconds: 0,
          description: '15 Tibialis Raise za potkoljenicu pa 5 minuta laganog trčanja-hodanja po ravnom.',
          backFriendlyTip: 'Kratki impuls cirkulacije bez umaranja stopala i kuka.',
          targetMuscles: ['Kardio', 'Tibialis anterior', 'Noge'],
        },
      ],
    },

    // 10. IZOMETRIJA (Skalirana iz Benchmarka + Yoga Block Chest Crush!)
    {
      id: 'isometrics_wall_and_towel_power',
      dateKey: '',
      title: 'Izometrija Snaga: Gornja Leđa, Prsa (Blok) & Zid',
      type: 'isometrics',
      typeLabel: 'Izometrija',
      tagline: `Wall Sit (${scale.wallSitWorkSec}s), Veslanje ručnikom (${scale.pullHoldSec}s), Yoga Block Stisak & Podni most`,
      durationMin: 20,
      intensity: 'Umjeren',
      level: pLevel,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['upper_back', 'chest', 'arms', 'quads'] as MuscleGroupKey[],
      description: 'Najsigurnija metoda snage s nula udara na zglobove — spaja gornja leđa i biceps (ručnik + podni most), prsa (yoga blok) i noge (zidni čučanj), sve točno skalirano iz tvog Benchmarka!',
      dadTip: 'Trebaš samo ručnik, yoga blok i zid. Noge možeš ujutro, a blok za gornji dio tijela popodne.',
      exercises: isometricExercises,
      microExercises: [
        { ...isometricExercises[1], sets: 2 },
        { ...isometricExercises[2], sets: 2 },
      ],
      sections: [
        {
          id: 'sec_iso_1',
          title: 'Sekcija 1: Noge & Prsa (Wall Sit & Yoga Block Stisak)',
          recommendedTime: 'Jutarnji odmor (9 min)',
          exercises: [isometricExercises[0], isometricExercises[2]],
        },
        {
          id: 'sec_iso_2',
          title: 'Sekcija 2: Gornja leđa & Biceps bez sprava (Ručnik & Laktovi)',
          recommendedTime: 'Popodnevni odmor (10 min)',
          exercises: [isometricExercises[1], isometricExercises[3]],
        },
      ],
    },

    // 11. ANIMAL FLOW & BJJ PRIMAL FLOW
    {
      id: 'animal_flow_primal_foundations',
      dateKey: '',
      title: 'Animal Flow: BJJ Primal Kretanje & Trup',
      type: 'animal_flow',
      typeLabel: 'Animal Flow & BJJ',
      tagline: 'Medvjed, Rakov most, BJJ Sit-out, Škorpion & Val kralježnice',
      durationMin: 22,
      intensity: 'Umjeren',
      level: afLevel,
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['core', 'shoulders', 'mobility', 'upper_back'] as MuscleGroupKey[],
      description: 'Zabavni podni pokreti inspirirani životinjskim kretnjama i BJJ-om. Nula aksijalnog pritiska na diskove, a gradi stabilnost ramena i gornjih leđa (Crab Reach), otvara prsni koš i ublažava ukočenost od spondiloartritisa.',
      dadTip: 'Radi bos na yoga strunjači. U Tata Modu podijeljeno je u dvije lagane sekcije po 10 min!',
      exercises: afExercises,
      microExercises: [
        { ...afExercises[0], sets: 2, durationSeconds: Math.min(35, scale.beastHoldSec), reps: `${Math.min(35, scale.beastHoldSec)} sekundi`, targetCount: Math.min(35, scale.beastHoldSec) },
        { ...afExercises[1], sets: 2 },
      ],
      sections: [
        {
          id: 'sec_af_1',
          title: 'Sekcija 1: Stabilnost i otvaranje (Medvjed & Rakov most)',
          recommendedTime: 'Jutro (cca 10 min)',
          exercises: afExercises.slice(0, 2),
        },
        {
          id: 'sec_af_2',
          title: 'Sekcija 2: BJJ Flow & Dekompresija (Sit-Out, Škorpion & Val)',
          recommendedTime: 'Popodne ili predvečer (cca 10 min)',
          exercises: afExercises.slice(2),
        },
      ],
    },

    // 12. DNEVNI IZAZOV: STOTKA SKLEKOVA NA RUČKAMA + PROTUTIP ZA GORNJA LEĐA
    {
      id: 'challenge_pushup_centurion',
      dateKey: '',
      title: `Dnevni Izazov: ${pushupChallengeCount} Sklekova (Ručke) & Gornja Leđa`,
      type: 'challenge',
      typeLabel: 'Dnevni Izazov',
      tagline: `Skupi ${pushupChallengeCount} sklekova na ručkama kroz dan + obavezni balans za gornja leđa`,
      durationMin: 20,
      intensity: 'Umjeren',
      level: Math.round(pushupChallengeCount / 20),
      isSplitFriendly: true,
      isMandatoryBackRoutine: false,
      progressionSummary: scale.summaryTagline,
      muscleGroups: ['chest', 'arms', 'upper_back'] as MuscleGroupKey[],
      description: `Skupi ukupno ${pushupChallengeCount} sklekova na ručkama kroz dan (u serijama od ~${scale.pushWorkingReps} pon.) i nakon svake 2. serije odradi W-T povlačenja lopatica kako ramena ne bi vukla naprijed!`,
      dadTip: 'Zabilježi svaku seriju tapkanjem na brojač kad god uhvatiš 60 sekundi pauze.',
      exercises: [
        {
          id: 'chal_pushups',
          name: 'Sklekovi na ručkama u serijama kroz dan',
          croatianName: `Dnevni akumulirani sklekovi na ručkama (${pushupChallengeCount} ukupno)`,
          sets: 10,
          reps: `${pushupChallengeCount} ukupno (serije po ~${scale.pushWorkingReps})`,
          targetCount: pushupChallengeCount,
          isTotalDailyTarget: true,
          tempo: scale.pushTempo,
          restSeconds: 60,
          description: `Ukupno ${pushupChallengeCount} sklekova na ručkama u manjim, čistim serijama (po ~${scale.pushWorkingReps} pon.) kroz cijeli dan.`,
          backFriendlyTip: 'Ručke štite zapešća, a stisnut gluteus i donji trbuh drže kralježnicu ravnom.',
          targetMuscles: ['Prsa', 'Triceps', 'Trup'],
          progressionNote: `Preporučena serija: ~${scale.pushWorkingReps} pon. (Benchmark ${scale.effectiveMaxPushups})`,
        },
        {
          id: 'chal_scapular_balance',
          name: 'W-T Povlačenje lopatica na podu (50 ukupno)',
          croatianName: 'Protuteža sklekovima: 50 W-T povlačenja za gornja leđa',
          sets: 5,
          reps: '50 ukupno (5x10)',
          targetCount: 50,
          isTotalDailyTarget: true,
          tempo: '2s stisak lopatica',
          restSeconds: 45,
          description: 'Lezi na prsa na strunjaču i povlači laktove u slovo W pa T uz 2s stiska lopatica. Sprječava zaobljenje ramena nakon velikog broja sklekova.',
          backFriendlyTip: 'Čuva balans između prsa i međulopatične regije bez sprava.',
          targetMuscles: ['Romboidi', 'Srednji trapez', 'Stražnje rame', 'Gornja leđa'],
        },
      ],
      microExercises: [
        {
          id: 'chal_pushups_micro',
          name: 'Brze serije sklekova na ručkama (2x10)',
          croatianName: `Brzi sklekovi na ručkama (2x${Math.min(12, scale.pushWorkingReps)})`,
          sets: 2,
          reps: `${Math.min(12, scale.pushWorkingReps)} ponavljanja`,
          targetCount: Math.min(12, scale.pushWorkingReps),
          tempo: 'Kontrolirano',
          restSeconds: 45,
          description: 'Dvije brze, čiste serije sklekova na ručkama ili rubu kauča.',
          backFriendlyTip: 'Neutralna zapešća i čvrsti trup.',
          targetMuscles: ['Prsa', 'Trup'],
        },
        {
          id: 'chal_scapular_micro',
          name: 'Brzo W-T povlačenje lopatica (2x10)',
          croatianName: 'Protuteža za gornja leđa: W-T povlačenje (2x10)',
          sets: 2,
          reps: '10 ponavljanja',
          targetCount: 10,
          tempo: '2s stisak lopatica',
          restSeconds: 45,
          description: 'Lezi na prsa i povuci laktove u slovo W i T za balans gornjih leđa.',
          backFriendlyTip: 'Sprječava zaobljenje ramena.',
          targetMuscles: ['Romboidi', 'Gornja leđa'],
        },
      ],
    },

    // 13. SPINE & HIP RESILIENCE (Skaliran + Side Bend!)
    scaledSpineHipTemplate,

    // 14. RECOVERY CHOICE
    {
      ...RECOVERY_CHOICE_TEMPLATE,
      muscleGroups: ['mobility'] as MuscleGroupKey[],
    },

    // 15. MJESEČNI BENCHMARK TEST
    {
      ...BENCHMARK_WORKOUT_TEMPLATE,
      muscleGroups: ['chest', 'upper_back', 'core', 'quads'] as MuscleGroupKey[],
    },

    // 16-21. TATAFIT 2.0 FAZA 3: ROLLING STRENGTH A/B/C/D & ODVOJENI HIP / SPINE PROGRAMI
    ...buildPhase3Workouts({
      spineHipExercises: SPINE_HIP_RESILIENCE_EXERCISES,
      calisthenicsLevel: pLevel,
      benchmarkHistory: progression.benchmarkHistory,
    }),
  ];

  return rawWorkouts.map(enrichWorkoutWithMetadata);
}

type MuscleCategory =
  | 'upper_back'
  | 'chest_push'
  | 'core'
  | 'legs_hips'
  | 'cardio'
  | 'mobility';

function detectExerciseFamily(ex: ExerciseItem): string {
  const id = (ex.id || '').toLowerCase();
  const txt = `${ex.name || ''} ${ex.croatianName || ''}`.toLowerCase();

  if (id.includes('side_bend') || txt.includes('side bend') || txt.includes('bočni otklon')) {
    return 'side_bend';
  }
  if (id.includes('biceps') || txt.includes('biceps')) {
    return 'biceps_towel';
  }
  if (id.includes('triceps') || txt.includes('triceps') || txt.includes('propadanj')) {
    return 'triceps_dips';
  }
  if (id.includes('pike') || txt.includes('pike')) {
    return 'pike_pushup';
  }
  if (id.includes('chest_crush') || txt.includes('yoga blok') && txt.includes('prsa')) {
    return 'chest_squeeze';
  }
  if (id.includes('wall_angels') || txt.includes('wall angel') || txt.includes('zidni anđel')) {
    return 'wall_angels';
  }
  if (id.includes('dead_bug') || id.includes('deadbug') || txt.includes('dead bug') || txt.includes('mrtvi kukac')) {
    return 'dead_bug';
  }
  if (id.includes('trap_raise') || id.includes('scapular_balance') || id.includes('scapular_micro') || id.includes('upper_back_wt') || id.includes('prone_wt') || txt.includes('w-t') || txt.includes('y-w')) {
    return 'prone_wt';
  }
  if (id.includes('band_seated_row') || (txt.includes('veslanje') && txt.includes('trak'))) {
    return 'band_seated_row';
  }
  if (id.includes('band_overhead_pull') || (txt.includes('povlačenje iznad glave') && txt.includes('trak'))) {
    return 'band_overhead_pull_apart';
  }
  if (id.includes('band_face_pull') || txt.includes('face pull')) {
    return 'band_face_pull';
  }
  if (id.includes('band_pull_apart') || txt.includes('pull-apart') || txt.includes('razvlačenje trake')) {
    return 'band_pull_apart';
  }
  if (id.includes('band_biceps') || (txt.includes('biceps') && txt.includes('trak'))) {
    return 'band_biceps_curl';
  }
  if (id.includes('towel_row') || id.includes('towel_pull') || txt.includes('veslanje ručnik')) {
    return 'towel_row';
  }
  if (id.includes('elbow_back') || id.includes('elbow_row') || txt.includes('most laktovima') || txt.includes('elbow')) {
    return 'elbow_row';
  }
  if (id.includes('wall_overhead') || txt.includes('guranje zida')) {
    return 'wall_overhead_push';
  }
  if (id.includes('side_plank') || txt.includes('bočni plank')) {
    return 'side_plank';
  }
  if (id.includes('plank') || txt.includes('plank')) {
    return 'forearm_plank';
  }
  if (id.includes('bird_dog') || txt.includes('bird dog') || txt.includes('ptica-pas')) {
    return 'bird_dog';
  }
  if (id.includes('beast_hold') || txt.includes('medvjeđ')) {
    return 'beast_hold';
  }
  if (id.includes('crab_reach') || txt.includes('rakov most')) {
    return 'crab_reach';
  }
  if (id.includes('glute_bridge') || txt.includes('glute bridge') || txt.includes('most za gluteus')) {
    return 'glute_bridge';
  }
  if (id.includes('wall_sit') || txt.includes('wall sit') || txt.includes('zidni čučanj')) {
    return 'wall_sit';
  }
  if (id.includes('split_squat') || txt.includes('split squat') || txt.includes('iskorak')) {
    return 'split_squat';
  }
  if (id.includes('step_up') || id.includes('stepup') || txt.includes('step-up') || txt.includes('step up')) {
    return 'reverse_step_up';
  }
  if (id.includes('tibialis') || txt.includes('tibialis')) {
    return 'tibialis_raise';
  }
  if (id.includes('jefferson') || txt.includes('jefferson')) {
    return 'jefferson_curl';
  }
  if (id.includes('cat_cow') || txt.includes('mačka-krava')) {
    return 'cat_cow_segmental';
  }
  if (id.includes('open_book') || txt.includes('open book')) {
    return 'open_book';
  }
  if (id.includes('pushup') || txt.includes('sklek')) {
    return 'pushup';
  }
  if (id.includes('sb_') || txt.includes('shadow')) {
    return 'shadow_boxing';
  }
  return id;
}

function detectMuscleCategory(ex: ExerciseItem): MuscleCategory {
  const family = detectExerciseFamily(ex);
  const muscles = (ex.targetMuscles || []).join(' ').toLowerCase();
  const id = (ex.id || '').toLowerCase();

  if (family === 'jefferson_curl' || family === 'cat_cow_segmental' || family === 'open_book') {
    return 'mobility';
  }

  if (
    family === 'band_seated_row' ||
    family === 'band_overhead_pull_apart' ||
    family === 'band_face_pull' ||
    family === 'band_pull_apart' ||
    family === 'band_biceps_curl' ||
    family === 'wall_angels' ||
    family === 'prone_wt' ||
    family === 'towel_row' ||
    family === 'elbow_row' ||
    family === 'wall_overhead_push' ||
    muscles.includes('romboidi') ||
    muscles.includes('gornja leđa') ||
    muscles.includes('trapez') ||
    muscles.includes('latissimus')
  ) {
    return 'upper_back';
  }

  if (
    family === 'pushup' ||
    muscles.includes('prsa') ||
    muscles.includes('prsni') ||
    muscles.includes('triceps')
  ) {
    return 'chest_push';
  }

  if (
    family === 'dead_bug' ||
    family === 'bird_dog' ||
    family === 'forearm_plank' ||
    family === 'side_plank' ||
    family === 'beast_hold' ||
    muscles.includes('transversus') ||
    muscles.includes('duboki tr') ||
    muscles.includes('quadratus') ||
    muscles.includes('kosi trbušni')
  ) {
    return 'core';
  }

  if (
    family === 'glute_bridge' ||
    family === 'wall_sit' ||
    family === 'split_squat' ||
    family === 'reverse_step_up' ||
    family === 'tibialis_raise' ||
    muscles.includes('kvadriceps') ||
    muscles.includes('gluteus') ||
    muscles.includes('zadnja loža') ||
    muscles.includes('tibialis') ||
    muscles.includes('koljena') ||
    muscles.includes('gležnj')
  ) {
    return 'legs_hips';
  }

  if (
    id.startsWith('sb_') ||
    id.startsWith('walk_') ||
    id.startsWith('run_') ||
    muscles.includes('kardio') ||
    muscles.includes('cirkulacija')
  ) {
    return 'cardio';
  }

  return 'mobility';
}

interface PoolExerciseTemplate {
  familyKey: string;
  categories: MuscleCategory[];
  build: (base: ExerciseItem) => ExerciseItem;
}

const ALTERNATIVE_EXERCISE_POOL: PoolExerciseTemplate[] = [
  // --- GORNJA LEĐA, POVLAČENJE SNAGE (OTVORENA TRAKA) & LOPATICE ---
  {
    familyKey: 'band_seated_row',
    categories: ['upper_back'],
    build: (base) => ({
      id: `${base.id}_alt_band_seated_row`,
      name: 'Sjedeće veslanje otvorenom elastičnom trakom',
      croatianName: 'Veslanje elastičnom trakom u sjedu (12-15 sporih pon.)',
      sets: base.sets,
      reps: '12-15 ponavljanja',
      targetCount: 15,
      tempo: '2s povlačenje, 2s pauza u kontrakciji, 3s vraćanje',
      restSeconds: base.restSeconds || 45,
      description:
        'Sjedi na strunjaču uspravnih leđa, prebaci otvorenu elastičnu traku preko stopala (omotaš krajeve oko dlanova za jaču tenziju) i povlači laktove uz rebra snažno spajajući lopatice.',
      backFriendlyTip:
        'Pravo koncentrično horizontalno povlačenje koje rasterećuje donja leđa i kukove te jača latissimus, romboide i biceps.',
      targetMuscles: ['Latissimus', 'Romboidi', 'Srednji trapez', 'Biceps'],
    }),
  },
  {
    familyKey: 'band_overhead_pull_apart',
    categories: ['upper_back', 'mobility'],
    build: (base) => ({
      id: `${base.id}_alt_band_overhead_pull_apart`,
      name: 'Razvlačenje trake iznad glave (Overhead Band Pull-Apart)',
      croatianName: 'Razvlačenje otvorene trake iznad glave za lopatice (12-15 pon.)',
      sets: base.sets,
      reps: '12-15 ponavljanja',
      targetCount: 15,
      tempo: '2s spuštanje laktova prema rebrima, 2s zadrška, 3s gore',
      restSeconds: base.restSeconds || 45,
      description:
        'Stani ili sjedi uspravno sa stisnutim trbuhom. Drži otvorenu elastičnu traku iznad glave u obje ruke (bez sidrišta), razvlači je u stranu i spuštaj laktove prema dolje ispred prsa bez izvijanja lumbalnog dijela.',
      backFriendlyTip:
        'Sigurna kućna vježba bez sidrišta za kontrolu lopatica i donji trapez (nije zamjena za puno vertikalno povlačenje na šipci).',
      targetMuscles: ['Donji trapez', 'Stražnje rame', 'Romboidi', 'Torakalna kontrola'],
    }),
  },
  {
    familyKey: 'band_face_pull',
    categories: ['upper_back', 'mobility'],
    build: (base) => ({
      id: `${base.id}_alt_band_face_pull`,
      name: 'Band Face Pull (Zahtijeva sigurno sidrište)',
      croatianName: 'Face Pull trakom na fiksnom sidrištu (15 pon.)',
      sets: base.sets,
      reps: '15 ponavljanja',
      targetCount: 15,
      tempo: '2s povlačenje prema čelu uz vanjsku rotaciju, 2s stisak',
      restSeconds: base.restSeconds || 40,
      description:
        'Usidri otvorenu traku na provjereno fiksno sidrište (door anchor ili stabilni stup) u visini lica i povlači krajeve prema ušima/čelu tako da palčevi pokazuju unazad i laktovi ostanu u visini ramena.',
      backFriendlyTip:
        'Izvoditi isključivo uz sigurno sidrište. Bez sidrišta koristiti Band Pull-Apart.',
      targetMuscles: ['Stražnje rame', 'Vanjski rotatori ramena', 'Romboidi', 'Srednji trapez'],
    }),
  },
  {
    familyKey: 'band_pull_apart',
    categories: ['upper_back', 'mobility'],
    build: (base) => ({
      id: `${base.id}_alt_band_pull_apart`,
      name: 'Band Pull-Apart (Razvlačenje trake ispred prsa)',
      croatianName: 'Razvlačenje elastične trake za lopatice i držanje (15-20 pon.)',
      sets: base.sets,
      reps: '15-20 ponavljanja',
      targetCount: 18,
      tempo: '2s otvaranje, 1s stisak lopatica, 3s kontrolirani povratak',
      restSeconds: base.restSeconds || 40,
      description:
        'Stani uspravno, ispruži ruke ispred prsa držeći otvorenu traku dlanovima prema gore ili neutralno. Razvlači traku u stranu dok ne dotakne prsa bez podizanja ramena prema ušima.',
      backFriendlyTip:
        'Odlična kontrola lopatica i otvaranje prsnog koša bez naprezanja donjih leđa.',
      targetMuscles: ['Romboidi', 'Srednji trapez', 'Stražnje rame'],
    }),
  },
  {
    familyKey: 'band_biceps_curl',
    categories: ['upper_back', 'chest_push'],
    build: (base) => ({
      id: `${base.id}_alt_band_biceps_curl`,
      name: 'Biceps pregib otvorenom elastičnom trakom',
      croatianName: 'Biceps pregib elastičnom trakom pod stopalima (12-15 pon.)',
      sets: base.sets,
      reps: '12-15 ponavljanja',
      targetCount: 14,
      tempo: '2s gore, 1s stisak na vrhu, 3s sporo spuštanje',
      restSeconds: base.restSeconds || 40,
      description:
        'Stani ili sjedi sa stopalima na sredini otvorene elastične trake. Laktove drži uz rebra i kontrolirano pregibaj podlaktice prema ramenima bez njihanja trupom.',
      backFriendlyTip:
        'Kontrolirani otpor za biceps i podlaktice uz potpuno mirnu kralježnicu.',
      targetMuscles: ['Biceps', 'Podlaktice'],
    }),
  },
  {
    familyKey: 'towel_row',
    categories: ['upper_back'],
    build: (base) => ({
      id: `${base.id}_alt_towel_row`,
      name: 'Izometričko veslanje ručnikom u sjedu',
      croatianName: 'Izometričko veslanje ručnikom za gornja leđa (35-40s)',
      sets: base.sets,
      reps: '35-40 sekundi',
      targetCount: 40,
      isTimed: true,
      durationSeconds: 40,
      tempo: 'Snažno povlačenje laktova unazad',
      restSeconds: base.restSeconds || 35,
      description:
        'Sjedi na pod ispruženih nogu, prebaci čvrst ručnik preko stopala i povuci laktove snažno uz tijelo spajajući lopatice.',
      backFriendlyTip:
        'Aktivira romboide, srednji trapez i latissimus bez ikakvih sprava i uz 100% mirna donja leđa.',
      targetMuscles: ['Gornja leđa', 'Romboidi', 'Latissimus', 'Stražnje rame'],
    }),
  },
  {
    familyKey: 'elbow_row',
    categories: ['upper_back', 'chest_push'],
    build: (base) => ({
      id: `${base.id}_alt_elbow_row`,
      name: 'Podni most laktovima (Supine Elbow Drive)',
      croatianName: 'Podni most laktovima za gornja leđa (35 sekundi)',
      sets: base.sets,
      reps: '35 sekundi',
      targetCount: 35,
      isTimed: true,
      durationSeconds: 35,
      tempo: 'Kontinuirani pritisak laktovima u pod',
      restSeconds: base.restSeconds || 35,
      description:
        'Lezi na leđa savijenih koljena, pritisni laktove i stražnja ramena u pod te odigni prsni koš spajajući lopatice.',
      backFriendlyTip:
        'Odlično jača međulopatične mišiće i stražnje rame bez ikakvog opterećenja vratne ili lumbalne kralježnice.',
      targetMuscles: ['Romboidi', 'Srednji trapez', 'Gornja leđa', 'Stražnje rame'],
    }),
  },
  {
    familyKey: 'prone_wt',
    categories: ['upper_back'],
    build: (base) => ({
      id: `${base.id}_alt_prone_wt`,
      name: 'Ležeće W-T povlačenje lopatica (Prone W-T)',
      croatianName: 'W-T povlačenje lopatica na prsima (12 ponavljanja)',
      sets: base.sets,
      reps: '12 ponavljanja',
      targetCount: 12,
      tempo: '2s snažan stisak lopatica na vrhu',
      restSeconds: base.restSeconds || 35,
      description:
        'Lezi na prsa s čelom na smotanom ručniku. Odvoji ruke od poda i povlači laktove u slovo W pa u slovo T uz čvrst stisak lopatica.',
      backFriendlyTip:
        'Izravno cilja srednji/donji trapez i romboide te popravlja pogrbljeno držanje od nošenja bebe.',
      targetMuscles: ['Srednji i donji trapez', 'Romboidi', 'Gornja leđa'],
    }),
  },
  {
    familyKey: 'wall_angels',
    categories: ['upper_back', 'mobility'],
    build: (base) => ({
      id: `${base.id}_alt_wall_angels`,
      name: 'Wall Angels (Klizanje podlakticama uz zid)',
      croatianName: 'Zidni anđeli za gornja leđa i torakalni dio (10 reps)',
      sets: base.sets,
      reps: '10 ponavljanja',
      targetCount: 10,
      tempo: '3s gore, 3s dolje',
      restSeconds: base.restSeconds || 30,
      description:
        'Leđa i potiljak uz zid, klizi podlakticama iz W u Y poziciju držeći lopatice spuštenima.',
      backFriendlyTip:
        'Otvara prsa i jača donji trapez te vanjske rotatore bez opterećenja kukova i stopala.',
      targetMuscles: ['Romboidi', 'Donji trapez', 'Gornja leđa', 'Torakalna kralježnica'],
    }),
  },
  {
    familyKey: 'wall_overhead_push',
    categories: ['upper_back'],
    build: (base) => ({
      id: `${base.id}_alt_wall_overhead`,
      name: 'Izometričko guranje zida dlanovima prema gore',
      croatianName: 'Guranje zida iznad glave za donji trapez (35 sekundi)',
      sets: base.sets,
      reps: '35 sekundi',
      targetCount: 35,
      isTimed: true,
      durationSeconds: 35,
      tempo: 'Stabilan pritisak prema gore bez izvijanja leđa',
      restSeconds: base.restSeconds || 35,
      description:
        'Stani leđima uz zid, podigni ruke u Y poziciju i pritisni dlanove o zid gurajući prema gore uz stisnut trbuh.',
      backFriendlyTip:
        'Aktivira donji trapez i stabilizatore lopatice s potpuno neutralnom kralježnicom.',
      targetMuscles: ['Donji trapez', 'Serratus anterior', 'Gornja leđa'],
    }),
  },

  // --- PRSA / GURANJE ---
  {
    familyKey: 'incline_pushup',
    categories: ['chest_push'],
    build: (base) => ({
      id: `${base.id}_alt_incline_pushup`,
      name: 'Sklekovi s povišenja (kauč / zid)',
      croatianName: 'Kontrolirani sklekovi s povišenja (10-12 ponavljanja)',
      sets: base.sets,
      reps: '10-12 ponavljanja',
      targetCount: 12,
      tempo: '3s spuštanje, čvrsti trup',
      restSeconds: base.restSeconds || 40,
      description:
        'Postavi dlanove na stabilan rub kauča ili stola. Spuštaj prsa kontrolirano s laktovima pod ~45° uz tijelo.',
      backFriendlyTip:
        'Smanjuje opterećenje na ramena i donji dio leđa uz punu aktivaciju prsnih mišića i tricepsa.',
      targetMuscles: ['Prsa', 'Triceps', 'Prednje rame'],
    }),
  },
  {
    familyKey: 'chest_squeeze',
    categories: ['chest_push'],
    build: (base) => ({
      id: `${base.id}_alt_chest_squeeze`,
      name: 'Izometrički stisak yoga bloka ispred prsa',
      croatianName: 'Izometričko stiskanje yoga bloka za prsa i ruke (35s)',
      sets: base.sets,
      reps: '35 sekundi',
      targetCount: 35,
      isTimed: true,
      durationSeconds: 35,
      tempo: 'Kontinuirani maksimalni stisak',
      restSeconds: base.restSeconds || 35,
      description:
        'Stavi yoga blok između dlanova ispred sredine prsa, spusti ramena dolje i snažno stišći blok dlan o dlan.',
      backFriendlyTip:
        'Cilja prsa, ramena i triceps s nula stresa na zapešća i donja leđa.',
      targetMuscles: ['Prsni mišići', 'Prednje rame', 'Triceps'],
    }),
  },
  {
    familyKey: 'triceps_dips',
    categories: ['chest_push'],
    build: (base) => ({
      id: `${base.id}_alt_triceps_dips`,
      name: 'Triceps propadanja na rubu kauča',
      croatianName: 'Triceps propadanja na kauču (10-12 ponavljanja)',
      sets: base.sets,
      reps: '10-12 ponavljanja',
      targetCount: 12,
      tempo: '2s spuštanje do 90°, čist potisak',
      restSeconds: base.restSeconds || 45,
      description:
        'Dlanovi na stabilan rub kauča, prsa otvorena, spuštaj se kontrolirano do 90° u laktovima pa snažno ispruži ruke.',
      backFriendlyTip:
        'Izolira triceps bez opterećenja nogu ili donjih leđa.',
      targetMuscles: ['Triceps', 'Prednje rame', 'Prsa'],
    }),
  },
  {
    familyKey: 'biceps_towel',
    categories: ['upper_back', 'chest_push'],
    build: (base) => ({
      id: `${base.id}_alt_biceps_towel`,
      name: 'Biceps pregib ručnikom uz otpor noge',
      croatianName: 'Sjedeći biceps pregib ručnikom (10 sporih pon.)',
      sets: base.sets,
      reps: '10 ponavljanja',
      targetCount: 10,
      tempo: '2s gore protiv otpora, 3s dolje',
      restSeconds: base.restSeconds || 45,
      description:
        'Sjedi na kauč ili strunjaču, provuci ručnik ispod stopala/bedra i povlači podhvatom dok nogom daješ kontrolirani otpor.',
      backFriendlyTip:
        'Čista snaga bicepsa i podlaktica u sjedu bez utega i bez opterećenja kralježnice.',
      targetMuscles: ['Biceps', 'Podlaktice', 'Gornja leđa'],
    }),
  },
  {
    familyKey: 'side_bend',
    categories: ['core', 'mobility'],
    build: (base) => ({
      id: `${base.id}_alt_side_bend`,
      name: 'Kontrolirani Side Bend (Bočni otklon kralježnice)',
      croatianName: 'Side Bend bočni otklon za QL i kose trbušne (10 po strani)',
      sets: base.sets,
      reps: '10 po strani',
      targetCount: 10,
      tempo: '3s u stranu, 2s povratak',
      restSeconds: base.restSeconds || 40,
      description:
        'Uspravno ili u visokom kleku na strunjači klizi jednom rukom niz bedro u čisti bočni otklon bez naginjanja naprijed.',
      backFriendlyTip:
        'Jača quadratus lumborum (QL) i mobilizira bočni zid prsnog koša bez utega.',
      targetMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići', 'Torakalna kralježnica'],
    }),
  },

  // --- DUBOKI TRUP & STABILNOST ---
  {
    familyKey: 'bird_dog',
    categories: ['core', 'mobility'],
    build: (base) => ({
      id: `${base.id}_alt_bird_dog`,
      name: 'Bird Dog (Ptica-pas na sve četiri)',
      croatianName: 'Ptica-pas s kontrolom zdjelice (8 po strani)',
      sets: base.sets,
      reps: '8 po strani (16 ukupno)',
      targetCount: 16,
      tempo: '2s zadrška na vrhu',
      restSeconds: base.restSeconds || 35,
      description:
        'Na sve četiri ispruži suprotnu ruku i nogu u ravnu liniju bez rotiranja zdjelice.',
      backFriendlyTip:
        'Gradi stabilnost dubokog trupa, erektora kralježnice i gluteusa bez fleksije kralježnice.',
      targetMuscles: ['Transversus abdominis', 'Erektori kralježnice', 'Gluteus'],
    }),
  },
  {
    familyKey: 'forearm_plank',
    categories: ['core', 'chest_push'],
    build: (base) => ({
      id: `${base.id}_alt_plank`,
      name: 'Plank izdržaj na podlakticama',
      croatianName: 'Plank izdržaj na podlakticama (35-40 sekundi)',
      sets: base.sets,
      reps: '35-40 sekundi',
      targetCount: 40,
      isTimed: true,
      durationSeconds: 40,
      tempo: 'Čvrsta statika',
      restSeconds: base.restSeconds || 40,
      description:
        'Laktovi ispod ramena, tijelo u ravnoj liniji. Stisni gluteus i duboki trbuh kako donja leđa ne bi propadala.',
      backFriendlyTip:
        'Drži kralježnicu neutralnom uz aktivaciju kompletnog prednjeg i dubokog trupa.',
      targetMuscles: ['Transversus abdominis', 'Duboki trup', 'Ramena'],
    }),
  },
  {
    familyKey: 'side_plank',
    categories: ['core'],
    build: (base) => ({
      id: `${base.id}_alt_side_plank`,
      name: 'Bočni plank na podlaktici',
      croatianName: 'Bočni plank (30s po strani)',
      sets: base.sets,
      reps: '30s po strani',
      targetCount: 30,
      isTimed: true,
      durationSeconds: 30,
      tempo: 'Stabilna bočna linija',
      restSeconds: base.restSeconds || 35,
      description:
        'Lakat točno ispod ramena, podigni kukove u ravnu liniju bez propadanja zdjelice.',
      backFriendlyTip:
        'Jača quadratus lumborum i bočne stabilizatore bez kompresije kralježaka.',
      targetMuscles: ['Quadratus lumborum', 'Kosi trbušni mišići', 'Gluteus medius'],
    }),
  },
  {
    familyKey: 'dead_bug',
    categories: ['core'],
    build: (base) => ({
      id: `${base.id}_alt_deadbug`,
      name: 'Dead Bug (Mrtvi kukac s kontrolom leđa)',
      croatianName: 'Mrtvi kukac (12 ponavljanja s kontrolom)',
      sets: base.sets,
      reps: '12 ponavljanja',
      targetCount: 12,
      tempo: 'Polagano s 1s zadrške',
      restSeconds: base.restSeconds || 30,
      description:
        'Lezi na leđa, zalijepi donji dio leđa za pod i naizmjenično spuštaj suprotnu ruku i nogu.',
      backFriendlyTip:
        'Zlatni standard za stabilizaciju lumbalnog dijela i SI zglobova.',
      targetMuscles: ['Transversus abdominis', 'Duboki trup'],
    }),
  },
  {
    familyKey: 'beast_hold',
    categories: ['core', 'cardio'],
    build: (base) => ({
      id: `${base.id}_alt_beast_hold`,
      name: 'Beast Hold (Medvjeđi stav na prstima)',
      croatianName: 'Medvjeđi stav — koljena 2 cm od poda (35s)',
      sets: base.sets,
      reps: '35 sekundi',
      targetCount: 35,
      isTimed: true,
      durationSeconds: 35,
      tempo: 'Stabilna statika',
      restSeconds: base.restSeconds || 35,
      description:
        'Na sve četiri odvoji koljena za samo 2 cm od poda i zadrži ravan trup bez propadanja leđa.',
      backFriendlyTip:
        'Izvanredna stabilizacija trupa, ramena i kvadricepsa uz neutralnu kralježnicu.',
      targetMuscles: ['Transversus abdominis', 'Ramena', 'Kvadriceps'],
    }),
  },

  // --- NOGE / GLUTEUS / KUKOVI / STOPALA ---
  {
    familyKey: 'glute_bridge',
    categories: ['legs_hips'],
    build: (base) => ({
      id: `${base.id}_alt_glute_bridge`,
      name: 'Most za gluteus s pauzom',
      croatianName: 'Most za gluteus i zadnju ložu s 2s zadrške (15 reps)',
      sets: base.sets,
      reps: '15 ponavljanja',
      targetCount: 15,
      tempo: '2s stisak na vrhu',
      restSeconds: base.restSeconds || 35,
      description:
        'Lezi na leđa savijenih koljena, guraj kroz pete i stisni gluteuse na vrhu 2 sekunde.',
      backFriendlyTip:
        'Jača stražnji lanac i rasterećuje donja leđa i prednji dio kuka.',
      targetMuscles: ['Gluteus', 'Zadnja loža', 'Zdjelica'],
    }),
  },
  {
    familyKey: 'wall_sit',
    categories: ['legs_hips'],
    build: (base) => ({
      id: `${base.id}_alt_wall_sit`,
      name: 'Wall Sit (Zidni čučanj pod 90°)',
      croatianName: 'Zidni čučanj uz oslonac (35-40 sekundi)',
      sets: base.sets,
      reps: '35-40 sekundi',
      targetCount: 40,
      isTimed: true,
      durationSeconds: 40,
      tempo: 'Statika uz oslonac zida',
      restSeconds: base.restSeconds || 45,
      description:
        'Nasloni leđa ravno uz zid i spusti se do ugodnog kuta (do 90°), stopala blago vani ako kuku tako više godi.',
      backFriendlyTip:
        'Zid preuzima opterećenje s kralježnice, a kvadriceps i gluteus dobivaju snažan podražaj.',
      targetMuscles: ['Kvadriceps', 'Gluteus'],
    }),
  },
  {
    familyKey: 'tibialis_raise',
    categories: ['legs_hips', 'cardio'],
    build: (base) => ({
      id: `${base.id}_alt_tibialis`,
      name: 'Tibialis Raise uz zid',
      croatianName: 'Tibialis Raise za potkoljenicu i stopala (20 reps)',
      sets: base.sets,
      reps: '20 ponavljanja',
      targetCount: 20,
      tempo: '2s podizanje prstiju',
      restSeconds: base.restSeconds || 30,
      description:
        'Nasloni se leđima na zid, stopala 30 cm ispred sebe. Podiži prste stopala što više prema potkoljenici.',
      backFriendlyTip:
        'Jača prednju potkoljenicu i kontrolu stopala s nula opterećenja na leđa i kukove.',
      targetMuscles: ['Tibialis anterior', 'Gležnjevi', 'Kontrola stopala'],
    }),
  },
  {
    familyKey: 'reverse_step_up',
    categories: ['legs_hips'],
    build: (base) => ({
      id: `${base.id}_alt_step_up`,
      name: 'Niski Reverse Step-up (5-10 cm)',
      croatianName: 'Kontrolirani niski step-up s dodirom pete (12 po nozi)',
      sets: base.sets,
      reps: '12 po nozi',
      targetCount: 12,
      tempo: 'Sporo spuštanje',
      restSeconds: base.restSeconds || 40,
      description:
        'Stani na nisko povišenje od 5-10 cm i polagano spuštaj suprotnu petu do laganog dodira poda.',
      backFriendlyTip:
        'Gradi snagu oko koljena i kontrolu stopala uz minimalan pritisak na kuk.',
      targetMuscles: ['Kvadriceps', 'Koljena', 'Kontrola stopala'],
    }),
  },

  // --- KARDIO & MOBILNOST ---
  {
    familyKey: 'indoor_march',
    categories: ['cardio'],
    build: (base) => ({
      id: `${base.id}_alt_indoor_march`,
      name: 'Brzo koračanje u mjestu s radom ruku',
      croatianName: 'Kardio koračanje u stanu s aktivacijom ruku (3 min)',
      sets: base.sets,
      reps: '3 minute',
      targetCount: 180,
      isTimed: true,
      durationSeconds: 180,
      tempo: 'Ugodan kontinuirani ritam',
      restSeconds: 30,
      description:
        'Umjesto vanjske aktivnosti ili skakanja, odradi ritmično koračanje na tepihu s podizanjem koljena do ugodne visine.',
      backFriendlyTip:
        'Podiže puls i cirkulaciju bez udaraca na pete, stopala i kukove.',
      targetMuscles: ['Kardio', 'Listovi', 'Cirkulacija'],
    }),
  },
  {
    familyKey: 'open_book',
    categories: ['mobility', 'upper_back'],
    build: (base) => ({
      id: `${base.id}_alt_open_book`,
      name: 'Thoracic Open Book (Otvaranje prsa na boku)',
      croatianName: 'Open Book torakalna rotacija (8 po strani)',
      sets: base.sets,
      reps: '8 po strani',
      targetCount: 8,
      tempo: 'Polagano uz izdisaj',
      restSeconds: base.restSeconds || 30,
      description:
        'Na boku s koljenima pod 90° polako otvaraj gornju ruku i prsni koš prateći dlan pogledom.',
      backFriendlyTip:
        'Oslobađa ukočenost gornjih leđa i rebara dok donji dio kralježnice ostaje potpuno miran.',
      targetMuscles: ['Torakalna kralježnica', 'Gornja leđa', 'Prsni mišići'],
    }),
  },
  {
    familyKey: 'crab_reach',
    categories: ['mobility', 'upper_back'],
    build: (base) => ({
      id: `${base.id}_alt_crab_reach`,
      name: 'Crab Reach (Rakov most s otvaranjem)',
      croatianName: 'Rakov most s dosegom za prsa i gornja leđa (6 po strani)',
      sets: base.sets,
      reps: '6 po strani',
      targetCount: 12,
      tempo: '3s zadrška u dosegu',
      restSeconds: Math.max(45, base.restSeconds || 45),
      description:
        'Podigni kukove iz sjedećeg stava i dosegni dijagonalno iznad glave uz stabilno potporno rame.',
      backFriendlyTip:
        'Kombinira ekstenziju gornjih leđa, stražnjeg ramena i gluteusa bez kompresije diskova.',
      targetMuscles: ['Gornja leđa', 'Torakalna kralježnica', 'Gluteus'],
    }),
  },
  {
    familyKey: 'cat_cow_segmental',
    categories: ['mobility'],
    build: (base) => ({
      id: `${base.id}_alt_cat_cow`,
      name: 'Segmentna Mačka-Krava (Spinal Segmentation)',
      croatianName: 'Segmentna Mačka-Krava kralježak po kralježak (10 reps)',
      sets: base.sets,
      reps: '10 ultra-sporih ponavljanja',
      targetCount: 10,
      tempo: 'Spori val kroz kralješke uz disanje',
      restSeconds: Math.max(40, base.restSeconds || 40),
      description:
        'Na sve četiri polako pomiči kralježnicu segment po segment — od zdjelice prema lopaticama i glavi, pa natrag bez žurbe i bez forsiranja krajnje boli.',
      backFriendlyTip:
        'Sigurna rasterećena alternativa Jefferson Curlu kada osjetiš jutarnju ukočenost ili umor donjeg dijela leđa.',
      targetMuscles: ['Cijela kralježnica', 'Torakalna kralježnica', 'Lumbalni dio'],
    }),
  },
];

/**
 * Vraća 2-3 različite zamjenske vježbe koje ciljaju ISTU ili srodnu mišićnu skupinu,
 * pritom isključujući samu vježbu koja se mijenja kao i sve vježbe koje su već u današnjem treningu.
 */
export function getExerciseAlternatives(
  exercise: ExerciseItem,
  existingExercises: ExerciseItem[] = [],
  ownedEquipment: EquipmentId[] = DEFAULT_USER_EQUIPMENT
): ExerciseItem[] {
  const category = detectMuscleCategory(exercise);
  const usedFamilies = new Set<string>([
    detectExerciseFamily(exercise),
    ...existingExercises.map(detectExerciseFamily),
  ]);

  const buildIfCompatible = (item: PoolExerciseTemplate): ExerciseItem | null => {
    const built = enrichExerciseWithMetadata(item.build(exercise));
    if (!isExerciseCompatibleWithEquipment(built, ownedEquipment)) {
      return null;
    }
    return {
      ...built,
      restSeconds: built.restSeconds && built.restSeconds > 0 ? Math.max(40, built.restSeconds) : 45,
    };
  };

  const compatiblePool = ALTERNATIVE_EXERCISE_POOL.map(item => ({
    item,
    built: buildIfCompatible(item),
  })).filter((entry): entry is { item: PoolExerciseTemplate; built: ExerciseItem } => entry.built !== null);

  const sameCategoryMatches = compatiblePool.filter(
    ({ item }) => item.categories.includes(category) && !usedFamilies.has(item.familyKey)
  );

  // Ako je korisnik u treningu već imao većinu primarnih vježbi te kategorije,
  // dopuni s najbližom sigurnom kategorijom (npr. mobility za upper_back, core za chest_push/cardio)
  const fallbackCategoryMap: Record<MuscleCategory, MuscleCategory[]> = {
    upper_back: ['mobility', 'core'],
    chest_push: ['core', 'upper_back'],
    core: ['mobility', 'legs_hips'],
    legs_hips: ['core', 'mobility'],
    cardio: ['core', 'legs_hips'],
    mobility: ['upper_back', 'core'],
  };

  let results = [...sameCategoryMatches];
  if (results.length < 3) {
    for (const fallbackCat of fallbackCategoryMap[category]) {
      const extra = compatiblePool.filter(
        ({ item }) =>
          item.categories.includes(fallbackCat) &&
          !usedFamilies.has(item.familyKey) &&
          !results.some(r => r.item.familyKey === item.familyKey)
      );
      results = [...results, ...extra];
      if (results.length >= 3) break;
    }
  }

  return results.slice(0, 3).map(entry => entry.built);
}

/**
 * Ciljano zagrijavanje prilagođeno mišićnim skupinama i zglobovima današnjeg treninga.
 * Za lagano hodanje (10.000 koraka) i dane oporavka vraća null (nije potrebno zasebno zagrijavanje).
 */
export function getWorkoutWarmup(
  workoutType: WorkoutType,
  mode: TataWorkoutMode = 'standard'
): WorkoutWarmup | null {
  if (workoutType === 'walking_challenge' || workoutType === 'recovery_choice') {
    return null;
  }

  const fullWarmups: Record<string, WorkoutWarmup> = {
    benchmark: {
      title: 'Zagrijavanje za Mjesečni Benchmark',
      durationMinLabel: '3-4 min',
      targetFocus: 'Koljena, kukovi, ramena, lopatice & duboki trup',
      whyNote:
        'Prije maksimalnih testova (Wall Sit, Plank, Max Sklekovi, W-Hold) kratko podmaži zglobove i aktiviraj živčani sustav bez umaranja mišića.',
      steps: [
        {
          id: 'wu_bench_catcow',
          name: 'Mačka-Krava (Cat-Cow) na sve četiri',
          durationOrReps: '8 sporih ponavljanja',
          cue: 'Polagano podmazivanje cijele kralježnice i disanje u rebra.',
        },
        {
          id: 'wu_bench_shoulders',
          name: 'Kruženje ramenima + Scapular Push-ups (na koljenima ili zidu)',
          durationOrReps: '10 ponavljanja',
          cue: 'Zagrijava zapešća, ramena i lopatice za Max Sklekove i Prone W-Hold.',
        },
        {
          id: 'wu_bench_squats',
          name: 'Lagani polučučnjevi s otvaranjem kukova',
          durationOrReps: '10 ponavljanja',
          cue: 'Prokrvljuje kvadriceps i podmazuje koljena prije Wall Sita bez zamaranja.',
        },
        {
          id: 'wu_bench_prime',
          name: 'Kratki aktivacijski Plank + 3 lagana skleka',
          durationOrReps: '15s + 3 reps',
          durationSeconds: 20,
          cue: 'Budi živčano-mišićnu napetost — odmori 45-60s i kreni na Test 1!',
        },
      ],
    },

    back_bulletproof: {
      title: 'Zagrijavanje za Kralježnicu, Gornja Leđa & Kukove',
      durationMinLabel: '2-3 min',
      targetFocus: 'Kralježnica, zdjelica, lopatice & kukovi',
      whyNote:
        'Prije Jefferson Curla i stabilizacije trupa lagano zagrij kralješke, opusti tonus leđa i pripremi kukove.',
      steps: [
        {
          id: 'wu_back_breath',
          name: 'Dijafragmalno disanje + lagani nagibi zdjelice (Pelvic Tilts)',
          durationOrReps: '8 sporih ponavljanja',
          cue: 'Na leđima: nježno pritisni pa otpusti donja leđa uz duboki izdisaj.',
        },
        {
          id: 'wu_back_catcow',
          name: 'Lagana Mačka-Krava (Cat-Cow)',
          durationOrReps: '8 ponavljanja',
          cue: 'Podmazuje diskove i priprema kralježnicu za segmentni Jefferson Curl.',
        },
        {
          id: 'wu_back_circles',
          name: 'Kruženje kukovima i ramenima u stoju',
          durationOrReps: '30 sekundi',
          durationSeconds: 30,
          cue: 'Veliki opušteni krugovi ramenima unazad i nježni krugovi zdjelicom.',
        },
      ],
    },

    calisthenics: {
      title: 'Zagrijavanje za Gornji Dio Tijela & Ruke',
      durationMinLabel: '2-3 min',
      targetFocus: 'Zapešća, ramena, lopatice & laktovi',
      whyNote:
        'Prije dubokih sklekova na ručkama, Pike sklekova, tricepsa i bicepsa ručnikom dobro zagrij rameni pojas i laktove.',
      steps: [
        {
          id: 'wu_upper_wrists',
          name: 'Kruženje zapešćima, laktovima i ramenima unazad',
          durationOrReps: '40 sekundi',
          durationSeconds: 40,
          cue: 'Podmaži rameni zglob i pripremi laktove za potiske i pregibe.',
        },
        {
          id: 'wu_upper_scap',
          name: 'Stojeće W-T stiskanje lopatica + otvaranje prsa',
          durationOrReps: '12 ponavljanja',
          cue: 'Aktiviraj stražnje rame i romboide prije rada prsa i ramena.',
        },
        {
          id: 'wu_upper_push',
          name: '5 laganih sklekova na kauču ili zidu',
          durationOrReps: '5 ponavljanja',
          cue: 'Lagano zagrijavanje bez umaranja prije prve radne serije.',
        },
      ],
    },

    tabata: {
      title: 'Zagrijavanje za Tabatu (Bez skakanja)',
      durationMinLabel: '2-3 min',
      targetFocus: 'Puls, kukovi, ramena & duboki trup',
      whyNote:
        'Tabata kreće brzo u 20-sekundnim intervalima — podigni puls i razgibaj ramena i kukove prije prvog gonga.',
      steps: [
        {
          id: 'wu_tab_march',
          name: 'Živahno koračanje u mjestu + kruženje rukama',
          durationOrReps: '45 sekundi',
          durationSeconds: 45,
          cue: 'Postupno ubrzava rad srca bez udara na stopala.',
        },
        {
          id: 'wu_tab_hips',
          name: 'Kruženje kukovima + 8 laganih polučučnjeva',
          durationOrReps: '40 sekundi',
          durationSeconds: 40,
          cue: 'Priprema koljena i kukove za ritmične intervale.',
        },
        {
          id: 'wu_tab_plank',
          name: 'Kratki visoki plank na rubu kauča',
          durationOrReps: '20 sekundi',
          durationSeconds: 20,
          cue: 'Zaključava duboki trup prije Planinara i Yoga Block izdržaja.',
        },
      ],
    },

    squat_challenge: {
      title: 'Zagrijavanje za Donji Lanac & Gluteus',
      durationMinLabel: '3 min',
      targetFocus: 'Gležnjevi, koljena, desni kuk & gluteus',
      whyNote:
        'Prije tempo čučnjeva i split čučnjeva probudi gluteus i podmaži koljena i skočni zglob u bezbolnom opsegu.',
      steps: [
        {
          id: 'wu_legs_ankles',
          name: 'Kruženje gležnjevima + 12 Tibialis Raise',
          durationOrReps: '40 sekundi',
          durationSeconds: 40,
          cue: 'Budi stopala i potkoljenicu za stabilan oslonac.',
        },
        {
          id: 'wu_legs_bridge',
          name: 'Lagani Glute Bridge (aktivacija bez zamora)',
          durationOrReps: '10 ponavljanja',
          cue: 'Probudi gluteuse da preuzmu rad umjesto donjih leđa.',
        },
        {
          id: 'wu_legs_squats',
          name: 'Kruženje kukovima + 6 plitkih čučnjeva do kauča',
          durationOrReps: '40 sekundi',
          durationSeconds: 40,
          cue: 'Provjeri ugodan kut desnog stopala (~10° prema van).',
        },
      ],
    },

    emom: {
      title: 'Zagrijavanje za EMOM (Cijelo Tijelo)',
      durationMinLabel: '3 min',
      targetFocus: 'Ramena, zapešća, koljena & puls',
      whyNote:
        'EMOM kreće odmah u prvoj minuti — podigni puls i zagrij ramena, koljena i donja leđa prije gonga.',
      steps: [
        {
          id: 'wu_emom_shoulders',
          name: 'Kruženje zapešćima + kruženje rukama i otvaranje prsa',
          durationOrReps: '30 sekundi',
          durationSeconds: 30,
          cue: 'Priprema zapešća i ramena za sklekove na ručkama u 1. minuti.',
        },
        {
          id: 'wu_emom_catcow',
          name: 'Mačka-Krava + kratki visoki plank (15s)',
          durationOrReps: '8 ponavljanja + 15s',
          cue: 'Budi duboki trup za Plank Shoulder Taps u 3. minuti.',
        },
        {
          id: 'wu_emom_legs',
          name: 'Brzo koračanje u mjestu + 8 laganih Box čučnjeva',
          durationOrReps: '45 sekundi',
          durationSeconds: 45,
          cue: 'Zagrijava koljena i kvadriceps za Box Čučanj i Wall Sit.',
        },
      ],
    },

    pyramid: {
      title: 'Zagrijavanje za Piramidu Snage (Gornji Dio & Ruke)',
      durationMinLabel: '2-3 min',
      targetFocus: 'Prsa, lopatice, ramena, biceps & triceps',
      whyNote:
        'Piramida spaja sklekove na ručkama, W-T povlačenje lopatica, triceps i biceps — pripremi gornji dio tijela bez umaranja.',
      steps: [
        {
          id: 'wu_pyr_scap',
          name: 'Stojeće Y-W povlačenje lopatica + kruženje ramenima',
          durationOrReps: '12 ponavljanja',
          cue: 'Otvara prsa i budi romboide i stražnje rame.',
        },
        {
          id: 'wu_pyr_push',
          name: 'Zagrijavanje zapešća i laktova + 5 laganih sklekova na kauču',
          durationOrReps: '40 sekundi',
          durationSeconds: 40,
          cue: 'Samo podmazivanje zglobova — prva serija piramide (1-2-3) dodatno zagrijava mišiće.',
        },
      ],
    },

    shadow_boxing: {
      title: 'Zagrijavanje za Borilački Kardio (Shadow Boxing)',
      durationMinLabel: '3 min',
      targetFocus: 'Gležnjevi, torakalna rotacija & ramena',
      whyNote:
        'Shadow boxing traži opuštena ramena, elastične gležnjeve i fluidnu rotaciju gornjeg dijela leđa.',
      steps: [
        {
          id: 'wu_sb_ankles',
          name: 'Kruženje gležnjevima + lagano prebacivanje težine s noge na nogu',
          durationOrReps: '40 sekundi',
          durationSeconds: 40,
          cue: 'Čuva stopala, Ahilovu tetivu i listove u borilačkom stavu.',
        },
        {
          id: 'wu_sb_torso',
          name: 'Opuštene rotacije trupa s podizanjem stražnje pete',
          durationOrReps: '12 ponavljanja',
          cue: 'Rotiraj kuk i prsni koš zajedno — bez uvijanja donjeg dijela leđa.',
        },
        {
          id: 'wu_sb_arms',
          name: 'Kruženje ramenima + spori udarci u zraku (50% brzine)',
          durationOrReps: '45 sekundi',
          durationSeconds: 45,
          cue: 'Opušteni laktovi i aktivno vraćanje garda uz bradu.',
        },
      ],
    },

    isometrics: {
      title: 'Zagrijavanje za Izometriju (Zid & Ručnik)',
      durationMinLabel: '2-3 min',
      targetFocus: 'Lopatice, laktovi, ramena & koljena',
      whyNote:
        'Izometrijski izdržaji od 35-40s stvaraju visoku tenziju u tetivama — kratko ih prokrvi prije prve serije.',
      steps: [
        {
          id: 'wu_iso_scap',
          name: 'Kruženje ramenima unazad + stiskanje lopatica u stoju',
          durationOrReps: '12 ponavljanja',
          cue: 'Priprema romboide, biceps i laktove za veslanje ručnikom.',
        },
        {
          id: 'wu_iso_knees',
          name: 'Lagani polučučnjevi uz oslonac + kruženje gležnjevima',
          durationOrReps: '10 ponavljanja',
          cue: 'Podmazuje koljena prije 40-sekundnog Wall Sita.',
        },
        {
          id: 'wu_iso_spine',
          name: 'Mačka-Krava (lagani opseg)',
          durationOrReps: '6 ponavljanja',
          cue: 'Opušta gornji i donji dio leđa prije podnog mosta laktovima.',
        },
      ],
    },

    core_challenge: {
      title: 'Zagrijavanje za Trup & Gornja Leđa',
      durationMinLabel: '2 min',
      targetFocus: 'Lumbalna kralježnica, prsa & lopatice',
      whyNote:
        'Kratko pronađi neutralni položaj zdjelice za Dead Bug i otvori ramena za Wall Angels.',
      steps: [
        {
          id: 'wu_core_pelvis',
          name: 'Nagibi zdjelice (Pelvic Tilts) ležeći na leđima',
          durationOrReps: '10 ponavljanja',
          cue: 'Osjeti kako se donji dio leđa lijepi za pod pri izdisaju.',
        },
        {
          id: 'wu_core_shoulders',
          name: 'Kruženje ramenima + otvaranje prsnog koša u stoju',
          durationOrReps: '30 sekundi',
          durationSeconds: 30,
          cue: 'Priprema lopatice i torakalni dio za klizanje rukama uz zid.',
        },
      ],
    },

    challenge: {
      title: 'Zagrijavanje za Stotku Sklekova & Gornja Leđa',
      durationMinLabel: '2-3 min',
      targetFocus: 'Zapešća, ramena, prsa & lopatice',
      whyNote:
        'Velik volumen sklekova traži topla zapešća i aktivirane lopatice kako ramena ne bi preuzela stres.',
      steps: [
        {
          id: 'wu_chal_wrists',
          name: 'Kruženje zapešćima + lagani pritisak dlanova',
          durationOrReps: '30 sekundi',
          durationSeconds: 30,
          cue: 'Čuva zapešća kroz više serija sklekova.',
        },
        {
          id: 'wu_chal_wt',
          name: 'Stojeće W-T otvaranje prsa + kruženje ramenima',
          durationOrReps: '10 ponavljanja',
          cue: 'Aktiviraj stražnje rame i romboide prije potisaka.',
        },
        {
          id: 'wu_chal_test',
          name: '5 laganih sklekova s povišenja (zid ili kauč)',
          durationOrReps: '5 ponavljanja',
          cue: 'Samo zagrijavanje — nemoj se umoriti prije glavnih serija.',
        },
      ],
    },

    animal_flow: {
      title: 'Zagrijavanje za Animal Flow & BJJ Kretanje',
      durationMinLabel: '3 min',
      targetFocus: 'Zapešća (ključno!), ramena, kukovi & kralježnica',
      whyNote:
        'Medvjeđi stav i Rakov most oslanjaju se na dlanove — obavezno zagrij zapešća i ramena prije početka.',
      steps: [
        {
          id: 'wu_af_wrists',
          name: 'Zagrijavanje zapešća na sve četiri (lagano ljuljanje naprijed-natrag)',
          durationOrReps: '45 sekundi',
          durationSeconds: 45,
          cue: 'Okreni prste naprijed, u stranu pa blago prema koljenima — nježno bez boli.',
        },
        {
          id: 'wu_af_catcow',
          name: 'Mačka-Krava s guranjem lopatica (Scapular Push)',
          durationOrReps: '8 ponavljanja',
          cue: 'Aktivira serratus i priprema ramena za stabilnost na podu.',
        },
        {
          id: 'wu_af_hips',
          name: 'Kruženje kukovima + lagano podizanje koljena 1 cm od poda (3x5s)',
          durationOrReps: '30 sekundi',
          durationSeconds: 30,
          cue: 'Kratki uvod u Beast Hold i BJJ rotacije kukova.',
        },
      ],
    },

    running: {
      title: 'Dinamičko Zagrijavanje Prije Trčanja',
      durationMinLabel: '2-3 min',
      targetFocus: 'Gležnjevi, prednja potkoljenica (tibialis) & kukovi',
      whyNote:
        'Prije prvog trkačkog koraka obavezno aktiviraj stopala, gležnjeve i pregibače kuka da ublažiš udarce o podlogu.',
      steps: [
        {
          id: 'wu_run_ankles',
          name: 'Kruženje gležnjevima + podizanje na prste i pete',
          durationOrReps: '30 sekundi',
          durationSeconds: 30,
          cue: 'Podmazuje skočni zglob i budi svod stopala.',
        },
        {
          id: 'wu_run_tibialis',
          name: 'Lagani Tibialis Raise uz zid',
          durationOrReps: '15 ponavljanja',
          cue: 'Aktivira prednju potkoljenicu za mekaniji doskok bez udaranja petom.',
        },
        {
          id: 'wu_run_hips',
          name: 'Ljuljanje nogom naprijed-natrag uz zid (bez forsiranja kuka)',
          durationOrReps: '8 po nozi',
          cue: 'Dinamički otvara kuk i zadnju ložu u bezbolnom opsegu.',
        },
      ],
    },
    ...PHASE3_WORKOUT_WARMUPS,
  };

  const selected = fullWarmups[workoutType] || {
    title: 'Brzo Zagrijavanje Prije Treninga',
    durationMinLabel: '2-3 min',
    targetFocus: 'Kralježnica, ramena & kukovi',
    whyNote: 'Kratko pokreni zglobove i podigni temperaturu mišića prije početka.',
    steps: [
      {
        id: 'wu_gen_catcow',
        name: 'Mačka-Krava (Cat-Cow)',
        durationOrReps: '8 ponavljanja',
        cue: 'Lagana mobilizacija cijele kralježnice.',
      },
      {
        id: 'wu_gen_circles',
        name: 'Kruženje ramenima, kukovima i gležnjevima',
        durationOrReps: '45 sekundi',
        durationSeconds: 45,
        cue: 'Opušteno i kontrolirano disanje.',
      },
    ],
  };

  // U Micro režimu (osim za Benchmark) skrati zagrijavanje na 2 najbitnija koraka (1-2 min)
  if (mode === 'micro' && workoutType !== 'benchmark' && selected.steps.length > 2) {
    return {
      ...selected,
      title: `Brzo Micro ${selected.title.replace(/^Zagrijavanje/, 'zagrijavanje')}`,
      durationMinLabel: '1-2 min',
      steps: selected.steps.slice(0, 2),
    };
  }

  return selected;
}
