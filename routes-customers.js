'use strict';
const express = require('express');
const db = require('./db');
const L = require('./logic');
const { ApiError, asyncHandler, parseId } = require('./http');
const { Validator } = require('./validate');
const { loadSummaries, buildLedger } = require('./summaries');
const { sendCsv } = require('./csv');

const router = express.Router();

async function requireCustomer(userId, id) {
  const [c] = await loadSummaries(db, userId, { customerId: id });
  if (!c) throw new ApiError(404, 'Customer not found.');
  return c;
}

function parseRange(query) {
  const v = new Validator();
  const from = v.date('from', query.from || null, { label: 'From date' });
  const to = v.date('to', query.to || null, { label: 'To date' });
  if (from && to && from > to) v.fail('to', 'To date must be on or after From date.');
  v.done();
  return { from, to };
}

function readCustomerBody(b) {
  const v = new Validator();
  const name = v.text('name', b.name, { label: 'Customer name', min: 2, max: 80, required: true });
  const mobile = v.mobile('mobile', b.mobile);
  const address = v.text('address', b.address, { label: 'Address', max: 300 });
  v.done();
  return { name, mobile, address };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const status = ['active', 'inactive'].includes(req.query.status) ? req.query.status : undefined;
    const customers = await loadSummaries(db, req.user.id, { q: q || undefined, status });
    res.json({ customers });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const { name, mobile, address } = readCustomerBody(req.body || {});
    const id = await db.tx(async (client) => {
      // Atomic per-shop counter: C001, C002, ... never reused, never duplicated.
      const n = await client.query(
        'UPDATE users SET next_customer_no = next_customer_no + 1 WHERE id = $1 RETURNING next_customer_no - 1 AS n',
        [req.user.id]
      );
      const code = 'C' + String(n.rows[0].n).padStart(3, '0');
      const r = await client.query(
        'INSERT INTO customers (user_id, code, name, mobile, address) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [req.user.id, code, name, mobile, address]
      );
      return r.rows[0].id;
    });
    res.status(201).json({ customer: await requireCustomer(req.user.id, id) });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'customer id');
    const customer = await requireCustomer(req.user.id, id);
    const c = await db.query(
      `SELECT (SELECT count(*) FROM credits WHERE customer_id = $1) +
              (SELECT count(*) FROM payments WHERE customer_id = $1) AS n`,
      [id]
    );
    res.json({ customer: { ...customer, entry_count: Number(c.rows[0].n) } });
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'customer id');
    const { name, mobile, address } = readCustomerBody(req.body || {});
    const r = await db.query(
      'UPDATE customers SET name = $3, mobile = $4, address = $5 WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, req.user.id, name, mobile, address]
    );
    if (!r.rows[0]) throw new ApiError(404, 'Customer not found.');
    res.json({ customer: await requireCustomer(req.user.id, id) });
  })
);

router.post(
  '/:id/status',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'customer id');
    const status = (req.body || {}).status;
    if (!['active', 'inactive'].includes(status)) throw new ApiError(400, 'Status must be active or inactive.');
    const r = await db.query('UPDATE customers SET status = $3 WHERE id = $1 AND user_id = $2 RETURNING id', [id, req.user.id, status]);
    if (!r.rows[0]) throw new ApiError(404, 'Customer not found.');
    res.json({ customer: await requireCustomer(req.user.id, id) });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'customer id');
    await requireCustomer(req.user.id, id);
    const deleted = await db.tx(async (client) => {
      await client.query('SELECT id FROM customers WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, req.user.id]);
      const c = await client.query(
        `SELECT (SELECT count(*) FROM credits WHERE customer_id = $1) +
                (SELECT count(*) FROM payments WHERE customer_id = $1) AS n`,
        [id]
      );
      if (Number(c.rows[0].n) > 0) return false;
      await client.query('DELETE FROM customers WHERE id = $1 AND user_id = $2', [id, req.user.id]);
      return true;
    });
    if (!deleted) {
      throw new ApiError(409, 'This customer has transaction history, so it cannot be deleted. Deactivate the customer instead.');
    }
    res.json({ ok: true });
  })
);

router.get(
  '/:id/ledger',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'customer id');
    const { from, to } = parseRange(req.query);
    const customer = await requireCustomer(req.user.id, id);
    const ledger = await buildLedger(db, req.user.id, id, { from, to });
    res.json({ customer, ledger });
  })
);

router.get(
  '/:id/ledger.csv',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'customer id');
    const { from, to } = parseRange(req.query);
    const customer = await requireCustomer(req.user.id, id);
    const ledger = await buildLedger(db, req.user.id, id, { from, to });
    const rows = [];
    if (from) rows.push([from, 'Balance brought forward', '', '', '', ledger.opening_balance, '', '']);
    for (const e of ledger.entries) {
      rows.push([e.date, e.description, e.quantity, e.credit || '', e.payment || '', e.balance, e.due_date || '', [e.reference, e.notes].filter(Boolean).join(' | ')]);
    }
    rows.push(['', 'TOTAL', '', ledger.range.credit, ledger.range.payment, ledger.overall.outstanding, '', '']);
    sendCsv(res, `ledger-${customer.code}.csv`, ['Date', 'Description', 'Quantity', 'Credit', 'Payment', 'Balance', 'Due date', 'Notes'], rows);
  })
);

router.post(
  '/:id/reminders',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'customer id');
    const channel = (req.body || {}).channel;
    if (!['whatsapp', 'sms', 'copy'].includes(channel)) throw new ApiError(400, 'Invalid reminder channel.');
    await requireCustomer(req.user.id, id);
    await db.query('INSERT INTO reminders (user_id, customer_id, channel) VALUES ($1, $2, $3)', [req.user.id, id, channel]);
    res.status(201).json({ ok: true });
  })
);

module.exports = { router, requireCustomer };
