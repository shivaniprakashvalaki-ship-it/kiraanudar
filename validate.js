'use strict';
const { ApiError } = require('./http');
const L = require('./logic');

/**
 * Collects field errors so the UI can highlight every bad field at once.
 * Usage: const v = new Validator(); const name = v.text('name', body.name, {...}); v.done();
 */
class Validator {
  constructor() {
    this.fields = {};
  }

  fail(name, message) {
    if (!this.fields[name]) this.fields[name] = message;
  }

  done() {
    if (Object.keys(this.fields).length) {
      throw new ApiError(400, 'Please correct the highlighted fields.', this.fields);
    }
  }

  text(name, raw, { label, min = 0, max = 200, required = false }) {
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      this.fail(name, `${label} is invalid.`);
      return '';
    }
    const s = (raw || '').trim();
    if (!s) {
      if (required) this.fail(name, `${label} is required.`);
      return '';
    }
    if (s.length < min) this.fail(name, `${label} must be at least ${min} characters.`);
    else if (s.length > max) this.fail(name, `${label} must be at most ${max} characters.`);
    // allow tab / newline / carriage return, reject other control characters
    else if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s)) this.fail(name, `${label} contains invalid characters.`);
    return s;
  }

  mobile(name, raw, label = 'Mobile number') {
    const n = L.normalizeMobile(typeof raw === 'string' ? raw.trim() : '');
    if (!n) this.fail(name, `${label} must be a valid 10-digit Indian mobile number.`);
    return n || '';
  }

  email(name, raw) {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!s) this.fail(name, 'Email address is required.');
    else if (s.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) this.fail(name, 'Enter a valid email address.');
    return s;
  }

  username(name, raw) {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!s) this.fail(name, 'Username is required.');
    else if (!/^[a-z0-9_.]{3,30}$/.test(s)) this.fail(name, 'Username must be 3-30 characters: letters, digits, dot or underscore.');
    return s;
  }

  password(name, raw) {
    const s = typeof raw === 'string' ? raw : '';
    if (!s) this.fail(name, 'Password is required.');
    else if (s.length < 8) this.fail(name, 'Password must be at least 8 characters.');
    else if (Buffer.byteLength(s, 'utf8') > 72) this.fail(name, 'Password is too long (maximum 72 bytes).');
    else if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) this.fail(name, 'Password must contain at least one letter and one digit.');
    return s;
  }

  /** Returns YYYY-MM-DD, or null if empty and optional. */
  date(name, raw, { label, required = false, notFuture = false, today = L.todayStr() }) {
    if (raw === undefined || raw === null || raw === '') {
      if (required) this.fail(name, `${label} is required.`);
      return null;
    }
    if (!L.isValidDate(raw)) {
      this.fail(name, `${label} is not a valid date.`);
      return null;
    }
    if (notFuture && raw > today) this.fail(name, `${label} cannot be in the future.`);
    return raw;
  }

  /** Returns integer paise, or null on error. */
  money(name, raw, label = 'Amount') {
    const p = L.parseMoney(raw);
    if (p === null) {
      this.fail(name, `${label} must be a number with at most 2 decimals.`);
      return null;
    }
    if (p <= 0) {
      this.fail(name, `${label} must be greater than zero.`);
      return null;
    }
    if (p > L.MAX_AMOUNT_PAISE) {
      this.fail(name, `${label} is too large.`);
      return null;
    }
    return p;
  }

  oneOf(name, raw, allowed, label) {
    if (!allowed.includes(raw)) {
      this.fail(name, `${label} is invalid.`);
      return null;
    }
    return raw;
  }

  /** Optional client-generated key that makes a form submission idempotent. */
  idemKey(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(raw)) {
      this.fail('idem_key', 'Invalid request key.');
      return null;
    }
    return raw;
  }
}

/** Escapes % and _ so user input is matched literally inside ILIKE. */
function escapeLike(s) {
  return s.replace(/[\\%_]/g, (m) => '\\' + m);
}

module.exports = { Validator, escapeLike };
