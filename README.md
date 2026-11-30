# Rivan Management Console

**Rivan Console** is a self-hosted, cloud-style management console for lab networks. It runs on a
VMware Ubuntu VM with its own IP address, so any browser on the LAN can open it. Users create a
Rivan account, pick a region, and manage cloud building blocks: **VPC, EC2, RDS and S3**.

> Built by Rivan Security Inc Academy for networking and cloud practice.
> Full requirements: [requirement.md](requirement.md)

---

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Quick start (local development)](#quick-start-local-development)
- [Deploy to a VMware VM](#deploy-to-a-vmware-vm)
- [Configuration](#configuration)
- [Scripts](#scripts)
- [How cost is calculated](#how-cost-is-calculated)
- [API routes](#api-routes)
- [Data model](#data-model)
- [Project structure](#project-structure)
- [Security notes](#security-notes)
- [Roadmap](#roadmap)

---

## Features

### Phase 1 (done)

| Area | What it does |
|------|--------------|
| **Landing page** | Hero with an animated RivanShell demo, a 7-step "How it works" topology animation, service cards, lab setup steps |
| **Sign up** | Email + Rivan account name → **Security Verification** (CAPTCHA with audio and refresh) → **Confirm it's you** → **6-digit email code** → **root password** → account created with a 12-digit account ID |
| **Sign in** | Email + password, 8-hour session, rate-limited |
| **Console header** | Service search (`Alt+S`), all-services menu, **RivanShell** (real Ubuntu bash), notifications (events + running services), **region / Local Zone picker**, account menu (account ID, name, email, sign out) |
| **Console Home** | **Recently visited** services, **Cost and usage** (month-to-date cost, forecasted month-end cost, 6-month stacked chart by service) |

### Phase 2: VPC (done)

| Area | What it does |
|------|--------------|
| **VPC dashboard** | Create VPC / Launch EC2 Instances, **Resources by Region** cards (18 resource types, current region + "See all regions"), Refresh, Service Health / Settings / Network Manager rail |
| **Sidebar** | Every VPC section (Virtual private cloud, Security, PrivateLink and Lattice, DNS firewall, Network Firewall, VPN, Verified Access, Transit gateways, Traffic Mirroring), **Filter by VPC** |
| **Your VPCs** | Filterable table (ARN copy, state, encryption, CIDRs…), Copy ARNs, Actions (Edit VPC settings, Manage tags, Delete VPC), bottom details pane, **VPC encryption controls** tab |
| **Create VPC** | *VPC only* or *VPC and more*: CIDR with IP counts, IPv6, tenancy, encryption control, 1-3 AZs, public/private subnets, custom subnet CIDRs, NAT (regional / zonal), S3 gateway endpoint, DNS options, tags, live **Preview** map, **Preview code** (Rivan CLI) |
| **Create VPC workflow** | Step-by-step creation log with links to every new resource, then **View VPC** |
| **VPC details** | Details plus **Resource map** (hover to trace traffic, Show all details), **CIDRs** (add/remove secondary blocks), **Flow logs** (create/delete), **Tags** (manage), **Related resources** drawer, **Integrations** (internet monitor) |
| **Subnets** | Multi-select list (ARN, AZ, route table, NACL…), Actions (subnet settings, replace route table / network ACL, CIDR reservations, share, flow logs, tags, delete), detail tabs (Route table, Network ACL, CIDR reservations, Sharing…), **Create subnet** with several subnets at once and overlap checks |
| **Route tables** | List with explicit/edge associations and Main, tabs for **Routes** (edit to IGW / NAT targets), **Subnet associations**, **Edge associations**, Route propagation, Tags; Set main route table, **Create route table**, delete |
| **Resource lists** | Internet gateways, NAT gateways, Elastic IPs, endpoints, network ACLs, security groups, DHCP option sets |

NAT gateways and their Elastic IPs are metered hourly, so they appear in **Cost and usage** on Console Home.

### Phase 3: EC2 (done)

| Area | What it does |
|------|--------------|
| **EC2 dashboard** | Regional resource counts, refresh, launch shortcut, and links to instances, key pairs, volumes and VPC networking |
| **Instances** | Filterable list and details, tags, start/stop/reboot/terminate, **Connect**, and **Actions** for instance type, security groups and termination protection |
| **Launch instance** | Wizard with name and tags, AMI, instance type, key pair, VPC/subnet, public IPv4, existing or new security group, root volume, user data, termination protection and launch count |
| **Key pairs** | Create RSA or ED25519 keys with a one-time private key download, import public keys, view fingerprints and delete keys |
| **Volumes** | Root EBS volumes, attachment and performance details, delete-on-termination setting, and deletion of available volumes |
| **Instance types** | Browse vCPU, memory, networking and on-demand prices |
| **AMI catalog** | Linux and Windows images with platform, architecture, default user and root volume requirements |

EC2 instances are **simulated lab resources**: no real VM is started, so SSH/RDP to them will not
connect. The **Connect** dialog shows the real-world workflow for practising connection setup.

### Phase 4: RDS (done)

| Area | What it does |
|------|--------------|
| **DB instances** | MySQL, MariaDB and PostgreSQL databases, networking, credentials, parameters, events and metrics |
| **Snapshots** | Manual and automated snapshots, restores, retained backups and exports to S3 |

RDS runs real database containers through the internal RDS agent on the VM. Without
`RDS_AGENT_URL`, local development uses an explicitly labelled simulation.

### Phase 5: S3 (done)

| Area | What it does |
|------|--------------|
| **Buckets** | Globally unique names, region, tags, Block Public Access, policy, versioning, website and lifecycle |
| **Objects** | Real streamed uploads/downloads, folders, copy, tags, metadata, storage classes and version history |
| **Sharing** | Policy-controlled public access and expiring GET/PUT presigned URLs usable across the LAN |
| **Metrics** | Account quota, region/class storage breakdowns and 14 daily BucketSizeBytes / NumberOfObjects points |
| **Integrations** | VPC flow-log samples, RDS snapshot exports, cost meters and notifications |

---

## Architecture

S3 stores real bytes at `dirname(DATABASE_PATH)/s3`, or `S3_DATA_DIR`. Docker keeps
`/data/rivan.db` and `/data/s3` on the existing `rivan-data` volume; no separate
object-storage service is needed. Each version uses a random 48-character file ID
with two levels of directory fan-out. Bucket names and keys never become paths.
Uploads stream to temporary files with MD5 ETags, then rename after completion.
Failed streams remove partial files; permanent deletes remove bytes after commit.

```
 Any browser on the LAN
        │  http://<vm-ip>
        ▼
 ┌──────────────────────────── Ubuntu Server VM (VMware, bridged NIC, static IP) ─────────────┐
 │                                                                                             │
 │  nginx :80 ──┬── /          ──▶ web (Next.js :3000) ──▶ SQLite  (volume: rivan-data)        │
 │              │                        │                                                     │
 │              │                        └── SMTP ──▶ mailpit :1025   (inbox UI :8025)         │
 │              │                                                                              │
 │              └── /shell/    ──▶ shell-gateway :4000 ──Docker API──▶ rivanshell-<accountId>  │
 │                                                                     (Ubuntu 24.04, 1/account)│
 └─────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **web**: Next.js app (pages, API routes, sessions, cost engine)
- **shell-gateway**: checks a 60-second token, then opens a bash session in the account's own container
- **mailpit**: catches verification emails; users read them at `http://<vm-ip>:8025`
- **nginx**: one entry point on port 80, including WebSocket upgrade for RivanShell

---

## Tech stack

| Layer | Technology |
|-------|------------|
| Framework | Next.js 16 (App Router), React 19, TypeScript |
| Styling / motion | Tailwind CSS 4, Motion (`motion/react`), lucide-react icons |
| Charts | Recharts |
| Database | SQLite through Node's built-in `node:sqlite` |
| Auth | bcryptjs password hashes, signed JWT cookie (`jose`), route guard in `proxy.ts` |
| Email | Nodemailer → Mailpit |
| CAPTCHA | svg-captcha (server-generated) + browser speech for audio |
| Terminal | xterm.js ↔ WebSocket ↔ `ws` + `dockerode` |
| Deployment | Docker Compose, Nginx, Ubuntu Server 24.04 on VMware |
| Tests | Vitest |

---

## Quick start (local development)

Full install guide (local and lab server, updating, backups, troubleshooting): **[INSTALL.md](INSTALL.md)**

Requires **Node.js 24+** (for `node:sqlite`).

```powershell
npm install
npm run dev
```

Open the URL that `next dev` prints (http://localhost:3000, or the next free port).

- **Email codes:** without Mailpit, the code is printed in the dev server terminal:
  `[rivan-mail] SMTP unavailable (...). Code for you@example.com: 123456`
- **RivanShell** needs Docker, so locally it shows "can't reach the gateway". It works on the VM.
- **Database:** created automatically at `data/rivan.db` (git-ignored).

Local test account (only in your local `data/rivan.db`): `tester@rivan.test` / `RivanLab2026!`

---

## Deploy to a VMware VM

Full guide: **[deploy/VMWARE_SETUP.md](deploy/VMWARE_SETUP.md)**

Short version:

1. Create an **Ubuntu Server 24.04** VM (2 vCPU, 4 GB RAM, 30 GB disk) with **Network Adapter = Bridged**.
2. Set a **static IP** with netplan (e.g. `192.168.1.50/24`).
3. Install Docker: `curl -fsSL https://get.docker.com | sudo sh`
4. Clone the repo, then:
   ```bash
   cp .env.example .env
   sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
   docker compose up -d --build
   sudo ufw allow 80/tcp && sudo ufw allow 8025/tcp && sudo ufw allow 9000/tcp
   ```
5. Browse to **http://192.168.1.50** (console) and **http://192.168.1.50:8025** (mail inbox).

---

## Configuration

Set in `.env` (copy from [.env.example](.env.example)):

| Variable | Default | Purpose |
|----------|---------|---------|
| `SESSION_SECRET` | *(required in production)* | Signs session cookies and RivanShell tokens. 32+ random characters. |
| `DATABASE_PATH` | `./data/rivan.db` | SQLite file. In Docker: `/data/rivan.db` on the `rivan-data` volume. |
| `S3_DATA_DIR` | `dirname(DATABASE_PATH)/s3` | Object version files; Docker sets `/data/s3` on `rivan-data`. |
| `S3_MAX_OBJECT_MB` | `100` | Total object limit in MiB, including multipart completion. |
| `S3_MAX_PART_MB` | `100` | Single PUT / multipart part limit in MiB, capped at 100, below nginx `110m`. |
| `S3_MASTER_KEY` | derived from `SESSION_SECRET` | Master secret for per-file AES-256-CTR keys; generate with `openssl rand -hex 32`. |
| `S3_RESTORE_SCALE` | `1` | Positive multiplier for lab restore delays. |
| `S3_REST_PORT` | `9001` | Internal S3 REST listener; nginx publishes `:9000`. Set to `0` to disable. |
| `S3_REST_HOST` | `0.0.0.0` | Bind address for the internal REST listener. |
| `S3_ACCOUNT_QUOTA_MB` | `1024` | Per-account quota in MiB, including all noncurrent versions. |
| `RDS_AGENT_URL` | *(empty locally)* | Internal RDS agent; Compose sets `http://rds-agent:4100`. Empty means simulated RDS. |
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `1025` | Mail server. In Docker: `mailpit` / `1025`. |
| `MAIL_FROM` | `Rivan Console <no-reply@rivan.local>` | Sender of verification emails. |
| `MAIL_INBOX_URL` | *(empty)* | Inbox link on the sign-up page. Empty = `http://<same host>:8025`. |
| `SHELL_WS_URL` | *(empty)* | RivanShell WebSocket URL. Empty = same host, path `/shell/`. |
| `COOKIE_SECURE` | `false` | Set `true` once the site is served over HTTPS. |

Shell gateway (set in `docker-compose.yml`): `SHELL_IMAGE`, `SHELL_NETWORK`, `SHELL_IDLE_MINUTES`.

---

## Scripts

| Command | What it does |
|---------|--------------|
| `npm run dev` | Development server with hot reload |
| `npm run build` | Production build (standalone output for Docker) |
| `npm start` | Run the production build |
| `npm test` | Unit tests (cost engine, VPC planning and EC2) |
| `npm run lint` | ESLint |
| `docker compose up -d --build` | Build and start the full stack on the VM |
| `docker compose logs -f web` | Follow app logs |

---

## How cost is calculated

`lib/cost.ts` is pure and unit-tested (`lib/cost.test.ts`):

- **Month-to-date** = Σ (hourly rate × hours each resource ran since the 1st of the month, UTC)
- **Forecasted month-end** = month-to-date + (hourly rate of resources still running) × hours left in the month
- **History**: the last 6 months, stacked by service (RDS, EC2-Compute, VPC, EC2-Other, S3, Others)

Hourly prices live in `lib/pricing.ts`. Each resource stores its rate when it is created, so changing
prices never rewrites past bills.

S3 has one active meter per bucket and nonempty storage class. Every stored version
counts; delete markers have no bytes. Standard costs $0.025/GiB-month, Standard-IA
$0.0138/GiB-month and Glacier Instant Retrieval $0.005/GiB-month, divided by 730
for hourly pricing with the regional multiplier. Size/class changes update an
active meter in place while it is less than 60 seconds old, coalescing upload and
delete bursts. Later changes close the old meter and open a new row with a unique
ID. Empty classes close their meter immediately and have no active meter.

EC2 charges use the same meter records:

- **Compute**: per instance-hour while an instance is **pending** or **running**; Windows adds a
  per-vCPU license fee. Stopping or terminating closes the compute meter; starting opens a new one.
- **EBS**: per GiB-month, converted to an hourly rate using 730 hours/month, for every volume until
  it is deleted. Stopped instances and retained volumes still incur EBS charges.
- **Public IPv4**: hourly while assigned. Stopping or terminating releases the address and closes
  its meter; starting with public IPv4 enabled assigns a new address.

---

## API routes

| Method | Route | Purpose |
|--------|-------|---------|
| GET | `/api/auth/signup` | Current sign-up step (resume after refresh) |
| POST | `/api/auth/signup` | Step 1: email + account name |
| GET | `/api/auth/captcha` | New CAPTCHA image |
| GET | `/api/auth/captcha/audio` | Spoken version of the CAPTCHA |
| POST | `/api/auth/verify-captcha` | Step 2: check CAPTCHA |
| POST | `/api/auth/send-code` | Step 3: email a 6-digit code (also resend) |
| POST | `/api/auth/verify-code` | Step 4: check code |
| POST | `/api/auth/set-password` | Step 5: set password, create account |
| POST | `/api/auth/signin` / `signout` | Start / end session |
| GET/POST | `/api/console/notifications` | List / mark read |
| POST | `/api/console/region` | Save selected region or Local Zone |
| GET | `/api/console/cost` | Cost summary |
| POST | `/api/console/shell-token` | 60-second RivanShell ticket |
| POST | `/api/ec2/instances` | Launch simulated instances, root volumes and optional security group |
| PATCH | `/api/ec2/instances` | Batch start, stop, reboot or terminate instances |
| PATCH | `/api/ec2/instances/[id]` | Edit tags, instance type, security groups or termination protection |
| POST | `/api/ec2/key-pairs` | Create a key pair (one-time private key response) or import a public key |
| DELETE | `/api/ec2/key-pairs/[id]` | Delete key pair metadata |
| DELETE | `/api/ec2/volumes/[id]` | Delete an available volume and stop its meter |
| POST | `/api/s3/buckets` | Create regional bucket; returns `{ name }` |
| PATCH / DELETE | `/api/s3/buckets/[bucket]` | Versioning, tags, BPA, policy, website, lifecycle, empty / delete empty bucket |
| GET | `/api/s3/buckets/[bucket]/objects?prefix=&versions=1&token=` | Delimiter folders and versions, 1000 entries per page |
| PUT | `/api/s3/buckets/[bucket]/objects?key=` | Raw streamed body; `Content-Type`, `x-rivan-storage-class`, `x-rivan-meta-*` headers |
| DELETE | `/api/s3/buckets/[bucket]/objects` | Delete up to 1000 keys or specific versions |
| GET | `/api/s3/buckets/[bucket]/object?key=&versionId=&inline=1` | Authenticated download; attachment by default |
| POST | `/api/s3/buckets/[bucket]/object-op` | Copy, tags or storage-class change |
| POST | `/api/s3/presign` | Absolute GET/PUT URL, valid 60 seconds–7 days |
| GET / HEAD / PUT / DELETE | `/s3/[bucket]/[...key]` | Presigned or policy-authorized access; single byte ranges and ETags |
| GET | `/s3/[bucket]?list-type=2&prefix=&continuation-token=` | Policy-authorized listing as **JSON** (`ListObjectsResult`, not AWS XML) |
| GET | `/s3-website/[bucket]/[...path]` | Public index/error documents (404), when website hosting is enabled |
| POST / GET | `/api/rds/exports` | Start snapshot export / list regional tasks and settle due transitions |

All `/api/s3` and `/api/rds/exports` requests require a session. Explicit
`versionId=null` selects the null version; omit it to select latest. The API
shapes are documented in `lib/s3-types.ts`.

Under `next start`, downloads stream with chunked transfer because Next 16.4
strips `Content-Length`; `x-rivan-object-size` preserves the full object size.

Bucket policy subset: Version `2012-10-17`; Allow/Deny; Principal `*` or
`{"AWS":"*"}` or AWS root account ARNs (`arn:rivan:iam::123456789012:root`,
including arrays); actions `s3:GetObject`, `s3:PutObject`, `s3:ListBucket`,
`s3:DeleteObject`, `s3:*` (string/array); resources naming this bucket
(`arn:rivan:s3:::bucket`) or its object/prefix, with an optional trailing `*`
(string/array). Conditions support only `IpAddress`/`NotIpAddress` with
`aws:SourceIp` IPv4/IPv6 CIDRs (string/array). Unsupported fields are rejected
with the statement index and field. Maximum 20 KB; explicit Deny wins. The
signed-in owner is always allowed through the console API.

An Allow with wildcard Principal is public unless every condition uses only
`IpAddress` with fixed CIDRs at least as narrow as IPv4 `/8` or IPv6 `/32`.
`NotIpAddress` and broader ranges such as `0.0.0.0/0` or `::/0` are public.
`blockPublicPolicy` prevents saving public policies; `restrictPublicBuckets`
ignores wildcard grants at request time. ACLs are unsupported; ownership is
bucket-enforced. Presigns use an HMAC key derived from `SESSION_SECRET` and bind
method, bucket, key, version and expiry. Lifecycle (up to 50 rules) settles on
S3 access: expiration, Standard-IA transition and noncurrent expiration.
Versioned expiration creates a delete marker.

Website requests for a missing key redirect with HTTP 302 to its trailing-slash
path when a readable directory index exists. Object links and presigns preserve
literal `.` and `..` key segments: `%2E` escapes receive an extra transport encoding
layer (`%252E`) with `keyEncoding=uri`, because URL parsers normalize `%2E` too.
Next decodes once and the S3 handler removes the explicit extra layer before
policy checks and signature verification. Literal percent-encoded text remains
distinct from dot segments.

VPC S3 flow logs write one **lab-generated** sample at creation, derived from
instance IPs and security-group ports; they do not capture ongoing packets.
Real RDS exports stream the agent's logical SQL gzip dump plus `export_info.json`.
Simulated snapshots write `schema_summary.json` and `export_info.json` explicitly
stating no SQL rows exist. Tasks progress STARTING → IN_PROGRESS → COMPLETE/FAILED
on access. Real exports still streaming without a prepared dump after 15 minutes
(the 10-minute agent timeout plus a margin) fail with an interrupted-export
message. Failed exports retain successfully written objects for inspection and
normal deletion.

---

## Data model

SQLite tables (created automatically in `lib/db.ts`):

| Table | Holds |
|-------|-------|
| `accounts` | account UUID, 12-digit account ID, name, email, password hash, region |
| `signup_sessions` | in-progress sign-ups (step, CAPTCHA, hashed code, attempts); expire after 30 min |
| `service_visits` | last visit per service, for **Recently visited** |
| `resources` | metered resources (service, type, region, hourly rate, start/stop times) |
| `usage_records` | closed-out monthly costs per service |
| `notifications` | account events shown under the bell |
| `vpc_resources` | account/region-scoped VPC networking resources and JSON details |
| `ec2_resources` | account/region-scoped instances, public key pair metadata and volumes; state, VPC association and JSON details |
| `s3_buckets` | Global name, account, region and JSON bucket settings |
| `s3_objects` | Every version/marker, ETag, class, metadata/tags and random file ID |
| `s3_metric_events` | Storage state after each mutation, retained after permanent object deletion |
| `s3_export_tasks` | Account/region-scoped RDS export state, keys and result message |

S3 metrics sample the last recorded storage state at each UTC day's end (today
uses current state). Days before creation show zero. BucketSizeBytes counts all
stored versions; NumberOfObjects counts latest non-marker objects. Lifecycle
events take effect when lazily settled; no synthetic history is generated.

---

## Project structure

```
app/
  page.tsx                  Landing page
  signup/                   Sign-up wizard
  signin/                   Sign-in form
  console/                  Console layout, Console Home, service pages
  console/ec2/              EC2 dashboard, instances, launch wizard, keys, volumes and catalogs
  api/auth/*                Sign-up / sign-in API
  api/console/*             Console API
  api/ec2/*                 EC2 launch, instance actions, key pairs and volume API
  api/s3/*                  S3 buckets, objects, settings, copy and presign API
  api/rds/exports/           RDS snapshot export API
  s3/[bucket]/              Public / presigned bytes and JSON listings
  s3-website/[bucket]/       Sandboxed website documents
components/
  landing/                  Navbar, Hero, HowItWorks, Sections
  auth/                     AuthShell, SecurityVerification (CAPTCHA modal)
  console/                  Header, SearchBar, RegionPicker, AccountMenu, Notifications,
                            RivanShell, RecentlyVisited, CostAndUsage
  ec2/                      EC2 tables, launch form, dialogs and service navigation
lib/                        db, accounts, session, jwt, signup, mail, regions, services,
                            pricing, cost (+ tests), console-data, rate-limit
  ec2-*                     EC2 catalog, planning, store, shared settlement, SSH keys and tests
  s3-*                      Types, store, disk streaming, policy, presign, HTTP, settlement and tests
  rds-exports.ts            Real/simulated snapshot exports and lazy task settlement
proxy.ts                    Route guard for /console, /signin, /signup
shell-gateway/              RivanShell gateway + Ubuntu image (Dockerfiles, motd)
nginx/default.conf          Reverse proxy
deploy/VMWARE_SETUP.md      VM setup guide
docker-compose.yml          Full stack
```

---

## Security notes

- Passwords: bcrypt (cost 12). Verification codes: stored as HMAC hashes, 10-minute expiry, 5 attempts.
- Sessions: httpOnly, SameSite=Lax cookie with a signed JWT (8 h). `/console` is guarded in
  `proxy.ts` and checked again against the database on every page.
- Rate limits on sign-up and sign-in (per IP and per email).
- Anonymous S3 routes are rate-limited. Every object byte response (public,
  presigned, website and authenticated download) sends `X-Content-Type-Options:
  nosniff`, `Cross-Origin-Resource-Policy: same-site` and `Content-Security-Policy:
  sandbox allow-scripts allow-forms allow-popups allow-downloads`, without
  `allow-same-origin`. Uploaded HTML cannot run with console privileges. Console
  downloads default to attachment; `inline=1` is allowed for image/PDF/text types.
- Presigned URLs are bearer credentials usable without cookies across the LAN.
  Protect them until expiry. Rotating `SESSION_SECRET` invalidates existing URLs.
- Newly written S3 files and multipart parts use AES-256-CTR with independent keys
  and counters derived from `S3_MASTER_KEY` (or `SESSION_SECRET` when unset). Range
  reads seek the counter without decrypting the whole file. Back up the effective
  master secret with SQLite and object files: changing it makes existing encrypted
  files unreadable. SSE-KMS / DSSE-KMS record the managed `alias/aws/s3` selection;
  this lab uses the same local encryption implementation. Phase 5 plaintext files
  remain readable via an additive per-row flag. Quotas count versions and multipart
  parts; leave disk headroom for temporary files and multipart completion.
- EC2 key pair private keys are generated server-side, returned once with **Cache-Control: no-store**,
  and never stored. Only public keys, fingerprints and metadata are persisted; keep the download safe.
- RivanShell containers: non-root, all capabilities dropped, `no-new-privileges`, 256 MB RAM,
  0.5 CPU, 128 processes, isolated bridge network, stopped after 15 minutes idle.
- **Lab caveats:** the Mailpit inbox (port 8025) is readable by anyone on the LAN, and the shell
  gateway mounts the Docker socket (root-equivalent on the VM). Keep `SESSION_SECRET` private.

---

## Roadmap

| Phase | Scope | Status |
|-------|-------|--------|
| 1 | Landing, sign-up, sign-in, Console Home, header, RivanShell, cost engine, VMware deploy | ✅ Done |
| 2 | **VPC**: CIDR, subnets, route tables, Internet/NAT gateways, security groups | ✅ Done |
| 3 | **EC2**: launch wizard, instance types, AMIs, key pairs, start/stop/terminate | ✅ Done |
| 4 | **RDS**: MySQL/MariaDB/PostgreSQL instances, snapshots, backups; CloudWatch for RDS | ✅ Done |
| 5 | **S3**: real disk storage, versions, policies, websites and integrations | ✅ Done |

Billable resources write `resources` rows, so cost, forecast and running-service notifications reflect
their meters. VPC and EC2 settings live in their own resource tables.


## S3 F4 Wave 1

The seven general purpose storage classes include lazy archive restores and
Intelligent-Tiering. Glacier restores finish after 1/5/15 minutes for
Expedited/Standard/Bulk; Deep Archive uses 12/30 minutes for Standard/Bulk.
`S3_RESTORE_SCALE` multiplies those delays. Temporary restored copies expire after
the requested number of days. Access settles restores, lifecycle, tiering,
replication, inventory and access-log delivery; no durable worker or timer is required.
Batch jobs settle when their account job list/detail is accessed.

Multipart stores encrypted parts, enforces 5 MiB minimum parts except the last,
and streams completion into one encrypted file. Raise `S3_MAX_OBJECT_MB` for
objects larger than the request limit; `S3_MAX_PART_MB` stays below nginx's limit.
Completion needs temporary disk space for both parts and the completed file.
Composite ETags use the MD5 of binary part MD5s followed by the part count.
CRC32/CRC32C/CRC64NVME/SHA1/SHA256 checksums are computed over plaintext while
streaming; supplied values are verified. Object Lock requires versioning and
cannot be disabled. Compliance retention and legal holds prevent permanent
removal; owners may explicitly bypass Governance retention. Metadata and encryption
edits use copy-in-place and create a new version.

Bucket policies, ACLs, account/bucket/access-point Block Public Access and explicit
denies share one authorization engine. Signed-in accounts use account root
principals. Access points require bucket and access-point permission; VPC-origin
points reject public/console traffic in the lab. Presigned URLs bind the issuing
principal and re-evaluate access on use. Lists stay owner-only while shared buckets
can be opened directly. Requester Pays requires an authenticated requester and
`x-amz-request-payer: requester` for another account; retrieval and requester-paid
transfer become S3 usage charges.

| Methods | Console API | Result |
|---|---|---|
| GET, PUT | `/api/s3/account-settings` | Account BPA and canonical identity |
| GET, POST | `/api/s3/access-points` | List/create access points |
| PATCH, DELETE | `/api/s3/access-points/[name]` | Policy/BPA update or deletion |
| GET, POST | `/api/s3/access-analyzer` | Public/shared findings and archive state |
| GET, POST | `/api/s3/batch-jobs` | List/create jobs |
| GET, PATCH | `/api/s3/batch-jobs/[id]` | Progress, confirmation, cancellation, priority |
| GET, POST, PUT, DELETE | `/api/s3/buckets/[bucket]/multipart` | Multipart lifecycle |
| GET | `/api/s3/buckets/[bucket]/events` | Notification/EventBridge history |
| GET | `/api/s3/buckets/[bucket]/request-metrics` | Per-filter minute aggregates, 24h retention |
| GET | `/api/s3/buckets/[bucket]/folder-size` | Recursive current object totals |

Existing bucket PATCH and object-op routes accept the Wave 1 shared contract.
`/s3/**` and `/s3-website/**` implement CORS and OPTIONS preflight. AWS-format server
access logs flush after a minute on the next settle. Notification destinations are
recorded in history; SNS/SQS/Lambda delivery starts when those services exist.
Inventory delivers gzipped CSV and `manifest.json`. Cross-account replication
requires destination policy permission for `s3:ReplicateObject`/`s3:ReplicateDelete`;
replicas never replicate again. Billing applies class minimum sizes and durations.

Migration uses guarded additive `encrypted` and `details` columns plus F4 tables.
Old JSON defaults to BucketOwnerEnforced and SSE-S3; legacy lifecycle rules convert
to v2 filters/actions on read. No bytes migrate in place.

### AWS CLI and S3 REST

The path-style endpoint is `http://<vm-ip>:9000`. nginx preserves the original Host
and request bytes and streams to the web process on internal port 9001. For local
`npm run dev`, use `http://localhost:9001` directly. The existing `/s3/**`
links and console APIs continue to work.

Create an access key under **Account menu → Security credentials**. Each root
account can have two active/inactive keys total. Download the secret when it is
created; list responses never include it. Deactivate or delete keys on that page.
Secrets are encrypted with AES-256-GCM using the configured S3/session master key;
back up that key together with the database and object bytes.

RivanShell includes AWS CLI v2 and defaults to `http://s3.rivan.internal:9000`
with path-style addressing. Run `aws configure` with your own access key, secret,
and bucket region. Credentials stay in that account's persistent shell home.
For an external workstation:

```bash
aws configure
aws configure set default.s3.addressing_style path
aws configure set default.s3.signature_version s3v4
export AWS_ENDPOINT_URL_S3=http://192.168.1.50:9000
aws s3 mb s3://example-bucket --region ap-southeast-1
aws s3 cp ./example.txt s3://example-bucket/example.txt
aws s3 ls s3://example-bucket/
aws s3 sync ./folder s3://example-bucket/folder/
aws s3 presign s3://example-bucket/example.txt --expires-in 300
aws s3api get-bucket-versioning --bucket example-bucket
```

Use `--endpoint-url http://<vm-ip>:9000` explicitly for `aws s3control`, or set
`AWS_ENDPOINT_URL_S3_CONTROL`. S3 Control SDKs prefix the endpoint hostname with
the 12-digit account ID. Use a hostname (for example `rivan.console`) and resolve
both `rivan.console` and `<account-id>.rivan.console` to the VM's address in DNS
or the client's hosts file. RivanShell supplies both internal aliases automatically.
S3 Control serves account Public Access Block, access points and Batch Operations.
Policies accept both `arn:aws:` and `arn:rivan:` resources.
SigV4 header/query authentication supports signed hashes, unsigned payloads, and
signed/unsigned aws-chunked uploads with checksum trailers. Bucket/object XML
configuration APIs use the same authorization, Object Lock and storage paths as
the console. See the [REST operation checklist](docs/workorders/F4.2-REST-CHECKLIST.md)
for tested operations and explicit compatibility limits.
