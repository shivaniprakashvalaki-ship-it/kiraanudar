'use strict';
/**
 * Pure business logic. No database, no Express. Everything here is unit-testable.
 *
 * Money rule: never use floating point for rupees. All arithmetic is done in
 * integer paise; strings like "1100.00" are only used at the edges (DB / API).
 */

const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Kolkata';
const MAX_AMOUNT_PAISE = 10000000 * 100; // Rs 1,00,00,000 per single entry

/* ------------------------------ dates ------------------------------ */

/** Today's date in the shop's timezone as YYYY-MM-DD (Vercel servers run in UTC). */
function todayStr() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function dateToUtcMs(s) {
  return Date.parse(`${s}T00:00:00Z`);
}

/** Whole days from a to b (b - a). */
function daysBetween(a, b) {
  return Math.round((dateToUtcMs(b) - dateToUtcMs(a)) / 86400000);
}

function addDays(s, n) {
  const dt = new Date(dateToUtcMs(s) + n * 86400000);
  return dt.toISOString().slice(0, 10);
}

/** First day of the month that is `back` months before the month of `s`. */
function monthStartBack(s, back) {
  let y = Number(s.slice(0, 4));
  let m = Number(s.slice(5, 7)) - back;
  while (m < 1) {
    m += 12;
    y -= 1;
  }
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

function lastDayOfMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/* ------------------------------ money ------------------------------ */

/** "1100.50" | 1100.5 -> 110050. Returns null if not a valid positive-format amount. */
function parseMoney(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    value = String(value);
  }
  if (typeof value !== 'string') return null;
  const s = value.trim().replace(/,/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

/** numeric string from Postgres ("1000.00") -> paise. */
function toPaise(numericString) {
  if (numericString === null || numericString === undefined) return 0;
  return Math.round(Number(numericString) * 100);
}

function paiseToStr(p) {
  const neg = p < 0;
  const abs = Math.abs(p);
  const s = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

/** 110050 -> "1,100.50"; 110000 -> "1,100" (Indian digit grouping). */
function formatInr(p) {
  const whole = p % 100 === 0;
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(p / 100);
}

/* --------------------------- ledger logic --------------------------- */

const KIND_ORDER = { credit: 0, payment: 1 };

/** Chronological order. Same day: credits first, then payments, then insertion order. */
function sortEntries(entries) {
  return entries.slice().sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    return a.id - b.id;
  });
}

/**
 * Walks entries in order and returns the first point where the running balance
 * would drop below zero, or null. Used to reject over-payments (including
 * back-dated ones) and removal of credits that payments depend on.
 */
function firstNegativeBalance(entries) {
  let bal = 0;
  for (const e of sortEntries(entries)) {
    bal += e.kind === 'credit' ? e.amount_p : -e.amount_p;
    if (bal < 0) return { date: e.date, balance_p: bal };
  }
  return null;
}

/**
 * First-in-first-out allocation: payments clear the oldest credit first.
 * This is how a shopkeeper thinks about it and it is what makes "overdue"
 * accurate per entry instead of per customer.
 *
 * credits: [{ id, txn_date, amount_p, due_date|null }] (any order)
 */
function dueSummary(credits, totalPaidP, today) {
  const ordered = credits.slice().sort((a, b) => {
    if (a.txn_date !== b.txn_date) return a.txn_date < b.txn_date ? -1 : 1;
    return a.id - b.id;
  });
  let pool = Math.max(0, totalPaidP);
  const open = [];
  for (const c of ordered) {
    const applied = Math.min(c.amount_p, pool);
    pool -= applied;
    const unpaid = c.amount_p - applied;
    if (unpaid > 0) open.push({ ...c, unpaid_p: unpaid });
  }
  const outstandingP = open.reduce((s, c) => s + c.unpaid_p, 0);
  const overdue = open.filter((c) => c.due_date && c.due_date < today);
  const overdueAmountP = overdue.reduce((s, c) => s + c.unpaid_p, 0);
  const dueDates = open.filter((c) => c.due_date).map((c) => c.due_date).sort();
  let status = 'paid';
  if (outstandingP > 0) status = overdueAmountP > 0 ? 'overdue' : 'pending';
  return {
    outstanding_p: outstandingP,
    overdue_amount_p: overdueAmountP,
    overdue_days: overdue.length ? daysBetween(overdue.map((c) => c.due_date).sort()[0], today) : 0,
    oldest_unpaid_date: open.length ? open[0].txn_date : null,
    due_date: dueDates.length ? dueDates[0] : null,
    status,
  };
}

/* ------------------------ phone and reminders ------------------------ */

/** Returns a 10 digit Indian mobile number or null. Accepts +91 / 91 / 0 prefixes. */
function normalizeMobile(raw) {
  if (typeof raw !== 'string') return null;
  let d = raw.replace(/[\s\-().]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

function reminderMessage({ name, shopName, outstandingP }) {
  return (
    `Hello ${name}, your pending balance at ${shopName} is \u20B9${formatInr(outstandingP)}. ` +
    'Kindly clear the pending amount at your convenience. Thank you for shopping with us!'
  );
}

module.exports = {
  TIMEZONE,
  MAX_AMOUNT_PAISE,
  todayStr,
  isValidDate,
  daysBetween,
  addDays,
  monthStartBack,
  lastDayOfMonth,
  parseMoney,
  toPaise,
  paiseToStr,
  formatInr,
  sortEntries,
  firstNegativeBalance,
  dueSummary,
  normalizeMobile,
  reminderMessage,
};
