import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  InMemoryRateLimitStore,
  ProgressivePinLockout,
  type RateLimitStore,
  SlidingWindowRateLimiter,
} from './src/server/rateLimiter.ts';
import {
  createFirebaseAdminIdTokenVerifier,
  DEFAULT_SESSION_TTL_SEC,
  extractBearerToken,
  type FirebaseIdTokenVerifier,
  type FirebaseRuntimeConfigStatus,
  hashPinAsync,
  isCallerAllowedByOwnerAllowlist,
  issueSignedSessionToken,
  type OwnerAllowlistConfig,
  parseOwnerAllowlistFromEnv,
  type ServerProfileId,
  SessionRevocationStore,
  timingSafeStringEqual,
  validateFirebaseRuntimeConfig,
  type VerifiedFirebaseCaller,
  verifyPinHashAsync,
  verifySignedSessionToken,
} from './src/server/auth.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type ProfileId = ServerProfileId;

function isValidProfileId(val: unknown): val is ProfileId {
  return val === 'joza';
}

/**
 * Mirrors src/utils/workoutLogSanitizer.ts getCanonicalWorkoutLogIdentity.
 * Session-backed logs are keyed by immutable sessionId; legacy logs retain
 * dateKey + workoutId so old records remain addressable without fabricated IDs.
 */
function getServerWorkoutLogIdentity(log: any): string {
  const dateKey = typeof log?.dateKey === 'string' ? log.dateKey.trim() : '';
  const workoutId =
    typeof log?.workoutId === 'string' && log.workoutId.trim()
      ? log.workoutId.trim()
      : 'session';
  const sessionId =
    typeof log?.sessionId === 'string' &&
    log.sessionId.length >= 1 &&
    log.sessionId.length <= 128 &&
    /^[a-zA-Z0-9_\\-]+$/.test(log.sessionId)
      ? log.sessionId
      : undefined;

  return sessionId
    ? `session::${dateKey}::${sessionId}`
    : `legacy::${dateKey}__${workoutId}`;
}

const DEFAULT_EQUIPMENT_INVENTORY = [
  'yoga_mat',
  'yoga_blocks',
  'mini_parallettes',
  'light_open_band',
];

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

  // Development-only local JSON store (NEVER read, created, or written in production)
  const userDataFile =
    options.userDataFilePath ||
    (!isProd && process.env.TATAFIT_USER_DATA_FILE
      ? path.resolve(process.env.TATAFIT_USER_DATA_FILE)
      : path.resolve(__dirname, 'user-data-store.json'));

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
      const isRemoved = (log: any, identity: string) => {
        if (removedSet.has(identity)) return true;
        // Backward compatibility for existing callers deleting a legacy log by date_workout.
        if (!log?.sessionId && removedSet.has(`${log.dateKey}_${log.workoutId}`)) return true;
        return false;
      };
      existingLogs.forEach((l: any) => {
        if (l && l.dateKey && l.workoutId) {
          const key = getServerWorkoutLogIdentity(l);
          if (!isRemoved(l, key)) logMap.set(key, l);
        }
      });
      incomingLogs.forEach((l: any) => {
        if (l && l.dateKey && l.workoutId) {
          const key = getServerWorkoutLogIdentity(l);
          if (!isRemoved(l, key)) logMap.set(key, l);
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
            completionEventIds: Array.from(
              new Set(
                [
                  ...(incomingIsNewer
                    ? (prevProg.completionEventIds || [])
                    : (nextProg.completionEventIds || [])),
                  ...(incomingIsNewer
                    ? (nextProg.completionEventIds || [])
                    : (prevProg.completionEventIds || [])),
                ].filter(
                  (id: unknown): id is string =>
                    typeof id === 'string' && id.length > 0 && id.length <= 256
                )
              )
            ).slice(-500),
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
