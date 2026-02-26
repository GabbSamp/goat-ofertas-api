// ============================================================
//  OFERTAS DA GOAT — Servidor API
//  Hospede este projeto no Render.com (gratuito)
//  Ele faz o meio campo entre o site e a API da Shopee
// ============================================================

const http   = require('http');
const https  = require('https');
const crypto = require('crypto');
const url    = require('url');

// ── Configurações (coloque como variáveis de ambiente no Render) ──
const APP_ID      = process.env.SHOPEE_APP_ID     || '';
const APP_SECRET  = process.env.SHOPEE_APP_SECRET  || '';
const TRACKING_ID = process.env.SHOPEE_TRACKING_ID || 'goatofertas';
const PORT        = process.env.PORT               || 3000;

// ── Allowed origins (coloque o domínio do seu site InfinityFree) ──
const ALLOWED_ORIGINS = [
  'https://ofertasgoat.infinityfreeapp.com', // ← troque pelo seu domínio
  'http://localhost',
  'null', // file:// para testes locais
];

const SHOPEE_BASE = 'open-api.affiliate.shopee.com.br';

// ── Gera assinatura HMAC-SHA256 ──
function buildSignedURL(endpoint, params) {
  params.app_id    = APP_ID;
  params.timestamp = Math.floor(Date.now() / 1000);

  const sorted = Object.keys(params).sort().reduce((acc, k) => {
    acc[k] = params[k];
    return acc;
  }, {});

  const query = Object.entries(sorted)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const str = `${endpoint}|${query}`;
  const sig = crypto.createHmac('sha256', APP_SECRET).update(str).digest('hex');

  return `/v2${endpoint}?${query}&sign=${sig}`;
}

// ── Chama a API da Shopee ──
function shopeeRequest(endpoint, params) {
  return new Promise((resolve, reject) => {
    const path = buildSignedURL(endpoint, params);

    const options = {
      hostname: SHOPEE_BASE,
      path,
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    };

    const req = https.request(options, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); }
        catch { reject(new Error('JSON inválido da Shopee')); }
      });
    });

    req.on('error', reject);
    req.setTimeout(10000, () => { req.destroy(); reject(new Error('Timeout')); });
    req.end();
  });
}

// ── Normaliza produtos ──
function normalize(raw) {
  if (!raw?.data?.products) return { products: [], total: 0 };

  const products = raw.data.products.map(p => {
    const priceMin  = (p.price_min ?? 0) / 100000;
    const priceOrig = (p.price_before_discount ?? 0) / 100000;
    const discount  = priceOrig > 0 && priceMin < priceOrig
      ? Math.round((1 - priceMin / priceOrig) * 100) : 0;

    return {
      item_id:       p.item_id      ?? '',
      name:          p.item_name    ?? '',
      image:         p.image        ?? '',
      price:         priceMin,
      price_orig:    priceOrig > 0 ? priceOrig : null,
      discount,
      sales:         p.sales        ?? 0,
      rating:        Math.round((p.item_rating?.rating_star ?? 0) * 10) / 10,
      affiliate_url: p.affiliate_link ?? p.item_url ?? '',
      shop_name:     p.shop_name    ?? '',
    };
  });

  return {
    products,
    total:   raw.data.total_count ?? products.length,
    updated: new Date().toISOString(),
  };
}

// ── Mapa de categorias ──
const CAT_KEYWORDS = {
  ofertas:    'oferta eletrônico promoção',
  celulares:  'celular smartphone',
  notebooks:  'notebook laptop',
  tablets:    'tablet android',
  fones:      'fone headphone earbuds bluetooth',
  smartwatch: 'smartwatch relogio inteligente',
  games:      'controle gamer teclado mouse gamer',
  acessorios: 'acessório eletrônico cabo capa',
};

// ── CORS helper ──
function setCORS(req, res) {
  const origin = req.headers.origin || 'null';
  if (ALLOWED_ORIGINS.includes(origin) || ALLOWED_ORIGINS.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGINS[0]);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJSON(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

// ── Servidor HTTP ──
const server = http.createServer(async (req, res) => {
  setCORS(req, res);

  // Preflight
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const parsed = url.parse(req.url, true);
  const { pathname, query } = parsed;

  // Health check
  if (pathname === '/' || pathname === '/health') {
    return sendJSON(res, { status: 'ok', app: 'Ofertas da Goat API' });
  }

  // Verifica credenciais
  if (!APP_ID || !APP_SECRET) {
    return sendJSON(res, { error: 'API não configurada. Defina SHOPEE_APP_ID e SHOPEE_APP_SECRET no Render.' }, 500);
  }

  // ── GET /feed?category=celulares&page=1 ──
  if (pathname === '/feed') {
    const category = query.category || 'ofertas';
    const page     = Math.max(1, parseInt(query.page) || 1);
    const limit    = Math.min(24, parseInt(query.limit) || 24);
    const keyword  = CAT_KEYWORDS[category] || 'eletrônico oferta';

    try {
      const raw  = await shopeeRequest('/product/search', {
        keyword,
        page,
        limit,
        sort_type:       2,
        tracking_id:     TRACKING_ID,
        sub_tracking_id: `goat_${category}`,
      });
      return sendJSON(res, normalize(raw));
    } catch (e) {
      return sendJSON(res, { error: e.message, products: [] }, 502);
    }
  }

  // ── GET /search?keyword=iphone&page=1 ──
  if (pathname === '/search') {
    const keyword = query.keyword || '';
    const page    = Math.max(1, parseInt(query.page) || 1);
    const limit   = Math.min(24, parseInt(query.limit) || 24);

    if (!keyword) return sendJSON(res, { error: 'keyword obrigatório', products: [] }, 400);

    try {
      const raw  = await shopeeRequest('/product/search', {
        keyword,
        page,
        limit,
        sort_type:       2,
        tracking_id:     TRACKING_ID,
        sub_tracking_id: 'goat_search',
      });
      return sendJSON(res, normalize(raw));
    } catch (e) {
      return sendJSON(res, { error: e.message, products: [] }, 502);
    }
  }

  // 404
  sendJSON(res, { error: 'Rota não encontrada' }, 404);
});

server.listen(PORT, () => {
  console.log(`🐐 Ofertas da Goat API rodando na porta ${PORT}`);
  if (!APP_ID) console.warn('⚠ SHOPEE_APP_ID não definido!');
  if (!APP_SECRET) console.warn('⚠ SHOPEE_APP_SECRET não definido!');
});
