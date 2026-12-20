'use strict';
/**
 * Module 9: reports and CSV export.
 * Every report is returned in one generic shape { title, period, columns, rows, totals, notes }
 * so the same data feeds the on-screen table, the print view and the CSV download.
 */
const express = require('express');
const db = require('./db');
const L = require('./logic');
const { ApiError, asyncHandler } = require('./http');
const { Validator } = require('./validate');
const { loadSummaries, METHOD_LABEL } = require('./summaries');
const { sendCsv } = require('./csv');

const router = express.Router();

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)} ${iso.slice(0, 4)}`;
const STATUS_LABEL = { paid: 'Paid', pending: 'Pending', overdue: 'Overdue' };

const TYPES = {
  'daily-credit': 'Daily credit report',
  'daily-payment': 'Daily payment report',
  monthly: 'Monthly credit & collection report',
  outstanding: 'Outstanding dues report',
  overall: 'Overall credit & collection report',
};

async function dailyCredit(userId, date) {
  const r = await db.query(
    `SELECT cr.txn_date, c.code, c.name, cr.description, cr.quantity, cr.amount, cr.due_date
       FROM credits cr JOIN customers c ON c.id = cr.customer_id
      WHERE cr.user_id = $1 AND cr.voided_at IS NULL AND cr.txn_date = $2
      ORDER BY cr.id`,
    [userId, date]
  );
  let total = 0;
  const rows = r.rows.map((x) => {
    total += L.toPaise(x.amount);
    return { date: x.txn_date, code: x.code, customer: x.name, description: x.description, quantity: x.quantity, amount: x.amount, due_date: x.due_date };
  });
  return {
    period: longDate(date),
    columns: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'code', label: 'ID', type: 'text' },
      { key: 'customer', label: 'Customer', type: 'text' },
      { key: 'description', label: 'Description', type: 'text' },
      { key: 'quantity', label: 'Qty', type: 'text' },
      { key: 'amount', label: 'Credit given', type: 'money' },
      { key: 'due_date', label: 'Due date', type: 'date' },
    ],
    rows,
    totals: { customer: `Total (${rows.length} entr${rows.length === 1 ? 'y' : 'ies'})`, amount: L.paiseToStr(total) },
    notes: [],
  };
}

async function dailyPayment(userId, date) {
  const r = await db.query(
    `SELECT p.pay_date, c.code, c.name, p.method, p.reference, p.amount, p.remarks
       FROM payments p JOIN customers c ON c.id = p.customer_id
      WHERE p.user_id = $1 AND p.voided_at IS NULL AND p.pay_date = $2
      ORDER BY p.id`,
    [userId, date]
  );
  let total = 0;
  const byMethod = {};
  const rows = r.rows.map((x) => {
    const p = L.toPaise(x.amount);
    total += p;
    byMethod[x.method] = (byMethod[x.method] || 0) + p;
    return { date: x.pay_date, code: x.code, customer: x.name, method: METHOD_LABEL[x.method] || x.method, reference: x.reference, amount: x.amount, remarks: x.remarks };
  });
  return {
    period: longDate(date),
    columns: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'code', label: 'ID', type: 'text' },
      { key: 'customer', label: 'Customer', type: 'text' },
      { key: 'method', label: 'Method', type: 'text' },
      { key: 'reference', label: 'Reference', type: 'text' },
      { key: 'amount', label: 'Amount received', type: 'money' },
      { key: 'remarks', label: 'Remarks', type: 'text' },
    ],
    rows,
    totals: { customer: `Total (${rows.length} payment${rows.length === 1 ? '' : 's'})`, amount: L.paiseToStr(total) },
    notes: Object.keys(byMethod).map((m) => `${METHOD_LABEL[m] || m}: \u20B9${L.formatInr(byMethod[m])}`),
  };
}

async function monthly(userId, month) {
  const from = `${month}-01`;
  const to = L.lastDayOfMonth(month);
  const r = await db.query(
    `SELECT c.code, c.name,
            COALESCE((SELECT SUM(amount) FROM credits  WHERE user_id = $1 AND customer_id = c.id AND voided_at IS NULL AND txn_date BETWEEN $2 AND $3), 0) AS credit,
            COALESCE((SELECT SUM(amount) FROM payments WHERE user_id = $1 AND customer_id = c.id AND voided_at IS NULL AND pay_date BETWEEN $2 AND $3), 0) AS payment
       FROM customers c WHERE c.user_id = $1 ORDER BY lower(c.name), c.id`,
    [userId, from, to]
  );
  let tc = 0;
  let tp = 0;
  const rows = [];
  for (const x of r.rows) {
    const c = L.toPaise(x.credit);
    const p = L.toPaise(x.payment);
    if (c === 0 && p === 0) continue;
    tc += c;
    tp += p;
    rows.push({ code: x.code, customer: x.name, credit: L.paiseToStr(c), payment: L.paiseToStr(p), net: L.paiseToStr(c - p) });
  }
  const notes = tc > 0 ? [`Collected ${Math.round((tp / tc) * 100)}% of the credit given this month.`] : [];
  return {
    period: `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`,
    columns: [
      { key: 'code', label: 'ID', type: 'text' },
      { key: 'customer', label: 'Customer', type: 'text' },
      { key: 'credit', label: 'Credit given', type: 'money' },
      { key: 'payment', label: 'Payments received', type: 'money' },
      { key: 'net', label: 'Net change in dues', type: 'money' },
    ],
    rows,
    totals: { customer: 'Total', credit: L.paiseToStr(tc), payment: L.paiseToStr(tp), net: L.paiseToStr(tc - tp) },
    notes,
  };
}

async function outstanding(userId) {
  const all = await loadSummaries(db, userId);
  const list = all.filter((c) => c.outstanding_p > 0).sort((a, b) => b.outstanding_p - a.outstanding_p);
  let tc = 0;
  let tp = 0;
  let to = 0;
  const rows = list.map((c) => {
    tc += c.total_credit_p;
    tp += c.total_payment_p;
    to += c.outstanding_p;
    return {
      code: c.code,
      customer: c.name,
      mobile: c.mobile,
      total_credit: c.total_credit,
      total_payment: c.total_payment,
      outstanding: c.outstanding,
      oldest_unpaid_date: c.oldest_unpaid_date,
      due_date: c.due_date,
      overdue_days: c.overdue_days,
      status: STATUS_LABEL[c.pay_status],
    };
  });
  return {
    period: `As on ${longDate(L.todayStr())}`,
    columns: [
      { key: 'code', label: 'ID', type: 'text' },
      { key: 'customer', label: 'Customer', type: 'text' },
      { key: 'mobile', label: 'Mobile', type: 'text' },
      { key: 'total_credit', label: 'Total credit', type: 'money' },
      { key: 'total_payment', label: 'Total paid', type: 'money' },
      { key: 'outstanding', label: 'Outstanding', type: 'money' },
      { key: 'oldest_unpaid_date', label: 'Oldest unpaid', type: 'date' },
      { key: 'due_date', label: 'Due date', type: 'date' },
      { key: 'overdue_days', label: 'Overdue days', type: 'int' },
      { key: 'status', label: 'Status', type: 'text' },
    ],
    rows,
    totals: { customer: `Total (${rows.length} customer${rows.length === 1 ? '' : 's'})`, total_credit: L.paiseToStr(tc), total_payment: L.paiseToStr(tp), outstanding: L.paiseToStr(to) },
    notes: [],
  };
}

async function overall(userId) {
  const all = await loadSummaries(db, userId);
  let tc = 0;
  let tp = 0;
  let to = 0;
  const rows = [];
  for (const c of all) {
    if (c.total_credit_p === 0) continue;
    tc += c.total_credit_p;
    tp += c.total_payment_p;
    to += c.outstanding_p;
    rows.push({
      code: c.code,
      customer: c.name,
      total_credit: c.total_credit,
      total_payment: c.total_payment,
      outstanding: c.outstanding,
      collected_pct: Math.round((c.total_payment_p / c.total_credit_p) * 100),
      status: STATUS_LABEL[c.pay_status],
    });
  }
  return {
    period: `Since the beginning, as on ${longDate(L.todayStr())}`,
    columns: [
      { key: 'code', label: 'ID', type: 'text' },
      { key: 'customer', label: 'Customer', type: 'text' },
      { key: 'total_credit', label: 'Total credit', type: 'money' },
      { key: 'total_payment', label: 'Total paid', type: 'money' },
      { key: 'outstanding', label: 'Outstanding', type: 'money' },
      { key: 'collected_pct', label: 'Collected %', type: 'int' },
      { key: 'status', label: 'Status', type: 'text' },
    ],
    rows,
    totals: {
      customer: `Total (${rows.length} customer${rows.length === 1 ? '' : 's'})`,
      total_credit: L.paiseToStr(tc),
      total_payment: L.paiseToStr(tp),
      outstanding: L.paiseToStr(to),
      collected_pct: tc > 0 ? Math.round((tp / tc) * 100) : 0,
    },
    notes: [],
  };
}

async function buildReport(userId, query) {
  const type = query.type;
  if (!Object.prototype.hasOwnProperty.call(TYPES, type)) throw new ApiError(400, 'Unknown report type.');
  const v = new Validator();
  let data;
  if (type === 'daily-credit' || type === 'daily-payment') {
    const date = v.date('date', query.date || L.todayStr(), { label: 'Date', required: true });
    v.done();
    data = type === 'daily-credit' ? await dailyCredit(userId, date) : await dailyPayment(userId, date);
  } else if (type === 'monthly') {
    const month = typeof query.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(query.month) ? query.month : null;
    if (!month || Number(month.slice(0, 4)) < 2000 || Number(month.slice(0, 4)) > 2100) {
      throw new ApiError(400, 'Choose a valid month.', { month: 'Choose a valid month.' });
    }
    data = await monthly(userId, month);
  } else if (type === 'outstanding') {
    data = await outstanding(userId);
  } else {
    data = await overall(userId);
  }
  return { type, title: TYPES[type], ...data };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json({ report: await buildReport(req.user.id, req.query) });
  })
);

router.get(
  '/csv',
  asyncHandler(async (req, res) => {
    const rep = await buildReport(req.user.id, req.query);
    const rows = rep.rows.map((r) => rep.columns.map((c) => (r[c.key] === null || r[c.key] === undefined ? '' : r[c.key])));
    if (rep.totals) rows.push(rep.columns.map((c) => (rep.totals[c.key] === undefined ? '' : rep.totals[c.key])));
    const stamp = String(req.query.date || req.query.month || L.todayStr()).replace(/[^0-9-]/g, '');
    sendCsv(res, `${rep.type}-${stamp}.csv`, rep.columns.map((c) => c.label), rows);
  })
);

module.exports = { router };
