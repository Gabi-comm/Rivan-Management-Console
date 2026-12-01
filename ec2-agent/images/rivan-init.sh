#!/bin/bash
# Runs after the capability drop: user data once (like cloud-init), then sshd in the foreground.
STATE=/var/lib/rivan
if [ -s /var/lib/cloud/instance/user-data.txt ] && [ ! -f "$STATE/user-data-done" ]; then
  touch "$STATE/user-data-done"
  if head -c 2 /var/lib/cloud/instance/user-data.txt | grep -q '#!'; then
    chmod 700 /var/lib/cloud/instance/user-data.txt
    ( . /etc/profile.d/rivan-aws.sh 2>/dev/null; /var/lib/cloud/instance/user-data.txt ) >> /var/log/cloud-init-output.log 2>&1 &
  else
    echo "user data is not a script (no #!), skipped" >> /var/log/cloud-init-output.log
  fi
fi
# No systemd in an instance container: start services with `sudo service <name> start`.
# Services listed in /etc/rivan/autostart (one per line) start on every boot.
if [ -f /etc/rivan/autostart ]; then
  while read -r svc; do [ -n "$svc" ] && service "$svc" start >/dev/null 2>&1; done < /etc/rivan/autostart
fi
exec /usr/sbin/sshd -D -e
