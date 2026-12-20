'use strict';
/** Module 6 + 7: due list and reminder messages. */
const express = require('express');
const db = require('./db');
const L = require('./logic');
const { asyncHandler } = require('./http');
const { loadSummaries } = require('./summaries');

const router = express.Router();

const SORTS = {
  outstanding: (a, b) => b.outstanding_p - a.outstanding_p,
  overdue_days: (a, b) => b.overdue_days - a.overdue_days || b.outstanding_p - a.outstanding_p,
  oldest: (a, b) => (a.oldest_unpaid_date || '9999').localeCompare(b.oldest_unpaid_date || '9999'),
  name: (a, b) => a.name.localeCompare(b.name),
};

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const filter = ['all', 'due', 'pending', 'overdue', 'paid'].includes(req.query.status) ? req.query.status : 'due';
    const sort = SORTS[req.query.sort] ? req.query.sort : 'outstanding';

    const [customers, last] = await Promise.all([
      loadSummaries(db, req.user.id, { q: q || undefined }),
      db.query('SELECT customer_id, max(created_at) AS at FROM reminders WHERE user_id = $1 GROUP BY customer_id', [req.user.id]),
    ]);
    const lastBy = new Map(last.rows.map((r) => [r.customer_id, r.at]));

    const counts = { due: 0, pending: 0, overdue: 0, paid: 0, all: customers.length };
    for (const c of customers) {
      counts[c.pay_status] += 1;
      if (c.pay_status !== 'paid') counts.due += 1;
    }

    const wanted = (c) => (filter === 'all' ? true : filter === 'due' ? c.pay_status !== 'paid' : c.pay_status === filter);
    const rows = customers
      .filter(wanted)
      .sort(SORTS[sort])
      .map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        mobile: c.mobile,
        phone_e164: '91' + c.mobile,
        status: c.status,
        total_credit: c.total_credit,
        total_payment: c.total_payment,
        outstanding: c.outstanding,
        overdue_amount: c.overdue_amount,
        oldest_unpaid_date: c.oldest_unpaid_date,
        due_date: c.due_date,
        overdue_days: c.overdue_days,
        pay_status: c.pay_status,
        last_reminder_at: lastBy.get(c.id) || null,
        reminder_message:
          c.outstanding_p > 0
            ? L.reminderMessage({ name: c.name, shopName: req.user.shop_name, outstandingP: c.outstanding_p })
            : null,
      }));

    res.json({ counts, filter, sort, dues: rows });
  })
);

module.exports = { router };
