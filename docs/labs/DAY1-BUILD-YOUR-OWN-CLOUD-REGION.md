# Day 1: Build your own cloud region

**Time:** 9:00 AM – 5:00 PM, fully hands-on
**Tools:** Rivan Console, SecureCRT, Docker, VMware
**Services used:** EC2, Security groups, VPC, IAM (access keys), RDS, S3
**Lessons:** 1. First cloud server · 2. Build the VPC · 3. Containers · Backup: Service models

By the end of the day each student has their own "region": a VPC with public and private subnets, a web server, a private database, a bucket that stores their logs and backups, and their own containers running on a real Linux server.

---

## What is real and what is simulated

Tell students this at the start. It turns the gaps into teaching points instead of surprises.

| Service | In Rivan Console | What students can really touch |
|---|---|---|
| **EC2 instances** | **Real** for Linux AMIs: each instance is a container started by the `ec2-agent`, with your key pair, user data and its own private IP in the VPC. Windows AMIs stay simulated. Billing is simulated. | SSH in with SecureCRT (the instance page shows the host and port), or use **Connect → EC2 Instance Connect** in the browser. |
| **Default VPC** | Every account gets one per region, like AWS: `172.31.0.0/16`, a public subnet in each AZ, an internet gateway, a main route table, a default NACL and a default security group. | Launch straight into it without building a VPC first. |
| **Security groups, NACLs, route tables, IGW, NAT** | **Enforced** on instance traffic: the agent turns them into firewall rules and routes inside each instance. | `ping`, `curl`, `ssh` between instances work or fail exactly as the rules say. |
| **VPC peering, transit gateways, Network Firewall** | **Enforced.** Peering and transit gateways forward real packets between VPCs (routes needed on both sides). Network Firewall stateless and stateful rules and domain lists filter traffic routed through the firewall endpoint. Suricata-format rules are saved but not enforced. | Ping across VPCs, block a port or a domain with the firewall. |
| **Site-to-Site VPN** | Saved only; it carries no traffic. | — |
| **RDS** | **Real.** Each database is a MySQL, MariaDB or PostgreSQL container started by the `rds-agent`. It gets a private IP in its subnet, and its VPC security groups are enforced for traffic from instances. | Connect with `mysql` / `psql` from an instance in the VPC, from RivanShell, or from a container. |
| **S3** | **Real.** Objects are stored (encrypted) on the Rivan VM. Works with the AWS CLI. | Upload, download, presign, flow logs, backups. |
| **IAM** | **Real.** Users, groups, roles and policies, enforced for access keys used by the AWS CLI (S3, EKS, IAM, STS). Root sign-in for the console. | Access keys in RivanShell, roles on instances. |
| **RivanShell** | **Real.** A personal Ubuntu container with the AWS CLI, `mysql`, `psql`, `dig`, `curl` and more. | Everything in the terminal drawer. |

---

## Instructor prep (the day before)

### Machines

| Machine | Runs on | Purpose |
|---|---|---|
| **Rivan VM** | VMware, bridged network, static IP (`<rivan-ip>`) | Rivan Console, RDS agent, S3, RivanShell, Mailpit. Follow [INSTALL.md](../../INSTALL.md). |
| **Lab server VM** | VMware, bridged network, static IP (`<lab-ip>`) | Ubuntu Server 24.04 with Docker. This is the "real server" students SSH into. Keep it separate from the Rivan VM so a student mistake can't take the console down. |

Lab server sizing: 4 vCPU, 8 GB RAM, 40 GB disk handles about 20 students running small containers.

### Checklist

- [ ] Rivan VM up: `docker compose ps` shows `nginx`, `web`, `rds-agent`, `shell-gateway`, `mailpit` running.
- [ ] Database images pulled on the Rivan VM so the first RDS create doesn't wait on a download:
  ```bash
  docker pull mysql:8.4 mariadb:11.4 postgres:17
  ```
- [ ] Firewall on the Rivan VM allows 80, 8025, 9000 and 20000–20999 (see INSTALL.md).
- [ ] Lab server: Docker installed, and one Linux user per student who can use Docker:
  ```bash
  for n in $(seq -w 1 20); do
    sudo useradd -m -s /bin/bash -G docker student$n
    echo "student$n:Rivan@Lab$n" | sudo chpasswd     # change this pattern for your class
    sudo chage -d 0 student$n                        # force a new password on first login
  done
  docker pull nginx:alpine ubuntu:24.04 mysql:8.4 hello-world
  ```
  > Being in the `docker` group is equal to root on that VM. That's fine for a throwaway lab server, and it's worth saying out loud in Lesson 3.
- [ ] SecureCRT installed on every student PC.
- [ ] From a student PC: `http://<rivan-ip>` opens the console, `http://<rivan-ip>:8025` opens Mailpit, and SecureCRT reaches `<lab-ip>:22`.
- [ ] Take a VMware snapshot of both VMs ("Day 1 clean"). If something breaks badly, revert.

### Student numbers

Give every student a number **N** (01–20). It keeps addresses and ports from colliding:

| Item | Value for student N |
|---|---|
| Lab server user | `studentN` |
| VPC CIDR | `10.N.0.0/16` (student 7 → `10.7.0.0/16`) |
| Web container port | `80N` (student 7 → `8007`) |
| App container port | `81N` (student 7 → `8107`) |
| Bucket name | `rivan-<yourname>-N` |

Print this table on the board.

---

## Schedule

| Time | Block |
|---|---|
| 9:00 – 9:30 | Welcome, sign up for Rivan Console |
| 9:30 – 10:30 | **Lesson 1: First cloud server** (part 1: the real server) |
| 10:30 – 10:45 | Break |
| 10:45 – 12:00 | **Lesson 1** (part 2: EC2, security groups, IAM keys, first bucket) |
| 12:00 – 1:00 | Lunch |
| 1:00 – 2:45 | **Lesson 2: Build the VPC** (VPC, subnets, routes, SGs, RDS, flow logs) |
| 2:45 – 3:00 | Break |
| 3:00 – 4:30 | **Lesson 3: Containers** (Docker, connect to RDS, back up to S3) |
| 4:30 – 5:00 | Show-and-tell, cleanup, cost check, exit ticket |
| *Spare* | **Backup: Service models** (use if ahead of time or if a lab breaks) |

---

## 9:00 – 9:30 · Welcome and sign-up

**Goal:** every student has a Rivan account and is in the right region.

1. Open `http://<rivan-ip>` → **Create account**.
2. Enter email and account name → solve the security check → **Send code**.
3. Open Mailpit at `http://<rivan-ip>:8025`, copy the 6-digit code, enter it.
4. Set the root password → sign in.
5. Region picker (top right) → **Asia Pacific (Singapore) ap-southeast-1**.
6. Click the account menu and write down your **12-digit account ID**.

> **Talk point:** "This is a root account, the most powerful identity you have. In a real company you'd lock it away and work with limited identities. We'll make access keys later and treat them like passwords."

---

## Lesson 1 · First cloud server (9:30 – 12:00)

**Goal:** understand what a server is by touching a real one, then launch the cloud version and compare.

### Part 1: The real server (SecureCRT + VMware), 9:30 – 10:30

**1.1 Look at the server from the outside (instructor demo, 5 min)**
Show the lab server VM in VMware: its vCPU, RAM, disk and bridged network adapter. Map each to the EC2 words students will meet later:

| VMware | EC2 |
|---|---|
| VM template / OVA | AMI |
| vCPU + RAM setting | Instance type (`t3.micro` = 2 vCPU, 1 GiB) |
| Virtual disk | EBS volume |
| Network adapter | ENI (network interface) |
| Static IP | Elastic IP |
| Snapshot | EBS snapshot / AMI |

**1.2 Connect with a password**
1. SecureCRT → **Quick Connect** → Protocol `SSH2`, Hostname `<lab-ip>`, Port `22`, Username `studentN`.
2. Accept the host key. Ask: *"What did you just trust, and why does SecureCRT warn you?"*
3. Log in, set your new password.
4. Explore the machine:
   ```bash
   hostnamectl
   nproc && free -h && df -h /
   ip -br a
   ip route
   cat /etc/os-release
   who
   ```
   > **Ask:** you all share one server. How many of your classmates are on it right now? (`who`) This is *multi-tenancy*, the core idea behind cloud.

**1.3 Switch to key-based login**
1. SecureCRT → **Tools → Create Public Key…** → key type **Ed25519** (or RSA 4096) → set a passphrase → save it as `rivan-studentN` in **OpenSSH format**.
2. Open the `.pub` file in Notepad and copy the line that starts with `ssh-ed25519`.
3. On the lab server:
   ```bash
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   nano ~/.ssh/authorized_keys      # paste the line, save
   chmod 600 ~/.ssh/authorized_keys
   ```
4. In SecureCRT: Session Options → **SSH2** → move **PublicKey** to the top → point it at your key → reconnect. It should ask for the key passphrase, not the account password.

> **Talk point:** the server only knows your *public* key. The private key never leaves your PC. EC2 key pairs work exactly like this.

### Part 2: The cloud version (Rivan Console), 10:45 – 12:00

**1.4 Import the same key into EC2**
1. Console → **EC2 → Key pairs → Actions → Import key pair**.
2. Name it `studentN-key`, paste the same `.pub` line → **Import**.
3. Compare the fingerprint the console shows with the one SecureCRT shows.

*Variation:* also **Create key pair** in the console and download the private key. Discuss the difference: *who generated the private key, and who has seen it?*

**1.5 Create a security group**
EC2 → **Security groups → Create security group**
- Name `studentN-web-sg`, VPC: the **default VPC** (`172.31.0.0/16`). Every account already has one in each region, just like AWS, so there's nothing to build yet.
- Inbound: **SSH 22** from *My IP*, **HTTP 80** from `0.0.0.0/0`
- Outbound: leave the default (all traffic)

> **Ask:** why SSH only from *My IP* but HTTP from everywhere?

**1.6 Launch the first instance**
EC2 → **Instances → Launch instances**
- Name `studentN-first-server`
- AMI **Ubuntu Server 24.04 LTS**
- Type **t3.micro**
- Key pair `studentN-key`
- Network: default VPC, any subnet (they're all public), **Auto-assign public IP: Enable**
- Security group `studentN-web-sg`
- Storage 8 GiB gp3 → **Launch**

Then watch it move from *Pending* to *Running*. Open the instance and find its instance ID, private IP, public IP, volume, ENI and security group.

**Log in:** instance → **Connect → SSH client**. Use the host and port it shows in SecureCRT with the same private key as Part 1 (user `ubuntu`). Then remove the SSH rule from `studentN-web-sg` and try again: the connection is refused, because the security group is really enforced.

**1.7 Lifecycle and cost**
1. **Stop** the instance. Its public IP changes after the next start, but the private IP stays. Why?
2. **Start** it again.
3. Allocate an **Elastic IP** and associate it. Stop and start again: now the IP stays.
4. Open the **Console Home → Cost and usage** card. Show that a running instance costs per hour, a stopped one doesn't, but its EBS volume and an unattached Elastic IP still do.

**1.8 IAM: access keys and the first bucket**
1. Account menu → **Security credentials → Create access key**. Copy the secret right away; the console only shows it once.
2. **S3 → Create bucket** `rivan-<yourname>-N` in ap-southeast-1.
3. Open **RivanShell** (terminal icon in the header):
   ```bash
   aws configure                 # paste your access key, region ap-southeast-1
   aws s3 ls
   echo "Hello from student N" > hello.txt
   aws s3 cp hello.txt s3://rivan-<yourname>-N/
   aws s3 ls s3://rivan-<yourname>-N/
   ```
4. In the console, open the object → **Share with a presigned URL** (5 minutes) → open it in a new tab. Wait 5 minutes and try again.

> **Talk point:** access keys are passwords for programs. Max 2 per account so you can rotate: make the new key, switch apps over, then delete the old one.

**Checkpoint 1 (11:45)** — every student shows:
- [ ] Key-based SecureCRT login to the lab server
- [ ] A running EC2 instance with their key pair and security group
- [ ] `hello.txt` in their bucket

---

## Lesson 2 · Build the VPC (1:00 – 2:45)

**Goal:** design a private network for a 2-tier app (web + database), then put a real database inside it.

### 2.1 Draw it first (10 min)
On paper or the whiteboard, each student draws:

```
VPC 10.N.0.0/16  (ap-southeast-1)
├── public-a   10.N.1.0/24  (ap-southeast-1a) ── route 0.0.0.0/0 → IGW
├── private-a  10.N.2.0/24  (ap-southeast-1a) ── local only
└── private-b  10.N.3.0/24  (ap-southeast-1b) ── local only
         web-sg: 80 from anywhere, 22 from My IP
         db-sg:  3306 from web-sg only
```

> **Ask:** why does the database need two private subnets in two AZs? (A DB subnet group must span at least two AZs so a standby can live in the other one.)

Optional subnetting drill: how many usable hosts in a /24? (AWS reserves 5 per subnet → 251.)

### 2.2 Create the VPC and subnets
1. **VPC → Your VPCs → Create VPC** → *VPC only* → name `studentN-vpc`, IPv4 CIDR `10.N.0.0/16`.
2. **Subnets → Create subnet** in `studentN-vpc`, create the three subnets from the drawing.
3. Try to create `10.N.1.128/25`. The console refuses it because it overlaps `public-a`. Discuss.

### 2.3 Make the public subnet public
1. **Internet gateways → Create** `studentN-igw` → **Attach to VPC** `studentN-vpc`.
2. **Route tables → Create** `studentN-public-rt` in your VPC.
   - Routes → add `0.0.0.0/0` → target your IGW.
     *(If you add the route before attaching the IGW, the console refuses it, just like AWS.)*
   - Subnet associations → `public-a`.
3. Leave the private subnets on the main route table (local only).

> **Ask:** what makes a subnet "public"? It's not the name. It's the route to an internet gateway.

*Optional, costs money:* create a **NAT gateway** in `public-a` and add `0.0.0.0/0 → NAT` to a private route table. Look at the hourly cost on the Cost card, then delete it. Discuss why NAT is often the surprise item on a real AWS bill.

### 2.4 Security groups that reference each other
1. `studentN-web-sg2` in your VPC: HTTP 80 from `0.0.0.0/0`, SSH 22 from My IP.
2. `studentN-db-sg` in your VPC: **MySQL/Aurora 3306** with source **`studentN-web-sg2`** (pick the group, not an IP).

> **Talk point:** the DB rule says "anything wearing the web badge," so it keeps working when web servers are added or their IPs change.

### 2.5 Launch the web server into the VPC
Launch instance `studentN-web` → your VPC → `public-a` → **Auto-assign public IP: Enable** → `studentN-web-sg2` → your key pair.

### 2.6 A real database in the private subnets (RDS)
1. **RDS → Subnet groups → Create** `studentN-db-subnets` with `private-a` and `private-b`.
2. **RDS → Databases → Create database**
   - Engine **MySQL**, template **Free tier**
   - DB identifier `studentN-db`, master username `admin`, set a password (write it down)
   - Instance class `db.t3.micro`
   - VPC `studentN-vpc`, subnet group `studentN-db-subnets`
   - **Public access: No**
   - VPC security group `studentN-db-sg`
3. Wait for **Available** (the first one in the class may take a minute while the container starts).
4. Open the database and copy its **endpoint**.

**Connect from inside the cloud (RivanShell):**
```bash
mysql -h <endpoint> -u admin -p
```
```sql
CREATE DATABASE shop;
USE shop;
CREATE TABLE items (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50), price DECIMAL(8,2));
INSERT INTO items (name, price) VALUES ('Router', 3500), ('Switch', 2200), ('Cable', 150);
SELECT * FROM items;
```

**Connect from the web server (the 2-tier path):**
1. The database page → **Connectivity & security** shows a **Private IP address** in `private-a` or `private-b` and an **Endpoint inside the VPC**. Copy that endpoint.
2. SSH to `studentN-web`, then:
   ```bash
   sudo apt-get install -y mysql-client      # or: sudo apt install mariadb-client
   mysql -h <endpoint inside the VPC> -u admin -p -e "SELECT * FROM shop.items;"
   ```
   It works because `studentN-db-sg` allows 3306 from anything in `studentN-web-sg2`.
3. **Negative test:** launch a second small instance in `public-a` with a different security group (or remove the 3306 rule from `studentN-db-sg`) and try the same command. It hangs and times out: the database's security group drops it.

> **Talk point:** this is a *real* MySQL server on your VPC's private network. Only the web tier's security group is allowed in. RivanShell is the instructor's back door (it's on the cloud's management network, outside your VPC), and your PC can't reach it at all. That's the point of a private subnet.

### 2.7 Watch your traffic: VPC flow logs to S3
1. **VPC → Your VPCs → `studentN-vpc` → Flow logs → Create flow log**
   - Filter **All**, destination **S3 bucket** → `rivan-<yourname>-N`.
2. In S3, open `AWSLogs/<account-id>/vpcflowlogs/…` and download the `.log` file.
3. Read one line together: version, account, ENI, source/destination IP, ports, protocol, ACCEPT/REJECT.

> Rivan writes a **lab-generated sample** built from your instances and security groups (the file says so on its first line). It isn't captured traffic, but the format matches AWS, so students learn to read it.

**Checkpoint 2 (2:30)** — every student shows:
- [ ] VPC with 3 subnets, IGW attached, public route table associated
- [ ] DB security group whose source is the web security group
- [ ] `SELECT * FROM shop.items` working from RivanShell
- [ ] A flow log file in their bucket

---

## Lesson 3 · Containers (3:00 – 4:30)

**Goal:** see why containers changed how cloud services are built, by running them on a real server and finding out that RDS and RivanShell are containers too.

### 3.1 VM vs container (instructor demo, 10 min)
On the whiteboard: **hardware → hypervisor (VMware) → VM → OS → app** compared with **hardware → OS → Docker → containers**.

Reveal: on the Rivan VM, run
```bash
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}'
```
Students will see their own `rivandb-…` databases and `rivanshell-…` terminals in the list. *"The RDS database you made an hour ago is a container. So is your shell."*

### 3.2 First containers (SecureCRT → lab server)
```bash
docker run --rm hello-world
docker images
docker run -d --name studentN-web -p 80N:80 nginx:alpine     # e.g. 8007
docker ps
curl -I http://localhost:80N
```
Open `http://<lab-ip>:80N` in your browser. Then:
```bash
docker logs studentN-web
docker exec -it studentN-web sh      # look around inside, then: exit
docker stop studentN-web && docker rm studentN-web
```

> **Ask:** the container started in under a second. How long did the VM take to boot this morning? Why the difference?

### 3.3 Build your own image
```bash
mkdir ~/site && cd ~/site
cat > index.html <<'EOF'
<h1>Student N's cloud region</h1>
<p>VPC 10.N.0.0/16 · served from a container</p>
EOF
cat > Dockerfile <<'EOF'
FROM nginx:alpine
COPY index.html /usr/share/nginx/html/index.html
EOF
docker build -t studentN/site:v1 .
docker run -d --name studentN-site -p 80N:80 studentN/site:v1
```
Refresh `http://<lab-ip>:80N`. Change `index.html`, build `v2`, swap the container. That's a deployment.

### 3.4 App container → RDS (public endpoint)
Your Lesson 2 database is private, so the lab server can't reach it. Make a second, public one to connect from Docker:

1. RDS → **Create database** `studentN-pubdb`, MySQL, default VPC, **Public access: Yes**, a security group allowing 3306.
2. Open it and note the **public endpoint and port** (something like `<rivan-ip>:200xx`).
3. From the lab server, use a throwaway MySQL client container:
   ```bash
   docker run --rm -it mysql:8.4 mysql -h <rivan-ip> -P <port> -u admin -p
   ```
   ```sql
   CREATE DATABASE app; USE app;
   CREATE TABLE visits (at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
   INSERT INTO visits VALUES (); SELECT * FROM visits;
   ```
4. Back in the console, set **Public access: No** on `studentN-pubdb` and try again. It fails. That's the difference between public and private.

> **Talk point:** you never installed MySQL on the lab server. The client came in a container and was deleted when it exited (`--rm`).

### 3.5 Back up the database to S3
In **RivanShell** (it can reach the private DB):
```bash
mysqldump -h <studentN-db endpoint> -u admin -p --databases shop > shop-$(date +%F).sql
aws s3 cp shop-*.sql s3://rivan-<yourname>-N/backups/
aws s3 ls s3://rivan-<yourname>-N/backups/
```
Also show the console's way: **RDS → `studentN-db` → Actions → Take snapshot**.

> **Ask:** which backup would you use to move the data to a different database engine, and which to restore the exact same DB fast?

**Checkpoint 3 (4:20)** — every student shows:
- [ ] Their own image serving their page on `http://<lab-ip>:80N`
- [ ] A row written to RDS from a container
- [ ] `shop-YYYY-MM-DD.sql` in their bucket under `backups/`

---

## 4:30 – 5:00 · Wrap-up

1. **Show-and-tell (10 min):** 2–3 students present their region: draw it, show the site, show the flow log.
2. **Cost check:** everyone opens **Cost and usage**. Who has the biggest forecast, and why? (NAT gateway? unattached Elastic IP? running DBs?)
3. **Cleanup** (in this order, or deletes will be refused):
   1. Terminate EC2 instances → release Elastic IPs
   2. Delete RDS databases (skip the final snapshot for the lab) → delete the DB subnet group
   3. Delete the NAT gateway if any → detach and delete the IGW
   4. Delete the VPC (it removes its subnets, route tables and SGs)
   5. Deactivate and delete the access key
   6. Keep the bucket for Day 2, or empty it and delete it
   7. On the lab server: `docker rm -f $(docker ps -aq --filter name=studentN)`
4. **Exit ticket (3 questions on paper):**
   - What makes a subnet public?
   - Why does the DB security group point at another security group instead of an IP?
   - Name one thing a container shares with its host and one thing it doesn't.

---

## Backup lesson · Service models (30–45 min)

Use this if the class is ahead, or as a fallback if the lab network or a VM goes down (it needs no infrastructure).

### Who manages what

| Layer | On-prem (VMware lab) | IaaS (EC2) | PaaS (RDS) | SaaS (Gmail) |
|---|---|---|---|---|
| Application | You | You | You | Provider |
| Data | You | You | You | You* |
| Runtime / DB engine | You | You | **Provider** | Provider |
| Operating system | You | You | Provider | Provider |
| Virtualization | You | Provider | Provider | Provider |
| Servers, storage, network | You | Provider | Provider | Provider |

\* You always own your data, even in SaaS.

### Map today's work
- **Lab server VM** = on-prem: you patched, sized and opened ports yourself.
- **EC2** = IaaS: you choose the OS and own everything above it.
- **RDS** = PaaS: you got a working MySQL without installing it; the provider handles the engine, backups and patches.
- **S3** = storage as a service: no disks, no file system, only buckets and objects through an API.
- **RivanShell** = a managed tool, close to SaaS: you just open it.
- **Containers** sit between IaaS and PaaS: you package the app, someone else can run it (ECS, Kubernetes).

### Activity: sort the cards (15 min)
Hand out cards; teams place each under On-prem / IaaS / PaaS / SaaS and defend it:
> Gmail · Rivan EC2 · Rivan RDS · VMware VM in the lab · Google Docs · a MySQL you installed yourself on EC2 · Microsoft 365 · Heroku / Vercel · Rivan S3 · Zoom · a Docker container on the lab server

**Trick cards to discuss:** "MySQL installed on EC2" (IaaS, not PaaS, because you manage the engine) and "Docker container on the lab server" (depends on who runs the server).

### Shared responsibility quiz
For each, who is responsible: you or the provider?
1. A security group left open to `0.0.0.0/0` on port 3306 → **you**
2. The physical disk failing under RDS → **provider**
3. Leaked access key on GitHub → **you**
4. Patching MySQL on RDS → **provider** (within your maintenance window)
5. Patching MySQL you installed on EC2 → **you**

---

## Troubleshooting during class

| Symptom | Likely cause / fix |
|---|---|
| No verification email | Look in Mailpit at `http://<rivan-ip>:8025`, not a real inbox. |
| SecureCRT key login still asks for a password | `authorized_keys` permissions (`700` on `~/.ssh`, `600` on the file) or the key pasted on two lines. |
| RDS stuck in *Creating* | First DB of an engine downloads the image. Pre-pull them (see prep). Check `docker compose logs rds-agent`. |
| Can't reach public RDS from the lab server | Rivan VM firewall must allow 20000–20999. Check *Public access: Yes* and the port on the DB page. |
| `aws` says SignatureDoesNotMatch from a PC | Missing `--endpoint-url http://<rivan-ip>:9000` or wrong region. Inside RivanShell it's preconfigured. |
| Port already in use on the lab server | Another student took the port; use your own `80N` / `81N`. |
| Can't delete the VPC | Something is still inside: an instance, NAT gateway, attached IGW or RDS subnet group. |
| Lab server is a mess | Revert the VMware snapshot "Day 1 clean". |
