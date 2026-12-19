# Security Specification — CestaClara Firestore Rules

## 1. Data Invariants

1. **PII Isolation**: User email addresses and account metadata live exclusively in `/users/{userId}`, readable and writable only by `request.auth.uid == userId`. Shared household member cards (`/households/{householdId}/members/{memberId}`) never store email, phone, or address.
2. **Master Gate Membership**: Every subcollection under `/households/{householdId}` (`members`, `lists`, `items`) requires verified membership via `exists(/databases/$(database)/documents/households/$(householdId)/members/$(request.auth.uid))`. Removing a member document revokes all subcollection access instantaneously.
3. **Atomic Household Creation**: Creating a household requires atomically creating the owner's membership document in the same batch (`existsAfter` / `getAfter`).
4. **Invite-Gated Family Joining**: A user can only self-enroll into `/households/{householdId}/members/{uid}` as `role: 'member'` if they present a valid, active `/invites/{code}` matching that exact `householdId`. Blanket listing of `/invites` is strictly denied (`allow list: if false`).
5. **Global Consistency & Terminal Locking**: Every `/households/{householdId}/items/{itemId}` must reference an existing (or batch-created) parent list inside the same household. Once a shopping list transitions from `active` to `completed`, further mutations to that list document are blocked (terminal state lock).
6. **Temporal Integrity & Field Immutability**: All `createdAt`, `joinedAt`, and `updatedAt` timestamps must strictly equal `request.time`. Immutable ownership and relational fields (`uid`, `ownerId`, `householdId`, `createdBy`, `addedBy`, `listId`, `createdAt`) cannot be altered after creation.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Identity Spoofing on Profile**: Authenticated user A tries to create `/users/userB` with `uid: "userA"`. -> `PERMISSION_DENIED`
2. **PII Cross-Read**: Authenticated user A tries to `get` `/users/userB` to read user B's email. -> `PERMISSION_DENIED`
3. **Self-Assigned Owner Escalation**: User B tries to create `/households/h1/members/userB` with `role: "owner"`. -> `PERMISSION_DENIED`
4. **Unauthorized Family Join (Fake Invite)**: User B tries to join `/households/h1/members/userB` with `inviteCodeUsed: "FAKE1234"`. -> `PERMISSION_DENIED`
5. **Invite Scraping (`allow list`)**: User B tries to list `/invites` to discover active family codes. -> `PERMISSION_DENIED`
6. **Shadow Field Injection on ShoppingList**: Household member tries to create a list with extra ghost field `isAdminApproved: true`. -> `PERMISSION_DENIED`
7. **Value Poisoning on Item Update**: Member updates `unitPrice` to a string `"100"` or negative number `-5`. -> `PERMISSION_DENIED`
8. **ID Poisoning**: Attacker attempts to create `/households/h1/lists/bad..id$with%chars` or a 200-char ID. -> `PERMISSION_DENIED`
9. **Oversized Photo Payload (Denial of Wallet)**: Member attempts to write a 100KB base64 string into `photoThumb` (limit 25,000 chars). -> `PERMISSION_DENIED`
10. **Client-Forged Timestamp**: Member attempts to create a list with `createdAt` set to a past date instead of `serverTimestamp()`. -> `PERMISSION_DENIED`
11. **Terminal State Bypass**: Member attempts to edit `totalAmount` on a shopping list whose existing `status` is `'completed'`. -> `PERMISSION_DENIED`
12. **Orphaned Item Write**: Member attempts to create an item pointing to a non-existent `listId: "ghost_list_999"`. -> `PERMISSION_DENIED`
