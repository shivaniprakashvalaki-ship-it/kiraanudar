'use strict';
/**
 * Kirana Udhaar Management System - server entry point.
 * Runs locally with `npm run dev` and on Vercel as a single Express function.
 */
if (!process.env.VERCEL) {
  try {
    require('dotenv').config({ quiet: true });
  } catch (_) {
    /* dotenv is only a local-development convenience */
  }
}

const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');

const db = require('./db');
const auth = require('./auth');
const { ApiError, asyncHandler } = require('./http');
const dashboardRoutes = require('./routes-dashboard');
const customerRoutes = require('./routes-customers');
const entryRoutes = require('./routes-entries');
const dueRoutes = require('./routes-dues');
const reportRoutes = require('./routes-reports');
const demoRoutes = require('./demo');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Vercel terminates HTTPS; this makes req.secure and the cookie "Secure" flag correct

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(process.env.VERCEL ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

/* ------------------------------------------------------------------ *
 * Static front-end files.
 * Each file is read with a literal path.join(__dirname, 'name') on purpose:
 * Vercel only ships files it can detect statically, and this is how it detects them.
 * If you add a front-end file, add one line here (the test suite checks this list).
 * ------------------------------------------------------------------ */
const STATIC_FILES = {
  'index.html': () => fs.readFileSync(path.join(__dirname, 'index.html')),
  'styles.css': () => fs.readFileSync(path.join(__dirname, 'styles.css')),
  'favicon.svg': () => fs.readFileSync(path.join(__dirname, 'favicon.svg')),
  'app.js': () => fs.readFileSync(path.join(__dirname, 'app.js')),
  'api.js': () => fs.readFileSync(path.join(__dirname, 'api.js')),
  'util.js': () => fs.readFileSync(path.join(__dirname, 'util.js')),
  'forms.js': () => fs.readFileSync(path.join(__dirname, 'forms.js')),
  'charts.js': () => fs.readFileSync(path.join(__dirname, 'charts.js')),
  'view-auth.js': () => fs.readFileSync(path.join(__dirname, 'view-auth.js')),
  'view-dashboard.js': () => fs.readFileSync(path.join(__dirname, 'view-dashboard.js')),
  'view-customers.js': () => fs.readFileSync(path.join(__dirname, 'view-customers.js')),
  'view-customer-detail.js': () => fs.readFileSync(path.join(__dirname, 'view-customer-detail.js')),
  'view-statement.js': () => fs.readFileSync(path.join(__dirname, 'view-statement.js')),
  'view-dues.js': () => fs.readFileSync(path.join(__dirname, 'view-dues.js')),
  'view-reports.js': () => fs.readFileSync(path.join(__dirname, 'view-reports.js')),
};

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const cacheFiles = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
const fileCache = new Map();

for (const name of Object.keys(STATIC_FILES)) {
  const urls = name === 'index.html' ? ['/', '/index.html'] : ['/' + name];
  app.get(urls, (req, res) => {
    let body = cacheFiles ? fileCache.get(name) : null;
    if (!body) {
      try {
        body = STATIC_FILES[name]();
      } catch (err) {
        console.error('[static] cannot read', name, err.message);
        return res.status(500).type('text/plain').send(`Server file missing: ${name}`);
      }
      if (cacheFiles) fileCache.set(name, body);
    }
    res.set('Content-Type', CONTENT_TYPES[path.extname(name)]);
    res.set('Cache-Control', 'no-cache'); // always revalidate (ETag) so a new deploy is picked up immediately
    res.send(body);
  });
}
app.get('/favicon.ico', (req, res) => res.status(204).end());

/* ------------------------------------------------------------------ *
 * API
 * ------------------------------------------------------------------ */
const api = express.Router();

api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

/**
 * CSRF defence for cookie auth: every state-changing request must carry a custom header
 * (a cross-site page cannot add it without a CORS preflight, which we never approve),
 * and if the browser sends an Origin it must be this site.
 */
api.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'XMLHttpRequest') return next(new ApiError(403, 'Blocked: missing request header.'));
  const origin = req.get('origin');
  if (origin) {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch (_) {
      /* malformed Origin -> host stays empty and is rejected below */
    }
    const allowed = [req.get('host'), req.get('x-forwarded-host')].filter(Boolean);
    if (!allowed.includes(host)) return next(new ApiError(403, 'Blocked: cross-site request.'));
  }
  next();
});

api.use(express.json({ limit: '50kb' }));

// Deployment diagnostics: open /api/health after deploying to see exactly what is misconfigured.
api.get('/health', async (req, res) => {
  const out = { ok: true, database: 'ok', jwt_secret: 'ok' };
  try {
    auth.jwtSecret();
  } catch (e) {
    out.ok = false;
    out.jwt_secret = e.message;
  }
  try {
    await db.ensureReady();
  } catch (e) {
    out.ok = false;
    const friendly = db.friendlyDbError(e);
    out.database = friendly ? friendly.message : 'Database error. See the server logs.';
    console.error('[health] database check failed:', e.code || '', e.message);
  }
  res.status(out.ok ? 200 : 503).json(out);
});

api.use(
  asyncHandler(async (req, res, next) => {
    await db.ensureReady(); // creates tables on the very first request
    next();
  })
);

api.use('/auth', auth.router);
api.use(auth.requireAuth);
api.use('/dashboard', dashboardRoutes.router);
api.use('/customers', customerRoutes.router);
api.use('/dues', dueRoutes.router);
api.use('/reports', reportRoutes.router);
api.use('/demo', demoRoutes.router);
api.use('/', entryRoutes.router); // /credits and /payments
api.use((req, res) => res.status(404).json({ error: 'Not found.' }));

app.use('/api', api);

app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof ApiError) return res.status(err.status).json({ error: err.message, fields: err.fields });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON in request.' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
  const friendly = db.friendlyDbError(err);
  if (friendly) {
    console.error('[db]', err.code || '', err.message);
    return res.status(friendly.status).json({ error: friendly.message });
  }
  console.error('[error]', req.method, req.originalUrl, err);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.log(`Kirana Udhaar is running at http://localhost:${port}`));
}

module.exports = app;
module.exports.STATIC_FILES = Object.keys(STATIC_FILES);
