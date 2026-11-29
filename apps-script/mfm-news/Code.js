/**
 * MFM News: approve once, send to the group and post on the website.
 *
 * A manager or owner of GROUP emails a finished message to mfm-news@ (an
 * alias of admin@). Within 10 minutes the sender gets "Approval required for
 * <subject>" with Approve and Reject buttons above the message. Approve (and
 * Confirm on the page that opens) sends it to GROUP from "Midlothian Friends
 * Meeting News" <mfm-news@>, replies to mfm-news-reply@ and the author, and
 * posts it in the website's News category as POST says. Reject discards it.
 * Every message and decision is logged in the "MFM News log" Sheet in
 * admin@'s Drive. Each Monday admin@ gets a list of anything waiting more
 * than 48 hours.
 *
 * Runs as admin@midlothianfriends.org. The Approve/Reject buttons link to
 * the website's Confirm News Email page (/news-confirm/, in the mfm-docs
 * plugin), which talks to this script server to server through its web app
 * (Execute as: Me, Who has access: Anyone) using the shared API_KEY. The
 * visitor's browser never opens script.google.com.
 *
 * Required script properties (Project Settings → Script properties):
 *   GROUP            quaker-town-crier@midlothianfriends.org, or an existing
 *                    test-…@midlothianfriends.org group. Its managers and owners may submit.
 *   POST             ON (publish), DRAFT or OFF. ON only with the real group and
 *                    the real website; a test group needs DRAFT or OFF.
 *   WP_URL           https://midlothianfriends.org
 *   WP_USER          qtc-publisher (WordPress user, Author role)
 *   WP_APP_PASSWORD  its application password
 *   API_KEY          shared with the website (MFM_NEWS_KEY in wp-config.php),
 *                    at least 24 random characters
 * If any is missing or wrong, nothing is sent or posted and admin@ is told.
 *
 * Kept by the script: LOG_SHEET_ID, LINK_SECRET, SEEN_IDS, FAILED_IDS, SETUP_ERROR.
 *
 * Run by hand from the editor:
 *   testSetup        checks every setting and prints what it found
 *   installTriggers  checks mail every 10 minutes; Monday list at 8 AM
 */

var VERSION = '2026-11-29';

var LIVE_GROUP = 'quaker-town-crier@midlothianfriends.org';
var DOMAIN = 'midlothianfriends.org';
var LIVE_SITE = 'midlothianfriends.org';
var SUBMIT = 'mfm-news@midlothianfriends.org';
var REPLY = 'mfm-news-reply@midlothianfriends.org';
var FROM_NAME = 'Midlothian Friends Meeting News';
var LOOK_BACK = 'newer_than:7d';
var STALE_HOURS = 48;
var KEEP_IDS = 500;
var TZ = 'America/New_York';
var LOGO = 'https://midlothianfriends.org/logo.png';
var LOG_HEADERS = ['Received', 'Name', 'Email', 'Subject', 'Status', 'Decided by', 'Decided at', 'Website', 'Gmail ID'];

/* ------------------------------------------------------------- settings */

/**
 * The settings, checked. Throws an Error naming the problem when one is
 * missing or wrong. post is 'publish', 'draft' or 'off'.
 */
var config_cache_ = null;
function config_() {
  if (config_cache_) return config_cache_;
  var p = PropertiesService.getScriptProperties();
  var get = function (k) { return (p.getProperty(k) || '').trim(); };
  var missing = ['GROUP', 'POST', 'WP_URL', 'WP_USER', 'WP_APP_PASSWORD', 'API_KEY']
    .filter(function (k) { return !get(k); });
  if (missing.length) throw new Error('Missing script propert' + (missing.length > 1 ? 'ies: ' : 'y: ') + missing.join(', '));

  var group = get('GROUP').toLowerCase();
  var isTest = new RegExp('^test-[a-z0-9._-]+@' + DOMAIN.replace(/\./g, '\\.') + '$').test(group);
  if (group !== LIVE_GROUP && !isTest) {
    throw new Error('GROUP must be ' + LIVE_GROUP + ' or a test-…@' + DOMAIN + ' group, not "' + group + '"');
  }
  try {
    AdminDirectory.Groups.get(group);
  } catch (e) {
    throw new Error('GROUP ' + group + ' is not an existing group (' + e.message + ')');
  }

  var post = get('POST').toUpperCase();
  if (['ON', 'DRAFT', 'OFF'].indexOf(post) < 0) throw new Error('POST must be ON, DRAFT or OFF, not "' + get('POST') + '"');

  var wpUrl = get('WP_URL').replace(/\/+$/, '');
  var host = (wpUrl.match(/^https?:\/\/([^\/:]+)/i) || [])[1];
  if (!host) throw new Error('WP_URL must be a web address like https://' + LIVE_SITE);
  var liveSite = host.toLowerCase().replace(/^www\./, '') === LIVE_SITE;
  if (post === 'ON' && !(group === LIVE_GROUP && liveSite)) {
    throw new Error('POST is ON, which is allowed only with GROUP ' + LIVE_GROUP + ' and WP_URL https://' +
      LIVE_SITE + '. For testing use POST = DRAFT or OFF.');
  }
  if (get('API_KEY').length < 24) throw new Error('API_KEY must be at least 24 characters');

  config_cache_ = {
    group: group,
    live: group === LIVE_GROUP,
    post: post === 'ON' ? 'publish' : post === 'DRAFT' ? 'draft' : 'off',
    wpUrl: wpUrl,
    auth: 'Basic ' + Utilities.base64Encode(get('WP_USER') + ':' + get('WP_APP_PASSWORD')),
    confirmUrl: wpUrl + '/news-confirm/',
    apiKey: get('API_KEY')
  };
  return config_cache_;
}

/** The settings, or null after telling admin@ (once per distinct problem). */
function configOrReport_() {
  var p = PropertiesService.getScriptProperties();
  try {
    var cfg = config_();
    if (p.getProperty('SETUP_ERROR')) p.deleteProperty('SETUP_ERROR');
    return cfg;
  } catch (e) {
    if (p.getProperty('SETUP_ERROR') !== e.message) {
      p.setProperty('SETUP_ERROR', e.message);
      notifyAdmin_('MFM News: setup needs fixing',
        'MFM News has stopped: nothing will be sent or posted until this is fixed.\n\n' + e.message +
        '\n\nFix it in the script\'s Project Settings → Script properties, then run testSetup.');
    }
    console.error('Setup: ' + e.message);
    return null;
  }
}

/** The wording that depends on the settings. */
function words_(cfg) {
  var group = cfg.live ? 'the News group' : cfg.group;
  return {
    group: group,
    willPost: cfg.post === 'publish' ? ' and will post on the "News" page of the MFM website'
      : cfg.post === 'draft' ? ' and will be saved as a draft on the "News" page of the MFM website' : '',
    toPost: cfg.post === 'publish' ? ' and to post it on the News page of the MFM website'
      : cfg.post === 'draft' ? ' and to save it as a draft on the News page of the MFM website' : '',
    posted: cfg.post === 'publish' ? ' and has also been posted on the News page of the MFM website'
      : cfg.post === 'draft' ? ' and has also been saved as a draft on the News page of the MFM website' : ''
  };
}

/* ------------------------------------------------------------ entry points */

/** Every 10 minutes: new messages to mfm-news@ get a review email. */
function checkMail() {
  var cfg = configOrReport_();
  if (!cfg) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var seen = loadList_('SEEN_IDS');
    var failed = loadList_('FAILED_IDS');
    var ids = listMessages_('(to:' + SUBMIT + ' OR deliveredto:' + SUBMIT + ') ' + LOOK_BACK)
      .filter(function (id) { return seen.indexOf(id) < 0 && !loadRecord_(id); });
    if (!ids.length) return;

    var allowed = allowedSenders_(cfg);
    ids.reverse().forEach(function (id) {   // oldest first
      try {
        intake_(cfg, id, allowed);
        seen.push(id);
      } catch (e) {
        console.error('Message ' + id + ': ' + (e.stack || e));
        if (failed.indexOf(id) < 0) {
          failed.push(id);
          notifyAdmin_('MFM News: a message could not be handled',
            'Gmail message ' + id + ' sent to ' + SUBMIT + ' could not be handled:\n\n' + e.message +
            '\n\nThe script keeps trying every 10 minutes. Details are in its Executions log.');
        }
      }
    });
    saveList_('SEEN_IDS', seen);
    saveList_('FAILED_IDS', failed.filter(function (id) { return seen.indexOf(id) < 0; }));
  } finally {
    lock.releaseLock();
  }
}

/** Mondays: list messages waiting more than 48 hours. */
function mondayDigest() {
  var cfg = configOrReport_();
  if (!cfg) return;
  var now = Date.now();
  var stale = records_().filter(function (r) {
    return r.status === 'pending' && now - r.received > STALE_HOURS * 3600e3;
  });
  if (!stale.length) return;

  var admin = me_();
  var rows = stale.map(function (r) {
    return '<tr><td style="padding:10px 0;border-top:1px solid #cfd8e3">' +
      '<div style="font-weight:bold">' + esc_(r.subject) + '</div>' +
      '<div style="color:#5f6b78;font-size:14px">From ' + esc_(r.name || r.from) + ', ' + when_(r.received) + '</div>' +
      '<div style="margin-top:8px">' + button_(link_(cfg, r, 'approve', admin), 'Approve', '#1E7B34') + ' ' +
      button_(link_(cfg, r, 'reject', admin), 'Reject', '#111111') + '</div></td></tr>';
  }).join('');
  GmailApp.sendEmail(admin, 'MFM News: ' + stale.length + ' message' + (stale.length > 1 ? 's' : '') +
    ' waiting for approval', stale.map(function (r) { return r.subject; }).join('\n'), {
    htmlBody: '<div style="font-family:Arial,sans-serif;font-size:16px;color:#1f2933">' +
      '<p>These messages to ' + esc_(SUBMIT) + ' have been waiting more than ' + STALE_HOURS +
      ' hours. You can approve or reject them here, or remind the sender.</p>' +
      '<table style="border-collapse:collapse;width:100%">' + rows + '</table></div>'
  });
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['checkMail', 'mondayDigest'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkMail').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('mondayDigest').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).create();
  console.log('checkMail every 10 minutes; mondayDigest Mondays around 8 AM.');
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
  PropertiesService.getScriptProperties().deleteProperty('SETUP_ERROR');
  console.log('Group: ' + cfg.group + (cfg.live ? ' (the real group)' : ' (test group)') +
    '   Website: ' + cfg.post + ' on ' + cfg.wpUrl);
  console.log('May submit: ' + allowedSenders_(cfg).join(', '));
  var sendAs = (Gmail.Users.Settings.SendAs.list('me').sendAs || []).map(function (s) { return s.sendAsEmail.toLowerCase(); });
  console.log(SUBMIT + (sendAs.indexOf(SUBMIT) >= 0 ? ' is' : ' is NOT') + ' under Send mail as');
  console.log('Buttons link to: ' + cfg.confirmUrl);
  console.log('Web app (for MFM_NEWS_WEBAPP in wp-config.php): ' + ScriptApp.getService().getUrl());
  var u = wp_(cfg, 'get', '/wp/v2/users/me?context=edit');
  console.log('WordPress: ' + u.username + ' (' + (u.roles || []).join(', ') + '), News category id ' + categoryId_(cfg));
  console.log('Log: ' + log_().getParent().getUrl());
  console.log('Waiting for approval: ' + records_().filter(function (r) { return r.status === 'pending'; }).length);
}

/* ---------------------------------------------------------------- intake */

function intake_(cfg, id, allowed) {
  var m = Gmail.Users.Messages.get('me', id, {
    format: 'metadata',
    metadataHeaders: ['From', 'Subject', 'In-Reply-To', 'Auto-Submitted', 'Authentication-Results']
  });
  var h = headers_(m.payload);
  var from = address_(h['from'] || '');
  var subject = (h['subject'] || '').trim() || '(no subject)';
  var skip = function (why) { console.log('Skipped ' + id + ' from ' + from + ' (' + why + '): ' + subject); };

  if (h['in-reply-to'] || /^\s*(re|aw|sv)\s*:/i.test(subject)) return skip('a reply');
  if (h['auto-submitted'] && h['auto-submitted'].toLowerCase() !== 'no') return skip('automatic');
  if (allowed.indexOf(from) < 0) return skip('not a manager of ' + cfg.group);
  if (/dmarc=fail/i.test(h['authentication-results'] || '')) return skip('failed sender check');

  var rec = { id: id, from: from, name: name_(h['from'] || ''), subject: subject,
    received: Number(m.internalDate), status: 'pending' };
  saveRecord_(rec);
  sendReview_(cfg, rec);
  console.log('Review email sent to ' + from + ': ' + subject);
}

/** "Approval required for <subject>": instructions and buttons, then the message. */
function sendReview_(cfg, rec) {
  var msg = load_(rec.id);
  var w = words_(cfg);
  var p = function (s) { return '<p style="margin:0 0 12px">' + s + '</p>'; };
  var top =
    '<div style="font-family:Arial,sans-serif;font-size:16px;color:#1f2933;background:#f5f5f7;' +
    'border-radius:14px;padding:16px 18px;margin-bottom:18px">' +
    p('Please select approve or reject below.') +
    p('If you select approve, <b>' + esc_(rec.subject) + '</b> will be sent to ' + esc_(w.group) + w.willPost + '.') +
    p('If you select reject, the email will be discarded.') +
    p('If you have already submitted a corrected version of this email, then select reject.') +
    '<div style="margin-top:16px">' + button_(link_(cfg, rec, 'approve', rec.from), 'Approve', '#1E7B34') +
    '&nbsp;&nbsp;' + button_(link_(cfg, rec, 'reject', rec.from), 'Reject', '#111111') + '</div>' +
    '</div>' +
    '<hr style="border:0;border-top:1px solid #cfd8e3;margin:0 0 18px">';
  GmailApp.sendEmail(rec.from, 'Approval required for ' + rec.subject,
    'Approve: ' + link_(cfg, rec, 'approve', rec.from) + '\nReject: ' + link_(cfg, rec, 'reject', rec.from) +
    '\n\n' + plain_(msg.html), {
      name: 'MFM News',
      htmlBody: top + msg.html,
      inlineImages: msg.inline,
      attachments: msg.attachments
    });
}

/* -------------------------------------------------------------- decisions */

/**
 * Approves or rejects a message (asked for by the website). Returns {ok, message, link}; a "%LINK%"
 * in message marks where the page puts the link.
 */
function decide_(id, action, r, s) {
  if (['approve', 'reject'].indexOf(action) < 0 || !id || !r || s !== sign_(id, action, r)) {
    return { ok: false, message: 'This link is not valid. Please close this page.' };
  }
  var cfg = configOrReport_();
  if (!cfg) return { ok: false, message: SETUP_MSG };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var rec = loadRecord_(id);
    if (!rec) return { ok: false, message: 'This message is no longer waiting for approval. Please close this page.' };
    if (rec.status !== 'pending') return { ok: true, message: already_(rec) };

    rec.decidedBy = r.toLowerCase();
    rec.decidedAt = Date.now();
    if (action === 'reject') {
      rec.status = 'rejected';
      saveRecord_(rec);
      return { ok: true, message: rec.subject + ' has been discarded. Please close this page.' };
    }

    var msg = load_(id);
    var w = words_(cfg);
    GmailApp.sendEmail(cfg.group, rec.subject, plain_(msg.html), {
      from: SUBMIT,
      name: FROM_NAME,
      replyTo: REPLY + ', ' + rec.from,
      htmlBody: msg.html,
      inlineImages: msg.inline,
      attachments: msg.attachments
    });
    rec.status = 'approved';
    rec.website = cfg.post === 'off' ? 'not posted (POST = OFF)' : '';
    saveRecord_(rec);
    if (cfg.post === 'off') {
      return { ok: true, message: rec.subject + ' has been emailed to ' + w.group + '. Please close this page.' };
    }

    try {
      var post = publish_(cfg, msg, rec);
      var link = cfg.post === 'publish' ? post.link : cfg.wpUrl + '/wp-admin/post.php?post=' + post.id + '&action=edit';
      rec.website = (cfg.post === 'draft' ? 'draft: ' : '') + link;
      saveRecord_(rec);
      return { ok: true, link: link,
        message: rec.subject + ' has been emailed to ' + w.group + w.posted + '. Please check the post at %LINK% and close this page.' };
    } catch (e) {
      rec.website = 'FAILED: ' + e.message;
      saveRecord_(rec);
      console.error('Website post for ' + id + ': ' + (e.stack || e));
      notifyAdmin_('MFM News: sent but not posted on the website',
        '"' + rec.subject + '" was approved and emailed to ' + cfg.group + ', but posting it on the website failed:\n\n' +
        e.message + '\n\nAdd it to News by hand in wp-admin (the email itself went out normally).');
      return { ok: false, message: rec.subject + ' has been emailed to ' + w.group +
        ', but posting it on the website failed; admin@ has been told. Please close this page.' };
    }
  } finally {
    lock.releaseLock();
  }
}

var SETUP_MSG = 'MFM News isn\'t set up correctly, so nothing was sent or posted. admin@ has been told; ' +
  'the links in your email will work again once it\'s fixed. Please close this page.';

function already_(rec) {
  var by = rec.decidedBy ? ' by ' + rec.decidedBy : '';
  return rec.subject + ' was already ' + rec.status + by + ' on ' + when_(rec.decidedAt) + '. Please close this page.';
}

/* ------------------------------------------------------------- web pages */

/**
 * The web app. With api=1 and the right key (from the website, server to
 * server) it answers in JSON: op=info describes a message for the Confirm
 * News Email page, op=decide approves or rejects it. Anything else (an old
 * link straight to this script) gets a pointer to the website's page.
 */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.api) return json_(api_(p));
  var site = '';
  try { site = config_().confirmUrl; } catch (err) { site = ''; }
  var qs = ['a', 'id', 'r', 's'].map(function (k) { return k + '=' + encodeURIComponent(p[k] || ''); }).join('&');
  var html = '<p style="font:18px Arial,sans-serif;margin:2em">' +
    (site ? 'This page has moved. <a target="_top" href="' + esc_(site + '?' + qs) + '">Open Confirm News Email</a>.'
      : 'Please use the buttons in your email.') + '</p>';
  return HtmlService.createHtmlOutput(html).setTitle('Confirm News Email');
}

function api_(p) {
  var key = PropertiesService.getScriptProperties().getProperty('API_KEY') || '';
  if (!key || !safeEqual_(String(p.key || ''), key)) return { ok: false, message: 'Not allowed.' };
  if (p.op === 'decide') return decide_(p.id, p.a, p.r, p.s);
  if (p.op !== 'info') return { ok: false, message: 'Unknown request.' };

  var bad = { state: 'done', ok: false, message: 'This link is not valid. Please close this page.' };
  if (['approve', 'reject'].indexOf(p.a) < 0 || !p.id || !p.r || p.s !== sign_(p.id, p.a, p.r)) return bad;
  var cfg = configOrReport_();
  if (!cfg) return { state: 'done', ok: false, message: SETUP_MSG };
  var rec = loadRecord_(p.id);
  if (!rec) return { state: 'done', ok: false, message: 'This message is no longer waiting for approval. Please close this page.' };
  if (rec.status !== 'pending') return { state: 'done', ok: true, message: already_(rec) };
  var w = words_(cfg);
  return {
    state: 'ask', ok: true,
    subject: rec.subject,
    from: rec.name ? rec.name + ' <' + rec.from + '>' : rec.from,
    received: when_(rec.received),
    before: p.a === 'approve' ? 'Select confirm to send ' : 'Select confirm to discard ',
    after: p.a === 'approve' ? ' to ' + w.group + w.toPost + '. Otherwise select cancel.' : '. Otherwise select cancel.'
  };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function link_(cfg, rec, action, to) {
  return cfg.confirmUrl + '?a=' + action + '&id=' + encodeURIComponent(rec.id) + '&r=' + encodeURIComponent(to) +
    '&s=' + sign_(rec.id, action, to);
}

function button_(href, label, color) {
  return '<a href="' + esc_(href) + '" style="display:inline-block;padding:12px 30px;border-radius:12px;' +
    'background:' + color + ';color:#ffffff;font-weight:bold;font-size:17px;text-decoration:none">' + label + '</a>';
}

function sign_(id, action, to) {
  var p = PropertiesService.getScriptProperties();
  var key = p.getProperty('LINK_SECRET');
  if (!key) {
    key = Utilities.getUuid() + Utilities.getUuid();
    p.setProperty('LINK_SECRET', key);
  }
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(
    id + '|' + action + '|' + String(to).toLowerCase(), key)).replace(/=+$/, '');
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

function address_(s) {
  var m = s.match(/<([^>]+)>/);
  return (m ? m[1] : s).trim().toLowerCase();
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

function publish_(cfg, msg, rec) {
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
    status: cfg.post === 'publish' ? 'publish' : 'draft',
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
    migrateProperties_(sh);
  }
  log_cache_ = ss.getSheetByName('Log') || ss.getSheets()[0];
  return log_cache_;
}

/** Moves records kept as R_<id> script properties (version 2026-11-26) into the log. */
function migrateProperties_(sh) {
  var p = PropertiesService.getScriptProperties();
  var all = p.getProperties();
  Object.keys(all).filter(function (k) { return k.indexOf('R_') === 0; }).forEach(function (k) {
    try {
      var r = JSON.parse(all[k]);
      if (r.status === 'denied') r.status = 'rejected';
      sh.appendRow(toRow_(r));
    } catch (e) {
      console.warn('Could not move ' + k + ': ' + e.message);
    }
    p.deleteProperty(k);
  });
}

function toRow_(r) {
  return [new Date(r.received), r.name || '', r.from, r.subject, r.status, r.decidedBy || '',
    r.decidedAt ? new Date(r.decidedAt) : '', r.website || '', r.id];
}

function fromRow_(v) {
  return {
    received: v[0] instanceof Date ? v[0].getTime() : Number(v[0]),
    name: v[1], from: v[2], subject: String(v[3]), status: v[4], decidedBy: v[5],
    decidedAt: v[6] instanceof Date ? v[6].getTime() : (v[6] ? Number(v[6]) : null),
    website: v[7], id: String(v[8])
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

function records_() {
  var sh = log_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, LOG_HEADERS.length).getValues().map(fromRow_);
}

/* ------------------------------------------------------------ bookkeeping */

function me_() {
  return Session.getEffectiveUser().getEmail().toLowerCase();
}

/** GROUP's managers and owners; admin@'s aliases count when admin@ is one. */
function allowedSenders_(cfg) {
  var out = [];
  var token;
  do {
    var r = AdminDirectory.Members.list(cfg.group, { roles: 'OWNER,MANAGER', pageToken: token });
    (r.members || []).forEach(function (m) { if (m.email) out.push(m.email.toLowerCase()); });
    token = r.nextPageToken;
  } while (token);
  if (out.indexOf(me_()) >= 0) {
    (Gmail.Users.Settings.SendAs.list('me').sendAs || []).forEach(function (s) { out.push(s.sendAsEmail.toLowerCase()); });
  }
  var never = [SUBMIT, REPLY];
  return out.filter(function (a, i) { return never.indexOf(a) < 0 && out.indexOf(a) === i; });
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

function loadList_(key) {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '[]');
  } catch (e) {
    return [];
  }
}

function saveList_(key, ids) {
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(ids.slice(-KEEP_IDS)));
}

function when_(ms) {
  return Utilities.formatDate(new Date(ms), TZ, "EEE, MMM d 'at' h:mm a");
}

function notifyAdmin_(subject, body) {
  GmailApp.sendEmail(me_(), subject, body);
}
