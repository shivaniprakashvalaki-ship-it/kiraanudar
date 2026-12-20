'use strict';
/** Shared data loading: per-customer balances/status and the running-balance ledger. */
const L = require('./logic');
const { escapeLike } = require('./validate');

const METHOD_LABEL = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', other: 'Other' };

/**
 * One row per customer with totals, outstanding balance and payment status.
 * `db` is anything with .query(text, params): the db module, or a transaction client.
 * opts: { customerId, q, status: 'active'|'inactive' }
 */
async function loadSummaries(db, userId, opts = {}) {
  const params = [userId];
  let where = 'c.user_id = $1';
  if (opts.customerId) {
    params.push(opts.customerId);
    where += ` AND c.id = $${params.length}`;
  }
  if (opts.q) {
    params.push('%' + escapeLike(opts.q) + '%');
    const i = params.length;
    where += ` AND (c.name ILIKE $${i} OR c.mobile ILIKE $${i} OR c.code ILIKE $${i})`;
  }
  if (opts.status === 'active' || opts.status === 'inactive') {
    params.push(opts.status);
    where += ` AND c.status = $${params.length}`;
  }

  const { rows } = await db.query(
    `SELECT c.id, c.code, c.name, c.mobile, c.address, c.status, c.created_at,
            COALESCE(cr.total, 0) AS total_credit, COALESCE(pa.total, 0) AS total_payment
       FROM customers c
       LEFT JOIN (SELECT customer_id, SUM(amount) AS total FROM credits
                   WHERE user_id = $1 AND voided_at IS NULL GROUP BY customer_id) cr ON cr.customer_id = c.id
       LEFT JOIN (SELECT customer_id, SUM(amount) AS total FROM payments
                   WHERE user_id = $1 AND voided_at IS NULL GROUP BY customer_id) pa ON pa.customer_id = c.id
      WHERE ${where}
      ORDER BY lower(c.name), c.id
      LIMIT 2000`,
    params
  );

  const base = rows.map((r) => {
    const tc = L.toPaise(r.total_credit);
    const tp = L.toPaise(r.total_payment);
    return { row: r, tc, tp, out: tc - tp };
  });

  const openIds = base.filter((b) => b.out > 0).map((b) => b.row.id);
  const creditsBy = new Map();
  if (openIds.length) {
    const cr = await db.query(
      `SELECT id, customer_id, txn_date, amount, due_date FROM credits
        WHERE user_id = $1 AND voided_at IS NULL AND customer_id = ANY($2::bigint[])`,
      [userId, openIds]
    );
    for (const c of cr.rows) {
      if (!creditsBy.has(c.customer_id)) creditsBy.set(c.customer_id, []);
      creditsBy.get(c.customer_id).push({
        id: c.id,
        txn_date: c.txn_date,
        amount_p: L.toPaise(c.amount),
        due_date: c.due_date,
      });
    }
  }

  const today = L.todayStr();
  return base.map(({ row, tc, tp, out }) => {
    const d =
      out > 0
        ? L.dueSummary(creditsBy.get(row.id) || [], tp, today)
        : { outstanding_p: 0, overdue_amount_p: 0, overdue_days: 0, oldest_unpaid_date: null, due_date: null, status: 'paid' };
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      mobile: row.mobile,
      address: row.address,
      status: row.status,
      created_at: row.created_at,
      total_credit: L.paiseToStr(tc),
      total_payment: L.paiseToStr(tp),
      outstanding: L.paiseToStr(d.outstanding_p),
      pay_status: d.status,
      overdue_amount: L.paiseToStr(d.overdue_amount_p),
      overdue_days: d.overdue_days,
      oldest_unpaid_date: d.oldest_unpaid_date,
      due_date: d.due_date,
      // internal (paise) – handy for sorting and totals, harmless in the API
      outstanding_p: d.outstanding_p,
      total_credit_p: tc,
      total_payment_p: tp,
    };
  });
}

/**
 * Chronological ledger with running balance.
 * from/to are optional YYYY-MM-DD limits; the running balance always reflects the full history.
 */
async function buildLedger(db, userId, customerId, { from = null, to = null } = {}) {
  const [cr, pa] = await Promise.all([
    db.query(
      `SELECT id, txn_date, description, quantity, amount, due_date, notes
         FROM credits WHERE user_id = $1 AND customer_id = $2 AND voided_at IS NULL`,
      [userId, customerId]
    ),
    db.query(
      `SELECT id, pay_date, amount, method, reference, remarks
         FROM payments WHERE user_id = $1 AND customer_id = $2 AND voided_at IS NULL`,
      [userId, customerId]
    ),
  ]);

  const all = [
    ...cr.rows.map((r) => ({
      kind: 'credit',
      id: r.id,
      date: r.txn_date,
      amount_p: L.toPaise(r.amount),
      description: r.description,
      quantity: r.quantity,
      notes: r.notes,
      due_date: r.due_date,
    })),
    ...pa.rows.map((r) => ({
      kind: 'payment',
      id: r.id,
      date: r.pay_date,
      amount_p: L.toPaise(r.amount),
      description: `Payment received (${METHOD_LABEL[r.method] || r.method})`,
      method: r.method,
      reference: r.reference,
      notes: r.remarks,
    })),
  ];

  const sorted = L.sortEntries(all);
  let running = 0;
  let totalCredit = 0;
  let totalPayment = 0;
  for (const e of sorted) {
    if (e.kind === 'credit') {
      running += e.amount_p;
      totalCredit += e.amount_p;
    } else {
      running -= e.amount_p;
      totalPayment += e.amount_p;
    }
    e.balance_p = running;
  }

  let opening = 0;
  const inRange = [];
  let rangeCredit = 0;
  let rangePayment = 0;
  for (const e of sorted) {
    if (from && e.date < from) {
      opening = e.balance_p;
      continue;
    }
    if (to && e.date > to) continue;
    inRange.push(e);
    if (e.kind === 'credit') rangeCredit += e.amount_p;
    else rangePayment += e.amount_p;
  }

  const entries = inRange.map((e) => ({
    type: e.kind,
    id: e.id,
    date: e.date,
    description: e.description,
    quantity: e.quantity || '',
    notes: e.notes || '',
    due_date: e.due_date || null,
    method: e.method || null,
    reference: e.reference || '',
    credit: e.kind === 'credit' ? L.paiseToStr(e.amount_p) : null,
    payment: e.kind === 'payment' ? L.paiseToStr(e.amount_p) : null,
    balance: L.paiseToStr(e.balance_p),
  }));

  return {
    from,
    to,
    opening_balance: L.paiseToStr(opening),
    entries,
    range: { credit: L.paiseToStr(rangeCredit), payment: L.paiseToStr(rangePayment) },
    overall: {
      credit: L.paiseToStr(totalCredit),
      payment: L.paiseToStr(totalPayment),
      outstanding: L.paiseToStr(running),
    },
  };
}

/** All non-voided entries of one customer, in the shape logic.firstNegativeBalance expects. */
async function loadEntriesForCheck(db, userId, customerId) {
  const [cr, pa] = await Promise.all([
    db.query(`SELECT id, txn_date AS date, amount FROM credits WHERE user_id = $1 AND customer_id = $2 AND voided_at IS NULL`, [userId, customerId]),
    db.query(`SELECT id, pay_date AS date, amount FROM payments WHERE user_id = $1 AND customer_id = $2 AND voided_at IS NULL`, [userId, customerId]),
  ]);
  return [
    ...cr.rows.map((r) => ({ kind: 'credit', id: r.id, date: r.date, amount_p: L.toPaise(r.amount) })),
    ...pa.rows.map((r) => ({ kind: 'payment', id: r.id, date: r.date, amount_p: L.toPaise(r.amount) })),
  ];
}

module.exports = { loadSummaries, buildLedger, loadEntriesForCheck, METHOD_LABEL };
