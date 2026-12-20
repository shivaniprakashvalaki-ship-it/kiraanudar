(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, inr, fmtDate } = KUD;

  KUD.views.statement = async function (main, params, ctx) {
    const id = params[0];
    const range = { from: '', to: '' };
    const out = h('div');
    let customerLoaded = null;

    async function load() {
      const r = await KUD.get('/customers/' + id + '/ledger', range);
      if (ctx.stale()) return;
      customerLoaded = r.customer;
      ctx.title('Statement ' + r.customer.name);
      draw(r.customer, r.ledger);
    }

    function draw(c, l) {
      const shop = KUD.state.user;
      const period = range.from || range.to ? (range.from ? fmtDate(range.from) : 'the beginning') + ' to ' + (range.to ? fmtDate(range.to) : 'today') : 'Full history';
      const rows = [];
      if (range.from) rows.push(h('tr', { class: 'row-open' }, h('td', null, fmtDate(range.from)), h('td', null, 'Balance brought forward'), h('td'), h('td'), h('td', { class: 'num strong' }, inr(l.opening_balance))));
      for (const e of l.entries) {
        rows.push(
          h(
            'tr',
            null,
            h('td', null, fmtDate(e.date)),
            h('td', null, e.description, e.quantity ? h('span', { class: 'sub-inline' }, ' (' + e.quantity + ')') : null, e.reference ? h('span', { class: 'sub-inline' }, ' Ref: ' + e.reference) : null),
            h('td', { class: 'num' }, e.credit ? inr(e.credit) : '\u2013'),
            h('td', { class: 'num' }, e.payment ? inr(e.payment) : '\u2013'),
            h('td', { class: 'num strong' }, inr(e.balance))
          )
        );
      }
      if (!rows.length) rows.push(h('tr', null, h('td', { colspan: 5, class: 'empty-cell' }, 'No transactions in this period.')));

      KUD.mount(
        out,
        h(
          'article',
          { class: 'statement printable' },
          h('header', { class: 'statement-head' }, h('div', null, h('h2', null, shop.shop_name), h('p', null, shop.shopkeeper_name + ' \u00B7 ' + shop.mobile)), h('div', { class: 'statement-title' }, h('strong', null, 'Customer account statement'), h('p', null, 'Generated ' + fmtDate(KUD.today())))),
          h('dl', { class: 'info' }, h('div', null, h('dt', null, 'Customer'), h('dd', null, c.name + ' (' + c.code + ')')), h('div', null, h('dt', null, 'Mobile'), h('dd', null, c.mobile)), h('div', null, h('dt', null, 'Period'), h('dd', null, period))),
          h('div', { class: 'table-wrap' }, h('table', { class: 'table statement-table' }, h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Description'), h('th', { class: 'num' }, 'Credit'), h('th', { class: 'num' }, 'Payment'), h('th', { class: 'num' }, 'Balance'))), h('tbody', null, rows), h('tfoot', null, h('tr', null, h('th', { scope: 'row', colspan: 2 }, range.from || range.to ? 'Total in period' : 'Total'), h('td', { class: 'num' }, inr(l.range.credit)), h('td', { class: 'num' }, inr(l.range.payment)), h('td', { class: 'num strong' }, inr(l.overall.outstanding)))))),
          h('div', { class: 'statement-summary' }, h('div', null, h('span', null, 'Total credit (all time)'), h('strong', null, inr(l.overall.credit))), h('div', null, h('span', null, 'Total payments (all time)'), h('strong', null, inr(l.overall.payment))), h('div', { class: 'grand' }, h('span', null, 'Current outstanding balance'), h('strong', null, inr(l.overall.outstanding)))),
          h('p', { class: 'statement-foot' }, 'This statement is computer generated from the shop\u2019s credit ledger.')
        )
      );
    }

    const fromIn = h('input', { type: 'date', 'aria-label': 'From date' });
    const toIn = h('input', { type: 'date', 'aria-label': 'To date' });
    async function apply() {
      range.from = fromIn.value;
      range.to = toIn.value;
      try {
        await load();
      } catch (err) {
        KUD.toast(err.message, 'error');
      }
    }
    const csv = h('a', { class: 'btn', href: '/api/customers/' + id + '/ledger.csv', download: '' }, 'Download CSV');
    const refreshCsv = () => csv.setAttribute('href', '/api/customers/' + id + '/ledger.csv' + KUD.qs(range));

    function print() {
      const prev = document.title;
      if (customerLoaded) document.title = 'Statement-' + customerLoaded.code + '-' + customerLoaded.name.replace(/[^A-Za-z0-9]+/g, '-');
      window.addEventListener('afterprint', () => { document.title = prev; }, { once: true });
      window.print();
    }

    const controls = h(
      'div',
      { class: 'toolbar no-print' },
      h('label', { class: 'inline-field' }, 'From', fromIn),
      h('label', { class: 'inline-field' }, 'To', toIn),
      h('button', { class: 'btn btn-primary', onClick: async () => { await apply(); refreshCsv(); } }, 'Apply'),
      h('button', { class: 'btn', onClick: async () => { fromIn.value = ''; toIn.value = ''; await apply(); refreshCsv(); } }, 'Clear'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onClick: print }, 'Print / Save as PDF'),
      csv
    );

    KUD.mount(main, h('p', { class: 'crumbs no-print' }, h('a', { href: '#/customers/' + id }, '\u2190 Back to customer')), h('div', { class: 'page-head no-print' }, h('h1', null, 'Statement')), controls, out);
    await load();
  };
})();
