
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


async function testarCarrinho() {
  try {
    const data = await testShopifyConnection();

    if (!data) return;

    const variants = data.products.nodes.flatMap(
      product => product.variants.nodes
    );

    const laranja = variants.find(
      variant => variant.sku === 'BEUP-LAR-06'
    );

    const uva = variants.find(
      variant => variant.sku === 'BEUP-UVA-06'
    );

    if (!laranja?.availableForSale ||
        !uva?.availableForSale) {
      throw new Error('Produtos indisponíveis.');
    }

    const result = await shopifyRequest(`
      mutation CriarCarrinho($input: CartInput!) {
        cartCreate(input: $input) {
          cart {
            totalQuantity

            cost {
              subtotalAmount {
                amount
                currencyCode
              }
              totalAmount {
                amount
                currencyCode
              }
            }

            lines(first: 10) {
              nodes {
                quantity
                merchandise {
                  ... on ProductVariant {
                    title
                    sku
                  }
                }
              }
            }
          }

          userErrors {
            field
            message
          }

          warnings {
            code
            message
          }
        }
      }
    `, {
      input: {
        buyerIdentity: {
          countryCode: 'BR'
        },
        lines: [
          {
            merchandiseId: laranja.id,
            quantity: 2
          },
          {
            merchandiseId: uva.id,
            quantity: 1
          }
        ]
      }
    });

    const response = result.cartCreate;

    if (response.userErrors.length) {
      console.error(response.userErrors);
      return;
    }

    if (response.warnings.length) {
      console.warn(response.warnings);
    }

    const cart = response.cart;

    if (!cart) {
      throw new Error('Carrinho não criado.');
    }

    console.log('Carrinho Shopify criado com sucesso!');

    console.table(
      cart.lines.nodes.map(line => ({
        Sabor: line.merchandise.title,
        SKU: line.merchandise.sku,
        Packs: line.quantity,
        Garrafas: line.quantity * 6
      }))
    );

    console.log('Total de packs:', cart.totalQuantity);
    console.log('Subtotal:', cart.cost.subtotalAmount);

  } catch (error) {
    console.error('Erro no carrinho:', error);
  }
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
// CARRINHO SHOPIFY — BE.UP
// ==========================================

const BEUP_CART_KEY = 'beup-shopify-cart-test';

let shopifyCartId = sessionStorage.getItem(BEUP_CART_KEY);

function saveShopifyCartId(id) {
  shopifyCartId = id;

  if (id) {
    sessionStorage.setItem(BEUP_CART_KEY, id);
  } else {
    sessionStorage.removeItem(BEUP_CART_KEY);
  }
}

// Consultar o carrinho real

async function readShopifyCart() {

  if (!shopifyCartId) return null;

  let after = null;
  let result = null;
  const lines = [];

  do {

    const data = await shopifyRequest(`
      query ConsultarCarrinho($id: ID!, $after: String) {
        cart(id: $id) {
          id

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
    `, {
      id: shopifyCartId,
      after
    });

    if (!data.cart) {
      saveShopifyCartId(null);
      return null;
    }

    result = data.cart;

    lines.push(...result.lines.nodes);

    after = result.lines.pageInfo.hasNextPage
      ? result.lines.pageInfo.endCursor
      : null;

  } while (after);

  result.lines.nodes = lines;

  return result;

}

// Criar ou acrescentar produtos ao carrinho

async function addShopifyLines(lines) {

  let result;

  if (!shopifyCartId) {

    const data = await shopifyRequest(`
      mutation CriarCarrinho($input: CartInput!) {
        cartCreate(input: $input) {
          cart {
            id
          }

          userErrors {
            message
          }

          warnings {
            code
            message
          }
        }
      }
    `, {
      input: {
        buyerIdentity: {
          countryCode: 'BR'
        },
        lines
      }
    });

    result = data.cartCreate;

  } else {

    const data = await shopifyRequest(`
      mutation AdicionarProdutos(
        $id: ID!,
        $lines: [CartLineInput!]!
      ) {
        cartLinesAdd(cartId: $id, lines: $lines) {
          cart {
            id
          }

          userErrors {
            message
          }

          warnings {
            code
            message
          }
        }
      }
    `, {
      id: shopifyCartId,
      lines
    });

    result = data.cartLinesAdd;

  }

  if (!result.cart?.id) {
    throw new Error('Não foi possível atualizar o carrinho.');
  }

  saveShopifyCartId(result.cart.id);

  const updatedCart = await readShopifyCart();

  if (!updatedCart) {
    throw new Error('Carrinho indisponível.');
  }

  return {
    cart: updatedCart,
    adjusted:
      result.userErrors.length > 0 ||
      result.warnings.length > 0
  };

}

// Remover produtos

async function removeShopifyLines(lineIds) {

  const data = await shopifyRequest(`
    mutation RemoverProdutos(
      $id: ID!,
      $lines: [ID!]!
    ) {
      cartLinesRemove(cartId: $id, lineIds: $lines) {

        cart {
          id
        }

        userErrors {
          message
        }

        warnings {
          message
        }

      }
    }
  `, {
    id: shopifyCartId,
    lines: lineIds
  });

  const result = data.cartLinesRemove;

  if (!result.cart?.id) {
    throw new Error('Não foi possível remover o produto.');
  }

  saveShopifyCartId(result.cart.id);

  const updatedCart = await readShopifyCart();

  if (!updatedCart) {
    throw new Error('Carrinho indisponível.');
  }

  return {
    cart: updatedCart,
    adjusted:
      result.userErrors.length > 0 ||
      result.warnings.length > 0
  };

}


// ==========================================
// CHECKOUT OFICIAL DA SHOPIFY
// ==========================================

async function getShopifyCheckoutUrl() {

  if (!shopifyCartId) {
    throw new Error('Carrinho não encontrado.');
  }

  const data = await shopifyRequest(`
    query ConsultarCheckout($id: ID!) {

      cart(id: $id) {
        checkoutUrl
        totalQuantity
      }

    }
  `, {
    id: shopifyCartId
  });

  if (
    !data.cart ||
    !data.cart.checkoutUrl ||
    data.cart.totalQuantity === 0
  ) {
    throw new Error(
      'Checkout indisponível ou carrinho vazio.'
    );
  }

  return data.cart.checkoutUrl;

}
