'use strict';
// Usage: npm run db:init   (creates / upgrades the tables; safe to run repeatedly)
try {
  require('dotenv').config({ quiet: true });
} catch (_) {
  /* dotenv is optional */
}
const { ensureReady, closePool, friendlyDbError } = require('./db');

ensureReady()
  .then(() => {
    console.log('Database is ready.');
    return closePool();
  })
  .catch(async (err) => {
    const friendly = friendlyDbError(err);
    console.error('Database setup failed:', friendly ? friendly.message : err.message);
    await closePool().catch(() => {});
    process.exit(1);
  });
