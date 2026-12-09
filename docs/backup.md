# MFM Droplet Backup: How It Works

This is the master copy. It replaces the Claude Doc "MFM Droplet Backup — How
It Works" (December 2026). The code it describes is in `deploy/backup/`; the
README's Backups section is the short version.

## Overview

Every night at 03:40 UTC (about 10:40 PM Eastern) the droplet makes an
encrypted restic snapshot of the website and its server settings and stores it
in the **website-backup** Shared Drive. The first snapshot was taken and
test-restored on 6 Dec 2026.

The droplet has two independent layers of backup:

| Layer | What it is | Kept where | Use it when |
| --- | --- | --- | --- |
| DigitalOcean backups | Daily image of the whole droplet | DigitalOcean, about a week | Something broke on the server and you want it back as it was, in a few clicks |
| restic (this document) | Daily encrypted snapshot of the site, database and settings | Google Workspace, Shared Drive **website-backup** | You need one file or the database from a past day, or DigitalOcean itself is the problem (account, billing, region) |

The theme and plugin code is also in GitHub (`pafarago/mfm-website`), so it
never needs restoring from a backup: push it again.

## The pieces

A systemd timer starts a script as root; the script dumps the database, then
restic sends an encrypted snapshot through rclone to the Shared Drive, signed
in as a service account that can reach that one drive and nothing else.

```
 mfm-backup.timer (03:40 UTC)
        │
        ▼
 mfm-backup (root) ── reads DB login from wp-config.php, dumps MariaDB,
        │              writes the package inventory
        ▼
 restic + rclone ── password and website-backup@ key from /etc/mfm-backup (root only)
        │
        ▼  encrypted upload
 Shared Drive "website-backup" / restic          ntfy: failures, Sunday summary,
   members: admin@ (Manager),                    nightly "OK" (low priority)
            website-backup@ (Content manager)

 WSL (browse and restore): rclone signed in as admin@ + restic password from 1Password
```

Only the root-only key on the droplet can write to the drive; WSL reads the
same repository with your own Google login and the restic password.

### On the droplet

| Path | What it is |
| --- | --- |
| `/etc/systemd/system/mfm-backup.timer` | Starts the backup every night at 03:40 UTC (up to 10 minutes later); runs at boot if a night was missed |
| `/etc/systemd/system/mfm-backup.service` | Runs the script as root, at low priority, with `HOME=/root` |
| `/usr/local/sbin/mfm-backup` | The backup script |
| `/etc/mfm-backup/backup.conf` | Settings: repository, retention, ntfy topic |
| `/etc/mfm-backup/restic-password` | Encrypts and decrypts every snapshot |
| `/etc/mfm-backup/rclone.conf` | The rclone remote `website-backup` (Shared Drive ID 0AHPbaj1kiedoUk9PVA) |
| `/etc/mfm-backup/backup-sa.json` | Key for the `website-backup@` service account |
| `/var/backups/mfm-db/wordpress.sql` | Last night's database dump (also kept on the droplet) |
| `/var/backups/mfm-db/inventory/` | Last night's list of installed software (see "What a rebuild draws on") |
| `/var/cache/mfm-backup` | restic's local cache; safe to delete |

Everything in `/etc/mfm-backup` is root-only (folder 700, files 600).

### In the repo (`deploy/backup/`)

| File | Installed as |
| --- | --- |
| `mfm-backup.sh` | `/usr/local/sbin/mfm-backup` |
| `mfm-backup.service`, `mfm-backup.timer` | `/etc/systemd/system/` |
| `install.sh` | Run by hand; sets up or updates everything above |

Edit these in the repo, push, then run
`sudo bash /srv/mfm/current/deploy/backup/install.sh` again. It never replaces
the password, the rclone config or `backup.conf` once they exist.

### Accounts and secrets

| Item | Where it lives | If lost |
| --- | --- | --- |
| restic password | `/etc/mfm-backup/restic-password` and **1Password** | Every snapshot is unreadable. Keep it in 1Password. |
| Service account `website-backup@mfm-website-472810.iam.gserviceaccount.com` | Google Cloud project mfm-website-472810; key on the droplet | Make a new key in Cloud Console (IAM & Admin, Service Accounts, Keys) |
| Shared Drive **website-backup** | MFM Google Workspace; members: admin@ (Manager), the service account (Content manager) | Data is gone; DigitalOcean images remain |
| ntfy topic | `backup.conf` and 1Password | Pick a new topic and edit `NTFY_TOPIC` |

The service account has no Google Cloud project roles. Its only access is
Content manager on **website-backup**, the lowest Shared Drive role that can
delete files, which restic needs for its lock files and pruning. It is separate
from `mfm-website@`, whose key WordPress can read, so a break-in to WordPress
cannot reach the backups.

## What happens each night

Each run takes about 20 seconds; only data that changed since the last snapshot
is uploaded.

1. **Timer fires** at 03:40 UTC and starts `mfm-backup.service`.
2. **Stale locks removed** (`restic unlock`), in case an earlier run was cut off.
3. **Database login read** from `wp-config.php` with WP-CLI (`DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`), so a renamed database or new password needs no change here.
4. **Database dumped** with `mysqldump --single-transaction` to `/var/backups/mfm-db/wordpress.sql`. If the dump fails, the previous night's file is left in place and the run stops.
5. **Inventory written** to `/var/backups/mfm-db/inventory/` (best effort; never fails the run).
6. **Snapshot taken** with `restic backup`, tagged `daily`, of:
    - `/var/www/midlothianfriends`: WordPress, uploads, `wp-config.php`, `.htaccess`
    - `/srv/mfm`: the bare git repo, releases, `deploy.conf`
    - `/etc`: Apache, PHP-FPM, sudoers, Let's Encrypt, cron.d, apt sources, the backup settings
    - `/var/opt/GoogleAPI`, `/home/peter`, `/root`
    - `/var/spool/cron`: user crontabs (Peter's wp-cron line)
    - `/var/backups/mfm-db`: the dump and the inventory

    Left out: `wp-content/cache`, `wp-content/upgrade`, `.cache` folders.

The droplet's clock runs on UTC; Peter's login shell shows Eastern time
(`TZ` in `~/.bashrc`). Timers, cron lines and the script's own log lines are
in UTC; `journalctl`, `list-timers` and `mfm-restic snapshots` run from the
shell show Eastern.

### Sundays, after the backup

1. **Old snapshots forgotten and pruned:** keeps the last 7 daily, 4 weekly and 6 monthly snapshots, so you can go back about six months. Each run makes exactly one snapshot; the keep rules choose which to keep, and one snapshot can count as a daily and a weekly at once, so the total settles at about 15 to 17.
2. **Repository checked:** restic checks its structure and re-reads 5% of the stored data to prove it can still be decrypted.
3. **Weekly summary sent** to ntfy: number of snapshots, repository size, check result.

The keep rules apply separately to each group of snapshots with the same list
of backed-up folders. Changing the list (as patch 0013 did) starts a new group;
forget the old group's leftovers by hand (`mfm-restic forget <ID> --prune`), as
was done for the test snapshot 082e8166 on 8 Dec 2026.

### Alerts (ntfy)

| Event | Priority | Message |
| --- | --- | --- |
| Any step fails | High | "midlothianfriends backup FAILED", naming the step and pointing to the log |
| Sunday maintenance done | Default | Weekly summary |
| Nightly success | Low, when `NTFY_DAILY=1` (turned on 8 Dec 2026) | "midlothianfriends backup OK" with the amount added |

A missing nightly OK or Sunday summary means something is wrong even without a
failure alert, for example the timer stopped or the droplet was off.

## Browsing the repository

Google Drive shows that the backups exist and how big they are, but not what is
in them: everything is encrypted, so you look inside with restic, from the
droplet or from WSL.

### What you see in Google Drive

Open Shared drives, **website-backup**, `restic`:

| Item | What it holds |
| --- | --- |
| `config` | Repository ID and format version (encrypted) |
| `keys/` | The repository's master key, itself encrypted with the restic password |
| `snapshots/` | One small file per snapshot: date, host, paths (encrypted) |
| `index/` | Which pack holds which piece of data |
| `data/00` to `data/ff` | Pack files: the actual file contents, compressed and encrypted |
| `locks/` | Present only while a backup or check is running |

Downloading a file from here gives you nothing readable. **Never move, rename
or delete anything in this folder**; one missing pack can damage many
snapshots. To remove old backups, let the Sunday prune do it, or run
`restic forget --prune` by hand.

### Looking inside from the droplet

Add this once to `~/.bashrc` (`vi ~/.bashrc`, then `. ~/.bashrc`), so that
`mfm-restic` runs restic with the backup settings:

```bash
mfm-restic() { sudo bash -c 'set -a; . /etc/mfm-backup/backup.conf; exec restic "$@"' restic "$@"; }
```

| To see | Command |
| --- | --- |
| All snapshots | `mfm-restic snapshots` |
| One folder of the latest | `mfm-restic ls latest /var/www/midlothianfriends/wp-content` |
| A folder and everything below it | `mfm-restic ls latest --recursive /var/spool/cron` |
| Every copy of a file by name | `mfm-restic find '*meetinghouse*'` |
| A file's contents, without restoring | `mfm-restic dump latest /var/www/midlothianfriends/.htaccess` |
| What changed between two snapshots | `mfm-restic diff <older ID> <newer ID>` |
| Repository size and file count | `mfm-restic stats latest` |

Snapshot IDs are the 8-character codes in the first column of `snapshots`;
`latest` always means the newest. `ls` with a folder name lists only one level
below it unless you add `--recursive`.

### Looking inside from WSL

WSL can open the same repository, signed in as you (admin@ is a Manager of the
drive) instead of the service account. This is also your route in if the
droplet is gone.

One-time setup on WSL:

1. `rclone config`, then `n` for a new remote named `website-backup`, storage `drive`, scope `drive`, leave client ID and secret blank.
2. Answer **yes** to "Use web browser to automatically authenticate" and sign in as **admin@midlothianfriends.org**.
3. Answer **yes** to "Configure this as a Shared Drive" and pick **website-backup**.
4. Test it: `rclone lsd website-backup:restic` should list `data`, `index`, `keys`, `snapshots`.

Then, with the restic password from 1Password (restic asks for it):

```bash
export RESTIC_REPOSITORY=rclone:website-backup:restic
restic snapshots
restic ls latest /var/www/midlothianfriends/wp-content/uploads
```

To browse it like a folder: `sudo apt install fuse3`, `mkdir -p ~/mnt/backup`,
then `restic mount ~/mnt/backup` and, in a second terminal,
`cd ~/mnt/backup/snapshots/latest`. Press Ctrl-C in the first terminal to
unmount.

## Restoring

Always restore into a scratch folder first, look at what came back, then copy
what you need into place; never restore straight over the live site.

### A file or folder

```bash
mfm-restic restore latest --target /tmp/restore --include /var/www/midlothianfriends/wp-content/uploads/2026/11
ls -R /tmp/restore
```

Use a snapshot ID instead of `latest` for an older day (`mfm-restic snapshots`
lists them). Copy back with `sudo cp -a`, check ownership (`www-data` for
uploads), then `sudo rm -rf /tmp/restore`.

### The database

1. Restore the dump: `mfm-restic restore latest --target /tmp/restore --include /var/backups/mfm-db`
2. Take a fresh dump of the live database first, so you can undo: `sudo mysqldump wordpress > ~/wordpress-before-restore.sql`
3. Load it: `sudo mariadb wordpress < /tmp/restore/var/backups/mfm-db/wordpress.sql`
4. Check the site, then delete both copies.

To pick out a few rows instead, load it into a scratch database
(`sudo mariadb -e 'CREATE DATABASE scratch'`, then load into `scratch`), copy
what you need, and drop it.

The dump is from **MariaDB 11.8**; its first line ("enable the sandbox mode")
is understood only by MariaDB 11 clients, not MySQL.

### A whole new droplet

Use this only if DigitalOcean's own image backups can't help (for example, the
account is lost). Allow an afternoon. The README's "Rebuilding on a new
droplet" has the same steps in more detail.

1. Create an Ubuntu droplet (the release in `inventory/versions.txt`); add your WSL SSH key.
2. Install the stack from the inventory: Apache, php8.5-fpm with the modules in `php-modules.txt`, MariaDB 11, LibreOffice, rclone, certbot; then composer, wp-cli and restic 0.20 in `/usr/local/bin`.
3. On WSL, set up the rclone remote (Browsing, WSL above) and restore the latest snapshot to a folder there, or copy a new service account key and the restic password to the new droplet and restore there.
4. Put back `/etc/apache2`, `/etc/php`, `/etc/letsencrypt`, `/etc/sudoers.d`, `/srv/mfm` and `/var/www/midlothianfriends`, then `/home/peter/.ssh` and Peter's crontab (`/var/spool/cron/crontabs/peter`).
5. Create the database and its user with the name and password in `wp-config.php`, and load the dump.
6. Run `sudo bash /srv/mfm/current/deploy/backup/install.sh` to restart the backups.
7. Point DNS at the new droplet's IP (or move the Reserved IP, if one is set up), then check the site and `sudo certbot renew --dry-run`.

### What a rebuild draws on

Every snapshot also carries:

- **User crontabs** (`/var/spool/cron`), including the wp-cron line.
- **An inventory** in `/var/backups/mfm-db/inventory/`: Ubuntu, PHP, MariaDB, Apache and tool versions (`versions.txt`), manually installed packages (`apt-manual.txt`), all packages (`dpkg-selections.txt`), snaps, PHP modules, and what is in `/usr/local/bin`. Step 2 above installs from these lists.

## Everyday use

### Commands (on the droplet)

| Task | Command |
| --- | --- |
| Run a backup now | `sudo systemctl start mfm-backup.service` |
| Read the last run's log | `sudo journalctl -u mfm-backup -n 50 --no-pager` |
| When it runs next | `systemctl list-timers mfm-backup.timer` |
| Prune and check now | `sudo mfm-backup maintain` |
| Test the phone alert | `sudo mfm-backup test-notify` |
| Show the installed service and timer | `systemctl cat mfm-backup.service mfm-backup.timer` |
| Pause nightly backups | `sudo systemctl disable --now mfm-backup.timer` (`enable --now` to resume) |

`journalctl` needs `sudo`, or add yourself to the `adm` group once:
`sudo usermod -aG adm peter`, then log in again. Run backups through
`systemctl` rather than `sudo mfm-backup`, so a manual run gets the same
settings as the nightly one and shows in the same log.

### Changing settings

Edit `sudo vi /etc/mfm-backup/backup.conf`; the next run picks it up.

| Setting | Default | Meaning |
| --- | --- | --- |
| `KEEP_DAILY`, `KEEP_WEEKLY`, `KEEP_MONTHLY` | 7, 4, 6 | Snapshots kept by the Sunday prune |
| `CHECK_SUBSET` | 5% | Share of stored data re-read each Sunday |
| `NTFY_TOPIC` | your topic | Where alerts go; blank turns alerts off |
| `NTFY_DAILY` | 0 (set to 1 on the droplet) | 1 adds a quiet "OK" every night |

Changing what is backed up, or the time it runs, is a code change: edit
`deploy/backup/` in the repo, push, and run `install.sh` again.

### When something goes wrong

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Alert: step "read wp-config" | WP-CLI could not read `wp-config.php` | `cd /var/www/midlothianfriends && sudo -u www-data wp config get DB_NAME` |
| Alert: step "database dump" | Database down, or login changed | `systemctl status mariadb`; check the DB settings in `wp-config.php` |
| Alert: step "restic backup" or "remove stale locks" | Google unreachable, key revoked, or the service account removed from the drive | `sudo rclone --config /etc/mfm-backup/rclone.conf lsd website-backup:`; check the drive's members |
| Alert mentions a lock | A run was killed mid-way | `mfm-restic unlock`, then run again |
| No nightly OK or Sunday summary | Timer stopped or droplet was off | `systemctl list-timers mfm-backup.timer`; read the log |
| Check reports errors | Damaged data in the repository | Don't prune; run `mfm-restic check --read-data` and get help before changing anything |

Run a test restore every few months (Restoring, The database, step 1, into
`/tmp/restore`); a backup you have never restored from is a hope, not a backup.
