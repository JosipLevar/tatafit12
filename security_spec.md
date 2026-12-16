# TataFit Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Ownership & Zero PII Leakage**: Every document under `/users/{userId}` and `/users/{userId}/workoutLogs/{logId}` is strictly private to the authenticated, email-verified user whose `request.auth.uid == userId`. No cross-user reads or writes are permitted.
2. **Master Gate Relational Sync**: Every single-document access (`get`, `create`, `update`, `delete`) to `/users/{userId}/workoutLogs/{logId}` MUST verify via `get()` that the parent `/users/{userId}` document exists and its `ownerId == request.auth.uid`.
3. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` can NEVER be altered after creation. `createdAt == request.time` on `create`, and `updatedAt == request.time` on both `create` and `update`.
4. **Terminal State Locking**: Once a `workoutLog` document has a terminal `status` (`'completed'` or `'rest_day'`), no subsequent `update` may alter the record. Only `'skipped'` logs may transition to `'completed'` via the explicit `upgradeSkippedToCompleted` action.
5. **Strict Key & Size Enforcement**: Every document rejects ghost/shadow fields (`hasOnly(...)`), enforces bounded string lengths and array sizes (`completedExerciseIds.size() <= 60`, `unlockedBadges.size() <= 100`, `redeemedRewardIds.size() <= 100`, `benchmarkHistory.size() <= 100`), and enforces `isValidId()` on path variables for single-document operations.
6. **Secure List Queries**: `allow list` on `/users/{userId}/workoutLogs` explicitly evaluates `resource.data.ownerId == request.auth.uid` without calling `get()` or `exists()`.

## 2. The "Dirty Dozen" Adversarial Payloads (All MUST return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Reading `/users/uid_alice` with `auth == null`.
2. **Cross-User Read (PII/Data Leak)**: `uid_bob` attempting `get` on `/users/uid_alice`.
3. **Unverified Email Write (Email Spoofing)**: `uid_alice` with `email_verified: false` attempting `create` on `/users/uid_alice`.
4. **Owner Spoofing on Create**: `uid_alice` creating `/users/uid_alice` with `ownerId: "uid_bob"`.
5. **Shadow / Ghost Field Injection**: `uid_alice` creating or updating `/users/uid_alice` with an extra field `isAdmin: true` or `isVerified: true`.
6. **Immutable `createdAt` Tampering**: `uid_alice` updating `/users/uid_alice` with a modified `createdAt` or client-forged `updatedAt != request.time`.
7. **ID Poisoning on Path Variable**: `uid_alice` creating `/users/uid_alice/workoutLogs/bad$id..with spaces` (fails `isValidId`).
8. **Orphaned Subcollection Write (Master Gate Bypass)**: `uid_alice` creating `/users/uid_alice/workoutLogs/2026-11-19__test` when parent `/users/uid_alice` does not exist.
9. **Terminal State Mutation**: `uid_alice` attempting `update` on a `workoutLogs` doc whose existing `status == "completed"`.
10. **Value Poisoning / Oversized String**: `uid_alice` writing a `workoutLogs` doc with `userNotes` > 1000 characters or `title` as a number.
11. **Unbounded Array Exhaustion**: `uid_alice` writing `completedExerciseIds` with 61+ items or non-string first element (`[123]`).
12. **Unscoped List Query Scraping**: `uid_bob` attempting `list` on `/users/uid_alice/workoutLogs` or querying without `ownerId == request.auth.uid`.
