/**
 * MFM News: sends an editor's message to an MFM group from a domain address.
 *
 * An owner or manager of the group writes a finished message in their own
 * mail and sends it to one of the addresses in ROUTES, such as mfm-news@ (all
 * are aliases of admin@). Within 10 minutes this script sends the message to
 * that address's group. It comes from the address and title in ROUTES, e.g.
 * "Midlothian Friends Meeting News" <mfm-news@>, with replies to the editor,
 * and is posted in the website's News category if the route says so. There is
 * no review step: a message sent to these addresses goes out. The editor then
 * gets a "Sent" note, or a note saying why it wasn't sent.
 *
 * Runs as admin@midlothianfriends.org on a time trigger. Every message sent is
 * logged in the "MFM News log" Sheet in admin@'s Drive.
 *
 * Required script properties (Project Settings → Script properties):
 *   ROUTES           one entry per address, separated by semicolons (or new
 *                    lines): address | group | title | website, e.g.
 *                      mfm-news@ | quaker-town-crier@ | Midlothian Friends Meeting News | publish ;
 *                      mfm-directory@ | directory@ | Midlothian Friends Directory News | off ;
 *                      mfm-test@ | test-news@ | Midlothian Friends Meeting Test | draft
 *                    website is publish, draft or off. publish is refused for a
 *                    test-… group and unless WP_URL is the real website. Each
 *                    address must be under "Send mail as" in admin@'s Gmail.
 *   WP_URL           https://midlothianfriends.org
 *   WP_USER          qtc-publisher (WordPress user, Author role)
 *   WP_APP_PASSWORD  its application password
 * Optional:
 *   API_KEY          shared with the website (MFM_NEWS_KEY in wp-config.php);
 *                    only for the old Confirm News Email page (see doGet)
 * If a required setting is missing or wrong, nothing is sent or posted and
 * admin@ is told.
 *
 * Kept by the script: LOG_SHEET_ID, SEEN_IDS, RETRYING, SENDING, SETUP_ERROR,
 * FAILING_SINCE, FAIL_ALERTED.
 *
 * Run by hand from the editor:
 *   testSetup        checks every setting and prints what it found; sends nothing
 *   installTriggers  checks mail every 10 minutes
 *   testAlert        puts a test alert in admin@'s Inbox
 */

var VERSION = '2026-12-26b';

var DOMAIN = 'midlothianfriends.org';
var LIVE_SITE = 'midlothianfriends.org';
var ALERT_NAME = 'MFM Alerts';
var ALERT_FROM = 'noreply@midlothianfriends.org';
var LOOK_BACK = 'newer_than:7d';
var ALERT_AFTER_MIN = 60;          // tell admin@ when something has kept failing this long
var KEEP_IDS = 400;                // a script property holds at most 9 KB
var TZ = 'America/New_York';
var LOG_HEADERS = ['Received', 'Name', 'Email', 'Subject', 'Status', 'Decided by', 'Decided at', 'Website', 'Gmail ID', 'Group'];

/* ------------------------------------------------------------- settings */

/**
 * The settings, checked. Throws an Error naming the problem when one is
 * missing or wrong. routes is a list of {address, group, title, post}, post
 * being 'publish', 'draft' or 'off'.
 */
var config_cache_ = null;
function config_() {
  if (config_cache_) return config_cache_;
  var p = PropertiesService.getScriptProperties();
  var get = function (k) { return (p.getProperty(k) || '').trim(); };
  var missing = ['ROUTES', 'WP_URL', 'WP_USER', 'WP_APP_PASSWORD'].filter(function (k) { return !get(k); });
  if (missing.length) throw new Error('Missing script propert' + (missing.length > 1 ? 'ies: ' : 'y: ') + missing.join(', '));

  var wpUrl = get('WP_URL').replace(/\/+$/, '');
  var host = (wpUrl.match(/^https?:\/\/([^\/:]+)/i) || [])[1];
  if (!host) throw new Error('WP_URL must be a web address like https://' + LIVE_SITE);
  var liveSite = host.toLowerCase().replace(/^www\./, '') === LIVE_SITE;

  var routes = parseRoutes_(get('ROUTES'), liveSite);
  var sendAs = sendAs_();
  routes.forEach(function (r) {
    checkGroup_(r.group);
    if (sendAs.indexOf(r.address) < 0) {
      throw new Error('ROUTES: ' + r.address + ' is not under "Send mail as" in admin@\'s Gmail (Settings → Accounts)');
    }
  });

  config_cache_ = {
    routes: routes,
    own: [me_()].concat(sendAs),
    wpUrl: wpUrl,
    auth: 'Basic ' + Utilities.base64Encode(get('WP_USER') + ':' + get('WP_APP_PASSWORD'))
  };
  return config_cache_;
}

function parseRoutes_(spec, liveSite) {
  var seen = {};
  var full = function (a) {
    a = a.toLowerCase();
    if (/@$/.test(a)) a += DOMAIN;
    if (!/^[a-z0-9._-]+@[a-z0-9.-]+$/.test(a) || a.split('@')[1] !== DOMAIN) {
      throw new Error('ROUTES: "' + a + '" is not a ' + DOMAIN + ' address');
    }
    return a;
  };
  var routes = spec.split(/[;\n]+/).map(function (s) { return s.trim(); }).filter(String).map(function (entry) {
    var f = entry.split('|').map(function (s) { return s.trim(); });
    if (f.length !== 4 || !f.every(String)) {
      throw new Error('ROUTES entry "' + entry + '" should look like: address@ | group@ | Title | publish (or draft, off)');
    }
    var r = { address: full(f[0]), group: full(f[1]), title: f[2], post: f[3].toLowerCase() };
    if (['publish', 'draft', 'off'].indexOf(r.post) < 0) {
      throw new Error('ROUTES: "' + f[3] + '" for ' + r.address + ' must be publish, draft or off');
    }
    if (seen[r.address]) throw new Error('ROUTES lists ' + r.address + ' twice');
    seen[r.address] = true;
    if (r.post === 'publish' && (/^test-/.test(r.group) || !liveSite)) {
      throw new Error('ROUTES: publish for ' + r.address + ' is allowed only with a real (not test-…) group and WP_URL https://' +
        LIVE_SITE + '. Use draft or off.');
    }
    return r;
  });
  if (!routes.length) throw new Error('ROUTES has no entries');
  routes.forEach(function (r) {
    if (seen[r.group]) throw new Error('ROUTES: ' + r.group + ' can\'t be both a group and one of the addresses');
  });
  return routes;
}

/**
 * Throws if the group doesn't exist. Any other failure (Google's servers
 * having a bad moment) is marked transient, so it isn't reported as a setup
 * problem. A group found to exist is remembered for 6 hours.
 */
function checkGroup_(email) {
  var cache = CacheService.getScriptCache();
  if (cache.get('group:' + email)) return;
  try {
    AdminDirectory.Groups.get(email);
  } catch (e) {
    if (/not found|404|does not exist/i.test(e.message)) {
      throw new Error('ROUTES: ' + email + ' is not an existing group (' + e.message + ')');
    }
    throw transient_('Looking up ' + email + ' failed: ' + e.message);
  }
  cache.put('group:' + email, '1', 21600);
}

/** The addresses under "Send mail as" in admin@'s Gmail. */
function sendAs_() {
  var list;
  try {
    list = Gmail.Users.Settings.SendAs.list('me').sendAs || [];
  } catch (e) {
    throw transient_('Reading admin@\'s "Send mail as" list failed: ' + e.message);
  }
  return list.map(function (s) { return s.sendAsEmail.toLowerCase(); });
}

function transient_(message) {
  var e = new Error(message);
  e.transient = true;
  return e;
}

/* ------------------------------------------------------------ entry points */

/** Every 10 minutes: sends new messages to their groups. */
function checkMail() {
  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(1000)) return;
  } catch (e) {
    checkFailed_(e);
    return;
  }
  try {
    var cfg = config_();
    clearSetupError_();
    reportInterrupted_(cfg);
    check_(cfg);
    checkSucceeded_();
  } catch (e) {
    if (/^(ROUTES|WP_URL|Missing script propert)/.test(e.message) && !e.transient) setupError_(e);
    else checkFailed_(e);
  } finally {
    lock.releaseLock();
  }
}

function check_(cfg) {
  var seen = loadJson_('SEEN_IDS', []);
  var retrying = loadJson_('RETRYING', {});
  var found = {};   // Gmail id → the routes it was addressed to
  var order = [];
  cfg.routes.forEach(function (r) {
    listMessages_('(to:' + r.address + ' OR deliveredto:' + r.address + ') ' + LOOK_BACK).reverse().forEach(function (id) {
      if (seen.indexOf(id) >= 0) return;
      if (!found[id]) {
        found[id] = [];
        order.push(id);
      }
      found[id].push(r);
    });
  });
  if (!order.length) return;

  order.forEach(function (id) {   // oldest first within each address
    var finish = function () {
      seen.push(id);
      delete retrying[id];
      saveJson_('SEEN_IDS', seen.slice(-KEEP_IDS));
      saveJson_('RETRYING', retrying);
    };
    var about = {};   // handle_ puts the verified message's details here
    try {
      var old = loadRecord_(id);
      if (!old) handle_(cfg, id, found[id], finish, about);
      else if (old.status === 'sending') interrupted_(cfg, id, old);
      if (seen.indexOf(id) < 0) finish();
    } catch (e) {
      console.error('Message ' + id + ': ' + (e.stack || e));
      if (seen.indexOf(id) >= 0) return;   // already sent (or given up on) and reported
      // Nothing was sent: try again next time, and tell admin@ if it goes on.
      var t = retrying[id] || { since: Date.now() };
      if (!t.told && Date.now() - t.since >= ALERT_AFTER_MIN * 60e3) {
        t.told = true;
        alert_('delayed: ' + (about.rec ? about.rec.subject : 'a message to ' + found[id][0].address),
          'This message has not been sent yet:\n\n' + details_(about.rec, found[id][0], id) +
          '\n\nThe last error was:\n' + e.message + '\n\nThe script keeps trying every 10 minutes for 7 days. ' +
          (about.rec ? 'The editor has been told.' : 'The editor has not been told, because the script could not read who sent it.') +
          ' Details are in the script\'s Executions log.');
        if (about.rec) {
          note_(found[id][0], about.rec, 'Delayed', 'Your message has not gone out yet because of a technical problem. MFM News is still ' +
            'trying, so there is no need to send it again. You will get another note when it has been sent.');
        }
      }
      retrying[id] = t;
      saveJson_('RETRYING', retrying);
    }
  });
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['checkMail', 'mondayDigest', 'renewWatch'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkMail').timeBased().everyMinutes(10).create();
  console.log('checkMail every 10 minutes.');
}

function testSetup() {
  console.log('MFM News ' + VERSION + ', running as ' + me_());
  var cfg;
  try {
    cfg = config_();
  } catch (e) {
    console.error('SETUP PROBLEM: ' + e.message);
    return;
  }
  clearSetupError_();
  cfg.routes.forEach(function (r) {
    var may = managersOf_(r.group);
    console.log(r.address + ' → ' + r.group + ', from "' + r.title + '", website: ' + r.post +
      '\n  May send: ' + (may.filter(function (a) { return cfg.own.indexOf(a) < 0; }).join(', ') || 'NOBODY yet') +
      (may.indexOf(me_()) < 0 ? '\n  PROBLEM: admin@ is not an owner or manager of ' + r.group + ', so it may not be able to post there' : ''));
  });
  var u = wp_(cfg, 'get', '/wp/v2/users/me?context=edit');
  console.log('WordPress: ' + u.username + ' (' + (u.roles || []).join(', ') + '), News category id ' + categoryId_(cfg));
  console.log('Log: ' + log_().getParent().getUrl());
}

/* --------------------------------------------------------- one message */

/**
 * Sends one message, or skips or refuses it. finish() marks it as dealt with;
 * it is called BEFORE sending, so a failure can never send a message twice.
 * Throws only while nothing has been sent and it is safe to try again.
 * about.rec is filled in once the sender is known to be a real editor.
 */
function handle_(cfg, id, routes, finish, about) {
  var m = Gmail.Users.Messages.get('me', id, {
    format: 'metadata',
    metadataHeaders: ['From', 'Subject', 'In-Reply-To', 'Auto-Submitted', 'Precedence', 'Authentication-Results']
  });
  var h = headers_(m.payload);
  var from = sender_(m.payload);
  var subject = (h['subject'] || '').trim();
  var rec = { id: id, from: from || h['from'] || '', name: name_(h['from'] || ''), subject: subject || '(no subject)',
    received: Number(m.internalDate), status: 'sending', group: routes[0].group };
  var skip = function (why) { console.log('Skipped ' + id + ' from ' + (from || h['from']) + ' (' + why + '): ' + subject); };

  if (h['auto-submitted'] && h['auto-submitted'].toLowerCase() !== 'no') return skip('automatic');
  if (/^(bulk|junk|list|auto_reply)$/i.test((h['precedence'] || '').trim())) return skip('automatic');
  if (!from) return skip('unclear From line');
  if (has_(cfg.own, from)) {
    skip('sent from admin@ or an alias');
    alert_('not sent: ' + rec.subject,
      'This message was not sent, because messages from admin@ and its aliases are never sent on. Please send it from your ' +
      'personal address.\n\n' + details_(rec, routes[0], id));
    return;
  }
  var isEditor = cfg.routes.some(function (r) { return has_(managersOf_(r.group), from); });
  if (!isEditor) return skip('not an owner or manager of any group in ROUTES');
  if (!genuine_(m.payload, from)) {
    skip('failed sender check');
    alert_('not sent, sender not verified: ' + rec.subject,
      'This message was not sent, because Gmail could not confirm that it really came from ' + from + '. It may be a forgery. ' +
      'If it is genuine, ask the sender to send it again from their usual mail program. The sender has not been told.\n\n' +
      details_(rec, routes[0], id));
    return;
  }

  // From here on the sender is a known editor, so tell them why something isn't sent.
  about.rec = rec;
  var refuse = function (why) {
    skip(why);
    finish();
    note_(routes[0], rec, 'Not sent', 'Your message was not sent to anyone. ' + why);
  };
  if (h['in-reply-to'] || /^\s*(re|aw|sv)\s*:/i.test(subject)) {
    return refuse('It looks like a reply. Please start a new message, copy your text into it, and send that.');
  }
  if (!subject) return refuse('It has no subject. Please add one and send it again.');
  if (routes.length > 1) {
    return refuse('It was addressed to ' + routes.map(function (r) { return r.address; }).join(' and ') +
      '. Please send it to one of them at a time.');
  }
  var route = routes[0];
  if (!has_(managersOf_(route.group), from)) {
    return refuse('Only owners and managers of ' + route.group + ' can send to it, and ' + from + ' isn\'t one of them.');
  }

  var msg = load_(id);
  if (!plain_(msg.html) && !Object.keys(msg.inline).length && !msg.attachments.length) return refuse('It is empty.');
  send_(cfg, route, msg, rec, finish);
}

function send_(cfg, route, msg, rec, finish) {
  var p = PropertiesService.getScriptProperties();
  saveRecord_(rec);
  p.setProperty('SENDING', rec.id);
  finish();

  try {
    GmailApp.sendEmail(route.group, rec.subject, plain_(msg.html), {
      from: route.address,
      name: route.title,
      replyTo: rec.from,
      htmlBody: msg.html,
      inlineImages: msg.inline,
      attachments: msg.attachments
    });
  } catch (e) {
    console.error('Sending ' + rec.id + ': ' + (e.stack || e));
    rec.status = 'failed';
    log_try_(rec);
    p.deleteProperty('SENDING');
    alert_('FAILED: ' + rec.subject,
      'Sending this message failed:\n\n' + details_(rec, route, rec.id) + '\n\nThe error was:\n' + e.message +
      '\n\nThe script does not try again, so that nobody gets it twice. Look in admin@\'s Sent folder to be sure it did not go out, ' +
      'then tell the editor whether to send it again. The editor has been asked to wait for you.');
    note_(route, rec, 'Problem', WAIT);
    return;
  }
  rec.status = 'sent';
  rec.decidedAt = Date.now();
  rec.website = route.post === 'off' ? 'not posted (off)' : '';
  log_try_(rec);
  console.log('Sent "' + rec.subject + '" from ' + rec.from + ' to ' + route.group);

  var web = 'It was not posted on the website; messages to ' + route.address + ' are only emailed.';
  if (route.post !== 'off') {
    try {
      var post = publish_(cfg, msg, rec, route.post);
      if (route.post === 'draft') {
        rec.website = 'draft: ' + cfg.wpUrl + '/wp-admin/post.php?post=' + post.id + '&action=edit';
        web = 'It was saved as a draft on the website, which only its administrators can see.';
      } else {
        rec.website = post.link;
        web = 'It is also on the News page of the website:\n' + post.link;
      }
    } catch (e) {
      console.error('Website post for ' + rec.id + ': ' + (e.stack || e));
      rec.website = 'FAILED: ' + e.message;
      web = 'It could not be posted on the website. admin@ has been told and will add it, so please don\'t send it again.';
      alert_('emailed, but not on the website: ' + rec.subject,
        'This message was emailed to the group, but posting it on the website failed:\n\n' + details_(rec, route, rec.id) +
        '\n\nThe error was:\n' + e.message + '\n\nAdd it to News by hand in wp-admin. The email went out normally.');
    }
    log_try_(rec);
  }
  p.deleteProperty('SENDING');
  note_(route, rec, 'Sent', 'Your message was emailed to ' + route.group + ' on ' + when_(rec.decidedAt) + '.\n\n' + web);
}

var WAIT = 'There was a problem while sending your message, and it may or may not have gone out. Please don\'t send it again yet. ' +
  'admin@ has been told, and will check and let you know.';

/** Saves the log row. The message has gone by now, so a Sheet problem is reported, not thrown. */
function log_try_(rec) {
  try {
    saveRecord_(rec);
  } catch (e) {
    console.error('Log row for ' + rec.id + ' (' + rec.status + '): ' + e.message);
  }
}

/** If a run was cut off in the middle of sending or posting, tells admin@ and the editor. */
function reportInterrupted_(cfg) {
  var p = PropertiesService.getScriptProperties();
  var id = p.getProperty('SENDING');
  if (!id) return;
  interrupted_(cfg, id, loadRecord_(id));
  p.deleteProperty('SENDING');
}

function interrupted_(cfg, id, rec) {
  var route = rec && cfg.routes.filter(function (r) { return r.group === rec.group; })[0];
  if (rec && rec.status === 'sent') {   // the email went; the website step was cut off
    var done = !!rec.website;           // only the note was left to do
    if (!done) {
      rec.website = 'check';
      log_try_(rec);
      alert_('emailed, but check the website: ' + rec.subject,
        'This message was emailed to the group, but the script was interrupted while posting it on the website:\n\n' +
        details_(rec, route, id) + '\n\nLook in News in wp-admin, and add it by hand if it is missing.');
    }
    if (route) {
      note_(route, rec, 'Sent', 'Your message was emailed to ' + rec.group + ' on ' + when_(rec.decidedAt) + '.' +
        (done ? '' : '\n\nIt may not be on the website yet. admin@ has been told, so please don\'t send it again.'));
    }
    return;
  }
  if (rec) {
    rec.status = 'check';
    log_try_(rec);
  }
  alert_('check whether this went out: ' + (rec ? rec.subject : 'Gmail message ' + id),
    'The script was interrupted while sending this message:\n\n' + details_(rec, route, id) +
    '\n\nLook in admin@\'s Sent folder. If it is there, it went to the group, but it may be missing from News on the website. ' +
    'If it is not there, ask the editor to send it again. The script does not try again by itself. ' +
    (route ? 'The editor has been asked to wait for you.' : 'The editor has not been told.'));
  if (route) note_(route, rec, 'Problem', WAIT);
}

/** Which mailing a note or alert is about. rec or route may be missing; id is given for admin@ only. */
function details_(rec, route, id) {
  var lines = [];
  if (rec) {
    lines.push('Subject: ' + rec.subject);
    lines.push('From: ' + (rec.name ? rec.name + ' <' + rec.from + '>' : rec.from));
    lines.push('Received: ' + when_(rec.received));
  }
  if (route) {
    lines.push('Sent to: ' + route.address);
    lines.push('For group: ' + route.group);
  } else if (rec && rec.group) {
    lines.push('For group: ' + rec.group);
  }
  if (id) lines.push('Gmail ID: ' + id + ' (as in the MFM News log)');
  return lines.join('\n');
}

/** A short note to the editor about their message, e.g. "Sent: <subject>". Never throws. */
function note_(route, rec, what, body) {
  try {
    GmailApp.sendEmail(rec.from, what + ': ' + rec.subject,
      body + '\n\nYour message:\n' + details_(rec, route) + '\n\nQuestions? Reply to this note, which goes to admin@' + DOMAIN + '.',
      { from: route.address, name: 'MFM News', replyTo: 'admin@' + DOMAIN });
  } catch (e) {
    console.error(what + ' note to ' + rec.from + ': ' + e.message);
  }
}

/* ---------------------------------------------------- who sent it, really */

/** The address in the From line, or '' unless there is exactly one, plainly written. */
function sender_(payload) {
  var all = (payload.headers || []).filter(function (x) { return x.name.toLowerCase() === 'from'; });
  if (all.length !== 1) return '';
  var s = all[0].value.replace(/"(?:\\.|[^"\\])*"/g, '').trim();   // drop quoted names, which may hold anything
  var m = s.match(/^[^<>()]*<([^<>\s,]+@[^<>\s,]+)>$/) || s.match(/^([^<>()\s,]+@[^<>()\s,]+)$/);
  return m ? m[1].toLowerCase() : '';
}

/**
 * Whether Gmail confirmed the sender's domain when the message arrived. Uses
 * only the first Authentication-Results header, the one Gmail added. Mail
 * between two accounts in our own domain may have none; mail from outside
 * always does.
 */
function genuine_(payload, from) {
  var domain = from.split('@')[1];
  var all = (payload.headers || []).filter(function (x) { return x.name.toLowerCase() === 'authentication-results'; });
  if (!all.length) return domain === DOMAIN;
  var r = all[0].value.toLowerCase();
  if (!/^\s*mx\.google\.com\s*;/.test(r)) return false;
  var results = r.split(';');
  // True if one result starts with "test=pass" and its field names the sender's own domain.
  var passes = function (test, field) {
    return results.some(function (x) {
      if (!new RegExp('^\\s*' + test + '=pass\\b').test(x)) return false;
      var m = x.match(new RegExp('\\b' + field + '="?(?:[^\\s"@]*@)?([a-z0-9.-]+)'));
      return !!m && m[1] === domain;
    });
  };
  if (/;\s*dmarc=/.test(r)) return passes('dmarc', 'header\\.from');
  // The sender's domain publishes no DMARC policy: accept its own signature or its own server.
  return passes('dkim', 'header\\.[id]') || passes('spf', 'smtp\\.mailfrom');
}

/* -------------------------------------------------- the old Confirm page */

/**
 * The web app. Review emails sent before 26 Dec 2026 have Approve and Reject
 * buttons that open the website's Confirm News Email page, which asks here.
 * It now says that approval is no longer used. Nothing is sent from here.
 */
var GONE = 'Approve and Reject are no longer used. A message sent to mfm-news@' + DOMAIN + ' now goes out by itself within about ' +
  '10 minutes. If this one never went out, please send it there again. Please close this page.';

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.api) {
    var key = PropertiesService.getScriptProperties().getProperty('API_KEY') || '';
    var out = key && String(p.key || '') === key ? { state: 'done', ok: false, message: GONE } : { ok: false, message: 'Not allowed.' };
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutput('<p style="font:18px Arial,sans-serif;margin:2em">' + esc_(GONE) + '</p>').setTitle('MFM News');
}

/* ------------------------------------------------------------ the message */

/** The message's HTML with pictures as cid:img1…, plus its attachments. */
function load_(id) {
  var m = Gmail.Users.Messages.get('me', id, { format: 'full' });
  var parts = leaves_(m.payload);
  var html = clean_(bodyHtml_(id, parts));
  var inline = {};
  var attachments = [];
  var used = {};
  var n = 0;
  parts.forEach(function (p) {
    var cid = partHeader_(p, 'content-id').replace(/^<|>$/g, '');
    if (!cid || html.indexOf('cid:' + cid) < 0) return;
    var key = 'img' + (++n);
    html = html.split('cid:' + cid).join('cid:' + key);
    inline[key] = Utilities.newBlob(partBytes_(id, p), p.mimeType, p.filename || key);
    used[p.partId] = true;
  });
  parts.forEach(function (p) {
    if (p.filename && !used[p.partId]) attachments.push(Utilities.newBlob(partBytes_(id, p), p.mimeType, p.filename));
  });
  return { html: html, inline: inline, attachments: attachments };
}

function headers_(part) {
  var h = {};
  (part.headers || []).forEach(function (x) { h[x.name.toLowerCase()] = x.value; });
  return h;
}

function partHeader_(part, name) {
  return headers_(part)[name] || '';
}

function name_(s) {
  var m = s.match(/^\s*"?([^"<]*?)"?\s*</);
  return m ? m[1].trim() : '';
}

function leaves_(part) {
  if (part.parts && part.parts.length) {
    return part.parts.reduce(function (all, p) { return all.concat(leaves_(p)); }, []);
  }
  return [part];
}

function partBytes_(id, part) {
  var data = part.body && part.body.data;
  if (!data && part.body && part.body.attachmentId) {
    data = Gmail.Users.Messages.Attachments.get('me', id, part.body.attachmentId).data;
  }
  if (!data) return [];
  return typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data;
}

function bodyHtml_(id, parts) {
  var text = function (p) {
    var cs = (partHeader_(p, 'content-type').match(/charset="?([^";\s]+)/i) || [])[1] || 'UTF-8';
    return Utilities.newBlob(partBytes_(id, p)).getDataAsString(cs);
  };
  var html = parts.filter(function (p) { return p.mimeType === 'text/html' && !p.filename; })[0];
  if (html) return text(html);
  var plain = parts.filter(function (p) { return p.mimeType === 'text/plain' && !p.filename; })[0];
  if (!plain) return '';
  return text(plain).split(/\r?\n\s*\r?\n/).map(function (para) {
    var t = esc_(para.trim()).replace(/\r?\n/g, '<br>\n').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
    return t ? '<p>' + t + '</p>' : '';
  }).join('\n');
}

/** The body only, without comments or scripts, with every tag closed. */
function clean_(html) {
  var body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  if (body) html = body[1];
  html = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|script|title)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?(html|meta|link)\b[^>]*>/gi, '');
  return balance_(html).trim();
}

function balance_(html) {
  var VOID = ['area', 'base', 'br', 'col', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr'];
  var stack = [];
  var re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>/g;
  var m;
  while ((m = re.exec(html))) {
    var tag = m[2].toLowerCase();
    if (VOID.indexOf(tag) >= 0 || m[3]) continue;
    if (!m[1]) {
      stack.push(tag);
    } else {
      var i = stack.lastIndexOf(tag);
      if (i >= 0) stack.length = i;
    }
  }
  return html + stack.reverse().map(function (t) { return '</' + t + '>'; }).join('');
}

function plain_(html) {
  return html
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ------------------------------------------------------------- WordPress */

/** Posts the message in News, published or as a draft (mode). */
function publish_(cfg, msg, rec, mode) {
  var stamp = Utilities.formatDate(new Date(rec.received), TZ, 'yyyy-MM-dd');
  var html = msg.html;
  Object.keys(msg.inline).forEach(function (key) {
    var blob = msg.inline[key];
    html = html.split('cid:' + key).join(upload_(cfg, blob, 'news-' + stamp + '-' + blob.getName()));
  });
  if (msg.attachments.length) {
    html += '\n<h3>Attachments</h3>\n<ul>\n' + msg.attachments.map(function (b) {
      return '<li><a href="' + upload_(cfg, b, b.getName()) + '">' + esc_(b.getName()) + '</a></li>';
    }).join('\n') + '\n</ul>';
  }
  return wp_(cfg, 'post', '/wp/v2/posts', {
    title: rec.subject,
    content: html,
    status: mode === 'publish' ? 'publish' : 'draft',
    categories: [categoryId_(cfg)]
  });
}

function wp_(cfg, method, path, payload, contentType, headers) {
  var opts = {
    method: method,
    muteHttpExceptions: true,
    headers: Object.assign({ Authorization: cfg.auth }, headers || {})
  };
  if (payload !== undefined) {
    opts.contentType = contentType || 'application/json';
    opts.payload = contentType ? payload : JSON.stringify(payload);
  }
  var r = UrlFetchApp.fetch(cfg.wpUrl + '/wp-json' + path, opts);
  if (r.getResponseCode() >= 300) {
    throw new Error('WordPress ' + method.toUpperCase() + ' ' + path + ' → ' + r.getResponseCode() + ': ' +
      r.getContentText().slice(0, 300));
  }
  return JSON.parse(r.getContentText());
}

var categoryCache_ = null;
function categoryId_(cfg) {
  if (categoryCache_ === null) {
    var r = wp_(cfg, 'get', '/wp/v2/categories?slug=news');
    if (!r.length) throw new Error('No "news" category on ' + cfg.wpUrl);
    categoryCache_ = r[0].id;
  }
  return categoryCache_;
}

function upload_(cfg, blob, filename) {
  var name = String(filename).replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '-');
  var media = wp_(cfg, 'post', '/wp/v2/media', blob.getBytes(), blob.getContentType() || 'application/octet-stream',
    { 'Content-Disposition': 'attachment; filename="' + name + '"' });
  return media.source_url;
}

/* -------------------------------------------------------- the log Sheet */

/** The "Log" tab of the MFM News log spreadsheet, created on first use. */
var log_cache_ = null;
function log_() {
  if (log_cache_) return log_cache_;
  var p = PropertiesService.getScriptProperties();
  var ss = null;
  var id = p.getProperty('LOG_SHEET_ID');
  if (id) {
    try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('MFM News log');
    p.setProperty('LOG_SHEET_ID', ss.getId());
    var sh = ss.getSheets()[0].setName('Log');
    sh.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('yyyy-mm-dd h:mm am/pm');
    sh.getRange('G:G').setNumberFormat('yyyy-mm-dd h:mm am/pm');
    sh.getRange('I:I').setNumberFormat('@');
    sh.setColumnWidth(4, 320);
    sh.setColumnWidth(8, 320);
  }
  log_cache_ = ss.getSheetByName('Log') || ss.getSheets()[0];
  // Logs made before 26 Dec 2026 have no Group column yet.
  var last = log_cache_.getRange(1, LOG_HEADERS.length);
  if (last.getValue() !== 'Group') last.setValue('Group').setFontWeight('bold');
  return log_cache_;
}

function toRow_(r) {
  return [new Date(r.received), r.name || '', r.from, r.subject, r.status, r.decidedBy || '',
    r.decidedAt ? new Date(r.decidedAt) : '', r.website || '', r.id, r.group || ''];
}

function fromRow_(v) {
  return {
    received: v[0] instanceof Date ? v[0].getTime() : Number(v[0]),
    name: v[1], from: v[2], subject: String(v[3]), status: v[4], decidedBy: v[5],
    decidedAt: v[6] instanceof Date ? v[6].getTime() : (v[6] ? Number(v[6]) : null),
    website: v[7], id: String(v[8]), group: String(v[9] || '')
  };
}

function rowOf_(id) {
  var sh = log_();
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var cell = sh.getRange(2, 9, last - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findNext();
  return cell ? cell.getRow() : 0;
}

function saveRecord_(rec) {
  var sh = log_();
  var row = rowOf_(rec.id);
  if (row) sh.getRange(row, 1, 1, LOG_HEADERS.length).setValues([toRow_(rec)]);
  else sh.appendRow(toRow_(rec));
}

function loadRecord_(id) {
  var row = rowOf_(id);
  return row ? fromRow_(log_().getRange(row, 1, 1, LOG_HEADERS.length).getValues()[0]) : null;
}

/* ------------------------------------------------------------ bookkeeping */

function me_() {
  return Session.getEffectiveUser().getEmail().toLowerCase();
}

/** A group's owners and managers. */
var managers_cache_ = {};
function managersOf_(group) {
  if (managers_cache_[group]) return managers_cache_[group];
  var out = [];
  var token;
  do {
    var r = AdminDirectory.Members.list(group, { roles: 'OWNER,MANAGER', pageToken: token });
    (r.members || []).forEach(function (m) { if (m.email) out.push(m.email.toLowerCase()); });
    token = r.nextPageToken;
  } while (token);
  managers_cache_[group] = out;
  return out;
}

/** Whether a list of addresses holds this mailbox, however the address is written. */
function has_(list, email) {
  var key = emailKey_(email);
  return list.some(function (a) { return emailKey_(a) === key; });
}

/**
 * The mailbox an address delivers to, for comparing addresses. The same rules
 * as emailKey_ in the roster project (Code.js there); keep the two alike:
 *   gmail.com, googlemail.com: dots and anything after "+" are ignored
 *   Outlook, Hotmail, Live, MSN, iCloud, Me, Mac: anything after "+" is ignored; dots count
 *   every other domain, the Meeting's own included: exact (ignoring capitals)
 */
var PLUS_TAG_DOMAINS = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'icloud.com', 'me.com', 'mac.com'];
function emailKey_(email) {
  var e = String(email || '').trim().toLowerCase();
  var at = e.lastIndexOf('@');
  if (at < 1) return e;
  var local = e.slice(0, at), domain = e.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (PLUS_TAG_DOMAINS.indexOf(domain) !== -1) local = local.split('+')[0];
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return local + '@' + domain;
}

function listMessages_(q) {
  var ids = [];
  var token;
  do {
    var r = Gmail.Users.Messages.list('me', { q: q, maxResults: 100, pageToken: token });
    (r.messages || []).forEach(function (m) { ids.push(m.id); });
    token = r.nextPageToken;
  } while (token);
  return ids;
}

function loadJson_(key, empty) {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty(key)) || empty;
  } catch (e) {
    return empty;
  }
}

function saveJson_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(value));
}

function when_(ms) {
  return Utilities.formatDate(new Date(ms), TZ, "EEE, MMM d 'at' h:mm a");
}

/* ----------------------------------------------------------------- alerts */

/** Tells admin@ about a wrong setting, once per distinct problem. */
function setupError_(e) {
  console.error('Setup: ' + e.message);
  var p = PropertiesService.getScriptProperties();
  if (p.getProperty('SETUP_ERROR') === e.message) return;
  p.setProperty('SETUP_ERROR', e.message);
  alert_('setup needs fixing',
    'MFM News has stopped: nothing will be sent or posted until this is fixed.\n\n' + e.message +
    '\n\nFix it, then run testSetup in the script editor. Messages sent meanwhile (up to 7 days) go out once it works again.');
}

function clearSetupError_() {
  var p = PropertiesService.getScriptProperties();
  if (p.getProperty('SETUP_ERROR')) p.deleteProperty('SETUP_ERROR');
}

/** Google's servers fail now and then, so admin@ is told only after an hour of failures. */
function checkFailed_(e) {
  console.error('Mail check failed: ' + (e.stack || e));
  try {
    var p = PropertiesService.getScriptProperties();
    var now = Date.now();
    var since = Number(p.getProperty('FAILING_SINCE'));
    if (!since) {
      p.setProperty('FAILING_SINCE', String(now));
    } else if (now - since >= ALERT_AFTER_MIN * 60e3 && !p.getProperty('FAIL_ALERTED')) {
      p.setProperty('FAIL_ALERTED', '1');
      alert_('checking mail keeps failing',
        'MFM News hasn\'t been able to check for new messages since ' + when_(since) + '. The last error was:\n\n' + e.message +
        '\n\nMessages aren\'t lost; they go out once checks work again, and you\'ll get a note when they do.');
    }
  } catch (e2) {
    console.error('Could not record the failure: ' + e2.message);
  }
}

function checkSucceeded_() {
  var p = PropertiesService.getScriptProperties();
  var since = Number(p.getProperty('FAILING_SINCE'));
  if (!since) return;
  var told = p.getProperty('FAIL_ALERTED');
  p.deleteProperty('FAILING_SINCE');
  p.deleteProperty('FAIL_ALERTED');
  if (told) alert_('checking mail works again', 'MFM News is checking mail normally again. It had been failing since ' + when_(since) + '.');
}

/**
 * Puts an alert in admin@'s Inbox, unread, From "MFM Alerts" <noreply@>, the
 * same way as the roster project (Alerts.js there). Mail that admin@ sends to
 * itself lands only in Sent, so it is imported instead of sent. Never throws.
 */
function alert_(subject, body) {
  try {
    var raw = [
      'From: "' + ALERT_NAME + '" <' + ALERT_FROM + '>',
      'To: ' + me_(),
      'Subject: ' + mimeHeader_('[MFM News] ' + subject),
      'Date: ' + new Date().toUTCString(),
      'Message-ID: <' + Utilities.getUuid() + '@' + DOMAIN + '>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Utilities.base64Encode(body, Utilities.Charset.UTF_8).replace(/(.{76})/g, '$1\r\n')
    ].join('\r\n');
    Gmail.Users.Messages['import'](
      { raw: Utilities.base64EncodeWebSafe(raw, Utilities.Charset.UTF_8), labelIds: ['INBOX', 'UNREAD'] },
      'me', null, { neverMarkSpam: true });
  } catch (e) {
    console.error('Could not put the alert "' + subject + '" in admin@\'s Inbox: ' + e.message + '\n\n' + body);
  }
}

/** A header value, encoded (RFC 2047) when it isn't plain ASCII. */
function mimeHeader_(s) {
  s = String(s).replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Utilities.base64Encode(s, Utilities.Charset.UTF_8) + '?=';
}

/** Run from the editor: puts a test alert in admin@'s Inbox. */
function testAlert() {
  alert_('test alert', 'This is a test alert from MFM News, ' + new Date() + '.\n\nIt should be in admin@\'s Inbox, unread, and not in Sent.');
  console.log('Test alert imported. Check admin@\'s Inbox.');
}
