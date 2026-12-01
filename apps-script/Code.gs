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
 *   Text list  — written by this script, every opted-in phone number (one per row)
 *   Registry   — you maintain it (one row per gift; see README for columns)
 *   Gifts      — written by this script, every registry claim (who, what, when)
 */

const CONFIG = {
  GUESTS_SHEET: 'Guests',
  RESPONSES_SHEET: 'Responses',
  LOG_SHEET: 'Log',
  TEXT_LIST_SHEET: 'Text list',
  REGISTRY_SHEET: 'Registry',
  GIFTS_SHEET: 'Gifts',
  SECTIONS_SHEET: 'Sections',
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
  // Shipping address shown to guests after they claim a gift. It's a Script Property too,
  // so it's never in this public file. Line breaks are kept.
  ADDRESS_PROPERTY: 'SHIP_ADDRESS',
  // Cash funds: your Venmo username (without @) and Zelle email or phone, also Script
  // Properties. Leave either one unset to hide it.
  VENMO_PROPERTY: 'VENMO_USERNAME',
  ZELLE_PROPERTY: 'ZELLE',
  MAX_EMAILS: 10,
  MAX_PHONES: 4,
};

const LODGING_OPTIONS = ['Big Sur Lodge', 'Elsewhere in Big Sur', "Haven't booked yet but will soon!"];

// Old option labels still accepted from pages opened before a rename.
const LODGING_RENAMED = { 'Not sure yet': "Haven't booked yet but will soon!" };

const RESPONSE_HEADERS = [
  'updated_at', 'household_id', 'household_name', 'first_name', 'last_name',
  'attending', 'family_dinner', 'dietary', 'lodging', 'lodging_detail', 'submitted_by',
  'emails', 'phones', 'friends_bbq',
];

const TEXT_LIST_HEADERS = ['phone', 'household_id', 'household_name', 'updated_at'];

const REGISTRY_HEADERS = [
  'item_id', 'name', 'store', 'link', 'price', 'image', 'wanted', 'notes', 'type', 'category', 'description',
];
const SECTION_HEADERS = ['category', 'description', 'image'];
// Where gifts and funds go when their category cell is blank.
const DEFAULT_GIFT_CATEGORY = 'Gifts';
const DEFAULT_FUND_CATEGORY = 'Cash funds';
const REQUIRED_REGISTRY_COLUMNS = ['item_id', 'name', 'link', 'wanted'];
const GIFT_HEADERS = [
  'claimed_at', 'claim_id', 'item_id', 'item_name', 'quantity', 'name', 'email', 'note',
  'status', 'released_at', 'amount',
];
const TAKEN_ERROR = "Someone just claimed this one, so it's no longer available. Thank you for thinking of it!";

const PASSWORD_ERROR = "That password doesn't match. Please check the one you received with your invite.";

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
    if (params.action === 'registry') return registry_(params.password);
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
    if (payload && payload.action === 'claim') return claim_(payload);
    if (payload && payload.action === 'release') return release_(payload);
    if (payload && payload.action === 'contribute') return contribute_(payload);
    return submit_(payload);
  });
}

/** Run from the Apps Script editor after pasting in new code: creates or updates the
 *  Responses and Log tabs and checks the Guests tab and password are set up. */
function setup() {
  getOrCreateSheet_(CONFIG.RESPONSES_SHEET, RESPONSE_HEADERS);
  getOrCreateSheet_(CONFIG.LOG_SHEET, ['received_at', 'household_id', 'payload']);
  refreshTextList_();
  ensureSheet_(CONFIG.REGISTRY_SHEET, REGISTRY_HEADERS);
  getOrCreateSheet_(CONFIG.GIFTS_SHEET, GIFT_HEADERS);
  ensureSheet_(CONFIG.SECTIONS_SHEET, SECTION_HEADERS);
  readGuests_(); // fails loudly here if the Guests tab is missing a column
  readRegistry_(); // fails loudly here if the Registry tab is missing a column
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
    // Column 1 is the timestamp; everything after it is stored as typed.
    writeRowsAsText_(sheet, sheet.getLastRow() + 1, rows, 2);
    refreshTextList_();
    getOrCreateSheet_(CONFIG.LOG_SHEET, ['received_at', 'household_id', 'payload'])
      .appendRow([now, payload.householdId, JSON.stringify(Object.assign({}, payload, { password: undefined }))]);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, saved: rows.length };
}

/** Registry items with how many are still needed, grouped into sections, plus the
 *  shipping address and the ways to give to a cash fund. */
function registry_(password) {
  checkPassword_(password);
  const items = registryItems(readRegistry_(), claimedCounts(readGifts_()));
  const props = PropertiesService.getScriptProperties();
  return {
    ok: true,
    items: items,
    sections: buildSections(items, readSections_()),
    address: formatAddress(props.getProperty(CONFIG.ADDRESS_PROPERTY)),
    venmo: String(props.getProperty(CONFIG.VENMO_PROPERTY) || '').trim().replace(/^@/, ''),
    zelle: String(props.getProperty(CONFIG.ZELLE_PROPERTY) || '').trim(),
  };
}

/** A guest letting us know they gave to a cash fund (the money itself goes by Venmo/Zelle). */
function contribute_(payload) {
  checkPassword_(payload.password);
  const row = buildContributionRow(readRegistry_(), payload, new Date(), Utilities.getUuid());
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getOrCreateSheet_(CONFIG.GIFTS_SHEET, GIFT_HEADERS);
    writeRowsAsText_(sheet, sheet.getLastRow() + 1, [row], 2);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

function claim_(payload) {
  checkPassword_(payload.password);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    // Read inside the lock so two guests can't claim the last one at the same moment.
    const items = readRegistry_();
    const row = buildClaimRow(items, readGifts_(), payload, new Date(), Utilities.getUuid());
    const sheet = getOrCreateSheet_(CONFIG.GIFTS_SHEET, GIFT_HEADERS);
    writeRowsAsText_(sheet, sheet.getLastRow() + 1, [row], 2);
    const item = registryItems(items, claimedCounts(readGifts_())).filter(i => i.id === row[2])[0];
    return { ok: true, claimId: row[1], quantity: row[4], item: item };
  } finally {
    lock.releaseLock();
  }
}

function release_(payload) {
  checkPassword_(payload.password);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getOrCreateSheet_(CONFIG.GIFTS_SHEET, GIFT_HEADERS);
    const gifts = sheet.getDataRange().getValues();
    const r = findClaim(gifts, payload.claimId);
    if (r === -1) throw new UserError("We couldn't find that reservation. Please email us and we'll sort it out.");
    if (gifts[r][8] === 'Claimed') sheet.getRange(r + 1, 9, 1, 2).setValues([['Released', new Date()]]);
    const item = registryItems(readRegistry_(), claimedCounts(readGifts_()))
      .filter(i => i.id === String(gifts[r][2]))[0] || null;
    return { ok: true, item: item };
  } finally {
    lock.releaseLock();
  }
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

/** Turns a typed phone number into +15551234567 form, or returns '' if it isn't one.
 *  US numbers can be typed any way (10 digits, or 11 starting with 1); other countries
 *  need a leading +. */
function normalizePhone(s) {
  const raw = String(s == null ? '' : s).trim();
  const digits = raw.replace(/[^0-9]/g, '');
  if (raw.charAt(0) === '+') {
    if (/^1/.test(digits)) return digits.length === 11 ? '+' + digits : '';
    return digits.length >= 8 && digits.length <= 15 ? '+' + digits : '';
  }
  if (digits.length === 10 && /^[2-9]/.test(digits)) return '+1' + digits;
  if (digits.length === 11 && /^1[2-9]/.test(digits)) return '+' + digits;
  return '';
}

/** Cleans a list of phone numbers: normalizes, drops blanks and duplicates, checks each one. */
function parsePhones(list) {
  const phones = [];
  (Array.isArray(list) ? list : []).forEach(p => {
    const typed = String(p == null ? '' : p).trim();
    if (!typed) return;
    const phone = normalizePhone(typed);
    if (!phone) {
      throw new UserError('"' + typed.slice(0, 40) + '" doesn\'t look like a phone number. ' +
        'For numbers outside the US, start with + and the country code.');
    }
    if (phones.indexOf(phone) === -1) phones.push(phone);
  });
  if (!phones.length) throw new UserError('Please add a phone number for texts, or uncheck the texting box.');
  if (phones.length > CONFIG.MAX_PHONES) {
    throw new UserError('Please add no more than ' + CONFIG.MAX_PHONES + ' phone numbers.');
  }
  return phones;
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
  // Optional friends_bbq column; without it, everyone not at the family dinner is asked.
  const hasBbqColumn = col('friends_bbq') !== -1;
  return values.slice(1)
    .filter(row => String(row[col('household_id')]).trim() && String(row[col('first_name')]).trim())
    .map(row => ({
      householdId: String(row[col('household_id')]).trim(),
      householdName: String(row[col('household_name')]).trim(),
      first: String(row[col('first_name')]).trim(),
      last: String(row[col('last_name')]).trim(),
      aliases: String(row[col('aliases')]).split(/[,;]/).map(a => a.trim()).filter(Boolean),
      familyDinner: parseBool(row[col('family_dinner')]),
      friendsBbq: hasBbqColumn ? parseBool(row[col('friends_bbq')]) : !parseBool(row[col('family_dinner')]),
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
      friendsBbq: members.some(m => m.friendsBbq),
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
      friendsBbq: r[13] === 'Yes' ? 'yes' : r[13] === 'No' ? 'no' : '',
      dietary: String(r[7] || ''),
    };
  });
  return {
    updatedAt: rows[0][0],
    lodging: LODGING_RENAMED[rows[0][8]] || String(rows[0][8] || ''),
    lodgingDetail: String(rows[0][9] || ''),
    emails: String(rows[0][11] || '').split(',').map(e => e.trim()).filter(Boolean),
    phones: String(rows[0][12] || '').split(',').map(p => p.trim()).filter(Boolean),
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
  const friendsBbq = members.some(m => m.friendsBbq);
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
    let bbq = '';
    if (friendsBbq && attending) {
      if (a.friendsBbq !== 'yes' && a.friendsBbq !== 'no') {
        throw new UserError('Please let us know whether ' + m.first + ' will join the friends barbecue.');
      }
      bbq = a.friendsBbq === 'yes' ? 'Yes' : 'No';
    }
    return { m: m, attending: attending, dinner: dinner, bbq: bbq, dietary: attending ? clean(a.dietary, 300) : '' };
  });

  // Lodging, emails and texts are only asked when someone in the party is coming.
  let lodging = '';
  let lodgingDetail = '';
  let emails = '';
  let phones = '';
  if (anyAttending) {
    lodging = clean(payload.lodging, 50);
    lodging = LODGING_RENAMED[lodging] || lodging;
    if (LODGING_OPTIONS.indexOf(lodging) === -1) {
      throw new UserError("Please let us know where you're staying.");
    }
    lodgingDetail = lodging === 'Elsewhere in Big Sur' ? clean(payload.lodgingDetail, 200) : '';
    emails = parseEmails(payload.emails).join(', ');
    // Texting is opt-in: numbers are only saved when the guest checked the box.
    if (payload.textOptIn === true) phones = parsePhones(payload.phones).join(', ');
  }

  const submittedBy = clean(payload.lookupName, 100);
  return perGuest.map(p => [
    timestamp, p.m.householdId, p.m.householdName, p.m.first, p.m.last,
    p.attending ? 'Yes' : 'No', p.dinner, p.dietary, lodging, lodgingDetail, submittedBy, emails, phones, p.bbq,
  ]);
}

/** Every opted-in phone number from the Responses tab, once each, for the Text list tab. */
function textListRows(responseValues) {
  const seen = {};
  const rows = [];
  responseValues.slice(1).forEach(r => {
    String(r[12] || '').split(',').map(p => p.trim()).forEach(p => {
      // Skip anything that isn't a saved number, e.g. an old "#ERROR!" cell.
      if (p.charAt(0) !== '+' || seen[p]) return;
      seen[p] = true;
      rows.push([p, r[1], r[2], r[0]]);
    });
  });
  return rows;
}

/** Script Properties are one line, so the address is split into lines here: at each "|"
 *  if there are any, otherwise street on the first line and city, state, ZIP on the second
 *  ("123 Main St, Springfield, IL 62701" → "123 Main St" / "Springfield, IL 62701"). */
function formatAddress(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return '';
  if (/[|\n]/.test(text)) return text.split(/\s*[|\n]\s*/).filter(Boolean).join('\n');
  const parts = text.split(/\s*,\s*/);
  return parts.length < 3 ? text : parts[0] + '\n' + parts.slice(1).join(', ');
}

/** The picture for a registry row: a URL or repo path typed in the cell, or the URL
 *  inside an =IMAGE("...") formula (which shows the photo in the Sheet too). */
function imageFromCell(value, formula) {
  const m = /^=\s*IMAGE\(\s*"([^"]+)"/i.exec(String(formula || ''));
  if (m) return m[1].trim();
  return String(value == null ? '' : value).trim();
}

/** Turns the Registry tab (header row + rows) into items, in sheet order. `formulas` is
 *  the same range's formulas, used only to read =IMAGE() cells. */
function parseRegistry(values, formulas) {
  if (!values.length) return [];
  const header = values[0].map(h => normalize(h).replace(/ /g, '_'));
  const missing = REQUIRED_REGISTRY_COLUMNS.filter(c => header.indexOf(c) === -1);
  if (missing.length) throw new Error('Registry tab is missing column(s): ' + missing.join(', '));
  const cell = (row, name) => {
    const i = header.indexOf(name);
    return i === -1 || row[i] == null ? '' : String(row[i]).trim();
  };
  const imageCol = header.indexOf('image');
  return values.slice(1)
    .map((row, r) => ({ row: row, formulas: (formulas && formulas[r + 1]) || [] }))
    .filter(x => cell(x.row, 'item_id') && cell(x.row, 'name'))
    .map(x => {
      const row = x.row;
      const price = parseFloat(cell(row, 'price').replace(/[$,]/g, ''));
      const wanted = parseInt(cell(row, 'wanted'), 10);
      const isFund = /^fund/i.test(cell(row, 'type'));
      return {
        id: cell(row, 'item_id'),
        type: isFund ? 'fund' : 'gift',
        name: cell(row, 'name'),
        store: cell(row, 'store'),
        link: cell(row, 'link'),
        price: isNaN(price) ? null : price,
        image: imageCol === -1 ? '' : imageFromCell(row[imageCol], x.formulas[imageCol]),
        wanted: wanted > 0 ? wanted : 1,
        notes: cell(row, 'notes'),
        description: cell(row, 'description'),
        category: cell(row, 'category') || (isFund ? DEFAULT_FUND_CATEGORY : DEFAULT_GIFT_CATEGORY),
      };
    });
}

/** The Sections tab: one row per category with its blurb and photo, in the order to show. */
function parseSections(values, formulas) {
  if (!values.length) return [];
  const header = values[0].map(h => normalize(h).replace(/ /g, '_'));
  const col = name => header.indexOf(name);
  const text = (row, name) => col(name) === -1 || row[col(name)] == null ? '' : String(row[col(name)]).trim();
  return values.slice(1)
    .map((row, r) => ({
      name: text(row, 'category'),
      description: text(row, 'description'),
      image: col('image') === -1 ? '' : imageFromCell(row[col('image')], ((formulas && formulas[r + 1]) || [])[col('image')]),
    }))
    .filter(sec => sec.name);
}

/** The sections guests see, each with the ids of its items in sheet order. Sections
 *  follow the Sections tab's order; any category not listed there comes after, in the
 *  order it first appears in the Registry tab. Sections with no items are left out. */
function buildSections(items, sectionRows) {
  const key = s => normalize(s);
  const byKey = {};
  const order = [];
  const add = (name, info) => {
    const k = key(name);
    if (byKey[k]) return byKey[k];
    byKey[k] = { name: name, description: info ? info.description : '', image: info ? info.image : '', itemIds: [] };
    order.push(k);
    return byKey[k];
  };
  sectionRows.forEach(sec => add(sec.name, sec));
  items.forEach(i => add(i.category).itemIds.push(i.id));
  return order.map(k => byKey[k]).filter(sec => sec.itemIds.length);
}

/** How many of each item are claimed (released claims don't count). */
function claimedCounts(giftValues) {
  const counts = {};
  giftValues.slice(1).forEach(r => {
    if (r[8] !== 'Claimed') return;
    const id = String(r[2]);
    counts[id] = (counts[id] || 0) + (parseInt(r[4], 10) || 0);
  });
  return counts;
}

/** Items as guests see them: never who claimed or gave what, just how many gifts are still
 *  needed. Funds never run out. */
function registryItems(items, counts) {
  return items.map(i => i.type === 'fund' ? Object.assign({}, i, { claimed: 0, remaining: null }) : Object.assign({}, i, {
    claimed: Math.min(counts[i.id] || 0, i.wanted),
    remaining: Math.max(0, i.wanted - (counts[i.id] || 0)),
  }));
}

/** Validates a cash-fund contribution note and returns its Gifts row. */
function buildContributionRow(items, payload, timestamp, id) {
  const fund = items.filter(i => i.id === String(payload.itemId || '') && i.type === 'fund')[0];
  if (!fund) throw new UserError("We couldn't find that fund. Please refresh the page and try again.");
  const clean = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
  const name = clean(payload.name, 100);
  if (!name) throw new UserError('Please add your name so we know who to thank.');
  const email = clean(payload.email, 200);
  if (email && !EMAIL_PATTERN.test(email)) {
    throw new UserError('"' + email.slice(0, 60) + "\" doesn't look like an email address.");
  }
  const typed = clean(payload.amount, 20);
  const amount = typed ? parseFloat(typed.replace(/[$,]/g, '')) : '';
  if (typed && !(amount > 0)) throw new UserError('Please enter the amount as a number, like 50, or leave it blank.');
  return [timestamp, id, fund.id, fund.name, '', name, email, clean(payload.note, 300), 'Given', '', amount];
}

/** Validates a claim and returns its Gifts row. */
function buildClaimRow(items, giftValues, payload, timestamp, claimId) {
  const item = items.filter(i => i.id === String(payload.itemId || '') && i.type !== 'fund')[0];
  if (!item) throw new UserError("We couldn't find that gift. Please refresh the page and try again.");
  const remaining = registryItems([item], claimedCounts(giftValues))[0].remaining;
  if (remaining < 1) throw new UserError(TAKEN_ERROR, 'taken');
  const quantity = parseInt(payload.quantity, 10) || 1;
  if (quantity < 1 || quantity > remaining) {
    throw new UserError(remaining === 1 ? 'Only 1 is still needed.' : 'Please choose between 1 and ' + remaining + '.');
  }
  const clean = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
  const name = clean(payload.name, 100);
  if (!name) throw new UserError('Please add your name so we know who to thank.');
  const email = clean(payload.email, 200);
  if (email && !EMAIL_PATTERN.test(email)) {
    throw new UserError('"' + email.slice(0, 60) + "\" doesn't look like an email address.");
  }
  return [timestamp, claimId, item.id, item.name, quantity, name, email, clean(payload.note, 300), 'Claimed', '', ''];
}

/** Row index of a claim in the Gifts tab, or -1. */
function findClaim(giftValues, claimId) {
  if (!claimId) return -1;
  for (let r = 1; r < giftValues.length; r++) {
    if (String(giftValues[r][1]) === String(claimId)) return r;
  }
  return -1;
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

function readRegistry_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(CONFIG.REGISTRY_SHEET);
  if (!sheet) return [];
  const range = sheet.getDataRange();
  return parseRegistry(range.getValues(), range.getFormulas());
}

function readSections_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(CONFIG.SECTIONS_SHEET);
  if (!sheet) return [];
  const range = sheet.getDataRange();
  return parseSections(range.getValues(), range.getFormulas());
}

function readGifts_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(CONFIG.GIFTS_SHEET);
  return sheet ? sheet.getDataRange().getValues() : [GIFT_HEADERS];
}

/** Creates a tab with a header row if it doesn't exist. On an existing tab it only adds
 *  missing columns at the end, never moving or renaming the ones you have. */
function ensureSheet_(name, headers) {
  const ss = SpreadsheetApp.getActive();
  const existing = ss.getSheetByName(name);
  if (existing) {
    const lastCol = Math.max(existing.getLastColumn(), 1);
    const have = existing.getRange(1, 1, 1, lastCol).getValues()[0].map(h => normalize(h).replace(/ /g, '_'));
    const missing = headers.filter(h => have.indexOf(h) === -1);
    if (missing.length) existing.getRange(1, have.filter(String).length + 1, 1, missing.length).setValues([missing]);
    return;
  }
  const sheet = ss.insertSheet(name);
  sheet.appendRow(headers);
  sheet.setFrozenRows(1);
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
  // Add any columns introduced since the tab was created (e.g. "phones").
  const header = sheet.getRange(1, 1, 1, headers.length);
  if (header.getValues()[0].some((h, i) => h !== headers[i])) header.setValues([headers]);
  return sheet;
}

/** Writes rows starting at startRow, with columns from textFromCol on set to plain text
 *  first. Otherwise Sheets reads guest-typed values like "+15551234567" or "=..." as
 *  formulas (showing #ERROR!) or numbers. appendRow ignores the column format, so
 *  rows are written as a block with setValues instead. */
function writeRowsAsText_(sheet, startRow, rows, textFromCol) {
  if (!rows.length) return;
  const width = rows[0].length;
  sheet.getRange(startRow, textFromCol, rows.length, width - textFromCol + 1).setNumberFormat('@');
  sheet.getRange(startRow, 1, rows.length, width).setValues(rows);
}

/** Rebuilds the Text list tab from Responses, so it always matches the latest answers. */
function refreshTextList_() {
  const sheet = getOrCreateSheet_(CONFIG.TEXT_LIST_SHEET, TEXT_LIST_HEADERS);
  const rows = textListRows(readResponses_());
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, TEXT_LIST_HEADERS.length).clearContent();
  // phone, household_id and household_name as text; updated_at stays a date.
  writeRowsAsText_(sheet, 2, rows.map(r => r.slice(0, 3)), 1);
  if (rows.length) sheet.getRange(2, 4, rows.length, 1).setValues(rows.map(r => [r[3]]));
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
