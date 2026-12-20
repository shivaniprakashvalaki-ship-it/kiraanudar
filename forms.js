(function () {
  'use strict';
  const KUD = window.KUD;
  const { h } = KUD;
  let seq = 0;

  /** Wraps an input with a label, optional hint and an error slot. */
  function field(label, name, input, hint) {
    const id = 'f' + ++seq;
    input.id = id;
    input.setAttribute('name', name);
    input.setAttribute('aria-describedby', id + '-err');
    return h(
      'div',
      { class: 'field', 'data-field': name },
      h('label', { for: id }, label),
      input,
      hint ? h('div', { class: 'hint' }, hint) : null,
      h('div', { class: 'field-error', id: id + '-err' })
    );
  }

  const input = (attrs) => h('input', Object.assign({ type: 'text', autocomplete: 'off' }, attrs));

  function clearErrors(form) {
    for (const w of form.querySelectorAll('.field.invalid')) {
      w.classList.remove('invalid');
      const i = w.querySelector('input,select,textarea');
      if (i) i.removeAttribute('aria-invalid');
      w.querySelector('.field-error').textContent = '';
    }
    const fe = form.querySelector('.form-error');
    if (fe) fe.textContent = '';
  }

  function showErrors(form, fields, general) {
    let first = null;
    const leftovers = [];
    for (const [name, msg] of Object.entries(fields || {})) {
      const w = form.querySelector('[data-field="' + (window.CSS && CSS.escape ? CSS.escape(name) : name) + '"]');
      if (!w) {
        leftovers.push(msg);
        continue;
      }
      w.classList.add('invalid');
      w.querySelector('.field-error').textContent = msg;
      const i = w.querySelector('input,select,textarea');
      if (i) {
        i.setAttribute('aria-invalid', 'true');
        if (!first) first = i;
      }
    }
    const fe = form.querySelector('.form-error');
    if (fe) fe.textContent = leftovers.length ? leftovers.join(' ') : general && !(fields && Object.keys(fields).length) ? general : '';
    if (first) first.focus();
  }

  /** Standard submit handling: no double submits, inline field errors, busy button. */
  function onSubmit(form, button, fn) {
    form.setAttribute('novalidate', '');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (form.dataset.busy) return;
      form.dataset.busy = '1';
      clearErrors(form);
      const label = button.textContent;
      button.disabled = true;
      button.textContent = 'Saving\u2026';
      try {
        await fn(Object.fromEntries(new FormData(form)));
      } catch (err) {
        if (err instanceof KUD.ApiErr) showErrors(form, err.fields, err.message);
        else {
          console.error(err);
          showErrors(form, null, 'Something went wrong. Please try again.');
        }
      } finally {
        delete form.dataset.busy;
        button.disabled = false;
        button.textContent = label;
      }
    });
  }

  const formError = () => h('div', { class: 'form-error', role: 'alert' });

  /* ------------------------------ customer ------------------------------ */
  function openCustomerForm({ customer, onDone }) {
    const editing = Boolean(customer);
    const f = h('form', { class: 'form' });
    const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, editing ? 'Save changes' : 'Add customer');
    f.append(
      field('Customer name', 'name', input({ maxlength: 80, required: true, value: editing ? customer.name : '', autofocus: true })),
      field('Mobile number', 'mobile', input({ type: 'tel', inputmode: 'tel', maxlength: 20, required: true, value: editing ? customer.mobile : '', placeholder: '98765 43210' }), '10-digit Indian mobile number. Used for WhatsApp reminders.'),
      field('Address (optional)', 'address', h('textarea', { rows: 2, maxlength: 300, value: editing ? customer.address : '' })),
      formError(),
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Cancel'), submit)
    );
    const m = KUD.modal({ title: editing ? 'Edit customer' : 'Add customer', body: f });
    onSubmit(f, submit, async (data) => {
      const r = editing ? await KUD.put('/customers/' + customer.id, data) : await KUD.post('/customers', data);
      m.close();
      KUD.toast(editing ? 'Customer updated.' : r.customer.name + ' added as ' + r.customer.code + '.');
      if (onDone) onDone(r.customer);
    });
  }

  /* ------------------------------ credit ------------------------------ */
  async function openCreditForm({ customerId, onDone }) {
    let customers;
    try {
      customers = (await KUD.get('/customers', { status: 'active' })).customers;
    } catch (err) {
      KUD.toast(err.message, 'error');
      return;
    }
    if (!customers.length) {
      KUD.toast('Add an active customer first.', 'error');
      return;
    }
    const key = KUD.uid();
    const today = KUD.today();
    const f = h('form', { class: 'form' });
    const select = h(
      'select',
      { required: true, value: customerId ? String(customerId) : '' },
      h('option', { value: '' }, 'Select customer\u2026'),
      customers.map((c) => h('option', { value: String(c.id) }, c.code + ' \u00B7 ' + c.name))
    );
    const dateIn = input({ type: 'date', max: today, required: true, value: today });
    const dueIn = input({ type: 'date' }); // no min: old notebook entries may legitimately be past due already
    const chip = (days) =>
      h('button', { type: 'button', class: 'chip', onClick: () => { dueIn.value = KUD.addDays(dateIn.value || today, days); } }, '+' + days + ' days');
    const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save credit');
    f.append(
      field('Customer', 'customer_id', select),
      h('div', { class: 'row-2' }, field('Date', 'txn_date', dateIn), field('Amount (\u20B9)', 'amount', input({ type: 'text', inputmode: 'decimal', required: true, placeholder: '1000' }))),
      field('What was taken?', 'description', input({ maxlength: 200, required: true, placeholder: 'Rice, oil, sugar, soap' })),
      field('Quantity (optional)', 'quantity', input({ maxlength: 50, placeholder: '5 kg rice, 1 L oil' })),
      field('Payment due date (optional)', 'due_date', dueIn, 'Needed to flag the account as overdue.'),
      h('div', { class: 'chips' }, chip(7), chip(15), chip(30)),
      field('Notes (optional)', 'notes', h('textarea', { rows: 2, maxlength: 500 })),
      formError(),
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Cancel'), submit)
    );
    const m = KUD.modal({ title: 'Add credit (udhaar)', body: f });
    onSubmit(f, submit, async (data) => {
      const r = await KUD.post('/credits', Object.assign({}, data, { idem_key: key }));
      m.close();
      KUD.toast(r.duplicate ? 'This credit was already saved.' : 'Credit saved. New balance ' + KUD.inr(r.customer.outstanding) + '.');
      if (onDone) onDone(r);
    });
  }

  /* ------------------------------ payment ------------------------------ */
  async function openPaymentForm({ customerId, onDone }) {
    let customers;
    try {
      customers = (await KUD.get('/customers')).customers.filter((c) => c.outstanding_p > 0);
    } catch (err) {
      KUD.toast(err.message, 'error');
      return;
    }
    if (!customers.length) {
      KUD.toast('No customer has an outstanding balance.', 'error');
      return;
    }
    const key = KUD.uid();
    const today = KUD.today();
    const byId = new Map(customers.map((c) => [String(c.id), c]));
    const f = h('form', { class: 'form' });
    const select = h(
      'select',
      { required: true, value: customerId && byId.has(String(customerId)) ? String(customerId) : '' },
      h('option', { value: '' }, 'Select customer\u2026'),
      customers.map((c) => h('option', { value: String(c.id) }, c.code + ' \u00B7 ' + c.name + ' \u2014 owes ' + KUD.inr(c.outstanding)))
    );
    const amount = input({ type: 'text', inputmode: 'decimal', required: true, placeholder: '500' });
    const owes = h('span', { class: 'owes' });
    const full = h('button', { type: 'button', class: 'chip', hidden: true, onClick: () => { const c = byId.get(select.value); if (c) amount.value = c.outstanding; } }, 'Pay full amount');
    const sync = () => {
      const c = byId.get(select.value);
      owes.textContent = c ? 'Outstanding: ' + KUD.inr(c.outstanding) : '';
      full.hidden = !c;
    };
    select.addEventListener('change', sync);
    const method = h('select', { required: true, value: 'cash' }, h('option', { value: 'cash' }, 'Cash'), h('option', { value: 'upi' }, 'UPI'), h('option', { value: 'bank' }, 'Bank transfer'), h('option', { value: 'other' }, 'Other'));
    const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save payment');
    f.append(
      field('Customer', 'customer_id', select, owes),
      h('div', { class: 'row-2' }, field('Payment date', 'pay_date', input({ type: 'date', max: today, required: true, value: today })), field('Amount (\u20B9)', 'amount', amount)),
      h('div', { class: 'chips' }, full),
      field('Payment method', 'method', method),
      field('Transaction reference (optional)', 'reference', input({ maxlength: 100, placeholder: 'UPI ref / cheque no.' })),
      field('Remarks (optional)', 'remarks', h('textarea', { rows: 2, maxlength: 300 })),
      formError(),
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Cancel'), submit)
    );
    const m = KUD.modal({ title: 'Record payment', body: f });
    sync();
    onSubmit(f, submit, async (data) => {
      const r = await KUD.post('/payments', Object.assign({}, data, { idem_key: key }));
      m.close();
      KUD.toast(r.duplicate ? 'This payment was already saved.' : 'Payment saved. Balance now ' + KUD.inr(r.customer.outstanding) + '.');
      if (onDone) onDone(r);
    });
  }

  Object.assign(KUD, { field, input, formError, onSubmit, clearErrors, showErrors, openCustomerForm, openCreditForm, openPaymentForm });
})();
