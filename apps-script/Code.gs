/**
 * Spencer & Jenna — RSVP backend (Google Apps Script)
 *
 * Lives in the Google Sheet that holds the guest list. The RSVP page at
 * info.spencerandjenna.com/rsvp calls it to look up a guest by name and to save
 * their household's answers. Setup steps: apps-script/README.md
 *
 * Tabs:
 *   Guests     — you maintain it (one row per person; see README for columns)
 *   Responses  — written by this script, one row per guest, latest answers only
 *   Log        — written by this script, every submission ever made (history)
 */

const CONFIG = {
  GUESTS_SHEET: 'Guests',
  RESPONSES_SHEET: 'Responses',
  LOG_SHEET: 'Log',
  // RSVPs close at the end of this day, Pacific time. Leave blank to keep them open.
  DEADLINE: '2027-04-18',
  // How the deadline reads on the RSVP page.
  DEADLINE_LABEL: 'Sunday, April 18, 2027',
  TIMEZONE: 'America/Los_Angeles',
  // Only households with one of these invite_status values can RSVP.
  OPEN_STATUSES: ['SENT'],
  // The RSVP password is NOT stored here (this file is public on GitHub). Set it in
  // Project Settings → Script Properties as RSVP_PASSWORD. Matching ignores capitals.
  PASSWORD_PROPERTY: 'RSVP_PASSWORD',
  MAX_EMAILS: 10,
};

const LODGING_OPTIONS = ['Big Sur Lodge', 'Elsewhere in Big Sur', "Haven't booked yet but will soon!"];

// Old option labels still accepted from pages opened before a rename.
const LODGING_RENAMED = { 'Not sure yet': "Haven't booked yet but will soon!" };

const RESPONSE_HEADERS = [
  'updated_at', 'household_id', 'household_name', 'first_name', 'last_name',
  'attending', 'family_dinner', 'dietary', 'lodging', 'lodging_detail', 'submitted_by',
  'emails',
];

const PASSWORD_ERROR = "That password doesn't match. It's the same one you used for spencerandjenna.com.";

const REQUIRED_GUEST_COLUMNS = [
  'household_id', 'household_name', 'first_name', 'last_name', 'aliases',
  'family_dinner', 'invite_status',
];

// ── Web app entry points ────────────────────────────────────────────────────

function doGet(e) {
  return respond_(() => {
    const params = (e && e.parameter) || {};
    if (params.action === 'config') return getConfig_();
    if (params.action === 'auth') {
      checkPassword_(params.password);
      return { ok: true };
    }
    if (params.action === 'lookup') return lookup_(params.name, params.password);
    throw new UserError('Unknown request.');
  });
}

function doPost(e) {
  return respond_(() => {
    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (err) {
      throw new UserError('Something went wrong sending your RSVP. Please try again.');
    }
    return submit_(payload);
  });
}

/** Run from the Apps Script editor after pasting in new code: creates or updates the
 *  Responses and Log tabs and checks the Guests tab and password are set up. */
function setup() {
  getOrCreateSheet_(CONFIG.RESPONSES_SHEET, RESPONSE_HEADERS);
  getOrCreateSheet_(CONFIG.LOG_SHEET, ['received_at', 'household_id', 'payload']);
  readGuests_(); // fails loudly here if the Guests tab is missing a column
  expectedPassword_(); // fails loudly here if RSVP_PASSWORD isn't set
}

// ── Actions ─────────────────────────────────────────────────────────────────

function getConfig_() {
  return { ok: true, open: isOpen(new Date()), deadlineLabel: CONFIG.DEADLINE_LABEL };
}

function lookup_(name, password) {
  if (!isOpen(new Date())) return { ok: true, closed: true };
  checkPassword_(password);
  const guests = readGuests_();
  const households = findHouseholds(guests, name);
  if (!households.length) return { ok: true, households: [] };
  const responses = readResponses_();
  households.forEach(h => {
    h.previous = previousAnswers(responses, h.id);
    if (h.previous && h.previous.updatedAt instanceof Date) {
      h.previous.updatedAt = Utilities.formatDate(h.previous.updatedAt, CONFIG.TIMEZONE, 'MMMM d, yyyy');
    }
  });
  return { ok: true, households: households };
}

function submit_(payload) {
  if (!isOpen(new Date())) return { ok: true, closed: true };
  checkPassword_(payload && payload.password);
  const guests = readGuests_();
  const now = new Date();
  const rows = buildResponseRows(guests, payload, now);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getOrCreateSheet_(CONFIG.RESPONSES_SHEET, RESPONSE_HEADERS);
    const values = sheet.getDataRange().getValues();
    // Replace this household's earlier answers so Responses holds only the latest.
    for (let r = values.length - 1; r >= 1; r--) {
      if (String(values[r][1]) === String(payload.householdId)) sheet.deleteRow(r + 1);
    }
    rows.forEach(row => sheet.appendRow(row));
    getOrCreateSheet_(CONFIG.LOG_SHEET, ['received_at', 'household_id', 'payload'])
      .appendRow([now, payload.householdId, JSON.stringify(Object.assign({}, payload, { password: undefined }))]);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, saved: rows.length };
}

// ── Pure logic (no Google services; tested locally) ─────────────────────────

class UserError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function passwordMatches(given, expected) {
  return !!expected && String(given == null ? '' : given).trim().toLowerCase() ===
    String(expected).trim().toLowerCase();
}

const EMAIL_PATTERN = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

/** Cleans a list of emails: trims, drops blanks and duplicates, checks each one. */
function parseEmails(list) {
  const seen = {};
  const emails = [];
  (Array.isArray(list) ? list : []).forEach(e => {
    const email = String(e == null ? '' : e).trim();
    if (!email) return;
    if (!EMAIL_PATTERN.test(email)) {
      throw new UserError('"' + email.slice(0, 60) + '" doesn\'t look like an email address.');
    }
    if (!seen[email.toLowerCase()]) {
      seen[email.toLowerCase()] = true;
      emails.push(email);
    }
  });
  if (!emails.length) throw new UserError('Please add at least one email so we can stay in touch.');
  if (emails.length > CONFIG.MAX_EMAILS) {
    throw new UserError('Please add no more than ' + CONFIG.MAX_EMAILS + ' emails.');
  }
  return emails;
}

function normalize(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function parseBool(v) {
  return v === true || /^(true|yes|y|1)$/i.test(String(v).trim());
}

/** Turns the Guests tab (header row + rows) into guest objects. */
function parseGuests(values) {
  const header = values[0].map(h => normalize(h).replace(/ /g, '_'));
  const missing = REQUIRED_GUEST_COLUMNS.filter(c => header.indexOf(c) === -1);
  if (missing.length) {
    throw new Error('Guests tab is missing column(s): ' + missing.join(', '));
  }
  const col = name => header.indexOf(name);
  return values.slice(1)
    .filter(row => String(row[col('household_id')]).trim() && String(row[col('first_name')]).trim())
    .map(row => ({
      householdId: String(row[col('household_id')]).trim(),
      householdName: String(row[col('household_name')]).trim(),
      first: String(row[col('first_name')]).trim(),
      last: String(row[col('last_name')]).trim(),
      aliases: String(row[col('aliases')]).split(/[,;]/).map(a => a.trim()).filter(Boolean),
      familyDinner: parseBool(row[col('family_dinner')]),
      status: String(row[col('invite_status')]).trim().toUpperCase(),
    }));
}

/** Every "first last" a guest can be found by: first name or alias, with the
 *  full last name or any part of a hyphenated/multi-word last name. */
function nameKeys(guest) {
  if (!guest.last) return [];
  const last = normalize(guest.last);
  const lasts = [last, last.replace(/ /g, '')].concat(last.split(' '));
  const keys = [];
  [guest.first].concat(guest.aliases).forEach(f => {
    lasts.forEach(l => keys.push(normalize(f) + ' ' + l));
  });
  return keys;
}

function guestKey(first, last) {
  return normalize(first + ' ' + last);
}

/** Households (open to RSVP) that contain a guest matching the typed full name. */
function findHouseholds(guests, query) {
  const q = normalize(query);
  if (q.split(' ').length < 2) return [];
  const open = guests.filter(g => CONFIG.OPEN_STATUSES.indexOf(g.status) !== -1);
  const ids = [];
  open.forEach(g => {
    if (nameKeys(g).indexOf(q) !== -1 && ids.indexOf(g.householdId) === -1) ids.push(g.householdId);
  });
  return ids.map(id => {
    const members = open.filter(g => g.householdId === id);
    return {
      id: id,
      name: members[0].householdName,
      familyDinner: members.some(m => m.familyDinner),
      members: members.map(m => ({ first: m.first, last: m.last })),
    };
  });
}

/** Earlier answers for a household, keyed by guestKey, for pre-filling the form. */
function previousAnswers(responseValues, householdId) {
  const rows = responseValues.slice(1).filter(r => String(r[1]) === String(householdId));
  if (!rows.length) return null;
  const guests = {};
  rows.forEach(r => {
    guests[guestKey(r[3], r[4])] = {
      attending: r[5] === 'Yes' ? 'yes' : r[5] === 'No' ? 'no' : '',
      familyDinner: r[6] === 'Yes' ? 'yes' : r[6] === 'No' ? 'no' : '',
      dietary: String(r[7] || ''),
    };
  });
  return {
    updatedAt: rows[0][0],
    lodging: LODGING_RENAMED[rows[0][8]] || String(rows[0][8] || ''),
    lodgingDetail: String(rows[0][9] || ''),
    emails: String(rows[0][11] || '').split(',').map(e => e.trim()).filter(Boolean),
    guests: guests,
  };
}

/** Validates a submission against the guest list and returns Responses rows. */
function buildResponseRows(guests, payload, timestamp) {
  if (!payload || !payload.householdId || !Array.isArray(payload.guests)) {
    throw new UserError('Something went wrong sending your RSVP. Please try again.');
  }
  const members = guests.filter(g => g.householdId === String(payload.householdId) &&
    CONFIG.OPEN_STATUSES.indexOf(g.status) !== -1);
  if (!members.length) {
    throw new UserError("We couldn't find your invitation. Please email us.");
  }
  const familyDinner = members.some(m => m.familyDinner);
  const answers = {};
  payload.guests.forEach(a => { if (a) answers[guestKey(a.first, a.last)] = a; });

  const clean = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
  let anyAttending = false;
  const perGuest = members.map(m => {
    const a = answers[guestKey(m.first, m.last)];
    if (!a || (a.attending !== 'yes' && a.attending !== 'no')) {
      throw new UserError('Please let us know whether ' + m.first + ' can attend.');
    }
    const attending = a.attending === 'yes';
    if (attending) anyAttending = true;
    let dinner = '';
    if (familyDinner && attending) {
      if (a.familyDinner !== 'yes' && a.familyDinner !== 'no') {
        throw new UserError('Please let us know whether ' + m.first + ' will join the family dinner.');
      }
      dinner = a.familyDinner === 'yes' ? 'Yes' : 'No';
    }
    return { m: m, attending: attending, dinner: dinner, dietary: attending ? clean(a.dietary, 300) : '' };
  });

  // Lodging and emails are only asked when someone in the party is coming.
  let lodging = '';
  let lodgingDetail = '';
  let emails = '';
  if (anyAttending) {
    lodging = clean(payload.lodging, 50);
    lodging = LODGING_RENAMED[lodging] || lodging;
    if (LODGING_OPTIONS.indexOf(lodging) === -1) {
      throw new UserError("Please let us know where you're staying.");
    }
    lodgingDetail = lodging === 'Elsewhere in Big Sur' ? clean(payload.lodgingDetail, 200) : '';
    emails = parseEmails(payload.emails).join(', ');
  }

  const submittedBy = clean(payload.lookupName, 100);
  return perGuest.map(p => [
    timestamp, p.m.householdId, p.m.householdName, p.m.first, p.m.last,
    p.attending ? 'Yes' : 'No', p.dinner, p.dietary, lodging, lodgingDetail, submittedBy, emails,
  ]);
}

function isOpen(now) {
  if (!CONFIG.DEADLINE) return true;
  return Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy-MM-dd') <= CONFIG.DEADLINE;
}

// ── Google Sheets helpers ───────────────────────────────────────────────────

function readGuests_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(CONFIG.GUESTS_SHEET);
  if (!sheet) throw new Error('No tab named "' + CONFIG.GUESTS_SHEET + '" in this spreadsheet.');
  return parseGuests(sheet.getDataRange().getValues());
}

function readResponses_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(CONFIG.RESPONSES_SHEET);
  return sheet ? sheet.getDataRange().getValues() : [RESPONSE_HEADERS];
}

function getOrCreateSheet_(name, headers) {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    return sheet;
  }
  // Add any columns introduced since the tab was created (e.g. "emails").
  const header = sheet.getRange(1, 1, 1, headers.length);
  if (header.getValues()[0].some((h, i) => h !== headers[i])) header.setValues([headers]);
  return sheet;
}

function expectedPassword_() {
  const expected = PropertiesService.getScriptProperties().getProperty(CONFIG.PASSWORD_PROPERTY);
  if (!expected) {
    throw new Error('Set the ' + CONFIG.PASSWORD_PROPERTY + ' script property (Project Settings → Script Properties).');
  }
  return expected;
}

function checkPassword_(given) {
  if (!passwordMatches(given, expectedPassword_())) throw new UserError(PASSWORD_ERROR, 'password');
}

function respond_(fn) {
  let body;
  try {
    body = fn();
  } catch (err) {
    if (!(err instanceof UserError)) console.error(err);
    body = {
      ok: false,
      error: err instanceof UserError ? err.message
        : 'Something went wrong on our end. Please try again, or email us.',
    };
    if (err instanceof UserError && err.code) body.code = err.code;
  }
  return ContentService.createTextOutput(JSON.stringify(body))
    .setMimeType(ContentService.MimeType.JSON);
}
