# F4 execution handoff

Updated: 2026-11-28. Source requirements: [F4-s3-parity.md](./F4-s3-parity.md).

## Current status (2026-11-28)

F4.2 is implemented on branch `f4-2-s3-rest` and merged into `main`: root access keys and the
Security credentials page; SigV4, presigned URLs and an S3-compatible REST endpoint (in-process
`node:http` server started from `instrumentation.ts`, nginx :9000); every bucket configuration
subresource, S3 Control (account BPA, access points, Batch Operations); AWS CLI in RivanShell
through `host-gateway`; and the S3 console UI parity pass. Fresh checks: tsc, eslint, 232 vitest
tests and `next build` pass; awscli 1.46 and boto3 1.44 acceptance passed. Operation coverage,
limits and the remaining gaps are in [F4.2-REST-CHECKLIST.md](./F4.2-REST-CHECKLIST.md).
The task sections below are the original plan, kept for history.

## User direction and execution constraints

- Preserve and publish the current completed work: merge into `main`, then push `origin main`.
- Record the interrupted subagents' intended execution tasks here. This handoff does not claim that F4.2 is implemented.
- Earlier recovery direction was to execute the remaining tasks **one at a time**. Resume in the dependency order below; do not launch parallel workers based on the Wave 1 ownership table in the original work order.
- The `Access Keys Shell` run failed while checking authentication with: "Codex used a feature that ChatGPT sharing does not support. Use another provider for this request." Avoid that unsupported authentication/access-key feature. The user has not selected another provider; do not switch providers automatically. Application access keys below are a product requirement, separate from provider authentication.
- Never touch `data/rivan.db`, stop the user's server on port 3000, commit secrets, or commit `data/`. Use temporary `DATABASE_PATH` and `S3_DATA_DIR` for checks.
- Read `AGENTS.md` before code changes and the installed Next.js guide relevant to any Next.js changes.

## Verified starting state

- Repository: `C:\Cloud+\Rivan-Management-Console`; remote: `https://github.com/Gabi-comm/Rivan-Management-Console.git`.
- Recovery branch: `f4-s3-parity`, head `c646d03`; F4.1 implementation commit: `e345cf7`.
- F4.1 contains the expanded bucket/object backend and console UI. Previous handoff reported 173 passing tests, lint, type check and build; that is historical evidence, not a fresh verification of F4.2.
- Fetch on 2026-11-28 found `origin/main` at `2e42ac7` (`Update DatabaseInsights.tsx`). Preserve this remote change in the publication merge.
- At inspection, this handoff was the only untracked file. No F4.2 implementation files were present: no root access-key module, no dedicated port-9000 nginx listener, and no AWS CLI installation in `shell-gateway/rivan-shell.Dockerfile`.
- Earlier children reportedly hit provider quota limits. The latest visible `Access Keys Shell` failure occurred during authentication checking. There is no verified successful F4.2 child output to integrate. The task briefs below are reconstructed from the work order and prior handoff; child IDs and provider assignments are not available here.

## Task 1: Access Keys Shell

**Status:** pending; interrupted before verified implementation. **Dependency:** complete before SigV4 authentication in Task 2.

Build root access-key management and RivanShell AWS CLI support:

1. Add a persistent, account-scoped access-key store and additive SQLite schema migration in `lib/db.ts`. Root accounts may have at most two keys; retain a model that can support IAM-user ownership later.
2. Implement `listAccessKeys`, `createAccessKey`, `setAccessKeyStatus`, `deleteAccessKey`, `resolveAccessKey`, `markAccessKeyUsed`, `MAX_ACCESS_KEYS = 2`, and `AccessKeyError`. A suggested new module is `lib/access-keys.ts`; this file does not exist yet.
3. Key IDs must be `AKIA` plus 16 base32 characters. Encrypt recoverable secrets using AES-256-GCM, a random nonce, authentication tag, and a distinct derivation label. Follow the existing master selection order in `lib/s3-crypto.ts`: `S3_MASTER_KEY`, then `SESSION_SECRET`, then the development-only fallback; reject invalid production configuration. Do not reuse object-file CTR encryption for secrets.
4. `resolveAccessKey` returns `{ accessKeyId, accountUuid, accountId, secretAccessKey, principalArn }`, or `null` for missing/inactive keys. Here `accountUuid` is the internal account ID, `accountId` is the public 12-digit ID, and `principalArn` is the account root principal. Finalize parameter types and metadata shapes explicitly so Task 2 can consume them.
5. Add authenticated lifecycle API routes and a **Security credentials** console page. Create, list, activate/deactivate, delete, and show last-used metadata. Show the secret once on creation, offer CSV download, and keep plaintext secrets out of list responses and logs. Add the entry to `components/console/AccountMenu.tsx`.
6. Install AWS CLI v2 in `shell-gateway/rivan-shell.Dockerfile`. Configure path-style S3 access and the internal endpoint consistently with Task 2's port-9000 service; document the external endpoint. Keep credentials account-scoped and avoid shared baked-in credentials. Review `shell-gateway/index.js` and `docker-compose.yml` for shell environment/network wiring.

**Read first:** `lib/accounts.ts`, `lib/session.ts`, `lib/db.ts`, `lib/s3-crypto.ts`, existing `app/api/auth/**` patterns, `components/console/AccountMenu.tsx`, `shell-gateway/`.

**Acceptance:** test the two-key limit, account isolation, encrypted storage, one-time secret responses, status/deletion resolution, and last-used updates using a temporary database. Verify CLI v2 availability and its endpoint configuration. Report exact public exports, migrations, API/page paths, test results, and commit SHA for Task 2.

## Task 2: S3 REST core and SigV4

**Status:** pending. **Dependency:** Task 1's resolver and credential contract.

1. Add the dedicated path-style S3-compatible endpoint on nginx port `9000`, with matching Compose exposure and internal RivanShell access. Current public `/s3/...` routes are not a completed SigV4 REST endpoint.
2. Implement SigV4 Authorization-header and query/presigned authentication. Resolve active keys through Task 1, validate the signature and request scope/expiry, and update key usage only for authenticated requests. Preserve the original host, path encoding, query values, and request bytes across nginx proxying for canonicalization.
3. Handle all work-order `x-amz-content-sha256` modes: verified payload hashes and signed/unsigned `aws-chunked` uploads with trailers. Reject tampering; stream uploads without buffering entire objects.
4. Return S3 XML success/error bodies, status codes, and headers. Cover bucket create/delete/list/location, object PUT/GET/HEAD/DELETE, list v1/v2 and versions, batch delete, copy, and multipart create/upload/list/complete/abort.
5. Reuse `lib/s3-store.ts`, `lib/s3-multipart.ts`, and the existing authorization/policy/ACL/BPA/retention logic. Feed the signed principal and request condition context through `lib/s3-auth.ts`; avoid creating a second permission or storage implementation. Keep console and existing URL behavior working.

**Read first:** `lib/s3-auth.ts`, `lib/s3-http.ts`, `lib/s3-policy.ts`, `lib/s3-store.ts`, `lib/s3-storage.ts`, `lib/s3-multipart.ts`, `lib/s3-presign.ts`, `app/s3/`, `nginx/default.conf`, `docker-compose.yml`.

**Acceptance:** temporary-database tests for canonicalization, expired/invalid signatures, inactive keys, payload/chunk tampering, XML errors, and core operations. Exercise `aws s3 ls/cp/sync/mb/rb/presign`, range and conditional reads, cross-account denial/allow, and multipart round trips. Report dispatcher/helper contracts and the implemented operation list for Task 3.

## Task 3: S3 configuration subresources and remaining operations

**Status:** pending. **Dependency:** Task 2's REST dispatcher, XML helpers, and authentication context.

1. Map the matching AWS S3 API operations to every applicable Wave 1 feature: versioning, policy/status, bucket/object tags and ACLs, CORS, lifecycle, encryption, website, logging, notifications/EventBridge, replication, Object Lock, retention, legal hold, ownership controls, bucket/account Block Public Access, acceleration, requester pays, restore, and object attributes.
2. Also audit Intelligent-Tiering configurations, metrics filters, inventory, access points, and remaining Wave 1 features against the work order. Identify the correct S3 or separate control-plane API for each; do not invent bucket subresources for APIs that belong elsewhere. Record any unsupported scope explicitly.
3. Preserve AWS XML shapes, query dispatch, empty/missing configuration behavior, validation/error codes, version-specific operations, and request/response headers. Use the existing bucket-settings/store modules and authorization rules for all mutations.
4. Preserve governance/compliance retention, legal holds, requester-pays billing, archive restore restrictions, and cross-account authorization on every REST path.

**Read first:** `lib/s3-types.ts`, `lib/s3-bucket-settings.ts`, `lib/s3-config.ts`, `lib/s3-object-lock.ts`, `lib/s3-lifecycle.ts`, `lib/s3-replication.ts`, `lib/s3-inventory.ts`, `lib/s3-tiering.ts`, and the corresponding `app/api/s3/**` implementations.

**Acceptance:** maintain an operation checklist with implemented routes, tests, and explicit gaps. Use `aws s3api` and boto3 to round-trip configurations and verify negative cases. Update `README.md`, `.env.example`, `deploy/VMWARE_SETUP.md`, and `requirement.md` where behavior/deployment requirements change.

## Task 4: Integration, validation, and publication

**Status:** pending for F4.2; current F4.1 publication is tracked below. **Dependency:** Tasks 1-3.

1. Run `npx next typegen` followed by `npx tsc --noEmit`, then `npx eslint .`, `npx vitest run`, and `npx next build`. Read the existing temporary-database setup in the test files first; keep integration fixtures and build-time data away from the user's database/storage.
2. Exercise AWS CLI v2 and boto3 against an isolated temporary database/S3 directory. Cover core commands, configuration operations, signed and presigned requests, streaming uploads, cross-account policy/ACL/BPA checks, and the integrations listed in the work order.
3. Verify the new credential flows and changed console features in a browser when resuming UI acceptance. Do not describe unperformed checks as passing.
4. Resolve failures, commit the completed implementation, fetch remote changes, merge into `main`, push `origin main`, and compare `git rev-parse HEAD` with `git ls-remote origin refs/heads/main`. Do not force-push or overwrite unrelated remote changes.
5. Use existing Git authentication for publication. The user explicitly asked to avoid the unsupported authentication feature; do not invoke it again. If Git push cannot authenticate, record the exact blocker without requesting secrets in chat or implying that publication succeeded.

## Latest recovery handoff (2026-11-28)

- Current instruction: hand off the interrupted execution tasks and publish the completed work. Do not restart F4.2 implementation or launch replacement agents during this recovery.
- Tasks 1-4 above remain the execution backlog, in dependency order. F4.1 is implemented; F4.2 has no verified implementation output.
- Recovered original credential brief: `lib/s3-access-keys.ts` was assigned to export `resolveS3AccessKey(accessKeyId: string): { account: Account; secretAccessKey: string } | null` and `markS3AccessKeyUsed(accessKeyId: string): void`. That child owned database additions, credential API/UI, and account-menu integration; shell/Docker/nginx were excluded from that particular assignment. The suggested `lib/access-keys.ts` contract in Task 1 is a reconstructed proposal, not a landed interface. Reconcile and agree the actual module contract before Task 2 starts; do not assume either exists.
- The recovered credential child ended with an individual provider quota error. Access Keys/Shell and REST Core child records are idle with no verified delivered implementation. Resume from the briefs and inspect the tree before claiming completion.
- Original credential assignment and failure: [F4.2 S3 security credentials](t3-thread://v2/73d3d7de-0847-4a94-aa0a-55e2595efa76/thread:delegated-task:command%3Amcp%3A2c7d3a7a-76c5-4e71-8665-b44620466303%3Adelegate-task%3Ae46cf86a-a2f2-4546-9748-e30bcdf5b54d).
- Sequential recovery direction: [Resume Subagent Tasks and Merge](t3-thread://v2/73d3d7de-0847-4a94-aa0a-55e2595efa76/d8fddd8c-6525-459c-816e-170a2643c197).
- Found an in-progress merge of remote `07293e4` (`copy bug fixed`) into local `main`. Resolved the single `BucketList.tsx` import conflict by retaining the full F4.1 format imports and the remote `copyText` import. All other remote clipboard changes remain staged for the merge.
- Fresh recovery verification: `git diff --cached --check` and `npx tsc --noEmit` passed after resolving the conflict. Previous build/test results below apply to the earlier combined tree; no fresh browser acceptance is claimed.
- Earlier publication attempts reported GitHub HTTP 403 for the supplied credential. This does not establish that the user's account lacks collaborator access. Retry with available Git authentication; record the actual result without repeating unsupported provider authentication requests.

## Earlier publication record

- Handoff expanded with the interrupted task briefs; F4.2 remains pending.
- Local `main` was fast-forwarded to remote `2e42ac7`, then `f4-s3-parity` was merged without conflicts as `434751ef96947f11349e874d1fae0ce2bf658a5e` (`Merge F4.1 S3 feature parity into main`).
- Fresh checks on that combined tree passed: `npx next typegen`, `npx tsc --noEmit`, `npx eslint .`, `npx vitest run` (**175 tests in 7 files**), and `npx next build` (**122 static pages generated**).
- Tests used their existing temporary-database fixtures. The production build used a separate temporary `DATABASE_PATH` and `S3_DATA_DIR`. The running server was not stopped.
- No F4.2 browser, AWS CLI, or boto3 acceptance checks were performed because F4.2 is not implemented.
- This handoff is committed after the merge. `git push origin main` was attempted with interactive prompts disabled and failed: `could not read Username for 'https://github.com': terminal prompts disabled`. No saved HTTPS credentials were available; GitHub CLI is not installed and the SSH directory contains only known-host files. The unsupported authentication feature was not invoked.
- Remote verification after the failed push still returned `origin/main = 2e42ac7951f6452551b6722f273901f8a0fdc9c1`. The merge and handoff are local only. After Git authentication is configured outside the unsupported flow, resume with `git push origin main`, then compare local and remote SHAs. Do not redo the merge or the completed checks unless the tree changes.
