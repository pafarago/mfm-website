# MFM News

An owner or manager of an MFM group writes a finished message in their own
mail and sends it to one of these addresses. Within about 10 minutes it goes
to the group from that domain address, with replies going to the editor.
There is no review step: **a message sent here goes out.** The editor then gets
a "Sent" note.

| Send to | Goes to group | Title readers see | Website |
|---|---|---|---|
| `mfm-news@` | `quaker-town-crier@` | Midlothian Friends Meeting News | posted in News |
| `mfm-directory@` | `directory@` | Midlothian Friends Directory News | not posted |
| `mfm-test@` | `test-news@` | Midlothian Friends Meeting Test | saved as a draft |

The table is the `ROUTES` script property. On one line, entries separated by
semicolons:

```
mfm-news@ | quaker-town-crier@ | Midlothian Friends Meeting News | publish ; mfm-directory@ | directory@ | Midlothian Friends Directory News | off ; mfm-test@ | test-news@ | Midlothian Friends Meeting Test | draft
```

The last field is `publish`, `draft` or `off`. A test-… group can't be
`publish`.

## Setup (once)

1. **Admin console:** add each address (`mfm-news@`, `mfm-directory@`,
   `mfm-test@`) as an alias of admin@ (Directory → Users → admin → Add
   alternate emails). An address can't be the name of a group.
2. **admin@'s Gmail:** Settings → Accounts → Send mail as → Add another
   address, for each one, with its title as the name and "Treat as an alias"
   ticked.
3. **Groups:** admin@ must be an owner or manager of each group, and owners
   and managers must be allowed to post. Everyone who will send must be an
   owner or manager too, under the address they send from. "No email" for
   admin@ and clerk@ is fine. Under "Post replies to", don't pick a setting
   that overrides the editor's address.
4. **WordPress:** user `qtc-publisher` (Author) with an application password.
5. **Apps Script**, signed in as admin@: `clasp push` from this folder.
6. **Script properties:** `ROUTES`, `WP_URL`, `WP_USER`, `WP_APP_PASSWORD`.
7. Run `testSetup` and read the log. It sends nothing. "May send" should list
   every editor, and clerk@ if the Clerk will send. Then run
   `installTriggers`.

To add an address later: steps 1 to 3 for it, one more entry in `ROUTES`, and
`testSetup`. No code changes.

`clasp push` takes effect at the next 10-minute check. There is no separate
deployment for sending mail.

## How it behaves

- **Who may send:** owners and managers of that group, from the address that
  is in the group. Dots and "+something" in Gmail addresses don't matter, as
  in the roster project. Gmail must also have confirmed the sender (DMARC, or DKIM
  or SPF for domains without it), so a forged From line isn't enough.
- **Never sent on:** mail from admin@ and its aliases (admin@ gets an alert),
  automatic mail, and mail from anyone else (ignored).
- **Notes to the editor**, each naming the subject, sender, time received,
  address and group:
  - *Sent:* it was emailed, when, and the website link if it was posted.
  - *Not sent:* why. They aren't an owner or manager of that group, or the
    message is a reply, is empty, has no subject, or is addressed to two of
    the addresses at once. To correct and resend, start a new message; don't
    reply or forward.
  - *Delayed:* it hasn't gone after an hour; no need to send it again.
  - *Problem:* it may or may not have gone; wait to hear from admin@.
- **Each message is sent at most once.** It is marked as handled before
  sending. If sending fails or is cut off, admin@ gets an alert, the editor
  gets a *Problem* note, and the script doesn't try again. Failures before that point are retried every 10
  minutes for up to 7 days.
- **Website:** the post is titled with the subject; pictures and attachments
  go to the Media Library. A corrected copy sent later makes a second post.
- **Log:** every message is a row in the "MFM News log" Sheet in admin@'s
  Drive. "Decided at" is when it was sent. Status is sent, failed, or check
  (look in Sent to see whether it went). "Decided by", and the statuses
  approved, rejected and pending, are from the version with a review step.
- **Alerts** go straight into admin@'s Inbox, From "MFM Alerts" <noreply@>,
  with subjects starting `[MFM News]` and then the mailing's subject. They
  give the same details as the notes, plus the Gmail ID used in the log. Brief Google errors aren't reported;
  an hour of failures is, once, and again when it recovers.

## The old review step

Until 26 Dec 2026 the sender approved each message through the website's
Confirm News Email page (`/news-confirm/`, mfm-docs plugin). That page now
only says approval is no longer used. It still asks this script's web app,
so `API_KEY` stays until the page is removed from mfm-docs.
