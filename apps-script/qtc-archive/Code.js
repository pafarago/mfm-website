/**
 * QTC archive: one-off import of past Quaker Town Crier issues into News.
 *
 * Run in admin@midlothianfriends.org's Apps Script (it reads admin@'s mail).
 * The old email-merge script sent each issue from clerk@ to every subscriber,
 * admin@ included; this takes admin@'s copies (subject starting "Quaker Town
 * Crier" or "QTC", optionally after "Midlothian Friends Meeting"), keeps one
 * issue per date, and posts each as
 * "Quaker Town Crier - <date>" in the News category, dated when it was sent,
 * with pictures and attachments uploaded. Issues already in News are skipped,
 * so it is safe to run again (for example after a time-out). Delete the
 * project when the import is done.
 *
 * Script properties:
 *   WP_URL, WP_USER, WP_APP_PASSWORD   as for MFM News (qtc-publisher)
 *   FROM_DATE, TO_DATE                 optional, default 2025-11-14 and 2026-11-04
 *
 * Run dryRun first and read the log; then run importAll (repeat it if it
 * stops early: each run works for about 5 minutes).
 */

var FROM = 'clerk@midlothianfriends.org';
var SUBJECT_RE = /^\s*(?:midlothian friends meeting\s+)?(?:quaker town crier|qtc)\b/i;
var TITLE_PREFIX = 'Quaker Town Crier - ';
var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
var TZ = 'America/New_York';
var BUDGET_MS = 5 * 60 * 1000;

function dryRun() {
  run_(true);
}

function importAll() {
  run_(false);
}

function run_(dry) {
  var start = Date.now();
  var cfg = wpConfig_();
  var cat = categoryId_(cfg);
  var issues = issues_();
  console.log(issues.length + ' issues between ' + range_().from + ' and ' + range_().to);
  var posted = 0, skipped = 0;

  for (var i = 0; i < issues.length; i++) {
    if (Date.now() - start > BUDGET_MS) {
      console.log('Stopped for time after ' + posted + ' posts. Run importAll again to continue.');
      return;
    }
    var it = issues[i];
    if (findPost_(cfg, it.title, cat)) {
      skipped++;
      console.log('Already in News: ' + it.title);
      continue;
    }
    var msg = load_(it.id);
    var links = (msg.html.match(/href="[^"]*"/g) || []).filter(function (h) {
      return /token|[?&](e|email|id|key|t)=|admin%40|admin@|unsubscribe|\/update/i.test(h);
    });
    if (dry) {
      console.log([
        'WOULD POST: ' + it.title,
        '  sent ' + when_(it.sent) + ', subject "' + it.subject + '"',
        '  pictures: ' + Object.keys(msg.inline).length + ', attachments: ' +
          (msg.attachments.map(function (b) { return b.getName(); }).join(', ') || 'none'),
        links.length ? '  CHECK these links (may be personal to admin@):\n    ' + links.join('\n    ') : '  no personal-looking links'
      ].join('\n'));
      posted++;
      continue;
    }
    var post = publish_(cfg, cat, msg, it);
    posted++;
    console.log('Posted ' + it.title + ' → ' + post.link);
  }
  console.log((dry ? 'Dry run done. ' : 'Done. ') + posted + (dry ? ' would be posted, ' : ' posted, ') + skipped + ' already in News.');
}

/** One issue per date: the latest copy from clerk@ in admin@'s mail in the range. */
function issues_() {
  var r = range_();
  var after = r.from.replace(/-/g, '/');
  var before = Utilities.formatDate(new Date(new Date(r.to + 'T12:00:00').getTime() + 86400e3), TZ, 'yyyy/MM/dd');
  var q = 'from:' + FROM + ' after:' + after + ' before:' + before +
    ' (subject:"Quaker Town Crier" OR subject:QTC)';   // all mail except Trash and Spam
  var byDate = {};
  var token;
  do {
    var res = Gmail.Users.Messages.list('me', { q: q, maxResults: 100, pageToken: token });
    (res.messages || []).forEach(function (m) {
      var meta = Gmail.Users.Messages.get('me', m.id, { format: 'metadata', metadataHeaders: ['Subject', 'From'] });
      var h = headers_(meta.payload);
      var subject = h['subject'] || '';
      if (!SUBJECT_RE.test(subject)) return;
      if ((h['from'] || '').toLowerCase().indexOf(FROM) < 0) return;
      var sent = Number(meta.internalDate);
      var d = dateIn_(subject, new Date(sent));
      var key = d ? d.y + '-' + d.m + '-' + d.d : Utilities.formatDate(new Date(sent), TZ, 'yyyy-M-d');
      var title = TITLE_PREFIX + (d ? MONTHS[d.m - 1] + ' ' + d.d + ', ' + d.y
        : Utilities.formatDate(new Date(sent), TZ, 'MMMM d, yyyy'));
      if (!byDate[key] || byDate[key].sent < sent) {
        byDate[key] = { id: m.id, subject: subject, sent: sent, title: title };
      }
    });
    token = res.nextPageToken;
  } while (token);
  return Object.keys(byDate).map(function (k) { return byDate[k]; })
    .sort(function (a, b) { return a.sent - b.sent; });
}

function range_() {
  var p = PropertiesService.getScriptProperties();
  return { from: p.getProperty('FROM_DATE') || '2025-11-14', to: p.getProperty('TO_DATE') || '2026-11-04' };
}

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

function publish_(cfg, cat, msg, it) {
  var stamp = Utilities.formatDate(new Date(it.sent), TZ, 'yyyy-MM-dd');
  var html = msg.html;
  Object.keys(msg.inline).forEach(function (key) {
    var blob = msg.inline[key];
    html = html.split('cid:' + key).join(upload_(cfg, blob, 'qtc-' + stamp + '-' + blob.getName()));
  });
  if (msg.attachments.length) {
    html += '\n<h3>Attachments</h3>\n<ul>\n' + msg.attachments.map(function (b) {
      return '<li><a href="' + upload_(cfg, b, b.getName()) + '">' + esc_(b.getName()) + '</a></li>';
    }).join('\n') + '\n</ul>';
  }
  return wp_(cfg, 'post', '/wp/v2/posts', {
    title: it.title,
    content: html,
    status: 'publish',
    categories: [cat],
    date_gmt: new Date(it.sent).toISOString().slice(0, 19)
  });
}

var categoryCache_ = null;
function categoryId_(cfg) {
  if (categoryCache_ === null) {
    var r = wp_(cfg, 'get', '/wp/v2/categories?slug=news');
    if (!r.length) throw new Error('No "news" category on ' + cfg.url);
    categoryCache_ = r[0].id;
  }
  return categoryCache_;
}

/** The News post with this title, if there is one. */
function findPost_(cfg, title, cat) {
  var r = wp_(cfg, 'get', '/wp/v2/posts?categories=' + cat + '&per_page=20&search=' +
    encodeURIComponent(title.slice(TITLE_PREFIX.length)));
  var want = norm_(title);
  return r.filter(function (p) { return norm_(p.title.rendered) === want; })[0] || null;
}

function norm_(s) {
  return String(s).replace(/<[^>]*>/g, '')
    .replace(/&#8211;|&#8212;|&ndash;|&mdash;|[–—]/g, '-')
    .replace(/&#038;|&amp;/g, '&').replace(/\s+/g, ' ').trim().toLowerCase();
}

function when_(ms) {
  return Utilities.formatDate(new Date(ms), TZ, "EEE, MMM d yyyy 'at' h:mm a");
}

function prop_(name) {
  return PropertiesService.getScriptProperties().getProperty(name) || '';
}

function dateIn_(s, sent) {
  var mon = '\\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
  var m;
  var make = function (y, mo, d) {
    return (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) ? { y: y, m: mo, d: d } : null;
  };
  var month = function (name) {
    return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
      .indexOf(name.slice(0, 3).toLowerCase()) + 1;
  };
  // November 13, 2026 / Nov. 13th 2026 / November 13
  if ((m = s.match(new RegExp(mon + '\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+((?:19|20)\\d\\d))?', 'i')))) {
    return make(m[3] ? +m[3] : sent.getFullYear(), month(m[1]), +m[2]);
  }
  // 13 November 2026
  if ((m = s.match(new RegExp('\\b(\\d{1,2})\\s+' + mon + '\\s+((?:19|20)\\d\\d)', 'i')))) {
    return make(+m[3], month(m[2]), +m[1]);
  }
  // 11/13/2026
  if ((m = s.match(/\b(\d{1,2})\/(\d{1,2})\/((?:19|20)\d\d)\b/))) {
    return make(+m[3], +m[1], +m[2]);
  }
  // 2026-11-13
  if ((m = s.match(/\b((?:19|20)\d\d)-(\d{1,2})-(\d{1,2})\b/))) {
    return make(+m[1], +m[2], +m[3]);
  }
  return null;
}

function headers_(part) {
  var h = {};
  (part.headers || []).forEach(function (x) { h[x.name.toLowerCase()] = x.value; });
  return h;
}

function partHeader_(part, name) {
  return headers_(part)[name] || '';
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

function esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function wpConfig_() {
  var url = (prop_('WP_URL')).replace(/\/+$/, '');
  var user = prop_('WP_USER');
  var pass = prop_('WP_APP_PASSWORD');
  if (!url || !user || !pass) throw new Error('Set WP_URL, WP_USER and WP_APP_PASSWORD in Script properties.');
  return { url: url, auth: 'Basic ' + Utilities.base64Encode(user + ':' + pass) };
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
  var r = UrlFetchApp.fetch(cfg.url + '/wp-json' + path, opts);
  if (r.getResponseCode() >= 300) {
    throw new Error('WordPress ' + method.toUpperCase() + ' ' + path + ' → ' + r.getResponseCode() + ': ' +
      r.getContentText().slice(0, 300));
  }
  return JSON.parse(r.getContentText());
}

function upload_(cfg, blob, filename) {
  var name = String(filename).replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '-');
  var media = wp_(cfg, 'post', '/wp/v2/media', blob.getBytes(), blob.getContentType() || 'application/octet-stream',
    { 'Content-Disposition': 'attachment; filename="' + name + '"' });
  return media.source_url;
}
