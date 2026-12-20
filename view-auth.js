(function () {
  'use strict';
  const KUD = window.KUD;
  const { h, field, input } = KUD;

  /** Renders the login / register screen into `root`. onSuccess() is called after a session starts. */
  KUD.renderAuth = function (root, onSuccess) {
    let mode = 'login';
    const card = h('div', { class: 'auth-card' });
    const page = h(
      'main',
      { class: 'auth-page', id: 'view' },
      h('div', { class: 'auth-brand' }, h('img', { src: '/favicon.svg', alt: '', width: 56, height: 56 }), h('h1', null, 'Kirana Udhaar'), h('p', null, 'Your udhaar notebook, made digital. Track credit, payments and dues in one place.')),
      card
    );

    function adopt(r) {
      KUD.state.user = r.user;
      KUD.state.today = r.today;
      onSuccess();
    }

    function loginForm() {
      const f = h('form', { class: 'form' });
      const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Log in');
      f.append(
        field('Username or email', 'identifier', input({ autocomplete: 'username', required: true, autofocus: true, maxlength: 254 })),
        field('Password', 'password', input({ type: 'password', autocomplete: 'current-password', required: true, maxlength: 200 })),
        KUD.formError(),
        submit
      );
      KUD.onSubmit(f, submit, async (data) => adopt(await KUD.post('/auth/login', data)));
      return f;
    }

    function registerForm() {
      const f = h('form', { class: 'form' });
      const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Create account');
      f.append(
        h('div', { class: 'row-2' }, field('Shopkeeper name', 'shopkeeper_name', input({ autocomplete: 'name', required: true, maxlength: 80, autofocus: true })), field('Shop name', 'shop_name', input({ autocomplete: 'organization', required: true, maxlength: 80, placeholder: 'Ramesh General Store' }))),
        h('div', { class: 'row-2' }, field('Mobile number', 'mobile', input({ type: 'tel', inputmode: 'tel', autocomplete: 'tel', required: true, maxlength: 20 })), field('Email address', 'email', input({ type: 'email', autocomplete: 'email', required: true, maxlength: 254 }))),
        field('Username', 'username', input({ autocomplete: 'username', required: true, maxlength: 30 }), '3-30 characters: letters, digits, dot or underscore.'),
        h('div', { class: 'row-2' }, field('Password', 'password', input({ type: 'password', autocomplete: 'new-password', required: true, maxlength: 72 }), 'At least 8 characters, with a letter and a digit.'), field('Confirm password', 'confirm_password', input({ type: 'password', autocomplete: 'new-password', required: true, maxlength: 72 }))),
        KUD.formError(),
        submit
      );
      KUD.onSubmit(f, submit, async (data) => adopt(await KUD.post('/auth/register', data)));
      return f;
    }

    function draw() {
      const isLogin = mode === 'login';
      KUD.mount(
        card,
        h('h2', null, isLogin ? 'Welcome back' : 'Register your shop'),
        isLogin ? loginForm() : registerForm(),
        h(
          'p',
          { class: 'auth-switch' },
          isLogin ? 'New here? ' : 'Already registered? ',
          h('button', { type: 'button', class: 'link-btn', onClick: () => { mode = isLogin ? 'register' : 'login'; draw(); } }, isLogin ? 'Create an account' : 'Log in')
        )
      );
    }

    draw();
    KUD.mount(root, page);
  };
})();
