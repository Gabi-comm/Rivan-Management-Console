# Installing Rivan Console

There are two ways to run Rivan Console:

| Option | Use it for | What you get |
|--------|------------|--------------|
| **[A. Local development](#a-local-development-windows-macos-linux)** | Working on the code on your own PC | Console at `http://localhost:3000`. Email codes print in the terminal. No RivanShell. |
| **[B. Lab server (VMware VM)](#b-lab-server-vmware-vm)** | Letting students use it from any PC on the LAN | Full stack with Docker: console, Mailpit inbox and RivanShell |

---

## Requirements

| | Local development | Lab server |
|---|---|---|
| OS | Windows 10/11, macOS or Linux | Ubuntu Server 24.04 LTS (VMware VM) |
| Node.js | **24 or newer** (needed for the built-in `node:sqlite`) | Not needed (runs inside Docker) |
| Git | Yes | Yes |
| Docker | Optional | **Docker Engine + Compose plugin** |
| Hardware | Any recent PC | 2 vCPU, 4 GB RAM, 30 GB disk |

Check your Node.js version:

```bash
node -v    # must print v24.x or newer
```

---

## A. Local development (Windows, macOS, Linux)

### 1. Get the code

```bash
git clone https://github.com/Gabi-comm/Rivan-Management-Console.git
cd Rivan-Management-Console
```

### 2. Install packages

```bash
npm install
```

### 3. Configure (optional)

The app runs with defaults. If you want your own settings, copy the example file:

```bash
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
```

For local work you only need to change `SESSION_SECRET` if you want sessions to survive restarts with a known key.
See [Configuration](#configuration) for every setting.

### 4. Start the dev server

```bash
npm run dev
```

Open the URL it prints, usually **http://localhost:3000**. If port 3000 is busy, Next.js picks the next free one (3001, 3002…).

The SQLite database is created on first run at `data/rivan.db`. It is git-ignored.

### 5. Create your first account

1. Click **Create account**.
2. Enter an email and a Rivan account name, then solve the CAPTCHA.
3. Click **Send code**. Without Mailpit, the code appears in the terminal running `npm run dev`:
   ```
   [rivan-mail] SMTP unavailable (...). Code for you@example.com: 123456
   ```
4. Enter the code, set a root password, then sign in.

**Optional: a real inbox locally.** If you have Docker, start only Mailpit and the codes arrive at http://localhost:8025:

```bash
docker run -d --name mailpit -p 8025:8025 -p 1025:1025 axllent/mailpit:v1.27
```

### 6. Run the checks

```bash
npm test          # unit tests
npm run lint      # ESLint
npm run build     # production build
```

> **RivanShell** needs the shell gateway and Docker, so locally the terminal drawer shows "can't reach the gateway". Everything else works.

---

## B. Lab server (VMware VM)

This gives Rivan Console its own IP on your LAN, for example `http://192.168.1.50`.
The full step-by-step guide with screenshots-level detail is in **[deploy/VMWARE_SETUP.md](deploy/VMWARE_SETUP.md)**. The short version:

### 1. Create the VM

- VMware Workstation/Player → **New Virtual Machine** → Ubuntu Server 24.04 ISO
- 2 vCPU, 4 GB RAM, 30 GB disk
- **Network Adapter → Bridged** (so the VM gets its own LAN IP)
- During install, tick **Install OpenSSH server**

### 2. Set a static IP

```bash
ip -br addr                 # find the interface, e.g. ens33
sudo nano /etc/netplan/50-cloud-init.yaml
```

```yaml
network:
  version: 2
  ethernets:
    ens33:
      dhcp4: false
      addresses: [192.168.1.50/24]
      routes:
        - to: default
          via: 192.168.1.1
      nameservers:
        addresses: [1.1.1.1, 8.8.8.8]
```

```bash
sudo chmod 600 /etc/netplan/*.yaml
sudo netplan try
```

Pick an IP outside your router's DHCP range, and use your own gateway address.

### 3. Install Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker compose version
```

### 4. Get the code and configure it

```bash
git clone https://github.com/Gabi-comm/Rivan-Management-Console.git
cd Rivan-Management-Console
cp .env.example .env
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
```

Leave `MAIL_INBOX_URL` and `SHELL_WS_URL` empty. The app works them out from the address students browse to.

### 5. Build and start

```bash
docker compose up -d --build
docker compose ps
```

The first build takes a few minutes. When it finishes, `nginx`, `web`, `shell-gateway` and `mailpit` should show as running.
`shell-image` exits right away. That is expected: it only builds the `rivan/shell:ubuntu` image.

### 6. Open the firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 8025/tcp
sudo ufw enable
```

### 7. Open it from any PC on the LAN

| What | URL |
|------|-----|
| Rivan Console | `http://192.168.1.50` |
| Verification emails (Mailpit) | `http://192.168.1.50:8025` |

Optional friendly name: on each Windows PC, add this line to `C:\Windows\System32\drivers\etc\hosts`, then browse to `http://rivan.console`:

```
192.168.1.50  rivan.console
```

---

## Configuration

All settings live in `.env`. Copy them from [.env.example](.env.example).

| Variable | Default | Purpose |
|----------|---------|---------|
| `SESSION_SECRET` | *(required on the server)* | Signs session cookies and RivanShell tokens. Use 32+ random characters (`openssl rand -hex 32`). |
| `DATABASE_PATH` | `./data/rivan.db` | SQLite file. Docker sets it to `/data/rivan.db` on the `rivan-data` volume. |
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `1025` | Mail server. Docker sets them to `mailpit` / `1025`. |
| `MAIL_FROM` | `Rivan Console <no-reply@rivan.local>` | Sender of verification emails. |
| `MAIL_INBOX_URL` | *(empty)* | Inbox link on the sign-up page. Empty means `http://<same host>:8025`. |
| `SHELL_WS_URL` | *(empty)* | RivanShell WebSocket URL. Empty means the same host, path `/shell/`. |
| `COOKIE_SECURE` | `false` | Set to `true` once the site is served over HTTPS. |

---

## Updating

**Local:**

```bash
git pull
npm install
npm run dev
```

**Lab server:**

```bash
cd Rivan-Management-Console
git pull
docker compose up -d --build
```

Accounts and resources are kept: they live in the `rivan-data` Docker volume.

---

## Backup and restore (lab server)

Back up the database to the current folder:

```bash
docker run --rm -v rivan-management-console_rivan-data:/data -v "$PWD":/b alpine cp /data/rivan.db /b/
```

Restore it (stop the app first):

```bash
docker compose stop web
docker run --rm -v rivan-management-console_rivan-data:/data -v "$PWD":/b alpine cp /b/rivan.db /data/
docker compose start web
```

---

## Uninstall

**Local:** delete the project folder. The database is inside it at `data/rivan.db`.

**Lab server:**

```bash
docker compose down              # stop, keep data
docker compose down -v           # stop and DELETE all accounts and resources
docker ps -aq --filter label=rivan.role=shell | xargs -r docker rm -f   # remove RivanShell containers
```

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `No such built-in module: node:sqlite` | Your Node.js is too old. Install Node 24 or newer. |
| `Port 3000 is in use` | Normal: Next.js uses the next free port. Open the URL it prints. |
| No verification email | Locally, look in the `npm run dev` terminal for the code. On the server, open `http://<vm-ip>:8025` and check `docker compose logs mailpit`. |
| Page error after pulling new code in dev | Stop the dev server, delete the `.next` folder, run `npm run dev` again. |
| "no such table" error | Restart the app. The database schema is applied on startup. |
| RivanShell says it can't reach the gateway | Expected locally. On the server, run `docker compose logs shell-gateway` and make sure `shell-image` built (`docker images rivan/shell`). |
| Other PCs can't open the console | Check the VM uses a **Bridged** adapter, the static IP is correct (`ip -br addr`), and `sudo ufw status` allows port 80. |
| Signed out after every restart | `SESSION_SECRET` is missing or changes. Set a fixed value in `.env`. |

Logs on the server:

```bash
docker compose logs -f web            # app
docker compose logs -f shell-gateway  # RivanShell
docker compose logs -f nginx          # web server
```

---

## Security notes

- This setup is meant for a lab network. It serves plain HTTP.
- Anyone who can reach port **8025** can read verification emails in Mailpit. Restrict it or set a Mailpit UI password (`MP_UI_AUTH_FILE`) outside a lab.
- The shell gateway mounts the Docker socket, which is root-level access on the VM. Keep `SESSION_SECRET` private and only expose port 80 and 8025.
