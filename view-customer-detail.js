(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, inr, fmtDate } = KUD;

  function stat(label, value, cls) {
    return h('div', { class: 'stat ' + (cls || '') }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value));
  }

  KUD.views.customerDetail = async function (main, params, ctx) {
    const id = params[0];
    const [cr, lr] = await Promise.all([KUD.get('/customers/' + id), KUD.get('/customers/' + id + '/ledger')]);
    if (ctx.stale()) return;
    const c = cr.customer;
    const ledger = lr.ledger;
    ctx.title(c.name);
    const owes = c.outstanding_p > 0;
    const inactive = c.status === 'inactive';

    async function removeEntry(e) {
      const what = e.type === 'credit' ? 'credit of ' + inr(e.credit) : 'payment of ' + inr(e.payment);
      const ok = await KUD.confirmDialog({ title: 'Remove entry?', message: 'Remove the ' + what + ' dated ' + fmtDate(e.date) + '? Balances will be recalculated.', confirmText: 'Remove', danger: true });
      if (!ok) return;
      try {
        await KUD.del((e.type === 'credit' ? '/credits/' : '/payments/') + e.id);
        KUD.toast('Entry removed.');
        ctx.reload();
      } catch (err) {
        KUD.toast(err.message, 'error');
      }
    }

    async function setStatus(status) {
      try {
        await KUD.post('/customers/' + c.id + '/status', { status });
        KUD.toast(status === 'inactive' ? 'Customer deactivated.' : 'Customer activated.');
        ctx.reload();
      } catch (err) {
        KUD.toast(err.message, 'error');
      }
    }

    async function deleteCustomer() {
      const ok = await KUD.confirmDialog({ title: 'Delete customer?', message: 'Delete ' + c.name + '? This customer has no transactions, so nothing else is lost.', confirmText: 'Delete', danger: true });
      if (!ok) return;
      try {
        await KUD.del('/customers/' + c.id);
        KUD.toast('Customer deleted.');
        location.hash = '#/customers';
      } catch (err) {
        KUD.toast(err.message, 'error');
      }
    }

    const actions = h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn btn-primary', disabled: inactive, title: inactive ? 'Activate this customer to add credit' : null, onClick: () => KUD.openCreditForm({ customerId: c.id, onDone: ctx.reload }) }, '+ Add credit'),
      owes ? h('button', { class: 'btn btn-accent', onClick: () => KUD.openPaymentForm({ customerId: c.id, onDone: ctx.reload }) }, '+ Record payment') : null,
      h('a', { class: 'btn', href: '#/customers/' + c.id + '/statement' }, 'Statement'),
      h('button', { class: 'btn', onClick: () => KUD.openCustomerForm({ customer: c, onDone: ctx.reload }) }, 'Edit'),
      h('button', { class: 'btn', onClick: () => setStatus(inactive ? 'active' : 'inactive') }, inactive ? 'Activate' : 'Deactivate'),
      c.entry_count === 0 ? h('button', { class: 'btn btn-danger-outline', onClick: deleteCustomer }, 'Delete') : null
    );

    const info = h(
      'dl',
      { class: 'info' },
      h('div', null, h('dt', null, 'Mobile'), h('dd', null, c.mobile)),
      h('div', null, h('dt', null, 'Address'), h('dd', null, c.address || '\u2014')),
      h('div', null, h('dt', null, 'Registered'), h('dd', null, fmtDate((c.created_at || '').slice(0, 10)))),
      h('div', null, h('dt', null, 'Account'), h('dd', null, inactive ? 'Inactive' : 'Active'))
    );

    const overdueNote = c.pay_status === 'overdue' ? h('p', { class: 'alert alert-bad' }, inr(c.overdue_amount) + ' is overdue by ' + c.overdue_days + (c.overdue_days === 1 ? ' day' : ' days') + '.') : null;

    const rows = ledger.entries.map((e) =>
      h(
        'tr',
        { class: 'row-' + e.type },
        h('td', { 'data-label': 'Date' }, fmtDate(e.date)),
        h(
          'td',
          { 'data-label': 'Description' },
          e.description,
          e.quantity ? h('div', { class: 'sub' }, 'Qty: ' + e.quantity) : null,
          e.type === 'credit' && e.due_date ? h('div', { class: 'sub' }, 'Due: ' + fmtDate(e.due_date)) : null,
          e.reference ? h('div', { class: 'sub' }, 'Ref: ' + e.reference) : null,
          e.notes ? h('div', { class: 'sub' }, e.notes) : null
        ),
        h('td', { 'data-label': 'Credit', class: 'num' }, e.credit ? inr(e.credit) : '\u2013'),
        h('td', { 'data-label': 'Payment', class: 'num' }, e.payment ? inr(e.payment) : '\u2013'),
        h('td', { 'data-label': 'Balance', class: 'num strong' }, inr(e.balance)),
        h('td', { class: 'row-actions' }, h('button', { class: 'btn btn-small btn-danger-outline', 'aria-label': 'Remove entry dated ' + fmtDate(e.date), onClick: () => removeEntry(e) }, 'Remove'))
      )
    );

    const table = rows.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table responsive' },
            h('thead', null, h('tr', null, ['Date', 'Description', 'Credit', 'Payment', 'Balance', ''].map((t, i) => h('th', { scope: 'col', class: i >= 2 && i <= 4 ? 'num' : '' }, t)))),
            h('tbody', null, rows),
            h('tfoot', null, h('tr', null, h('th', { scope: 'row', colspan: 2 }, 'Total'), h('td', { class: 'num' }, inr(ledger.overall.credit)), h('td', { class: 'num' }, inr(ledger.overall.payment)), h('td', { class: 'num strong' }, inr(ledger.overall.outstanding)), h('td')))
          )
        )
      : h('div', { class: 'empty-state' }, h('p', null, 'No transactions yet. Add the first credit entry for ' + c.name + '.'));

    KUD.mount(
      main,
      h('p', { class: 'crumbs' }, h('a', { href: '#/customers' }, '\u2190 All customers')),
      h('div', { class: 'page-head' }, h('div', null, h('h1', null, c.name, ' ', h('span', { class: 'code' }, c.code), inactive ? h('span', { class: 'badge badge-inactive' }, 'Inactive') : null), info), actions),
      overdueNote,
      h('section', { class: 'stats stats-4', 'aria-label': 'Balance summary' }, stat('Total credit', inr(c.total_credit)), stat('Total paid', inr(c.total_payment), 'good'), stat('Outstanding', inr(c.outstanding), owes ? 'warn' : 'good'), h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, 'Status'), h('div', { class: 'stat-value' }, KUD.statusBadge(c.pay_status)))),
      owes ? h('section', { class: 'panel' }, h('h2', null, 'Send reminder'), KUD.reminder.actions({ id: c.id, name: c.name, mobile: c.mobile, outstanding: c.outstanding }, KUD.state.user.shop_name)) : null,
      h('section', { class: 'panel' }, h('h2', null, 'Transaction history'), table)
    );
  };
})();
