#!/usr/bin/env bash
# Rivan lab server: install everything Rivan Console needs on a fresh Ubuntu Server 24.04 VM.
#
#   curl -fsSLO https://raw.githubusercontent.com/Gabi-comm/Rivan-Management-Console/main/scripts/lab/rivan-install.sh
#   sudo bash rivan-install.sh
#
# Installs: base tools (git, curl, jq, ufw, ...), Docker Engine + Compose plugin,
# Sysbox (for EKS), and pre-downloads the database images used by RDS.
# Safe to run again: steps that are already done are skipped.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run it with sudo:  sudo bash $0" >&2
  exit 1
fi
USER_NAME="${SUDO_USER:-rivan}"
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m    OK\033[0m %s\n' "$*"; }

step "1/6 Checking the internet"
if ! curl -fsS --max-time 10 -o /dev/null https://download.docker.com; then
  echo "No internet from this VM. Check the IP, gateway and DNS (ip -br a; ip r; ping 8.8.8.8)." >&2
  exit 1
fi
ok "internet works"

step "2/6 Base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl wget git jq openssl ufw nano net-tools dnsutils htop
ok "base packages installed"

step "3/6 Docker Engine and Docker Compose"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  sh /tmp/get-docker.sh
fi
systemctl enable --now docker
usermod -aG docker "$USER_NAME"
docker --version
docker compose version
ok "docker ready (user $USER_NAME added to the docker group)"

step "4/6 Sysbox (lets Rivan EKS run Kubernetes nodes)"
if docker info 2>/dev/null | grep -q sysbox-runc; then
  ok "sysbox already installed"
else
  url="$(curl -fsSL https://api.github.com/repos/nestybox/sysbox/releases/latest \
    | jq -r '.assets[].browser_download_url | select(test("sysbox-ce_.*linux_amd64\\.deb$"))' | head -n1 || true)"
  if [ -n "$url" ]; then
    wget -q -O /tmp/sysbox.deb "$url"
    apt-get install -y /tmp/sysbox.deb || echo "    Sysbox didn't install. EKS will show 'install Sysbox'; everything else works."
  else
    echo "    Couldn't find the Sysbox download. EKS will show 'install Sysbox'; everything else works."
  fi
fi

step "5/6 Database images for RDS (MySQL, MariaDB, PostgreSQL)"
echo "    About 1.5 GB in total. The progress bars below show it is still downloading."
for img in mysql:8.4 mariadb:11.4 postgres:17; do
  docker pull "$img" && ok "$img"
done

step "6/6 Done"
cat <<EOF

  Everything Rivan Console needs is installed.

  Next:  open rivan-configure.sh, set M to your monitor number, then run
         sudo bash rivan-configure.sh

  (Log out and back in once so "docker" works without sudo.)
EOF
