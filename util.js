(function () {
  'use strict';
  const KUD = (window.KUD = window.KUD || {});
  KUD.state = { user: null, today: null };
  KUD.views = {};

  /* ---------- tiny DOM builder. Text is always inserted as text nodes (never innerHTML). ---------- */
  const BOOL_ATTRS = new Set(['disabled', 'checked', 'selected', 'required', 'hidden', 'readonly', 'multiple', 'autofocus', 'open']);

  function append(parent, kids) {
    for (const k of kids) {
      if (k === null || k === undefined || k === false || k === true) continue;
      if (Array.isArray(k)) append(parent, k);
      else if (k instanceof Node) parent.appendChild(k);
      else parent.appendChild(document.createTextNode(String(k)));
    }
  }

  function applyAttrs(el, attrs) {
    let deferredValue;
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'value') deferredValue = v;
      else if (/^on[A-Z]/.test(k)) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (BOOL_ATTRS.has(k)) el.setAttribute(k, '');
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    return deferredValue;
  }

  function h(tag, attrs, ...kids) {
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
      kids.unshift(attrs);
      attrs = null;
    }
    const el = document.createElement(tag);
    const dv = applyAttrs(el, attrs);
    append(el, kids);
    if (dv !== undefined) el.value = dv; // after children so <select> options exist
    return el;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  function s(tag, attrs, ...kids) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      el.setAttribute(k, String(v));
    }
    append(el, kids);
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  function mount(el, ...kids) {
    clear(el);
    append(el, kids);
    return el;
  }

  /* ---------- formatting ---------- */
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function groupIndian(w) {
    if (w.length <= 3) return w;
    const last = w.slice(-3);
    const rest = w.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    return rest + ',' + last;
  }

  /** "1100.50" -> "₹1,100.50", "1100.00" -> "₹1,100". Works on the server's decimal strings. */
  function inr(v) {
    if (v === null || v === undefined || v === '') return '\u20B90';
    let str = String(v);
    let neg = false;
    if (str[0] === '-') {
      neg = true;
      str = str.slice(1);
    }
    const parts = str.split('.');
    const whole = (parts[0] || '0').replace(/\D/g, '') || '0';
    const frac = (parts[1] || '00').padEnd(2, '0').slice(0, 2);
    return (neg ? '-' : '') + '\u20B9' + groupIndian(whole) + (frac === '00' ? '' : '.' + frac);
  }

  function fmtDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '';
    return Number(iso.slice(8, 10)) + ' ' + MONTHS[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4);
  }

  function fmtMonth(ym) {
    return MONTHS[Number(ym.slice(5, 7)) - 1] + " '" + ym.slice(2, 4);
  }

  function fmtDateTime(ts) {
    const d = new Date(ts);
    if (isNaN(d)) return '';
    return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  /** The server tells us what "today" is in the shop's timezone; fall back to the browser's date. */
  function today() {
    if (KUD.state.today) return KUD.state.today;
    const d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function addDays(iso, n) {
    const t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) + n * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  }

  function uid() {
    const a = new Uint8Array(12);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(a);
    else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    return 'k' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function debounce(fn, ms) {
    let t;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  /* ---------- toast ---------- */
  function toast(message, kind) {
    const box = document.getElementById('toasts');
    if (!box) return;
    const el = h('div', { class: 'toast ' + (kind || 'ok') }, message);
    box.appendChild(el);
    setTimeout(() => el.remove(), kind === 'error' ? 7000 : 3500);
  }

  /* ---------- modal (native <dialog>: focus trap + Esc handled by the browser) ---------- */
  function modal({ title, body, wide }) {
    const dlg = h('dialog', { class: 'modal' + (wide ? ' wide' : '') });
    const head = h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onClick: () => dlg.close() }, '\u2715'));
    dlg.appendChild(head);
    dlg.appendChild(h('div', { class: 'modal-body' }, body));
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
    document.body.appendChild(dlg);
    dlg.showModal();
    return { el: dlg, close: () => dlg.open && dlg.close() };
  }

  function confirmDialog({ title, message, confirmText, danger }) {
    return new Promise((resolve) => {
      let answer = false;
      const ok = h('button', { type: 'button', class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), onClick: () => { answer = true; m.close(); } }, confirmText || 'Confirm');
      const cancel = h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Cancel');
      const m = modal({ title, body: [h('p', null, message), h('div', { class: 'form-actions' }, cancel, ok)] });
      m.el.addEventListener('close', () => resolve(answer));
      cancel.focus();
    });
  }

  /* ---------- misc ---------- */
  function statusBadge(status) {
    const label = { paid: 'Paid', pending: 'Pending', overdue: 'Overdue' }[status] || status;
    return h('span', { class: 'badge badge-' + status }, label);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const ta = h('textarea', { class: 'sr-only', 'aria-hidden': 'true' });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (_) {
        ok = false;
      }
      ta.remove();
      ok ? resolve() : reject(new Error('copy failed'));
    });
  }

  Object.assign(KUD, { h, s, clear, mount, inr, fmtDate, fmtMonth, fmtDateTime, today, addDays, uid, debounce, toast, modal, confirmDialog, statusBadge, copyText });
})();
