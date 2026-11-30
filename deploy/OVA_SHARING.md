# Sharing the Rivan VM as an OVA

How to run the exported Rivan Console OVA on another computer on the same physical LAN.

**Short version:** the app doesn't care about the IP. Nginx answers on any address, and
`MAIL_INBOX_URL` and `SHELL_WS_URL` are empty, so links follow whatever address you browse to.
You only change the **VM's network settings**: its IP (and maybe the interface name and
gateway), its MAC address, and its machine ID. Nothing in the Rivan code or `docker-compose.yml`
changes.

```
                 Same physical LAN (switch / router 192.168.1.1)
   ┌────────────────────────┬─────────────────────────┬─────────────────────┐
   PC-A (host)              PC-B (host)               Student PCs (browsers)
   └─ Rivan VM 192.168.1.50 └─ Rivan VM 192.168.1.51  open http://192.168.1.50
                                                       or http://192.168.1.51
```

Every VM on the LAN needs its **own IP and own MAC address**. Two VMs with the same IP or MAC
on one LAN will knock each other off the network.

---

## 1. Import the OVA on the other computer

VMware Workstation / Player: **File → Open** → choose the `.ova` → name it (e.g. `rivan-console-b`)
→ **Import**.

If you get an "OVF specification" warning, click **Retry** (it relaxes the checks).

## 2. Network adapter: Bridged to the right card

Before powering on: **VM → Settings → Network Adapter**

- Select **Bridged: Connected directly to the physical network**
- Tick **Replicate physical network connection state**

Then make sure the bridge uses the card that is plugged into the LAN, not Wi-Fi, a VPN or a
VirtualBox adapter:

- **Workstation Pro:** **Edit → Virtual Network Editor → Change Settings → VMnet0 → Bridged to:**
  pick the real Ethernet card (for example *Realtek PCIe GbE*) instead of *Automatic*.
- **Player** (no network editor): in the adapter settings click **Configure Adapters** and leave
  only the Ethernet card ticked.

## 3. New MAC address

Still in **Network Adapter → Advanced → MAC Address → Generate**, then **OK**.

When you power on, if VMware asks *"Did you move it or copy it?"* answer **I Copied It**.
That also gives the VM a new MAC and UUID.

Skipping this is the most common reason why "it works on one PC and the other drops off the
network".

## 4. Power on and sign in

Sign in on the VM console as the same Ubuntu user as before (e.g. `rivan`). SSH won't work
until the IP is fixed.

## 5. New machine ID and host name

A copied VM has the same machine ID, so DHCP can hand out the same address to both VMs.
Make it unique:

```bash
sudo rm -f /etc/machine-id /var/lib/dbus/machine-id
sudo systemd-machine-id-setup
sudo ln -sf /etc/machine-id /var/lib/dbus/machine-id
sudo hostnamectl set-hostname rivan-console-b      # different name per VM
sudo sed -i "s/rivan-console$/rivan-console-b/" /etc/hosts
```

Optional (avoids "host key changed" warnings on SSH):

```bash
sudo rm /etc/ssh/ssh_host_* && sudo dpkg-reconfigure openssh-server && sudo systemctl restart ssh
```

## 6. Set the new static IP

### 6a. Find the interface name and the LAN

```bash
ip -br addr                 # interface name, e.g. ens33 or ens160 (it can change after import)
ip route | grep default     # router, e.g. default via 192.168.1.1
```

If the interface shows no IPv4 address, the network settings still describe the old PC.
Look up the LAN's numbers on the **host PC** instead (Windows: `ipconfig` → IPv4 Address,
Subnet Mask, Default Gateway).

### 6b. Pick a free IP

- Same first three numbers as the host PC (e.g. `192.168.1.x`).
- **Not** used by another device. From the host PC: `ping 192.168.1.51` should time out.
- Outside the router's DHCP range if you can (ask whoever runs the router, or check its page).
- Each Rivan VM gets its own: e.g. PC-A's VM `.50`, PC-B's VM `.51`, PC-C's VM `.52`.

### 6c. Edit netplan

```bash
ls /etc/netplan/
sudo nano /etc/netplan/50-cloud-init.yaml      # use the file name you saw
```

Change **only** the four marked lines:

```yaml
network:
  version: 2
  ethernets:
    ens33:                             # ← interface name from 6a
      dhcp4: false
      addresses: [192.168.1.51/24]     # ← the new free IP (/24 = mask 255.255.255.0)
      routes:
        - to: default
          via: 192.168.1.1             # ← this LAN's router
      nameservers:
        addresses: [1.1.1.1, 8.8.8.8]  # ← or the router's IP if the LAN blocks outside DNS
```

If the LAN uses a different range (e.g. `10.10.0.x` with gateway `10.10.0.1`), use those numbers.
For mask `255.255.0.0` write `/16`.

Apply it:

```bash
sudo chmod 600 /etc/netplan/*.yaml
sudo netplan apply
ip -br addr                 # should show the new IP
ping -c2 192.168.1.1        # router answers
ping -c2 8.8.8.8            # internet answers (needed for Docker image downloads and RivanShell)
```

## 7. Restart the stack and check it

The containers keep their old network state from before the move, so restart them once:

```bash
cd ~/Rivan-Management-Console
docker compose down
docker compose up -d
docker compose ps           # nginx, web, shell-gateway, rds-agent, mailpit: Up
```

Firewall rules come with the OVA. Check them anyway:

```bash
sudo ufw status             # 22, 80, 8025, 20000:20999 allowed
```

## 8. Test from another PC on the LAN

| Check | Expected |
|---|---|
| `http://192.168.1.51` | Rivan landing page |
| `http://192.168.1.51:8025` | Mailpit inbox |
| Sign up a new account | Code arrives in Mailpit, sign-in works |
| Open RivanShell, run `whoami` | `rivan` |
| RDS: public DB at `192.168.1.51:<port>` | Connects |

Use the new IP everywhere. Old bookmarks and `hosts` entries still point to the first VM.

---

## What carries over in the OVA (and how to start clean)

The OVA is a full copy, so the second VM starts with the **same accounts, VPCs, EC2 records,
RDS databases, S3 files and Mailpit messages** as the original at export time. The two copies
don't sync afterwards: each VM has its own separate data.

To give the second VM a **fresh, empty** Rivan (no accounts or resources):

```bash
cd ~/Rivan-Management-Console
docker compose down
docker rm -f $(docker ps -aq --filter name=rivandb-) $(docker ps -aq --filter label=rivan.role=shell) 2>/dev/null
docker volume ls -q | grep -E "rivan-data|rds-agent-data|rivandb-" | xargs -r docker volume rm
docker compose up -d
```

This permanently deletes that VM's Rivan data. Run it only on the copy you want empty.

Optional: give each copy its own `SESSION_SECRET`, so a sign-in cookie from one VM is never
accepted by another:

```bash
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
docker compose up -d --force-recreate
```

Everyone has to sign in again after this.

## Nothing to change

- `docker-compose.yml`, `nginx/default.conf` and the app code
- `.env` (as long as `MAIL_INBOX_URL` and `SHELL_WS_URL` stay empty)
- Docker images, which are already inside the OVA, so the VM doesn't need to rebuild

## Troubleshooting

| Problem | Fix |
|---|---|
| VM has no IP / `ip -br addr` shows `DOWN` | Adapter not Bridged, or bridged to Wi-Fi/VPN. Redo step 2. |
| Both VMs keep dropping off the network | Same MAC or same IP. Redo steps 3 and 6b. |
| `netplan apply` shows an error | YAML indentation: use spaces, not tabs, and keep the indentation shown above. |
| VM pings the router but not `8.8.8.8` | Wrong gateway in netplan, or the LAN blocks internet. |
| Browser can't open `http://<vm-ip>` but the VM pings | `sudo ufw allow 80/tcp`, then `docker compose ps` (nginx Up?). |
| Page opens on the host PC only | Network Adapter is set to NAT or Host-only. Change it to Bridged. |
| Sign-up email link opens the old IP | `MAIL_INBOX_URL` was set in `.env`. Empty it and run `docker compose up -d`. |
| Many PCs on the LAN show "Bridged" problems on Wi-Fi | Use wired Ethernet. Many Wi-Fi access points block bridged VMs. |
| Too slow / RDS databases fail to start | The new PC gives the VM less RAM. VM Settings → Memory: 4 GB minimum. |
