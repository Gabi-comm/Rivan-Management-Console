#!/usr/bin/env bash
# Rivan lab server: network, firewall and Rivan Console settings (.env) for ONE classroom PC.
#
#   curl -fsSLO https://raw.githubusercontent.com/Gabi-comm/Rivan-Management-Console/main/scripts/lab/rivan-configure.sh
#   nano rivan-configure.sh        # change M below to your monitor number, save (Ctrl+O, Enter, Ctrl+X)
#   sudo bash rivan-configure.sh
#
# What it does:
#   - static IP 10.M.1.50/24, gateway 10.M.1.4, DNS 8.8.8.8 / 1.1.1.1 (netplan)
#   - host name rivan-M
#   - firewall (ufw): SSH, console, Mailpit, S3, public RDS / EKS / EC2 ports
#   - writes the Rivan Console settings to ~/rivan.env (copied to the repo as .env after git clone),
#     with new random secrets
set -euo pipefail

# ┌──────────────────────────────────────────────────────────────┐
# │  CHANGE THIS: your monitor number (the number on your PC).   │
M=0
# └──────────────────────────────────────────────────────────────┘

# Everything below follows from M. Change only if your instructor says so.
IP="10.${M}.1.50"
PREFIX=24
GATEWAY="10.${M}.1.4"
DNS1=8.8.8.8
DNS2=1.1.1.1

if [ "$(id -u)" -ne 0 ]; then
  echo "Run it with sudo:  sudo bash $0" >&2
  exit 1
fi
if ! [[ "$M" =~ ^[0-9]+$ ]] || [ "$M" -lt 1 ] || [ "$M" -gt 254 ]; then
  echo "Open this file first (nano $0) and set M to your monitor number (1-254). It is now: M=$M" >&2
  exit 1
fi
USER_NAME="${SUDO_USER:-rivan}"
USER_HOME="$(getent passwd "$USER_NAME" | cut -d: -f6)"
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m    OK\033[0m %s\n' "$*"; }

echo
echo "  Monitor number : $M"
echo "  VM address     : $IP/$PREFIX"
echo "  Gateway        : $GATEWAY"
echo "  Console URL    : http://$IP"
read -r -p "  Is this right? [y/N] " answer
[[ "$answer" =~ ^[Yy] ]] || { echo "Stopped. Fix M in the file and run it again."; exit 1; }

step "1/4 Host name"
hostnamectl set-hostname "rivan-${M}"
sed -i "/^127\.0\.1\.1 /d" /etc/hosts
echo "127.0.1.1 rivan-${M}" >> /etc/hosts
ok "rivan-${M}"

step "2/4 Static IP"
IFACE="$(ip -o route show default 2>/dev/null | awk '{print $5; exit}')"
[ -n "$IFACE" ] || IFACE="$(ls /sys/class/net | grep -E '^(en|eth)' | head -n1)"
mkdir -p /etc/cloud/cloud.cfg.d
echo "network: {config: disabled}" > /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg
mkdir -p /etc/netplan/backup
for f in /etc/netplan/*.yaml; do
  [ -e "$f" ] && [ "$f" != /etc/netplan/60-rivan.yaml ] && mv "$f" /etc/netplan/backup/
done
cat > /etc/netplan/60-rivan.yaml <<EOF
network:
  version: 2
  ethernets:
    ${IFACE}:
      dhcp4: false
      addresses: [${IP}/${PREFIX}]
      routes:
        - to: default
          via: ${GATEWAY}
      nameservers:
        addresses: [${DNS1}, ${DNS2}]
EOF
chmod 600 /etc/netplan/60-rivan.yaml
netplan generate
ok "${IFACE} -> ${IP}/${PREFIX} via ${GATEWAY} (applied at the end)"

step "3/4 Firewall"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null            # console
ufw allow 8025/tcp >/dev/null          # Mailpit inbox (sign-up codes)
ufw allow 9000/tcp >/dev/null          # S3 REST (AWS CLI)
ufw allow 20000:20999/tcp >/dev/null   # public RDS databases
ufw allow 21000:21099/tcp >/dev/null   # public EKS API endpoints
ufw allow 22000:23999/tcp >/dev/null   # public EC2 instances (SSH, HTTP, ...)
ufw --force enable >/dev/null
ok "ufw on: 22, 80, 8025, 9000, 20000-20999, 21000-21099, 22000-23999"

step "4/4 Rivan Console settings (.env)"
ENV_FILE="$USER_HOME/rivan.env"
if [ -f "$ENV_FILE" ]; then
  # Keep the existing secrets: changing them later makes the saved data unreadable.
  SESSION_SECRET="$(grep -E '^SESSION_SECRET=' "$ENV_FILE" | cut -d= -f2-)"
  S3_MASTER_KEY="$(grep -E '^S3_MASTER_KEY=' "$ENV_FILE" | cut -d= -f2-)"
fi
SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
S3_MASTER_KEY="${S3_MASTER_KEY:-$(openssl rand -hex 32)}"
cat > "$ENV_FILE" <<EOF
# Rivan Console settings for monitor ${M} (written by rivan-configure.sh).
# Copy into the repo after git clone:  cp ~/rivan.env ~/Rivan-Management-Console/.env

# Secrets: generated once, keep them (and back them up with the data).
SESSION_SECRET=${SESSION_SECRET}
S3_MASTER_KEY=${S3_MASTER_KEY}

# Docker Compose overrides the paths and mail host; these are for completeness.
DATABASE_PATH=./data/rivan.db
S3_DATA_DIR=
S3_REST_PORT=9001
S3_REST_HOST=0.0.0.0
S3_MAX_OBJECT_MB=100
S3_MAX_PART_MB=100
S3_RESTORE_SCALE=1
S3_ACCOUNT_QUOTA_MB=1024

SMTP_HOST=localhost
SMTP_PORT=1025
MAIL_FROM="Rivan Console <no-reply@rivan.local>"
MAIL_INBOX_URL=http://${IP}:8025
SHELL_WS_URL=

# Addresses students see on the console pages.
RDS_PUBLIC_HOST=${IP}
EKS_PUBLIC_HOST=${IP}
EC2_PUBLIC_HOST=${IP}

EKS_AGENT_URL=
EKS_ENABLED=1
EKS_MAX_CLUSTERS_PER_ACCOUNT=1
EKS_MAX_NODES_PER_ACCOUNT=3
EKS_MAX_NODES_TOTAL=8
EKS_NODE_MAX_MB=1024
EKS_NODE_MAX_CPUS=2
EKS_ALLOW_PRIVILEGED=0

EC2_MAX_CPUS=1
EC2_MAX_MB=1024
EC2_MAX_INSTANCES_TOTAL=30
EC2_NETWORK_POOL=100.64.0.0/16
EOF
chown "$USER_NAME":"$USER_NAME" "$ENV_FILE"
chmod 600 "$ENV_FILE"
REPO="$USER_HOME/Rivan-Management-Console"
if [ -d "$REPO" ]; then
  install -m 600 -o "$USER_NAME" -g "$USER_NAME" "$ENV_FILE" "$REPO/.env"
  ok "settings written to $ENV_FILE and $REPO/.env"
else
  ok "settings written to $ENV_FILE"
fi

cat <<EOF

  Done. Applying the new IP now.
  If your SecureCRT session was on another address it will freeze:
  close it and connect again to  ${IP}  (user ${USER_NAME}).

  Next:
    git clone https://github.com/Gabi-comm/Rivan-Management-Console.git
    cp ~/rivan.env ~/Rivan-Management-Console/.env
EOF
sleep 2
netplan apply
