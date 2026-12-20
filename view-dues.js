(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, inr, fmtDate } = KUD;

  /* ------------ reminders: click-to-chat only. Nothing is ever sent automatically. ------------ */
  function message(name, shopName, outstanding) {
    return 'Hello ' + name + ', your pending balance at ' + shopName + ' is ' + inr(outstanding) + '. Kindly clear the pending amount at your convenience. Thank you for shopping with us!';
  }

  function log(id, channel) {
    KUD.post('/customers/' + id + '/reminders', { channel }).catch(() => {}); // best effort, never blocks the click
  }

  /** d: { id, name, mobile, outstanding, message? } */
  function actions(d, shopName, onLogged) {
    const msg = d.message || message(d.name, shopName, d.outstanding);
    const wa = 'https://wa.me/91' + d.mobile + '?text=' + encodeURIComponent(msg);
    const sms = 'sms:+91' + d.mobile + '?body=' + encodeURIComponent(msg);
    const logged = (ch) => { log(d.id, ch); if (onLogged) onLogged(); };
    return h(
      'div',
      { class: 'actions' },
      h('a', { class: 'btn btn-wa btn-small', href: wa, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'WhatsApp reminder to ' + d.name, onClick: () => logged('whatsapp') }, 'WhatsApp'),
      h('a', { class: 'btn btn-small', href: sms, 'aria-label': 'SMS reminder to ' + d.name, onClick: () => logged('sms') }, 'SMS'),
      h('button', { class: 'btn btn-small', 'aria-label': 'Copy reminder for ' + d.name, onClick: async (e) => {
        const b = e.currentTarget;
        try {
          await KUD.copyText(msg);
          b.textContent = 'Copied \u2713';
          setTimeout(() => { b.textContent = 'Copy'; }, 1500);
          logged('copy');
        } catch (_) {
          KUD.toast('Could not copy. Select the message and copy it manually.', 'error');
        }
      } }, 'Copy')
    );
  }
  KUD.reminder = { message, actions };

  /* ------------------------------ due list ------------------------------ */
  const FILTERS = [['due', 'All dues'], ['overdue', 'Overdue'], ['pending', 'Pending'], ['paid', 'Paid'], ['all', 'Everyone']];

  KUD.views.dues = async function (main, params, ctx) {
    ctx.title('Due payments');
    const state = { status: 'due', sort: 'outstanding', q: '' };
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by status' });
    const box = h('div', { class: 'table-wrap' });
    let seq = 0;

    // Buttons are created once and only updated afterwards, so keyboard focus is not lost on every refresh.
    const chipButtons = FILTERS.map(([key, label]) => h('button', { type: 'button', class: 'chip', onClick: () => { state.status = key; load(); } }, label));
    chips.append(...chipButtons);
    function drawChips(counts) {
      FILTERS.forEach(([key, label], i) => {
        const b = chipButtons[i];
        b.textContent = label + (counts ? ' (' + counts[key] + ')' : '');
        b.classList.toggle('active', state.status === key);
        b.setAttribute('aria-pressed', state.status === key ? 'true' : 'false');
      });
    }

    async function load() {
      const mine = ++seq;
      try {
        const r = await KUD.get('/dues', state);
        if (mine !== seq || ctx.stale()) return;
        drawChips(r.counts);
        drawTable(r.dues);
      } catch (err) {
        if (mine === seq) KUD.mount(box, h('p', { class: 'error-text' }, err.message));
      }
    }

    function drawTable(list) {
      if (!list.length) {
        KUD.mount(box, h('div', { class: 'empty-state' }, h('p', null, state.q ? 'No customers match your search.' : state.status === 'due' || state.status === 'overdue' || state.status === 'pending' ? 'Nothing pending here. Every account in this view is clear.' : 'No customers to show.')));
        return;
      }
      const rows = list.map((d) =>
        h(
          'tr',
          null,
          h('td', { 'data-label': 'Customer' }, h('a', { class: 'strong-link', href: '#/customers/' + d.id }, d.name), h('div', { class: 'sub' }, d.code)),
          h('td', { 'data-label': 'Mobile' }, d.mobile),
          h('td', { 'data-label': 'Total credit', class: 'num' }, inr(d.total_credit)),
          h('td', { 'data-label': 'Total paid', class: 'num' }, inr(d.total_payment)),
          h('td', { 'data-label': 'Outstanding', class: 'num strong' }, inr(d.outstanding)),
          h('td', { 'data-label': 'Oldest unpaid' }, d.oldest_unpaid_date ? fmtDate(d.oldest_unpaid_date) : '\u2013'),
          h('td', { 'data-label': 'Due date' }, d.due_date ? fmtDate(d.due_date) : '\u2013'),
          h('td', { 'data-label': 'Overdue days', class: 'num' }, d.overdue_days ? String(d.overdue_days) : '\u2013'),
          h('td', { 'data-label': 'Status' }, KUD.statusBadge(d.pay_status)),
          h('td', { class: 'row-actions' }, h('a', { class: 'btn btn-small', href: '#/customers/' + d.id }, 'Ledger'), d.reminder_message ? actions({ id: d.id, name: d.name, mobile: d.mobile, outstanding: d.outstanding, message: d.reminder_message }, KUD.state.user.shop_name) : null, d.last_reminder_at ? h('div', { class: 'sub' }, 'Last reminded ' + KUD.fmtDateTime(d.last_reminder_at)) : null)
        )
      );
      const heads = ['Customer', 'Mobile', 'Total credit', 'Total paid', 'Outstanding', 'Oldest unpaid', 'Due date', 'Overdue days', 'Status', 'Actions'];
      const numeric = new Set([2, 3, 4, 7]);
      KUD.mount(box, h('table', { class: 'table responsive' }, h('thead', null, h('tr', null, heads.map((t, i) => h('th', { scope: 'col', class: numeric.has(i) ? 'num' : '' }, t)))), h('tbody', null, rows)));
    }

    const search = h('input', { type: 'search', class: 'search', placeholder: 'Search name, mobile or ID', 'aria-label': 'Search customers', maxlength: 100, onInput: KUD.debounce((e) => { state.q = e.target.value.trim(); load(); }, 250) });
    const sort = h('select', { 'aria-label': 'Sort by', onChange: (e) => { state.sort = e.target.value; load(); } }, h('option', { value: 'outstanding' }, 'Sort: highest outstanding'), h('option', { value: 'overdue_days' }, 'Sort: most overdue'), h('option', { value: 'oldest' }, 'Sort: oldest unpaid'), h('option', { value: 'name' }, 'Sort: name'));

    drawChips(null);
    KUD.mount(
      main,
      h('div', { class: 'page-head' }, h('h1', null, 'Due payments'), h('div', { class: 'actions' }, h('button', { class: 'btn btn-accent', onClick: () => KUD.openPaymentForm({ onDone: ctx.reload }) }, '+ Record payment'))),
      h('p', { class: 'muted' }, 'Reminders open WhatsApp or your SMS app with the message filled in. You press send yourself.'),
      chips,
      h('div', { class: 'toolbar' }, search, sort),
      box
    );
    await load();
  };
})();
