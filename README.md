# Midlothian Friends Meeting website

WordPress theme and plugins for <https://midlothianfriends.org>.
The folders mirror the server's `wp-content`, so a path here is the same path there.

```
wp-content/
  themes/mfm-theme/      phone-first theme (replaces mfm-classic)
  plugins/mfm-docs/      Drive document lists and cached PDF/Word copies (replaces embed-all-shortcode)
  plugins/mfm-mail/      sends WordPress mail through the Gmail API, From records@
site/                    standalone pages and files served from the web root
                         (site/update/ → /update/, site/logo.png → /logo.png)
deploy/
  hooks/pre-receive      build, check and switch a release on push
  link.sh                link themes, plugins and site/ into place
  rollback.sh            switch back to an earlier release
  server-setup.sh        one-time droplet setup (safe to re-run)
  deploy.conf.example    settings, copied to /srv/mfm/deploy.conf
  backup/                nightly restic backup of the droplet (see Backups)
docs/
  backup.md              how the droplet backup works, browsing, restoring
```

Only folders in this repo are managed. Everything else in `wp-content`
(uploads, other plugins, the old theme) and in the web root (WordPress
itself, `.htaccess`, `.well-known`) is never touched.

## How deploying works

```
WSL:  git push droplet main
        │
droplet /srv/mfm/repo.git  ── pre-receive hook
        1. checks out the commit into /srv/mfm/releases/<time>-<commit>/
        2. composer install --no-dev   (only where composer.json exists)
        3. php -l on every PHP file we ship; no site/ name may shadow
           WordPress (wp-*, dotfiles, index.php, xmlrpc.php …)
           └─ any failure: push rejected, live site unchanged
        4. /srv/mfm/current → new release   (one atomic rename)
        5. link.sh: wp-content/themes/<name>, wp-content/plugins/<name>
           and <web root>/<name> for each entry in site/ are links
           into /srv/mfm/current/…
        6. reloads PHP so cached paths refresh
        7. keeps the newest 5 releases
```

A theme folder is linked once it has a `style.css`; a plugin folder once it
has a top-level `.php` file; anything at the top of `site/` always. A real
(non-link) file or folder with the same name is never replaced, so the old
copy keeps running until you move it aside, and links for things no longer
in the live release are removed. `rollback.sh` runs `link.sh` too, and you
can run `/srv/mfm/bin/link.sh` by hand at any time.

Files in a release are read-only to WordPress (owned by your login). A
standalone page must not write files next to itself; keep any data it
writes outside `site/`.

`vendor/` is never committed; the hook builds it on the server. Do commit
`composer.lock`, so the server installs exactly the versions you tested.

## First-time setup

On the droplet (once; re-run after changing anything in `deploy/`):

```bash
scp -r deploy peter@midlothianfriends.org:~/mfm-deploy
ssh peter@midlothianfriends.org 'bash ~/mfm-deploy/server-setup.sh'
```

Then follow the "Remaining manual step" it prints (a sudoers line so the
hook can reload PHP, and checking `RELOAD_CMD` in `/srv/mfm/deploy.conf`).

On WSL:

```bash
git remote add origin  git@github.com:pafarago/mfm-website.git
git remote add droplet peter@midlothianfriends.org:/srv/mfm/repo.git
git push -u origin main
git push droplet main
```

To push to both with one command, make the droplet the first push URL so
a rejected deploy stops before GitHub is updated:

```bash
git remote set-url --add --push origin peter@midlothianfriends.org:/srv/mfm/repo.git
git remote set-url --add --push origin git@github.com:pafarago/mfm-website.git
git push origin main
```

## Everyday use

| Task | Command |
|---|---|
| Deploy | `git push droplet main` |
| Store work without deploying | push any other branch |
| See releases | `ssh … /srv/mfm/bin/rollback.sh --list` |
| Roll back one release | `ssh … /srv/mfm/bin/rollback.sh` |
| Roll back to a named release | `ssh … /srv/mfm/bin/rollback.sh 20261121-153000-abc1234` |
| Deploy log | `ssh … tail -50 /srv/mfm/deploy.log` |
| Relink after moving an old folder aside | `ssh … /srv/mfm/bin/link.sh` |
| Test site email | `cd /var/www/midlothianfriends && sudo -u www-data wp mfm-mail test you@gmail.com` (on the droplet) |

Rolling back changes only what is live, not git. Fix forward with a new
commit, or `git revert`, and push.

## Server paths

| Path | What |
|---|---|
| `/srv/mfm/repo.git` | bare repo you push to |
| `/srv/mfm/releases/` | one folder per deploy |
| `/srv/mfm/current` | link to the live release |
| `/srv/mfm/deploy.conf` | settings |
| `/srv/mfm/deploy.log` | deploy and rollback history |
| `/var/cache/mfm-docs` | document cache used by mfm-docs (www-data only) |
| `/etc/mfm-backup/` | backup settings, restic password, rclone config, service account key (root only) |
| `/usr/local/sbin/mfm-backup` | the backup script (installed from `deploy/backup/`) |
| `/var/backups/mfm-db/wordpress.sql` | last night's database dump (root only) |

## Backups

The full guide, including browsing the repository from Google Drive and WSL,
is [docs/backup.md](docs/backup.md). In short:

Every night at 03:40 UTC (about 10:40 PM Eastern) a systemd timer runs
`mfm-backup` as root. It dumps
the WordPress database (credentials read from `wp-config.php`) and makes a
restic snapshot of:

- `/var/www/midlothianfriends` (WordPress, uploads, `wp-config.php`, `.htaccess`)
- `/srv/mfm` (bare repo, releases, `deploy.conf`)
- `/etc` (Apache, PHP-FPM, sudoers.d, Let's Encrypt, cron, the backup settings)
- `/var/opt/GoogleAPI`, `/home/peter`, `/root`
- `/var/spool/cron` (user crontabs, e.g. the wp-cron line)
- `/var/backups/mfm-db`: the database dump, plus `inventory/` (OS, PHP,
  MariaDB and tool versions, `apt-mark showmanual`, `dpkg --get-selections`,
  `snap list`, `php -m`, what is in `/usr/local/bin`), refreshed every night

The repository is the `restic` folder in the **website-backup** Shared Drive.
rclone signs in as the `website-backup@mfm-website-472810` service account,
which is a Content manager of that drive and of nothing else. Its key is
root-only, unlike the mfm-docs/mfm-mail key that WordPress can read, so a
break-in to WordPress cannot reach the backups. Everything is encrypted with
the restic password; **the only copies of that password are
`/etc/mfm-backup/restic-password` and 1Password.**

On Sundays the script also forgets old snapshots (keeps 7 daily, 4 weekly,
6 monthly), prunes, re-reads 5% of the stored data to verify it, and sends a
summary to ntfy. Any failure sends a high-priority ntfy alert naming the step
that failed. DigitalOcean's own daily droplet backups continue as before.

### Install or update

After pushing (so the files are in `/srv/mfm/current`), on the droplet:

```bash
sudo bash /srv/mfm/current/deploy/backup/install.sh
```

The first time it creates the rclone config, generates the restic password
(save it in 1Password when it pauses), asks for the ntfy topic, initialises
the repository, enables the timer and sends a test alert. Re-running it later
only reinstalls the script and timer; it never replaces the password or
settings. Settings live in `/etc/mfm-backup/backup.conf`.

### Everyday commands (on the droplet)

| Task | Command |
|---|---|
| Run a backup now | `sudo systemctl start mfm-backup.service` |
| Last run's log | `journalctl -u mfm-backup -n 50 --no-pager` |
| Next scheduled run | `systemctl list-timers mfm-backup.timer` |
| Prune + check now | `sudo mfm-backup maintain` |
| Test the ntfy alert | `sudo mfm-backup test-notify` |
| Use restic directly | `sudo bash -c 'set -a; . /etc/mfm-backup/backup.conf; restic snapshots'` |

### Restoring

Restore into a scratch folder first, look, then copy what you need into place.

```bash
sudo bash -c 'set -a; . /etc/mfm-backup/backup.conf
  restic snapshots
  restic restore latest --target /tmp/restore \
      --include /var/backups/mfm-db --include /var/www/midlothianfriends/wp-content/uploads'
```

- **One file or folder:** add `--include <path>`; use a snapshot ID instead of
  `latest` for an older day. `restic ls latest | grep name` finds things.
- **The database:** `/tmp/restore/var/backups/mfm-db/wordpress.sql`. Load it with
  `sudo mariadb <db name> < wordpress.sql` after taking a fresh dump of the
  current one, or into a scratch database to pick out a few rows. The dump
  is from MariaDB 11; its first line is understood only by MariaDB 11
  clients, not MySQL.
- **Theme and plugin code** is in git; push again rather than restoring it.

### Rebuilding on a new droplet

Only when DigitalOcean's own image backups can't help (e.g. the account is
lost). You need the restic password (1Password) and a Google login with
access to the **website-backup** Shared Drive (admin@ is its Manager).

1. **Get at the backups.** On WSL, add an rclone remote `website-backup`
   (type `drive`, signed in as admin@, Shared Drive website-backup), then
   `RESTIC_REPOSITORY=rclone:website-backup:restic restic restore latest
   --target ~/rebuild --include /var/backups/mfm-db`. Read
   `~/rebuild/var/backups/mfm-db/inventory/` for exactly what was installed.
2. **New droplet.** The Ubuntu release in `inventory/versions.txt`; add your
   WSL SSH key; create user `peter` with sudo. If DNS points at a Reserved
   IP, move it to the new droplet; otherwise note the new IP.
3. **Packages.** Install what `inventory/apt-manual.txt` lists (at least
   Apache, php8.5-fpm with the modules in `php-modules.txt`, MariaDB 11,
   LibreOffice, rclone, acl, git), certbot from `snap-list.txt`, and
   composer, wp-cli and restic 0.20 into `/usr/local/bin`
   (`usr-local.txt`).
4. **Restore the rest.** Copy the restic password and a fresh key for the
   `website-backup@` service account (Google Cloud, IAM & Admin, Service
   Accounts, Keys) to the droplet, run `install.sh` from this repo (it sets
   up `/etc/mfm-backup`; answer the ntfy prompt), then
   `restic restore latest --target /tmp/rebuild` and copy back, with
   `sudo cp -a`: `/etc/apache2`, `/etc/php`, `/etc/letsencrypt`,
   `/etc/sudoers.d`, `/srv/mfm`, `/var/www/midlothianfriends`,
   `/var/opt/GoogleAPI`, `/home/peter/.ssh`, and peter's crontab from
   `/var/spool/cron/crontabs/peter` (`crontab` it back in).
5. **Database.** Create the database and its user with the name and
   password in `wp-config.php`, then load `wordpress.sql` with `mariadb`.
6. **Bring it up.** `sudo systemctl restart php8.5-fpm apache2`; check the
   site; `sudo certbot renew --dry-run`; push once from WSL
   (`git push droplet main`) to confirm deploys; run a backup
   (`sudo systemctl start mfm-backup.service`).
7. **DNS.** If the IP changed, update the A records for midlothianfriends.org
   and www.

Test a restore now and then; a backup you have never restored from is a hope,
not a backup.

## Email (mfm-mail)

WordPress has no local mail server, and DigitalOcean blocks the mail ports
(25, 465, 587) on droplets, so MFM Mail sends over HTTPS instead. WordPress
builds each message as usual; MFM Mail hands the finished message to the
Gmail API, signed in with the mfm-docs service account acting as
admin@midlothianfriends.org. Every message goes out From
`records@midlothianfriends.org`; a different From set by a form or plugin
becomes the Reply-To. Gmail adds the DKIM signature, so SPF, DKIM and DMARC
pass.

What it depends on (set up 24 Nov 2026):

| Where | Setting |
|---|---|
| Droplet | key file `/var/opt/GoogleAPI/google-service-account.json`, `root:www-data`, mode 640 |
| Cloud Console, project mfm-website-472810 | Gmail API enabled |
| Admin console → Security → API controls → Domain Wide Delegation | the service account's client ID, scope `https://www.googleapis.com/auth/gmail.send` only |
| Gmail as admin@ → Settings → Accounts → Send mail as | records@midlothianfriends.org |

`wp mfm-mail test you@gmail.com --debug` sends a test and shows each step
and Google's answers. Failures are logged with the prefix `mfm-mail:` in the
PHP error log. `MFM_MAIL_FROM`, `MFM_MAIL_FROM_NAME`, `MFM_MAIL_ACT_AS` and
`MFM_MAIL_KEY_FILE` can be overridden in `wp-config.php`.

## Documents (mfm-docs)

Settings → MFM Docs lists the Drive folders shown under `/docs/…`, the
service account address each folder must be shared with, sync status and a
**Refresh documents now** button. `wp mfm-docs status` and `wp mfm-docs sync`
do the same from the shell.

Syncing runs from WordPress cron every 5 minutes. WordPress cron only fires
when someone visits, so add a real cron entry on the droplet (`crontab -e`):

```
*/5 * * * * curl -fsS -o /dev/null https://midlothianfriends.org/wp-cron.php
```

Cached copies live in `/var/cache/mfm-docs` (www-data only, outside the web
root). Deleting them is always safe; they are rebuilt when needed.

How the lists read Drive:

- **Titles** are the file names, tidied. Leading sort numbers (`1.0 `,
  `2.1 `, `4) `, `0 `) order the list but are not shown, so
  `0 Handbook Overview & Content` lists first as "Handbook Overview & Content".
  A leading year (`2019 Minutes`) is kept.
- **One row per document.** Files with the same name apart from the extension
  share a row. A Google Doc wins over a PDF or Word file of the same name (its
  PDF is exported again after every edit); otherwise a PDF wins over Word.
  Clicking the title or the PDF button opens the PDF.
- **"Updated <date>"** shows only for changes on or after
  `MFM_DOCS_UPDATED_SINCE` (default `2025-10-01`, overridable in
  `wp-config.php`); older documents show "From archives".
- **Order** is A–Z by name unless a folder's Drive **Description** holds a
  line `sort: date-desc` (newest first) or `sort: date-asc` (oldest first).
  Sub-folders inherit it until one has its own line; `sort: name` switches
  back to A–Z. Dates come from the name (`2025-10-02`, `10-2-2025`,
  `10/2/2025`, `October 2, 2025`, `2 Oct 2025`, `Oct 2025`, or a year);
  items without one come last, A–Z. Changes show after the next sync.
- **The ? button** on every folder page opens a small menu: *How to use this
  page* (text editable in Settings → MFM Docs → Help and feedback), *Send
  feedback to MFM* (a form at `/docs/feedback/` that emails the address set
  there, records@ by default, through MFM Mail; a nonce, a hidden field, a
  3-second minimum and 5 messages an hour per visitor keep spam out) and
  *Return to Home page*. Its subject starts with `[MFM Feedback]`. Cancel
  returns to the page the visitor came from (or Home), never to the form.
- **Contact form:** put `[mfm_contact]` on a page (the Contact page). Name,
  email (both required), "What's this about?" (Request the Zoom link,
  General question, Website or Handbook, Something else) and a message
  (optional for a Zoom request). Everything goes to admin@ with the subject
  `[MFM Contact: Zoom link|General question|Website|Other] <name>`, so Gmail
  filters can forward each kind; Reply-To is the visitor. Same spam
  protection as the feedback form. A link to `/contact/?topic=zoom` opens it
  with the Zoom request chosen.
- **Confirm News Email** (`/news-confirm/`): the page the Approve/Reject
  buttons in MFM News review emails open. It asks the MFM News Apps Script
  server to server; needs `MFM_NEWS_WEBAPP` and `MFM_NEWS_KEY` in
  wp-config.php (see apps-script/mfm-news/README.md).

## Cutover from mfm-classic / embed-all-shortcode

1. Push; check the log shows `linked themes/mfm-theme` and `linked plugins/mfm-docs`.
2. Activate **MFM Docs**. In Settings → MFM Docs check every status line is ✔,
   click **Refresh documents now**, and open each folder's **View** link.
3. Add the cron line above.
4. Preview **MFM Theme** (Appearance → Themes → Live Preview), assign the menu
   to **Main menu**, then **Activate & Publish**.
5. Deactivate **Embed All Shortcode**. Old `/embed?id=…` links now redirect
   to `/docs/…`, and `[embed-all]` / `[mfm_doc]` in pages keep working.
6. In Appearance → Menus, change the Handbook and Public Documents links to
   `/docs/handbook/` and `/docs/public-documents/`.
7. After a week: delete `wp-content/themes/mfm-classic`,
   `wp-content/plugins/embed-all-shortcode`, `wp-content/uploads/embedall-cache`
   and the `.htaccess` rule that protected that cache.
