
(async () => {

  const $ = selector =>
    document.querySelector(selector);

  const title = $('#account-title');
  const status = $('#account-status');
  const profile = $('#account-profile');
  const email = $('#account-email');
  const login = $('#account-login');
  const logout = $('#account-logout');

  const params = new URLSearchParams(
    window.location.search
  );

  if (params.get('login') === 'erro') {

    title.textContent =
      'Não foi possível entrar.';

    status.textContent =
      'Tente realizar o login novamente.';

    login.hidden = false;

    history.replaceState(
      null,
      '',
      window.location.pathname
    );

    return;
  }

  try {

    const response = await fetch(
      '/api/auth/session',
      {
        credentials: 'same-origin',
        cache: 'no-store'
      }
    );

    if (response.status === 401) {

      title.textContent =
        'Bem-vindo à BE.UP!';

      status.textContent =
        'Entre na sua conta para continuar.';

      login.hidden = false;

      return;
    }

    if (!response.ok) {
      throw new Error('Conta indisponível.');
    }

    const result = await response.json();

    if (!result.authenticated) {

      title.textContent =
        'Bem-vindo à BE.UP!';

      status.textContent =
        'Entre na sua conta para continuar.';

      login.hidden = false;

      return;
    }

    const customer = result.customer;

    const name = [
      customer.firstName,
      customer.lastName
    ].filter(Boolean).join(' ');

    title.textContent = name
      ? 'Olá, ' + name + '!'
      : 'Bem-vindo à BE.UP!';

    status.textContent =
      'Que bom ter você por aqui. Sua conta BE.UP está conectada.';

    email.textContent =
      customer.email || 'E-mail não informado';

    profile.hidden = false;
    logout.hidden = false;

  } catch (error) {

    title.textContent =
      'Conta temporariamente indisponível.';

    status.textContent =
      'Atualize a página para tentar novamente.';

    logout.hidden = false;

    console.error(
      'Não foi possível consultar a conta.'
    );
  }

})();
