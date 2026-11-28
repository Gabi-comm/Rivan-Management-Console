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
| **Resource lists** | Subnets, route tables, internet gateways, NAT gateways, Elastic IPs, endpoints, network ACLs, security groups, DHCP option sets |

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

### Coming next

RDS → S3 dashboards (see [Roadmap](#roadmap)).

---

## Architecture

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
   sudo ufw allow 80/tcp && sudo ufw allow 8025/tcp
   ```
5. Browse to **http://192.168.1.50** (console) and **http://192.168.1.50:8025** (mail inbox).

---

## Configuration

Set in `.env` (copy from [.env.example](.env.example)):

| Variable | Default | Purpose |
|----------|---------|---------|
| `SESSION_SECRET` | *(required in production)* | Signs session cookies and RivanShell tokens. 32+ random characters. |
| `DATABASE_PATH` | `./data/rivan.db` | SQLite file. In Docker: `/data/rivan.db` on the `rivan-data` volume. |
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
components/
  landing/                  Navbar, Hero, HowItWorks, Sections
  auth/                     AuthShell, SecurityVerification (CAPTCHA modal)
  console/                  Header, SearchBar, RegionPicker, AccountMenu, Notifications,
                            RivanShell, RecentlyVisited, CostAndUsage
  ec2/                      EC2 tables, launch form, dialogs and service navigation
lib/                        db, accounts, session, jwt, signup, mail, regions, services,
                            pricing, cost (+ tests), console-data, rate-limit
  ec2-*                     EC2 catalog, planning, store, shared settlement, SSH keys and tests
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
| 5 | **S3**: buckets and objects with real storage (MinIO) | Planned |

Billable resources write `resources` rows, so cost, forecast and running-service notifications reflect
their meters. VPC and EC2 settings live in their own resource tables.
