'use strict';
/**
 * Optional demo data so the dashboard is not empty during a viva / screen recording.
 * Only works on a shop that has no customers yet. Dates are relative to today, so it never looks stale.
 */
const express = require('express');
const db = require('./db');
const L = require('./logic');
const { ApiError, asyncHandler } = require('./http');

const router = express.Router();

router.post(
  '/seed',
  asyncHandler(async (req, res) => {
    if (process.env.DISABLE_DEMO === 'true') throw new ApiError(403, 'Demo data is disabled on this server.');
    const today = L.todayStr();
    const d = (n) => L.addDays(today, n);

    // customer -> credits [daysAgo, amount, description, dueInDays|null], payments [daysAgo, amount, method]
    const plan = [
      { name: 'Ravi', mobile: '9876543210', address: 'Gandhi Nagar, 2nd Cross',
        credits: [[30, 1000, 'Rice, oil, sugar, soap', -10], [25, 500, 'Monthly groceries', -10], [15, 300, 'Vegetables and milk', 5]],
        payments: [[20, 700, 'cash'], [12, 500, 'upi']] },
      { name: 'Priya', mobile: '9876543211', address: 'MG Road', credits: [[10, 500, 'Groceries', null]], payments: [] },
      { name: 'Kumar', mobile: '9876543212', address: 'Temple Street', credits: [[20, 800, 'Groceries', null]], payments: [[5, 800, 'cash']] },
      { name: 'Suresh', mobile: '9876543213', address: 'Market Lane',
        credits: [[60, 1200, 'Wholesale items', -30], [40, 800, 'Groceries', -15]], payments: [] },
      { name: 'Anita', mobile: '9876543214', address: 'Park View Apartments', credits: [[3, 450, 'Snacks and groceries', 10]], payments: [] },
      { name: 'Mohan', mobile: '9876543215', address: 'Station Road', credits: [[45, 2500, 'Festival shopping', -20]], payments: [[15, 1000, 'bank']] },
    ];

    await db.tx(async (client) => {
      const exists = await client.query('SELECT 1 FROM customers WHERE user_id = $1 LIMIT 1', [req.user.id]);
      if (exists.rows[0]) throw new ApiError(409, 'Demo data can only be loaded into a shop that has no customers yet.');
      for (const c of plan) {
        const n = await client.query('UPDATE users SET next_customer_no = next_customer_no + 1 WHERE id = $1 RETURNING next_customer_no - 1 AS n', [req.user.id]);
        const code = 'C' + String(n.rows[0].n).padStart(3, '0');
        const ins = await client.query(
          'INSERT INTO customers (user_id, code, name, mobile, address) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [req.user.id, code, c.name, c.mobile, c.address]
        );
        const cid = ins.rows[0].id;
        for (const [ago, amount, desc, due] of c.credits) {
          await client.query(
            'INSERT INTO credits (user_id, customer_id, txn_date, description, amount, due_date) VALUES ($1, $2, $3, $4, $5, $6)',
            [req.user.id, cid, d(-ago), desc, amount.toFixed(2), due === null ? null : dueDate(today, ago, due)]
          );
        }
        for (const [ago, amount, method] of c.payments) {
          await client.query(
            'INSERT INTO payments (user_id, customer_id, pay_date, amount, method) VALUES ($1, $2, $3, $4, $5)',
            [req.user.id, cid, d(-ago), amount.toFixed(2), method]
          );
        }
      }
    });
    res.status(201).json({ ok: true });
  })
);

/**
 * due is days relative to TODAY (negative = already past).
 * The due date must not be before the purchase date, so clamp to the purchase date.
 */
function dueDate(today, ago, due) {
  const purchase = L.addDays(today, -ago);
  const target = L.addDays(today, due);
  return target < purchase ? purchase : target;
}

module.exports = { router };
