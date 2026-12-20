(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, inr, fmtMonth } = KUD;

  function card(label, value, cls, href) {
    const inner = [h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value)];
    return href ? h('a', { class: 'stat ' + (cls || ''), href }, inner) : h('div', { class: 'stat ' + (cls || '') }, inner);
  }

  KUD.views.dashboard = async function (main, params, ctx) {
    ctx.title('Dashboard');
    const d = await KUD.get('/dashboard');
    if (ctx.stale()) return;
    const c = d.cards;
    const labels = d.monthly_credit.map((m) => fmtMonth(m.month));
    const empty = c.total_customers === 0;

    const actions = h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn btn-primary', onClick: () => KUD.openCreditForm({ onDone: ctx.reload }) }, '+ Add credit'),
      h('button', { class: 'btn btn-accent', onClick: () => KUD.openPaymentForm({ onDone: ctx.reload }) }, '+ Record payment'),
      h('button', { class: 'btn', onClick: () => KUD.openCustomerForm({ onDone: ctx.reload }) }, '+ New customer')
    );

    const emptyBox = empty
      ? h(
          'section',
          { class: 'panel empty-state' },
          h('h2', null, 'Start your digital notebook'),
          h('p', null, 'Add your first customer, then record what they take on credit. Balances, dues and reminders are calculated for you.'),
          h(
            'div',
            { class: 'actions' },
            h('button', { class: 'btn btn-primary', onClick: () => KUD.openCustomerForm({ onDone: ctx.reload }) }, 'Add first customer'),
            h(
              'button',
              {
                class: 'btn',
                onClick: async (e) => {
                  e.currentTarget.disabled = true;
                  try {
                    await KUD.post('/demo/seed');
                    KUD.toast('Sample data loaded.');
                    ctx.reload();
                  } catch (err) {
                    KUD.toast(err.message, 'error');
                    e.currentTarget.disabled = false;
                  }
                }
              },
              'Load sample data'
            )
          )
        )
      : null;

    const cards = h(
      'section',
      { class: 'stats', 'aria-label': 'Summary' },
      card('Total customers', String(c.total_customers), '', '#/customers'),
      card('Total credit given', inr(c.total_credit)),
      card('Total collection', inr(c.total_collection), 'good'),
      card('Outstanding amount', inr(c.outstanding), 'warn', '#/dues'),
      card('Pending customers', String(c.pending_customers), '', '#/dues'),
      card('Overdue customers', String(c.overdue_customers), c.overdue_customers ? 'bad' : '', '#/dues')
    );

    const monthly = h(
      'section',
      { class: 'panel' },
      h('h2', null, 'Credit given vs collected'),
      h('p', { class: 'muted' }, 'Last 6 months'),
      KUD.charts.barChart({
        labels,
        ariaLabel: 'Monthly credit given and payments collected for the last six months',
        series: [
          { name: 'Credit given', cls: 'bar-credit', values: d.monthly_credit.map((m) => m.total) },
          { name: 'Collected', cls: 'bar-collect', values: d.monthly_collection.map((m) => m.total) }
        ]
      }),
      KUD.charts.legend([{ name: 'Credit given', cls: 'bar-credit' }, { name: 'Collected', cls: 'bar-collect' }])
    );

    const sc = d.status_counts;
    const status = h(
      'section',
      { class: 'panel' },
      h('h2', null, 'Account status'),
      KUD.charts.donut({
        ariaLabel: 'Customers by payment status: ' + sc.paid + ' paid, ' + sc.pending + ' pending, ' + sc.overdue + ' overdue',
        segments: [
          { name: 'Paid', cls: 'seg-paid', value: sc.paid },
          { name: 'Pending', cls: 'seg-pending', value: sc.pending },
          { name: 'Overdue', cls: 'seg-overdue', value: sc.overdue }
        ],
        centerTop: String(c.total_customers),
        centerBottom: 'customers'
      }),
      h('ul', { class: 'legend legend-col' }, [['Paid', 'seg-paid', sc.paid], ['Pending', 'seg-pending', sc.pending], ['Overdue', 'seg-overdue', sc.overdue]].map(([n, cls, v]) => h('li', null, h('span', { class: 'swatch ' + cls }), n + ': ' + v)))
    );

    const top = h(
      'section',
      { class: 'panel' },
      h('h2', null, 'Customer-wise outstanding'),
      d.top_outstanding.length ? KUD.charts.hBars(d.top_outstanding.map((t) => ({ id: t.id, label: t.name, value: t.outstanding })), (it) => '#/customers/' + it.id) : h('p', { class: 'muted' }, 'Nobody owes anything right now.')
    );

    KUD.mount(main, h('div', { class: 'page-head' }, h('h1', null, 'Dashboard'), actions), emptyBox, cards, h('div', { class: 'grid-2' }, monthly, status), top);
  };
})();
