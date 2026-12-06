#!/usr/bin/env bash
# /usr/local/sbin/mfm-backup — nightly restic backup of the droplet to the
# "website-backup" Shared Drive. Run by mfm-backup.timer as root.
#
#   mfm-backup              daily backup (Sundays also prune and check)
#   mfm-backup maintain     prune + check + weekly summary now
#   mfm-backup test-notify  send a test message to the ntfy topic
#
# Settings: /etc/mfm-backup/backup.conf (written by install.sh).
# Alerts go to ntfy: failures at high priority, a summary every Sunday,
# and a quiet daily "OK" only if NTFY_DAILY=1.

set -Eeuo pipefail

CONF=/etc/mfm-backup/backup.conf
[[ -r $CONF ]] || { echo "missing $CONF (run install.sh)" >&2; exit 1; }
# shellcheck source=/dev/null
. "$CONF"

: "${RESTIC_REPOSITORY:?}" "${RESTIC_PASSWORD_FILE:?}" "${RCLONE_CONFIG:?}"
: "${WEB_ROOT:=/var/www/midlothianfriends}"
: "${DUMP_DIR:=/var/backups/mfm-db}"
: "${NTFY_SERVER:=https://ntfy.sh}"
: "${NTFY_TOPIC:=}"
: "${NTFY_TOKEN:=}"
: "${NTFY_DAILY:=0}"
: "${KEEP_DAILY:=7}" "${KEEP_WEEKLY:=4}" "${KEEP_MONTHLY:=6}"
: "${CHECK_SUBSET:=5%}"
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE RCLONE_CONFIG

# What gets backed up. The database dump is written into DUMP_DIR first.
PATHS=(
    "$WEB_ROOT"           # WordPress, uploads, wp-config.php, .htaccess
    /srv/mfm              # bare repo, releases, deploy.conf
    /etc                  # Apache, PHP-FPM, sudoers.d, Let's Encrypt, this config
    /var/opt/GoogleAPI    # mfm-docs / mfm-mail service account key
    /home/peter
    /root
    /var/spool/cron       # user crontabs (peter's wp-cron line)
    "$DUMP_DIR"           # database dump + inventory/
)
EXCLUDES=(
    "$WEB_ROOT/wp-content/cache"
    "$WEB_ROOT/wp-content/upgrade"
    /root/.cache
    /home/peter/.cache
)

HOST=$(hostname -s)
STEP=start

notify() {   # notify <priority> <title> <message> [tags]
    [[ -n $NTFY_TOPIC ]] || return 0
    local auth=()
    [[ -n $NTFY_TOKEN ]] && auth=(-H "Authorization: Bearer $NTFY_TOKEN")
    curl -fsS -m 20 -o /dev/null "${auth[@]}" \
        -H "Title: $2" -H "Priority: $1" -H "Tags: ${4:-floppy_disk}" \
        -d "$3" "$NTFY_SERVER/$NTFY_TOPIC" || echo "ntfy send failed" >&2
}

on_error() {
    local rc=$?
    # set -E runs this trap inside $(...) too; report once, from the top.
    if (( BASH_SUBSHELL > 0 )); then exit "$rc"; fi
    echo "FAILED at step '$STEP' (exit $rc)" >&2
    notify high "$HOST backup FAILED" \
        "Step: $STEP (exit $rc). See: journalctl -u mfm-backup -n 50" warning
    exit "$rc"
}
trap on_error ERR

log() { echo "[$(date '+%F %T')] $*"; }

wp_get() {   # wp_get <constant> — read a value from wp-config.php
    runuser -u www-data -- env HOME=/var/www wp --path="$WEB_ROOT" \
        --skip-plugins --skip-themes config get "$1"
}

dump_db() {
    STEP="read wp-config"
    local name user pass host
    name=$(wp_get DB_NAME); user=$(wp_get DB_USER)
    pass=$(wp_get DB_PASSWORD); host=$(wp_get DB_HOST)

    STEP="database dump ($name)"
    log "Dumping database $name"
    install -d -m 700 "$DUMP_DIR"
    local cnf
    cnf=$(mktemp); chmod 600 "$cnf"
    # Option-file quoting: escape backslashes and double quotes.
    user=${user//\\/\\\\}; user=${user//\"/\\\"}
    pass=${pass//\\/\\\\}; pass=${pass//\"/\\\"}
    printf '[client]\nuser="%s"\npassword="%s"\n' "$user" "$pass" >"$cnf"
    if [[ $host == *:/* ]]; then        # localhost:/path/to/socket
        printf 'socket="%s"\n' "${host#*:}" >>"$cnf"
    elif [[ $host == *:* ]]; then       # host:port
        printf 'host="%s"\nport="%s"\n' "${host%%:*}" "${host##*:}" >>"$cnf"
    else
        printf 'host="%s"\n' "$host" >>"$cnf"
    fi
    if ! mysqldump --defaults-extra-file="$cnf" --single-transaction --quick \
            --no-tablespaces --default-character-set=utf8mb4 "$name" \
            >"$DUMP_DIR/wordpress.sql.tmp"; then
        rm -f "$cnf" "$DUMP_DIR/wordpress.sql.tmp"
        false
    fi
    rm -f "$cnf"
    mv -f "$DUMP_DIR/wordpress.sql.tmp" "$DUMP_DIR/wordpress.sql"
    chmod 600 "$DUMP_DIR/wordpress.sql"
}

inventory() {
    # What a rebuild has to reinstall: packages, PHP modules, hand-installed
    # tools. Written into DUMP_DIR/inventory so every snapshot carries it.
    # Best effort: a missing tool leaves a note, never fails the backup.
    STEP="inventory"
    local dir=$DUMP_DIR/inventory tmp
    tmp=$(mktemp -d)
    {
        echo "# $(date -u '+%F %T UTC') on $(hostname -f)"
        grep PRETTY_NAME /etc/os-release
        uname -r
        php -v 2>&1 | head -1
        mariadb --version 2>&1 || mysql --version 2>&1
        apache2ctl -v 2>&1 | head -1
        printf 'restic: '; restic version 2>&1 | head -1
        printf 'rclone: '; rclone version 2>&1 | head -1
        printf 'composer: '; composer --version 2>/dev/null | tail -1
        printf 'wp-cli: '; runuser -u www-data -- env HOME=/var/www wp --version 2>&1
    } >"$tmp/versions.txt" 2>&1 || true
    apt-mark showmanual >"$tmp/apt-manual.txt" 2>&1 || true
    dpkg --get-selections >"$tmp/dpkg-selections.txt" 2>&1 || true
    snap list >"$tmp/snap-list.txt" 2>&1 || true
    php -m >"$tmp/php-modules.txt" 2>&1 || true
    ls -l /usr/local/bin /usr/local/sbin >"$tmp/usr-local.txt" 2>&1 || true
    systemctl list-timers --all --no-pager >"$tmp/timers.txt" 2>&1 || true
    install -d -m 700 "$DUMP_DIR"
    rm -rf "$dir"; mv "$tmp" "$dir"; chmod 700 "$dir"
}

backup() {
    STEP="remove stale locks"
    restic unlock -q

    dump_db
    inventory

    STEP="restic backup"
    log "Backing up ${PATHS[*]}"
    local ex=() p out
    for p in "${EXCLUDES[@]}"; do ex+=(--exclude "$p"); done
    out=$(restic backup --tag daily --exclude-caches --one-file-system \
            "${ex[@]}" "${PATHS[@]}" 2>&1) || { echo "$out" >&2; false; }
    echo "$out" | tail -8
    ADDED=$(echo "$out" | sed -n 's/^Added to the repository: *//p' | head -1)
    log "Added: ${ADDED:-?}"
}

maintain() {
    STEP="remove stale locks"
    restic unlock -q

    STEP="forget + prune"
    log "Applying retention: $KEEP_DAILY daily, $KEEP_WEEKLY weekly, $KEEP_MONTHLY monthly"
    restic forget --prune --keep-daily "$KEEP_DAILY" \
        --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY"

    STEP="check ($CHECK_SUBSET of data)"
    log "Checking repository"
    restic check --read-data-subset="$CHECK_SUBSET"

    STEP="weekly summary"
    local count size
    count=$(restic snapshots --json | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')
    size=$(restic stats --mode raw-data | sed -n 's/^ *Total Size: *//p')
    notify default "$HOST backup weekly summary" \
        "$count snapshots, repository ${size:-?}. Check passed. Last night added ${ADDED:-n/a}." \
        white_check_mark
}

ADDED=""
case "${1:-daily}" in
    daily)
        backup
        if [[ $(date +%u) == 7 ]]; then
            maintain
        elif [[ $NTFY_DAILY == 1 ]]; then
            notify low "$HOST backup OK" "Added ${ADDED:-?}" white_check_mark
        fi
        ;;
    maintain)
        maintain
        ;;
    test-notify)
        trap - ERR
        notify default "$HOST backup test" "ntfy is working." tada
        echo "Sent a test message to $NTFY_SERVER/$NTFY_TOPIC"
        ;;
    *)
        echo "usage: mfm-backup [daily|maintain|test-notify]" >&2
        exit 2
        ;;
esac
log "Done"
