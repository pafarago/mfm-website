# MFM News

Approve once: a message emailed to **mfm-news@midlothianfriends.org** by a
manager or owner of the Quaker Town Crier group is sent to the group and
posted in the website's News category, after its sender clicks Approve.
The comment at the top of `Code.js` describes it in full.

Messages that should not go on the website (directory@ and so on) are sent
straight to their group as before; the script never sees them.

## Setup (once)

1. **Admin console:** add `mfm-news@` and `mfm-news-reply@` as aliases of
   admin@ (Directory → Users → admin → Add alternate emails).
2. **admin@'s Gmail:** Settings → Accounts → Send mail as → Add another
   address: name "Midlothian Friends Meeting News", address
   `mfm-news@midlothianfriends.org`, "Treat as an alias" ticked.
3. **WordPress:** user `qtc-publisher` (Author) with an application password.
4. **Apps Script**, signed in as admin@: one project with `Code.js` (as
   Code.gs) and `appsscript.json` (Project Settings → Show
   "appsscript.json"), or `clasp push` from this folder.
5. **Deploy → New deployment → Web app**: Execute as *Me*, Who has access
   *Anyone*. Copy the /exec URL.
6. **Script properties** (all required): `GROUP`, `POST`, `WP_URL`,
   `WP_USER`, `WP_APP_PASSWORD`, `API_KEY`. `GROUP` is quaker-town-crier@
   or an existing test-…@ group; `POST` is ON, DRAFT or OFF, and ON is
   allowed only with quaker-town-crier@ and https://midlothianfriends.org.
   `API_KEY` is a random string (`openssl rand -hex 24`) that also goes in
   the site's wp-config.php, with the web app URL from step 5:
   `define( 'MFM_NEWS_WEBAPP', 'https://script.google.com/macros/s/…/exec' );`
   `define( 'MFM_NEWS_KEY', '<API_KEY>' );`
7. Run `testSetup` (approve the permissions) and read the log, then run
   `installTriggers`.

After changing the code: Deploy → Manage deployments → edit → Version: New
version, so the website's calls use it. The /exec URL stays the same.

## How it behaves

- Checked every 10 minutes; one review email per message, to its sender:
  "Approval required for <subject>".
- Replies (In-Reply-To, or a subject starting "Re:"), automatic mail and mail
  from anyone who is not a manager or owner of `GROUP` are ignored.
- Approve and Reject buttons open the website's Confirm News Email page
  (`/news-confirm/`, mfm-docs plugin), which needs one more click (Confirm).
  The website asks this script server to server, so the visitor's browser
  never opens script.google.com (several signed-in Google accounts used to
  break Apps Script pages), so mail scanners that open links can't decide
  anything. The first decision counts; the page says so on later visits.
- Approved messages go to `GROUP` from "Midlothian Friends Meeting News"
  <mfm-news@>, Reply-To mfm-news-reply@ and the author. The website post
  (published, draft or none, as `POST` says) is titled with the subject;
  pictures and attachments go to the Media Library.
- Mondays around 8 AM, admin@ gets a list (with Approve/Reject links) of
  messages waiting more than 48 hours. No list when nothing is waiting.
- Every message and decision is a row in the "MFM News log" Sheet in
  admin@'s Drive (created on first use; its ID is in `LOG_SHEET_ID`).
- If a required setting is missing or wrong, nothing is sent or posted,
  admin@ gets one email naming the problem, and the pages say so.
- If something fails, admin@ gets one email about it.
