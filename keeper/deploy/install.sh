#!/usr/bin/env bash
# installs the qed keeper as a systemd service. run as root from a checkout of the repo:
#   sudo bash keeper/deploy/install.sh
# it copies client/ + keeper/ to /opt/qed, makes the qed-keeper user, installs deps and the unit.
# it never touches the key: put it at /etc/qed/admin.json yourself (see README.md). starts in DRY_RUN=1.
set -euo pipefail
src="$(cd "$(dirname "$0")/../.." && pwd)"
command -v node >/dev/null || { echo "node 20+ is required"; exit 1; }
[ "$(command -v node)" = /usr/bin/node ] || echo "note: node is at $(command -v node); edit ExecStart in the unit to match"
id qed-keeper >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin qed-keeper
mkdir -p /opt/qed /etc/qed
rm -rf /opt/qed/client /opt/qed/keeper
cp -r "$src/client" "$src/keeper" /opt/qed/
rm -rf /opt/qed/keeper/state /opt/qed/client/node_modules /opt/qed/keeper/node_modules /opt/qed/keeper/.env
(cd /opt/qed/client && npm ci --omit=dev --no-audit --no-fund) && (cd /opt/qed/keeper && npm ci --no-audit --no-fund)
chown -R root:root /opt/qed && chmod -R go-w /opt/qed
[ -f /etc/qed/keeper.env ] || install -m 640 -o root -g qed-keeper "$src/keeper/deploy/keeper.env.example" /etc/qed/keeper.env
install -m 644 "$src/keeper/deploy/qed-keeper.service" /etc/systemd/system/qed-keeper.service
systemctl daemon-reload
if [ ! -f /etc/qed/admin.json ]; then
  echo "next: put the admin keypair at /etc/qed/admin.json (root:qed-keeper, 640), fill PROGRAM_ID and RPC_URL in /etc/qed/keeper.env, then: systemctl enable --now qed-keeper"
  exit 0
fi
chown root:qed-keeper /etc/qed/admin.json && chmod 640 /etc/qed/admin.json
echo "installed. fill /etc/qed/keeper.env, then: systemctl enable --now qed-keeper && journalctl -u qed-keeper -f"
