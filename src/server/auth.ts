import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getApp, getApps, initializeApp, type App as FirebaseAdminApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export type ServerProfileId = 'joza';

export interface VerifiedFirebaseCaller {
  uid: string;
  email: string;
  emailVerified: true;
}

export type FirebaseIdTokenVerifier = (
  idToken: string
) => Promise<VerifiedFirebaseCaller | null>;

export interface FirebaseRuntimeConfigStatus {
  valid: boolean;
  projectId: string | null;
  firestoreDatabaseId: string | null;
  reason?: string;
}

const PLACEHOLDER_PATTERNS = ['TODO', 'REPLACE_ME', 'YOUR_', 'PLACEHOLDER', 'CHANGEME'];

function isNonPlaceholderString(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  return !PLACEHOLDER_PATTERNS.some(p => upper.includes(p));
}

export function validateFirebaseRuntimeConfig(
  configPath: string
): FirebaseRuntimeConfigStatus {
  try {
    if (!fs.existsSync(configPath)) {
      return {
        valid: false,
        projectId: null,
        firestoreDatabaseId: null,
        reason: `Konfiguracijska datoteka ${path.basename(configPath)} ne postoji.`,
      };
    }
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
    const projectId = raw?.projectId;
    const firestoreDatabaseId = raw?.firestoreDatabaseId;
    if (!isNonPlaceholderString(projectId)) {
      return {
        valid: false,
        projectId: null,
        firestoreDatabaseId: null,
        reason: 'Nedostaje valjani Firebase projectId u firebase-applet-config.json.',
      };
    }
    if (!isNonPlaceholderString(firestoreDatabaseId)) {
      return {
        valid: false,
        projectId: projectId.trim(),
        firestoreDatabaseId: null,
        reason: 'Nedostaje valjani firestoreDatabaseId u firebase-applet-config.json.',
      };
    }
    return {
      valid: true,
      projectId: projectId.trim(),
      firestoreDatabaseId: firestoreDatabaseId.trim(),
    };
  } catch (err: any) {
    return {
      valid: false,
      projectId: null,
      firestoreDatabaseId: null,
      reason: `Neispravan JSON u firebase-applet-config.json: ${err?.message || 'parse error'}`,
    };
  }
}

/**
 * Official Firebase Admin SDK ID token verifier.
 *
 * Initializes Firebase Admin with ONLY `{ projectId }` — requires NO service account keys
 * and NO Cloud IAM roles, working on both Starter Tier and User-owned Cloud Run projects.
 * Never passes `checkRevoked: true` (which requires IAM permissions).
 * Strictly enforces `decoded.email_verified === true`.
 */
export function createFirebaseAdminIdTokenVerifier(
  projectId: string
): FirebaseIdTokenVerifier {
  const appName = `tatafit-auth-${projectId}`;
  let adminApp: FirebaseAdminApp;
  const existing = getApps().find(a => a.name === appName);
  if (existing) {
    adminApp = getApp(appName);
  } else {
    adminApp = initializeApp({ projectId }, appName);
  }
  const adminAuth = getAuth(adminApp);

  return async (idToken: string): Promise<VerifiedFirebaseCaller | null> => {
    const trimmed = typeof idToken === 'string' ? idToken.trim() : '';
    if (!trimmed || trimmed.length > 8192 || trimmed.split('.').length !== 3) {
      return null;
    }
    try {
      const decoded = await adminAuth.verifyIdToken(trimmed);
      if (!decoded || typeof decoded.uid !== 'string' || !decoded.uid) {
        return null;
      }
      if (decoded.email_verified !== true) {
        return null;
      }
      return {
        uid: decoded.uid,
        email: typeof decoded.email === 'string' ? decoded.email : '',
        emailVerified: true,
      };
    } catch {
      return null;
    }
  };
}

export interface OwnerAllowlistConfig {
  allowedUids?: string[];
  allowedEmails?: string[];
}

export function parseOwnerAllowlistFromEnv(
  env: NodeJS.ProcessEnv = process.env
): OwnerAllowlistConfig {
  const allowedUids = (env.ALLOWED_OWNER_UIDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const allowedEmails = (env.ALLOWED_OWNER_EMAILS || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  return { allowedUids, allowedEmails };
}

/**
 * Checks optional owner allowlist.
 * If neither `allowedUids` nor `allowedEmails` is configured, any verified Firebase user is allowed.
 * If at least one allowlist is configured, the caller MUST match an entry (fail-closed).
 */
export function isCallerAllowedByOwnerAllowlist(
  caller: VerifiedFirebaseCaller,
  allowlist: OwnerAllowlistConfig
): boolean {
  const hasUidList = Array.isArray(allowlist.allowedUids) && allowlist.allowedUids.length > 0;
  const hasEmailList = Array.isArray(allowlist.allowedEmails) && allowlist.allowedEmails.length > 0;
  if (!hasUidList && !hasEmailList) {
    return true;
  }
  if (hasUidList && allowlist.allowedUids!.includes(caller.uid)) {
    return true;
  }
  if (
    hasEmailList &&
    caller.email &&
    allowlist.allowedEmails!.some(
      allowed => allowed.trim().toLowerCase() === caller.email.trim().toLowerCase()
    )
  ) {
    return true;
  }
  return false;
}

// ============================================================================
// Asynchronous scrypt PIN Hashing & Verification (non-blocking event loop)
// ============================================================================

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

function scryptAsync(
  password: string,
  salt: string,
  keylen: number,
  options: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashPinAsync(pin: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(pin, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

export async function verifyPinHashAsync(
  pin: string,
  storedHash: string
): Promise<boolean> {
  if (typeof pin !== 'string' || typeof storedHash !== 'string' || !storedHash) {
    return false;
  }
  try {
    if (storedHash.startsWith('scrypt$')) {
      const parts = storedHash.split('$');
      if (parts.length !== 6) return false;
      const N = Number(parts[1]);
      const r = Number(parts[2]);
      const p = Number(parts[3]);
      const salt = parts[4];
      const keyHex = parts[5];
      if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !keyHex) {
        return false;
      }
      const keyBuf = Buffer.from(keyHex, 'hex');
      if (keyBuf.length !== SCRYPT_KEYLEN) return false;
      const derived = await scryptAsync(pin, salt, keyBuf.length, { N, r, p });
      return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
    }

    // Backward-compatible verification for legacy `salt:hex` hashes
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return false;
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (keyBuf.length !== SCRYPT_KEYLEN) return false;
    const derived = await scryptAsync(pin, salt, keyBuf.length, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });
    return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ============================================================================
// Time-Limited Signed v2 Session Tokens (HMAC-SHA256 + JTI Revocation)
// ============================================================================

export interface SignedSessionPayload {
  v: 2;
  sub: ServerProfileId;
  uid: string | null;
  pv: number;
  jti: string;
  iat: number;
  exp: number;
}

export const DEFAULT_SESSION_TTL_SEC = 8 * 60 * 60; // 8 hours
export const MAX_SESSION_TTL_SEC = 24 * 60 * 60; // 24 hours

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function signSessionBody(secret: string, body: string): string {
  const mac = crypto.createHmac('sha256', secret).update(body).digest();
  return base64UrlEncode(mac);
}

export function issueSignedSessionToken(
  secret: string,
  params: {
    profileId: ServerProfileId;
    uid?: string | null;
    pinVersion: number;
    ttlSec?: number;
    nowSec?: number;
  }
): { token: string; payload: SignedSessionPayload } {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, Math.min(MAX_SESSION_TTL_SEC, params.ttlSec ?? DEFAULT_SESSION_TTL_SEC));
  const payload: SignedSessionPayload = {
    v: 2,
    sub: params.profileId,
    uid: params.uid ?? null,
    pv: params.pinVersion,
    jti: crypto.randomBytes(16).toString('hex'),
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const body = `v2.${encodedPayload}`;
  const sig = signSessionBody(secret, body);
  return {
    token: `${body}.${sig}`,
    payload,
  };
}

export function verifySignedSessionToken(
  secret: string,
  token: string,
  options: {
    expectedProfileId?: ServerProfileId;
    currentPinVersion?: number;
    isRevoked?: (jti: string) => boolean;
    nowSec?: number;
  } = {}
): SignedSessionPayload | null {
  if (typeof token !== 'string' || !token.startsWith('v2.') || token.length > 2048) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v2') {
    return null;
  }
  const [, encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = signSessionBody(secret, `v2.${encodedPayload}`);
  if (!timingSafeStringEqual(providedSig, expectedSig)) {
    return null;
  }

  let parsed: SignedSessionPayload;
  try {
    parsed = JSON.parse(base64UrlDecode(encodedPayload).toString('utf-8')) as SignedSessionPayload;
  } catch {
    return null;
  }

  if (
    !parsed ||
    parsed.v !== 2 ||
    parsed.sub !== 'joza' ||
    typeof parsed.pv !== 'number' ||
    typeof parsed.jti !== 'string' ||
    !parsed.jti ||
    typeof parsed.iat !== 'number' ||
    typeof parsed.exp !== 'number'
  ) {
    return null;
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (parsed.exp <= nowSec || parsed.iat > nowSec + 60) {
    return null;
  }
  if (options.expectedProfileId && parsed.sub !== options.expectedProfileId) {
    return null;
  }
  if (
    typeof options.currentPinVersion === 'number' &&
    parsed.pv !== options.currentPinVersion
  ) {
    return null;
  }
  if (options.isRevoked && options.isRevoked(parsed.jti)) {
    return null;
  }

  return parsed;
}

export class SessionRevocationStore {
  private readonly revoked = new Map<string, number>();

  revoke(jti: string, expSec: number): void {
    this.prune();
    this.revoked.set(jti, expSec);
  }

  isRevoked(jti: string, nowSec: number = Math.floor(Date.now() / 1000)): boolean {
    const exp = this.revoked.get(jti);
    if (exp === undefined) return false;
    if (exp <= nowSec) {
      this.revoked.delete(jti);
      return false;
    }
    return true;
  }

  private prune(nowSec: number = Math.floor(Date.now() / 1000)): void {
    for (const [jti, exp] of this.revoked.entries()) {
      if (exp <= nowSec) {
        this.revoked.delete(jti);
      }
    }
  }

  clear(): void {
    this.revoked.clear();
  }
}

export function extractBearerToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+([^\s]+)$/i);
  return match ? match[1].trim() : null;
}
