'use strict';
/** Module 8: dashboard cards and chart data. */
const express = require('express');
const db = require('./db');
const L = require('./logic');
const { asyncHandler } = require('./http');
const { loadSummaries } = require('./summaries');

const router = express.Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const today = L.todayStr();
    const firstMonth = L.monthStartBack(today, 5); // current month + previous 5

    const [customers, credits, payments] = await Promise.all([
      loadSummaries(db, req.user.id),
      db.query(
        `SELECT to_char(txn_date, 'YYYY-MM') AS m, SUM(amount) AS total FROM credits
          WHERE user_id = $1 AND voided_at IS NULL AND txn_date >= $2 GROUP BY 1`,
        [req.user.id, firstMonth]
      ),
      db.query(
        `SELECT to_char(pay_date, 'YYYY-MM') AS m, SUM(amount) AS total FROM payments
          WHERE user_id = $1 AND voided_at IS NULL AND pay_date >= $2 GROUP BY 1`,
        [req.user.id, firstMonth]
      ),
    ]);

    let totalCreditP = 0;
    let totalPaymentP = 0;
    const status = { paid: 0, pending: 0, overdue: 0 };
    for (const c of customers) {
      totalCreditP += c.total_credit_p;
      totalPaymentP += c.total_payment_p;
      status[c.pay_status] += 1;
    }
    const outstandingP = totalCreditP - totalPaymentP;

    const months = [];
    for (let i = 5; i >= 0; i--) months.push(L.monthStartBack(today, i).slice(0, 7));
    const credBy = new Map(credits.rows.map((r) => [r.m, L.toPaise(r.total)]));
    const payBy = new Map(payments.rows.map((r) => [r.m, L.toPaise(r.total)]));

    const top = customers
      .filter((c) => c.outstanding_p > 0)
      .sort((a, b) => b.outstanding_p - a.outstanding_p)
      .slice(0, 8)
      .map((c) => ({ id: c.id, name: c.name, outstanding: c.outstanding }));

    res.json({
      cards: {
        total_customers: customers.length,
        active_customers: customers.filter((c) => c.status === 'active').length,
        total_credit: L.paiseToStr(totalCreditP),
        total_collection: L.paiseToStr(totalPaymentP),
        outstanding: L.paiseToStr(outstandingP),
        pending_customers: status.pending + status.overdue, // everyone with an unpaid balance
        overdue_customers: status.overdue,
      },
      monthly_credit: months.map((m) => ({ month: m, total: L.paiseToStr(credBy.get(m) || 0) })),
      monthly_collection: months.map((m) => ({ month: m, total: L.paiseToStr(payBy.get(m) || 0) })),
      top_outstanding: top,
      status_counts: status,
    });
  })
);

module.exports = { router };
