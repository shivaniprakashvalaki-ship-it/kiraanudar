(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, inr, fmtDate } = KUD;

  const TYPES = [
    ['daily-credit', 'Daily credit report'],
    ['daily-payment', 'Daily payment report'],
    ['monthly', 'Monthly credit & collection'],
    ['outstanding', 'Outstanding dues'],
    ['overall', 'Overall credit & collection'],
    ['ledger', 'Individual customer ledger']
  ];
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function cellText(col, v) {
    if (v === null || v === undefined || v === '') return '\u2013';
    if (col.type === 'money') return inr(v);
    if (col.type === 'date') return fmtDate(v);
    if (col.key === 'collected_pct') return v + '%';
    return String(v);
  }

  function reportTable(rep) {
    const numeric = (c) => c.type === 'money' || c.type === 'int';
    const body = rep.rows.length
      ? rep.rows.map((r) => h('tr', null, rep.columns.map((c) => h('td', { 'data-label': c.label, class: numeric(c) ? 'num' : '' }, cellText(c, r[c.key])))))
      : [h('tr', null, h('td', { colspan: rep.columns.length, class: 'empty-cell' }, 'No records for this selection.'))];
    const foot = rep.rows.length && rep.totals ? h('tfoot', null, h('tr', null, rep.columns.map((c, i) => {
      const v = rep.totals[c.key];
      const text = v === undefined ? '' : cellText(c, v);
      return i === 0 && v === undefined ? h('th', { scope: 'row' }, '') : h(v !== undefined && !numeric(c) ? 'th' : 'td', { class: numeric(c) ? 'num strong' : '' }, text === '\u2013' ? '' : text);
    }))) : null;
    return h('table', { class: 'table responsive' }, h('thead', null, h('tr', null, rep.columns.map((c) => h('th', { scope: 'col', class: numeric(c) ? 'num' : '' }, c.label)))), h('tbody', null, body), foot);
  }

  KUD.views.reports = async function (main, params, ctx) {
    ctx.title('Reports');
    const now = KUD.today();
    const year = Number(now.slice(0, 4));
    const out = h('div', { class: 'report-out' });
    let customers = null;

    const type = h('select', { 'aria-label': 'Report type' }, TYPES.map(([v, l]) => h('option', { value: v }, l)));
    const dateIn = h('input', { type: 'date', value: now, max: now, 'aria-label': 'Report date' });
    const monthSel = h('select', { 'aria-label': 'Month', value: now.slice(5, 7) }, MONTH_NAMES.map((n, i) => h('option', { value: String(i + 1).padStart(2, '0') }, n)));
    const years = [];
    for (let y = year; y >= year - 6; y--) years.push(y);
    const yearSel = h('select', { 'aria-label': 'Year', value: String(year) }, years.map((y) => h('option', { value: String(y) }, String(y))));
    const monthWrap = h('span', { class: 'inline-group' }, monthSel, yearSel);
    const custSel = h('select', { 'aria-label': 'Customer' }, h('option', { value: '' }, 'Loading customers\u2026'));
    const goBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Generate');
    const csvLink = h('a', { class: 'btn', hidden: true, download: '' }, 'Download CSV');
    const printBtn = h('button', { class: 'btn', type: 'button', hidden: true, onClick: () => window.print() }, 'Print / Save as PDF');

    const isDaily = () => type.value === 'daily-credit' || type.value === 'daily-payment';
    function syncInputs() {
      dateIn.hidden = !isDaily();
      monthWrap.hidden = type.value !== 'monthly';
      custSel.hidden = type.value !== 'ledger';
      goBtn.textContent = type.value === 'ledger' ? 'Open ledger' : 'Generate';
    }
    type.addEventListener('change', () => { syncInputs(); csvLink.hidden = true; printBtn.hidden = true; KUD.clear(out); });

    function query() {
      const q = { type: type.value };
      if (isDaily()) q.date = dateIn.value;
      if (type.value === 'monthly') q.month = yearSel.value + '-' + monthSel.value;
      return q;
    }

    async function generate() {
      if (type.value === 'ledger') {
        if (!custSel.value) { KUD.toast('Choose a customer first.', 'error'); return; }
        location.hash = '#/customers/' + custSel.value + '/statement';
        return;
      }
      goBtn.disabled = true;
      try {
        const q = query();
        const r = await KUD.get('/reports', q);
        if (ctx.stale()) return;
        const rep = r.report;
        KUD.mount(out, h('article', { class: 'panel printable' }, h('header', { class: 'report-head' }, h('h2', null, KUD.state.user.shop_name + ' \u2014 ' + rep.title), h('p', { class: 'muted' }, rep.period)), h('div', { class: 'table-wrap' }, reportTable(rep)), rep.notes && rep.notes.length ? h('ul', { class: 'notes' }, rep.notes.map((n) => h('li', null, n))) : null));
        csvLink.setAttribute('href', '/api/reports/csv' + KUD.qs(q));
        csvLink.hidden = false;
        printBtn.hidden = false;
      } catch (err) {
        KUD.mount(out, h('p', { class: 'alert alert-bad' }, err.message));
        csvLink.hidden = true;
        printBtn.hidden = true;
      } finally {
        goBtn.disabled = false;
      }
    }
    goBtn.addEventListener('click', generate);

    KUD.mount(main, h('div', { class: 'page-head no-print' }, h('h1', null, 'Reports')), h('div', { class: 'toolbar no-print' }, type, dateIn, monthWrap, custSel, goBtn, h('span', { class: 'spacer' }), printBtn, csvLink), out);
    syncInputs();

    try {
      customers = (await KUD.get('/customers')).customers;
      if (ctx.stale()) return;
      KUD.mount(custSel, h('option', { value: '' }, 'Select customer\u2026'), customers.map((c) => h('option', { value: String(c.id) }, c.code + ' \u00B7 ' + c.name)));
    } catch (err) {
      KUD.mount(custSel, h('option', { value: '' }, 'Could not load customers'));
    }
  };
})();
