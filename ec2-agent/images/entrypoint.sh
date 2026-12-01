#!/bin/sh
# Rivan EC2 instance boot (PID 1 via docker --init). Runs as root with NET_ADMIN only long
# enough to point 169.254.169.254 at the metadata service, then drops NET_ADMIN and NET_RAW
# from the capability bounding set for everything else (sshd, sudo, user data), so nothing
# on the instance can rewrite its network or spoof another instance's address.
set -u
U="${RIVAN_USER:-ec2-user}"
STATE=/var/lib/rivan
mkdir -p "$STATE" /var/lib/cloud/instance /var/log

if [ ! -f "$STATE/booted" ]; then
  # ---- first boot (cloud-init style) ----
  if ! id "$U" >/dev/null 2>&1; then
    useradd -m -s /bin/bash "$U" 2>/dev/null || adduser -D -s /bin/sh "$U"
  fi
  HOME_DIR=$(getent passwd "$U" | cut -d: -f6)
  echo "$U ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/90-cloud-init-users
  chmod 440 /etc/sudoers.d/90-cloud-init-users
  mkdir -p "$HOME_DIR/.ssh"
  if [ -n "${RIVAN_PUBKEY:-}" ]; then printf '%s\n' "$RIVAN_PUBKEY" > "$HOME_DIR/.ssh/authorized_keys"; fi
  chmod 700 "$HOME_DIR/.ssh"
  [ -f "$HOME_DIR/.ssh/authorized_keys" ] && chmod 600 "$HOME_DIR/.ssh/authorized_keys"
  chown -R "$U:" "$HOME_DIR/.ssh"
  ssh-keygen -A >/dev/null 2>&1
  if [ -n "${RIVAN_USERDATA:-}" ]; then
    printf '%s' "$RIVAN_USERDATA" | base64 -d > /var/lib/cloud/instance/user-data.txt 2>/dev/null || true
  fi
  date -u +%FT%TZ > "$STATE/booted"
fi

# ---- every boot ----
mkdir -p /run/sshd
# AWS CLI endpoints and region for every login shell.
: > /etc/profile.d/rivan-aws.sh
printf '%s\n' "${RIVAN_AWS_ENV:-}" | while IFS= read -r line; do
  [ -n "$line" ] && printf 'export %s\n' "$line" >> /etc/profile.d/rivan-aws.sh
done
printf '%s\n' "${RIVAN_AWS_ENV:-}" | grep -v '^$' > /etc/environment.rivan || true
grep -v -e '^AWS_' /etc/environment 2>/dev/null > /etc/environment.tmp || true
cat /etc/environment.rivan >> /etc/environment.tmp
mv /etc/environment.tmp /etc/environment
rm -f /etc/environment.rivan

# Instance metadata service: http://169.254.169.254 -> the agent on this account's network.
if [ -n "${RIVAN_IMDS_HOST:-}" ]; then
  IMDS_IP=$(getent hosts "$RIVAN_IMDS_HOST" | awk '{print $1; exit}')
  if [ -n "$IMDS_IP" ] && iptables -t nat -A OUTPUT -d 169.254.169.254/32 -p tcp --dport 80 -j DNAT --to-destination "$IMDS_IP:${RIVAN_IMDS_PORT:-4301}" 2>/dev/null; then
    :
  else
    # No NAT support on this Docker host: point SDKs at the agent directly.
    echo "AWS_EC2_METADATA_SERVICE_ENDPOINT=http://${RIVAN_IMDS_HOST}:${RIVAN_IMDS_PORT:-4301}/" >> /etc/environment
    echo "export AWS_EC2_METADATA_SERVICE_ENDPOINT=http://${RIVAN_IMDS_HOST}:${RIVAN_IMDS_PORT:-4301}/" >> /etc/profile.d/rivan-aws.sh
  fi
fi

exec capsh --drop=cap_net_admin,cap_net_raw -- /usr/local/sbin/rivan-init
