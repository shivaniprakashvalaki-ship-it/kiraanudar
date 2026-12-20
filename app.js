(function () {
  'use strict';
  const KUD = window.KUD;
  const { h } = KUD;

  const ROUTES = [
    [/^#\/dashboard$/, 'dashboard', 'dashboard'],
    [/^#\/customers$/, 'customers', 'customers'],
    [/^#\/customers\/(\d{1,15})$/, 'customerDetail', 'customers'],
    [/^#\/customers\/(\d{1,15})\/statement$/, 'statement', 'customers'],
    [/^#\/dues$/, 'dues', 'dues'],
    [/^#\/reports$/, 'reports', 'reports']
  ];
  const NAV = [['dashboard', 'Dashboard', '#/dashboard'], ['customers', 'Customers', '#/customers'], ['dues', 'Dues', '#/dues'], ['reports', 'Reports', '#/reports']];

  const root = document.getElementById('root');
  let navSeq = 0;
  let shell = null; // { main, links }

  function buildShell() {
    const main = h('main', { id: 'view', class: 'main', tabindex: '-1' });
    const links = new Map();
    const nav = h('nav', { class: 'nav no-print', 'aria-label': 'Main' }, NAV.map(([key, label, href]) => {
      const a = h('a', { href, class: 'nav-link' }, label);
      links.set(key, a);
      return a;
    }));
    const header = h(
      'header',
      { class: 'topbar no-print' },
      h('a', { class: 'brand', href: '#/dashboard' }, h('img', { src: '/favicon.svg', alt: '', width: 28, height: 28 }), h('span', null, 'Kirana Udhaar')),
      h('div', { class: 'who' }, h('span', { class: 'shop' }, KUD.state.user.shop_name), h('button', { class: 'btn btn-small', onClick: logout }, 'Log out'))
    );
    KUD.mount(root, header, nav, main);
    shell = { main, links };
  }

  async function logout() {
    try {
      await KUD.post('/auth/logout');
    } catch (_) {
      /* cookie is cleared server-side on success; on failure the session simply expires */
    }
    KUD.state.user = null;
    shell = null;
    location.hash = '';
    render();
  }

  KUD.onUnauthorized = function () {
    KUD.state.user = null;
    shell = null;
    KUD.toast('Your session has expired. Please log in again.', 'error');
    render();
  };

  function errorPanel(err, retry) {
    const setup = err && err.status === 503;
    return h(
      'section',
      { class: 'panel error-panel', role: 'alert' },
      h('h2', null, setup ? 'The server is not ready' : 'Something went wrong'),
      h('p', null, err && err.message ? err.message : 'Unexpected error.'),
      setup ? h('p', { class: 'muted' }, 'If you are the developer: open ', h('a', { href: '/api/health', target: '_blank', rel: 'noopener' }, '/api/health'), ' to see which setting is missing.') : null,
      h('button', { class: 'btn btn-primary', onClick: retry }, 'Try again')
    );
  }

  async function render() {
    const mine = ++navSeq;
    if (!KUD.state.user) {
      document.title = 'Log in \u00B7 Kirana Udhaar';
      KUD.renderAuth(root, () => {
        if (ROUTES.some((r) => r[0].test(location.hash))) render();
        else location.hash = '#/dashboard'; // the hashchange listener renders
      });
      return;
    }
    if (!shell || !root.contains(shell.main)) buildShell();

    let hash = location.hash;
    if (!hash || hash === '#' || hash === '#/') {
      location.replace('#/dashboard');
      return; // hashchange fires and calls render() again
    }
    const match = ROUTES.map((r) => ({ r, m: hash.match(r[0]) })).find((x) => x.m);
    const main = shell.main;
    if (!match) {
      shell.links.forEach((a) => a.removeAttribute('aria-current'));
      document.title = 'Not found \u00B7 Kirana Udhaar';
      KUD.mount(main, h('section', { class: 'panel empty-state' }, h('h1', null, 'Page not found'), h('p', null, 'That page does not exist.'), h('a', { class: 'btn btn-primary', href: '#/dashboard' }, 'Go to dashboard')));
      return;
    }

    shell.links.forEach((a, key) => (key === match.r[2] ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    const ctx = {
      stale: () => mine !== navSeq,
      title: (t) => { document.title = t + ' \u00B7 Kirana Udhaar'; },
      reload: () => {
        const y = window.scrollY;
        return render().then(() => window.scrollTo(0, y));
      }
    };
    main.setAttribute('aria-busy', 'true');
    if (!main.firstChild) KUD.mount(main, h('p', { class: 'muted loading' }, 'Loading\u2026'));
    try {
      await KUD.views[match.r[1]](main, match.m.slice(1), ctx);
    } catch (err) {
      if (mine !== navSeq) return;
      if (err instanceof KUD.ApiErr && err.status === 401) return; // onUnauthorized already switched screens
      if (err instanceof KUD.ApiErr && err.status === 404) {
        KUD.mount(main, h('section', { class: 'panel empty-state' }, h('h1', null, 'Not found'), h('p', null, err.message), h('a', { class: 'btn btn-primary', href: '#/customers' }, 'Back to customers')));
      } else {
        console.error(err);
        KUD.mount(main, errorPanel(err, () => render()));
      }
    } finally {
      if (mine === navSeq) main.removeAttribute('aria-busy');
    }
  }

  // The skip link must not touch the hash (that would be routed as an unknown page).
  const skip = document.querySelector('.skip-link');
  if (skip) {
    skip.addEventListener('click', (e) => {
      e.preventDefault();
      const target = document.getElementById('view');
      if (target) target.focus();
    });
  }

  window.addEventListener('hashchange', () => {
    if (shell) KUD.clear(shell.main); // avoid showing the previous page while the next one loads
    render().then(() => {
      if (shell) {
        window.scrollTo(0, 0);
        shell.main.focus({ preventScroll: true });
      }
    });
  });

  async function boot() {
    try {
      const r = await KUD.api('GET', '/auth/session');
      KUD.state.user = r.user; // null when logged out
      KUD.state.today = r.today;
    } catch (err) {
      KUD.mount(root, h('main', { class: 'auth-page', id: 'view' }, errorPanel(err, () => { KUD.mount(root); boot(); })));
      return;
    }
    render();
  }

  boot();
})();
