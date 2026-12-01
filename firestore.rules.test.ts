/**
 * Phase 0 Dirty Dozen Security Test Specification for KnowledgeBot Firestore Rules.
 * Verifies all 12 adversarial payloads against the Eight Pillars invariants.
 */

export interface AdversarialCase {
  id: number;
  name: string;
  actorUid: string;
  emailVerified: boolean;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: AdversarialCase[] = [
  {
    id: 1,
    name: 'Cross-Tenant Note Read',
    actorUid: 'user_b',
    emailVerified: true,
    operation: 'get',
    path: 'users/user_a/notes/note_1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'PII Blanket Read on User Profile',
    actorUid: 'user_b',
    emailVerified: true,
    operation: 'get',
    path: 'users/user_a',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Write',
    actorUid: 'user_a',
    emailVerified: false,
    operation: 'create',
    path: 'users/user_a/notes/note_unverified',
    payload: { ownerId: 'user_a', title: 'Test', content: 'Body', collection: 'General', tags: [], pinned: false, wordCount: 1, excerpt: 'Body' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Identity Spoofing on Create',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'create',
    path: 'users/user_a/notes/note_spoof',
    payload: { ownerId: 'user_b', title: 'Spoof', content: 'Body', collection: 'General', tags: [], pinned: false, wordCount: 1, excerpt: 'Body' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow Ghost Field Injection',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'create',
    path: 'users/user_a/notes/note_ghost',
    payload: { ownerId: 'user_a', title: 'Ghost', content: 'Body', collection: 'General', tags: [], pinned: false, wordCount: 1, excerpt: 'Body', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'ID Poisoning via Invalid Characters',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'create',
    path: 'users/user_a/notes/bad$id!@#',
    payload: { ownerId: 'user_a', title: 'Bad ID', content: 'Body', collection: 'General', tags: [], pinned: false, wordCount: 1, excerpt: 'Body' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Timestamp Forgery',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'create',
    path: 'users/user_a/notes/note_time',
    payload: { ownerId: 'user_a', title: 'Forged Time', content: 'Body', collection: 'General', tags: [], pinned: false, wordCount: 1, excerpt: 'Body', createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Immutable Field Tampering on Update',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'update',
    path: 'users/user_a/notes/note_1',
    payload: { ownerId: 'user_b' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Denial-of-Wallet Oversized Title',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'create',
    path: 'users/user_a/notes/note_huge',
    payload: { ownerId: 'user_a', title: 'x'.repeat(250), content: 'Body', collection: 'General', tags: [], pinned: false, wordCount: 1, excerpt: 'Body' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Array Type Poisoning in Tags',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'create',
    path: 'users/user_a/notes/note_tags',
    payload: { ownerId: 'user_a', title: 'Tags', content: 'Body', collection: 'General', tags: [12345], pinned: false, wordCount: 1, excerpt: 'Body' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Orphaned ChatMessage Without Parent Thread',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'create',
    path: 'users/user_a/chats/nonexistent_chat/messages/msg_1',
    payload: { ownerId: 'user_a', chatId: 'nonexistent_chat', role: 'user', content: 'Hello', citations: [] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'ChatMessage History Tampering',
    actorUid: 'user_a',
    emailVerified: true,
    operation: 'update',
    path: 'users/user_a/chats/chat_1/messages/msg_1',
    payload: { content: 'Tampered reply' },
    expected: 'PERMISSION_DENIED',
  },
];
