#!/usr/bin/env bash
# Install or update the nightly backup on the droplet. Safe to re-run: it
# never overwrites the password, the rclone config or backup.conf once they
# exist, and only initialises the restic repository if it isn't there yet.
#
#   sudo bash /srv/mfm/current/deploy/backup/install.sh
#
# Before the first run, the backup service account key must be at
# /etc/mfm-backup/backup-sa.json (root, mode 600).

set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ETC=/etc/mfm-backup
SA_KEY=$ETC/backup-sa.json
RCLONE_CONF=$ETC/rclone.conf
PASSWORD=$ETC/restic-password
CONF=$ETC/backup.conf
DRIVE_ID=${DRIVE_ID:-0AHPbaj1kiedoUk9PVA}   # the "website-backup" Shared Drive
REMOTE=website-backup

say()  { printf '\n== %s\n' "$*"; }
die()  { echo "ERROR: $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run with sudo"

say "Checks"
for cmd in restic rclone mysqldump wp curl openssl python3; do
    command -v "$cmd" >/dev/null || die "$cmd is not installed"
    echo "ok       $cmd"
done
[[ -f $SA_KEY ]] || die "$SA_KEY is missing (copy the website-backup key there first)"
chmod 700 "$ETC"; chown root:root "$ETC" "$SA_KEY"; chmod 600 "$SA_KEY"
echo "ok       $SA_KEY ($(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["client_email"])' "$SA_KEY"))"

say "rclone remote '$REMOTE'"
if [[ ! -f $RCLONE_CONF ]]; then
    install -m 600 /dev/null "$RCLONE_CONF"
    cat >"$RCLONE_CONF" <<EOF
[$REMOTE]
type = drive
scope = drive
service_account_file = $SA_KEY
team_drive = $DRIVE_ID
EOF
    echo "Wrote $RCLONE_CONF"
else
    echo "$RCLONE_CONF already exists; left as is."
fi
rclone --config "$RCLONE_CONF" lsd "$REMOTE:" >/dev/null \
    || die "rclone cannot reach the Shared Drive (is the service account a Content manager?)"
echo "ok       rclone can reach the Shared Drive"

say "restic password"
if [[ ! -f $PASSWORD ]]; then
    install -m 600 /dev/null "$PASSWORD"
    openssl rand -base64 33 >"$PASSWORD"
    cat <<EOF

  *** SAVE THIS PASSWORD IN 1PASSWORD NOW ***
  Without it the backups can never be read, and the only other copy is on
  this droplet.

      $(cat "$PASSWORD")

EOF
    read -r -p "Press Enter once it is saved in 1Password… " _
else
    echo "$PASSWORD already exists; left as is."
fi

say "Settings $CONF"
if [[ ! -f $CONF ]]; then
    read -r -p "ntfy topic (e.g. mfm-droplet-…; blank for no alerts): " topic
    install -m 600 /dev/null "$CONF"
    cat >"$CONF" <<EOF
# /etc/mfm-backup/backup.conf — read by /usr/local/sbin/mfm-backup
RESTIC_REPOSITORY=rclone:$REMOTE:restic
RESTIC_PASSWORD_FILE=$PASSWORD
RCLONE_CONFIG=$RCLONE_CONF

WEB_ROOT=/var/www/midlothianfriends
DUMP_DIR=/var/backups/mfm-db

# Retention, applied every Sunday after the backup.
KEEP_DAILY=7
KEEP_WEEKLY=4
KEEP_MONTHLY=6
# Share of the stored data re-read and verified each Sunday.
CHECK_SUBSET=5%

# Alerts. Failures are sent at high priority; a summary every Sunday.
NTFY_SERVER=https://ntfy.sh
NTFY_TOPIC=$topic
# Access token, if the topic is reserved on an ntfy account.
NTFY_TOKEN=
# 1 = also send a quiet "OK" every night.
NTFY_DAILY=0
EOF
    echo "Wrote $CONF"
else
    echo "$CONF already exists; left as is."
fi

say "Script and timer"
install -m 755 -o root -g root "$HERE/mfm-backup.sh" /usr/local/sbin/mfm-backup
install -m 644 "$HERE/mfm-backup.service" /etc/systemd/system/mfm-backup.service
install -m 644 "$HERE/mfm-backup.timer" /etc/systemd/system/mfm-backup.timer
systemctl daemon-reload
systemctl enable --now mfm-backup.timer
systemctl list-timers mfm-backup.timer --no-pager

say "restic repository"
# shellcheck source=/dev/null
. "$CONF"
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE RCLONE_CONFIG
if restic cat config >/dev/null 2>&1; then
    echo "Repository already initialised."
else
    restic init
fi

say "Test alert"
/usr/local/sbin/mfm-backup test-notify

cat <<EOF

Done. Run the first backup now and watch it:

    sudo systemctl start mfm-backup.service && journalctl -u mfm-backup -n 30 --no-pager

After that it runs every night around 03:40.
EOF
