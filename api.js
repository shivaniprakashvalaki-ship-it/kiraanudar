(function () {
  'use strict';
  const KUD = window.KUD;

  class ApiErr extends Error {
    constructor(status, message, fields) {
      super(message);
      this.name = 'ApiErr';
      this.status = status;
      this.fields = fields || null;
    }
  }

  async function api(method, url, body) {
    const opts = { method, credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch('/api' + url, opts);
    } catch (_) {
      throw new ApiErr(0, 'Cannot reach the server. Check your internet connection and try again.');
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      data = null;
    }
    if (!res.ok) {
      if (res.status === 401 && KUD.state.user && typeof KUD.onUnauthorized === 'function') KUD.onUnauthorized();
      throw new ApiErr(res.status, (data && data.error) || 'Request failed (' + res.status + '). Please try again.', data && data.fields);
    }
    return data;
  }

  /** Query string builder that skips empty values. */
  function qs(params) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
    const s = p.toString();
    return s ? '?' + s : '';
  }

  KUD.ApiErr = ApiErr;
  KUD.api = api;
  KUD.qs = qs;
  KUD.get = (url, params) => api('GET', url + qs(params));
  KUD.post = (url, body) => api('POST', url, body === undefined ? {} : body);
  KUD.put = (url, body) => api('PUT', url, body);
  KUD.del = (url) => api('DELETE', url);
})();
