
(() => {

  const $ = selector =>
    document.querySelector(selector);

  const $$ = selector =>
    [...document.querySelectorAll(selector)];

  const title = $('#account-title');
  const status = $('#account-status');
  const dashboard = $('#account-dashboard');
  const login = $('#account-login');

  const onboarding = $('#account-onboarding');
  const accountIntro = $('.account-intro');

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

function setAccountHeader(authenticated) {

  $('#account-avatar').hidden = !authenticated;

  $('#account-brand').hidden = authenticated;

  $('#account-logout').hidden = !authenticated;

}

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
onboarding.hidden = true;
accountIntro.hidden = false;

$('#onboarding-form').reset();
$('#address-form').reset();

const addressDialog = $('#address-dialog');

if (addressDialog.open) {
  addressDialog.close();
}

    $('#orders-list').replaceChildren();
    $('#deliveries-list').replaceChildren();
    $('#addresses-list').replaceChildren();
    $('#latest-order').replaceChildren();

    $('#account-avatar').textContent = 'B';

setAccountHeader(false);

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

    $('#account-back').hidden = view === 'overview';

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

  $$('[data-go]').forEach(button => {

  button.addEventListener('click', () => {

    if (sessionEnded || !customer) return;

    showView(button.dataset.go);

    const panel = $$('[data-panel]').find(
      item => item.dataset.panel === button.dataset.go
    );

    if (!panel || panel.hidden) return;

    const heading = panel.querySelector('h2');

    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }

    panelScroll();

  });

});

function panelScroll() {

  const content = $('.account-content');
  const bounds = content.getBoundingClientRect();

  if (
    window.matchMedia('(max-width: 768px)').matches ||
    bounds.top < 0 ||
    bounds.top >= window.innerHeight
  ) {

    content.scrollIntoView({
      behavior: window.matchMedia(
        '(prefers-reduced-motion: reduce)'
      ).matches
        ? 'auto'
        : 'smooth',
      block: 'start'
    });

  }

}


// ==========================================
// CONCLUSÃO DO PRIMEIRO CADASTRO
// ==========================================

function needsOnboarding() {

  return (
    !customer?.firstName?.trim() ||
    !customer?.lastName?.trim()
  );

}

function showOnboarding() {

  setAccountHeader(false);

  dashboard.hidden = true;
  accountIntro.hidden = true;
  onboarding.hidden = false;

  $('#onboarding-first-name').value =
    customer.firstName || '';

  $('#onboarding-last-name').value =
    customer.lastName || '';

  $('#onboarding-email').value =
    customer.email || '';

  $('#onboarding-message').textContent = '';

  $('#onboarding-first-name').focus();

}

function showAccountDashboard() {

  onboarding.hidden = true;
  accountIntro.hidden = false;

  renderProfile();

  setAccountHeader(true);

  dashboard.hidden = false;
  login.hidden = true;

  showView('overview');

}

$('#onboarding-form').addEventListener(
  'submit',
  async event => {

    event.preventDefault();

    if (!customer || sessionEnded) return;

    const button = $('#onboarding-save');
    const message = $('#onboarding-message');

    const firstName =
      $('#onboarding-first-name').value.trim();

    const lastName =
      $('#onboarding-last-name').value.trim();

    if (!firstName || !lastName) {

      message.textContent =
        'Preencha seu nome e sobrenome.';

      return;

    }

    button.disabled = true;

    button.textContent =
      'Concluindo cadastro...';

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
            firstName,
            lastName
          })

        }
      );

      customer = {
        ...customer,
        ...result.customer
      };

      if (needsOnboarding()) {
        throw new Error(
          'Não foi possível concluir seu cadastro.'
        );
      }

      $('#onboarding-form').reset();

      showAccountDashboard();

      window.scrollTo({
        top: 0,
        behavior: 'auto'
      });

    } catch (error) {

      if (!sessionEnded) {

        message.textContent =
          error.message ||
          'Não foi possível salvar seu cadastro.';

      }

    } finally {

      button.disabled = false;

      button.textContent =
        'Concluir meu cadastro →';

    }

  }
);


  // ==========================================
  // PERFIL DO CLIENTE
  // ==========================================

  function renderProfile() {

  title.textContent = customer.firstName
    ? 'Olá, ' + customer.firstName + '!'
    : 'Bem-vindo à BE.UP!';

  status.textContent =
    'Seu ritmo. Seus sabores. Sua conta.';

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
    ? 'Acompanhar pedido'
    : 'Ver detalhes do pedido'
);

const arrow = document.createElementNS(
  'http://www.w3.org/2000/svg',
  'svg'
);

arrow.setAttribute('viewBox', '0 0 24 24');
arrow.setAttribute('aria-hidden', 'true');
arrow.setAttribute('focusable', 'false');

const arrowPath = document.createElementNS(
  'http://www.w3.org/2000/svg',
  'path'
);

arrowPath.setAttribute(
  'd',
  'M7 17L17 7M7 7h10v10'
);

arrow.append(arrowPath);
link.append(arrow);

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

    const isDefault =
      address.id === defaultAddressId;

    const card = element(
      'article',
      'account-card address-card'
    );

    const top = element(
      'div',
      'address-card-top'
    );

    top.append(
      element(
        'strong',
        '',
        isDefault
          ? 'Endereço principal'
          : 'Endereço ' + (index + 1)
      )
    );

    if (isDefault) {

      top.append(
        element(
          'span',
          'order-status',
          'Principal'
        )
      );

    }

    card.append(top);

    (address.formatted || []).forEach(line => {

      card.append(
        element('p', '', line)
      );

    });

    if (address.phoneNumber) {

      card.append(
        element('p', '', address.phoneNumber)
      );

    }

    const actions = element(
      'div',
      'address-card-actions'
    );

    // Editar endereço brasileiro.

    if (address.territoryCode === 'BR') {

      const edit = element(
        'button',
        '',
        'Editar'
      );

      edit.type = 'button';

      edit.addEventListener(
        'click',
        () => openAddressForm(address)
      );

      actions.append(edit);

    }

    // Endereços não principais podem ser
    // definidos como principais ou excluídos.

    if (!isDefault) {

      const makeDefault = element(
        'button',
        '',
        'Definir como principal'
      );

      makeDefault.type = 'button';

      makeDefault.addEventListener(
        'click',
        () => {

          saveAddressChange({
            action: 'setDefaultAddress',
            addressId: address.id
          });

        }
      );

      const remove = element(
        'button',
        'address-delete',
        'Excluir'
      );

      remove.type = 'button';

      remove.addEventListener(
        'click',
        () => {

          if (addressSaving || addressesLoading) return;

          const confirmed = window.confirm(
            'Deseja realmente excluir este endereço?'
          );

          if (!confirmed) return;

          saveAddressChange({
            action: 'deleteAddress',
            addressId: address.id
          });

        }
      );

      actions.append(makeDefault, remove);

    }

    if (actions.childElementCount) {
      card.append(actions);
    }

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
  () => {

    if (!addressSaving) {
      loadAddresses();
    }

  }
);


// ==========================================
// CADASTRAR E EDITAR ENDEREÇOS
// ==========================================

const addressDialog = $('#address-dialog');
const addressForm = $('#address-form');

let editingAddressId = null;
let addressSaving = false;

function openAddressForm(address = null) {

  if (
    sessionEnded ||
    !customer ||
    addressSaving ||
    addressesLoading
  ) return;

  addressForm.reset();

  editingAddressId = address?.id || null;

  $('#address-form-title').textContent =
    editingAddressId
      ? 'Editar endereço'
      : 'Novo endereço';

  $('#address-message').textContent = '';

  const fields = addressForm.elements;

  fields.firstName.value =
    address?.firstName ?? customer.firstName ?? '';

  fields.lastName.value =
    address?.lastName ?? customer.lastName ?? '';

  fields.zip.value =
    address?.zip || '';

  fields.zoneCode.value =
    address?.zoneCode || '';

  fields.city.value =
    address?.city || '';

  fields.address1.value =
    address?.address1 || '';

  fields.address2.value =
    address?.address2 || '';

  fields.phoneNumber.value =
    address?.phoneNumber || '';

  const isDefault = Boolean(
    editingAddressId &&
    editingAddressId === defaultAddressId
  );

  fields.defaultAddress.checked =
    isDefault || !addresses.length;

  fields.defaultAddress.disabled =
    isDefault;

  addressDialog.showModal();

}

function closeAddressForm() {

  if (addressSaving) return;

  addressDialog.close();

  addressForm.reset();

  editingAddressId = null;

}

$('#address-add').addEventListener(
  'click',
  () => openAddressForm()
);

$('#address-close').addEventListener(
  'click',
  closeAddressForm
);

$('#address-cancel').addEventListener(
  'click',
  closeAddressForm
);

addressDialog.addEventListener(
  'cancel',
  event => {

    event.preventDefault();

    closeAddressForm();

  }
);


// Formatação automática do CEP.

addressForm.elements.zip.addEventListener(
  'input',
  event => {

    let value = event.target.value
      .replace(/\D/g, '')
      .slice(0, 8);

    if (value.length > 5) {

      value =
        value.slice(0, 5) +
        '-' +
        value.slice(5);

    }

    event.target.value = value;

  }
);


// Enviar formulário para o backend.

addressForm.addEventListener(
  'submit',
  async event => {

    event.preventDefault();

    if (addressSaving || sessionEnded) return;

    const fields = addressForm.elements;

    const payload = {

      action: editingAddressId
        ? 'updateAddress'
        : 'createAddress',

      address: {

        firstName: fields.firstName.value,
        lastName: fields.lastName.value,
        zip: fields.zip.value,
        zoneCode: fields.zoneCode.value,
        city: fields.city.value,
        address1: fields.address1.value,
        address2: fields.address2.value,
        phoneNumber: fields.phoneNumber.value

      },

      defaultAddress:
        fields.defaultAddress.checked

    };

    if (editingAddressId) {
      payload.addressId = editingAddressId;
    }

    await saveAddressChange(payload);

  }
);


// Controla todas as ações durante uma alteração.

function setAddressBusy(busy) {

  const buttons = $$(
    '#address-add, ' +
    '#address-save, ' +
    '#address-cancel, ' +
    '#address-close, ' +
    '#addresses-more, ' +
    '.address-card-actions button'
  );

  buttons.forEach(button => {
    button.disabled = busy;
  });

  $('#address-save').textContent =
    busy
      ? 'Salvando...'
      : 'Salvar endereço →';

}


// Executa a alteração e consulta novamente
// os dados oficiais da Shopify.

async function saveAddressChange(payload) {

  if (
    addressSaving ||
    addressesLoading ||
    sessionEnded
  ) return;

  addressSaving = true;

  setAddressBusy(true);

  const insideDialog = addressDialog.open;

  const message = insideDialog
    ? $('#address-message')
    : $('#addresses-status');

  message.textContent = 'Processando alteração...';

  try {

    const result = await accountRequest(
      '/api/auth/details',
      {

        method: 'POST',

        headers: {
          'Content-Type': 'application/json'
        },

        body: JSON.stringify(payload)

      }
    );

    if (!result.success) {

      throw new Error(
        'Não foi possível confirmar a alteração.'
      );

    }

    if (addressDialog.open) {
      addressDialog.close();
    }

    addressForm.reset();

    editingAddressId = null;

    addresses = [];
    addressesCursor = null;
    hasMoreAddresses = false;
    addressesLoaded = false;
    defaultAddressId = null;

    $('#addresses-list').replaceChildren();

    await loadAddresses();

    if (sessionEnded) return;

    const successMessages = {

      createAddress:
        'Endereço cadastrado com sucesso!',

      updateAddress:
        'Endereço atualizado com sucesso!',

      deleteAddress:
        'Endereço excluído com sucesso!',

      setDefaultAddress:
        'Endereço principal atualizado!'

    };

    $('#addresses-status').textContent =
      addressesLoaded

        ? successMessages[payload.action]

        : 'Alteração salva. Não foi possível atualizar a lista. Tente carregar novamente.';

  } catch (error) {

    if (!sessionEnded) {

      message.textContent =
        error.message ||
        'Não foi possível confirmar a operação. Confira seus endereços antes de tentar novamente.';

    }

  } finally {

    addressSaving = false;

    setAddressBusy(false);

  }

}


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

if (needsOnboarding()) {

  showOnboarding();

} else {

  showAccountDashboard();

}

    } catch (error) {

  console.error(
    '[BE.UP] Erro ao inicializar a conta:',
    error
  );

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
    onboarding.hidden = true;

    if (addressDialog.open) {
      addressDialog.close();
    }

  }

});

  window.addEventListener('pageshow', event => {

    if (event.persisted) {
      window.location.reload();
    }

  });

  initializeAccount();

})();
