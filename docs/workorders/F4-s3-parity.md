# Work order F4: Rivan S3 parity with Amazon S3

Phase 5 shipped a working S3 core (buckets, streamed objects on disk, versioning, Block Public
Access, bucket policies, presigned URLs, static websites, copy/tags/three storage classes, lazy
lifecycle, Storage Lens, flow-log and RDS-export integration). F4 brings Rivan S3 up to the feature
set of the real Amazon S3 general purpose buckets, inside the same architecture:

- Bytes stay on disk under `S3_DATA_DIR` (`/data/s3` on the `rivan-data` volume), metadata in SQLite.
  No extra object-storage container.
- Background work stays **lazy** (settled on access, like `settleS3`) or runs in short in-process
  timers that survive nothing; correctness must never depend on a timer firing.
- Everything is per Rivan account; cross-account access only through policies/ACLs/access points.

The shared contract is `lib/s3-types.ts`. Backend and UI both build against it; changing a shape
there requires updating both sides.

Out of scope (AWS features with no lab meaning): directory buckets, table/vector buckets, S3 Express
One Zone, Multi-Region Access Points, Object Lambda, Access Grants, S3 Select, CloudTrail data events,
MFA delete (shown as Disabled), SSE-C.

---

## Wave 1: F4.1 bucket & object feature parity (backend + console UI)

### Storage classes and retrieval
- Seven classes: STANDARD, INTELLIGENT_TIERING, STANDARD_IA, ONEZONE_IA, GLACIER_IR, GLACIER, DEEP_ARCHIVE.
- GLACIER and DEEP_ARCHIVE objects are not readable: GET/presign/website/copy return
  `403 InvalidObjectState` until restored. Restore = `{days, tier}`; tiers finish after lab-scaled delays
  (`S3_RESTORE_SCALE`, default Expedited 1 min, Standard 5 min, Bulk 15 min; DEEP_ARCHIVE has no
  Expedited, Standard 12 min, Bulk 30 min). The restored copy expires after `days` (settled lazily).
- Minimum storage duration and minimum billable size per class, retrieval fees, in `lib/pricing.ts`
  and the cost engine.
- INTELLIGENT_TIERING: tracks `lastAccessed`; Frequent → Infrequent after 30 days without access,
  → Archive Instant after 90; optional Archive Access / Deep Archive Access via bucket
  Intelligent-Tiering configurations (those tiers need a restore, like GLACIER).

### Object features
- Encryption at rest is real: every newly written file is encrypted on disk with AES-256-CTR
  (per-file key derived from a master key, `S3_MASTER_KEY` or derived from `SESSION_SECRET`).
  Range reads must keep working. Existing unencrypted Phase 5 files keep working (per-row flag).
  SSE-S3 / SSE-KMS (AWS managed key `alias/aws/s3`) / DSSE-KMS recorded per object and bucket.
- Checksums: CRC32, CRC32C, CRC64NVME, SHA1, SHA256 computed while streaming, verified against
  a supplied value (400 BadDigest), stored and shown. Composite checksums for multipart.
- System metadata (Cache-Control, Content-Disposition, Content-Encoding, Content-Language, Expires,
  website redirect location) stored and returned on GET/HEAD; "Edit metadata" and "Edit encryption"
  create a new version like AWS copy-in-place.
- Multipart upload: create/upload part/complete/abort/list, 5 MiB minimum part (except last), up to
  10,000 parts, `"<md5>-<n>"` ETag. Part bytes count toward the quota until completed or aborted.
  The console uploader switches to multipart for large files (and can then exceed the 110 MB nginx
  body limit up to `S3_MAX_OBJECT_MB`).
- Conditional requests: `If-Match`, `If-None-Match`, `If-Modified-Since`, `If-Unmodified-Since` on
  GET/HEAD; conditional writes (`If-None-Match: *`, `If-Match`). Range GET with 206/416 (already partly
  present: keep it correct).
- Move (copy + delete), copy with storage class / metadata directive / tags, "Calculate total size",
  folder upload (keeps relative paths), "Download as", "Copy S3 URI", "Copy URL".

### Object Ownership and ACLs
- Bucket owner enforced (ACLs disabled, default), Bucket owner preferred, Object writer.
- Canonical user IDs (64 hex, stable per account). Bucket and object ACLs with grants to canonical
  users (accept a 12-digit account ID in the editor and resolve it) and the groups AllUsers,
  AuthenticatedUsers (any signed-in Rivan account), LogDelivery. Canned ACLs.
- Enforcement in the request path together with policies: `blockPublicAcls` rejects new public ACLs,
  `ignorePublicAcls` ignores them; ACLs are ignored entirely under BucketOwnerEnforced.

### Block Public Access, policies, access points
- Account-level Block Public Access (`/api/s3/account-settings`), OR-ed with bucket settings and with
  access point settings when a request comes through an access point.
- Policy engine extensions (`lib/s3-policy.ts`): full S3 action list used by the console and API
  (Get/Put/DeleteObject, GetObjectVersion, DeleteObjectVersion, Get/PutObjectTagging, Get/PutObjectAcl,
  ListBucket, ListBucketVersions, ListBucketMultipartUploads, AbortMultipartUpload, RestoreObject,
  Get/PutObjectRetention, Get/PutObjectLegalHold, BypassGovernanceRetention, ReplicateObject,
  ReplicateDelete, GetBucketLocation, Get/PutBucketPolicy, Get/PutBucketCORS ... and `s3:*`, `s3:Get*`
  style wildcards), `NotAction`, `NotResource`, `NotPrincipal`, principals as account root ARN, bare
  12-digit account ID, or `{"AWS": [...]}`; condition operators StringEquals/StringNotEquals/StringLike/
  StringNotLike/Bool/IpAddress/NotIpAddress/NumericLessThan(…)/DateGreaterThan(…)/Null and keys
  aws:SourceIp, aws:SecureTransport, aws:Referer, aws:UserAgent, aws:PrincipalAccount, aws:CurrentTime,
  aws:SourceVpce, s3:prefix, s3:delimiter, s3:max-keys, s3:ExistingObjectTag/<k>, s3:RequestObjectTag/<k>,
  s3:x-amz-acl, s3:x-amz-server-side-encryption, s3:object-lock-mode, s3:DataAccessPointArn,
  s3:DataAccessPointAccount, s3:AccessPointNetworkOrigin. Unknown keys fail validation like AWS
  ("Invalid policy").
- Authenticated cross-account access through the console: a signed-in Rivan account may browse a
  bucket it does not own when the owner's policy/ACL allows it (console URL
  `/console/s3/buckets/<name>` with a "Shared with you" note; bucket list stays owner-only like AWS).
- Access points: name, alias usable as a bucket name in `/s3/<alias>/...` URLs, network origin
  Internet/VPC (VPC-origin points reject requests that do not come from that VPC: in the lab that
  means every console/public request), own BPA and policy (resource
  `arn:rivan:s3:<region>:<acct>:accesspoint/<name>/object/*`). Bucket names ending in `-s3alias` are
  invalid. Access is the intersection of bucket policy (or a delegation `s3:DataAccessPointAccount`
  condition) and access point policy, like AWS.
- IAM Access Analyzer for S3: findings for every bucket that is public or shared with other
  accounts through policy, ACL or access point; archive/unarchive; "Block all public access" shortcut.

### Bucket properties
- Default encryption edit (SSE-S3 / SSE-KMS / DSSE-KMS, Bucket Key).
- Object Lock: enable at creation or later on a versioned bucket (irreversible), default retention
  (GOVERNANCE/COMPLIANCE, days or years), per-version retention and legal hold. Enforced on every
  delete path: version deletes, lifecycle, empty bucket, delete bucket, batch, replication target.
  GOVERNANCE can be bypassed by the owner with `bypassGovernanceRetention`; COMPLIANCE cannot be
  shortened or removed by anyone. Plain deletes still create delete markers.
- Server access logging: target bucket (same account and region, not itself), prefix; log lines in
  the AWS access log format, flushed into objects at most once a minute (lazy on next request/settle).
- Event notifications + EventBridge toggle, event history (see `NotificationConfig` doc comment).
- Transfer acceleration (status + accelerate endpoint display), Requester pays (anonymous requests
  rejected; requester-paid transfer billed to the requesting account in the cost engine).
- Static website hosting: host mode with routing rules, or redirect all requests; per-object
  `x-amz-website-redirect-location`.
- CORS: AWS JSON editor; applied to `/s3/...` object URLs, presigned URLs and website endpoints
  (preflight `OPTIONS` + response headers).
- Intelligent-Tiering archive configurations; request metrics filters.

### Management
- Lifecycle v2 (shape in `LifecycleRule`): filters by prefix/tags/size, multiple transitions,
  noncurrent transitions and expiration with retained newer versions, expired delete marker cleanup,
  abort incomplete multipart uploads. Migrate Phase 5 rules on read. Respect AWS transition
  constraints (e.g. STANDARD_IA/ONEZONE_IA ≥ 30 days, ordering, objects < 128 KiB do not transition).
- Replication (SRR/CRR, same or other account): versioning required on both sides, priority, filter,
  storage class override, delete marker replication, owner override, RTC metrics. New writes replicate
  (async in-process, settled lazily), status PENDING→COMPLETED/FAILED on the source, REPLICA on the
  copy; replicas are not re-replicated. Cross-account destinations must allow
  `s3:ReplicateObject`/`s3:ReplicateDelete` to the source account in their bucket policy.
  Existing objects via Batch Replication.
- Inventory: CSV (gzipped) + `manifest.json` delivered to
  `<dest>/<prefix>/<source-bucket>/<config-id>/<timestamp>/` on schedule (first delivery on the next
  settle after creation, then daily/weekly).

### Account-level pages
- Access Points, Batch Operations (jobs with CSV or generated manifests, confirmation, priority,
  progress, completion report CSV), Block Public Access settings for this account, IAM Access
  Analyzer for S3, Storage Lens (activity metrics added).

### Metrics
- Request counters per bucket, per metrics filter, per minute (24 h retention), latency averages,
  4xx/5xx. Storage Lens activity metrics. CloudWatch overview keeps working.

### Integrations to keep working
- VPC flow logs to S3, RDS snapshot export, CloudWatch overview, billing/cost engine, notifications.

---

## Wave 2: F4.2 S3 REST API, access keys, AWS CLI in RivanShell

- Root access keys ("Security credentials" under the account menu): create (max 2), activate/
  deactivate, delete, last used; the secret is shown once and stored encrypted (needed for SigV4).
  Designed so Phase 6 IAM users can own keys later.
- S3-compatible REST endpoint on its own nginx port (`:9000`, path-style), SigV4 header and
  query (presigned) auth, all `x-amz-content-sha256` modes including `aws-chunked` streaming
  (signed and unsigned, with trailers), S3 XML responses and error codes.
- Operations covering everything Wave 1 exposes, so `aws s3 ls/cp/sync/mb/rb/presign` and the
  matching `aws s3api` calls work. AWS CLI v2 installed in the RivanShell image with the endpoint
  preconfigured.

---

## Ownership (Wave 1, shared checkout, run in parallel)

| Area | Owner |
|---|---|
| `lib/s3-*.ts` (store, policy, http, storage, validation, settle, presign, url, flow logs, new modules), `lib/db.ts`, `lib/pricing.ts`, `lib/cost.ts`, `lib/rds-exports.ts`, `app/api/s3/**`, `app/s3/**`, `app/s3-website/**`, `next.config.ts`, `nginx/`, `docker-compose.yml`, `.env.example`, tests | Backend (Sol) |
| `components/s3/**`, `app/console/s3/**`, S3 entries in console nav/search, `components/charts/**` (additive props only) | UI (Neon) |
| `lib/s3-types.ts` | Contract: either side may add optional fields; renames need both |
| `README.md`, `requirement.md` (FR-B rows), `deploy/VMWARE_SETUP.md` | Backend writes, reviewer checks |

## Acceptance (both waves)
- `npx next typegen && npx tsc --noEmit`, `npx eslint .`, `npx vitest run`, `npx next build` all clean.
- Tests must never touch `data/rivan.db` (use the existing temp DATABASE_PATH guard).
- Every feature above reachable in the console with AWS-like wording and layout, verified in a browser.
- No secrets committed; `data/` stays ignored.
