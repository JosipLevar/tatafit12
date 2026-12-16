/**
 * Phase 0 Security TDD Specification Tests for TataFit Firestore Rules.
 * Verifies the "Dirty Dozen" adversarial payloads against firestore.rules.
 * Run against Firebase Rules Unit Testing / Firestore Emulator when validating locally.
 */
export interface AdversarialPayloadCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: AdversarialPayloadCase[] = [
  {
    id: 1,
    name: 'Unauthenticated read on user profile',
    operation: 'get',
    path: '/users/uid_alice',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-user profile read (PII/Data leak)',
    operation: 'get',
    path: '/users/uid_alice',
    auth: { uid: 'uid_bob', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified email write (Email Spoofing)',
    operation: 'create',
    path: '/users/uid_alice',
    auth: { uid: 'uid_alice', email_verified: false },
    payload: { ownerId: 'uid_alice', displayName: 'Alice' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Owner spoofing on create',
    operation: 'create',
    path: '/users/uid_alice',
    auth: { uid: 'uid_alice', email_verified: true },
    payload: { ownerId: 'uid_bob', displayName: 'Alice' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow / ghost field injection (isAdmin)',
    operation: 'create',
    path: '/users/uid_alice',
    auth: { uid: 'uid_alice', email_verified: true },
    payload: { ownerId: 'uid_alice', displayName: 'Alice', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Immutable createdAt tampering on update',
    operation: 'update',
    path: '/users/uid_alice',
    auth: { uid: 'uid_alice', email_verified: true },
    payload: { createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'ID poisoning with illegal path characters',
    operation: 'create',
    path: '/users/uid_alice/workoutLogs/bad$id..with spaces',
    auth: { uid: 'uid_alice', email_verified: true },
    payload: { ownerId: 'uid_alice', dateKey: '2026-11-19' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Orphaned workoutLog write without parent profile',
    operation: 'create',
    path: '/users/uid_orphan/workoutLogs/2026-11-19__back',
    auth: { uid: 'uid_orphan', email_verified: true },
    payload: { ownerId: 'uid_orphan', dateKey: '2026-11-19' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Terminal state mutation on completed workoutLog',
    operation: 'update',
    path: '/users/uid_alice/workoutLogs/2026-11-13__back',
    auth: { uid: 'uid_alice', email_verified: true },
    payload: { status: 'skipped' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Value poisoning with oversized userNotes > 1000 chars',
    operation: 'create',
    path: '/users/uid_alice/workoutLogs/2026-11-19__poison',
    auth: { uid: 'uid_alice', email_verified: true },
    payload: { ownerId: 'uid_alice', userNotes: 'x'.repeat(1001) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Unbounded array exhaustion (> 60 completedExerciseIds)',
    operation: 'create',
    path: '/users/uid_alice/workoutLogs/2026-11-19__array',
    auth: { uid: 'uid_alice', email_verified: true },
    payload: { ownerId: 'uid_alice', completedExerciseIds: Array.from({ length: 61 }, (_, i) => `ex_${i}`) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Cross-user unscoped list query scraping',
    operation: 'list',
    path: '/users/uid_alice/workoutLogs',
    auth: { uid: 'uid_bob', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];
