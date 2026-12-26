/**
 * Roster vs groups check (w26). Read-only: run compareRosterWithGroups from the editor.
 *
 * Compares every roster record (Active and Archived) with the members of NEWS_GROUP, DIRECTORY_GROUP and
 * DIRECTORY_PENDING_GROUP, and lists group members who aren't on the roster. Nothing in the roster or the
 * groups is changed. The result goes to a new spreadsheet, "Roster vs groups <date>", in your Drive; the
 * counts are also in the log.
 *
 * In the group columns: Yes = member; OWNER or MANAGER = has that role; blank = not in the group.
 * People with a pending invitation who haven't joined aren't group members, so they show as blank.
 */
function compareRosterWithGroups() {
  var props = PropertiesService.getScriptProperties();
  var groups = [['News', 'NEWS_GROUP'], ['Directory', 'DIRECTORY_GROUP'], ['Pending', 'DIRECTORY_PENDING_GROUP']]
    .map(function (g) { return { label: g[0], address: (props.getProperty(g[1]) || '').trim() }; })
    .filter(function (g) { return g.address; });
  groups.forEach(function (g) {
    var gm = groupMembers_(g.address);
    g.members = gm.roles;
    g.addr = gm.addr;
  });

  var data = rosterSheet_().getDataRange().getValues();
  var cols = columns_(data[0]);
  var head = ['Email', 'First name', 'Last name', 'Roster status'].concat(groups.map(function (g) { return g.label; }));
  var rows = [], onRoster = {};

  for (var i = 1; i < data.length; i++) {
    var email = String(data[i][cols.email] || '').trim();
    if (!email) continue;
    var key = emailKey_(email);
    onRoster[key] = true;
    rows.push([email, data[i][cols.first], data[i][cols.last], String(data[i][cols.status] || '')]
      .concat(groups.map(function (g) { return g.members[key] || ''; })));
  }

  // Group members with no roster record.
  var extra = {};
  groups.forEach(function (g) {
    Object.keys(g.members).forEach(function (key) {
      if (!onRoster[key]) extra[key] = g.addr[key];
    });
  });
  Object.keys(extra).sort().forEach(function (key) {
    rows.push([extra[key], '', '', 'NOT ON ROSTER'].concat(groups.map(function (g) { return g.members[key] || ''; })));
  });

  // Counts.
  var col = {};
  groups.forEach(function (g, j) { col[g.label] = 4 + j; });
  function count(fn) { return rows.filter(fn).length; }
  var isIn = function (r, label) { return col[label] !== undefined && r[col[label]] !== ''; };
  var summary = [
    ['Roster records, Active', count(function (r) { return r[3] === 'Active'; })],
    ['Roster records, Archived', count(function (r) { return r[3] === 'Archived'; })]
  ];
  groups.forEach(function (g) {
    summary.push([g.label + ' group (' + g.address + ') members', Object.keys(g.members).length]);
    summary.push(['  Active roster records in ' + g.label, count(function (r) { return r[3] === 'Active' && isIn(r, g.label); })]);
    summary.push(['  Archived roster records in ' + g.label, count(function (r) { return r[3] === 'Archived' && isIn(r, g.label); })]);
    summary.push(['  ' + g.label + ' members NOT ON ROSTER', count(function (r) { return r[3] === 'NOT ON ROSTER' && isIn(r, g.label); })]);
  });
  summary.push(['Active roster records in no group', count(function (r) {
    return r[3] === 'Active' && groups.every(function (g) { return !isIn(r, g.label); });
  })]);
  if (col.News !== undefined && col.Directory !== undefined) {
    summary.push(['Directory members not in News', count(function (r) { return isIn(r, 'Directory') && !isIn(r, 'News'); })]);
  }

  var ss = SpreadsheetApp.create('Roster vs groups ' +
    Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd HH:mm'));
  var sh = ss.getSheets()[0].setName('Comparison');
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (rows.length) sh.getRange(2, 1, rows.length, head.length).setValues(rows);
  sh.setFrozenRows(1);
  sh.getRange(1, 1, rows.length + 1, head.length).createFilter();
  sh.autoResizeColumns(1, head.length);
  var sum = ss.insertSheet('Counts');
  sum.getRange(1, 1, summary.length, 2).setValues(summary);
  sum.autoResizeColumns(1, 2);

  Logger.log(summary.map(function (s) { return s[0] + ': ' + s[1]; }).join('\n') + '\n\n' + ss.getUrl());
}

/** A group's members: roles (emailKey_ -> 'Yes', 'OWNER' or 'MANAGER') and addr (emailKey_ -> address). */
function groupMembers_(group) {
  var m = {}, addr = {}, token;
  do {
    var r = AdminDirectory.Members.list(group, { maxResults: 200, pageToken: token });
    (r.members || []).forEach(function (x) {
      if (!x.email) return;   // a member with no address (e.g. the whole domain)
      var key = emailKey_(x.email);
      m[key] = x.role === 'MEMBER' ? 'Yes' : x.role;
      addr[key] = x.email;
    });
    token = r.nextPageToken;
  } while (token);
  return { roles: m, addr: addr };
}
