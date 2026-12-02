# Installing Rivan Console

There are two ways to run Rivan Console:

| Option | Use it for | What you get |
|--------|------------|--------------|
| **[A. Local development](#a-local-development-windows-macos-linux)** | Working on the code on your own PC | Console at `http://localhost:3000` and S3 REST on port 9001. Email codes print in the terminal. RDS is simulated. No RivanShell. |
| **[B. Lab server (VMware VM)](#b-lab-server-vmware-vm)** | Letting students use it from any PC on the LAN | Full stack in Docker: console, S3 REST on port 9000, real RDS databases, RivanShell and a Mailpit inbox |

Already have the exported Rivan OVA? See [deploy/OVA_SHARING.md](deploy/OVA_SHARING.md) instead of building a VM.

---

## Requirements

| | Local development | Lab server |
|---|---|---|
| OS | Windows 10/11, macOS or Linux | Ubuntu Server 24.04 LTS (VMware VM) |
| Node.js | **24 or newer** (needed for the built-in `node:sqlite`) | Not needed (runs inside Docker) |
| Git | Yes | Yes |
| Docker | Optional | **Docker Engine + Compose plugin** |
| Hardware | Any recent PC | 2 vCPU, **4 GB RAM**, 30 GB+ disk (S3 objects and databases live on the VM disk). For **EKS**: **4 vCPU, 8 GB RAM** |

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

Run this again after every `git pull`; new features often add packages.

### 3. Configure (optional)

The app runs with defaults. To change settings, copy the example file:

```bash
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
```

Useful local settings:

| Setting | Why you'd change it |
|---------|---------------------|
| `SESSION_SECRET` | Keep sessions and S3 encryption keys stable across restarts. |
| `S3_REST_PORT=0` | Turn off the raw S3 listener if port 9001 is taken. |

See [Configuration](#configuration) for every setting.

### 4. Start the dev server

```bash
npm run dev
```

Open the URL it prints, usually **http://localhost:3000**. If port 3000 is busy, Next.js picks the next free one (3001, 3002…).

On first run the app creates:

- `data/rivan.db`: the SQLite database (accounts and all resources)
- `data/s3/`: stored S3 object bytes (encrypted)

Both are git-ignored. Stop the server with **Ctrl+C**.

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

### 6. What works locally

| Feature | Local behavior |
|---------|----------------|
| VPC, EC2, CloudWatch, Billing | Fully works |
| S3 (console) | Fully works; objects are stored in `data/s3/` |
| S3 REST (AWS CLI / SDKs) | Works on `http://localhost:9001` with access keys from **Security credentials** |
| RDS | **Simulated**: create, stop, start, snapshot and delete all work, but no real database starts |
| EKS | **Simulated**: clusters and node groups are recorded and billed, but no Kubernetes containers start |
| RivanShell | Not available (needs Docker and the shell gateway). The drawer says it can't reach the gateway. |

### 7. Run the checks

```bash
npm test          # unit tests
npm run lint      # ESLint
npm run build     # production build
```

---

## B. Lab server (VMware VM)

This gives Rivan Console its own IP on your LAN, for example `http://192.168.1.50`.
The step-by-step guide is **[deploy/VMWARE_SETUP.md](deploy/VMWARE_SETUP.md)**. The short version:

```
Any LAN browser ──http://<vm-ip>────────▶ nginx :80   ─┬─▶ web (Next.js) ─▶ SQLite + S3 bytes (rivan-data volume)
                                                        ├─▶ /shell/ ─▶ shell-gateway ─▶ rivanshell-<id> containers
                                                        └─▶ (web) ─▶ rds-agent ─▶ rivandb-<id> MySQL / MariaDB / PostgreSQL
AWS CLI / SDKs ──http://<vm-ip>:9000────▶ nginx :9000 ──▶ web S3 REST (:9001, internal)
DB clients ─────<vm-ip>:20000-20999─────▶ public RDS databases
Email inbox ────http://<vm-ip>:8025─────▶ Mailpit
```

### 1. Create the VM

- VMware Workstation/Player → **New Virtual Machine** → Ubuntu Server 24.04 ISO
- 2 vCPU, 4 GB RAM, 30 GB+ disk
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

### 3b. Install Sysbox (needed for EKS)

Rivan EKS runs every Kubernetes node as a container, and those containers must run containers of their own. The **Sysbox** runtime makes that safe without `--privileged`. Skip this section if you don't need EKS; the console then shows "EKS unavailable: install Sysbox".

```bash
# Find the newest .deb for Ubuntu 24.04 on https://github.com/nestybox/sysbox/releases
# (the file is named sysbox-ce_<version>.linux_amd64.deb) and put its URL here:
SYSBOX_DEB_URL=https://github.com/nestybox/sysbox/releases/download/<version>/sysbox-ce_<version>.linux_amd64.deb
sudo apt-get update && sudo apt-get install -y jq wget
wget -O /tmp/sysbox.deb "$SYSBOX_DEB_URL"
sudo apt-get install -y /tmp/sysbox.deb   # the installer restarts Docker; stop other containers first if it asks
docker info | grep -i runtimes            # must list sysbox-runc
```

If `docker info` doesn't list `sysbox-runc`, restart Docker once more and check `systemctl status sysbox`. Then run `docker compose up -d` again; the agent re-checks the runtime every 30 seconds.

**Trusted single-user labs only:** if you can't install Sysbox, set `EKS_ALLOW_PRIVILEGED=1` in `.env`. The k3s containers then run `--privileged`, which gives them root-equivalent access to the VM. Don't do this on a shared lab server.

### 4. Get the code and configure it

```bash
git clone https://github.com/Gabi-comm/Rivan-Management-Console.git
cd Rivan-Management-Console
cp .env.example .env
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
sed -i "s/^S3_MASTER_KEY=.*/S3_MASTER_KEY=$(openssl rand -hex 32)/" .env
```

- `SESSION_SECRET` signs sessions, RivanShell tokens and RDS agent tokens.
- `S3_MASTER_KEY` encrypts S3 object bytes and access-key secrets. Setting your own means you can rotate `SESSION_SECRET` later without losing S3 data. **Set it before any data is written, and back it up.**
- Leave `MAIL_INBOX_URL` and `SHELL_WS_URL` empty. The app works them out from the address students browse to.
- Docker Compose already sets the database path, S3 data folder, S3 port, mail server and RDS agent address. You don't need to put those in `.env`.

### 5. Build and start

```bash
docker compose up -d --build
docker compose ps
```

The first build takes a few minutes. When it finishes, these should show as running: `nginx`, `web`, `shell-gateway`, `rds-agent`, `eks-agent`, `ec2-agent` and `mailpit`.
`shell-image` and the five `ec2-image-*` services exit right away. That is expected: they only build the `rivan/shell:ubuntu` image and the EC2 AMI images (`rivan/ec2:rivan-linux`, `ubuntu-24.04`, `ubuntu-22.04`, `debian-12`, `rhel-9`).
The EC2 images install the AWS CLI, so their first build needs internet access and takes the longest. To rebuild only them:

```bash
docker compose build ec2-image-rivan-linux ec2-image-ubuntu-24 ec2-image-ubuntu-22 ec2-image-debian-12 ec2-image-rhel-9
docker images rivan/ec2
```

Recommended: download the database images now. Otherwise the first database of each engine waits for the download and may time out.

```bash
docker pull mysql:8.4 && docker pull mariadb:11.4 && docker pull postgres:17
```

### 6. Open the firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp            # console
sudo ufw allow 8025/tcp          # Mailpit inbox
sudo ufw allow 9000/tcp          # S3 REST (AWS CLI / SDKs)
sudo ufw allow 20000:20999/tcp   # public RDS databases
sudo ufw allow 21000:21099/tcp   # public EKS API endpoints
sudo ufw allow 22000:23999/tcp   # public EC2 instances (SSH, HTTP and other SG ports)
sudo ufw enable
```

Keep port **9001** closed. It's the internal S3 listener behind nginx.

### 7. Open it from any PC on the LAN

| What | Address |
|------|---------|
| Rivan Console | `http://192.168.1.50` |
| Verification emails (Mailpit) | `http://192.168.1.50:8025` |
| S3 REST endpoint | `http://192.168.1.50:9000` (path-style, Signature V4) |
| Public RDS database | `192.168.1.50:<port>` (the port is on the database's detail page) |
| Private RDS database | From RivanShell: `rivandb-<id>` with `mysql` or `psql` |
| EKS cluster | Download the kubeconfig from the cluster's **Access** tab, or use `kubectl` in RivanShell |

Optional friendly name: on each Windows PC, add this line to `C:\Windows\System32\drivers\etc\hosts`, then browse to `http://rivan.console`:

```
192.168.1.50  rivan.console
```

### 8. Use the AWS CLI with Rivan S3

1. In the console, open **Account menu → Security credentials** and create an access key. The secret is shown only once. Each account can have two keys.
2. **Inside RivanShell**, the AWS CLI v2 is already installed and pointed at Rivan S3. Run `aws configure` with your key, then for example `aws s3 ls`.
3. **From another PC**, add the endpoint flag:
   ```bash
   aws s3 ls --endpoint-url http://192.168.1.50:9000
   ```
4. For `aws s3control` (access points, batch jobs, account settings), the CLI puts your account ID in front of the host name. Add both names to that PC's hosts file and use the name instead of the IP:
   ```
   192.168.1.50  rivan.console
   192.168.1.50  <12-digit-account-id>.rivan.console
   ```
   ```bash
   aws s3control list-access-points --account-id <12-digit-account-id> --endpoint-url http://rivan.console:9000
   ```

---

## Configuration

All settings live in `.env`. Copy them from [.env.example](.env.example).

**Core**

| Variable | Default | Purpose |
|----------|---------|---------|
| `SESSION_SECRET` | *(required on the server)* | Signs sessions, RivanShell tokens and RDS agent tokens. Use 32+ random characters (`openssl rand -hex 32`). |
| `DATABASE_PATH` | `./data/rivan.db` | SQLite file. Docker sets `/data/rivan.db` on the `rivan-data` volume. |
| `COOKIE_SECURE` | `false` | Set to `true` once the site is served over HTTPS. |

**Email**

| Variable | Default | Purpose |
|----------|---------|---------|
| `SMTP_HOST` / `SMTP_PORT` | `localhost` / `1025` | Mail server. Docker sets `mailpit` / `1025`. |
| `MAIL_FROM` | `Rivan Console <no-reply@rivan.local>` | Sender of verification emails. |
| `MAIL_INBOX_URL` | *(empty)* | Inbox link on the sign-up page. Empty means `http://<same host>:8025`. |

**S3**

| Variable | Default | Purpose |
|----------|---------|---------|
| `S3_DATA_DIR` | folder of `DATABASE_PATH` + `/s3` | Where object bytes are stored. Docker sets `/data/s3`. |
| `S3_REST_PORT` | `9001` | Internal S3 REST listener. `0` turns it off. On the VM, nginx publishes it as port 9000. |
| `S3_REST_HOST` | `0.0.0.0` | Address the S3 listener binds to. |
| `S3_MAX_OBJECT_MB` | `100` | Largest object size. |
| `S3_MAX_PART_MB` | `100` | Largest single upload or multipart part (capped at 100). |
| `S3_MASTER_KEY` | *(empty)* | Encryption key for object bytes and access-key secrets. Empty derives it from `SESSION_SECRET`. |
| `S3_RESTORE_SCALE` | `1` | Speeds up Glacier restores for demos (lower is faster; `1` means 1/5/15 min Glacier, 12/30 min Deep Archive). |
| `S3_ACCOUNT_QUOTA_MB` | `1024` | Storage per account, including old versions and unfinished uploads. |

**RivanShell and RDS**

| Variable | Default | Purpose |
|----------|---------|---------|
| `SHELL_WS_URL` | *(empty)* | RivanShell WebSocket URL. Empty means the same host, path `/shell/`. |
| `RDS_AGENT_URL` | *(empty)* | RDS agent address. Empty means RDS is simulated. Docker sets `http://rds-agent:4100`. |
| `RDS_PUBLIC_HOST` | *(empty)* | Host shown for public databases. Empty means the host in the browser's address bar. |

**EC2**

| Variable | Default | Purpose |
|----------|---------|---------|
| `EC2_AGENT_URL` | *(empty)* | EC2 agent address. Empty means EC2 is simulated. Docker sets `http://ec2-agent:4300`. |
| `EC2_PUBLIC_HOST` | *(empty)* | VM address shown in the SSH command on the Connect page (for example `192.168.1.50`). Empty falls back to `RDS_PUBLIC_HOST`, then a `<rivan-vm-ip>` placeholder. |
| `EC2_MAX_CPUS` | `1` | Hard CPU cap per instance container (smaller instance types get less). |
| `EC2_MAX_MB` | `1024` | Memory cap per instance container (smaller instance types get less). |
| `EC2_MAX_INSTANCES_TOTAL` | `30` | Instance containers across the whole lab server. |
| `EC2_NETWORK_POOL` | `100.64.0.0/16` | Address range for the per-VPC Docker networks (one /24 per VPC that has instances). |

**EKS**

| Variable | Default | Purpose |
|----------|---------|---------|
| `EKS_AGENT_URL` | *(empty)* | EKS agent address. Empty means EKS is simulated. Docker sets `http://eks-agent:4200`. |
| `EKS_ENABLED` | `1` | `0` turns EKS off (the console shows a banner). |
| `EKS_MAX_CLUSTERS_PER_ACCOUNT` | `1` | Clusters one account may own. |
| `EKS_MAX_NODES_PER_ACCOUNT` | `3` | Desired nodes one account may run. |
| `EKS_MAX_NODES_TOTAL` | `8` | Nodes across the whole lab server. |
| `EKS_NODE_MAX_MB` | `1024` | Memory cap per node container (smaller instance types get less). |
| `EKS_NODE_MAX_CPUS` | `2` | Hard CPU cap per node container (smaller instance types get less). |
| `EKS_PUBLIC_HOST` | *(empty)* | Host shown for public cluster endpoints. Empty means the host in the browser's address bar. |
| `EKS_ALLOW_PRIVILEGED` | `0` | `1` runs EKS containers `--privileged` when Sysbox is missing. Trusted single-user labs only. |

Docker-only settings for the shell gateway (`SHELL_IMAGE`, `SHELL_NETWORK`, `SHELL_IDLE_MINUTES`) the RDS agent (`DB_NETWORK`, `PUBLIC_PORTS`) the EKS agent (`EKS_NETWORK`, `EKS_PUBLIC_PORTS`) and the EC2 agent (`EC2_PUBLIC_PORTS`, `EC2_WEB_URL`) live in `docker-compose.yml`.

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

Accounts, S3 objects and databases are kept: they live in the `rivan-data` and `rds-agent-data` Docker volumes.

---

## Backup and restore (lab server)

What to back up, together:

| Item | Where |
|------|-------|
| Accounts and all resources | `rivan-data` volume: `rivan.db` |
| S3 object bytes | `rivan-data` volume: `s3/` |
| RDS snapshot dumps | `rds-agent-data` volume |
| Encryption key | Your `.env` (`S3_MASTER_KEY`, or `SESSION_SECRET` if that's empty). **Without it, S3 data can't be read.** |

Back up both volumes and `.env` into the current folder (the app is stopped briefly so the copy is consistent):

```bash
docker compose stop web rds-agent
docker run --rm -v rivan-management-console_rivan-data:/data -v "$PWD":/b alpine tar czf /b/rivan-data.tgz -C /data .
docker run --rm -v rivan-management-console_rds-agent-data:/data -v "$PWD":/b alpine tar czf /b/rds-agent-data.tgz -C /data .
cp .env rivan-env.backup
docker compose start web rds-agent
```

Restore (same project folder, same `.env`):

```bash
docker compose stop web rds-agent
docker run --rm -v rivan-management-console_rivan-data:/data -v "$PWD":/b alpine sh -c "rm -rf /data/* && tar xzf /b/rivan-data.tgz -C /data"
docker run --rm -v rivan-management-console_rds-agent-data:/data -v "$PWD":/b alpine sh -c "rm -rf /data/* && tar xzf /b/rds-agent-data.tgz -C /data"
docker compose start web rds-agent
```

Volume names start with the project folder name. If your folder isn't `Rivan-Management-Console`, check the names with `docker volume ls`.

---

## Uninstall

**Local:** delete the project folder. The database and S3 data are inside it in `data/`.

**Lab server:**

```bash
docker compose down              # stop, keep data
docker compose down -v           # stop and DELETE all accounts, S3 objects and database dumps
docker ps -aq --filter label=rivan.role=shell | xargs -r docker rm -f   # remove RivanShell containers
docker ps -aq --filter name=rivandb- | xargs -r docker rm -f            # remove RDS database containers
```

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `No such built-in module: node:sqlite` | Your Node.js is too old. Install Node 24 or newer. |
| `Port 3000 is in use` | Normal: Next.js uses the next free port. Open the URL it prints. |
| `EADDRINUSE` on port 9001 (local) | Another program uses 9001. Set `S3_REST_PORT=0` in `.env`, or pick another port. |
| No verification email | Locally, look in the `npm run dev` terminal for the code. On the server, open `http://<vm-ip>:8025` and check `docker compose logs mailpit`. |
| Page errors after pulling new code in dev | Stop the dev server, run `npm install`, delete the `.next` folder, run `npm run dev` again. |
| RivanShell says it can't reach the gateway | Expected locally. On the server, run `docker compose logs shell-gateway` and make sure the shell image built (`docker images rivan/shell`). |
| "The RDS agent isn't reachable" | On the server, run `docker compose ps rds-agent` and `docker compose logs rds-agent`. |
| First database stuck in "creating" or fails | The engine image was still downloading. Pull it ahead of time (step B5), then create the database again. |
| AWS CLI: `SignatureDoesNotMatch` | Check the key and secret, and that `--endpoint-url` uses exactly the address and port you're connecting to (`:9000` on the VM, `:9001` locally). |
| `aws s3control` can't resolve the host | Add the `<account-id>.rivan.console` line to the hosts file (step B8). |
| S3 upload rejected as too large | Single uploads are limited to `S3_MAX_PART_MB` (100 MiB). Use multipart (the AWS CLI does this automatically), or raise `S3_ACCOUNT_QUOTA_MB` if the account is full. |
| Other PCs can't open the console | Check the VM uses a **Bridged** adapter, the static IP is correct (`ip -br addr`), and `sudo ufw status` allows the ports in step B6. |
| EC2 Connect page says "EC2 agent unreachable" | Run `docker compose ps ec2-agent` and `docker compose logs ec2-agent`. |
| EC2 instance runtime shows "Failed" with "No such image" | The AMI image wasn't built. Run the `docker compose build ec2-image-...` command from step B5, then stop and start the instance. |
| SSH to an EC2 instance times out | Check the instance has a public IP, a security group rule for TCP 22, and that `ufw` allows 22000:23999. Use the port shown on the Connect page, not 22. |
| SSH says `Permission denied (publickey)` | Use the key pair the instance was launched with, the user name on the Connect page (`ubuntu`, `admin` or `ec2-user`), and `chmod 400` the key. |
| Signed out after every restart | `SESSION_SECRET` is missing or changes. Set a fixed value in `.env`. |

Logs on the server:

```bash
docker compose logs -f web            # app and S3 REST
docker compose logs -f rds-agent      # RDS
docker compose logs -f ec2-agent      # EC2 instances and metadata service
docker compose logs -f shell-gateway  # RivanShell
docker compose logs -f nginx          # web server
```

---

## Security notes

- This setup is meant for a lab network. It serves plain HTTP.
- Anyone who can reach port **8025** can read verification emails in Mailpit. Restrict it or set a Mailpit UI password (`MP_UI_AUTH_FILE`) outside a lab.
- The shell gateway and the RDS agent both mount the Docker socket, which is root-level access on the VM. Neither has a published port, and both accept only short-lived tokens signed with `SESSION_SECRET`. Keep `.env` private.
- Public RDS databases are reachable from the whole LAN on ports 20000-20999. Use strong database passwords.
- The EC2 agent also mounts the Docker socket. Public EC2 instances are reachable from the whole LAN on ports 22000-23999 (key-based SSH only, no passwords). Who gets through is decided by the instance's security groups, network ACL and route table, so a security group rule like `22 from 192.168.1.0/24` limits SSH to that LAN range.
- Keep a copy of the encryption key (`S3_MASTER_KEY`, or `SESSION_SECRET`) with your backups. It protects S3 objects and access-key secrets.


### EKS runtime limits and recovery

Node containers have Docker `Memory`, `MemorySwap` (no additional swap), and `NanoCpus`
limits. On Ubuntu 24.04 with Sysbox 0.7.2, kubelet can still advertise the VM's full CPU
and memory capacity in `kubectl get nodes`. This is a known lab limitation: the advertised
capacity is not the Docker allowance, and the scheduler can overcommit a node. Size workload
requests for the configured lab limits. Kubelet reserved-resource flags affect allocatable
resources, not capacity; the agent does not guess host-dependent reservations.

Verify the actual Docker limits on the VM (substitute a node container name):

```bash
docker inspect rivaneks-CLUSTER-NODEGROUP-0 \
  --format 'Memory={{.HostConfig.Memory}} MemorySwap={{.HostConfig.MemorySwap}} NanoCpus={{.HostConfig.NanoCpus}}'
```

The agent persists create, update, delete, desired-node and pending-volume-cleanup intent
under its `/data` volume. On restart it adopts existing containers and resumes unfinished
operations. Failed operations remain visible rather than being reported as active. Add-on
replica settings are reapplied after a control-plane replacement and on agent startup;
a k3s manifest reconciliation or control-plane-only restart can still reset them. kube-proxy
is built into k3s; its Wave 1 add-on entry is metadata only.

Run one web process and one EKS agent, as in the supplied Compose file. The console serializes
mutations and state settling in that process to enforce quotas for overlapping requests.
Multiple web replicas require database-backed reservations before they are supported. The
internal agent trusts the console's service JWT and receives opaque resource IDs; account
ownership is checked in the authenticated console API/store, not independently by the agent.
The shared `rivanshell-net` network belongs to RivanShell and remains after cluster deletion.
Container removal releases public port bindings; failed named-volume removal remains retryable,
and successful deletion stops the associated billing meters.

Downloaded real-cluster kubeconfigs always verify the cluster CA and hostname. If
`EKS_PUBLIC_HOST` changes, recreate the cluster with the new host in its TLS SANs before
using that endpoint; the agent no longer silently disables certificate verification.


### EC2 instances (containers)

With `EC2_AGENT_URL` set (Docker Compose sets it), each Linux instance is a real container
named `rivanec2-<instance-id>`, built from its AMI image. Windows AMIs stay simulated, and so
does everything when `EC2_AGENT_URL` is empty (the Connect page says so).

- **First boot:** the launch key pair's public key goes into `~/.ssh/authorized_keys` of the
  AMI user (`ec2-user` for Rivan Linux and RHEL 9, `ubuntu` for Ubuntu, `admin` for Debian),
  who has passwordless sudo. User data runs once, as root, and logs to
  `/var/log/cloud-init-output.log`.
- **SSH from SecureCRT, PuTTY or `ssh`:** public instances (public IP or Elastic IP) get a VM
  port in 22000-23999 for each inbound TCP port their security groups allow (up to 10 per
  instance; "All traffic" publishes 22, 80, 443 and 8080). The Connect page shows the exact
  host, port and command, for example `ssh -i "lab-key.pem" ubuntu@192.168.1.50 -p 22014`.
  Changing security group rules or the Elastic IP republishes the ports within a few seconds
  (the instance restarts, keeping its disk).
- **EC2 Instance Connect:** Connect > EC2 Instance Connect opens a browser terminal on the
  instance as the AMI user. No key or open port needed.
- **Private networking:** each VPC is its own Docker network (`rivan-ec2-<vpc-id>`, a /24 from
  `EC2_NETWORK_POOL`), so different VPCs can't reach each other, as on AWS without peering.
  Every instance holds its real VPC private IP (`10.0.1.25`), so `ping 10.0.2.40` and
  `ssh ubuntu@ip-10-0-2-40.ap-southeast-1.compute.internal` work between instances, and
  RivanShell reaches instances by private DNS name.
- **VPC rules are enforced** inside every instance (iptables, applied by the agent; students
  can't change them, even with sudo) and update within seconds of a change in the console:
  - **Route tables:** the subnet's route table (or the VPC's main table) decides what leaves the
    VPC. `0.0.0.0/0 -> igw-...` gives internet access in both directions, but only to instances
    with a public IP (or Elastic IP) and only while the gateway is attached. `0.0.0.0/0 -> nat-...`
    gives outbound access only, and only if the NAT gateway is public, available and in a subnet
    whose route table points at the internet gateway. Peering, transit gateway and Network
    Firewall routes are described below. Routes to a VPN gateway or a blackhole drop the
    traffic. "Internet" includes the classroom LAN and the instance's published VM ports.
  - **VPC peering:** an active peering connection gets a small router container
    (`rivanrtr-<pcx-id>`) joined to both VPC networks. Traffic flows when both VPCs' route tables
    have a route for the other VPC's CIDR to the `pcx-...`; security groups can reference groups
    in the peer VPC. Peering isn't transitive and doesn't share the internet gateway.
  - **Transit gateways:** each available transit gateway gets a router (`rivanrtr-<tgw-id>`) joined
    to every attached VPC. The VPC's route table sends the CIDR to the `tgw-...`, and the router
    forwards by the attachment's associated transit gateway route table (longest prefix, static
    routes before propagated ones, blackhole routes drop).
  - **Network Firewall:** a route to the firewall endpoint (`vpce-...` in the firewall subnet) sends
    that traffic through the firewall policy, applied inside the instance. Stateless rules
    (pass, drop, forward to stateful) and the stateless default run first, then stateful 5-tuple
    rules, domain allow and deny lists, and the stateful default. Traffic then follows the
    firewall subnet's route table (for example to the internet gateway).
  - **AWS APIs** (S3, IAM, STS and EKS on the Rivan VM) need an internet route, or an S3 gateway
    endpoint on the route table (which, in this lab, opens all four).
  - **Network ACLs:** stateless, numbered rules, lowest first, ending in the implicit deny, for
    traffic entering or leaving the subnet (not between instances of the same subnet). Return
    traffic needs its own rule, typically outbound TCP 1024-65535.
  - **Security groups:** stateful, allow-only, inbound and outbound, by CIDR, prefix list or
    security group (the members' private IPs).
  - The Connect page shows whether the rules are in force, and which route table or network ACL
    rule stops SSH from outside.
- **Instance metadata and roles:** `curl http://169.254.169.254/latest/meta-data/` works
  (IMDSv1 and IMDSv2), and `ec2-metadata` is installed. Attach a role with Actions > Modify IAM
  role (or the IAM instance profile field in the launch wizard). The role must trust
  `ec2.amazonaws.com`. The AWS CLI on the instance then uses the role's temporary credentials,
  so `aws sts get-caller-identity` and `aws s3 ls` work, limited by the role's policies.
- **Lifecycle:** stop, start and reboot stop, start and restart the container. Terminate removes
  it; if the root volume is set not to delete on termination, its disk is kept as the
  `rivan/ec2-volume:<volume-id>` image until you delete the volume.

Known limitations:

- Only TCP ports are published on the VM (UDP and ICMP rules still apply between instances).
- Use VPC CIDRs that don't overlap the classroom LAN, the Docker networks on the VM, or
  `EC2_NETWORK_POOL` (100.64.0.0/16). Otherwise replies to those addresses stay inside the VPC.
- RivanShell connects from outside the VPC (its own address on the VPC's Docker network), like
  CloudShell: security group and network ACL rules apply to it, route tables don't.
- IPv6 isn't supported in instances. Site-to-Site VPN connections are saved and shown in the
  console but don't carry traffic.
- Transit gateways only route between attached VPCs (no VPN or Direct Connect attachments).
- Network Firewall: Suricata-format rule groups are saved but not enforced. Domain lists match
  the TLS SNI and HTTP Host header with the iptables `string` module; if the VM's kernel lacks
  it, domain rules are skipped and the rest of the policy still applies.
- Instances can't open new connections to addresses on the Docker networks themselves (only
  replies are allowed), so they can't reach Rivan's internal containers directly.

### Default VPC

Like AWS, every account gets a default VPC the first time it opens a VPC or EC2 page in a
region: `172.31.0.0/16`, one public `/20` subnet per Availability Zone (auto-assign public IP on),
an attached internet gateway, a main route table with `0.0.0.0/0 -> igw-...`, and the default
network ACL and security group. It's listed first. If you delete it, it isn't created again.

### RDS on the VPC network

With `RDS_AGENT_URL` and `EC2_AGENT_URL` both set, each database gets a private IP in one of its
subnet group's subnets and joins that VPC's Docker network. The database page shows the
**Private IP address** and an **Endpoint inside the VPC**
(`<id>.<hash>.<region>.rds.rivan.internal`, which instances resolve). Traffic from instances to
the database goes through the database's VPC security groups, and peering, transit gateways and
Network Firewall apply too. RivanShell (management network) and the public VM port of a
publicly accessible database don't go through the security groups.
- There is no systemd. Use `sudo service nginx start`; add service names to
  `/etc/rivan/autostart` to start them on every boot.
- CPU and memory follow the instance type, capped by `EC2_MAX_CPUS` and `EC2_MAX_MB`. EBS size
  is not enforced inside the container, and CloudWatch metrics stay simulated.
- Instances share the VM's kernel, so kernel modules, swap and `sysctl` changes aren't available.

### IAM and STS APIs

Port 9000 also serves the AWS Query APIs for IAM (`Host: iam.rivan.internal`) and STS
(`Host: sts.rivan.internal`, or `iam.amazonaws.com` / `sts.<region>.amazonaws.com` if DNS
routes them to the VM). New RivanShell containers get `AWS_ENDPOINT_URL_IAM` and
`AWS_ENDPOINT_URL_STS`, so `aws iam list-users`, `aws sts get-caller-identity` and
`aws sts assume-role` work as on AWS. From another machine:

```bash
export AWS_ENDPOINT_URL_IAM=http://iam.rivan.internal:9000
export AWS_ENDPOINT_URL_STS=http://sts.rivan.internal:9000
```

IAM is enforced for IAM-user keys and role sessions on S3, EKS, IAM and STS calls: a
request needs an Allow in the caller's identity policies (inside any permissions
boundary and session policy) and no explicit Deny. Root keys keep full access.
Simplification: in the same account, a bucket policy that names an IAM user does not
grant access on its own; give the user an identity policy as well.

### EKS F5.2: AWS CLI and Kubernetes IAM tokens

The existing nginx port 9000 now serves EKS JSON REST when the signed Host is
`eks.rivan.internal` (also `eks.<region>.amazonaws.com` if DNS routes that host to the
VM). All other hosts retain S3 behavior. Preserve the original Host including port:
SigV4 uses service `eks`, the requested Region and the account's Security credentials
access keys. No separate EKS credentials are needed.

New RivanShell containers get `AWS_ENDPOINT_URL_EKS=http://eks.rivan.internal:9000`
and a host-gateway DNS mapping. Rebuild `shell-image` and reconnect a shell without
other active tabs to replace an older container while retaining its home volume.
For public clusters, set `EKS_PUBLIC_HOST` to the VM hostname/IP reachable from shells
and external clients. New cluster rows retain the hostname used at creation so the
returned endpoint matches its TLS SAN. Legacy rows without this saved hostname use
`EKS_PUBLIC_HOST` or the incoming EKS host; set `EKS_PUBLIC_HOST` to the original
certificate SAN when upgrading an existing cluster.
Configure the account's access key/secret and Region using `aws configure`, then:

```sh
aws eks list-clusters --region ap-southeast-1
aws eks update-kubeconfig --name my-cluster --region ap-southeast-1
kubectl get nodes
```

`update-kubeconfig` embeds the real API endpoint and CA from DescribeCluster; its exec
credential provider runs `aws eks get-token`. EKS tokens are checked locally against
the active Rivan access key; no STS network request is made. Tokens are bound to the
cluster name through the signed `x-k8s-aws-id` header and expire 15 minutes after
`X-Amz-Date`, matching awscli's 14-minute credential cache. An inactive/deleted key,
a different account, missing access entry, bad signature or wrong cluster is rejected.
The console download-kubeconfig continues to use its existing client certificate.

Access entries are managed through the console session API or `aws eks`:

```sh
aws eks list-access-entries --cluster-name my-cluster
aws eks create-access-entry --cluster-name my-cluster --principal-arn arn:aws:iam::123456789012:role/viewer
aws eks associate-access-policy --cluster-name my-cluster --principal-arn arn:aws:iam::123456789012:role/viewer --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSViewPolicy --access-scope type=namespace,namespaces=demo
```

Current Security credentials are root-owned; named IAM principal entries are metadata
until that principal can own a Rivan access key. The four policies map to Kubernetes
`cluster-admin`, `admin`, `edit`, and `view`. Cluster scope creates ClusterRoleBindings;
namespace scope creates RoleBindings in the named namespaces. Create those namespaces
with a cluster administrator before using the grant. Explicit namespace names are
supported; namespace wildcard patterns are rejected. Custom public endpoint CIDRs
are rejected (the existing lab endpoint supports `0.0.0.0/0`).

New clusters bootstrap the creator root principal as cluster administrator unless
`accessConfig.bootstrapClusterCreatorAdminPermissions=false`. Existing Wave 1 rows
migrate once to this default; deleting the entry never bootstraps it again. Control
plane client certificate access remains available for recovery when bootstrap is off.

The agent joins `rivanshell-net` at startup with the DNS alias `eks-auth`, while keeping
its Compose network connection to `web`. k3s gets these API server arguments:

```text
--kube-apiserver-arg=authentication-token-webhook-config-file=/etc/rancher/k3s/token-webhook.yaml
--kube-apiserver-arg=authentication-token-webhook-cache-ttl=0s
--kube-apiserver-arg=authentication-token-webhook-version=v1beta1
```

The mode-0600 webhook kubeconfig calls `http://eks-auth:4200/token-review/<cluster-id>`
using a per-cluster HMAC bearer credential derived from SESSION_SECRET. The proxy rejects
unauthenticated callers before parsing tokens, then calls `EKS_WEB_URL` (Compose default
`http://web:3000`)/api/eks/token-review using a cluster-bound 60-second HS256 JWT with
issuer/subject `rivan-eks-agent` and audience `eks-token-review`. Never publish agent
port 4200. Authentication transport is internal HTTP, like the other agent transports.
Policy bindings are installed with the existing admin certificate before returning the
TokenReview identity. Grant groups hash the immutable access-entry ARN, policy and scope;
revocation stops returning those groups immediately. Inert old RBAC bindings may remain
until cluster deletion; they grant no current identity access. Existing authenticated
long-running Kubernetes streams are not terminated by revocation.

**Existing Wave 1 containers need a one-time control-plane recreation** to pick up the
webhook arguments and kubeconfig. Rebuilding the agent alone cannot change a running
container's argv. Use the authenticated agent `POST /clusters/<internal-id>/modify`
with `{}` (same 60-second `eks-agent` JWT as other agent operations), or change endpoint
public/private mode through the console and restore it afterwards. This briefly stops
the control plane, keeps its data volume and node containers, and preserves certificate
kubeconfig access. No automatic recreation is performed on agent restart. New clusters
and later version/endpoint recreations have the flags automatically.

VM acceptance after rebuilding web, eks-agent and shell-image:

1. Verify `docker network inspect rivanshell-net` shows eks-agent with alias `eks-auth`;
   inspect the k3s server command and mode-0600 webhook config above.
2. Use `aws eks update-kubeconfig`, then `kubectl get nodes`, deploy a pod and leave
   kubectl usable past one minute (token lifetime/cache regression).
3. Give a principal each of the four policies in cluster and namespace scopes; verify
   `kubectl auth can-i`, namespace isolation, and denial after disassociation/deletion.
   With current root-only keys, temporarily replace the root bootstrap policy to test.
4. Reject wrong-account, wrong-cluster, expired, tampered and inactive-key tokens.
   Confirm direct unauthenticated calls to both webhook hops fail.
5. Confirm the old downloaded certificate kubeconfig still works; restart agent and
   control plane and repeat IAM authentication, scaling and deletion.

The Windows implementation tests use mocked Docker/agent boundaries. Real AWS client
smoke can be repeated locally (no Docker): install `boto3 awscli` with pip, set
`EKS_AWSCLI_TEST=1`, and run `npx vitest run lib/eks-rest.test.ts`. It uses isolated
SQLite data and a local HTTP REST harness, executes all supported boto3 operations,
then real `aws eks update-kubeconfig` and `aws eks get-token` and verifies that token.
