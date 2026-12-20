'use strict';

/** An error whose message is safe to show to the user. */
class ApiError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fields = fields || undefined;
  }
}

/** Forwards rejected promises to Express error handling (works on Express 4 and 5). */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/** Parses a positive integer id from a URL parameter. */
function parseId(value, label) {
  const s = String(value);
  if (!/^\d{1,15}$/.test(s) || Number(s) < 1) {
    throw new ApiError(400, `Invalid ${label || 'id'}.`);
  }
  return Number(s);
}

module.exports = { ApiError, asyncHandler, parseId };
