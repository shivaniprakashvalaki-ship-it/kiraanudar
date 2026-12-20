(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, inr } = KUD;

  KUD.views.customers = async function (main, params, ctx) {
    ctx.title('Customers');
    const state = { q: '', status: '' };
    const tableBox = h('div', { class: 'table-wrap' });
    const countEl = h('p', { class: 'muted', 'aria-live': 'polite' });
    let seq = 0;

    async function load() {
      const mine = ++seq;
      try {
        const r = await KUD.get('/customers', { q: state.q, status: state.status });
        if (mine !== seq || ctx.stale()) return;
        draw(r.customers);
      } catch (err) {
        if (mine === seq) KUD.mount(tableBox, h('p', { class: 'error-text' }, err.message));
      }
    }

    function draw(list) {
      countEl.textContent = list.length + (list.length === 1 ? ' customer' : ' customers');
      if (!list.length) {
        KUD.mount(tableBox, h('div', { class: 'empty-state' }, h('p', null, state.q || state.status ? 'No customers match your search.' : 'No customers yet. Add your first customer to get started.')));
        return;
      }
      const rows = list.map((c) =>
        h(
          'tr',
          null,
          h('td', { 'data-label': 'ID' }, c.code),
          h('td', { 'data-label': 'Customer' }, h('a', { href: '#/customers/' + c.id, class: 'strong-link' }, c.name), c.status === 'inactive' ? h('span', { class: 'badge badge-inactive' }, 'Inactive') : null),
          h('td', { 'data-label': 'Mobile' }, c.mobile),
          h('td', { 'data-label': 'Outstanding', class: 'num' }, inr(c.outstanding)),
          h('td', { 'data-label': 'Status' }, KUD.statusBadge(c.pay_status)),
          h('td', { class: 'row-actions' }, h('a', { class: 'btn btn-small', href: '#/customers/' + c.id }, 'Open'))
        )
      );
      KUD.mount(tableBox, h('table', { class: 'table responsive' }, h('thead', null, h('tr', null, ['ID', 'Customer', 'Mobile', 'Outstanding', 'Status', ''].map((t, i) => h('th', { scope: 'col', class: i === 3 ? 'num' : '' }, t)))), h('tbody', null, rows)));
    }

    const search = h('input', { type: 'search', class: 'search', placeholder: 'Search name, mobile or ID', 'aria-label': 'Search customers', maxlength: 100, onInput: KUD.debounce((e) => { state.q = e.target.value.trim(); load(); }, 250) });
    const filter = h('select', { 'aria-label': 'Filter by status', onChange: (e) => { state.status = e.target.value; load(); } }, h('option', { value: '' }, 'All customers'), h('option', { value: 'active' }, 'Active'), h('option', { value: 'inactive' }, 'Inactive'));

    KUD.mount(
      main,
      h('div', { class: 'page-head' }, h('h1', null, 'Customers'), h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', onClick: () => KUD.openCustomerForm({ onDone: (c) => { location.hash = '#/customers/' + c.id; } }) }, '+ Add customer'))),
      h('div', { class: 'toolbar' }, search, filter),
      countEl,
      tableBox
    );
    await load();
  };
})();
