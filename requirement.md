# Rivan Console: Requirements

Requirements for **Rivan Management Console** (Rivan Console), a self-hosted cloud platform for lab
networks where users manage VPC, EC2, RDS and S3 resources from a browser.

Status legend: ✅ done (Phases 1–5) · 🔜 planned (later phase)

---

## 1. Purpose and scope

| Item | Description |
|------|-------------|
| Goal | Give students and lab users an AWS-style console to practise cloud networking and services on their own infrastructure |
| Users | Lab students, instructors, network/cloud engineers |
| Deployment | One Ubuntu Server VM on VMware with its own static IP, reachable from any browser on the LAN |
| In scope (Phases 1–5) | Landing page, account creation with email verification, sign-in, Console Home, header tools, RivanShell, cost and usage, VPC networking, simulated EC2 resources, real RDS databases and CloudWatch for RDS, S3 with real disk storage |
| Out of scope | Real EC2 virtual machines, billing payments, multi-user IAM |

---

## 2. System requirements

### 2.1 Host machine (runs VMware)

| Requirement | Minimum | Recommended |
|-------------|---------|-------------|
| Hypervisor | VMware Workstation Player 17 / Workstation Pro 17 / ESXi 7 | Workstation Pro 17+ or ESXi 8 |
| CPU | 4 cores with VT-x/AMD-V enabled | 6+ cores |
| RAM | 8 GB | 16 GB |
| Free disk | 40 GB | 80 GB SSD |
| Network | Wired or Wi-Fi LAN that allows **bridged** networking | Wired Ethernet |

### 2.2 Rivan VM

| Requirement | Value |
|-------------|-------|
| OS | Ubuntu Server **24.04 LTS** (64-bit) |
| vCPU | 2 (minimum); **4 for EKS** |
| RAM | 4 GB (minimum), +256 MB per active RivanShell user; **8 GB for EKS** (each Kubernetes node is a container of up to 1 GB) |
| Disk | 30 GB |
| Network adapter | **Bridged** (Replicate physical network connection state) |
| IP | **Static IPv4** set with netplan, outside the router's DHCP range |
| Open ports | 22 (SSH), **80** (console), **9000** (S3 REST), **8025** (Mailpit inbox), **20000–20999** (public RDS databases), **21000–21099** (public EKS API endpoints) |
| Software | Docker Engine 24+ with the Compose plugin, Git, OpenSSL; **Sysbox** for EKS (see INSTALL.md) |

### 2.3 Docker services

| Service | Image | Port | Purpose |
|---------|-------|------|---------|
| `nginx` | nginx:1.27-alpine | 80 (public) | Reverse proxy, WebSocket upgrade |
| `web` | built from `Dockerfile` (node:24-slim) | 3000 (internal) | Next.js app + SQLite |
| `shell-gateway` | built from `shell-gateway/Dockerfile` | 4000 (internal) | RivanShell WebSocket ↔ Docker |
| `shell-image` | `rivan/shell:ubuntu` (Ubuntu 24.04) | none | Image for per-account shells (build only) |
| `rds-agent` | built from `rds-agent/Dockerfile` | 4100 (internal) | Runs each DB instance as a MySQL/MariaDB/PostgreSQL container |
| `mailpit` | axllent/mailpit:v1.27 | 8025 (public), 1025 (internal) | Verification email inbox |

### 2.4 Development machine

| Requirement | Value |
|-------------|-------|
| Node.js | **24 or newer** (needed for built-in `node:sqlite`) |
| npm | 11+ |
| OS | Windows 10/11, macOS or Linux |
| Optional | Docker Desktop (to run Mailpit and RivanShell locally) |

### 2.5 Client (end user)

| Requirement | Value |
|-------------|-------|
| Browser | Latest Chrome, Edge, Firefox or Safari (JavaScript + WebSocket) |
| Network | Same LAN as the Rivan VM (or routed to it) |
| Screen | 360 px wide and up (responsive) |

### 2.6 npm packages

| Package | Use |
|---------|-----|
| `next`, `react`, `react-dom` | App framework |
| `tailwindcss` | Styling |
| `motion` | Animations |
| `recharts` | Cost chart |
| `lucide-react` | Icons |
| `jose` | JWT sessions and shell tokens |
| `bcryptjs` | Password hashing |
| `nodemailer` | Sending verification email |
| `svg-captcha` | Security Verification images |
| `@xterm/xterm`, `@xterm/addon-fit` | RivanShell terminal |
| `ws`, `dockerode` (gateway) | WebSocket server, Docker API |
| `vitest` (dev) | Unit tests |

---

## 3. Functional requirements

### 3.1 Landing page

| ID | Requirement | Status |
|----|-------------|--------|
| FR-L1 | Page titled **"Rivan Management Console"** with the Rivan logo | ✅ |
| FR-L2 | Header shows **"Sign in to console"** and **"Create account"** | ✅ |
| FR-L3 | Animated **How it works** walkthrough of 7 steps (account → region → VPC → EC2 → RDS → S3 → cost) with a topology diagram that builds step by step; play/pause and click-to-jump | ✅ |
| FR-L4 | Service cards for VPC, EC2, RDS, S3 | ✅ |
| FR-L5 | Animated RivanShell demo in the hero | ✅ |

### 3.2 Create account ("Sign up for Rivan")

| ID | Requirement | Status |
|----|-------------|--------|
| FR-S1 | Ask for **root user email address** and **Rivan account name**, then a **Verify email address** button | ✅ |
| FR-S2 | Reject invalid emails, invalid account names (3–50 chars) and emails that already have an account | ✅ |
| FR-S3 | Show a **Security Verification** modal: distorted character image, **audio** button, **refresh** button, input "Type the characters as shown above", **Reset** and **Submit** | ✅ |
| FR-S4 | A wrong CAPTCHA answer shows an error and loads a new image | ✅ |
| FR-S5 | After the CAPTCHA, show **Confirm it's you** with the email and a **Send verification code** button | ✅ |
| FR-S6 | Email a **6-digit verification code** (expires in 10 minutes) | ✅ |
| FR-S7 | **Verification code** screen: 6 input boxes, paste support, max 5 wrong attempts, **resend** after 60 seconds, link to the mail inbox | ✅ |
| FR-S8 | Set a **root user password** (8+ chars, upper + lower case, number) with a strength meter and confirmation | ✅ |
| FR-S9 | Create the account with a unique **12-digit account ID**, then return to **Sign in** with a success message | ✅ |
| FR-S10 | Refreshing the page resumes the wizard at the current step; abandoned sign-ups expire after 30 minutes | ✅ |

### 3.3 Sign in

| ID | Requirement | Status |
|----|-------------|--------|
| FR-A1 | Sign in with email + password | ✅ |
| FR-A2 | Generic error for wrong email or password (no hint which one was wrong) | ✅ |
| FR-A3 | Rate limit: 10 attempts per email and 30 per IP per 15 minutes | ✅ |
| FR-A4 | Session lasts 8 hours; signed-in users visiting `/signin` or `/signup` go to the console | ✅ |
| FR-A5 | Signed-out users visiting `/console` go to sign-in, then back to the page they wanted | ✅ |

### 3.4 Console header

| ID | Requirement | Status |
|----|-------------|--------|
| FR-H1 | **Search bar** for services, opened with `Alt+S`, with keyboard navigation | ✅ |
| FR-H2 | **All services** menu (grid icon) | ✅ |
| FR-H3 | **RivanShell** button opens a bottom drawer with a real **Ubuntu bash** terminal | ✅ |
| FR-H4 | **Notifications** bell: unread badge, account events, and a list of **running services** | ✅ |
| FR-H5 | **Region picker** with **Regions** and **Local Zones** tabs, grouped by geography; the choice is saved per account | ✅ |
| FR-H6 | **Account menu** shows account name + account ID; dropdown shows **account ID** (copy), **account name**, email, **Sign out** | ✅ |
| FR-H7 | **Help** menu (getting-started links, shortcuts, inbox) and **Settings** menu (Region, account, mark notifications read, billing, sign out) | ✅ |
| FR-H8 | **Billing and Cost Management**: month-to-date, forecast, last month, cost by month and by service, every billable resource with its rate | ✅ |

### 3.5 Console Home

| ID | Requirement | Status |
|----|-------------|--------|
| FR-C1 | **Console Home** title with "Info" link | ✅ |
| FR-C2 | **Recently visited** widget lists services the user opened, newest first, with an **All services** button | ✅ |
| FR-C3 | **Cost and usage** widget shows **current month cost** and **forecasted month-end cost** | ✅ |
| FR-C4 | Stacked bar chart of the last 6 months by service (RDS, EC2-Compute, VPC, EC2-Other, S3, Others) | ✅ |
| FR-C5 | Actions menu with **Refresh** and **Go to Billing** | ✅ |
| FR-C6 | A new account shows $0.00 and "No usage yet" | ✅ |

### 3.6 Cost engine

| ID | Requirement | Status |
|----|-------------|--------|
| FR-$1 | Month-to-date = Σ hourly rate × hours each resource ran this month (UTC) | ✅ |
| FR-$2 | Forecast = month-to-date + hourly rate of running resources × hours left in the month | ✅ |
| FR-$3 | Resources crossing a month boundary are split between the months | ✅ |
| FR-$4 | Hourly prices are kept per resource type and region (`lib/pricing.ts`); a resource keeps the rate it was created with | ✅ |

### 3.7 RivanShell

| ID | Requirement | Status |
|----|-------------|--------|
| FR-R1 | Each account gets its own Ubuntu 24.04 container with common network tools (ip, ping, traceroute, dig, curl, nc) | ✅ |
| FR-R2 | Files in the home folder persist between sessions | ✅ |
| FR-R3 | Terminal resizes with the drawer; drawer can expand, reconnect and close | ✅ |
| FR-R4 | Up to 3 shell tabs per account; idle containers stop after 15 minutes | ✅ |
| FR-R5 | Clear error message when the gateway is unreachable | ✅ |

### 3.8 Services

| ID | Requirement | Status |
|----|-------------|--------|
| FR-V1 | **VPC**: create VPCs (CIDR), subnets, route tables, Internet Gateway, NAT Gateway, security groups | ✅ Phase 2 |
| FR-E1 | **EC2**: dashboard, instances with state actions/Connect/Actions, launch wizard (AMI, instance type, key pair, subnet, security group, root volume), key pairs, volumes, instance types and AMI catalog | ✅ Phase 3 |
| FR-D1 | **RDS**: create MySQL, MariaDB and PostgreSQL instances in a VPC subnet group; endpoint and port; start/stop/reboot/modify/delete; snapshots, automated backups, parameter groups, event subscriptions | ✅ Phase 4 |
| FR-K1 | **EKS** (F5 Wave 1): real k3s clusters usable with `kubectl`; node groups, add-ons, kubeconfig download, version upgrades, limits and billing ($0.10/hour per cluster, $0.60 for extended-support versions, nodes at EC2 prices) | 🚧 F5 Wave 1 |
| FR-W1 | **CloudWatch**: overview CPU charts and Database Insights for RDS, with alarm states; S3 storage charts | ✅ Phase 4 + 5 |
| FR-B1 | **S3**: buckets, streamed upload/download/delete objects with real disk storage | ✅ Phase 5 |
| FR-B2 | Global names, account/region scope, folders, prefixes and pagination | ✅ Phase 5 |
| FR-B3 | Enabled/suspended versioning, markers, restore and permanent version deletion | ✅ Phase 5 |
| FR-B4 | Block Public Access, validated policies, deny precedence and IP conditions | ✅ Phase 5 |
| FR-B5 | HMAC GET/PUT presigns (60 seconds–7 days), policy-public objects and sandboxed websites | ✅ Phase 5 |
| FR-B6 | Object copy, metadata, tags and three storage classes | ✅ Phase 5 |
| FR-B7 | Lazy lifecycle rules, quotas, meters and 14-day storage metrics | ✅ Phase 5 |
| FR-B8 | VPC lab flow logs and real/simulated RDS snapshot exports to S3 | ✅ Phase 5 |
| FR-B9 | Seven storage classes, lazy archive restores and Intelligent-Tiering | ✅ F4 |
| FR-B10 | AES-256-CTR at rest with range reads; streaming checksums and conditional requests | ✅ F4 |
| FR-B11 | System metadata, encryption edits, move and encrypted multipart uploads | ✅ F4 |
| FR-B12 | Object Ownership, canonical ACLs and account-level Block Public Access | ✅ F4 |
| FR-B13 | Extended policies, cross-account data access and access points with aliases | ✅ F4 |
| FR-B14 | Irreversible Object Lock, governance/compliance retention and legal hold | ✅ F4 |
| FR-B15 | CORS/preflight, website redirects/routing, Requester Pays and acceleration settings | ✅ F4 |
| FR-B16 | Lifecycle v2 migration, replication and scheduled CSV inventory | ✅ F4 |
| FR-B17 | Access logging, notification/EventBridge history and request metrics | ✅ F4 |
| FR-B18 | Batch Operations, completion reports and Access Analyzer findings | ✅ F4 |
| FR-B19 | Root access keys (maximum two), one-time secret display, AES-256-GCM secret storage and lifecycle/last-use management | Implemented F4.2 |
| FR-B20 | Path-style S3 REST on nginx :9000 → internal :9001, SigV4 header/query authentication and streaming payload/checksum modes | Implemented F4.2 |
| FR-B21 | S3 XML core, multipart and bucket/object configuration APIs; S3 Control account BPA and access points | Implemented; limits in docs/workorders/F4.2-REST-CHECKLIST.md |
| FR-B22 | AWS CLI v2 in RivanShell, account-local credentials, internal endpoint and path-style/SigV4 defaults | Implemented F4.2; Docker image execution requires Docker |
| FR-X1 | Resources are scoped to the selected region (the S3 bucket list spans regions while each bucket keeps its region); billable resources have meters for cost and running services | ✅ VPC + EC2 + RDS + S3 |
| FR-E2 | **EC2 Elastic IPs**: associate an Elastic IP with an instance (kept through stop/start, released on termination) and disassociate it | ✅ |
| FR-X2 | A VPC, subnet or security group can't be deleted while an EC2 instance, DB instance or RDS proxy uses it; DB snapshots outlive the VPC | ✅ |

EC2 instances are **simulated lab resources**. No real VM is started, so SSH/RDP to an instance
will not connect. The **Connect** dialog shows the real-world workflow for connection practice.

EC2 compute is billed per instance-hour while **pending** or **running**; Windows adds a per-vCPU
license fee. EBS is billed per GiB-month (converted to an hourly rate using 730 hours/month) for
every volume until deleted, including volumes on stopped instances and retained root volumes.
Public IPv4 is billed hourly while assigned and is released on stop or termination.

Key pair private keys are generated server-side, returned once with **Cache-Control: no-store**,
and never stored. Only public keys, fingerprints and metadata are persisted.

---

## 4. Non-functional requirements

S3 defaults to `dirname(DATABASE_PATH)/s3` (`/data/s3` on Docker's `rivan-data`
volume). Per-object maximum defaults to 100 MiB and per-account quota to 1024 MiB,
including all versions. Uploads stream to random temporary file IDs with MD5
ETags; keys never become filesystem paths. Nginx allows 110m and disables request
buffering; S3 bypasses Proxy's request cloning. All byte responses carry `nosniff`
and a sandbox CSP without `allow-same-origin`, including website error documents
and console downloads. Policy limits, JSON listings, storage encryption limitations
and export formats are documented in [README.md](README.md).

| ID | Category | Requirement |
|----|----------|-------------|
| NFR-1 | Security | Passwords hashed with bcrypt (cost 12); verification codes stored as HMAC hashes |
| NFR-2 | Security | Sessions in httpOnly, SameSite=Lax cookies; secure cookies when HTTPS is enabled |
| NFR-3 | Security | Shell containers: non-root, all capabilities dropped, no-new-privileges, 256 MB RAM, 0.5 CPU, 128 processes, isolated network |
| NFR-4 | Security | `SESSION_SECRET` is required in production and never committed |
| NFR-5 | Availability | All services restart automatically (`restart: unless-stopped`) after a VM reboot |
| NFR-6 | Data | Account data lives on the `rivan-data` Docker volume and survives container rebuilds |
| NFR-7 | Performance | Pages load in under 2 s on the LAN; the console supports at least 20 concurrent users on the minimum VM |
| NFR-8 | Usability | Responsive from 360 px wide; no horizontal scrolling; keyboard access for menus and search |
| NFR-9 | Accessibility | Labels on all inputs and icon buttons; audio alternative for the CAPTCHA; reduced-motion respected |
| NFR-10 | Maintainability | TypeScript strict mode; ESLint clean; unit tests for the cost engine, VPC planning and EC2 |
| NFR-11 | Portability | Whole stack starts with one command: `docker compose up -d --build` |

---

## 5. Acceptance checklist (Phase 1)

- [ ] VM has a static IP and `http://<vm-ip>` opens the landing page from another PC on the LAN
- [ ] Create account: email + name → CAPTCHA → Confirm it's you → code arrives in Mailpit (`:8025`) → code accepted → password set
- [ ] Sign in with the new account lands on **Console Home**
- [ ] Header: search finds EC2, region switches to a Local Zone and stays after reload, account menu shows the 12-digit ID
- [ ] Opening a service adds it to **Recently visited**
- [ ] **Cost and usage** shows $0.00 for a new account
- [ ] **RivanShell** opens a bash prompt; `whoami` prints `rivan`, `ping -c1 8.8.8.8` works
- [ ] `npm test`, `npm run lint` and `npm run build` pass

---

## 6. Acceptance checklist (Phase 3: EC2)

- [ ] **EC2 dashboard** shows regional counts and links to instances, key pairs, volumes and VPC networking
- [ ] Launch Linux and Windows instances with an AMI, instance type, key pair, VPC/subnet, security group and root volume; Windows requires at least 30 GiB
- [ ] Launch multiple instances with distinct usable private/public IPs, and reject invalid networking or exhausted subnets
- [ ] **Instances** supports filtering, details, tags, start/stop/reboot/terminate, instance type changes while stopped, security group changes and termination protection
- [ ] **Connect** presents the SSH/RDP workflow and clearly identifies the simulated lab limitation; no real VM or connection is expected
- [ ] Create RSA and ED25519 key pairs with a one-time private key download; import public keys, inspect fingerprints and delete key metadata
- [ ] **Volumes** shows root volume attachments; stopping preserves EBS billing, termination deletes or retains the volume as selected, and deleting an available volume stops its meter
- [ ] **Instance types** and **AMI catalog** show specifications, prices and image requirements for the launch choices
- [ ] Cost and running services reflect compute while pending/running, the Windows per-vCPU fee, EBS until deletion and public IPv4 while assigned
- [ ] VPC/security group deletion rejects active instance dependencies and succeeds after termination completes, even without opening an EC2 page; the VPC dashboard also settles due transitions
- [ ] Resources and key pairs stay scoped to their account and region, and private key material never appears in stored records
- [ ] `npx next typegen`, `npx tsc --noEmit`, `npx eslint`, `npx vitest run` and `git diff --check` pass; tests run once per source file

---

## 7. Acceptance checklist (Phase 5: S3)

- [ ] Create regional buckets; reject invalid/global duplicates and cross-account console access
- [ ] Upload via UI and `curl --data-binary`; download identical bytes with MD5 ETag, length, type, ranges and conditional GET
- [ ] Reject size/quota violations and remove partial files; quota includes noncurrent versions
- [ ] Browse folders/prefixes/pages; traversal-like keys remain data and never address host files
- [ ] Enable/suspend versioning, inspect markers, restore by deleting a marker and permanently delete versions
- [ ] Empty all versions/markers before bucket deletion; empty storage has no active S3 meters
- [ ] Reject invalid policies with precise errors; enforce deny precedence, IP conditions and BPA
- [ ] Fetch presigned GET and upload with presigned PUT across the LAN without cookies; reject tampering/expiry
- [ ] Serve policy-public website index/error documents with sandbox CSP and nosniff; downloads default to attachment
- [ ] Copy objects, edit tags/classes and lazily settle lifecycle rules with correct meter changes
- [ ] See 14-day history after permanent deletion, regional totals and storage-class totals
- [ ] Write VPC flow logs to an owned bucket; inspect labelled lab records derived from actual instance configuration
- [ ] Export RDS snapshots: real SQL gzip plus manifest, or honest simulated summary with no invented rows
- [ ] Rebuild containers and confirm SQLite/S3 persist on `rivan-data`
- [ ] `npx next typegen`, `npx tsc --noEmit`, `npx eslint`, `npx vitest run` and `git diff --check` pass
