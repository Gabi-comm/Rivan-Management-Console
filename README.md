# Rivan Management Console

A self-hosted, cloud-style console for lab networks. Sign up, pick a region, and (in coming
phases) build VPCs, launch EC2 instances, run RDS databases and store objects in S3. It runs on a
VMware Ubuntu VM with its own IP.

## Phase 1 (this build)

- **Landing page** with an animated "How it works" walkthrough
- **Sign up**: email + account name → Security Verification (CAPTCHA) → Confirm it's you →
  6-digit email code → root password → a 12-digit account ID
- **Sign in** with sessions (signed JWT cookie, 8 h)
- **Console Home**
  - Header: service search (`Alt+S`), services menu, **RivanShell** (real Ubuntu bash per account),
    notifications (events + running services), region / Local Zone picker, account menu
    (account ID, name, email, sign out)
  - **Recently visited** services
  - **Cost and usage**: month-to-date cost, month-end forecast, 6-month stacked chart by service

## Stack

| Part | Tech |
|------|------|
| Web | Next.js 16 (App Router), React 19, Tailwind CSS 4, Motion, Recharts |
| Data | SQLite through Node's built-in `node:sqlite` (file on a Docker volume) |
| Auth | bcrypt + signed JWT cookie (`jose`), route guard in `proxy.ts` |
| Email | Nodemailer → Mailpit |
| RivanShell | xterm.js ↔ WebSocket ↔ `shell-gateway` (ws + dockerode) ↔ per-account Ubuntu container |

## Local development (Windows)

```powershell
npm install
npm run dev
```

Open the URL `next dev` prints (http://localhost:3000, or the next free port).
Without Mailpit running, verification codes are printed in the dev server terminal:
`[rivan-mail] ... Code for you@example.com: 123456`. RivanShell needs Docker, so it only works on
the VM.

Local test account (exists only in your local `data/rivan.db`, which git ignores):
`tester@rivan.test` / `RivanLab2026!`

```powershell
npm test        # cost engine unit tests
npm run lint
npm run build
```

## Deploy to the VMware VM

See [deploy/VMWARE_SETUP.md](deploy/VMWARE_SETUP.md): a bridged NIC, a static IP, Docker, then
`docker compose up -d --build`.

## How cost is calculated

`lib/cost.ts` (pure, unit-tested):

- **Month-to-date** = Σ hourly rate × hours each resource ran since the 1st of the month (UTC)
- **Forecast** = month-to-date + (hourly rate of resources still running) × hours left in the month

Hourly rates live in `lib/pricing.ts`. Later phases store the rate on each `resources` row when it
is created, so changing prices never rewrites past bills.

## Project map

```
app/                 pages + API routes (api/auth/*, api/console/*)
components/landing   landing page sections
components/auth      sign-up/sign-in UI, Security Verification modal
components/console   header widgets, Console Home widgets, RivanShell drawer
lib/                 db, sessions, signup flow, regions, services, pricing, cost engine
shell-gateway/       RivanShell WebSocket gateway + Ubuntu image
deploy/              VMware guide
```
