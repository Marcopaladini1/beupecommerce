
import {
  randomBytes,
  createHash
} from 'node:crypto';

import { isIP } from 'node:net';

import {
  EncryptJWT,
  jwtDecrypt,
  jwtVerify,
  createRemoteJWKSet
} from 'jose';

const FLOW = '__Host-beup-oauth';
const SESSION = '__Host-beup-session';
const ID_TOKEN = '__Host-beup-identity';

const CART = '__Host-beup-cart';
const CART_AGE = 60 * 60 * 24 * 7;
const SESSION_AGE = 60 * 60 * 24 * 7;
const SESSION_RECORD = 'beup-server-session-v1';
const REFRESH_LOCK_MS = 45000;
const REFRESH_WAIT_MS = 10000;
const REFRESH_MARGIN = 60;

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
    { cache: 'no-store', signal: AbortSignal.timeout(5000) }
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
// SESSÕES NO REDIS — BE.UP
// ==========================================

function redisConfig() {
  const url = process.env.BEUP_REDIS_KV_REST_API_URL;
  const token = process.env.BEUP_REDIS_KV_REST_API_TOKEN;

  if (!url || !token) {
    throw new Error('Redis não configurado.');
  }

  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || endpoint.username ||
      endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('Endpoint Redis inválido.');
  }
  return { url: endpoint.toString(), token };
}

async function redisCommand(...command) {
  const { url, token } = redisConfig();
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(command)
  });
  if (!response.ok) throw new Error('Redis indisponível.');
  const result = await response.json();
  if (result.error || !Object.hasOwn(result, 'result')) {
    throw new Error('Operação Redis não confirmada.');
  }
  return result.result;
}

function sessionKey(sid) {
  const namespace = createHash('sha256')
    .update(config().origin).digest('hex').slice(0, 24);
  return `beup:${namespace}:session:{${sid}}`;
}

async function sessionId(req) {
  const pointer = await readSession(req, SESSION);
  return typeof pointer?.sid === 'string' && /^[a-f0-9]{64}$/.test(pointer.sid)
    ? pointer.sid : null;
}

async function decodeRecord(raw) {
  if (raw === null) return null;
  if (typeof raw !== 'string') throw new Error('Sessão Redis inválida.');
  try {
    const { payload } = await jwtDecrypt(raw, config().key, {
      audience: SESSION_RECORD,
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      requiredClaims: ['exp', 'aud']
    });
    const data = payload.data;
    if (!data || typeof data.token !== 'string' || !data.token ||
        !Number.isSafeInteger(data.expiresAt) ||
        !Number.isSafeInteger(data.deadline) || data.deadline <= now()) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function tokenLifetime(tokens) {
  const seconds = Math.floor(Number(tokens.expires_in));
  if (!Number.isSafeInteger(seconds) || seconds <= 0 ||
      typeof tokens.access_token !== 'string' || !tokens.access_token) {
    throw new Error('Resposta OAuth inválida.');
  }
  return seconds;
}

async function createServerSession(tokens) {
  const lifetime = tokenLifetime(tokens);
  const refreshToken = typeof tokens.refresh_token === 'string' && tokens.refresh_token
    ? tokens.refresh_token : null;
  // Sem refresh token, não prometemos sete dias de autenticação.
  const age = refreshToken ? SESSION_AGE : Math.min(3600, lifetime);
  const sid = randomBytes(32).toString('hex');
  const issued = now();
  const record = {
    token: tokens.access_token,
    refreshToken,
    identityToken: tokens.id_token,
    expiresAt: issued + lifetime,
    deadline: issued + age
  };
  const pointer = await seal(SESSION, { sid }, age);
  const encrypted = await seal(SESSION_RECORD, record, age);
  const result = await redisCommand('SET', sessionKey(sid), encrypted, 'EX', age, 'NX');
  if (result !== 'OK') throw new Error('Sessão não criada.');
  return { sid, pointer, age };
}

// Alterações condicionais: o refresh não pode sobrescrever outra renovação
// nem recriar uma sessão que tenha sido apagada pelo logout.
const ACQUIRE_REFRESH = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if redis.call('SET', KEYS[2], ARGV[2], 'NX', 'PX', ARGV[3]) then return 1 end
  return 0
`;
const UPDATE_REFRESH = `
  if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
  if redis.call('GET', KEYS[1]) ~= ARGV[2] then return 0 end
  redis.call('SET', KEYS[1], ARGV[3], 'KEEPTTL')
  return 1
`;
const RELEASE_REFRESH = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;
const DELETE_IF_CURRENT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;
const READ_AND_DELETE = `
  local value = redis.call('GET', KEYS[1])
  redis.call('DEL', KEYS[1])
  return value
`;

async function refreshAccessToken(record) {
  const c = config();
  const discovery = await discover();
  const credentials = Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64');
  const response = await fetch(discovery.token_endpoint, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${credentials}`,
      'User-Agent': 'BEUP-Customer-Account'
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: c.clientId,
      refresh_token: record.refreshToken
    })
  });
  const tokens = await response.json();
  if (!response.ok) {
    if (response.status === 400 && tokens.error === 'invalid_grant') return null;
    throw new Error('Renovação OAuth indisponível.');
  }
  const lifetime = tokenLifetime(tokens);
  // Mantém o ID token originalmente validado para o logout. Não usamos
  // um novo ID token não validado como identidade do cliente.
  return {
    ...record,
    token: tokens.access_token,
    refreshToken: typeof tokens.refresh_token === 'string' && tokens.refresh_token
      ? tokens.refresh_token : record.refreshToken,
    expiresAt: now() + lifetime
  };
}

async function authenticatedSession(req) {
  const sid = await sessionId(req);
  if (!sid) return null;
  const key = sessionKey(sid);
  const lock = `${key}:refresh`;
  const waitUntil = Date.now() + REFRESH_WAIT_MS;

  while (true) {
    const raw = await redisCommand('GET', key);
    const record = await decodeRecord(raw);
    if (!record) return null;
    const result = { ...record, sid, raw };
    if (record.expiresAt > now() + REFRESH_MARGIN ||
        (!record.refreshToken && record.expiresAt > now())) return result;
    if (!record.refreshToken) {
      await redisCommand('EVAL', DELETE_IF_CURRENT, 1, key, raw);
      return null;
    }
    const lockToken = randomBytes(32).toString('hex');
    const acquired = await redisCommand('EVAL', ACQUIRE_REFRESH, 2,
      key, lock, raw, lockToken, REFRESH_LOCK_MS);
    if (acquired === 1) {
      try {
        let updated;
        try {
          updated = await refreshAccessToken(record);
        } catch (error) {
          // Falha temporária não encerra uma sessão cujo token ainda funciona.
          if (record.expiresAt > now() && record.deadline > now() &&
              await redisCommand('GET', key) === raw) return result;
          throw error;
        }
        if (!updated) {
          await redisCommand('EVAL', DELETE_IF_CURRENT, 1, key, raw);
          return null;
        }
        const remaining = updated.deadline - now();
        if (remaining <= 0) return null;
        const encrypted = await seal(SESSION_RECORD, updated, remaining);
        const saved = await redisCommand('EVAL', UPDATE_REFRESH, 2,
          key, lock, lockToken, raw, encrypted);
        if (saved === 1) return { ...updated, sid, raw: encrypted };
        // Logout ou outra alteração venceu a corrida: releia o estado.
      } finally {
        try {
          await redisCommand('EVAL', RELEASE_REFRESH, 1, lock, lockToken);
        } catch {
          // O lock expira sozinho; não expomos dados sensíveis no log.
          console.error('BEUP AUTH: lock de renovação não liberado.');
        }
      }
    } else {
      if (Date.now() >= waitUntil) {
        throw new Error('Renovação em andamento. Tente novamente.');
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (Date.now() >= waitUntil) {
      throw new Error('Renovação não confirmada. Tente novamente.');
    }
  }
}

async function rejectSession(res, authenticated) {
  const deleted = await redisCommand('EVAL', DELETE_IF_CURRENT, 1,
    sessionKey(authenticated.sid), authenticated.raw);
  // Não limpar um cookie se outra requisição já tiver renovado a sessão.
  if (deleted === 1) {
    res.setHeader('Set-Cookie', [clearCookie(SESSION), clearCookie(ID_TOKEN)]);
  }
  return json(res, 401, { authenticated: false });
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

    const existing = await authenticatedSession(req);

    if (existing?.token) {
      return redirect(
        res,
        c.origin + '/minha-conta.html'
      );
    }

    redisConfig();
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

console.log(
  'BEUP AUTH: Refresh token disponivel:',
  Boolean(tokens.refresh_token)
);

console.log(
  'BEUP AUTH: Validade do access token:',
  Number(tokens.expires_in)
);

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

    const previousSid = await sessionId(req);
    // Uma nova autenticação substitui a sessão anterior deste navegador.
    if (previousSid) await redisCommand('DEL', sessionKey(previousSid));
    const created = await createServerSession(tokens);

    res.setHeader('Set-Cookie', [
      clearCookie(FLOW),
      cookie(SESSION, created.pointer, created.age),
      clearCookie(ID_TOKEN)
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
    const authenticated = await authenticatedSession(req);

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

      return await rejectSession(res, authenticated);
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

    const sid = await sessionId(req);
    let identity = null;
    if (sid) {
      const raw = await redisCommand('EVAL', READ_AND_DELETE, 1, sessionKey(sid));
      const record = await decodeRecord(raw);
      identity = record?.identityToken ? { token: record.identityToken } : null;
    } else {
      // Compatibilidade de logout para cookies anteriores à migração.
      identity = await readSession(req, ID_TOKEN);
    }

    res.setHeader('Set-Cookie', [
      clearCookie(FLOW),
      clearCookie(SESSION),
      clearCookie(ID_TOKEN),
      clearCookie(CART)
    ]);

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

    const authenticated = await authenticatedSession(req);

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
    authenticated,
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

      return await rejectSession(res, authenticated);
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
  authenticated,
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
      Authorization: authenticated.token
    },

    body: JSON.stringify({
      query,
      variables
    })

  });

  if (response.status === 401) {

    return await rejectSession(res, authenticated);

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


// ==========================================
// BE.UP — CARRINHO PROTEGIDO
// ==========================================

async function storefrontServerRequest(
  req,
  query,
  variables = {}
) {

  const c = config();

  const privateToken =
  process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN?.trim();

console.log(
  'BEUP CART: Token privado configurado:',
  Boolean(privateToken)
);

  if (!privateToken?.trim()) {

  const knownErrors = [
  'Token Storefront não configurado.',
  'Storefront API indisponível.',
  'Consulta Storefront inválida.',
  'Carrinho não atualizado.',
  'Carrinho indisponível.',
  'Produto inválido.',
  'Seleção inválida.',
  'Cookie excede o tamanho permitido.',
  'Variáveis de ambiente inválidas.'
];

console.error(
  'BEUP CART: Falha:',
  knownErrors.includes(error.message)
    ? error.message
    : error.name
);

  throw new Error('Token Storefront não configurado.');

}

  const ip = String(
    req.headers['x-vercel-forwarded-for'] ||
    req.headers['x-forwarded-for'] ||
    ''
  ).split(',')[0].trim();

  const requestHeaders = {
    'Content-Type': 'application/json',
    'Shopify-Storefront-Private-Token': privateToken
  };

  if (isIP(ip)) {
    requestHeaders['Shopify-Storefront-Buyer-IP'] = ip;
  }

  const response = await fetch(
    `https://${c.domain}/api/2026-10/graphql.json`,
    {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      headers: requestHeaders,
      body: JSON.stringify({
        query,
        variables
      })
    }
  );

  if (!response.ok) {

  console.error(
    'BEUP CART: Shopify HTTP',
    response.status
  );

  throw new Error('Storefront API indisponível.');

}

const result = await response.json();

if (result.errors?.length || !result.data) {

  console.error(
    'BEUP CART: Erro GraphQL',
    result.errors?.map(error => ({
      code: error.extensions?.code || 'SEM_CODIGO'
    }))
  );

  throw new Error('Consulta Storefront inválida.');

}

  return result.data;

}


// Armazena o identificador exclusivamente
// em um cookie criptografado.

async function storeCartCookie(
  res,
  id,
  owner = null
) {

  const encrypted = await seal(
    CART,
    { id, owner },
    CART_AGE
  );

  res.setHeader(
    'Set-Cookie',
    cookie(CART, encrypted, CART_AGE)
  );

}


// Consulta todos os produtos do carrinho.

async function readServerCart(req, id) {

  if (!id) return null;

  let after = null;
  let cart = null;

  const lines = [];

  do {

    const data = await storefrontServerRequest(
      req,
      `
        query ReadBeupCart(
          $id: ID!,
          $after: String
        ) {

          cart(id: $id) {

            cost {
              subtotalAmount {
                amount
                currencyCode
              }
            }

            lines(first: 250, after: $after) {

              nodes {

                id
                quantity

                attributes {
                  key
                  value
                }

                merchandise {
                  ... on ProductVariant {
                    id
                    sku
                    title
                  }
                }

                cost {
                  totalAmount {
                    amount
                    currencyCode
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
      `,
      { id, after }
    );

    if (!data.cart) return null;

    cart = data.cart;

    lines.push(...cart.lines.nodes);

    after = cart.lines.pageInfo.hasNextPage
      ? cart.lines.pageInfo.endCursor
      : null;

  } while (after);

  cart.lines.nodes = lines;

  return cart;

}


// Valida os produtos recebidos do frontend.

function validateCartLines(lines) {

  if (
    !Array.isArray(lines) ||
    lines.length === 0 ||
    lines.length > 250
  ) {

    throw new Error('Seleção inválida.');

  }

  return lines.map(line => {

    if (
      typeof line?.merchandiseId !== 'string' ||
      !/^gid:\/\/shopify\/ProductVariant\/\d+$/
        .test(line.merchandiseId) ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity <= 0 ||
      line.quantity > 2147483647
    ) {

      throw new Error('Produto inválido.');

    }

    const attributes =
      Array.isArray(line.attributes)
        ? line.attributes
        : [];

    return {

      merchandiseId: line.merchandiseId,
      quantity: line.quantity,

      attributes: attributes
        .filter(attribute =>
          ['_beup_group', '_beup_name']
            .includes(attribute?.key) &&
          typeof attribute.value === 'string'
        )
        .slice(0, 2)
        .map(attribute => ({
          key: attribute.key,
          value: attribute.value.slice(0, 150)
        }))

    };

  });

}


// ==========================================
// ENDPOINT DO CARRINHO
// ==========================================

export async function cartHandler(req, res) {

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

    if (
      !['read', 'add', 'remove', 'checkout']
        .includes(body?.action)
    ) {

      return json(res, 400, {
        error: 'Operação inválida.'
      });

    }

    const customerSession = await authenticatedSession(req);

    // Identificação interna da sessão.
    // O token nunca é devolvido ao frontend.

    const currentOwner = customerSession?.token
      ? createHash('sha256')
          .update(customerSession.sid)
          .digest('hex')
      : 'guest';

    let savedCart = await readSession(req, CART);

    // Impede reutilizar um carrinho vinculado
    // ao checkout de outra sessão.

    if (
      savedCart?.owner &&
      savedCart.owner !== currentOwner
    ) {

      savedCart = null;

      res.setHeader(
        'Set-Cookie',
        clearCookie(CART)
      );

      if (body.action !== 'read') {

        return json(res, 409, {
          error: 'A sessão mudou. Atualize a página.'
        });

      }

    }

    const cartId = savedCart?.id || null;

    // CONSULTAR

    if (body.action === 'read') {

      const cart = await readServerCart(
        req,
        cartId
      );

      if (!cart) {

        res.setHeader(
          'Set-Cookie',
          clearCookie(CART)
        );

      }

      return json(res, 200, { cart });

    }

    // ADICIONAR PRODUTOS

    if (body.action === 'add') {

      const lines = validateCartLines(
        body.lines
      );

      let result;

      if (!cartId) {

        const data = await storefrontServerRequest(
          req,
          `
            mutation CreateBeupCart(
              $input: CartInput!
            ) {
              cartCreate(input: $input) {

                cart { id }

                userErrors { message }
                warnings { message }

              }
            }
          `,
          {
            input: {

              buyerIdentity: {
                countryCode: 'BR'
              },

              lines

            }
          }
        );

        result = data.cartCreate;

      } else {

        const data = await storefrontServerRequest(
          req,
          `
            mutation AddBeupLines(
              $id: ID!,
              $lines: [CartLineInput!]!
            ) {

              cartLinesAdd(
                cartId: $id,
                lines: $lines
              ) {

                cart { id }

                userErrors { message }
                warnings { message }

              }

            }
          `,
          { id: cartId, lines }
        );

        result = data.cartLinesAdd;

      }

      if (!result?.cart?.id) {

  console.error(
    'BEUP CART: Shopify não confirmou a criação ou adição.'
  );

  throw new Error('Carrinho não atualizado.');

}

      await storeCartCookie(
        res,
        result.cart.id,
        savedCart?.owner || null
      );

      const cart = await readServerCart(
        req,
        result.cart.id
      );

      if (!cart) {
        throw new Error('Carrinho indisponível.');
      }

      return json(res, 200, {

        cart,

        adjusted: Boolean(
          result.userErrors?.length ||
          result.warnings?.length
        )

      });

    }

    // REMOVER PRODUTOS

    if (body.action === 'remove') {

      const lineIds = body.lineIds;

      if (
        !cartId ||
        !Array.isArray(lineIds) ||
        !lineIds.length ||
        lineIds.length > 250 ||
        lineIds.some(id =>
          typeof id !== 'string' ||
          !id.startsWith('gid://shopify/CartLine/') ||
          id.length > 1000
        )
      ) {

        return json(res, 400, {
          error: 'Itens inválidos.'
        });

      }

      const currentCart = await readServerCart(
        req,
        cartId
      );

      const allowedIds = new Set(
        currentCart?.lines.nodes.map(line => line.id)
        || []
      );

      if (lineIds.some(id => !allowedIds.has(id))) {

        return json(res, 400, {
          error: 'Item não encontrado no carrinho.'
        });

      }

      const data = await storefrontServerRequest(
        req,
        `
          mutation RemoveBeupLines(
            $id: ID!,
            $lines: [ID!]!
          ) {

            cartLinesRemove(
              cartId: $id,
              lineIds: $lines
            ) {

              cart { id }

              userErrors { message }
              warnings { message }

            }

          }
        `,
        {
          id: cartId,
          lines: lineIds
        }
      );

      const result = data.cartLinesRemove;

      if (!result?.cart?.id) {
        throw new Error('Remoção não confirmada.');
      }

      await storeCartCookie(
        res,
        result.cart.id,
        savedCart?.owner || null
      );

      const cart = await readServerCart(
        req,
        result.cart.id
      );

      if (!cart) {
        throw new Error('Carrinho indisponível.');
      }

      return json(res, 200, {

        cart,

        adjusted: Boolean(
          result.userErrors?.length ||
          result.warnings?.length
        )

      });

    }

    // CHECKOUT

    if (!cartId) {

      return json(res, 400, {
        error: 'Seu carrinho está vazio.'
      });

    }

    let checkoutCartId = cartId;

    // Protege o carrinho antes de vincular
    // qualquer identidade pessoal.

    await storeCartCookie(
      res,
      cartId,
      currentOwner
    );

    if (customerSession?.token) {

      // Cliente autenticado: vincula sua conta
      // diretamente pelo backend.

      const data = await storefrontServerRequest(
        req,
        `
          mutation IdentifyBeupBuyer(
            $id: ID!,
            $identity: CartBuyerIdentityInput!
          ) {

            cartBuyerIdentityUpdate(
              cartId: $id,
              buyerIdentity: $identity
            ) {

              cart {

                id

                buyerIdentity {
                  customer {
                    id
                  }
                }

              }

              userErrors { message }
              warnings { message }

            }

          }
        `,
        {
          id: cartId,

          identity: {

            countryCode: 'BR',

            customerAccessToken:
              customerSession.token

          }

        }
      );

      const result = data.cartBuyerIdentityUpdate;

      if (
        result?.userErrors?.length ||
        !result?.cart?.id ||
        !result.cart.buyerIdentity?.customer?.id
      ) {

        return json(res, 409, {
          error:
            'Não foi possível vincular sua conta. Entre novamente.'
        });

      }

      checkoutCartId = result.cart.id;

      await storeCartCookie(
        res,
        checkoutCartId,
        currentOwner
      );

    }

    // Consulta o link somente quando o cliente
    // estiver pronto para finalizar a compra.

    const data = await storefrontServerRequest(
      req,
      `
        query BeupCheckout($id: ID!) {

          cart(id: $id) {
            checkoutUrl
            totalQuantity
          }

        }
      `,
      { id: checkoutCartId }
    );

    if (
      !data.cart?.checkoutUrl ||
      !data.cart.totalQuantity
    ) {

      return json(res, 400, {
        error: 'Checkout indisponível ou carrinho vazio.'
      });

    }

    const checkoutUrl = new URL(
      data.cart.checkoutUrl
    );

    if (checkoutUrl.protocol !== 'https:') {
      throw new Error('Checkout inválido.');
    }

    return json(res, 200, {
      checkoutUrl: checkoutUrl.toString()
    });

  } catch (error) {

    console.error(
      'BEUP: operação do carrinho não confirmada.'
    );

    return json(res, 502, {
      error: 'Não foi possível atualizar o carrinho.'
    });

  }

}
