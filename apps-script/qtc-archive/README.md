# QTC archive (one-off)

Imports the Quaker Town Crier issues that the old email-merge script sent
from clerk@ into the website's News, one post per issue, dated when sent.
It reads admin@'s copies of those emails.
See the comment at the top of `Code.js`.

1. Signed in as **admin@**: script.google.com → New project "QTC archive".
   Paste `Code.js` into Code.gs and `appsscript.json` over the manifest
   (Project Settings → Show "appsscript.json").
2. Script properties: `WP_URL`, `WP_USER`, `WP_APP_PASSWORD` (the same
   qtc-publisher values as MFM News). Optional `FROM_DATE` / `TO_DATE`
   (YYYY-MM-DD; default 2025-11-14 to 2026-11-04).
3. Run `dryRun`, read the log, especially any "CHECK these links" lines:
   the copy sent to admin@ may contain links personal to admin@.
4. Run `importAll`. If it stops for time, run it again; posted issues are
   skipped.
5. Delete the project.
