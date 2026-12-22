import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  createApp,
  CreateAppOptions,
} from '../server';
import {
  createFirebaseAdminIdTokenVerifier,
  hashPinAsync,
  isCallerAllowedByOwnerAllowlist,
  issueSignedSessionToken,
  validateFirebaseRuntimeConfig,
  VerifiedFirebaseCaller,
  verifyPinHashAsync,
  verifySignedSessionToken,
} from '../src/server/auth';
import {
  computeProgressiveLockoutDurationMs,
  InMemoryRateLimitStore,
  ProgressivePinLockout,
  SlidingWindowRateLimiter,
} from '../src/server/rateLimiter';
import {
  archiveAndClearActiveLocalCache,
  bindLocalCacheToUid,
  BOUND_OWNER_STORAGE_KEY,
  createPreMigrationLocalBackup,
  evaluateLocalMigrationState,
  getBoundLocalOwner,
  getProfileStorageKeysForMigration,
  inspectLocalProfileData,
  readRawLocalDataForMigration,
  StorageLike,
} from '../src/utils/localDataMigration';
import {
  clearActiveProfileSession,
  getCleanInitialProgression,
  getProfileToken,
  setActiveProfileSession,
} from '../src/utils/storage';
import {
  buildDeterministicDailyReadiness,
  calculateDeterministicReadinessAnalysis,
  deriveBucketFromReadiness,
} from '../src/components/ReadinessModal';
import { BOTTOM_NAV_TAB_IDS } from '../src/components/BottomNav';
import { getAdaptiveDailyPlan } from '../src/utils/dailyWorkoutGenerator';
import { transformExerciseForMode } from '../src/utils/exerciseTarget';

// Helper: start an ephemeral HTTP server around createApp(...)
async function withTestServer(
  options: CreateAppOptions,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { app } = createApp(options);
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

function makeTempDir(prefix = 'tatafit-sec-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
  };
}

const VERIFIED_USER_A: VerifiedFirebaseCaller = {
  uid: 'uid_owner_a_12345',
  email: 'owner.a@example.com',
  emailVerified: true,
};

const VERIFIED_USER_B: VerifiedFirebaseCaller = {
  uid: 'uid_other_b_67890',
  email: 'other.b@example.com',
  emailVerified: true,
};

function makeFakeVerifier(map: Record<string, VerifiedFirebaseCaller | null>) {
  return async (token: string): Promise<VerifiedFirebaseCaller | null> => {
    return Object.prototype.hasOwnProperty.call(map, token) ? map[token] : null;
  };
}

// ============================================================================
// 1. Official Firebase Admin SDK Verifier & Config Validation
// ============================================================================

test('Official Firebase Admin SDK verifyIdToken rejects malformed and unsigned tokens', async () => {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const status = validateFirebaseRuntimeConfig(configPath);
  assert.equal(status.valid, true, 'firebase-applet-config.json must be valid');
  assert.ok(status.projectId);
  assert.ok(status.firestoreDatabaseId);

  const verifier = createFirebaseAdminIdTokenVerifier(status.projectId!);
  assert.equal(await verifier(''), null);
  assert.equal(await verifier('not-a-jwt'), null);

  // Forged alg:none JWT must be rejected by official Firebase Admin SDK
  const forgedHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const forgedPayload = Buffer.from(
    JSON.stringify({
      sub: 'attacker',
      uid: 'attacker',
      email: 'attacker@example.com',
      email_verified: true,
      aud: status.projectId,
      iss: `https://securetoken.google.com/${status.projectId}`,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString('base64url');
  assert.equal(await verifier(`${forgedHeader}.${forgedPayload}.`), null);
  assert.equal(await verifier(`${forgedHeader}.${forgedPayload}.invalidsig`), null);
});

test('validateFirebaseRuntimeConfig fails closed on missing or placeholder config', () => {
  const tmp = makeTempDir();
  try {
    const missing = validateFirebaseRuntimeConfig(path.join(tmp, 'does-not-exist.json'));
    assert.equal(missing.valid, false);

    const placeholderPath = path.join(tmp, 'placeholder.json');
    fs.writeFileSync(
      placeholderPath,
      JSON.stringify({ projectId: 'YOUR_PROJECT_ID', firestoreDatabaseId: 'db' })
    );
    const placeholder = validateFirebaseRuntimeConfig(placeholderPath);
    assert.equal(placeholder.valid, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Owner allowlist enforces fail-closed email and UID checks when configured', () => {
  assert.equal(isCallerAllowedByOwnerAllowlist(VERIFIED_USER_A, {}), true);
  assert.equal(
    isCallerAllowedByOwnerAllowlist(VERIFIED_USER_A, { allowedEmails: ['OWNER.A@example.com'] }),
    true
  );
  assert.equal(
    isCallerAllowedByOwnerAllowlist(VERIFIED_USER_B, { allowedEmails: ['owner.a@example.com'] }),
    false
  );
  assert.equal(
    isCallerAllowedByOwnerAllowlist(VERIFIED_USER_A, { allowedUids: [VERIFIED_USER_A.uid] }),
    true
  );
  assert.equal(
    isCallerAllowedByOwnerAllowlist(VERIFIED_USER_B, { allowedUids: [VERIFIED_USER_A.uid] }),
    false
  );
});

// ============================================================================
// 2. Async scrypt PIN hashing & Signed v2 session tokens
// ============================================================================

test('hashPinAsync / verifyPinHashAsync supports new scrypt$ format and legacy salt:hex format', async () => {
  const hashed = await hashPinAsync('2468');
  assert.ok(hashed.startsWith('scrypt$16384$8$1$'));
  assert.equal(await verifyPinHashAsync('2468', hashed), true);
  assert.equal(await verifyPinHashAsync('1111', hashed), false);

  // Legacy salt:hex format generated by prior implementation
  const legacySalt = crypto.randomBytes(16).toString('hex');
  const legacyDerived = crypto.scryptSync('1357', legacySalt, 32).toString('hex');
  const legacyHash = `${legacySalt}:${legacyDerived}`;
  assert.equal(await verifyPinHashAsync('1357', legacyHash), true);
  assert.equal(await verifyPinHashAsync('9999', legacyHash), false);
});

test('v2 signed session tokens enforce signature, expiration, pinVersion, and jti revocation', () => {
  const secret = 'test-signing-secret-at-least-32-chars-long!';
  const nowSec = 1_750_000_000;
  const { token, payload } = issueSignedSessionToken(secret, {
    profileId: 'joza',
    uid: VERIFIED_USER_A.uid,
    pinVersion: 2,
    ttlSec: 300,
    nowSec,
  });

  // Valid
  const ok = verifySignedSessionToken(secret, token, {
    expectedProfileId: 'joza',
    currentPinVersion: 2,
    nowSec: nowSec + 10,
  });
  assert.ok(ok);
  assert.equal(ok.jti, payload.jti);

  // Expired
  assert.equal(
    verifySignedSessionToken(secret, token, {
      expectedProfileId: 'joza',
      currentPinVersion: 2,
      nowSec: nowSec + 301,
    }),
    null
  );

  // Wrong pinVersion (after PIN change)
  assert.equal(
    verifySignedSessionToken(secret, token, {
      expectedProfileId: 'joza',
      currentPinVersion: 3,
      nowSec: nowSec + 10,
    }),
    null
  );

  // Revoked jti
  assert.equal(
    verifySignedSessionToken(secret, token, {
      expectedProfileId: 'joza',
      currentPinVersion: 2,
      isRevoked: jti => jti === payload.jti,
      nowSec: nowSec + 10,
    }),
    null
  );

  // Tampered payload
  const parts = token.split('.');
  const tamperedPayload = Buffer.from(JSON.stringify({ ...payload, exp: nowSec + 999999 })).toString(
    'base64url'
  );
  assert.equal(
    verifySignedSessionToken(secret, `v2.${tamperedPayload}.${parts[2]}`, {
      nowSec: nowSec + 10,
    }),
    null
  );

  // Legacy hex token rejected
  assert.equal(verifySignedSessionToken(secret, crypto.randomBytes(32).toString('hex')), null);
});

// ============================================================================
// 3. Rate Limiter & Progressive Lockout Unit Tests
// ============================================================================

test('SlidingWindowRateLimiter and ProgressivePinLockout enforce strict windows and backoff', () => {
  const store = new InMemoryRateLimitStore();
  const limiter = new SlidingWindowRateLimiter({
    store,
    prefix: 'unit',
    maxRequests: 2,
    windowMs: 10_000,
  });
  assert.equal(limiter.consume('k1', 1000).allowed, true);
  assert.equal(limiter.consume('k1', 2000).allowed, true);
  const blocked = limiter.consume('k1', 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 8);
  // Window expires after 11001
  assert.equal(limiter.consume('k1', 11001).allowed, true);

  assert.equal(computeProgressiveLockoutDurationMs(4), 0);
  assert.equal(computeProgressiveLockoutDurationMs(5), 60_000);
  assert.equal(computeProgressiveLockoutDurationMs(8), 300_000);
  assert.equal(computeProgressiveLockoutDurationMs(10), 900_000);
  assert.equal(computeProgressiveLockoutDurationMs(15), 3_600_000);

  const lockout = new ProgressivePinLockout(store);
  for (let i = 1; i <= 4; i++) {
    assert.equal(lockout.recordFailure('p', 1000).locked, false);
  }
  const fifth = lockout.recordFailure('p', 1000);
  assert.equal(fifth.locked, true);
  assert.equal(fifth.retryAfterSec, 60);
  lockout.reset('p');
  assert.equal(lockout.check('p', 1000).locked, false);
});

// ============================================================================
// 4. Production Mode End-to-End Security Tests (Fail-Closed + Firestore-Only)
// ============================================================================

test('Production mode: Firestore-only, JSON store never touched, 410 on legacy routes, 404 on removed AI routes, works without GEMINI_API_KEY', async () => {
  const tmp = makeTempDir();
  const jsonStorePath = path.join(tmp, 'user-data-store.json');
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    await withTestServer(
      {
        isProduction: true,
        enableDevLocalStore: true, // MUST be ignored in production!
        userDataFilePath: jsonStorePath,
        firebaseIdTokenVerifier: makeFakeVerifier({ 'token-owner': VERIFIED_USER_A }),
        ownerAllowlist: { allowedEmails: [VERIFIED_USER_A.email] },
      },
      async baseUrl => {
        // 1. /health returns 200 OK without GEMINI_API_KEY
        const healthRes = await fetch(`${baseUrl}/health`);
        assert.equal(healthRes.status, 200);

        // 2. /api/profiles/status leaks ZERO personal names, health flags, or hasPin
        const statusRes = await fetch(`${baseUrl}/api/profiles/status`);
        assert.equal(statusRes.status, 200);
        const statusJson = await statusRes.json();
        assert.equal(statusJson.mode, 'production');
        assert.equal(statusJson.authRequired, true);
        assert.equal(statusJson.devLocalPinEnabled, false);
        assert.equal('profiles' in statusJson, false);
        assert.equal('hasPin' in statusJson, false);
        assert.equal(JSON.stringify(statusJson).includes('Joža'), false);

        // 3. /api/user-data GET & POST return 410 Gone
        const getUserData = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { Authorization: 'Bearer token-owner' },
        });
        assert.equal(getUserData.status, 410);

        const postUserData = await fetch(`${baseUrl}/api/user-data`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-owner',
          },
          body: JSON.stringify({ profileId: 'joza', workoutLogs: [] }),
        });
        assert.equal(postUserData.status, 410);

        // 4. Dev PIN routes return 410 Gone in production
        const setPinRes = await fetch(`${baseUrl}/api/profiles/set-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId: 'joza', pin: '1234' }),
        });
        assert.equal(setPinRes.status, 410);

        const verifyPinRes = await fetch(`${baseUrl}/api/profiles/verify-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId: 'joza', pin: '1234' }),
        });
        assert.equal(verifyPinRes.status, 410);

        const refreshRes = await fetch(`${baseUrl}/api/profiles/refresh`, { method: 'POST' });
        assert.equal(refreshRes.status, 410);

        // 5. Removed AI endpoints return 404 Not Found (unauthenticated & authenticated)
        const unauthCoach = await fetch(`${baseUrl}/api/ai-coach`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userMessage: 'Bok' }),
        });
        assert.equal(unauthCoach.status, 404);

        const authCoach = await fetch(`${baseUrl}/api/ai-coach`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-owner',
          },
          body: JSON.stringify({ userMessage: 'Savjet za sklekove?' }),
        });
        assert.equal(authCoach.status, 404);

        const unauthReadiness = await fetch(`${baseUrl}/api/ai-readiness`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userMessage: 'Spavao 6h' }),
        });
        assert.equal(unauthReadiness.status, 404);

        const authReadiness = await fetch(`${baseUrl}/api/ai-readiness`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-owner',
          },
          body: JSON.stringify({ userMessage: 'Spavao sam 6h i osjećam se dobro.' }),
        });
        assert.equal(authReadiness.status, 404);

        // 6. Oversized payload (> 256 KB) -> 413
        const bigPayload = 'x'.repeat(300 * 1024);
        const tooBigRes = await fetch(`${baseUrl}/api/profiles/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-owner',
          },
          body: JSON.stringify({ padding: bigPayload }),
        });
        assert.equal(tooBigRes.status, 413);

        // 7. JSON store file was NEVER created on disk in production
        assert.equal(fs.existsSync(jsonStorePath), false);
      }
    );
  } finally {
    if (prevGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Production mode reports firebaseConfigured=false when firebase-applet-config.json is missing/invalid', async () => {
  const tmp = makeTempDir();
  try {
    const missingPath = path.join(tmp, 'missing-config.json');
    const created = createApp({
      isProduction: true,
      firebaseConfigPath: missingPath,
    });
    assert.equal(created.firebaseConfigStatus.valid, false);

    await withTestServer(
      {
        isProduction: true,
        firebaseConfigPath: missingPath,
      },
      async baseUrl => {
        const statusRes = await fetch(`${baseUrl}/api/profiles/status`);
        assert.equal(statusRes.status, 200);
        const statusJson = await statusRes.json();
        assert.equal(statusJson.firebaseConfigured, false);
        assert.equal(statusJson.devLocalPinEnabled, false);
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Dev /api/user-data enforces allowlist 403 and removed AI routes return 404', async () => {
  const tmp = makeTempDir();
  const jsonStorePath = path.join(tmp, 'dev-allowlist.json');
  try {
    await withTestServer(
      {
        isProduction: false,
        enableDevLocalStore: true,
        userDataFilePath: jsonStorePath,
        sessionSigningSecret: 'dev-allowlist-secret-0123456789ab',
        firebaseIdTokenVerifier: makeFakeVerifier({
          'token-a': VERIFIED_USER_A,
          'token-b': VERIFIED_USER_B,
        }),
        ownerAllowlist: { allowedUids: [VERIFIED_USER_A.uid] },
      },
      async baseUrl => {
        // Non-allowlisted Google user -> 403 on /api/user-data
        const forbidden = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { Authorization: 'Bearer token-b' },
        });
        assert.equal(forbidden.status, 403);

        // Allowlisted Google user -> 200 on /api/user-data
        const allowed = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { Authorization: 'Bearer token-a' },
        });
        assert.equal(allowed.status, 200);

        // Removed AI routes -> 404 even in dev mode
        const devCoach = await fetch(`${baseUrl}/api/ai-coach`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-a' },
          body: JSON.stringify({ userMessage: 'Test' }),
        });
        assert.equal(devCoach.status, 404);

        const devReadiness = await fetch(`${baseUrl}/api/ai-readiness`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-a' },
          body: JSON.stringify({ userMessage: 'Test' }),
        });
        assert.equal(devReadiness.status, 404);
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. Development Mode: Ownership Proof on set-pin, Progressive Lockout,
//    Session Rotation/Revocation, Strict profileId, No Anonymous Fallback, No authSecret on Disk
// ============================================================================

test('Development mode: no anonymous fallback, proof-of-ownership on set-pin, progressive lockout, rotation & logout', async () => {
  const tmp = makeTempDir();
  const jsonStorePath = path.join(tmp, 'dev-store.json');

  try {
    await withTestServer(
      {
        isProduction: false,
        enableDevLocalStore: true,
        userDataFilePath: jsonStorePath,
        sessionSigningSecret: 'dev-test-secret-0123456789abcdef',
        devPinBootstrapCode: 'BOOT-9999',
        firebaseIdTokenVerifier: makeFakeVerifier({
          'token-a': VERIFIED_USER_A,
          'token-b': VERIFIED_USER_B,
        }),
      },
      async baseUrl => {
        // 1. Even with NO PIN set yet, /api/user-data rejects anonymous requests (S3.1/S3.2)
        const anonGet = await fetch(`${baseUrl}/api/user-data?profileId=joza`);
        assert.equal(anonGet.status, 401);

        // 2. Missing or invalid profileId returns 400 (no silent fallback to joza)
        const missingPid = await fetch(`${baseUrl}/api/user-data`, {
          headers: { Authorization: 'Bearer token-a' },
        });
        assert.equal(missingPid.status, 400);

        const badPid = await fetch(`${baseUrl}/api/user-data?profileId=other`, {
          headers: { Authorization: 'Bearer token-a' },
        });
        assert.equal(badPid.status, 400);

        // 3. Initial set-pin WITHOUT ownership proof -> 401
        const unauthSetPin = await fetch(`${baseUrl}/api/profiles/set-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId: 'joza', pin: '1234' }),
        });
        assert.equal(unauthSetPin.status, 401);

        // 4. Initial set-pin WITH verified Firebase ID token -> 200 + v2 token + binds ownerUid
        const authSetPin = await fetch(`${baseUrl}/api/profiles/set-pin`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer token-a',
          },
          body: JSON.stringify({ profileId: 'joza', pin: '1234' }),
        });
        assert.equal(authSetPin.status, 200);
        const setPinJson = await authSetPin.json();
        assert.equal(setPinJson.ok, true);
        assert.ok(String(setPinJson.token).startsWith('v2.'));

        // Verify disk store NEVER contains authSecret
        const diskContent = JSON.parse(fs.readFileSync(jsonStorePath, 'utf-8'));
        assert.equal('authSecret' in diskContent, false);
        assert.equal(diskContent.profiles.joza.ownerUid, VERIFIED_USER_A.uid);

        // 5. Another verified Google account (token-b) CANNOT access joza profile bound to owner A -> 403
        const crossUserGet = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { Authorization: 'Bearer token-b' },
        });
        assert.equal(crossUserGet.status, 403);

        // 6. v2 token accesses /api/user-data successfully
        const tokenGet = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { 'x-profile-token': setPinJson.token },
        });
        assert.equal(tokenGet.status, 200);

        // 7. Refresh rotates token and immediately revokes old jti
        const refreshRes = await fetch(`${baseUrl}/api/profiles/refresh`, {
          method: 'POST',
          headers: { 'x-profile-token': setPinJson.token },
        });
        assert.equal(refreshRes.status, 200);
        const refreshedJson = await refreshRes.json();
        assert.ok(String(refreshedJson.token).startsWith('v2.'));
        assert.notEqual(refreshedJson.token, setPinJson.token);

        const oldTokenRetry = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { 'x-profile-token': setPinJson.token },
        });
        assert.equal(oldTokenRetry.status, 401);

        const newTokenGet = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { 'x-profile-token': refreshedJson.token },
        });
        assert.equal(newTokenGet.status, 200);

        // 8. Logout revokes active jti immediately
        const logoutRes = await fetch(`${baseUrl}/api/profiles/logout`, {
          method: 'POST',
          headers: { 'x-profile-token': refreshedJson.token },
        });
        assert.equal(logoutRes.status, 200);

        const afterLogout = await fetch(`${baseUrl}/api/user-data?profileId=joza`, {
          headers: { 'x-profile-token': refreshedJson.token },
        });
        assert.equal(afterLogout.status, 401);

        // 9. Changing PIN without valid session+currentPin or owner Firebase token -> 401
        const badChange = await fetch(`${baseUrl}/api/profiles/set-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId: 'joza', pin: '9999', currentPin: '0000' }),
        });
        assert.equal(badChange.status, 401);

        // 10. 5 wrong PIN attempts trigger progressive lockout (429 + Retry-After)
        for (let i = 0; i < 3; i++) {
          const wrong = await fetch(`${baseUrl}/api/profiles/verify-pin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profileId: 'joza', pin: '0000' }),
          });
          assert.equal(wrong.status, 401);
        }
        // 5th total failure (1 badChange + 4 verify-pin) -> 429 locked
        const lockedRes = await fetch(`${baseUrl}/api/profiles/verify-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId: 'joza', pin: '0000' }),
        });
        assert.equal(lockedRes.status, 429);
        assert.ok(Number(lockedRes.headers.get('retry-after')) >= 50);

        // Even correct PIN is rejected while locked
        const whileLocked = await fetch(`${baseUrl}/api/profiles/verify-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId: 'joza', pin: '1234' }),
        });
        assert.equal(whileLocked.status, 429);
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// 6. Deterministic Readiness (No AI), Readiness-Driven Workout Generation & Navigation
// ============================================================================

test('Deterministic Readiness evaluates sleep, energy, joint pain, and DOMS across green/yellow/red zones without AI', () => {
  // Green zone (full capacity): 7.5h+, good energy, calm joints, no soreness
  const greenFull = buildDeterministicDailyReadiness(
    {
      sleepBucketId: 'over7_5',
      energyLevel: 'good',
      jointOrSpinePain: 'none',
      muscleSoreness: 'none',
    },
    '2026-12-21',
    '2026-12-21T08:00:00.000Z'
  );
  assert.equal(greenFull.level, 'green');
  assert.equal(greenFull.recommendedMode, 'full');
  assert.equal(greenFull.isVolumeReduced, false);
  assert.equal(greenFull.volumeReductionPercentage, 0);
  assert.equal(greenFull.sleepHours24h, 8);
  assert.equal(greenFull.sleepQuality, 'good');
  assert.equal(deriveBucketFromReadiness(greenFull), 'over7_5');

  // Green zone (standard capacity): 6-7.5h, average energy, calm joints
  const greenStd = calculateDeterministicReadinessAnalysis({
    sleepBucketId: '6to7_5',
    energyLevel: 'average',
    jointOrSpinePain: 'none',
    muscleSoreness: 'none',
  });
  assert.equal(greenStd.level, 'green');
  assert.equal(greenStd.recommendedMode, 'standard');
  assert.equal(greenStd.isVolumeReduced, false);

  // Yellow zone: 3-4.5h shift sleep + good energy -> standard -20%
  const yellowShift = calculateDeterministicReadinessAnalysis({
    sleepBucketId: '3to4_5',
    energyLevel: 'good',
    jointOrSpinePain: 'none',
    muscleSoreness: 'none',
  });
  assert.equal(yellowShift.level, 'yellow');
  assert.equal(yellowShift.recommendedMode, 'standard');
  assert.equal(yellowShift.isVolumeReduced, true);
  assert.equal(yellowShift.volumeReductionPercentage, 20);

  // Yellow zone: moderate DOMS + tired -> micro -30%
  const yellowDoms = calculateDeterministicReadinessAnalysis({
    sleepBucketId: '6to7_5',
    energyLevel: 'tired',
    jointOrSpinePain: 'none',
    muscleSoreness: 'moderate',
  });
  assert.equal(yellowDoms.level, 'yellow');
  assert.equal(yellowDoms.recommendedMode, 'micro');
  assert.equal(yellowDoms.isVolumeReduced, true);
  assert.equal(yellowDoms.volumeReductionPercentage, 30);

  // Red zone: moderate/severe joint pain -> micro -50%
  const redPain = buildDeterministicDailyReadiness(
    {
      sleepBucketId: 'over7_5',
      energyLevel: 'good',
      jointOrSpinePain: 'moderate',
      muscleSoreness: 'none',
    },
    '2026-12-21',
    '2026-12-21T08:00:00.000Z'
  );
  assert.equal(redPain.level, 'red');
  assert.equal(redPain.recommendedMode, 'micro');
  assert.equal(redPain.isVolumeReduced, true);
  assert.equal(redPain.volumeReductionPercentage, 50);
  assert.equal(redPain.recommendedSplit, true);
});

test('Daily workout generation and volume scaling react deterministically to Readiness state without AI', () => {
  const prog = getCleanInitialProgression();
  const dateKey = '2026-12-21';

  // Recent back routine completed 2 days ago so overdue back override does not mask readiness effect
  const recentBackLog: any = {
    dateKey: '2026-12-19',
    workoutId: 'back_bulletproof_2026-12-19',
    title: 'Kralježnica & Kukovi',
    type: 'back_bulletproof',
    status: 'completed',
    completedAt: '2026-12-19T10:00:00.000Z',
    painRating: 1,
    difficulty: 'just_right',
  };

  const greenReadiness = buildDeterministicDailyReadiness(
    {
      sleepBucketId: 'over7_5',
      energyLevel: 'good',
      jointOrSpinePain: 'none',
      muscleSoreness: 'none',
    },
    dateKey
  );
  const yellowReadiness = buildDeterministicDailyReadiness(
    {
      sleepBucketId: '3to4_5',
      energyLevel: 'tired',
      jointOrSpinePain: 'mild',
      muscleSoreness: 'moderate',
    },
    dateKey
  );
  const redReadiness = buildDeterministicDailyReadiness(
    {
      sleepBucketId: 'under3',
      energyLevel: 'exhausted',
      jointOrSpinePain: 'severe',
      muscleSoreness: 'none',
    },
    dateKey
  );

  const greenPlan = getAdaptiveDailyPlan(dateKey, prog, [recentBackLog], 'green', greenReadiness);
  const yellowPlan = getAdaptiveDailyPlan(dateKey, prog, [recentBackLog], 'yellow', yellowReadiness);
  const redPlan = getAdaptiveDailyPlan(dateKey, prog, [recentBackLog], 'red', redReadiness);

  // Green -> full strength / primary plan; Red -> recovery/decompression override
  assert.notEqual(greenPlan.workout.type, 'recovery_choice');
  assert.equal(greenPlan.recommendation.volumeAdjustedForRecovery, false);
  assert.equal(yellowPlan.recommendation.volumeAdjustedForRecovery, true);
  assert.equal(redPlan.workout.type, 'recovery_choice');
  assert.equal(redPlan.recommendation.recommendedMode, 'micro');

  // Exercise volume scaling respects yellow readiness reduction (sets reduced + RIR cue) vs green
  const sampleEx = {
    id: 'test_ex',
    name: 'Test',
    croatianName: 'Test',
    sets: 4,
    reps: '10 ponavljanja',
    targetCount: 10,
    description: 'Test',
    backFriendlyTip: 'Test',
    targetMuscles: ['Trup'],
  };
  const greenTransformed = transformExerciseForMode(
    sampleEx,
    'standard',
    Boolean(greenReadiness.isVolumeReduced)
  );
  const yellowTransformed = transformExerciseForMode(
    sampleEx,
    'standard',
    Boolean(yellowReadiness.isVolumeReduced)
  );
  assert.equal(greenTransformed.sets, 4);
  assert.ok(
    yellowTransformed.sets < greenTransformed.sets,
    'Yellow readiness volume reduction must reduce working sets'
  );
  assert.ok(yellowTransformed.reps.includes('RIR 2-3'));
});

test('Main BottomNav excludes AI Coach and Challenges and exposes the five approved destinations', () => {
  assert.deepEqual([...BOTTOM_NAV_TAB_IDS], ['daily', 'history', 'progress', 'badges', 'more']);
  assert.equal((BOTTOM_NAV_TAB_IDS as readonly string[]).includes('coach'), false);
  assert.equal((BOTTOM_NAV_TAB_IDS as readonly string[]).includes('challenges'), false);

  const bottomNavSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/BottomNav.tsx'),
    'utf8'
  );
  assert.equal(bottomNavSrc.includes('AI Trener'), false);
  assert.equal(bottomNavSrc.includes("'coach'"), false);
  assert.equal(bottomNavSrc.includes('Izazovi'), false);
  assert.equal(bottomNavSrc.includes("'challenges'"), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/components/AiCoachBox.tsx')), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/utils/aiCoach.ts')), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/components/ChallengesView.tsx')), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/utils/challengeEngine.ts')), false);
});

// ============================================================================
// 7. Google UID Isolation & Explicit Non-Destructive Local Data Migration
// ============================================================================

test('Google UID isolation: fresh browser -> no_local_data; unbound local -> explicit confirmation; different UID -> merge blocked & non-destructive archive', () => {
  const storage = createMemoryStorage();
  const keys = getProfileStorageKeysForMigration('joza');

  // A. Fresh empty browser -> no_local_data (no false prompt!)
  const freshEval = evaluateLocalMigrationState(
    'joza',
    { uid: 'uid_alice', email: 'alice@example.com' },
    storage
  );
  assert.equal(freshEval.decision, 'no_local_data');
  assert.equal(freshEval.inspection.workoutLogsCount, 0);
  assert.equal(freshEval.inspection.otherRecordsCount, 0);

  // B. Unbound local data present -> MUST require explicit confirmation with accurate counts
  storage.setItem(
    keys.LOGS,
    JSON.stringify([
      { dateKey: '2026-12-01', workoutId: 'w1', status: 'completed' },
      { dateKey: '2026-12-02', workoutId: 'w2', status: 'completed' },
    ])
  );
  storage.setItem(
    keys.PROGRESSION,
    JSON.stringify({
      xp: 350,
      benchmarkHistory: [{ id: 'b1', dateKey: '2026-12-01' }],
      readinessHistory: { '2026-12-01': { level: 'green' }, '2026-12-02': { level: 'yellow' } },
      pushupRegressionCalibration: { surface: 'table', testedReps: 8 },
    })
  );
  storage.setItem(
    keys.TODAY,
    JSON.stringify({
      dateKey: '2026-12-03',
      completedExerciseIds: ['ex1'],
      exerciseReps: { ex1: 12 },
    })
  );

  const unboundEval = evaluateLocalMigrationState(
    'joza',
    { uid: 'uid_alice', email: 'alice@example.com' },
    storage
  );
  assert.equal(unboundEval.decision, 'needs_confirmation_unbound');
  assert.equal(unboundEval.inspection.workoutLogsCount, 2);
  assert.equal(unboundEval.inspection.benchmarksCount, 1);
  assert.equal(unboundEval.inspection.readinessCount, 2);
  assert.equal(unboundEval.inspection.todayActiveItemsCount, 2);
  assert.equal(unboundEval.inspection.hasCalibration, true);
  assert.equal(unboundEval.inspection.otherRecordsCount, 6);
  assert.equal(unboundEval.targetEmail, 'alice@example.com');

  // Pre-migration backup is non-destructive and preserves raw local records if sync fails
  const backupKey = createPreMigrationLocalBackup('joza', 'test_merge', storage);
  assert.ok(backupKey);
  assert.ok(storage.getItem(backupKey!));
  assert.equal(readRawLocalDataForMigration('joza', storage).workoutLogs.length, 2);

  // Simulate confirmed sync -> bind cache to Alice's UID
  bindLocalCacheToUid('uid_alice', 'alice@example.com', storage);
  assert.equal(getBoundLocalOwner(storage)?.uid, 'uid_alice');

  // C. Same UID returning -> matched_uid (normal sync, no prompt)
  const matchedEval = evaluateLocalMigrationState(
    'joza',
    { uid: 'uid_alice', email: 'alice@example.com' },
    storage
  );
  assert.equal(matchedEval.decision, 'matched_uid');

  // D. Different Google UID (Bob) signs in on same browser -> needs_confirmation_different_uid
  const diffUidEval = evaluateLocalMigrationState(
    'joza',
    { uid: 'uid_bob', email: 'bob@example.com' },
    storage
  );
  assert.equal(diffUidEval.decision, 'needs_confirmation_different_uid');
  assert.equal(diffUidEval.inspection.boundOwner?.uid, 'uid_alice');
  assert.equal(diffUidEval.inspection.boundOwner?.email, 'alice@example.com');

  // E. Bob chooses cloud-only: Alice's data is archived non-destructively and cleared from active keys
  const archiveKey = archiveAndClearActiveLocalCache('joza', 'uid_alice', storage);
  assert.ok(archiveKey);
  const archivedSnapshot = JSON.parse(storage.getItem(archiveKey!)!);
  assert.equal(JSON.parse(archivedSnapshot.logsRaw).length, 2);
  assert.equal(archivedSnapshot.boundOwner.uid, 'uid_alice');

  // Active keys are now completely clean -> zero leakage of Alice's data into Bob's account!
  assert.equal(storage.getItem(keys.LOGS), null);
  assert.equal(storage.getItem(keys.PROGRESSION), null);
  assert.equal(storage.getItem(BOUND_OWNER_STORAGE_KEY), null);
  assert.equal(inspectLocalProfileData('joza', storage).hasAnyLocalData, false);
});

test('Local migration inspection detects custom settings, equipment, XP ledger, and legacy per-date feedback', () => {
  const storage = createMemoryStorage();
  const keys = getProfileStorageKeysForMigration('joza');
  const progression = getCleanInitialProgression();
  progression.equipmentInventory = [...(progression.equipmentInventory || []), 'heavy_band'];
  progression.preferences = { ...progression.preferences, soundEnabled: false };
  progression.xpLedger = { 'act:2026-12-20__workout': 25 };
  progression.redeemedRewardIds = ['reward_custom'];
  storage.setItem(keys.PROGRESSION, JSON.stringify(progression));
  storage.setItem('tatafit_joza_ex_feedback_2026-12-20', JSON.stringify({ pushup_standard: { painRating: 2 } }));

  const inspection = inspectLocalProfileData('joza', storage);
  assert.equal(inspection.hasAnyLocalData, true);
  assert.equal(inspection.legacyFeedbackRecordsCount, 1);

  const evaluation = evaluateLocalMigrationState('joza', { uid: 'uid_new', email: 'new@example.com' }, storage);
  assert.equal(evaluation.decision, 'needs_confirmation_unbound');

  const backupKey = createPreMigrationLocalBackup('joza', 'custom_settings', storage);
  assert.ok(backupKey);
  const backup = JSON.parse(storage.getItem(backupKey!)!);
  assert.equal(backup.legacyFeedbackEntries.length, 1);
  assert.equal(backup.legacyFeedbackEntries[0].key, 'tatafit_joza_ex_feedback_2026-12-20');

  const migratedRaw = readRawLocalDataForMigration('joza', storage, '2026-12-20');
  assert.equal(migratedRaw.todayState?.dateKey, '2026-12-20');
  assert.equal(migratedRaw.todayState?.exerciseFeedback?.pushup_standard?.painRating, 2);

  const archiveKey = archiveAndClearActiveLocalCache('joza', 'custom_settings', storage);
  assert.ok(archiveKey);
  const archive = JSON.parse(storage.getItem(archiveKey!)!);
  assert.equal(archive.legacyFeedbackEntries.length, 1);
  assert.equal(storage.getItem('tatafit_joza_ex_feedback_2026-12-20'), null);
});

test('archiveAndClearActiveLocalCache preserves legacy-only data, keeps both sources without overwrite, and aborts delete on archive failure', () => {
  const keys = getProfileStorageKeysForMigration('joza');

  // 1. Data exists EXCLUSIVELY in legacy ossdaily_* keys
  const legacyOnlyStorage = createMemoryStorage();
  const legacyProgRaw = JSON.stringify({ xp: 420, benchmarkHistory: [{ id: 'legacy-b1' }] });
  const legacyLogsRaw = JSON.stringify([
    { dateKey: '2026-11-10', workoutId: 'legacy_w1', status: 'completed' },
  ]);
  const legacyTodayRaw = JSON.stringify({
    dateKey: '2026-11-11',
    completedExerciseIds: ['legacy_ex1'],
  });
  legacyOnlyStorage.setItem('ossdaily_progression_v1', legacyProgRaw);
  legacyOnlyStorage.setItem('ossdaily_logs_v1', legacyLogsRaw);
  legacyOnlyStorage.setItem('ossdaily_today_exercises_v1', legacyTodayRaw);

  // Confirm inspection detects legacy-only data prior to archiving
  const legacyInspection = inspectLocalProfileData('joza', legacyOnlyStorage);
  assert.equal(legacyInspection.hasAnyLocalData, true);
  assert.equal(legacyInspection.workoutLogsCount, 1);

  const legacyArchiveKey = archiveAndClearActiveLocalCache('joza', 'legacy_only', legacyOnlyStorage);
  assert.ok(legacyArchiveKey);
  const legacyArchive = JSON.parse(legacyOnlyStorage.getItem(legacyArchiveKey!)!);
  assert.equal(legacyArchive.progressionRaw, null);
  assert.equal(legacyArchive.logsRaw, null);
  assert.equal(legacyArchive.todayRaw, null);
  assert.equal(legacyArchive.legacyProgressionRaw, legacyProgRaw);
  assert.equal(legacyArchive.legacyLogsRaw, legacyLogsRaw);
  assert.equal(legacyArchive.legacyTodayRaw, legacyTodayRaw);

  // Active legacy keys are cleared only after full archive succeeded
  assert.equal(legacyOnlyStorage.getItem('ossdaily_progression_v1'), null);
  assert.equal(legacyOnlyStorage.getItem('ossdaily_logs_v1'), null);
  assert.equal(legacyOnlyStorage.getItem('ossdaily_today_exercises_v1'), null);
  assert.equal(inspectLocalProfileData('joza', legacyOnlyStorage).hasAnyLocalData, false);

  // 2. Both namespaced AND legacy keys exist simultaneously -> neither overwrites the other
  const dualStorage = createMemoryStorage();
  const newProgRaw = JSON.stringify({ xp: 990 });
  const newLogsRaw = JSON.stringify([{ dateKey: '2026-12-15', workoutId: 'new_w1', status: 'completed' }]);
  const newTodayRaw = JSON.stringify({ dateKey: '2026-12-16', completedExerciseIds: ['new_ex1'] });

  dualStorage.setItem(keys.PROGRESSION, newProgRaw);
  dualStorage.setItem(keys.LOGS, newLogsRaw);
  dualStorage.setItem(keys.TODAY, newTodayRaw);
  dualStorage.setItem('ossdaily_progression_v1', legacyProgRaw);
  dualStorage.setItem('ossdaily_logs_v1', legacyLogsRaw);
  dualStorage.setItem('ossdaily_today_exercises_v1', legacyTodayRaw);

  const dualArchiveKey = archiveAndClearActiveLocalCache('joza', 'dual_sources', dualStorage);
  assert.ok(dualArchiveKey);
  const dualArchive = JSON.parse(dualStorage.getItem(dualArchiveKey!)!);
  assert.equal(dualArchive.progressionRaw, newProgRaw);
  assert.equal(dualArchive.logsRaw, newLogsRaw);
  assert.equal(dualArchive.todayRaw, newTodayRaw);
  assert.equal(dualArchive.legacyProgressionRaw, legacyProgRaw);
  assert.equal(dualArchive.legacyLogsRaw, legacyLogsRaw);
  assert.equal(dualArchive.legacyTodayRaw, legacyTodayRaw);
  assert.equal(dualStorage.getItem(keys.LOGS), null);
  assert.equal(dualStorage.getItem('ossdaily_logs_v1'), null);

  // 3. If archive persistence fails (e.g. quota exceeded), NO active keys (namespaced or legacy) are deleted
  const baseStorage = createMemoryStorage();
  baseStorage.setItem('ossdaily_logs_v1', legacyLogsRaw);
  baseStorage.setItem(keys.LOGS, newLogsRaw);
  const failingStorage = {
    getItem: (k: string) => baseStorage.getItem(k),
    setItem: (_k: string, _v: string) => {
      throw new Error('QuotaExceededError');
    },
    removeItem: (k: string) => baseStorage.removeItem(k),
  };

  const failedArchiveKey = archiveAndClearActiveLocalCache('joza', 'quota_fail', failingStorage);
  assert.equal(failedArchiveKey, null);
  assert.equal(baseStorage.getItem('ossdaily_logs_v1'), legacyLogsRaw);
  assert.equal(baseStorage.getItem(keys.LOGS), newLogsRaw);

  // 4. If archive succeeds but active-key deletion fails, do not report a safe cloud-only switch.
  const failingRemoveStorage: StorageLike = {
    getItem: key => baseStorage.getItem(key),
    setItem: (key, value) => baseStorage.setItem(key, value),
    removeItem: _key => { throw new Error('StorageUnavailable'); },
    get length() { return baseStorage.store.size; },
    key: index => Array.from(baseStorage.store.keys())[index] ?? null,
  };
  const failedCleanupKey = archiveAndClearActiveLocalCache('joza', 'cleanup_fail', failingRemoveStorage);
  assert.equal(failedCleanupKey, null);
  assert.ok(Array.from(baseStorage.store.keys()).some(key => key.includes('cleanup_fail')));
  assert.equal(baseStorage.getItem(keys.LOGS), newLogsRaw);
});

// ============================================================================
// 8. Client Token Storage Hygiene (Never persisted to localStorage / sessionStorage)
// ============================================================================

test('Client session tokens live strictly in memory and clearActiveProfileSession scrubs legacy storage keys', () => {
  const mockLocal = createMemoryStorage();
  const mockSession = createMemoryStorage();
  const prevLocal = (globalThis as any).localStorage;
  const prevSession = (globalThis as any).sessionStorage;

  (globalThis as any).localStorage = mockLocal;
  (globalThis as any).sessionStorage = mockSession;

  try {
    // Seed legacy stored tokens to verify scrubbing
    mockLocal.setItem('tatafit_remember_token_joza', 'legacy-secret-token');
    mockSession.setItem('tatafit_session_token_joza', 'legacy-session-token');

    setActiveProfileSession('joza', 'v2.memoryOnlyPayload.sig', true);

    // Token available in memory ONLY
    assert.equal(getProfileToken('joza'), 'v2.memoryOnlyPayload.sig');
    // NEVER written to localStorage or sessionStorage, and legacy keys scrubbed
    assert.equal(mockLocal.getItem('tatafit_remember_token_joza'), null);
    assert.equal(mockSession.getItem('tatafit_session_token_joza'), null);
    for (const val of [...mockLocal.store.values(), ...mockSession.store.values()]) {
      assert.equal(val.includes('v2.memoryOnlyPayload.sig'), false);
    }

    // Clear session wipes memory token and active profile keys
    clearActiveProfileSession();
    assert.equal(getProfileToken('joza'), '');
    assert.equal(mockLocal.getItem('tatafit_active_profile_v1'), null);
    assert.equal(mockSession.getItem('tatafit_active_profile_v1'), null);
  } finally {
    (globalThis as any).localStorage = prevLocal;
    (globalThis as any).sessionStorage = prevSession;
  }
});
