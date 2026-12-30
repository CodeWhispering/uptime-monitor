/**
 * API do Pulso.
 *
 * Pública (sem chave): GET /api/public/status, a página de status para os seus clientes. Ela
 * mostra nome, situação e disponibilidade, mas não os endereços nem os erros técnicos.
 * O resto (/api/…) é o painel, com a ADMIN_KEY no cabeçalho X-Api-Key.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError, createHttpServer, createRouter, intParam, readJson, sendJson } from './http.js';
import { NotFoundError, ValidationError } from './monitors.js';
import { notify } from './alerts.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();

/**
 * @param {{ store: ReturnType<import('./monitors.js').createMonitorStore>, scheduler: ReturnType<import('./scheduler.js').createScheduler>,
 *   adminKey?: string, staticDir?: string|null, corsOrigins?: string[], rateLimit?: object, trustProxy?: boolean, publicUrl?: string, fetchFn?: typeof fetch, now?: () => number }} o
 */
export function createUptimeServer({ store, scheduler, adminKey = '', staticDir = null, corsOrigins = [], rateLimit, trustProxy = false, publicUrl = '', fetchFn = fetch, now = () => Date.now() }) {
  const expected = adminKey ? digest(adminKey) : null;
  const wrap = (handler) => async (ctx) => {
    try {
      return await handler(ctx);
    } catch (error) {
      if (error instanceof ValidationError) throw new HttpError(422, 'validation_failed', error.message, error.details);
      if (error instanceof NotFoundError) throw new HttpError(404, 'not_found', error.message);
      throw error;
    }
  };
  const admin = (handler) =>
    wrap(async (ctx) => {
      if (expected) {
        const h = ctx.req.headers;
        const given = h['x-api-key'] ?? /^Bearer\s+(.+)$/i.exec(String(h.authorization ?? ''))?.[1];
        if (!given) throw new HttpError(401, 'missing_key', 'O painel do Pulso exige a chave de administrador (cabeçalho X-Api-Key).');
        if (!timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'invalid_key', 'Chave inválida.');
      }
      return handler(ctx);
    });
  const id = (params) => {
    if (!/^\d+$/.test(params.id)) throw new HttpError(404, 'not_found', 'Monitor não encontrado.');
    return Number(params.id);
  };

  const router = createRouter()
    .get('/api/health', ({ res }) => sendJson(res, 200, { status: 'ok', protected: Boolean(adminKey), checking: scheduler.running }))
    .get('/api/public/status', wrap(({ res }) => sendJson(res, 200, store.publicStatus(), { 'Cache-Control': 'public, max-age=30' })))

    .get('/api/overview', admin(({ res }) => sendJson(res, 200, store.overview())))
    .get('/api/monitors', admin(({ res }) => sendJson(res, 200, { monitors: store.list() })))
    .post('/api/monitors', admin(async ({ req, res }) => {
      const m = store.create(await readJson(req));
      // a primeira checagem sai na hora (o painel mostra o resultado sem esperar o intervalo)
      await scheduler.checkNow(m.id);
      sendJson(res, 201, store.get(m.id));
    }))
    .get('/api/monitors/:id', admin(({ res, params }) => sendJson(res, 200, store.get(id(params)))))
    .put('/api/monitors/:id', admin(async ({ req, res, params }) => sendJson(res, 200, store.update(id(params), await readJson(req)))))
    .delete('/api/monitors/:id', admin(({ res, params }) => {
      store.remove(id(params));
      res.writeHead(204, res.extraHeaders).end();
    }))
    .post('/api/monitors/:id/check', admin(async ({ res, params }) => {
      const r = await scheduler.checkNow(id(params));
      sendJson(res, 200, { result: r?.result ?? null, monitor: store.get(id(params)) });
    }))
    .post('/api/monitors/:id/pause', admin(({ res, params }) => sendJson(res, 200, store.setPaused(id(params), true))))
    .post('/api/monitors/:id/resume', admin(({ res, params }) => sendJson(res, 200, store.setPaused(id(params), false))))
    .get('/api/monitors/:id/series', admin(({ res, params, query }) => {
      const range = query.get('range') ?? '24h';
      if (!['24h', '7d', '30d'].includes(range)) throw new HttpError(400, 'invalid_parameter', '"range": 24h, 7d ou 30d.');
      sendJson(res, 200, store.series(id(params), range));
    }))
    .get('/api/monitors/:id/checks', admin(({ res, params, query }) => sendJson(res, 200, { checks: store.checks(id(params), { limit: intParam(query, 'limit', { min: 1, max: 500, fallback: 50 }), failedOnly: query.get('failed') === '1' }) })))
    .get('/api/monitors/:id/daily', admin(({ res, params }) => sendJson(res, 200, { days: store.daily(id(params), 90) })))
    .get('/api/incidents', admin(({ res, query }) => sendJson(res, 200, { incidents: store.incidents({ monitorId: query.get('monitor'), limit: intParam(query, 'limit', { min: 1, max: 500, fallback: 100 }) }) })))

    .get('/api/settings', admin(({ res }) => sendJson(res, 200, { ...store.getSettings(), deliveries: store.deliveries() })))
    .put('/api/settings', admin(async ({ req, res }) => sendJson(res, 200, store.saveSettings((await readJson(req, { limit: 32 * 1024 })) ?? {}))))
    /** Manda um aviso de teste para um webhook (salvo ou não), para conferir se chega. */
    .post('/api/settings/test-webhook', admin(async ({ req, res }) => {
      const b = (await readJson(req)) ?? {};
      const fake = { type: 'down', monitor: { id: 0, name: 'Teste do Pulso', type: 'http', url: publicUrl || 'https://exemplo.com.br', state: 'down' }, incident: { cause: 'aviso de teste: está tudo certo com este webhook', startedAt: new Date(now()).toISOString() } };
      const temp = { getSettings: () => ({ webhooks: [{ name: b.name || 'teste', url: b.url, events: ['down'] }] }), logDelivery: (d) => store.logDelivery({ ...d, monitorId: null, event: 'teste' }) };
      try {
        new URL(b.url);
      } catch {
        throw new HttpError(422, 'validation_failed', 'Endereço do webhook inválido.', { url: 'Endereço do webhook inválido (https://…).' });
      }
      await notify(temp, [fake], { fetchFn, publicUrl });
      sendJson(res, 200, { delivery: store.deliveries(1)[0] });
    }));

  // /status abre a página pública (status.html do build)
  const fallback = async (req, res, url) => {
    if (req.method === 'GET' && (url.pathname === '/status' || url.pathname === '/status/')) {
      res.writeHead(302, { Location: '/status.html' }).end();
      return true;
    }
    return false;
  };
  return createHttpServer({ router, staticDir, corsOrigins, rateLimit, trustProxy, fallback, now });
}
