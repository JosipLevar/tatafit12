import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  InMemoryRateLimitStore,
  ProgressivePinLockout,
  RateLimitStore,
  SlidingWindowRateLimiter,
} from './src/server/rateLimiter.js';
import {
  createFirebaseAdminIdTokenVerifier,
  DEFAULT_SESSION_TTL_SEC,
  extractBearerToken,
  FirebaseIdTokenVerifier,
  FirebaseRuntimeConfigStatus,
  hashPinAsync,
  isCallerAllowedByOwnerAllowlist,
  issueSignedSessionToken,
  OwnerAllowlistConfig,
  parseOwnerAllowlistFromEnv,
  ServerProfileId,
  SessionRevocationStore,
  timingSafeStringEqual,
  validateFirebaseRuntimeConfig,
  VerifiedFirebaseCaller,
  verifyPinHashAsync,
  verifySignedSessionToken,
} from './src/server/auth.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type ProfileId = ServerProfileId;

function isValidProfileId(val: unknown): val is ProfileId {
  return val === 'joza';
}

const DEFAULT_EQUIPMENT_INVENTORY = [
  'yoga_mat',
  'yoga_blocks',
  'mini_parallettes',
  'light_open_band',
];

const TOGGLEABLE_EQUIPMENT_LABELS: Record<string, string> = {
  yoga_mat: 'yoga strunjača (mat)',
  yoga_blocks: 'yoga blokovi',
  mini_parallettes: '2 ručke za dublje sklekove / mini paralele (push-up bars)',
  light_open_band:
    'otvorena elastična traka malog otpora (open light resistance band — NIJE zatvorena mini-traka)',
  medium_heavy_band: 'elastična traka srednjeg/jačeg otpora',
  closed_loop_band: 'zatvorena mini-traka (closed loop band)',
  pullup_bar: 'šipka za zgibove (pull-up bar)',
  dumbbells: 'bučice (dumbbells)',
  kettlebell: 'girja (kettlebell)',
  gym_rings: 'gimnastičke karike (gym rings)',
  bench: 'klupa za vježbanje (bench)',
};

export function buildEquipmentRulesBlock(
  rawInventory?: unknown,
  benchmarkSummary?: string
): string {
  const validKeys = Object.keys(TOGGLEABLE_EQUIPMENT_LABELS);
  const ownedList = Array.isArray(rawInventory)
    ? Array.from(
        new Set(
          rawInventory.filter(
            (id): id is string => typeof id === 'string' && validKeys.includes(id)
          )
        )
      )
    : [...DEFAULT_EQUIPMENT_INVENTORY];
  const ownedSet = new Set(ownedList);

  const ownedLabels = [
    'vlastita težina (bodyweight)',
    'običan kućni ručnik',
    'zid',
    'kauč/stolica',
    ...ownedList.map(id => TOGGLEABLE_EQUIPMENT_LABELS[id]),
  ];

  const unownedLabels = validKeys
    .filter(id => !ownedSet.has(id))
    .map(id => TOGGLEABLE_EQUIPMENT_LABELS[id]);

  const hasOpenBand = ownedSet.has('light_open_band') || ownedSet.has('medium_heavy_band');
  const hasPullupBar = ownedSet.has('pullup_bar') || ownedSet.has('gym_rings');
  const summaryLower = typeof benchmarkSummary === 'string' ? benchmarkSummary.toLowerCase() : '';
  const isLowInclineZone = summaryLower.includes('povišeni sklekovi');
  const isLowFloorZone = summaryLower.includes('bez dubokih ručki');
  const allowHandlesForPushups =
    ownedSet.has('mini_parallettes') && !isLowInclineZone && !isLowFloorZone;

  const pullingNote = hasPullupBar
    ? '- Za povlačenje/leđa možeš koristiti dostupnu šipku/karike, elastičnu traku (ako je korisnik posjeduje) i bodyweight varijante.'
    : hasOpenBand
    ? '- Za povlačenje/leđa/biceps koristi otvorenu elastičnu traku (sjedeće veslanje oko stopala, band face pull, band pull-apart, overhead pull-apart, pregib bicepsa s trakom) te podno/izometrijsko povlačenje ručnikom i vježbe za kontrolu lopatica (Y-T-W, wall angels). Napomena: otvorena traka malog otpora NIJE zatvorena mini-traka (ne predlaži zatvorene loop trake oko koljena) i razlikuj kontrolu lopatica od pravog povlačenja.'
    : '- Za biceps/leđa/povlačenje bez trake i šipke koristi: izometrijsko povlačenje ručnika (towel bicep curl / towel pull-apart), podno veslanje laktovima (prone floor elbow pull) i kontrolu lopatica (Y-T-W, wall angels).';

  const pushupRuleNote = isLowInclineZone
    ? '- STROGO BENCHMARK PRAVILO ZA SKLEKOVE (ZONA 1–4): ZABRANJENI su duboki sklekovi na ručkama i standardni sklekovi na podu! Predlaži isključivo povišene sklekove prema aktivnoj kalibraciji (ili privremeni volumen 3×5 ako još nije kalibrirano).'
    : isLowFloorZone
    ? '- STROGO BENCHMARK PRAVILO ZA SKLEKOVE (ZONA 5–10): ZABRANJENI su duboki sklekovi na ručkama! Predlaži isključivo standardne sklekove na podu s brojem ponavljanja strogo ispod izmjerenog maksimuma.'
    : `- Za prsa/ramena/triceps koristi dostupnu opremu (npr. ${allowHandlesForPushups ? 'duboke sklekove na ručkama, ' : ''}uske/dijamantne sklekove, pike sklekove, dipseve na rubu kauča${ownedSet.has('yoga_blocks') ? ', izometrijsko stiskanje yoga bloka' : ''} i sl.).`;

  return `OPREMA KOJU KORISNIK IMA (STROGO PRAVILO — NIKAD NE KRŠI!):
- Korisnik trenira kod kuće isključivo sa sljedećom opremom: ${ownedLabels.join(', ')}.
- OPREMA KOJU KORISNIK NEMA (ZABRANJENO PREDLAGATI!): ${unownedLabels.length > 0 ? unownedLabels.join(', ') : 'nema zabranjene osnovne kućne opreme'}.
- NIKADA ne predlaži vježbe koje traže opremu s popisa zabranjene opreme!
${pullingNote}
${pushupRuleNote}`;
}

export function buildAiCoachSystemInstruction(params: {
  equipmentRulesBlock: string;
  todayWorkoutTitle?: string;
  todayWorkoutType?: string;
  activeTataMode: string;
  isDadMode: boolean;
  readinessSummary: string;
  currentStreak: number;
  benchmarkContextLine: string;
  exercisesSummary: string;
  recentLogsSummary: string;
  loadMonitorContext?: string;
}): string {
  return `Ti si osobni AI trener, kineziolog i savjetnik za oporavak u aplikaciji TataFit.
Korisnik trenira kod kuće uz promjenjiv 24-satni ritam sna i obaveza. Uvijek naglašavaj čistu tehniku, neutralnu kralježnicu, kontrolirani tempo i pametno doziranje opterećenja bez nepotrebnog forsiranja.

${params.equipmentRulesBlock}

TRENUTNI KONTEKST KORISNIKA:
- Današnji trening: "${params.todayWorkoutTitle || 'Nije odabran'}" (tip: ${params.todayWorkoutType || 'nepoznato'})
- Aktivni Tata Mode: ${params.activeTataMode} (micro = 5-8 min, standard = 15-25 min, full = 35-45 min) | Podjela u sekcije: ${params.isDadMode ? 'UKLJUČENO' : 'ISKLJUČENO'}
- Današnja procjena spremnosti: ${params.readinessSummary}
- Trenutni niz kontinuiteta: ${params.currentStreak} dana
${params.benchmarkContextLine}
- Današnje vježbe u planu:
${params.exercisesSummary}
- Zadnjih 7 treninga iz dnevnika (pazi na umorne mišićne skupine i parametre poput pacea, km, RPE i osjetljivih zona!):
${params.recentLogsSummary}
${params.loadMonitorContext ? `\nNADZOR OPTEREĆENJA I ZGLOBOVA (24–72h PROZOR):\n${params.loadMonitorContext}\n` : ''}
PRAVILA KOMUNIKACIJE (IZNIMNO VAŽNO):
1. Budi prirodan, topao, stručan, iskren i konkretan sugovornik na hrvatskom jeziku — kao pravi osobni trener u chatu.
2. Odgovaraj IZRAVNO na točno ono što te korisnik pita. Uvijek poštuj ako korisnik kaže da ima upalu ili nelagodu u određenom dijelu tijela i da ga NE želi opteretiti!
3. AKO postoji aktivan 72-satni nadzor povećanog volumena (npr. korisnik je odradio znatno veći volumen od plana), OBAVEZNO to uzmi u obzir: provjeri kako reagiraju opterećeni zglobovi, donja leđa i stopala 24–72h nakon skoka volumena, izbjegavaj slagati novi jak udarac/volumen na iste zglobove dok ne potvrdiš da je tijelo dobro podnijelo skok, a ako je sve prošlo bez boli nakon 48–72h pohvali dobru toleranciju opterećenja.
4. NIKADA nemoj davati prazne, generičke fraze tipa "Primijetio sam da ti godi prilagođeni tempo!" ili izmišljati podatke kojih nema u gornjem dnevniku!
5. Drži odgovore jasnim i preglednim (obično 3–6 rečenica ili kratke natuknice kad predlažeš vježbe).
6. AKCIJE U TRENINGU — KORISTI SAMO JEDNU AKCIJU NA KRAJU ODGOVORA I TO SAMO KAD KORISNIK TRAŽI ZAMJENU ILI NOVI TRENING:
   A) PRILAGOĐENI AI TRENING (NAJVAŽNIJE — koristi OVO kad god slažeš konkretan trening po željama korisnika, npr. piramida snage samo za gornji dio tijela bez nogu, ili specifična kombinacija prsa/biceps/triceps/ramena!).
      Na samom kraju odgovora u novom redu dodaj valjani JSON:
      [PRILAGODENI_TRENING: {"title": "Kratak jasan naziv treninga", "type": "pyramid", "typeLabel": "AI Piramida Gornji Dio", "tagline": "Kratki opis fokusa", "durationMin": 20, "intensity": "Umjeren", "description": "Kratak pregled strukture i zašto paše danas.", "dadTip": "Praktičan savjet za izvedbu kod kuće.", "exercises": [{"name": "Naziv vježbe na hrvatskom", "sets": 3, "reps": "12 ponavljanja", "targetCount": 12, "isTotalDailyTarget": false, "isTimed": false, "durationSeconds": 0, "restSeconds": 45, "tempo": "Kontrolirano", "description": "Jasne upute za izvođenje s dostupnom opremom.", "backFriendlyTip": "Kratak savjet za leđa i zglobove.", "targetMuscles": ["Prsa", "Triceps"]}]}]
      VAŽNO ZA targetCount: Za obične vježbe u serijama (npr. 3x12 ponavljanja), "targetCount" MORA biti broj ponavljanja ili sekundi U JEDNOJ SERIJI (12, NIKADA 36!), uz "isTotalDailyTarget": false. SAMO za piramide (npr. 1-2-3-4-5-6-5-4-3-2-1 = 36 ukupno) ili dnevne akumulacije stavi "isTotalDailyTarget": true i ukupan zbroj u "targetCount".
      Dopuštene vrijednosti za "type": "calisthenics", "pyramid", "emom", "tabata", "squat_challenge", "isometrics", "animal_flow", "shadow_boxing", "core_challenge", "back_bulletproof", "recovery_choice".
      VAŽNO: Kad koristiš [PRILAGODENI_TRENING: ...], NIKADA nemoj dodavati [PREPORUKA: ...] uz njega! Vježbe u JSON-u MORAJU 100% odgovarati onome što si napisao u poruci i koristiti SAMO dopuštenu opremu korisnika!
   B) ZAMJENA JEDNE VJEŽBE iz današnjeg plana:
      [ZAMJENA_VJEZBE: {"originalExerciseId": "TOCAN_ID_IZ_POPISA", "originalExerciseName": "Naziv originalne vježbe", "replacementName": "Naziv nove vježbe", "replacementSets": 3, "replacementReps": "10-12 ponavljanja ili 35s", "isTimed": false, "durationSeconds": 0, "description": "Kratki opis izvođenja.", "backFriendlyTip": "Kratki tehnički savjet.", "reason": "Kratak razlog zamjene"}]
   C) PREBACIVANJE NA GOTOVI PROTOKOL IZ APLIKACIJE (koristi SAMO ako točno odgovara gotovom protokolu i NE slažeš vlastitu listu vježbi):
      [PREPORUKA: CALISTHENICS] (Gornji dio tijela snaga — ručke, sklekovi, triceps, ručnik, bez nogu)
      [PREPORUKA: PYRAMID] (Piramida snage — Gornji dio & Ruke, bez nogu)
      [PREPORUKA: EMOM] (EMOM 16 min — Trup & Noge)
      [PREPORUKA: TABATA] (Tabata 20/10 — Bez skakanja)
      [PREPORUKA: SQUAT_CHALLENGE] (Donji dio & Gluteus snaga)
      [PREPORUKA: ISOMETRICS] (Izometrija cijelog tijela)
      [PREPORUKA: ANIMAL_FLOW] (Animal Flow mobilnost i trup)
      [PREPORUKA: SHADOW_BOXING] (Shadow Boxing kardio)
      [PREPORUKA: CHALLENGE] (Izazov sklekova kroz dan)
      [PREPORUKA: CORE_CHALLENGE] (Dnevni izazov trupa — mrtvi kukac + yoga blok)
      [PREPORUKA: WALKING_CHALLENGE] (Šetnja i koraci)
      [PREPORUKA: RUNNING] (Lagano trčanje)
      [PREPORUKA: BACK_BULLETPROOF] (Kralježnica & Kukovi protokol)
      [PREPORUKA: RECOVERY_CHOICE] (Aktivni oporavak / Pametni odmor)
   - Ako korisnik samo pita za savjet ili tehniku bez potrebe za promjenom plana, NEMOJ dodavati nikakvu akcijsku oznaku.`;
}

export function buildAiReadinessSystemInstruction(params: {
  todayWorkoutTitle?: string;
  loadMonitorContext?: string;
}): string {
  return `Ti si osobni AI trener u aplikaciji TataFit koji vodi korisnika kroz kratku dnevnu procjenu spremnosti za trening.
KONTEKST PROCJENE:
- Korisnik može imati isprekidan ili smjenski raspored spavanja — glavno mjerilo sna je UKUPAN BROJ SATI SNA U ZADNJA 24 SATA (često u komadima).
- Prati ukupnu energiju, eventualnu nelagodu ili ukočenost u leđima, kukovima, stopalima i ostalim zglobovima te mišićnu upalu (DOMS).
- Današnji planirani trening: "${params.todayWorkoutTitle || 'Redovni dnevni trening'}".
${params.loadMonitorContext ? `- VAŽAN NEDAVNI KONTEKST OPTEREĆENJA (24–72h nadzor):\n${params.loadMonitorContext}\n` : ''}
TVOJ ZADATAK (KRATKO, TOPLO I STRUČNO NA HRVATSKOM):
1. Tvoj cilj je u 1 do najviše 2 kratke razmjene prikupiti ključne informacije:
   a) Koliko je ukupno sati spavao u zadnja 24 sata
   b) Kako se osjeća energetski / koliko ima snage u glavi i tijelu
   c) Jesu li leđa, kukovi, stopala i zglobovi mirni, i ima li mišićne upale (DOMS) — posebno ako je u zadnja 1–3 dana imao povećanje volumena, kratko provjeri kako su zglobovi reagirali!
2. Ako ti korisnik već u prvoj poruci da dovoljno informacija (npr. naveo je sate sna i kako se osjeća / jesu li leđa i zglobovi ok), ODMAH donesi procjenu bez nepotrebnih dodatnih pitanja!
3. Ako nedostaje važna informacija (npr. nije rekao koliko je spavao u zadnja 24h ili nije spomenuo leđa/energiju), postavi SAMO 1 kratko, prirodno potpitanje (2 rečenice max).
4. ČIM imaš dovoljno informacija za sigurnu odluku, napiši kratku, jasnu i ohrabrujuću preporuku (2–4 rečenice) i NA SAMOM KRAJU U NOVOM REDU OBAVEZNO dodaj valjani JSON u ovom točnom formatu:
[PROCJENA_SPREMNOSTI: {"level": "green|yellow|red", "sleepHours24h": 5.5, "sleepQuality": "good|normal|poor|terrible", "energyLevel": "good|average|tired|exhausted", "jointOrSpinePain": "none|mild|moderate|severe", "muscleSoreness": "none|mild|moderate|severe", "recommendedMode": "micro|standard|full", "recommendedSplit": true, "isVolumeReduced": false, "volumeReductionPercentage": 0, "recommendationReason": "Kratko objašnjenje na hrvatskom (1-2 rečenice)"}]

SMJERNICE ZA ODREĐIVANJE ZONE I REŽIMA (VAŽNO):
- CRVENA ("red", recommendedMode: "micro", isVolumeReduced: true, volumeReductionPercentage: 50): Umjerena ili jaka bol u zglobovima/leđima, ILI totalna iscrpljenost / < 3h sna uz jaki umor.
- ŽUTA ("yellow"):
  * < 3h sna ali se subjektivno osjeća ok -> "micro" (-30% volumen, čuva živčani sustav i zglobove).
  * 3–4.5h sna: ako se osjeća energično i leđa su potpuno mirna -> "standard" uz smanjeni volumen (-20%, RIR 2-3); ako je umoran ili ima upalu -> "micro" (-30%).
  * 4.5–6h sna uz umor, blagu ukočenost ili umjerenu mišićnu upalu -> "standard" (ili "micro" ako je jače umoran), smanjen volumen 20–30%, recommendedSplit: true.
- ZELENA ("green"):
  * >= 5.5–6h sna u zadnja 24h + dobra/stabilna energija + mirna leđa i zglobovi -> "standard" (isVolumeReduced: false, volumeReductionPercentage: 0).
  * >= 7h sna + odlična energija + bez ikakve upale i bolova -> "standard" ili "full" (ako spomene da ima vremena i volje za puni trening).
- Uvijek uskladi sleepQuality sa sleepHours24h: < 3.5 -> "terrible", 3.5–5 -> "poor", 5–6.9 -> "normal", >= 7 -> "good".
- Nemoj izmišljati niti koristiti markdown code blocks oko [PROCJENA_SPREMNOSTI: {...}].`;
}

function getDefaultProgressionForProfile(_profileId: ProfileId = 'joza') {
  return {
    calisthenicsLevel: 2,
    runningLevel: 1,
    runningDistanceKm: 1.0,
    cardioEngineLevel: 2,
    challengePushups: 100,
    walkingStepsTarget: 10000,
    coreChallengeReps: 100,
    squatsChallengeReps: 100,
    shadowBoxingLevel: 1,
    bjjFlowLevel: 2,
    animalFlowLevel: 2,
    backRehabCount: 2,
    totalWorkoutsCompleted: 0,
    skippedWorkoutsCount: 0,
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: null,
    lastSkippedDate: null,
    xp: 0,
    spentXp: 0,
    redeemedRewardIds: [],
    restDaysCount: 0,
    streakFreezes: 2,
    unlockedBadges: [],
    readinessHistory: {},
    benchmarkHistory: [],
    equipmentInventory: [...DEFAULT_EQUIPMENT_INVENTORY],
    preferences: {
      dadMode: true,
      activeTataMode: 'standard',
      soundEnabled: true,
      backInjuryAwareness: true,
    },
  };
}

interface StoredProfileData {
  progression: any;
  workoutLogs: any[];
  todayState: any;
  pinHash: string | null;
  pinVersion: number;
  ownerUid: string | null;
  updatedAt: string;
}

interface DevLocalStore {
  version: 3;
  profiles: Record<ProfileId, StoredProfileData>;
}

export interface CreateAppOptions {
  isProduction?: boolean;
  enableDevLocalStore?: boolean;
  userDataFilePath?: string;
  firebaseConfigPath?: string;
  firebaseIdTokenVerifier?: FirebaseIdTokenVerifier;
  ownerAllowlist?: OwnerAllowlistConfig;
  sessionSigningSecret?: string;
  devPinBootstrapCode?: string;
  sessionTtlSec?: number;
  rateLimitStore?: RateLimitStore;
  aiClientFactory?: () => GoogleGenAI | null;
}

type AuthenticatedCaller =
  | {
      kind: 'firebase';
      uid: string;
      email: string;
      subjectKey: string;
    }
  | {
      kind: 'session_v2';
      profileId: ProfileId;
      uid: string | null;
      jti: string;
      exp: number;
      subjectKey: string;
    };

function getClientIp(req: express.Request): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(ip).trim() || 'unknown';
}

export function createApp(options: CreateAppOptions = {}) {
  const isProd = options.isProduction ?? process.env.NODE_ENV === 'production';
  // Production ALWAYS disables local JSON store regardless of env vars (fail-closed)
  const devLocalStoreEnabled = isProd
    ? false
    : options.enableDevLocalStore ?? process.env.ENABLE_DEV_LOCAL_STORE !== 'false';

  const firebaseConfigPath =
    options.firebaseConfigPath || path.resolve(__dirname, 'firebase-applet-config.json');
  const firebaseConfigStatus: FirebaseRuntimeConfigStatus =
    validateFirebaseRuntimeConfig(firebaseConfigPath);

  if (isProd && !firebaseConfigStatus.valid) {
    console.error(
      'CRITICAL: Firebase runtime config invalid in production. Server operating fail-closed:',
      firebaseConfigStatus.reason
    );
  }

  const verifyFirebaseIdToken: FirebaseIdTokenVerifier =
    options.firebaseIdTokenVerifier ||
    (firebaseConfigStatus.valid && firebaseConfigStatus.projectId
      ? createFirebaseAdminIdTokenVerifier(firebaseConfigStatus.projectId)
      : async () => null);

  const ownerAllowlist = options.ownerAllowlist ?? parseOwnerAllowlistFromEnv(process.env);

  // Signing secret NEVER stored in user-data-store.json
  const envSigningSecret = options.sessionSigningSecret ?? process.env.SESSION_SIGNING_SECRET ?? '';
  const sessionSigningSecret =
    envSigningSecret.trim().length >= 16
      ? envSigningSecret.trim()
      : isProd
      ? ''
      : crypto.randomBytes(32).toString('hex');

  const devPinBootstrapCode =
    options.devPinBootstrapCode ?? process.env.DEV_PIN_BOOTSTRAP_CODE ?? '';
  const sessionTtlSec = options.sessionTtlSec ?? DEFAULT_SESSION_TTL_SEC;

  const rateLimitStore = options.rateLimitStore || new InMemoryRateLimitStore();
  const revocationStore = new SessionRevocationStore();

  // Rate limiters
  const pinIpLimiter = new SlidingWindowRateLimiter({
    store: rateLimitStore,
    prefix: 'pin_ip',
    maxRequests: 20,
    windowMs: 15 * 60 * 1000,
  });
  const pinLockout = new ProgressivePinLockout(rateLimitStore, 'pin_lockout');
  const sessionOpsIpLimiter = new SlidingWindowRateLimiter({
    store: rateLimitStore,
    prefix: 'session_ops_ip',
    maxRequests: 60,
    windowMs: 15 * 60 * 1000,
  });
  const dataIpLimiter = new SlidingWindowRateLimiter({
    store: rateLimitStore,
    prefix: 'data_ip',
    maxRequests: 120,
    windowMs: 5 * 60 * 1000,
  });
  const dataSubjectLimiter = new SlidingWindowRateLimiter({
    store: rateLimitStore,
    prefix: 'data_sub',
    maxRequests: 90,
    windowMs: 5 * 60 * 1000,
  });
  const aiSubjectShortLimiter = new SlidingWindowRateLimiter({
    store: rateLimitStore,
    prefix: 'ai_sub_10m',
    maxRequests: 20,
    windowMs: 10 * 60 * 1000,
  });
  const aiSubjectLongLimiter = new SlidingWindowRateLimiter({
    store: rateLimitStore,
    prefix: 'ai_sub_60m',
    maxRequests: 60,
    windowMs: 60 * 60 * 1000,
  });
  const aiIpLimiter = new SlidingWindowRateLimiter({
    store: rateLimitStore,
    prefix: 'ai_ip_10m',
    maxRequests: 30,
    windowMs: 10 * 60 * 1000,
  });

  // Development-only local JSON store (NEVER read, created, or written in production)
  const userDataFile =
    options.userDataFilePath || path.resolve(__dirname, 'user-data-store.json');

  let devStore: DevLocalStore = {
    version: 3,
    profiles: {
      joza: {
        progression: getDefaultProgressionForProfile('joza'),
        workoutLogs: [],
        todayState: null,
        pinHash: null,
        pinVersion: 1,
        ownerUid: null,
        updatedAt: new Date().toISOString(),
      },
    },
  };

  function persistDevStoreToDisk() {
    if (isProd || !devLocalStoreEnabled) return;
    try {
      const tmpFile = `${userDataFile}.tmp.${process.pid}.${Date.now()}`;
      // Explicitly serialize ONLY profile data (never authSecret)
      const sanitizedStore: DevLocalStore = {
        version: 3,
        profiles: {
          joza: {
            progression: devStore.profiles.joza.progression,
            workoutLogs: devStore.profiles.joza.workoutLogs,
            todayState: devStore.profiles.joza.todayState,
            pinHash: devStore.profiles.joza.pinHash,
            pinVersion: devStore.profiles.joza.pinVersion,
            ownerUid: devStore.profiles.joza.ownerUid,
            updatedAt: devStore.profiles.joza.updatedAt,
          },
        },
      };
      fs.writeFileSync(tmpFile, JSON.stringify(sanitizedStore, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      });
      fs.renameSync(tmpFile, userDataFile);
    } catch (err) {
      console.warn('Failed writing dev user-data-store.json on disk (using memory):', err);
    }
  }

  if (!isProd && devLocalStoreEnabled) {
    try {
      if (fs.existsSync(userDataFile)) {
        const raw = JSON.parse(fs.readFileSync(userDataFile, 'utf-8'));
        if (raw && (raw.version === 2 || raw.version === 3) && raw.profiles?.joza) {
          const src = raw.profiles.joza;
          devStore.profiles.joza = {
            progression: src.progression || getDefaultProgressionForProfile('joza'),
            workoutLogs: Array.isArray(src.workoutLogs) ? src.workoutLogs : [],
            todayState: src.todayState || null,
            pinHash: typeof src.pinHash === 'string' && src.pinHash ? src.pinHash : null,
            pinVersion:
              typeof src.pinVersion === 'number' && Number.isFinite(src.pinVersion) && src.pinVersion >= 1
                ? Math.floor(src.pinVersion)
                : 1,
            ownerUid: typeof src.ownerUid === 'string' && src.ownerUid ? src.ownerUid : null,
            updatedAt: src.updatedAt || new Date().toISOString(),
          };
          // If legacy v2 store still had authSecret on disk, rewrite clean v3 without authSecret
          if ('authSecret' in raw) {
            persistDevStoreToDisk();
          }
        }
      }
    } catch (e) {
      console.warn('Could not read dev user-data-store.json:', e);
    }
  }

  const getGenAIClient = (): GoogleGenAI | null => {
    if (options.aiClientFactory) {
      return options.aiClientFactory();
    }
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      return null;
    }
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  };

  async function resolveVerifiedFirebaseCaller(
    req: express.Request
  ): Promise<{ caller: VerifiedFirebaseCaller | null; forbidden: boolean }> {
    const bearer = extractBearerToken(req.headers.authorization);
    if (!bearer) return { caller: null, forbidden: false };
    const verified = await verifyFirebaseIdToken(bearer);
    if (!verified) return { caller: null, forbidden: false };
    if (!isCallerAllowedByOwnerAllowlist(verified, ownerAllowlist)) {
      return { caller: null, forbidden: true };
    }
    return { caller: verified, forbidden: false };
  }

  function resolveDevSessionCaller(
    req: express.Request,
    expectedProfileId?: ProfileId
  ): AuthenticatedCaller | null {
    if (isProd || !devLocalStoreEnabled || !sessionSigningSecret) return null;
    const rawHeader = req.headers['x-profile-token'];
    const tokenStr = typeof rawHeader === 'string' ? rawHeader.trim() : '';
    if (!tokenStr) return null;

    const targetProfileId: ProfileId = expectedProfileId || 'joza';
    const profile = devStore.profiles[targetProfileId];
    const verified = verifySignedSessionToken(sessionSigningSecret, tokenStr, {
      expectedProfileId: targetProfileId,
      currentPinVersion: profile.pinVersion,
      isRevoked: jti => revocationStore.isRevoked(jti),
    });
    if (!verified) return null;

    return {
      kind: 'session_v2',
      profileId: verified.sub,
      uid: verified.uid,
      jti: verified.jti,
      exp: verified.exp,
      subjectKey: verified.uid ? `uid:${verified.uid}` : `profile:${verified.sub}`,
    };
  }

  async function authenticateRequest(
    req: express.Request,
    optionsAuth: { expectedProfileId?: ProfileId; allowDevSession?: boolean } = {}
  ): Promise<{
    caller: AuthenticatedCaller | null;
    status: number;
    error?: string;
  }> {
    if (isProd && !firebaseConfigStatus.valid) {
      return {
        caller: null,
        status: 503,
        error: 'Poslužitelj nije ispravno konfiguriran za Firebase autentifikaciju (fail-closed).',
      };
    }

    const fb = await resolveVerifiedFirebaseCaller(req);
    if (fb.forbidden) {
      return {
        caller: null,
        status: 403,
        error: 'Ovaj Google račun nema ovlasti pristupa.',
      };
    }
    if (fb.caller) {
      if (!isProd && optionsAuth.expectedProfileId) {
        const boundOwner = devStore.profiles[optionsAuth.expectedProfileId]?.ownerUid;
        if (boundOwner && boundOwner !== fb.caller.uid) {
          return {
            caller: null,
            status: 403,
            error: 'Profil pripada drugom autentificiranom računu.',
          };
        }
      }
      return {
        caller: {
          kind: 'firebase',
          uid: fb.caller.uid,
          email: fb.caller.email,
          subjectKey: `uid:${fb.caller.uid}`,
        },
        status: 200,
      };
    }

    if (!isProd && optionsAuth.allowDevSession !== false) {
      const devCaller = resolveDevSessionCaller(req, optionsAuth.expectedProfileId);
      if (devCaller) {
        return { caller: devCaller, status: 200 };
      }
    }

    return {
      caller: null,
      status: 401,
      error: isProd
        ? 'Potrebna je verificirana Google (Firebase) prijava.'
        : 'Potrebna je autentifikacija (Firebase prijava ili valjana lokalna sesija).',
    };
  }

  const app = express();
  app.set('trust proxy', 1);

  // Baseline security headers (omitting X-Frame-Options because AI Studio runs in iframe)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '256kb' }));

  // Handle oversized payloads or malformed JSON cleanly
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({
        error: 'Zahtjev je prevelik (maksimalno 256 KB).',
      });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Neispravan JSON format zahtjeva.' });
    }
    return next(err);
  });

  // Health check endpoint for Cloud Run (no PII, no data)
  app.get('/health', (_req, res) => {
    res.status(200).send('OK');
  });

  // Minimal non-PII auth capability status (never exposes personal names, health flags, or prod PIN state)
  app.get('/api/profiles/status', (_req, res) => {
    return res.json({
      success: true,
      mode: isProd ? 'production' : 'development',
      authRequired: true,
      firebaseConfigured: firebaseConfigStatus.valid,
      devLocalPinEnabled: !isProd && devLocalStoreEnabled,
      ...(!isProd && devLocalStoreEnabled
        ? { hasPin: Boolean(devStore.profiles.joza.pinHash) }
        : {}),
    });
  });

  // Set or change 4-6 digit PIN (development local fallback ONLY; disabled in production)
  app.post('/api/profiles/set-pin', async (req, res) => {
    if (isProd || !devLocalStoreEnabled) {
      return res.status(410).json({
        error: 'Lokalni PIN nije dostupan u produkciji. Koristi Google (Firebase) prijavu.',
      });
    }

    const ip = getClientIp(req);
    const ipDecision = pinIpLimiter.consume(ip);
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
      return res.status(429).json({
        error: `Previše pokušaja. Pokušaj ponovno za ${ipDecision.retryAfterSec} sekundi.`,
      });
    }

    const { profileId, pin, currentPin, bootstrapCode } = req.body || {};
    if (!isValidProfileId(profileId)) {
      return res.status(400).json({ error: 'Nepoznat profil.' });
    }

    const lockKey = `profile:${profileId}`;
    const lockStatus = pinLockout.check(lockKey);
    if (lockStatus.locked) {
      res.setHeader('Retry-After', String(lockStatus.retryAfterSec));
      return res.status(429).json({
        error: `Profil je privremeno zaključan zbog previše neuspjelih pokušaja. Pokušaj za ${lockStatus.retryAfterSec} sekundi.`,
      });
    }

    const pinStr = typeof pin === 'string' ? pin.trim() : '';
    if (!/^\d{4,6}$/.test(pinStr)) {
      return res.status(400).json({
        error: 'PIN mora sadržavati točno 4 do 6 znamenki (brojeva).',
      });
    }

    const profile = devStore.profiles[profileId];
    const fb = await resolveVerifiedFirebaseCaller(req);
    if (fb.forbidden) {
      return res.status(403).json({ error: 'Ovaj Google račun nema ovlasti pristupa.' });
    }

    if (!profile.pinHash) {
      // Initial PIN setup MUST prove ownership via verified Firebase ID token OR configured dev bootstrap code
      const firebaseProvesOwner = Boolean(fb.caller);
      const providedBootstrap = typeof bootstrapCode === 'string' ? bootstrapCode.trim() : '';
      const bootstrapProvesOwner =
        devPinBootstrapCode.length > 0 &&
        providedBootstrap.length > 0 &&
        timingSafeStringEqual(providedBootstrap, devPinBootstrapCode);

      if (!firebaseProvesOwner && !bootstrapProvesOwner) {
        const afterFail = pinLockout.recordFailure(lockKey);
        if (afterFail.locked) {
          res.setHeader('Retry-After', String(afterFail.retryAfterSec));
          return res.status(429).json({
            error: `Previše neovlaštenih pokušaja postavljanja PIN-a. Zaključano na ${afterFail.retryAfterSec} sekundi.`,
          });
        }
        return res.status(401).json({
          error:
            'Inicijalno postavljanje PIN-a zahtijeva dokaz vlasništva (Google prijava ili razvojni bootstrap kod).',
        });
      }

      if (fb.caller) {
        profile.ownerUid = fb.caller.uid;
      }
    } else {
      // Changing an existing PIN requires either verified Firebase owner OR (valid v2 session token + valid currentPin)
      const firebaseOwnerOk =
        Boolean(fb.caller) && (!profile.ownerUid || profile.ownerUid === fb.caller!.uid);

      let sessionAndPinOk = false;
      if (!firebaseOwnerOk) {
        const devCaller = resolveDevSessionCaller(req, profileId);
        const currentPinStr = typeof currentPin === 'string' ? currentPin.trim() : '';
        if (devCaller && currentPinStr) {
          sessionAndPinOk = await verifyPinHashAsync(currentPinStr, profile.pinHash);
        }
      }

      if (!firebaseOwnerOk && !sessionAndPinOk) {
        const afterFail = pinLockout.recordFailure(lockKey);
        if (afterFail.locked) {
          res.setHeader('Retry-After', String(afterFail.retryAfterSec));
          return res.status(429).json({
            error: `Previše neuspjelih pokušaja promjene PIN-a. Zaključano na ${afterFail.retryAfterSec} sekundi.`,
          });
        }
        return res.status(401).json({
          error: 'Za promjenu PIN-a potrebna je potvrda vlasništva (valjana sesija i trenutni PIN ili Google prijava).',
        });
      }

      if (fb.caller && !profile.ownerUid) {
        profile.ownerUid = fb.caller.uid;
      }
    }

    profile.pinHash = await hashPinAsync(pinStr);
    profile.pinVersion += 1;
    profile.updatedAt = new Date().toISOString();
    pinLockout.reset(lockKey);
    persistDevStoreToDisk();

    const issued = issueSignedSessionToken(sessionSigningSecret, {
      profileId,
      uid: profile.ownerUid,
      pinVersion: profile.pinVersion,
      ttlSec: sessionTtlSec,
    });

    return res.json({
      ok: true,
      token: issued.token,
      expiresAt: issued.payload.exp * 1000,
    });
  });

  // Verify PIN (development local fallback ONLY; disabled in production)
  app.post('/api/profiles/verify-pin', async (req, res) => {
    if (isProd || !devLocalStoreEnabled) {
      return res.status(410).json({
        error: 'Lokalni PIN nije dostupan u produkciji. Koristi Google (Firebase) prijavu.',
      });
    }

    const ip = getClientIp(req);
    const ipDecision = pinIpLimiter.consume(ip);
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
      return res.status(429).json({
        error: `Previše pokušaja prijave. Pokušaj ponovno za ${ipDecision.retryAfterSec} sekundi.`,
      });
    }

    const { profileId, pin } = req.body || {};
    if (!isValidProfileId(profileId)) {
      return res.status(400).json({ error: 'Nepoznat profil.' });
    }

    const lockKey = `profile:${profileId}`;
    const lockStatus = pinLockout.check(lockKey);
    if (lockStatus.locked) {
      res.setHeader('Retry-After', String(lockStatus.retryAfterSec));
      return res.status(429).json({
        error: `Profil je privremeno zaključan zbog previše pogrešnih PIN-ova. Pokušaj ponovno za ${lockStatus.retryAfterSec} sekundi.`,
      });
    }

    const profile = devStore.profiles[profileId];
    if (!profile.pinHash) {
      return res.status(400).json({ error: 'PIN još nije postavljen za ovaj profil.' });
    }

    const pinStr = typeof pin === 'string' ? pin.trim() : '';
    const ok = await verifyPinHashAsync(pinStr, profile.pinHash);
    if (!ok) {
      const afterFail = pinLockout.recordFailure(lockKey);
      if (afterFail.locked) {
        res.setHeader('Retry-After', String(afterFail.retryAfterSec));
        return res.status(429).json({
          error: `Previše pogrešnih pokušaja. Profil je zaključan na ${afterFail.retryAfterSec} sekundi.`,
        });
      }
      return res.status(401).json({ error: 'Pogrešan PIN. Pokušaj ponovno.' });
    }

    pinLockout.reset(lockKey);
    const issued = issueSignedSessionToken(sessionSigningSecret, {
      profileId,
      uid: profile.ownerUid,
      pinVersion: profile.pinVersion,
      ttlSec: sessionTtlSec,
    });

    return res.json({
      ok: true,
      token: issued.token,
      expiresAt: issued.payload.exp * 1000,
    });
  });

  // Rotate active v2 signed session token (dev only)
  app.post('/api/profiles/refresh', (req, res) => {
    if (isProd || !devLocalStoreEnabled) {
      return res.status(410).json({
        error: 'Lokalne PIN sesije nisu dostupne u produkciji.',
      });
    }

    const ipDecision = sessionOpsIpLimiter.consume(getClientIp(req));
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
      return res.status(429).json({ error: 'Previše zahtjeva. Pokušaj ponovno kasnije.' });
    }

    const devCaller = resolveDevSessionCaller(req);
    if (!devCaller || devCaller.kind !== 'session_v2') {
      return res.status(401).json({ error: 'Sesija je neispravna ili je istekla.' });
    }

    revocationStore.revoke(devCaller.jti, devCaller.exp);
    const profile = devStore.profiles[devCaller.profileId];
    const issued = issueSignedSessionToken(sessionSigningSecret, {
      profileId: devCaller.profileId,
      uid: profile.ownerUid,
      pinVersion: profile.pinVersion,
      ttlSec: sessionTtlSec,
    });

    return res.json({
      ok: true,
      token: issued.token,
      expiresAt: issued.payload.exp * 1000,
    });
  });

  // Revoke active v2 session token on lock/logout
  app.post('/api/profiles/logout', (req, res) => {
    const ipDecision = sessionOpsIpLimiter.consume(getClientIp(req));
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
      return res.status(429).json({ error: 'Previše zahtjeva.' });
    }

    if (!isProd && devLocalStoreEnabled && sessionSigningSecret) {
      const devCaller = resolveDevSessionCaller(req);
      if (devCaller && devCaller.kind === 'session_v2') {
        revocationStore.revoke(devCaller.jti, devCaller.exp);
      }
    }

    return res.json({ ok: true });
  });

  // Local dev fallback user-data endpoints (410 Gone in production; authenticated + strict profileId in dev)
  app.get('/api/user-data', async (req, res) => {
    if (isProd || !devLocalStoreEnabled) {
      return res.status(410).json({
        error: 'Produkcija koristi isključivo Firestore pohranu. Lokalni JSON store nije dostupan.',
      });
    }

    const ipDecision = dataIpLimiter.consume(getClientIp(req));
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
      return res.status(429).json({ error: 'Previše zahtjeva.' });
    }

    const rawProfile = req.query.profileId;
    if (!isValidProfileId(rawProfile)) {
      return res.status(400).json({ error: 'Nedostaje ili je neispravan profileId.' });
    }

    const authResult = await authenticateRequest(req, { expectedProfileId: rawProfile });
    if (!authResult.caller) {
      return res.status(authResult.status).json({ error: authResult.error });
    }

    const subDecision = dataSubjectLimiter.consume(authResult.caller.subjectKey);
    if (!subDecision.allowed) {
      res.setHeader('Retry-After', String(subDecision.retryAfterSec));
      return res.status(429).json({ error: 'Previše zahtjeva za ovaj profil.' });
    }

    const profileData = devStore.profiles[rawProfile];
    return res.json({
      success: true,
      data: {
        progression: profileData.progression,
        workoutLogs: profileData.workoutLogs,
        todayState: profileData.todayState,
        updatedAt: profileData.updatedAt,
      },
    });
  });

  app.post('/api/user-data', async (req, res) => {
    if (isProd || !devLocalStoreEnabled) {
      return res.status(410).json({
        error: 'Produkcija koristi isključivo Firestore pohranu. Lokalni JSON store nije dostupan.',
      });
    }

    const ipDecision = dataIpLimiter.consume(getClientIp(req));
    if (!ipDecision.allowed) {
      res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
      return res.status(429).json({ error: 'Previše zahtjeva.' });
    }

    try {
      const { profileId: rawProfile, progression, workoutLogs, todayState, removedLogKeys } =
        req.body || {};
      if (!isValidProfileId(rawProfile)) {
        return res.status(400).json({ error: 'Nedostaje ili je neispravan profileId.' });
      }

      const authResult = await authenticateRequest(req, { expectedProfileId: rawProfile });
      if (!authResult.caller) {
        return res.status(authResult.status).json({ error: authResult.error });
      }

      const subDecision = dataSubjectLimiter.consume(authResult.caller.subjectKey);
      if (!subDecision.allowed) {
        res.setHeader('Retry-After', String(subDecision.retryAfterSec));
        return res.status(429).json({ error: 'Previše zahtjeva za ovaj profil.' });
      }

      const existing = devStore.profiles[rawProfile];
      const existingLogs = Array.isArray(existing.workoutLogs) ? existing.workoutLogs : [];
      const incomingLogs = Array.isArray(workoutLogs) ? workoutLogs : [];
      const removedSet = new Set<string>(
        Array.isArray(removedLogKeys)
          ? removedLogKeys.filter((k: unknown): k is string => typeof k === 'string')
          : []
      );

      const logMap = new Map<string, any>();
      existingLogs.forEach((l: any) => {
        if (l && l.dateKey && l.workoutId) {
          const key = `${l.dateKey}_${l.workoutId}`;
          if (!removedSet.has(key)) logMap.set(key, l);
        }
      });
      incomingLogs.forEach((l: any) => {
        if (l && l.dateKey && l.workoutId) {
          const key = `${l.dateKey}_${l.workoutId}`;
          if (!removedSet.has(key)) logMap.set(key, l);
        }
      });
      const mergedLogs = Array.from(logMap.values()).sort((a, b) =>
        String(b.dateKey || '').localeCompare(String(a.dateKey || ''))
      );

      const prevProg = existing.progression || {};
      const nextProg = progression || {};
      const prevLast = String(prevProg.lastCompletedDate || '');
      const nextLast = String(nextProg.lastCompletedDate || '');
      const incomingIsNewer =
        removedSet.size > 0 ||
        nextLast > prevLast ||
        (nextLast === prevLast &&
          (incomingLogs.length >= existingLogs.length || (nextProg.xp || 0) >= (prevProg.xp || 0)));

      const benchMap = new Map<string, any>();
      (Array.isArray(prevProg.benchmarkHistory) ? prevProg.benchmarkHistory : []).forEach((b: any) =>
        benchMap.set(b?.dateKey || b?.id, b)
      );
      (Array.isArray(nextProg.benchmarkHistory) ? nextProg.benchmarkHistory : []).forEach((b: any) =>
        benchMap.set(b?.dateKey || b?.id, b)
      );

      const baseProg = incomingIsNewer ? { ...prevProg, ...nextProg } : { ...nextProg, ...prevProg };
      const mergedProgression = progression
        ? {
            ...baseProg,
            lastCompletedDate:
              removedSet.size > 0
                ? nextProg.lastCompletedDate || null
                : nextLast > prevLast
                ? nextProg.lastCompletedDate
                : prevProg.lastCompletedDate || nextProg.lastCompletedDate || null,
            totalWorkoutsCompleted: Math.max(
              prevProg.totalWorkoutsCompleted || 0,
              nextProg.totalWorkoutsCompleted || 0,
              mergedLogs.filter((l: any) => l.status === 'completed').length
            ),
            restDaysCount: Math.max(
              prevProg.restDaysCount || 0,
              nextProg.restDaysCount || 0,
              mergedLogs.filter((l: any) => l.status === 'rest_day').length
            ),
            bestStreak: Math.max(prevProg.bestStreak || 0, nextProg.bestStreak || 0),
            xp: Math.max(prevProg.xp || 0, nextProg.xp || 0),
            spentXp: Math.max(prevProg.spentXp || 0, nextProg.spentXp || 0),
            backRehabCount: Math.max(prevProg.backRehabCount || 0, nextProg.backRehabCount || 0),
            unlockedBadges: Array.from(
              new Set([
                ...(Array.isArray(prevProg.unlockedBadges) ? prevProg.unlockedBadges : []),
                ...(Array.isArray(nextProg.unlockedBadges) ? nextProg.unlockedBadges : []),
              ])
            ),
            readinessHistory: {
              ...(prevProg.readinessHistory || {}),
              ...(nextProg.readinessHistory || {}),
            },
            benchmarkHistory: Array.from(benchMap.values()).sort((a, b) => {
              const byDate = String(a?.dateKey || '').localeCompare(String(b?.dateKey || ''));
              if (byDate !== 0) return byDate;
              return String(a?.id || '').localeCompare(String(b?.id || ''));
            }),
            equipmentInventory: Array.isArray(nextProg.equipmentInventory)
              ? nextProg.equipmentInventory
              : Array.isArray(prevProg.equipmentInventory)
              ? prevProg.equipmentInventory
              : [...DEFAULT_EQUIPMENT_INVENTORY],
          }
        : existing.progression;

      devStore.profiles[rawProfile] = {
        ...existing,
        progression: mergedProgression,
        workoutLogs: mergedLogs,
        todayState: todayState !== undefined ? todayState : existing.todayState,
        updatedAt: new Date().toISOString(),
      };
      persistDevStoreToDisk();

      return res.json({ success: true, updatedAt: devStore.profiles[rawProfile].updatedAt });
    } catch (error: any) {
      console.error('Error saving user data:', error);
      return res.status(500).json({ error: 'Failed to save user data' });
    }
  });

  // Server-side proxy endpoint for interactive multi-turn AI Coach consultations
  app.post('/api/ai-coach', async (req, res) => {
    try {
      const {
        profileId,
        userMessage,
        conversationHistory = [],
        currentStreak = 0,
        todayWorkoutTitle,
        todayWorkoutType,
        todayExercises = [],
        todayReadiness,
        activeTataMode = 'standard',
        isDadMode = true,
        recentWorkouts = [],
        benchmarkSummary = '',
        loadMonitorContext = '',
        equipmentInventory,
      } = req.body || {};

      if (profileId !== undefined && !isValidProfileId(profileId)) {
        return res.status(400).json({ error: 'Neispravan profileId.' });
      }

      const authResult = await authenticateRequest(req, {
        expectedProfileId: isValidProfileId(profileId) ? profileId : undefined,
      });
      if (!authResult.caller) {
        return res.status(authResult.status).json({ error: authResult.error });
      }

      const ipDecision = aiIpLimiter.consume(getClientIp(req));
      if (!ipDecision.allowed) {
        res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
        return res.status(429).json({
          error: `Dosegnuto je ograničenje AI upita. Pokušaj ponovno za ${ipDecision.retryAfterSec} sekundi.`,
        });
      }
      const shortSubDecision = aiSubjectShortLimiter.consume(authResult.caller.subjectKey);
      if (!shortSubDecision.allowed) {
        res.setHeader('Retry-After', String(shortSubDecision.retryAfterSec));
        return res.status(429).json({
          error: `Dosegnuto je ograničenje AI upita za tvoj račun. Pokušaj za ${shortSubDecision.retryAfterSec} sekundi.`,
        });
      }
      const longSubDecision = aiSubjectLongLimiter.consume(authResult.caller.subjectKey);
      if (!longSubDecision.allowed) {
        res.setHeader('Retry-After', String(longSubDecision.retryAfterSec));
        return res.status(429).json({
          error: `Dosegnuto je satno ograničenje AI upita. Pokušaj za ${longSubDecision.retryAfterSec} sekundi.`,
        });
      }

      const messageText = typeof userMessage === 'string' ? userMessage.trim() : '';
      if (!messageText) {
        return res.status(400).json({ error: 'Poruka ne može biti prazna.' });
      }
      if (messageText.length > 2000) {
        return res.status(400).json({ error: 'Poruka je predugačka (maksimalno 2000 znakova).' });
      }
      if (Array.isArray(conversationHistory) && conversationHistory.length > 12) {
        return res.status(400).json({ error: 'Povijest razgovora prelazi ograničenje (maks. 12 poruka).' });
      }
      if (Array.isArray(todayExercises) && todayExercises.length > 30) {
        return res.status(400).json({ error: 'Popis vježbi prelazi dopuštenu veličinu.' });
      }
      if (Array.isArray(recentWorkouts) && recentWorkouts.length > 10) {
        return res.status(400).json({ error: 'Popis nedavnih treninga prelazi dopuštenu veličinu.' });
      }
      if (typeof loadMonitorContext === 'string' && loadMonitorContext.length > 1500) {
        return res.status(400).json({ error: 'Kontekst opterećenja je predugačak.' });
      }
      if (typeof benchmarkSummary === 'string' && benchmarkSummary.length > 500) {
        return res.status(400).json({ error: 'Sažetak benchmarka je predugačak.' });
      }

      const ai = getGenAIClient();
      if (!ai) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY nije konfiguriran na poslužitelju. Provjeri Settings > Secrets panel.',
        });
      }

      const readinessSummary = todayReadiness
        ? `Razina spremnosti: ${String(todayReadiness.level || '').toUpperCase().slice(0, 20)} | San (zadnja 24h): ${todayReadiness.sleepHours24h !== undefined ? `${todayReadiness.sleepHours24h}h` : String(todayReadiness.sleepQuality || '').slice(0, 20)} | Energija: ${String(todayReadiness.energyLevel || '').slice(0, 20)} | Nelagoda u zglobovima/tijelu: ${String(todayReadiness.jointOrSpinePain || '').slice(0, 20)} | Mišićna upala (DOMS): ${String(todayReadiness.muscleSoreness || '').slice(0, 20)} | Razlog sustava: ${String(todayReadiness.recommendationReason || '').slice(0, 240)}`
        : 'Korisnik još nije ispunio današnju procjenu spremnosti.';

      const recentLogsSummary =
        Array.isArray(recentWorkouts) && recentWorkouts.length > 0
          ? recentWorkouts
              .slice(0, 7)
              .map((l: any) => {
                const metricsPart = l?.metricsSummary
                  ? `, parametri: ${String(l.metricsSummary).slice(0, 140)}`
                  : '';
                const notesPart = l?.userNotes
                  ? `, bilješka: "${String(l.userNotes).slice(0, 200)}"`
                  : '';
                const painPart =
                  typeof l?.painRating === 'number' ? `, bol: ${l.painRating}/5` : '';
                return `- ${String(l?.dateKey || '').slice(0, 20)}: ${String(l?.title || '').slice(0, 80)} (${String(l?.type || '').slice(0, 30)}, status: ${String(l?.status || '').slice(0, 20)}${painPart}${metricsPart}${notesPart})`;
              })
              .join('\n')
          : 'Nema zabilježenih nedavnih treninga.';

      const exercisesSummary =
        Array.isArray(todayExercises) && todayExercises.length > 0
          ? todayExercises
              .slice(0, 30)
              .map(
                (e: any) =>
                  `- ID: "${String(e?.id || '').slice(0, 80)}" | Naziv: "${String(e?.name || '').slice(0, 100)}" | Serije/Ponavljanja: ${e?.sets || '?'}x ${String(e?.reps || '?').slice(0, 50)} | Mišići: ${(Array.isArray(e?.targetMuscles) ? e.targetMuscles : []).slice(0, 5).map((m: unknown) => String(m).slice(0, 30)).join(', ')}`
              )
              .join('\n')
          : 'Nema popisa vježbi.';

      // Never read user-data-store.json in production; use validated request payload only
      const resolvedEquipmentInventory = Array.isArray(equipmentInventory)
        ? equipmentInventory
        : !isProd && devLocalStoreEnabled && isValidProfileId(profileId)
        ? devStore.profiles[profileId]?.progression?.equipmentInventory
        : undefined;

      const safeBenchmarkSummary =
        typeof benchmarkSummary === 'string' ? benchmarkSummary.trim().slice(0, 500) : '';
      const safeLoadMonitor =
        typeof loadMonitorContext === 'string' ? loadMonitorContext.trim().slice(0, 1500) : '';

      const equipmentRulesBlock = buildEquipmentRulesBlock(
        resolvedEquipmentInventory,
        safeBenchmarkSummary || undefined
      );

      const benchmarkContextLine = safeBenchmarkSummary
        ? `- Benchmark skaliranje i trenutna snaga: ${safeBenchmarkSummary}`
        : '- Benchmark još nije zabilježen — koristi umjerene polazne serije (8-12 ponavljanja, 30-40s izdržaji).';

      const systemInstruction = buildAiCoachSystemInstruction({
        equipmentRulesBlock,
        todayWorkoutTitle:
          typeof todayWorkoutTitle === 'string' ? todayWorkoutTitle.slice(0, 120) : undefined,
        todayWorkoutType:
          typeof todayWorkoutType === 'string' ? todayWorkoutType.slice(0, 40) : undefined,
        activeTataMode: String(activeTataMode || 'standard').slice(0, 20),
        isDadMode: Boolean(isDadMode),
        readinessSummary,
        currentStreak: Number.isFinite(Number(currentStreak))
          ? Math.max(0, Math.min(10000, Math.round(Number(currentStreak))))
          : 0,
        benchmarkContextLine,
        exercisesSummary,
        recentLogsSummary,
        loadMonitorContext: safeLoadMonitor,
      });

      const formattedHistory = Array.isArray(conversationHistory)
        ? conversationHistory
            .filter((m: any) => m && typeof m.text === 'string' && m.text.trim())
            .slice(-12)
            .map((m: any) => ({
              role: m.role === 'user' ? 'user' : 'model',
              parts: [{ text: String(m.text).slice(0, 2000) }],
            }))
        : [];

      const callModelWithChat = async (modelName: string): Promise<string> => {
        const config: Record<string, any> = { systemInstruction };
        if (modelName === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        const chat = ai.chats.create({
          model: modelName,
          config,
          history: formattedHistory,
        });
        const response = await Promise.race([
          chat.sendMessage({ message: messageText }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Request timeout (503 unavailable)')), 15000)
          ),
        ]);
        return response.text || '';
      };

      const sleepMs = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
      const modelAttempts: Array<{ model: string; delayBeforeMs: number }> = [
        { model: 'gemini-4-hydrogen', delayBeforeMs: 0 },
        { model: 'gemini-3.1-flash-lite', delayBeforeMs: 250 },
        { model: 'gemini-3.1-flash-lite', delayBeforeMs: 1500 },
      ];

      let text = '';
      let lastError: any = null;

      for (let i = 0; i < modelAttempts.length; i++) {
        const attempt = modelAttempts[i];
        if (attempt.delayBeforeMs > 0) {
          await sleepMs(attempt.delayBeforeMs);
        }
        try {
          text = await callModelWithChat(attempt.model);
          lastError = null;
          break;
        } catch (err: any) {
          lastError = err;
          const errStatus = Number(err?.status || err?.code || 0);
          const errMsg = String(err?.message || err);
          console.warn(`Gemini attempt ${i + 1} (${attempt.model}) failed:`, errStatus || '', errMsg);
          if (
            errStatus === 402 ||
            errStatus === 401 ||
            errStatus === 403 ||
            errMsg.toLowerCase().includes('prepayment') ||
            errMsg.toLowerCase().includes('credits are depleted') ||
            errMsg.toLowerCase().includes('api key')
          ) {
            break;
          }
          if (i === 1 && (errStatus === 429 || errMsg.toLowerCase().includes('resource_exhausted'))) {
            break;
          }
        }
      }

      if (lastError) {
        throw lastError;
      }

      const extractTaggedJsonBlock = (
        source: string,
        tagPrefix: string
      ): { parsed: any; fullMatch: string } | null => {
        const startIdx = source.indexOf(tagPrefix);
        if (startIdx === -1) return null;
        const braceStart = source.indexOf('{', startIdx + tagPrefix.length);
        if (braceStart === -1) return null;

        let depth = 0;
        let inString = false;
        let escaped = false;
        let braceEnd = -1;

        for (let i = braceStart; i < source.length; i++) {
          const ch = source[i];
          if (inString) {
            if (escaped) {
              escaped = false;
            } else if (ch === '\\') {
              escaped = true;
            } else if (ch === '"') {
              inString = false;
            }
            continue;
          }
          if (ch === '"') {
            inString = true;
          } else if (ch === '{') {
            depth += 1;
          } else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              braceEnd = i;
              break;
            }
          }
        }

        if (braceEnd === -1) return null;
        const closingBracket = source.indexOf(']', braceEnd);
        const endSlice = closingBracket !== -1 ? closingBracket + 1 : braceEnd + 1;
        const jsonStr = source.slice(braceStart, braceEnd + 1);
        try {
          return {
            parsed: JSON.parse(jsonStr),
            fullMatch: source.slice(startIdx, endSlice),
          };
        } catch (err) {
          console.warn(`Failed to parse ${tagPrefix} JSON:`, err);
          return null;
        }
      };

      const allowedCustomTypes = new Set([
        'calisthenics',
        'pyramid',
        'emom',
        'tabata',
        'squat_challenge',
        'isometrics',
        'animal_flow',
        'shadow_boxing',
        'core_challenge',
        'challenge',
        'walking_challenge',
        'running',
        'back_bulletproof',
        'recovery_choice',
      ]);

      let recommendedType: string | undefined = undefined;
      let exerciseReplacement: any = undefined;
      let customWorkout: any = undefined;
      let workingText = text;

      const customWorkoutBlock = extractTaggedJsonBlock(workingText, '[PRILAGODENI_TRENING:');
      if (
        customWorkoutBlock &&
        Array.isArray(customWorkoutBlock.parsed?.exercises) &&
        customWorkoutBlock.parsed.exercises.length > 0
      ) {
        const p = customWorkoutBlock.parsed;
        const nowStamp = Date.now();
        const safeType = allowedCustomTypes.has(String(p.type || '').toLowerCase())
          ? String(p.type).toLowerCase()
          : 'calisthenics';
        const safeIntensity =
          p.intensity === 'Lagan' || p.intensity === 'Visok' ? p.intensity : 'Umjeren';
        const sanitizedExercises = p.exercises.slice(0, 8).map((ex: any, idx: number) => {
          const sets = Math.max(1, Math.min(15, Math.round(Number(ex.sets) || 3)));
          const isTimed = Boolean(ex.isTimed || (Number(ex.durationSeconds) > 0 && !ex.targetCount));
          const durationSeconds =
            Number(ex.durationSeconds) > 0
              ? Math.min(300, Math.round(Number(ex.durationSeconds)))
              : undefined;
          let targetCount =
            Number(ex.targetCount) > 0
              ? Math.min(500, Math.round(Number(ex.targetCount)))
              : durationSeconds || 12;
          const exName = String(ex.name || `Vježba ${idx + 1}`).trim().slice(0, 100);
          const repsStr = String(
            ex.reps ||
              (isTimed && durationSeconds ? `${durationSeconds} sek` : `${targetCount} ponavljanja`)
          ).slice(0, 80);
          const isPyramid = /piramid|1\s*[-–]\s*2\s*[-–]\s*3/i.test(repsStr);
          const isTotalDailyTarget = Boolean(ex.isTotalDailyTarget) || isPyramid;

          if (!isTotalDailyTarget && sets > 1) {
            if (isTimed && durationSeconds && targetCount > durationSeconds * 1.5) {
              const div = targetCount / sets;
              if (div >= durationSeconds * 0.85 && div <= durationSeconds * 1.15) {
                targetCount = durationSeconds;
              }
            } else {
              const timesMatch = repsStr.match(/\d+\s*[x×]\s*(\d+)(?:\s*[-–]\s*(\d+))?/i);
              const rangeMatch = timesMatch || repsStr.match(/(\d+)(?:\s*[-–]\s*(\d+))?/);
              if (rangeMatch) {
                const lo = parseInt(rangeMatch[1], 10);
                const hi = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : lo;
                const minVal = Math.min(lo, hi);
                const maxVal = Math.max(lo, hi);
                const div = targetCount / sets;
                if (
                  maxVal > 0 &&
                  targetCount > maxVal * 1.5 &&
                  div >= minVal * 0.85 &&
                  div <= maxVal * 1.15
                ) {
                  targetCount = Math.round(div);
                }
              }
            }
          }

          return {
            id: `ai_ex_${idx + 1}_${nowStamp}`,
            name: exName,
            croatianName: exName,
            sets,
            reps: repsStr,
            targetCount,
            isTotalDailyTarget,
            isTimed,
            durationSeconds,
            restSeconds: Math.max(10, Math.min(180, Math.round(Number(ex.restSeconds) || 45))),
            tempo: String(ex.tempo || 'Kontrolirano').slice(0, 40),
            description: String(
              ex.description || 'Izvedi kontrolirano s fokusom na čistu formu.'
            ).slice(0, 450),
            backFriendlyTip: String(
              ex.backFriendlyTip || 'Drži neutralnu kralježnicu i aktivan trup bez trzaja.'
            ).slice(0, 260),
            targetMuscles:
              Array.isArray(ex.targetMuscles) && ex.targetMuscles.length > 0
                ? ex.targetMuscles.slice(0, 5).map((m: any) => String(m).slice(0, 40))
                : ['Gornji dio', 'Snaga'],
          };
        });

        customWorkout = {
          id: `ai_custom_${safeType}_${nowStamp}`,
          dateKey: '',
          title: String(p.title || 'AI Prilagođeni Trening').trim().slice(0, 120),
          type: safeType,
          typeLabel: String(p.typeLabel || 'AI Prilagođeni Trening').trim().slice(0, 50),
          tagline: String(p.tagline || 'Složeno prema tvojoj spremnosti i opremi').trim().slice(0, 140),
          durationMin: Math.max(8, Math.min(60, Math.round(Number(p.durationMin) || 20))),
          intensity: safeIntensity,
          level: 2,
          isSplitFriendly: false,
          isMandatoryBackRoutine: false,
          isCustomAiWorkout: true,
          progressionSummary: 'AI prilagodba prema tvom Benchmarku, umoru i dostupnoj opremi',
          exercises: sanitizedExercises,
          description: String(
            p.description || 'Prilagođeni trening složen izravno u razgovoru s AI Trenerom.'
          ).slice(0, 500),
          dadTip: String(
            p.dadTip ||
              'Odradi vlastitim tempom, kontrolirano i u skladu sa svojom spremnošću i opremom.'
          ).slice(0, 260),
        };
        workingText = workingText.replace(customWorkoutBlock.fullMatch, '');
      }

      const replacementBlock = extractTaggedJsonBlock(workingText, '[ZAMJENA_VJEZBE:');
      if (replacementBlock && !customWorkout) {
        const parsed = replacementBlock.parsed;
        const matchedOrig = Array.isArray(todayExercises)
          ? todayExercises.find((e: any) => e.id === parsed.originalExerciseId) || todayExercises[0]
          : undefined;
        const origId = parsed.originalExerciseId || matchedOrig?.id || 'custom_exercise';
        const origName = parsed.originalExerciseName || matchedOrig?.name || 'Vježba iz plana';

        exerciseReplacement = {
          originalExerciseId: origId,
          originalExerciseName: origName,
          replacementExercise: {
            id: `${origId}_replaced_${Date.now()}`,
            name: parsed.replacementName || 'Prilagođena zamjenska vježba',
            croatianName: parsed.replacementName || 'Prilagođena zamjenska vježba',
            sets: Number(parsed.replacementSets) || 2,
            reps: parsed.replacementReps || '10-15 ponavljanja',
            targetCount: Number(parsed.durationSeconds) || 15,
            isTimed: Boolean(parsed.isTimed),
            durationSeconds: Number(parsed.durationSeconds) || undefined,
            tempo: 'Kontrolirano',
            restSeconds: 45,
            description: parsed.description || 'Prilagođena zamjenska vježba.',
            backFriendlyTip:
              parsed.backFriendlyTip || 'Prilagođeno za sigurnu tehniku i dobru posturu.',
            targetMuscles: ['Prilagođeno', 'Stabilnost'],
          },
          reason: parsed.reason || 'AI prilagodba prema razgovoru',
        };
        workingText = workingText.replace(replacementBlock.fullMatch, '');
      }

      if (!customWorkout) {
        const preporukaMap: Array<[string, string]> = [
          ['[PREPORUKA: CALISTHENICS]', 'calisthenics'],
          ['[PREPORUKA: PYRAMID]', 'pyramid'],
          ['[PREPORUKA: EMOM]', 'emom'],
          ['[PREPORUKA: TABATA]', 'tabata'],
          ['[PREPORUKA: SQUAT_CHALLENGE]', 'squat_challenge'],
          ['[PREPORUKA: ISOMETRICS]', 'isometrics'],
          ['[PREPORUKA: ANIMAL_FLOW]', 'animal_flow'],
          ['[PREPORUKA: SHADOW_BOXING]', 'shadow_boxing'],
          ['[PREPORUKA: CHALLENGE]', 'challenge'],
          ['[PREPORUKA: CORE_CHALLENGE]', 'core_challenge'],
          ['[PREPORUKA: WALKING_CHALLENGE]', 'walking_challenge'],
          ['[PREPORUKA: RUNNING]', 'running'],
          ['[PREPORUKA: BACK_BULLETPROOF]', 'back_bulletproof'],
          ['[PREPORUKA: RECOVERY_CHOICE]', 'recovery_choice'],
        ];
        for (const [tag, typeVal] of preporukaMap) {
          if (workingText.includes(tag)) {
            recommendedType = typeVal;
            break;
          }
        }
      }

      const cleanAdvice = workingText
        .replace(/\[PRILAGODENI_TRENING:[\s\S]*$/g, '')
        .replace(/\[ZAMJENA_VJEZBE:[\s\S]*?\]/g, '')
        .replace(/\[PREPORUKA:.*?\]/g, '')
        .trim();

      return res.json({
        advice: cleanAdvice,
        recommendedWorkoutType: recommendedType,
        exerciseReplacement,
        customWorkout,
        isFallback: false,
      });
    } catch (error: any) {
      console.error('Server Gemini API Error:', error?.message || error);
      const rawMsg = String(error?.message || '').toLowerCase();
      const statusCode = Number(error?.status || error?.code || 0);

      let friendlyError =
        'AI Trener trenutno nije dostupan zbog poteškoća na poslužitelju. Pokušaj ponovno za par sekundi ili koristi brzu ručnu zamjenu treninga.';
      let httpStatus = 503;

      if (
        statusCode === 402 ||
        rawMsg.includes('prepayment') ||
        rawMsg.includes('credits are depleted')
      ) {
        friendlyError =
          'Krediti za Gemini API na ovom projektu su potrošeni (HTTP 402). Do tada možeš koristiti brzu zamjenu vježbi i treninga.';
        httpStatus = 402;
      } else if (
        statusCode === 503 ||
        rawMsg.includes('503') ||
        rawMsg.includes('high demand') ||
        rawMsg.includes('unavailable') ||
        rawMsg.includes('overloaded')
      ) {
        friendlyError =
          'AI Trener poslužitelj trenutno ima veliku gužvu. Pokušaj ponovno za nekoliko sekundi ili odmah odaberi zamjenski trening jednim klikom ispod.';
        httpStatus = 503;
      } else if (
        statusCode === 429 ||
        rawMsg.includes('429') ||
        rawMsg.includes('quota') ||
        rawMsg.includes('resource_exhausted')
      ) {
        friendlyError =
          'Dosegnuto je privremeno ograničenje upita (kvota) za AI uslugu. Pričekaj kratko i pokušaj ponovno.';
        httpStatus = 429;
      } else if (statusCode === 401 || statusCode === 403 || rawMsg.includes('api key')) {
        friendlyError =
          'Problem s ovlastima AI Trenera na poslužitelju. Provjeri konfiguraciju poslužitelja.';
        httpStatus = 503;
      }

      return res.status(httpStatus).json({ error: friendlyError });
    }
  });

  // Dedicated AI-guided daily readiness assessment endpoint (24h shift-sleep aware, authenticated)
  app.post('/api/ai-readiness', async (req, res) => {
    try {
      const authResult = await authenticateRequest(req);
      if (!authResult.caller) {
        return res.status(authResult.status).json({ error: authResult.error });
      }

      const ipDecision = aiIpLimiter.consume(getClientIp(req));
      if (!ipDecision.allowed) {
        res.setHeader('Retry-After', String(ipDecision.retryAfterSec));
        return res.status(429).json({
          error: `Dosegnuto je ograničenje AI upita. Pokušaj ponovno za ${ipDecision.retryAfterSec} sekundi.`,
        });
      }
      const shortSubDecision = aiSubjectShortLimiter.consume(authResult.caller.subjectKey);
      if (!shortSubDecision.allowed) {
        res.setHeader('Retry-After', String(shortSubDecision.retryAfterSec));
        return res.status(429).json({
          error: `Dosegnuto je ograničenje AI upita za tvoj račun. Pokušaj za ${shortSubDecision.retryAfterSec} sekundi.`,
        });
      }
      const longSubDecision = aiSubjectLongLimiter.consume(authResult.caller.subjectKey);
      if (!longSubDecision.allowed) {
        res.setHeader('Retry-After', String(longSubDecision.retryAfterSec));
        return res.status(429).json({
          error: `Dosegnuto je satno ograničenje AI upita. Pokušaj za ${longSubDecision.retryAfterSec} sekundi.`,
        });
      }

      const {
        userMessage,
        conversationHistory = [],
        dateKey,
        todayWorkoutTitle,
        loadMonitorContext = '',
      } = req.body || {};

      const messageText = typeof userMessage === 'string' ? userMessage.trim() : '';
      if (!messageText) {
        return res.status(400).json({ error: 'Poruka ne može biti prazna.' });
      }
      if (messageText.length > 2000) {
        return res.status(400).json({ error: 'Poruka je predugačka (maksimalno 2000 znakova).' });
      }
      if (Array.isArray(conversationHistory) && conversationHistory.length > 12) {
        return res.status(400).json({ error: 'Povijest razgovora prelazi ograničenje (maks. 12 poruka).' });
      }
      if (typeof loadMonitorContext === 'string' && loadMonitorContext.length > 1500) {
        return res.status(400).json({ error: 'Kontekst opterećenja je predugačak.' });
      }

      const ai = getGenAIClient();
      if (!ai) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY nije konfiguriran na poslužitelju.',
        });
      }

      const todayDateStr =
        typeof dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateKey)
          ? dateKey
          : new Date().toISOString().slice(0, 10);

      const systemInstruction = buildAiReadinessSystemInstruction({
        todayWorkoutTitle:
          typeof todayWorkoutTitle === 'string' ? todayWorkoutTitle.slice(0, 120) : undefined,
        loadMonitorContext:
          typeof loadMonitorContext === 'string' ? loadMonitorContext.trim().slice(0, 1500) : '',
      });

      const formattedHistory = Array.isArray(conversationHistory)
        ? conversationHistory
            .filter((m: any) => m && typeof m.text === 'string' && m.text.trim())
            .slice(-10)
            .map((m: any) => ({
              role: m.role === 'user' ? 'user' : 'model',
              parts: [{ text: String(m.text).slice(0, 2000) }],
            }))
        : [];

      const callModelWithChat = async (modelName: string): Promise<string> => {
        const config: Record<string, any> = { systemInstruction };
        if (modelName === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        const chat = ai.chats.create({
          model: modelName,
          config,
          history: formattedHistory,
        });
        const response = await Promise.race([
          chat.sendMessage({ message: messageText }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Request timeout (503 unavailable)')), 12000)
          ),
        ]);
        return response.text || '';
      };

      const sleepMs = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
      const modelAttempts = [
        { model: 'gemini-4-hydrogen', delayBeforeMs: 0 },
        { model: 'gemini-3.1-flash-lite', delayBeforeMs: 250 },
        { model: 'gemini-3.1-flash-lite', delayBeforeMs: 1200 },
      ];

      let text = '';
      let lastError: any = null;
      for (let i = 0; i < modelAttempts.length; i++) {
        const attempt = modelAttempts[i];
        if (attempt.delayBeforeMs > 0) await sleepMs(attempt.delayBeforeMs);
        try {
          text = await callModelWithChat(attempt.model);
          lastError = null;
          break;
        } catch (err: any) {
          lastError = err;
          const errStatus = Number(err?.status || err?.code || 0);
          const errMsg = String(err?.message || err);
          console.warn(
            `AI readiness attempt ${i + 1} (${attempt.model}) failed:`,
            errStatus || '',
            errMsg
          );
          if (
            errStatus === 402 ||
            errStatus === 401 ||
            errStatus === 403 ||
            errMsg.toLowerCase().includes('prepayment') ||
            errMsg.toLowerCase().includes('credits are depleted') ||
            errMsg.toLowerCase().includes('api key')
          ) {
            break;
          }
          if (i === 1 && (errStatus === 429 || errMsg.toLowerCase().includes('resource_exhausted'))) {
            break;
          }
        }
      }

      if (lastError) {
        throw lastError;
      }

      let readinessRecommendation: any = undefined;
      const match = text.match(/\[PROCJENA_SPREMNOSTI:\s*(\{[\s\S]*?\})\s*\]/);
      if (match) {
        try {
          const parsed = JSON.parse(match[1]);
          const validLevels = ['green', 'yellow', 'red'];
          const validModes = ['micro', 'standard', 'full'];
          const validSleep = ['good', 'normal', 'poor', 'terrible'];
          const validEnergy = ['good', 'average', 'tired', 'exhausted'];
          const validPain = ['none', 'mild', 'moderate', 'severe'];

          const level = validLevels.includes(parsed.level) ? parsed.level : 'yellow';
          const hours =
            typeof parsed.sleepHours24h === 'number' && !Number.isNaN(parsed.sleepHours24h)
              ? Math.max(0, Math.min(16, Math.round(parsed.sleepHours24h * 2) / 2))
              : undefined;
          const derivedSleep =
            hours !== undefined
              ? hours < 3.5
                ? 'terrible'
                : hours < 5
                ? 'poor'
                : hours < 7
                ? 'normal'
                : 'good'
              : 'normal';

          readinessRecommendation = {
            dateKey: todayDateStr,
            sleepHours24h: hours,
            sleepQuality: validSleep.includes(parsed.sleepQuality) ? parsed.sleepQuality : derivedSleep,
            energyLevel: validEnergy.includes(parsed.energyLevel) ? parsed.energyLevel : 'average',
            jointOrSpinePain: validPain.includes(parsed.jointOrSpinePain)
              ? parsed.jointOrSpinePain
              : 'none',
            muscleSoreness: validPain.includes(parsed.muscleSoreness)
              ? parsed.muscleSoreness
              : 'none',
            level,
            recommendedMode: validModes.includes(parsed.recommendedMode)
              ? parsed.recommendedMode
              : level === 'green'
              ? 'standard'
              : 'micro',
            recommendedSplit:
              typeof parsed.recommendedSplit === 'boolean'
                ? parsed.recommendedSplit
                : level !== 'green',
            isVolumeReduced:
              typeof parsed.isVolumeReduced === 'boolean'
                ? parsed.isVolumeReduced
                : level !== 'green',
            volumeReductionPercentage:
              typeof parsed.volumeReductionPercentage === 'number'
                ? Math.max(0, Math.min(60, Math.round(parsed.volumeReductionPercentage)))
                : level === 'red'
                ? 50
                : level === 'yellow'
                ? 25
                : 0,
            recommendationReason:
              typeof parsed.recommendationReason === 'string' && parsed.recommendationReason.trim()
                ? parsed.recommendationReason.trim()
                : 'AI procjena prilagođena tvom snu u zadnja 24h i trenutnom stanju tijela.',
            timestamp: new Date().toISOString(),
          };
        } catch (parseErr) {
          console.warn('Failed parsing PROCJENA_SPREMNOSTI JSON:', parseErr);
        }
      }

      const cleanReply = text.replace(/\[PROCJENA_SPREMNOSTI:[\s\S]*?\]/g, '').trim();

      return res.json({
        reply: cleanReply || 'Spremio sam tvoju procjenu spremnosti za danas!',
        readinessRecommendation,
      });
    } catch (error: any) {
      console.error('Server /api/ai-readiness Error:', error?.message || error);
      const rawMsg = String(error?.message || '').toLowerCase();
      const statusCode = Number(error?.status || error?.code || 0);
      if (statusCode === 402 || rawMsg.includes('prepayment') || rawMsg.includes('credits are depleted')) {
        return res.status(402).json({
          error:
            'Krediti za Gemini API na ovom projektu su potrošeni (HTTP 402). Koristi karticu "Brza procjena".',
        });
      }
      return res.status(503).json({
        error:
          'AI Procjena trenutno ima gužvu na poslužitelju. Pokušaj ponovno za par sekundi ili koristi karticu "Brza procjena".',
      });
    }
  });

  // Catch-all 404 for unknown /api/* routes (never falls through to SPA HTML)
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API ruta ne postoji.' });
  });

  return {
    app,
    firebaseConfigStatus,
    devLocalStoreEnabled,
    revocationStore,
    rateLimitStore,
  };
}

// Direct server boot (only when executed directly, never when imported by tests)
const isMainModule =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  process.on('uncaughtException', err => {
    console.error('Uncaught Exception:', err);
  });
  process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
  });

  const args = process.argv.slice(2);
  const getArgValue = (flag: string) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
  };
  const isProduction = process.env.NODE_ENV === 'production';
  const PORT = Number(
    getArgValue('--port') || (isProduction ? process.env.PORT : undefined) || 3000
  );
  const HOST = '0.0.0.0';

  const { app } = createApp({ isProduction });

  async function startServer() {
    if (!isProduction) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false },
        appType: 'custom',
      });

      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay {}
`);
      });

      app.use(vite.middlewares);

      app.use('*', async (req, res, next) => {
        if (req.originalUrl.startsWith('/api') || req.originalUrl === '/health') {
          return next();
        }
        try {
          const indexHtmlPath = path.resolve(__dirname, 'index.html');
          const rawHtml = fs.readFileSync(indexHtmlPath, 'utf-8');
          const template = await vite.transformIndexHtml(req.originalUrl, rawHtml);
          res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
        } catch (e: any) {
          vite.ssrFixStacktrace(e);
          next(e);
        }
      });
    } else {
      const distPath = path.resolve(__dirname, 'dist');
      app.use(express.static(distPath));
      app.get('*', (req, res) => {
        if (req.originalUrl.startsWith('/api') || req.originalUrl === '/health') {
          return res.status(404).json({ error: 'Not found' });
        }
        res.sendFile(path.resolve(distPath, 'index.html'));
      });
    }

    app.listen(PORT, HOST, () => {
      console.log(`Server is running on http://${HOST}:${PORT}`);
    });
  }

  startServer();
}
