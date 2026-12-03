
import { randomBytes } from 'node:crypto';

import {
  EncryptJWT,
  jwtDecrypt,
  jwtVerify,
  createRemoteJWKSet
} from 'jose';

const FLOW = '__Host-beup-oauth';
const SESSION = '__Host-beup-session';
const ID_TOKEN = '__Host-beup-identity';

const now = () => Math.floor(Date.now() / 1000);

function config() {
  const clientId = process.env.SHOPIFY_CUSTOMER_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CUSTOMER_CLIENT_SECRET;
  const domain = process.env.SHOPIFY_STORE_DOMAIN;
  const site = process.env.SITE_URL;
  const secret = process.env.SESSION_SECRET;

  if (
    !clientId ||
    !clientSecret ||
    !domain ||
    !site ||
    !secret ||
    !/^[a-f0-9]{64}$/i.test(secret)
  ) {
    throw new Error('Variáveis de ambiente inválidas.');
  }

  const origin = new URL(site).origin;

  if (!origin.startsWith('https://')) {
    throw new Error('SITE_URL precisa utilizar HTTPS.');
  }

  if (!/^[a-z0-9-]+\.myshopify\.com$/i.test(domain)) {
    throw new Error('Domínio Shopify inválido.');
  }

  return {
    clientId,
    clientSecret,
    domain,
    origin,
    callback: origin + '/api/auth/callback',
    logout: origin + '/',
    key: Buffer.from(secret, 'hex')
  };
}

async function discover() {
  const { domain } = config();

  const response = await fetch(
    `https://${domain}/.well-known/openid-configuration`,
    { cache: 'no-store' }
  );

  if (!response.ok) {
    throw new Error('Falha na descoberta OAuth.');
  }

  return response.json();
}

function headers(res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function redirect(res, location) {
  res.statusCode = 303;
  res.setHeader('Location', location);
  res.end();
}

function json(res, status, data) {
  res.statusCode = status;
  res.setHeader(
    'Content-Type',
    'application/json; charset=utf-8'
  );
  res.end(JSON.stringify(data));
}

function cookie(name, value, age) {
  if (value.length > 3800) {
    throw new Error('Cookie excede o tamanho permitido.');
  }

  return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
}

function clearCookie(name) {
  return cookie(name, '', 0);
}

function readCookie(req, name) {
  const cookies = (req.headers.cookie || '').split(';');

  const match = cookies
    .map(value => value.trim())
    .find(value => value.startsWith(name + '='));

  return match
    ? match.slice(name.length + 1)
    : null;
}

async function seal(name, data, age) {
  return new EncryptJWT({ data })
    .setProtectedHeader({
      alg: 'dir',
      enc: 'A256GCM'
    })
    .setAudience(name)
    .setIssuedAt()
    .setExpirationTime(now() + age)
    .encrypt(config().key);
}

async function readSession(req, name) {
  const value = readCookie(req, name);

  if (!value) return null;

  try {
    const { payload } = await jwtDecrypt(
      value,
      config().key,
      {
        audience: name,
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM'],
        requiredClaims: ['exp', 'aud']
      }
    );

    return payload.data;

  } catch {
    return null;
  }
}

// ==========================================
// LOGIN
// ==========================================

export async function login(req, res) {
  headers(res);

  if (req.method !== 'GET') {
    return json(res, 405, {
      error: 'Método não permitido.'
    });
  }

  try {
    const c = config();

    const existing = await readSession(req, SESSION);

    if (existing?.token) {
      return redirect(
        res,
        c.origin + '/minha-conta.html'
      );
    }

    const discovery = await discover();

    const state = randomBytes(32).toString('hex');
    const nonce = randomBytes(32).toString('hex');

    const flow = await seal(
      FLOW,
      { state, nonce },
      600
    );

    const url = new URL(
      discovery.authorization_endpoint
    );

    url.searchParams.set(
      'client_id',
      c.clientId
    );

    url.searchParams.set(
      'scope',
      'openid email customer-account-api:full'
    );

    url.searchParams.set(
      'response_type',
      'code'
    );

    url.searchParams.set(
      'redirect_uri',
      c.callback
    );

    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('locale', 'pt-BR');
    url.searchParams.set('region_country', 'BR');

    res.setHeader(
      'Set-Cookie',
      cookie(FLOW, flow, 600)
    );

    return redirect(res, url.toString());

  } catch (error) {

    console.error('BEUP: falha ao iniciar login.');

    return json(res, 500, {
      error: 'Não foi possível iniciar o login.'
    });
  }
}

// ==========================================
// CALLBACK DA SHOPIFY
// ==========================================

export async function callback(req, res) {
  headers(res);

  if (req.method !== 'GET') {
    return json(res, 405, {
      error: 'Método não permitido.'
    });
  }

  try {
    const c = config();

    const url = new URL(req.url, c.origin);

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');

    const flow = await readSession(req, FLOW);

    // Impede reutilização normal da sessão OAuth.
    res.setHeader(
      'Set-Cookie',
      clearCookie(FLOW)
    );

    if (
      !code ||
      !state ||
      !flow ||
      state !== flow.state
    ) {
      throw new Error('Autorização inválida.');
    }

    const discovery = await discover();

    const credentials = Buffer.from(
      `${c.clientId}:${c.clientSecret}`
    ).toString('base64');

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: c.clientId,
      redirect_uri: c.callback,
      code
    });

    const response = await fetch(
      discovery.token_endpoint,
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type':
            'application/x-www-form-urlencoded',

          Authorization:
            `Basic ${credentials}`,

          'User-Agent': 'BEUP-Customer-Account'
        },
        body
      }
    );

    if (!response.ok) {
      console.error(
        'BEUP: troca de token retornou',
        response.status
      );

      throw new Error('Token indisponível.');
    }

    const tokens = await response.json();

    if (!tokens.access_token || !tokens.id_token) {
      throw new Error('Resposta OAuth incompleta.');
    }

    // Valida assinatura, emissor e destinatário
    // do token de identidade.

    const jwks = createRemoteJWKSet(
      new URL(discovery.jwks_uri)
    );

    const { payload } = await jwtVerify(
      tokens.id_token,
      jwks,
      {
        issuer: discovery.issuer,
        audience: c.clientId,
        requiredClaims: [
          'exp',
          'iat',
          'sub',
          'nonce'
        ]
      }
    );

    if (payload.nonce !== flow.nonce) {
      throw new Error('Nonce inválido.');
    }

    if (
      (payload.azp &&
        payload.azp !== c.clientId) ||
      (Array.isArray(payload.aud) &&
        payload.aud.length > 1 &&
        payload.azp !== c.clientId)
    ) {
      throw new Error('Cliente inválido.');
    }

    // Sessão inicial: até uma hora,
    // respeitando a validade do access token.

    const age = Math.min(
      3600,
      Math.floor(Number(tokens.expires_in))
    );

    if (!Number.isFinite(age) || age <= 0) {
      throw new Error('Validade do token inválida.');
    }

    const session = await seal(
      SESSION,
      {
        token: tokens.access_token
      },
      age
    );

    const identity = await seal(
      ID_TOKEN,
      {
        token: tokens.id_token
      },
      age
    );

    res.setHeader('Set-Cookie', [
      clearCookie(FLOW),
      cookie(SESSION, session, age),
      cookie(ID_TOKEN, identity, age)
    ]);

    return redirect(
      res,
      c.origin + '/minha-conta.html'
    );

  } catch (error) {

    console.error(
      'BEUP: callback de autenticação falhou.',
      error.name
    );

    res.setHeader(
      'Set-Cookie',
      clearCookie(FLOW)
    );

    return redirect(
      res,
      '/minha-conta.html?login=erro'
    );
  }
}

// ==========================================
// CONSULTA DO CLIENTE AUTENTICADO
// ==========================================

export async function session(req, res) {
  headers(res);

  if (req.method !== 'GET') {
    return json(res, 405, {
      error: 'Método não permitido.'
    });
  }

  try {
    const authenticated = await readSession(
      req,
      SESSION
    );

    if (!authenticated?.token) {
      return json(res, 401, {
        authenticated: false
      });
    }

    const { domain } = config();

    const discoveryResponse = await fetch(
      `https://${domain}/.well-known/customer-account-api`,
      { cache: 'no-store' }
    );

    if (!discoveryResponse.ok) {
      throw new Error('API indisponível.');
    }

    const discovery = await discoveryResponse.json();

    const response = await fetch(
      discovery.graphql_api,
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authenticated.token
        },
        body: JSON.stringify({
          query: `
            query CustomerProfile {
              customer {
                firstName
                lastName
                emailAddress {
                  emailAddress
                }
              }
            }
          `
        })
      }
    );

    if (response.status === 401) {

      res.setHeader(
        'Set-Cookie',
        clearCookie(SESSION)
      );

      return json(res, 401, {
        authenticated: false
      });
    }

    if (!response.ok) {
      throw new Error('Consulta indisponível.');
    }

    const result = await response.json();

    if (
      result.errors?.length ||
      !result.data?.customer
    ) {
      throw new Error('Perfil indisponível.');
    }

    const customer = result.data.customer;

    return json(res, 200, {
      authenticated: true,
      customer: {
        firstName: customer.firstName,
        lastName: customer.lastName,
        email: customer.emailAddress?.emailAddress
      }
    });

  } catch (error) {

    console.error('BEUP: falha na consulta do perfil.');

    return json(res, 502, {
      error: 'Não foi possível consultar a conta.'
    });
  }
}

// ==========================================
// LOGOUT
// ==========================================

export async function logout(req, res) {
  headers(res);

  if (req.method !== 'POST') {
    return json(res, 405, {
      error: 'Método não permitido.'
    });
  }

  try {
    const c = config();

    if (req.headers.origin !== c.origin) {
      return json(res, 403, {
        error: 'Origem não autorizada.'
      });
    }

    const identity = await readSession(
      req,
      ID_TOKEN
    );

    let destination = c.logout;

    if (identity?.token) {

      const discovery = await discover();

      const url = new URL(
        discovery.end_session_endpoint
      );

      url.searchParams.set(
        'id_token_hint',
        identity.token
      );

      url.searchParams.set(
        'post_logout_redirect_uri',
        c.logout
      );

      destination = url.toString();
    }

    res.setHeader('Set-Cookie', [
      clearCookie(FLOW),
      clearCookie(SESSION),
      clearCookie(ID_TOKEN)
    ]);

    return redirect(res, destination);

  } catch (error) {

    console.error('BEUP: falha no logout.');

    return json(res, 502, {
      error: 'Não foi possível encerrar a sessão. Tente novamente.'
    });
  }
}


// ==========================================
// ÁREA DO CLIENTE — BE.UP
// ==========================================

export async function accountDetails(req, res) {

  headers(res);

  if (!['GET', 'POST'].includes(req.method)) {
    return json(res, 405, {
      error: 'Método não permitido.'
    });
  }

  try {

    const c = config();

    if (
      req.method === 'POST' &&
      req.headers.origin !== c.origin
    ) {
      return json(res, 403, {
        error: 'Origem não autorizada.'
      });
    }

    const authenticated = await readSession(
      req,
      SESSION
    );

    if (!authenticated?.token) {
      return json(res, 401, {
        authenticated: false
      });
    }

    const discoveryResponse = await fetch(
      `https://${c.domain}/.well-known/customer-account-api`,
      { cache: 'no-store' }
    );

    if (!discoveryResponse.ok) {
      throw new Error('API indisponível.');
    }

    const discovery = await discoveryResponse.json();

    let query;
    let variables = {};
    let mutation = null;

    if (req.method === 'GET') {

      const url = new URL(req.url, c.origin);
      const section = url.searchParams.get('section');
      const after = url.searchParams.get('after');

      variables = { after };

      if (section === 'orders') {

        query = `
          query AccountOrders($after: String) {
            customer {
              orders(
                first: 10
                after: $after
                reverse: true
                sortKey: PROCESSED_AT
              ) {
                nodes {
                  id
                  name
                  processedAt
                  cancelledAt
                  financialStatus
                  fulfillmentStatus
                  statusPageUrl

                  totalPrice {
                    amount
                    currencyCode
                  }

                  lineItems(first: 10) {
                    nodes {
                      name
                      quantity
                    }
                    pageInfo {
                      hasNextPage
                    }
                  }
                }

                pageInfo {
                  hasNextPage
                  endCursor
                }
              }
            }
          }
        `;

      } else if (section === 'addresses') {

        query = `
          query AccountAddresses($after: String) {
            customer {
              defaultAddress {
                id
              }

              addresses(first: 10, after: $after) {
                nodes {
  id
  firstName
  lastName
  address1
  address2
  city
  zip
  zoneCode
  territoryCode
  phoneNumber
  formatted(withName: true)
}

                pageInfo {
                  hasNextPage
                  endCursor
                }
              }
            }
          }
        `;

      } else {

        return json(res, 400, {
          error: 'Consulta inválida.'
        });

      }

    } else {

      if (
        !req.headers['content-type']
          ?.startsWith('application/json')
      ) {
        return json(res, 415, {
          error: 'Formato inválido.'
        });
      }

      const body = typeof req.body === 'string'
        ? JSON.parse(req.body)
        : req.body;

      if ([
  'createAddress',
  'updateAddress',
  'deleteAddress',
  'setDefaultAddress'
].includes(body?.action)) {

  return await mutateCustomerAddress(
    res,
    discovery.graphql_api,
    authenticated.token,
    body
  );

}

if (body?.action !== 'updateProfile') {
  return json(res, 400, {
    error: 'Operação inválida.'
  });
}

      if (
        typeof body.firstName !== 'string' ||
        typeof body.lastName !== 'string'
      ) {
        return json(res, 400, {
          error: 'Dados inválidos.'
        });
      }

      const firstName = body.firstName.trim();
      const lastName = body.lastName.trim();

      if (
  !firstName ||
  !lastName ||
  firstName.length > 80 ||
  lastName.length > 80
) {
        return json(res, 400, {
          error: 'Confira o nome informado.'
        });
      }

      mutation = 'customerUpdate';

      query = `
        mutation UpdateProfile(
          $input: CustomerUpdateInput!
        ) {
          customerUpdate(input: $input) {

            customer {
              firstName
              lastName
            }

            userErrors {
              field
              message
            }

          }
        }
      `;

      variables = {
        input: {
          firstName,
          lastName
        }
      };

    }

    const response = await fetch(
      discovery.graphql_api,
      {
        method: 'POST',
        redirect: 'error',

        headers: {
          'Content-Type': 'application/json',
          Authorization: authenticated.token
        },

        body: JSON.stringify({
          query,
          variables
        })
      }
    );

    if (response.status === 401) {

      res.setHeader(
        'Set-Cookie',
        clearCookie(SESSION)
      );

      return json(res, 401, {
        authenticated: false
      });
    }

    if (!response.ok) {
      throw new Error('Consulta indisponível.');
    }

    const result = await response.json();

    if (result.errors?.length || !result.data) {
      throw new Error('Falha na Customer Account API.');
    }

    if (mutation) {

      const update = result.data[mutation];

      if (
        update?.userErrors?.length ||
        !update?.customer
      ) {
        return json(res, 400, {
          error: 'Não foi possível salvar. Confira os dados.'
        });
      }

      return json(res, 200, {
        customer: update.customer
      });

    }

    if (!result.data.customer) {
      throw new Error('Cliente indisponível.');
    }

    return json(res, 200, {
      customer: result.data.customer
    });

  } catch (error) {

    console.error(
      'BEUP: falha na área do cliente.',
      error.name
    );

    return json(res, 502, {
      error: 'Não foi possível consultar ou atualizar os dados.'
    });

  }

}


// ==========================================
// BE.UP — GERENCIAMENTO DE ENDEREÇOS
// ==========================================

async function mutateCustomerAddress(
  res,
  endpoint,
  token,
  body
) {

  const action = body.action;

  const allowedStates = new Set(
    'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'
      .split(' ')
  );

  let query;
  let mutation;
  let variables = {};

  // Operações em endereços existentes.

  if (action !== 'createAddress') {

    if (
      typeof body.addressId !== 'string' ||
      !body.addressId.startsWith(
        'gid://shopify/CustomerAddress/'
      ) ||
      body.addressId.length > 250
    ) {

      return json(res, 400, {
        error: 'Endereço inválido.'
      });

    }

    variables.addressId = body.addressId;

  }

  // Validação dos dados de cadastro e edição.

  if ([
    'createAddress',
    'updateAddress'
  ].includes(action)) {

    const source = body.address;

    if (!source || typeof source !== 'object') {

      return json(res, 400, {
        error: 'Informe os dados do endereço.'
      });

    }

    const limits = {
      firstName: 80,
      lastName: 80,
      address1: 200,
      address2: 200,
      city: 100,
      zip: 9,
      zoneCode: 2,
      phoneNumber: 25
    };

    const address = {};

    for (const [field, limit] of Object.entries(limits)) {

      if (
        typeof source[field] !== 'string' ||
        source[field].length > limit
      ) {

        return json(res, 400, {
          error: 'Confira os campos do endereço.'
        });

      }

      address[field] = source[field].trim();

    }

    address.zip = address.zip.replace(/\D/g, '');

    address.zoneCode =
      address.zoneCode.toUpperCase();

    if (
      !address.firstName ||
      !address.lastName ||
      !address.address1 ||
      !address.address2 ||
      !address.city ||
      !/^\d{8}$/.test(address.zip) ||
      !allowedStates.has(address.zoneCode)
    ) {

      return json(res, 400, {
        error: 'Preencha corretamente os campos obrigatórios.'
      });

    }

    address.zip = address.zip.replace(
      /^(\d{5})(\d{3})$/,
      '$1-$2'
    );

    // Telefone no padrão internacional E.164.

    if (address.phoneNumber) {

      let digits =
        address.phoneNumber.replace(/\D/g, '');

      if ([10, 11].includes(digits.length)) {
        digits = '55' + digits;
      }

      if (!/^55\d{10,11}$/.test(digits)) {

        return json(res, 400, {
          error: 'Informe um telefone válido com DDD.'
        });

      }

      address.phoneNumber = '+' + digits;

    } else {

      address.phoneNumber = null;

    }

    address.territoryCode = 'BR';

    variables.address = address;

    // Nunca envia false ao atualizar o endereço
    // principal, pois a Shopify não permite
    // retirar essa condição sem definir outro.

    if (body.defaultAddress === true) {
      variables.defaultAddress = true;
    }

  }

  // CADASTRAR ENDEREÇO

  if (action === 'createAddress') {

    mutation = 'customerAddressCreate';

    query = `
      mutation CreateAddress(
        $address: CustomerAddressInput!,
        $defaultAddress: Boolean
      ) {
        customerAddressCreate(
          address: $address,
          defaultAddress: $defaultAddress
        ) {
          customerAddress {
            id
          }
          userErrors {
            code
          }
        }
      }
    `;

  }

  // EDITAR ENDEREÇO

  else if (action === 'updateAddress') {

    mutation = 'customerAddressUpdate';

    query = `
      mutation UpdateAddress(
        $addressId: ID!,
        $address: CustomerAddressInput!,
        $defaultAddress: Boolean
      ) {
        customerAddressUpdate(
          addressId: $addressId,
          address: $address,
          defaultAddress: $defaultAddress
        ) {
          customerAddress {
            id
          }
          userErrors {
            code
          }
        }
      }
    `;

  }

  // DEFINIR COMO PRINCIPAL

  else if (action === 'setDefaultAddress') {

    mutation = 'customerAddressUpdate';

    query = `
      mutation SetDefaultAddress(
        $addressId: ID!
      ) {
        customerAddressUpdate(
          addressId: $addressId,
          defaultAddress: true
        ) {
          customerAddress {
            id
          }
          userErrors {
            code
          }
        }
      }
    `;

  }

  // EXCLUIR ENDEREÇO

  else if (action === 'deleteAddress') {

    mutation = 'customerAddressDelete';

    query = `
      mutation DeleteAddress(
        $addressId: ID!
      ) {
        customerAddressDelete(
          addressId: $addressId
        ) {
          deletedAddressId
          userErrors {
            code
          }
        }
      }
    `;

  }

  else {

    return json(res, 400, {
      error: 'Operação inválida.'
    });

  }

  const response = await fetch(endpoint, {

    method: 'POST',

    redirect: 'error',

    headers: {
      'Content-Type': 'application/json',
      Authorization: token
    },

    body: JSON.stringify({
      query,
      variables
    })

  });

  if (response.status === 401) {

    res.setHeader(
      'Set-Cookie',
      clearCookie(SESSION)
    );

    return json(res, 401, {
      authenticated: false
    });

  }

  if (!response.ok) {
    throw new Error('Falha na operação de endereço.');
  }

  const result = await response.json();

  if (result.errors?.length || !result.data) {
    throw new Error('Consulta de endereço inválida.');
  }

  const data = result.data[mutation];

  const errors = data?.userErrors || [];

  if (errors.length) {

    const code = errors[0].code;

    const messages = {

      DELETING_CUSTOMER_DEFAULT_ADDRESS_NOT_ALLOWED:
        'Defina outro endereço como principal antes de excluir este.',

      DEMOTING_CUSTOMER_DEFAULT_ADDRESS_NOT_ALLOWED:
        'Selecione outro endereço principal primeiro.',

      CUSTOMER_ADDRESS_ALREADY_EXISTS:
        'Este endereço já está cadastrado.',

      ADDRESS_ID_DOES_NOT_EXIST:
        'O endereço não foi encontrado. Atualize a página.'

    };

    return json(res, 400, {

      error: messages[code] ||
        'Não foi possível salvar a alteração. Confira os dados.'

    });

  }

  const confirmed = action === 'deleteAddress'
    ? data?.deletedAddressId
    : data?.customerAddress?.id;

  if (!confirmed) {
    throw new Error('Operação não confirmada pela Shopify.');
  }

  return json(res, 200, {
    success: true
  });

}
