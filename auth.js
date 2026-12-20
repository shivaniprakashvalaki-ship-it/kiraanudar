'use strict';
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');
const { ApiError, asyncHandler } = require('./http');
const { Validator } = require('./validate');
const L = require('./logic');

const COOKIE = 'kud_token';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const BCRYPT_COST = 10;

let devSecret = null;
/** JWT signing secret. Mandatory in production; a random temporary one is used for local development. */
function jwtSecret() {
  const s = process.env.JWT_SECRET;
  if (s) {
    if (s.length < 16) throw new ApiError(500, 'Server misconfigured: JWT_SECRET must be at least 16 characters.');
    return s;
  }
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    throw new ApiError(500, 'Server misconfigured: JWT_SECRET is not set.');
  }
  if (!devSecret) {
    devSecret = crypto.randomBytes(32).toString('hex');
    console.warn('[auth] JWT_SECRET is not set. Using a temporary secret; logins reset when the server restarts.');
  }
  return devSecret;
}

let dummyHash = null;
function getDummyHash() {
  if (!dummyHash) dummyHash = bcrypt.hashSync('not-a-real-password-1', BCRYPT_COST);
  return dummyHash;
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch (_) {
        return null;
      }
    }
  }
  return null;
}

function startSession(req, res, userId) {
  const token = jwt.sign({ sub: String(userId) }, jwtSecret(), { algorithm: 'HS256', expiresIn: '7d' });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure, // true behind Vercel's HTTPS (trust proxy is enabled in server.js)
    maxAge: SESSION_MS,
    path: '/',
  });
}

function publicUser(u) {
  return {
    id: u.id,
    shopkeeper_name: u.shopkeeper_name,
    shop_name: u.shop_name,
    mobile: u.mobile,
    email: u.email,
    username: u.username,
  };
}

/** Returns the logged-in user row, or throws ApiError(401). */
async function loadUser(req) {
  const token = readCookie(req, COOKIE);
  if (!token) throw new ApiError(401, 'Please log in.');
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret(), { algorithms: ['HS256'] });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(401, 'Your session has expired. Please log in again.');
  }
  if (!payload || !/^\d{1,15}$/.test(String(payload.sub))) throw new ApiError(401, 'Please log in again.');
  const r = await db.query(
    'SELECT id, shopkeeper_name, shop_name, mobile, email, username FROM users WHERE id = $1',
    [Number(payload.sub)]
  );
  if (!r.rows[0]) throw new ApiError(401, 'Please log in again.');
  return r.rows[0];
}

const requireAuth = asyncHandler(async (req, res, next) => {
  req.user = await loadUser(req);
  next();
});

const router = express.Router();

router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    const v = new Validator();
    const shopkeeperName = v.text('shopkeeper_name', b.shopkeeper_name, { label: 'Shopkeeper name', min: 2, max: 80, required: true });
    const shopName = v.text('shop_name', b.shop_name, { label: 'Shop name', min: 2, max: 80, required: true });
    const mobile = v.mobile('mobile', b.mobile);
    const email = v.email('email', b.email);
    const username = v.username('username', b.username);
    const password = v.password('password', b.password);
    if (!v.fields.password && b.password !== b.confirm_password) v.fail('confirm_password', 'Passwords do not match.');
    v.done();

    const hash = await bcrypt.hash(password, BCRYPT_COST);
    let user;
    try {
      const r = await db.query(
        `INSERT INTO users (shopkeeper_name, shop_name, mobile, email, username, password_hash)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, shopkeeper_name, shop_name, mobile, email, username`,
        [shopkeeperName, shopName, mobile, email, username, hash]
      );
      user = r.rows[0];
    } catch (err) {
      if (err.code === '23505') {
        const field = /email/.test(err.constraint || '') ? 'email' : 'username';
        throw new ApiError(409, 'Please correct the highlighted fields.', {
          [field]: field === 'email' ? 'This email is already registered.' : 'This username is already taken.',
        });
      }
      throw err;
    }
    startSession(req, res, user.id);
    res.status(201).json({ user: publicUser(user), today: L.todayStr() });
  })
);

router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    const identifier = typeof b.identifier === 'string' ? b.identifier.trim().toLowerCase() : '';
    const password = typeof b.password === 'string' ? b.password : '';
    if (!identifier || !password) throw new ApiError(400, 'Enter your username or email, and your password.');

    const invalid = new ApiError(401, 'Incorrect username/email or password.');
    if (identifier.length > 254 || password.length > 200) throw invalid;

    const r = await db.query('SELECT * FROM users WHERE email = $1 OR username = $1 LIMIT 1', [identifier]);
    const user = r.rows[0];
    if (!user) {
      await bcrypt.compare(password, getDummyHash()); // keep timing similar for unknown users
      throw invalid;
    }

    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      const mins = Math.max(1, Math.ceil((new Date(user.locked_until) - new Date()) / 60000));
      throw new ApiError(429, `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
    }

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      await db.query(
        `UPDATE users SET
           failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END,
           locked_until    = CASE WHEN failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
         WHERE id = $1`,
        [user.id, MAX_FAILED_LOGINS, LOCK_MINUTES]
      );
      throw invalid;
    }

    if (user.failed_attempts > 0 || user.locked_until) {
      await db.query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1', [user.id]);
    }
    startSession(req, res, user.id);
    res.json({ user: publicUser(user), today: L.todayStr() });
  })
);

router.post('/logout', (req, res) => {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });
  res.json({ ok: true });
});

// Used by the front-end on page load: answers 200 with user:null for visitors, so the browser console stays clean.
router.get(
  '/session',
  asyncHandler(async (req, res) => {
    try {
      const user = await loadUser(req);
      res.json({ user: publicUser(user), today: L.todayStr() });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return res.json({ user: null, today: L.todayStr() });
      throw err;
    }
  })
);

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user), today: L.todayStr() });
});

module.exports = { router, requireAuth, jwtSecret };
