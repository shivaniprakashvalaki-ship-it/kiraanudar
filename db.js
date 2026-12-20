'use strict';
const { Pool, types } = require('pg');
const { ApiError } = require('./http');
const { SCHEMA_SQL, SCHEMA_VERSION } = require('./schema');

// DATE columns stay as 'YYYY-MM-DD' strings (the default is a JS Date, which shifts by timezone).
types.setTypeParser(1082, (v) => v);
// BIGINT (ids, counts) -> JS number. Safe: we never get anywhere near 2^53.
types.setTypeParser(20, (v) => parseInt(v, 10));
// NUMERIC stays a string ("1100.00"); logic.js converts it to integer paise.

let pool = null;

function connectionUrl() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
}

/** Build an explicit pg config so a `?sslmode=` in the URL can never silently override our SSL choice. */
function buildConfig(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch (e) {
    throw new ApiError(503, 'DATABASE_URL is not a valid connection string.');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const mode = (process.env.DATABASE_SSL || '').toLowerCase();
  let ssl;
  if (['disable', 'false', 'off'].includes(mode)) ssl = false;
  else if (mode === 'no-verify') ssl = { rejectUnauthorized: false };
  else if (['localhost', '127.0.0.1', '::1'].includes(host)) ssl = false;
  else ssl = { rejectUnauthorized: true };

  return {
    host,
    port: u.port ? Number(u.port) : 5432,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    ssl,
    max: Number(process.env.PG_POOL_MAX) || 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
    allowExitOnIdle: true,
  };
}

function getPool() {
  if (pool) return pool;
  const url = connectionUrl();
  if (!url) {
    throw new ApiError(503, 'Database is not configured. Set the DATABASE_URL environment variable.');
  }
  pool = new Pool(buildConfig(url));
  pool.on('error', (err) => console.error('[pg] idle client error:', err.message));
  return pool;
}

function query(text, params) {
  return getPool().query(text, params);
}

/** Runs fn(client) inside a transaction. Commits on success, rolls back on any error. */
async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      /* connection already broken */
    }
    throw err;
  } finally {
    client.release();
  }
}

async function migrate() {
  const client = await getPool().connect();
  try {
    let current = null;
    try {
      const r = await client.query("SELECT value FROM kud_meta WHERE key = 'schema_version'");
      current = r.rows[0] ? r.rows[0].value : null;
    } catch (e) {
      if (e.code !== '42P01') throw e; // 42P01 = table does not exist yet
    }
    if (current === SCHEMA_VERSION) return;

    await client.query('BEGIN');
    // Transaction-scoped lock: safe with pgbouncer / Neon pooler and with parallel cold starts.
    await client.query('SELECT pg_advisory_xact_lock(727001)');
    await client.query(SCHEMA_SQL);
    await client.query(
      `INSERT INTO kud_meta (key, value) VALUES ('schema_version', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [SCHEMA_VERSION]
    );
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

let readyPromise = null;
/** Creates the tables on first use. A failure is not cached, so the next request retries. */
function ensureReady() {
  if (!readyPromise) {
    readyPromise = migrate().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

/** Turns low-level connection errors into messages that tell the developer what to fix. */
function friendlyDbError(err) {
  if (!err) return null;
  if (err instanceof ApiError) return err;
  const msg = String(err.message || '');
  if (/self[- ]signed certificate|unable to verify|certificate/i.test(msg)) {
    return new ApiError(503, 'Database TLS certificate could not be verified. Set DATABASE_SSL=no-verify (see README).');
  }
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(err.code) || /timeout exceeded when trying to connect/i.test(msg)) {
    return new ApiError(503, 'Cannot reach the database. Check DATABASE_URL and that the database is running.');
  }
  if (err.code === '28P01' || err.code === '28000') {
    return new ApiError(503, 'Database login failed. Check the username and password in DATABASE_URL.');
  }
  if (err.code === '3D000') {
    return new ApiError(503, 'Database does not exist. Check the database name in DATABASE_URL.');
  }
  if (err.code === '42501') {
    return new ApiError(503, 'Database user lacks permission to create tables.');
  }
  return null;
}

async function closePool() {
  if (pool) {
    const p = pool;
    pool = null;
    readyPromise = null;
    await p.end();
  }
}

module.exports = { query, tx, ensureReady, friendlyDbError, closePool, getPool };
