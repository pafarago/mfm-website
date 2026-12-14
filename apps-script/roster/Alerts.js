/**
 * Alerts for admin@ (w26).
 *
 * This project runs as admin@. Mail it sends to admin@ or one of admin@'s aliases is a self-send: Gmail files
 * it only in Sent, so it is never seen. Alerts are therefore imported into admin@'s mailbox instead, as unread
 * Inbox mail From "MFM Alerts" <noreply@midlothianfriends.org>. Nothing is sent, the message stays out of Sent,
 * and Gmail filters run on it (they can label it; they don't forward imported mail).
 *
 * Optional script property:
 *   NOTIFY_EMAIL       an address (a person or a group) that also gets a copy of every alert, by ordinary
 *                      email. Leave it unset to keep alerts in admin@ only. admin@ and its aliases are ignored.
 *
 * Needs the Gmail advanced service (Services -> Gmail API, identifier "Gmail").
 * Run testAlert from the editor to check it, and to approve the Gmail permission after adding the service.
 */

var ALERT_FROM_NAME = 'MFM Alerts';
var ALERT_FROM_ADDR = 'noreply@midlothianfriends.org';

/** Puts one alert in admin@'s Inbox (and sends the optional copy). Never throws. */
function alert_(subject, body) {
  try {
    importAlert_(subject, body);
  } catch (err) {
    console.error('Could not import alert "' + subject + '": ' + err.message + '\n\n' + body);
  }
  var copyTo = (PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL') || '').trim();
  if (copyTo && ownAddresses_().indexOf(copyTo.toLowerCase()) === -1) {
    try {
      MailApp.sendEmail({ to: copyTo, subject: subject, body: body, name: ALERT_FROM_NAME });
    } catch (err) {
      console.error('Could not send the alert copy to ' + copyTo + ': ' + err.message);
    }
  }
}

/** Imports a plain-text message into the script owner's Inbox, unread. */
function importAlert_(subject, body) {
  var me = Session.getEffectiveUser().getEmail();
  var raw = [
    'From: "' + ALERT_FROM_NAME + '" <' + ALERT_FROM_ADDR + '>',
    'To: ' + me,
    'Subject: ' + mimeHeader_(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + Utilities.getUuid() + '@midlothianfriends.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76_(Utilities.base64Encode(body, Utilities.Charset.UTF_8))
  ].join('\r\n');
  Gmail.Users.Messages['import'](
    { raw: Utilities.base64EncodeWebSafe(raw, Utilities.Charset.UTF_8), labelIds: ['INBOX', 'UNREAD'] },
    'me', null, { neverMarkSpam: true });
}

/** A header value, encoded (RFC 2047) when it isn't plain ASCII, e.g. a name with an accent or a curly quote. */
function mimeHeader_(s) {
  s = String(s).replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Utilities.base64Encode(s, Utilities.Charset.UTF_8) + '?=';
}

function wrap76_(s) {
  return s.replace(/(.{76})/g, '$1\r\n');
}

/** admin@ and all its aliases, lower case. Remembered for 6 hours. */
function ownAddresses_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('own_addresses');
  if (hit) return JSON.parse(hit);
  var me = Session.getEffectiveUser().getEmail();
  var list = [me];
  try {
    var u = AdminDirectory.Users.get(me);
    list = list.concat(u.aliases || [], u.nonEditableAliases || []);
  } catch (err) {
    list = list.concat(GmailApp.getAliases());
  }
  list = list.map(function (a) { return String(a).toLowerCase(); });
  cache.put('own_addresses', JSON.stringify(list), 21600);
  return list;
}

/** Run from the editor: puts a test alert in admin@'s Inbox. */
function testAlert() {
  alert_('[MFM Roster] Test alert',
    'This is a test alert from the roster project, ' + new Date() + '.\n\n' +
    'It should be in admin@’s Inbox, unread, From "MFM Alerts" <' + ALERT_FROM_ADDR + '>, and not in Sent.');
  Logger.log('Test alert imported. Check admin@’s Inbox.');
}
