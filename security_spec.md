# Security Specification — Radar Imobiliário (Firestore Rules)

## 1. Data Invariants
1. **Strict Tenant Ownership**: Every document under `/users/{userId}/...` belongs solely to `userId` (`request.auth.uid == userId`), requires `request.auth.token.email_verified == true`, and must embed `ownerId == request.auth.uid`.
2. **No Cross-User PII Access**: `leads` may contain `contactInText` (phone/WhatsApp) and `authorName`/`authorUrl`; reads and list queries are strictly restricted to `resource.data.ownerId == request.auth.uid` and `request.auth.uid == userId`.
3. **Immutable AI Extraction Fields**: Once a lead is saved, only `status` (`NOVO`, `CONTATADO`, `DESCARTADO`) and `updatedAt` (`== request.time`) may be updated; `ownerId`, `postHash`, `rawText`, `confidenceScore`, `capturedAt`, and extracted fields are immutable.
4. **Strict Key & Size Enforcement**: Every create enforces `hasAll` + `hasOnly` (zero ghost fields), every string enforces `.size()` bounds, and every single-document ID is validated by `isValidId()`.
5. **Temporal Integrity**: All `createdAt`, `capturedAt`, `seenAt`, and `updatedAt` timestamps must strictly equal `request.time`.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Lead Read**: `GET /users/u1/leads/hash1234` with `auth = null`.
2. **Unverified Email Write**: `CREATE /users/u1/groups/grp1` with `auth.uid = 'u1'` and `email_verified = false`.
3. **Cross-Tenant PII Read**: `GET /users/u1/leads/hash1234` with `auth.uid = 'u2'`.
4. **Identity Spoofing on Create**: `CREATE /users/u1/leads/hash1234` with `ownerId: 'u2'`.
5. **Shadow / Ghost Field Injection**: `CREATE /users/u1/settings/default` including extra key `isAdmin: true`.
6. **ID Poisoning**: `CREATE /users/u1/groups/..%2Fevil!` with invalid path characters or `> 128` chars.
7. **Resource Exhaustion String**: `CREATE /users/u1/leads/hash1234` with `rawText` of 10,000 characters (`> 4000`).
8. **Invalid Facebook URL Scheme**: `CREATE /users/u1/groups/grp1` with `url: "javascript:alert(1)"`.
9. **Immutable Field Tampering on Update**: `UPDATE /users/u1/leads/hash1234` modifying `confidenceScore` or `ownerId`.
10. **Client-Forged Timestamp**: `CREATE /users/u1/leads/hash1234` with `capturedAt` != `request.time`.
11. **Value Poisoning on Whitelisted Status**: `UPDATE /users/u1/leads/hash1234` with `status: "HACKED"` or `status: 123`.
12. **Mutation of Immutable Deduplication Record**: `UPDATE /users/u1/seen_posts/hash1234` attempting to flip `isLead`.
