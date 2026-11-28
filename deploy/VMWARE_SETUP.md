# Running Rivan Console on a VMware VM

The goal: one Ubuntu Server VM with its own IP on your LAN, so any browser on the network can open
`http://<vm-ip>` and use Rivan Console.

S3 object bytes persist at `/data/s3` beside SQLite on the `rivan-data` volume.
Back up that directory and the SQLite database together; RDS snapshot SQL dumps
also live on the separate `rds-agent-data` volume. Defaults are 100 MiB per object
and 1024 MiB per account, including noncurrent versions (`S3_MAX_OBJECT_MB` and
`S3_ACCOUNT_QUOTA_MB`). Size the VM disk for all accounts plus temporary uploads.
Multipart supports total objects above nginx's `110m` body limit. Single PUTs and
parts use `S3_MAX_PART_MB` (default/cap 100 MiB). S3 routes bypass Next Proxy and
nginx buffering. Newly written files and parts use AES-256-CTR with keys derived
from `S3_MASTER_KEY`, falling back to `SESSION_SECRET`. Add a separate random
`S3_MASTER_KEY` to `.env` before writing data if session secret rotation is needed;
retain the effective key with backups. Phase 5 plaintext stays readable.
`S3_RESTORE_SCALE=1` uses lab delays of 1/5/15 minutes for Glacier and 12/30 minutes
for Deep Archive; lower positive values shorten demonstrations. Wave 1 adds no ports.

```
Your PC / any LAN device ──http://192.168.1.50──▶ Nginx :80 ─┬─▶ web (Next.js :3000) ─▶ SQLite volume
                                                             ├─▶ /shell/ ─▶ shell-gateway :4000 ─▶ rivanshell-<id> containers
                                                             └─▶ (web) ─▶ rds-agent :4100 ─▶ rivandb-<id> MySQL/MariaDB/PostgreSQL
                          ──<vm-ip>:20000-20999──▶ public RDS databases
                          ──http://192.168.1.50:8025──▶ Mailpit (verification emails)
```

Already have the exported OVA? To run it on another PC on the LAN, see
[OVA_SHARING.md](OVA_SHARING.md) instead of steps 1 to 5.

## 1. Create the VM

1. Download **Ubuntu Server 24.04 LTS** ISO.
2. VMware Workstation / Player: **Create a New Virtual Machine** → use the ISO.
   - 2 vCPU, **4 GB RAM**, 30 GB disk
3. **VM Settings → Network Adapter → Bridged** (tick *Replicate physical network connection state*).
   Bridged mode puts the VM directly on your LAN, so it gets its own IP like any other device.
   (NAT would hide it behind your PC; Host-only would make it reachable only from your PC.)
4. Install Ubuntu. Tick **Install OpenSSH server** so you can SSH in from your PC.

## 2. Give it a static IP

Find the interface name and your current network:

```bash
ip -br addr          # e.g. ens33  UP  192.168.1.37/24
ip route | grep default   # e.g. default via 192.168.1.1
```

Edit netplan (the file name may differ; use the one in `/etc/netplan/`):

```bash
sudo nano /etc/netplan/50-cloud-init.yaml
```

```yaml
network:
  version: 2
  ethernets:
    ens33:                      # your interface name
      dhcp4: false
      addresses: [192.168.1.50/24]   # pick a free IP outside your router's DHCP range
      routes:
        - to: default
          via: 192.168.1.1           # your router
      nameservers:
        addresses: [1.1.1.1, 8.8.8.8]
```

```bash
sudo chmod 600 /etc/netplan/*.yaml
sudo netplan try      # press Enter to keep it if SSH still works
ip -br addr           # should now show 192.168.1.50/24
```

If cloud-init keeps overwriting the file, disable its network config:
`echo 'network: {config: disabled}' | sudo tee /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg`

## 3. Install Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker compose version
```

## 4. Get Rivan Console and configure it

```bash
git clone https://github.com/<your-user>/Rivan-Management-Console.git
cd Rivan-Management-Console
cp .env.example .env
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
```

Leave `MAIL_INBOX_URL` and `SHELL_WS_URL` empty. The app works them out from the address you browse to.

## 5. Start it

```bash
docker compose up -d --build
docker compose ps          # nginx, web, shell-gateway, rds-agent, mailpit should be "running"
```

The first build takes a few minutes (it also builds the `rivan/shell:ubuntu` image for RivanShell).

Optional but recommended: download the database images now. Otherwise the first database of each
engine waits for the download and may time out before it becomes healthy.

```bash
docker pull mysql:8.4 && docker pull mariadb:11.4 && docker pull postgres:17
```

## 6. Open the firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 8025/tcp
sudo ufw allow 9000/tcp        # path-style S3 REST (AWS CLI / SDKs)
sudo ufw allow 20000:20999/tcp   # public RDS databases
sudo ufw enable
```

## 7. Use it

From any PC on the LAN:

- Console: **http://192.168.1.50**
- S3 REST: **http://192.168.1.50:9000** (path-style, AWS Signature V4)
- Verification emails: **http://192.168.1.50:8025** (Mailpit inbox; the sign-up page links to it)
- RDS: a **public** database is reached at `192.168.1.50:<port>` (the port is on its detail page).
  A **private** one is reached from RivanShell at `rivandb-<id>` with `mysql` or `psql`.

Optional friendly name: add `192.168.1.50  rivan.console` to `C:\Windows\System32\drivers\etc\hosts`
on your PCs, then browse to `http://rivan.console`.

## Operations

Create access keys from **Account menu → Security credentials** (maximum two keys
per account; the secret is shown once). RivanShell includes AWS CLI v2, with
`AWS_ENDPOINT_URL_S3=http://s3.rivan.internal:9000` and path-style/SigV4 defaults.
Run `aws configure` as the shell user using your own key and region. External
clients use `--endpoint-url http://192.168.1.50:9000`; use this flag for
`aws s3control` as well. S3 Control clients prefix the endpoint hostname with
the account ID: for external use, map `rivan.console` and
`<12-digit-account-id>.rivan.console` to the VM IP and use
`--endpoint-url http://rivan.console:9000`. RivanShell supplies both internal aliases.
No credentials are baked into the image.

Compose publishes nginx port 9000 and routes it to the web process's internal
`S3_REST_PORT=9001`. Keep 9001 internal. nginx preserves the Host port required
by SigV4 and streams each request, with a 110 MiB body limit; multipart uploads
can exceed that total size up to `S3_MAX_OBJECT_MB`. Long uploads have one-hour
proxy timeouts. Back up the effective `S3_MASTER_KEY`/`SESSION_SECRET` alongside
the volume: it encrypts both object bytes and recoverable access-key secrets.

| Task | Command |
|------|---------|
| Logs | `docker compose logs -f web` (or `shell-gateway`, `rds-agent`, `nginx`) |
| Update after `git pull` | `docker compose up -d --build` |
| Back up accounts | `docker run --rm -v rivan-management-console_rivan-data:/data -v $PWD:/b alpine cp /data/rivan.db /b/` |
| List RivanShell containers | `docker ps --filter label=rivan.role=shell` |
| List RDS database containers | `docker ps --filter name=rivandb-` |
| Stop everything | `docker compose down` (data volume is kept) |

## Security notes (lab use)

- **Mailpit's inbox is open to the whole LAN**, so anyone who can reach port 8025 can read
  verification codes. That's fine for a lab. Outside one, set a UI password (`MP_UI_AUTH_FILE`)
  or switch `SMTP_HOST` to a real mail server.
- **The shell gateway mounts the Docker socket**, which is root-equivalent on the VM. It only
  accepts 60-second tokens signed with `SESSION_SECRET` and only starts containers from the fixed
  `rivan/shell:ubuntu` image (non-root, no capabilities, 256 MB, 0.5 CPU, 128 processes).
  Keep `SESSION_SECRET` private.
- **The RDS agent also mounts the Docker socket.** It has no published port; only the web
  service reaches it, with 60-second tokens signed with `SESSION_SECRET`.
- The site is plain HTTP. If you add TLS later, set `COOKIE_SECURE=true` in `.env`.
