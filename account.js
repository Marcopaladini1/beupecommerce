
(() => {

  const $ = selector =>
    document.querySelector(selector);

  const $$ = selector =>
    [...document.querySelectorAll(selector)];

  const title = $('#account-title');
  const status = $('#account-status');
  const dashboard = $('#account-dashboard');
  const login = $('#account-login');

  let customer = null;
  let orders = [];
  let addresses = [];

  let ordersCursor = null;
  let addressesCursor = null;

  let hasMoreOrders = false;
  let hasMoreAddresses = false;

  let ordersLoading = false;
  let addressesLoading = false;

  let ordersLoaded = false;
  let addressesLoaded = false;

  let defaultAddressId = null;
  let sessionEnded = false;

  // ==========================================
  // COMUNICAÇÃO COM O BACKEND
  // ==========================================

  function showLoggedOut(
    message = 'Entre na sua conta para continuar.'
  ) {

    sessionEnded = true;
    customer = null;

    orders = [];
    addresses = [];

    dashboard.hidden = true;

    $('#orders-list').replaceChildren();
    $('#deliveries-list').replaceChildren();
    $('#addresses-list').replaceChildren();
    $('#latest-order').replaceChildren();

    $('#account-name').textContent = '';
    $('#account-email').textContent = '';

    $('#profile-first-name').value = '';
    $('#profile-last-name').value = '';
    $('#profile-email').value = '';

    title.textContent = 'Bem-vindo à BE.UP!';
    status.textContent = message;

    login.hidden = false;

  }

  async function accountRequest(
    path,
    options = {}
  ) {

    const response = await fetch(path, {
      ...options,
      credentials: 'same-origin',
      cache: 'no-store'
    });

    if (response.status === 401) {

      showLoggedOut(
        'Entre novamente para acessar sua conta.'
      );

      throw new Error('Sessão não autenticada.');

    }

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result.error ||
        'Não foi possível concluir a operação.'
      );
    }

    if (sessionEnded) {
      throw new Error('Sessão encerrada.');
    }

    return result;

  }

  // ==========================================
  // NAVEGAÇÃO ENTRE SEÇÕES
  // ==========================================

  function showView(view) {

    if (sessionEnded || !customer) return;

    const panel = $$('[data-panel]').find(
      item => item.dataset.panel === view
    );

    if (!panel) return;

    $$('[data-panel]').forEach(item => {

      item.hidden =
        item.dataset.panel !== view;

    });

    $$('[data-view]').forEach(button => {

      button.setAttribute(
        'aria-pressed',
        String(button.dataset.view === view)
      );

    });

    if (
      ['orders', 'deliveries', 'overview'].includes(view) &&
      !ordersLoaded
    ) {
      loadOrders();
    }

    if (view === 'addresses' && !addressesLoaded) {
      loadAddresses();
    }

  }

  $$('[data-view], [data-go]').forEach(button => {

    button.addEventListener('click', () => {

      showView(
        button.dataset.view ||
        button.dataset.go
      );

      if (button.dataset.go) {
        panelScroll();
      }

    });

  });

  function panelScroll() {

    if (window.matchMedia('(max-width: 768px)').matches) {

      $('.account-content').scrollIntoView({
        behavior: 'smooth',
        block: 'start'
      });

    }

  }

  // ==========================================
  // PERFIL DO CLIENTE
  // ==========================================

  function renderProfile() {

    const name = [
      customer.firstName,
      customer.lastName
    ].filter(Boolean).join(' ');

    title.textContent = customer.firstName
      ? 'Olá, ' + customer.firstName + '!'
      : 'Bem-vindo à BE.UP!';

    status.textContent =
      'Seu ritmo. Seus sabores. Sua conta.';

    $('#account-name').textContent =
      name || 'Cliente BE.UP';

    $('#account-email').textContent =
      customer.email || 'E-mail não informado';

    $('#account-avatar').textContent =
      Array.from(
        customer.firstName || 'B'
      )[0].toUpperCase();

    $('#profile-first-name').value =
      customer.firstName || '';

    $('#profile-last-name').value =
      customer.lastName || '';

    $('#profile-email').value =
      customer.email || '';

  }

  $('#profile-form').addEventListener(
    'submit',
    async event => {

      event.preventDefault();

      if (!customer || sessionEnded) return;

      const button = $('#profile-save');
      const message = $('#profile-message');

      button.disabled = true;
      button.textContent = 'Salvando...';

      message.textContent = '';

      try {

        const result = await accountRequest(
          '/api/auth/details',
          {
            method: 'POST',

            headers: {
              'Content-Type': 'application/json'
            },

            body: JSON.stringify({
              action: 'updateProfile',

              firstName:
                $('#profile-first-name').value,

              lastName:
                $('#profile-last-name').value
            })

          }
        );

        customer = {
          ...customer,
          ...result.customer
        };

        renderProfile();

        message.textContent =
          'Seus dados foram atualizados com sucesso!';

      } catch (error) {

        if (!sessionEnded) {
          message.textContent = error.message;
        }

      } finally {

        button.disabled = false;

        button.textContent =
          'Salvar alterações →';

      }

    }
  );

  // ==========================================
  // FORMATAÇÃO DOS DADOS
  // ==========================================

  function money(value) {

    if (!value) return 'Valor indisponível';

    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: value.currencyCode
    }).format(Number(value.amount));

  }

  function date(value) {

    const parsed = new Date(value);

    if (Number.isNaN(parsed.getTime())) {
      return 'Data indisponível';
    }

    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'long',
      timeZone: 'America/Sao_Paulo'
    }).format(parsed);

  }

  function element(tag, className, text) {

    const node = document.createElement(tag);

    if (className) {
      node.className = className;
    }

    if (text !== undefined) {
      node.textContent = text;
    }

    return node;

  }

  function financialStatus(order) {

    const labels = {
      PAID: 'Pagamento aprovado',
      PENDING: 'Pagamento pendente',
      AUTHORIZED: 'Pagamento autorizado',
      PARTIALLY_PAID: 'Parcialmente pago',
      PARTIALLY_REFUNDED: 'Reembolso parcial',
      REFUNDED: 'Reembolsado',
      VOIDED: 'Pagamento anulado',
      EXPIRED: 'Pagamento expirado'
    };

    return labels[order.financialStatus] ||
      'Pagamento: status indisponível';

  }

  function fulfillmentStatus(order) {

    if (order.cancelledAt) {
      return 'Pedido cancelado';
    }

    const labels = {
      UNFULFILLED: 'Aguardando preparação',
      IN_PROGRESS: 'Em preparação',
      OPEN: 'Em processamento',
      PENDING_FULFILLMENT: 'Aguardando envio',
      ON_HOLD: 'Em espera',
      SCHEDULED: 'Envio programado',
      PARTIALLY_FULFILLED: 'Processamento parcial',
      FULFILLED: 'Processamento concluído',
      RESTOCKED: 'Itens devolvidos ao estoque'
    };

    return labels[order.fulfillmentStatus] ||
      'Consulte o status do pedido';

  }

  // ==========================================
  // CARDS DOS PEDIDOS
  // ==========================================

  function createOrderCard(
    order,
    mode = 'orders',
    compact = false
  ) {

    const card = element(
      'article',
      compact
        ? 'order-card'
        : 'account-card order-card'
    );

    const heading = element(
      'div',
      'order-heading'
    );

    const headingInfo = element('div');

    headingInfo.append(

      element(
        'h3',
        '',
        'Pedido ' + order.name
      ),

      element(
        'span',
        'order-date',
        date(order.processedAt)
      )

    );

    heading.append(
      headingInfo,
      element(
        'strong',
        'order-total',
        money(order.totalPrice)
      )
    );

    card.append(heading);

    const badges = element(
      'div',
      'order-status-row'
    );

    badges.append(

      element(
        'span',
        'order-status',
        financialStatus(order)
      ),

      element(
        'span',
        'order-status',
        fulfillmentStatus(order)
      )

    );

    card.append(badges);

    if (mode !== 'deliveries') {

      const items = order.lineItems?.nodes || [];

      items.forEach(item => {

        card.append(

          element(
            'p',
            'order-description',
            item.quantity + ' × ' + item.name
          )

        );

      });

      if (order.lineItems?.pageInfo?.hasNextPage) {

        card.append(
          element(
            'p',
            'order-description',
            'Veja todos os itens nos detalhes do pedido.'
          )
        );

      }

    }

    // O link é fornecido pela própria Shopify.

    if (order.statusPageUrl) {

      try {

        const url = new URL(order.statusPageUrl);

        if (url.protocol === 'https:') {

          const link = element(
            'a',
            'order-link',

            mode === 'deliveries'
              ? 'Acompanhar pedido ↗'
              : 'Ver detalhes do pedido ↗'
          );

          link.href = url.toString();
          link.target = '_blank';
          link.rel = 'noopener noreferrer';

          card.append(link);

        }

      } catch {
        // Não exibe links inválidos.
      }

    }

    return card;

  }

  function renderOrders() {

    const list = $('#orders-list');
    const deliveries = $('#deliveries-list');
    const latest = $('#latest-order');

    list.replaceChildren();
    deliveries.replaceChildren();
    latest.replaceChildren();

    if (!orders.length) {

      const message =
        'Você ainda não possui pedidos na BE.UP.';

      [list, deliveries, latest].forEach(node => {

        node.append(
          element('p', 'account-empty', message)
        );

      });

      return;

    }

    latest.append(
      createOrderCard(orders[0], 'orders', true)
    );

    orders.forEach(order => {

      list.append(
        createOrderCard(order, 'orders')
      );

      deliveries.append(
        createOrderCard(order, 'deliveries')
      );

    });

  }

  async function loadOrders() {

    if (ordersLoading || sessionEnded) return;

    ordersLoading = true;

    const controls = [
      $('#orders-more'),
      $('#deliveries-more')
    ];

    const messages = [
      $('#orders-status'),
      $('#deliveries-status')
    ];

    controls.forEach(button => {
      button.disabled = true;
    });

    messages.forEach(node => {
      node.textContent = 'Consultando pedidos...';
    });

    try {

      const params = new URLSearchParams({
        section: 'orders'
      });

      if (ordersCursor) {
        params.set('after', ordersCursor);
      }

      const result = await accountRequest(
        '/api/auth/details?' + params.toString()
      );

      const connection =
        result.customer.orders;

      const known = new Set(
        orders.map(order => order.id)
      );

      orders.push(
        ...connection.nodes.filter(
          order => !known.has(order.id)
        )
      );

      ordersCursor =
        connection.pageInfo.endCursor;

      hasMoreOrders =
        connection.pageInfo.hasNextPage;

      ordersLoaded = true;

      renderOrders();

      messages.forEach(node => {
        node.textContent = '';
      });

      controls.forEach(button => {
        button.hidden = !hasMoreOrders;
      });

    } catch (error) {

      if (!sessionEnded) {

        messages.forEach(node => {
          node.textContent =
            'Não foi possível consultar os pedidos.';
        });

        if (!ordersLoaded) {

          $('#latest-order').textContent =
            'Não foi possível consultar seu último pedido.';

        }

        controls.forEach(button => {

          button.hidden = false;
          button.textContent = 'Tentar novamente';

        });

      }

    } finally {

      ordersLoading = false;

      controls.forEach(button => {
        button.disabled = false;

        if (ordersLoaded) {
          button.textContent =
            'Carregar mais pedidos';
        }
      });

    }

  }

  $('#orders-more').addEventListener(
    'click',
    loadOrders
  );

  $('#deliveries-more').addEventListener(
    'click',
    loadOrders
  );

  // ==========================================
  // ENDEREÇOS
  // ==========================================

  function renderAddresses() {

    const list = $('#addresses-list');

    list.replaceChildren();

    if (!addresses.length) {

      list.append(
        element(
          'p',
          'account-empty',
          'Você ainda não possui endereços cadastrados.'
        )
      );

      return;

    }

    addresses.forEach((address, index) => {

      const card = element(
        'article',
        'account-card address-card'
      );

      card.append(
        element(
          'strong',
          '',

          address.id === defaultAddressId
            ? 'Endereço principal'
            : 'Endereço ' + (index + 1)
        )
      );

      (address.formatted || []).forEach(line => {

        card.append(
          element('p', '', line)
        );

      });

      list.append(card);

    });

  }

  async function loadAddresses() {

    if (addressesLoading || sessionEnded) return;

    addressesLoading = true;

    const button = $('#addresses-more');
    const message = $('#addresses-status');

    button.disabled = true;
    message.textContent = 'Consultando endereços...';

    try {

      const params = new URLSearchParams({
        section: 'addresses'
      });

      if (addressesCursor) {
        params.set('after', addressesCursor);
      }

      const result = await accountRequest(
        '/api/auth/details?' + params.toString()
      );

      const connection =
        result.customer.addresses;

      defaultAddressId =
        result.customer.defaultAddress?.id || null;

      const known = new Set(
        addresses.map(address => address.id)
      );

      addresses.push(
        ...connection.nodes.filter(
          address => !known.has(address.id)
        )
      );

      addressesCursor =
        connection.pageInfo.endCursor;

      hasMoreAddresses =
        connection.pageInfo.hasNextPage;

      addressesLoaded = true;

      renderAddresses();

      message.textContent = '';

      button.hidden = !hasMoreAddresses;

      button.textContent =
        'Carregar mais endereços';

    } catch (error) {

      if (!sessionEnded) {

        message.textContent =
          'Não foi possível consultar seus endereços.';

        button.hidden = false;

        button.textContent =
          'Tentar novamente';

      }

    } finally {

      addressesLoading = false;
      button.disabled = false;

    }

  }

  $('#addresses-more').addEventListener(
    'click',
    loadAddresses
  );

  // ==========================================
  // INICIALIZAÇÃO
  // ==========================================

  async function initializeAccount() {

    const params = new URLSearchParams(
      window.location.search
    );

    if (params.get('login') === 'erro') {

      showLoggedOut(
        'Não foi possível entrar. Tente novamente.'
      );

      history.replaceState(
        null,
        '',
        window.location.pathname
      );

      return;

    }

    try {

      const result = await accountRequest(
        '/api/auth/session'
      );

      if (!result.authenticated || !result.customer) {

        showLoggedOut();

        return;

      }

      customer = result.customer;

      renderProfile();

      dashboard.hidden = false;
      login.hidden = true;

      showView('overview');

    } catch (error) {

      if (!sessionEnded) {

        title.textContent =
          'Conta temporariamente indisponível.';

        status.textContent =
          'Atualize a página para tentar novamente.';

      }

    }

  }

  // Evita restaurar dados antigos pelo botão Voltar.

  window.addEventListener('pagehide', event => {

    if (event.persisted) {
      dashboard.hidden = true;
    }

  });

  window.addEventListener('pageshow', event => {

    if (event.persisted) {
      window.location.reload();
    }

  });

  initializeAccount();

})();
