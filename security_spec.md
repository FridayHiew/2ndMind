# KnowledgeBot Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Owner Isolation & PII Protection**: Every document under `/users/{userId}` (including profile PII such as `email`, notes, chat threads, and chat messages) is strictly readable and writable only by the authenticated, email-verified user whose `request.auth.uid == userId`.
2. **Master Gate Hierarchy**:
   - A `Note` or `ChatThread` cannot be created or updated unless its parent `/users/{userId}` document exists and has `uid == request.auth.uid`.
   - A `ChatMessage` cannot be created unless its parent `/users/{userId}/chats/{chatId}` document exists (or existsAfter in an atomic batch) with `ownerId == request.auth.uid`.
3. **Immutable Identity & Temporal Integrity**:
   - `uid`, `ownerId`, `chatId`, and `createdAt` are immutable after creation.
   - `createdAt == request.time` on `create`; `updatedAt == request.time` on `create` and `update`.
4. **Bounded Volumetric Constraints & Anti-Shadow Keys**:
   - All document IDs match `^[a-zA-Z0-9_\-]+$` and `<= 128` chars.
   - All strings enforce explicit `.size()` bounds synchronized with `firebase-blueprint.json`.
   - Arrays (`collections <= 30`, `tags <= 12`, `citations <= 10`) enforce bounded sizes and element type guards.
   - `create` requires exact `hasAll` + `hasOnly` keys; `update` uses named action branches with `affectedKeys().hasOnly(...)` wrapped by `isValid[Entity](incoming())`.
5. **Immutable Chat History**: `ChatMessage` documents are append-only (no `update` allowed; `delete` allowed only by verified owner when deleting a thread).

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return `PERMISSION_DENIED`)
1. **Cross-Tenant Note Read**: User B (`uid_b`) calls `get` on `/users/uid_a/notes/note_1`.
2. **PII Blanket Read**: User B (`uid_b`) calls `get` on `/users/uid_a` to scrape `email`.
3. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create a `Note`.
4. **Identity Spoofing on Create**: User A creates `/users/uid_a/notes/note_1` with `{ ownerId: "uid_b", ... }`.
5. **Shadow Ghost Field Injection**: User A creates or updates a `Note` with extra key `{ isAdmin: true }`.
6. **ID Poisoning**: User A writes to `/users/uid_a/notes/../../invalid$id` (fails `isValidId`).
7. **Timestamp Forgery**: User A creates a `Note` with client-supplied `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`.
8. **Immutable Field Tampering**: User A updates a `Note` attempting to change `ownerId` or `createdAt`.
9. **Denial-of-Wallet String Overflow**: User A creates a `Note` with `title` of 500 characters (> 200 max) or `content` > 120,000 chars.
10. **Array Overflow / Type Poisoning**: User A sets `tags: [123, 456]` or `tags` with 25 items (> 12 max).
11. **Orphaned Subcollection Write**: User A creates a `ChatMessage` under a non-existent `chatId` (`existsAfter` fails).
12. **Message History Tampering**: User A attempts to `update` an existing `ChatMessage` to alter historical Q&A content.
