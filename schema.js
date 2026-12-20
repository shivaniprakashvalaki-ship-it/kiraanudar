'use strict';
/**
 * Database schema (PostgreSQL). Safe to run more than once.
 * The app applies it automatically on first request; `npm run db:init` applies it by hand.
 * Bump SCHEMA_VERSION whenever you change SCHEMA_SQL.
 */
const SCHEMA_VERSION = '1';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id               BIGSERIAL PRIMARY KEY,
  shopkeeper_name  TEXT NOT NULL,
  shop_name        TEXT NOT NULL,
  mobile           TEXT NOT NULL,
  email            TEXT NOT NULL,
  username         TEXT NOT NULL,
  password_hash    TEXT NOT NULL,
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     TIMESTAMPTZ,
  next_customer_no INTEGER NOT NULL DEFAULT 1,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_uq ON users (email);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_uq ON users (username);

CREATE TABLE IF NOT EXISTS customers (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  mobile      TEXT NOT NULL,
  address     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, code)
);
CREATE INDEX IF NOT EXISTS customers_user_name_idx ON customers (user_id, name);

CREATE TABLE IF NOT EXISTS credits (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id  BIGINT NOT NULL REFERENCES customers(id),
  txn_date     DATE NOT NULL,
  description  TEXT NOT NULL,
  quantity     TEXT NOT NULL DEFAULT '',
  amount       NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  due_date     DATE,
  notes        TEXT NOT NULL DEFAULT '',
  idem_key     TEXT,
  voided_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (due_date IS NULL OR due_date >= txn_date),
  UNIQUE (user_id, idem_key)
);
CREATE INDEX IF NOT EXISTS credits_customer_idx ON credits (user_id, customer_id, txn_date);
CREATE INDEX IF NOT EXISTS credits_date_idx ON credits (user_id, txn_date);

CREATE TABLE IF NOT EXISTS payments (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id  BIGINT NOT NULL REFERENCES customers(id),
  pay_date     DATE NOT NULL,
  amount       NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method       TEXT NOT NULL CHECK (method IN ('cash', 'upi', 'bank', 'other')),
  reference    TEXT NOT NULL DEFAULT '',
  remarks      TEXT NOT NULL DEFAULT '',
  idem_key     TEXT,
  voided_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, idem_key)
);
CREATE INDEX IF NOT EXISTS payments_customer_idx ON payments (user_id, customer_id, pay_date);
CREATE INDEX IF NOT EXISTS payments_date_idx ON payments (user_id, pay_date);

CREATE TABLE IF NOT EXISTS reminders (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id  BIGINT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  channel      TEXT NOT NULL CHECK (channel IN ('whatsapp', 'sms', 'copy')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reminders_customer_idx ON reminders (user_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS kud_meta (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
`;

module.exports = { SCHEMA_VERSION, SCHEMA_SQL };
