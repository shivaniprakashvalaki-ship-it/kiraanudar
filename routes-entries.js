'use strict';
/** Credit (udhaar given) and payment (money received) entries. */
const express = require('express');
const db = require('./db');
const L = require('./logic');
const { ApiError, asyncHandler, parseId } = require('./http');
const { Validator } = require('./validate');
const { loadSummaries, loadEntriesForCheck } = require('./summaries');

const router = express.Router();

function readCustomerId(v, raw) {
  const s = String(raw === undefined || raw === null ? '' : raw);
  if (!/^\d{1,15}$/.test(s) || Number(s) < 1) {
    v.fail('customer_id', 'Select a customer.');
    return null;
  }
  return Number(s);
}

/** Row-locks the customer so two simultaneous entries cannot both pass a balance check. */
async function lockCustomer(client, userId, customerId) {
  const r = await client.query('SELECT id, status FROM customers WHERE id = $1 AND user_id = $2 FOR UPDATE', [customerId, userId]);
  if (!r.rows[0]) throw new ApiError(404, 'Customer not found.');
  return r.rows[0];
}

async function customerSummary(userId, customerId) {
  const [c] = await loadSummaries(db, userId, { customerId });
  return c;
}

/* ------------------------------ credits ------------------------------ */

router.post(
  '/credits',
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    const v = new Validator();
    const today = L.todayStr();
    const customerId = readCustomerId(v, b.customer_id);
    const txnDate = v.date('txn_date', b.txn_date, { label: 'Date', required: true, notFuture: true, today });
    const description = v.text('description', b.description, { label: 'Description', min: 2, max: 200, required: true });
    const quantity = v.text('quantity', b.quantity, { label: 'Quantity', max: 50 });
    const amountP = v.money('amount', b.amount, 'Amount');
    const dueDate = v.date('due_date', b.due_date, { label: 'Due date' });
    if (txnDate && dueDate && dueDate < txnDate) v.fail('due_date', 'Due date cannot be before the purchase date.');
    const notes = v.text('notes', b.notes, { label: 'Notes', max: 500 });
    const idemKey = v.idemKey(b.idem_key);
    v.done();

    const result = await db.tx(async (client) => {
      const cust = await lockCustomer(client, req.user.id, customerId);
      if (cust.status !== 'active') {
        throw new ApiError(409, 'This customer is inactive. Activate the customer before adding credit.');
      }
      const ins = await client.query(
        `INSERT INTO credits (user_id, customer_id, txn_date, description, quantity, amount, due_date, notes, idem_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (user_id, idem_key) DO NOTHING
         RETURNING id`,
        [req.user.id, customerId, txnDate, description, quantity, L.paiseToStr(amountP), dueDate, notes, idemKey]
      );
      if (ins.rows[0]) return { id: ins.rows[0].id, duplicate: false };
      const ex = await client.query('SELECT id FROM credits WHERE user_id = $1 AND idem_key = $2', [req.user.id, idemKey]);
      return { id: ex.rows[0].id, duplicate: true };
    });

    res.status(result.duplicate ? 200 : 201).json({
      entry_id: result.id,
      duplicate: result.duplicate,
      customer: await customerSummary(req.user.id, customerId),
    });
  })
);

router.delete(
  '/credits/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'entry id');
    const customerId = await db.tx(async (client) => {
      const found = await client.query('SELECT customer_id FROM credits WHERE id = $1 AND user_id = $2 AND voided_at IS NULL', [id, req.user.id]);
      if (!found.rows[0]) throw new ApiError(404, 'Entry not found.');
      const cid = found.rows[0].customer_id;
      await lockCustomer(client, req.user.id, cid);
      const entries = (await loadEntriesForCheck(client, req.user.id, cid)).filter((e) => !(e.kind === 'credit' && e.id === id));
      if (L.firstNegativeBalance(entries)) {
        throw new ApiError(409, 'Payments already recorded depend on this credit. Remove the related payment first, then remove this credit.');
      }
      await client.query('UPDATE credits SET voided_at = now() WHERE id = $1 AND user_id = $2', [id, req.user.id]);
      return cid;
    });
    res.json({ ok: true, customer: await customerSummary(req.user.id, customerId) });
  })
);

/* ------------------------------ payments ------------------------------ */

router.post(
  '/payments',
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    const v = new Validator();
    const today = L.todayStr();
    const customerId = readCustomerId(v, b.customer_id);
    const payDate = v.date('pay_date', b.pay_date, { label: 'Payment date', required: true, notFuture: true, today });
    const amountP = v.money('amount', b.amount, 'Payment amount');
    const method = v.oneOf('method', b.method, ['cash', 'upi', 'bank', 'other'], 'Payment method');
    const reference = v.text('reference', b.reference, { label: 'Reference', max: 100 });
    const remarks = v.text('remarks', b.remarks, { label: 'Remarks', max: 300 });
    const idemKey = v.idemKey(b.idem_key);
    v.done();

    const result = await db.tx(async (client) => {
      await lockCustomer(client, req.user.id, customerId);

      // Duplicate submission (double click, retry after a slow network)? Return the original, do not re-validate.
      if (idemKey) {
        const ex = await client.query('SELECT id FROM payments WHERE user_id = $1 AND idem_key = $2', [req.user.id, idemKey]);
        if (ex.rows[0]) return { id: ex.rows[0].id, duplicate: true };
      }

      const entries = await loadEntriesForCheck(client, req.user.id, customerId);
      const outstandingP = entries.reduce((s, e) => s + (e.kind === 'credit' ? e.amount_p : -e.amount_p), 0);
      if (amountP > outstandingP) {
        const msg =
          outstandingP <= 0
            ? 'This customer has no outstanding balance, so there is nothing to pay.'
            : `Payment exceeds the outstanding balance of \u20B9${L.formatInr(outstandingP)}.`;
        throw new ApiError(400, msg, { amount: msg });
      }
      if (L.firstNegativeBalance([...entries, { kind: 'payment', id: Number.MAX_SAFE_INTEGER, date: payDate, amount_p: amountP }])) {
        const msg = 'On that date the customer had not taken enough credit yet. Choose a later payment date.';
        throw new ApiError(400, msg, { pay_date: msg });
      }

      const ins = await client.query(
        `INSERT INTO payments (user_id, customer_id, pay_date, amount, method, reference, remarks, idem_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (user_id, idem_key) DO NOTHING
         RETURNING id`,
        [req.user.id, customerId, payDate, L.paiseToStr(amountP), method, reference, remarks, idemKey]
      );
      if (ins.rows[0]) return { id: ins.rows[0].id, duplicate: false };
      const again = await client.query('SELECT id FROM payments WHERE user_id = $1 AND idem_key = $2', [req.user.id, idemKey]);
      return { id: again.rows[0].id, duplicate: true };
    });

    res.status(result.duplicate ? 200 : 201).json({
      entry_id: result.id,
      duplicate: result.duplicate,
      customer: await customerSummary(req.user.id, customerId),
    });
  })
);

router.delete(
  '/payments/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'entry id');
    const customerId = await db.tx(async (client) => {
      const found = await client.query('SELECT customer_id FROM payments WHERE id = $1 AND user_id = $2 AND voided_at IS NULL', [id, req.user.id]);
      if (!found.rows[0]) throw new ApiError(404, 'Entry not found.');
      const cid = found.rows[0].customer_id;
      await lockCustomer(client, req.user.id, cid);
      await client.query('UPDATE payments SET voided_at = now() WHERE id = $1 AND user_id = $2', [id, req.user.id]);
      return cid;
    });
    res.json({ ok: true, customer: await customerSummary(req.user.id, customerId) });
  })
);

module.exports = { router };
