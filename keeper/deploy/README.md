# running the keeper on a server (systemd)

the keeper signs with the admin key, so it runs on a private box, never next to the public api.

1. `sudo bash keeper/deploy/install.sh` from a checkout of the repo (copies `client/` + `keeper/` to `/opt/qed`, makes the `qed-keeper` system user, installs deps and `qed-keeper.service`).
2. put the admin keypair (json byte array) at `/etc/qed/admin.json`: `chown root:qed-keeper`, `chmod 640`. copy it by hand, never through git or chat.
3. fill `PROGRAM_ID` and `RPC_URL` in `/etc/qed/keeper.env`. it starts with `DRY_RUN=1` and `KEEPER_ENABLED=0`.
4. `systemctl enable --now qed-keeper`, then `journalctl -u qed-keeper -f`: each tick logs every coin and the payouts it would make. nothing is sent.
5. to pay holders: set `DRY_RUN=0` and `KEEPER_ENABLED=1` in `/etc/qed/keeper.env`, `systemctl restart qed-keeper`.
6. stop: `systemctl stop qed-keeper` (or set `KEEPER_ENABLED=0` and restart). update: rerun `install.sh` and restart; the ledger in `/var/lib/qed-keeper` stays.

the keeper wallet pays 5,000 lamports a tx (about 0.002 sol a day per coin). keep about 0.05 sol in it; below `MIN_KEEPER_LAMPORTS` it skips the tick. it must never hold child coins.
