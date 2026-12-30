import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUptimeServer } from '../server/app.js';
import { createMonitorStore } from '../server/monitors.js';
import { createScheduler } from '../server/scheduler.js';

const KEY = 'chave-de-administrador-1234';
let base;
let server;
let site;
let siteUrl;
let down = false;
const store = createMonitorStore(':memory:');
const notified = [];
const scheduler = createScheduler(store, { notifyFn: async (_s, events) => notified.push(...events.map((e) => `${e.type}:${e.monitor.name}`)) });
const call = async (method, path, body, key = KEY) => {
  const res = await fetch(base + path, { method, headers: { ...(key ? { 'X-Api-Key': key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: res.status === 204 ? null : await res.json(), headers: res.headers };
};

beforeAll(async () => {
  site = http.createServer((req, res) => (down ? res.writeHead(502).end() : res.end('<p>Comprar</p>')));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  siteUrl = `http://127.0.0.1:${site.address().port}/`;
  server = createUptimeServer({ store, scheduler, adminKey: KEY });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => site.close(r));
});

describe('API', () => {
  it('painel exige a chave; a página de status é pública', async () => {
    expect((await call('GET', '/api/monitors', null, null)).body.error.code).toBe('missing_key');
    expect((await call('GET', '/api/monitors', null, 'errada-errada-errada')).body.error.code).toBe('invalid_key');
    expect((await call('GET', '/api/public/status', null, null)).status).toBe(200);
    expect((await call('GET', '/api/health', null, null)).body).toMatchObject({ status: 'ok', protected: true });
    const redirect = await fetch(`${base}/status`, { redirect: 'manual' });
    expect([redirect.status, redirect.headers.get('location')]).toEqual([302, '/status.html']);
  });

  it('cria (e já checa), lista, edita, checa de novo, registra incidente e volta', async () => {
    const created = await call('POST', '/api/monitors', { name: 'Loja', url: siteUrl, keyword: 'comprar', confirm: 1 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Loja', state: 'up', lastStatus: 200 });
    const id = created.body.id;
    expect((await call('GET', '/api/monitors')).body.monitors[0]).toMatchObject({ id, state: 'up', recent: [{ ok: true }] });
    down = true;
    const check = await call('POST', `/api/monitors/${id}/check`);
    expect(check.body.result).toMatchObject({ ok: false, status: 502 });
    expect(check.body.monitor).toMatchObject({ state: 'down', openIncident: { cause: 'status 502 (esperado 200-399)' } });
    expect((await call('GET', '/api/overview')).body).toMatchObject({ total: 1, down: 1, openIncidents: 1 });
    down = false;
    await call('POST', `/api/monitors/${id}/check`);
    expect(notified).toEqual(['down:Loja', 'up:Loja']);
    const inc = (await call('GET', `/api/incidents?monitor=${id}`)).body.incidents;
    expect(inc).toHaveLength(1);
    expect(inc[0].endedAt).not.toBeNull();
    expect((await call('GET', `/api/monitors/${id}/series?range=7d`)).body.buckets.some((b) => b.failed === 1)).toBe(true);
    expect((await call('GET', `/api/monitors/${id}/checks?failed=1`)).body.checks).toHaveLength(1);
    expect((await call('GET', `/api/monitors/${id}/daily`)).body.days).toHaveLength(90);
    expect((await call('PUT', `/api/monitors/${id}`, { name: 'Loja virtual', intervalS: 300 })).body).toMatchObject({ name: 'Loja virtual', intervalS: 300, url: siteUrl });
    expect((await call('POST', `/api/monitors/${id}/pause`)).body.state).toBe('paused');
    expect((await call('POST', `/api/monitors/${id}/check`)).body.result).toBeNull();
    expect((await call('POST', `/api/monitors/${id}/resume`)).body.state).toBe('pending');
    expect((await call('DELETE', `/api/monitors/${id}`)).status).toBe(204);
    expect((await call('GET', `/api/monitors/${id}`)).status).toBe(404);
  });

  it('erros explicados por campo, parâmetros e configurações', async () => {
    const bad = await call('POST', '/api/monitors', { name: '', url: 'ftp://x', intervalS: 1 });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details).toMatchObject({ name: expect.any(String), url: expect.any(String), intervalS: expect.any(String) });
    expect((await call('GET', '/api/monitors/abc')).status).toBe(404);
    expect((await call('GET', '/api/monitors/1/series?range=1ano')).status).toBe(400);
    const s = await call('PUT', '/api/settings', { title: 'Status da Loja', webhooks: [{ name: 'Discord', url: 'https://discord.com/api/webhooks/1/abc', events: ['down'] }] });
    expect(s.body).toMatchObject({ title: 'Status da Loja', webhooks: [{ name: 'Discord', events: ['down'] }] });
    expect((await call('PUT', '/api/settings', { title: '' })).body.error.details).toEqual({ title: 'Dê um título para a página de status.' });
    expect((await call('POST', '/api/settings/test-webhook', { url: 'nada' })).body.error.details).toEqual({ url: 'Endereço do webhook inválido (https://…).' });
    // teste de webhook para um endereço sem ninguém escutando: registra a falha
    const t = await call('POST', '/api/settings/test-webhook', { name: 'Ninguém', url: 'http://127.0.0.1:1/x' });
    expect(t.body.delivery).toMatchObject({ target: 'Ninguém', ok: false, event: 'teste', detail: expect.stringMatching(/falha de rede/) });
    expect((await call('GET', '/api/settings')).body.deliveries[0].target).toBe('Ninguém');
  });

  it('página pública: só monitores públicos, sem endereço e sem erro técnico', async () => {
    await call('POST', '/api/monitors', { name: 'Interno', url: siteUrl, public: false });
    await call('POST', '/api/monitors', { name: 'Site', url: siteUrl });
    const pub = (await call('GET', '/api/public/status', null, null)).body;
    expect(pub.title).toBe('Status da Loja');
    expect(pub.monitors.map((m) => m.name)).toEqual(['Site']);
    expect(JSON.stringify(pub)).not.toContain('127.0.0.1');
  });
});
