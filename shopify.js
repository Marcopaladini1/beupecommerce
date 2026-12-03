
const SHOPIFY_CONFIG = {
  domain: 'vw42wd-nq.myshopify.com',
  apiVersion: '2026-10',
  storefrontToken: '2b36713b9900c5573a1161c9badfdc11'
};

async function shopifyRequest(query, variables = {}) {

  const response = await fetch(
    `https://${SHOPIFY_CONFIG.domain}/api/${SHOPIFY_CONFIG.apiVersion}/graphql.json`,
    {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Storefront-Access-Token':
          SHOPIFY_CONFIG.storefrontToken
      },

      body: JSON.stringify({
        query,
        variables
      })
    }
  );

  const result = await response.json();

  if (!response.ok || result.errors?.length) {
    throw new Error(
      JSON.stringify(result.errors || result)
    );
  }

  return result.data;
}

async function testShopifyConnection() {

  try {

    const data = await shopifyRequest(`
      query {
        shop {
          name
        }

        products(first: 10) {
          nodes {
            id
            title
            handle

            variants(first: 20) {
              nodes {
                id
                title
                sku
                availableForSale

                price {
                  amount
                  currencyCode
                }
              }
            }
          }
        }
      }
    `);

    console.log('Shopify conectada com sucesso!');
    console.log('Nome da loja:', data.shop.name);
    console.log('Produtos:', data.products.nodes);

    return data;

  } catch (error) {

    console.error('Erro na conexão com a Shopify:', error);

  }

}

async function listarVariantes() {
  const data = await testShopifyConnection();
  if (!data) return;

  console.table(
    data.products.nodes
      .filter(product =>
        ['Pack de 6', 'Kit Degustação'].includes(product.title)
      )
      .flatMap(product =>
        product.variants.nodes.map(variant => ({
          Produto: product.title,
          Sabor: variant.title,
          SKU: variant.sku,
          Preco: variant.price.amount,
          Disponivel: variant.availableForSale
        }))
      )
  );
}


// CATÁLOGO OFICIAL DA BE.UP

const BEUP_SKUS = {
  'Laranja': 'BEUP-LAR-06',
  'Uva': 'BEUP-UVA-06',
  'Morango': 'BEUP-MOR-06',
  'Abacaxi': 'BEUP-ABA-06',
  'Degustacao': 'BEUP-DEG'
};

async function loadBeupCatalog() {

  const data = await shopifyRequest(`
    query CatalogoBeup @inContext(country: BR) {
      products(first: 50) {
        nodes {
          title

          variants(first: 20) {
            nodes {
              id
              title
              sku
              availableForSale

              price {
                amount
                currencyCode
              }
            }
          }
        }
      }
    }
  `);

  const variants = data.products.nodes.flatMap(
    product => product.variants.nodes
  );

  const catalog = {};

  for (const [name, sku] of Object.entries(BEUP_SKUS)) {

    const matches = variants.filter(
      variant => variant.sku === sku
    );

    if (matches.length !== 1) {
      throw new Error('Verifique o SKU: ' + sku);
    }

    const variant = matches[0];

    const price = Number(variant.price.amount);

    if (
      variant.price.currencyCode !== 'BRL' ||
      !Number.isFinite(price) ||
      price < 0
    ) {
      throw new Error('Preço inválido: ' + sku);
    }

    catalog[name] = {
      id: variant.id,
      sku: variant.sku,
      name: name,
      price: Math.round(price * 100),
      available: variant.availableForSale
    };

  }

  return catalog;

}




// ==========================================
// CARRINHO SHOPIFY — BACKEND BE.UP
// ==========================================

// Remove o armazenamento utilizado
// na versão anterior de testes.

try {

  sessionStorage.removeItem(
    'beup-shopify-cart-test'
  );

} catch {
  // O novo carrinho não depende
  // do sessionStorage.
}


// Comunicação com o backend da BE.UP.

async function beupCartRequest(
  action,
  payload = {}
) {

  const execute = async () => {

    const response = await fetch(
      '/api/cart',
      {

        method: 'POST',

        credentials: 'same-origin',

        cache: 'no-store',

        headers: {
          'Content-Type': 'application/json'
        },

        body: JSON.stringify({
          ...payload,
          action
        })

      }
    );

    const result = await response.json();

    if (!response.ok) {

      const error = new Error(
        result.error ||
        'Não foi possível atualizar o carrinho.'
      );

      error.name = 'BeupCartError';

      throw error;

    }

    return result;

  };

  // Serializa operações entre abas quando
  // o navegador oferece suporte a Web Locks.

  if (navigator.locks?.request) {

    return navigator.locks.request(
      'beup-cart',
      execute
    );

  }

  return execute();

}


// ==========================================
// CONSULTAR CARRINHO
// ==========================================

async function readShopifyCart() {

  const result = await beupCartRequest(
    'read'
  );

  return result.cart;

}


// ==========================================
// ADICIONAR PRODUTOS
// ==========================================

async function addShopifyLines(lines) {

  return beupCartRequest(
    'add',
    { lines }
  );

}


// ==========================================
// REMOVER PRODUTOS
// ==========================================

async function removeShopifyLines(lineIds) {

  return beupCartRequest(
    'remove',
    { lineIds }
  );

}


// ==========================================
// CHECKOUT INTEGRADO À CONTA DO CLIENTE
// ==========================================

async function getShopifyCheckoutUrl() {

  const result = await beupCartRequest(
    'checkout'
  );

  if (!result.checkoutUrl) {

    throw new Error(
      'Checkout indisponível.'
    );

  }

  return result.checkoutUrl;

}

