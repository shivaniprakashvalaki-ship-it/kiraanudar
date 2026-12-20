'use strict';

/** One CSV cell. Guards against spreadsheet formula injection (=, +, -, @ at the start of text). */
function cell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** UTF-8 with BOM so Excel shows the rupee sign and regional-language names correctly. */
function toCsv(headers, rows) {
  const lines = [headers, ...rows].map((r) => r.map(cell).join(','));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

function sendCsv(res, filename, headers, rows) {
  const safe = String(filename).replace(/[^A-Za-z0-9._-]/g, '_');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${safe}"`);
  res.send(toCsv(headers, rows));
}

module.exports = { toCsv, sendCsv };
