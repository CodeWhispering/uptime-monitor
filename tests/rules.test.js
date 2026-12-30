import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { message, notify, payload } from '../server/alerts.js';
import { certInfo, checkHttp, checkTcp, statusMatcher } from '../server/checker.js';
import { ValidationError, createMonitorStore, normalizeMonitor } from '../server/monitors.js';

// ------------------------------------------------------------------ sites de verdade, locais
let base;
let site;
let closedPort;
beforeAll(async () => {
  site = http.createServer((req, res) => {
    if (req.url === '/ok') return res.end('<h1>Loja</h1><button>Comprar</button>');
    if (req.url === '/erro') return res.writeHead(500).end('Internal Server Error');
    if (req.url === '/manutencao') return res.end('<h1>Em manutenção</h1>');
    if (req.url === '/volta') return res.writeHead(301, { Location: '/ok' }).end();
    if (req.url === '/loop') return res.writeHead(302, { Location: '/loop' }).end();
    if (req.url === '/lento') return setTimeout(() => res.end('ok'), 1500);
    return res.writeHead(404).end();
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${site.address().port}`;
  // uma porta que com certeza está fechada
  const tmp = net.createServer();
  await new Promise((r) => tmp.listen(0, '127.0.0.1', r));
  closedPort = tmp.address().port;
  await new Promise((r) => tmp.close(r));
});
afterAll(() => new Promise((r) => site.close(r)));

describe('checagens', () => {
  it('HTTP: sucesso, status errado, redirecionamento seguido, palavra que deve (ou não) aparecer', async () => {
    expect(await checkHttp({ url: `${base}/ok` })).toMatchObject({ ok: true, status: 200, error: null });
    expect(await checkHttp({ url: `${base}/erro` })).toMatchObject({ ok: false, status: 500, error: 'status 500 (esperado 200-399)' });
    expect(await checkHttp({ url: `${base}/volta`, keyword: 'comprar' })).toMatchObject({ ok: true, status: 200 });
    expect(await checkHttp({ url: `${base}/volta`, followRedirects: false, expectStatus: '301' })).toMatchObject({ ok: true, status: 301 });
    expect(await checkHttp({ url: `${base}/loop` })).toMatchObject({ ok: false, error: 'redirecionamentos demais' });
    expect(await checkHttp({ url: `${base}/manutencao`, keyword: 'Comprar' })).toMatchObject({ ok: false, error: '"Comprar" não aparece na página' });
    expect(await checkHttp({ url: `${base}/manutencao`, keyword: 'manutenção', keywordMode: 'absent' })).toMatchObject({ ok: false, error: 'a página tem "manutenção" (não deveria)' });
    expect(await checkHttp({ url: `${base}/nada`, expectStatus: '404' })).toMatchObject({ ok: true, status: 404 });
  });

  it('HTTP: tempo limite, porta fechada, DNS e protocolo', async () => {
    const slow = await checkHttp({ url: `${base}/lento`, timeoutMs: 300 });
    expect(slow).toMatchObject({ ok: false, error: 'sem resposta em 0,3 s' });
    expect(slow.ms).toBeGreaterThanOrEqual(290);
    expect(await checkHttp({ url: `http://127.0.0.1:${closedPort}/` })).toMatchObject({ ok: false, error: 'conexão recusada (nada escutando nessa porta)' });
    expect(await checkHttp({ url: 'http://nao-existe.invalid/' })).toMatchObject({ ok: false, error: expect.stringMatching(/DNS/) });
    expect(await checkHttp({ url: 'ftp://exemplo.com' })).toMatchObject({ ok: false, error: 'só http:// e https://' });
  });

  it('TCP e certificado', async () => {
    expect(await checkTcp({ host: '127.0.0.1', port: site.address().port })).toMatchObject({ ok: true });
    expect(await checkTcp({ host: '127.0.0.1', port: closedPort })).toMatchObject({ ok: false, error: 'conexão recusada (nada escutando nessa porta)' });
    const now = Date.parse('2026-12-07T12:00:00Z');
    expect(certInfo({ valid_to: 'Dec 20 12:00:00 2026 GMT', issuer: { O: "Let's Encrypt" }, subject: { CN: 'loja.com.br' } }, now)).toEqual({ validTo: '2026-12-20T12:00:00.000Z', daysLeft: 13, issuer: "Let's Encrypt", subject: 'loja.com.br' });
    expect(certInfo(null)).toBeNull();
  });

  it('faixas de status esperado', () => {
    const m = statusMatcher('200-299, 301');
    expect([200, 299, 301, 302, 500].map(m)).toEqual([true, true, true, false, false]);
    expect(() => statusMatcher('2xx')).toThrow(/Status esperado inválido/);
    expect(() => statusMatcher('300-200')).toThrow(/Faixa de status inválida/);
  });
});

describe('monitores e incidentes', () => {
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const store = createMonitorStore(':memory:', { now: () => clock });
  const fail = (error = 'status 500 (esperado 200-399)') => ({ ok: false, ms: 120, status: 500, error });
  const good = (ms = 80) => ({ ok: true, ms, status: 200 });

  it('valida o monitor com a mensagem de cada campo', () => {
    const errors = (input) => {
      try {
        normalizeMonitor(input);
      } catch (error) {
        expect(error).toBeInstanceOf(ValidationError);
        return error.details;
      }
      return null;
    };
    expect(errors({})).toMatchObject({ name: expect.any(String), url: expect.any(String) });
    expect(errors({ name: 'x', url: 'ftp://a.com' })).toEqual({ url: 'Endereço inválido. Use http:// ou https://.' });
    expect(errors({ name: 'x', url: 'https://u:s@a.com' })).toEqual({ url: 'Não coloque usuário e senha no endereço.' });
    expect(errors({ name: 'x', url: 'a.com', intervalS: 5, expectStatus: '2xx' })).toMatchObject({ intervalS: 'Intervalo: um número inteiro de 20 a 3.600.', expectStatus: expect.stringMatching(/inválido/) });
    expect(errors({ name: 'x', url: 'a.com', method: 'HEAD', keyword: 'oi' })).toMatchObject({ keyword: expect.stringMatching(/use o método GET/) });
    expect(errors({ name: 'Banco', type: 'tcp', host: 'http://db', port: 70000 })).toMatchObject({ host: expect.any(String), port: 'Porta: um número inteiro de 1 a 65.535.' });
    expect(normalizeMonitor({ name: 'Loja', url: 'minhaloja.com.br' }).url).toBe('https://minhaloja.com.br/');
  });

  it('só abre incidente depois de N falhas seguidas; começa na primeira falha e fecha na volta', () => {
    const m = store.create({ name: 'Loja', url: 'https://loja.exemplo.com.br', confirm: 2, intervalS: 60 });
    expect(m).toMatchObject({ state: 'pending', uptime: { h24: null } });
    expect(store.recordCheck(m.id, good())).toEqual([]);
    clock += 60_000;
    expect(store.recordCheck(m.id, fail())).toEqual([]); // uma falha isolada não alarma
    expect(store.get(m.id)).toMatchObject({ state: 'up', failStreak: 1 });
    clock += 60_000;
    expect(store.recordCheck(m.id, good())).toEqual([]);
    clock += 60_000;
    const firstFail = clock;
    store.recordCheck(m.id, fail());
    clock += 60_000;
    const [down] = store.recordCheck(m.id, fail('sem resposta em 10 s'));
    expect(down.type).toBe('down');
    expect(down.incident).toMatchObject({ startedAt: new Date(firstFail).toISOString(), cause: 'sem resposta em 10 s', failedChecks: 2, endedAt: null });
    clock += 60_000;
    expect(store.recordCheck(m.id, fail())).toEqual([]); // continua fora, sem repetir o aviso
    clock += 60_000;
    const [up] = store.recordCheck(m.id, good());
    expect(up.type).toBe('up');
    expect(up.incident.durationMs).toBe(3 * 60_000);
    expect(store.incidents({ monitorId: m.id })[0]).toMatchObject({ failedChecks: 3, durationMs: 180_000 });
    // 3 min fora do ar em 6 min monitorados
    expect(store.uptime(m.id, 0)).toBeCloseTo(0.5);
    expect(store.get(m.id)).toMatchObject({ state: 'up', lastMs: 80, nextCheckAt: new Date(clock + 60_000).toISOString(), response24h: { count: 3, min: 80, max: 80 } });
  });

  it('certificado: avisa uma vez por certificado; pausar fecha o incidente aberto', () => {
    const m = store.create({ name: 'Site', url: 'https://site.exemplo.com.br', confirm: 1, sslWarnDays: 14 });
    const cert = (validTo, daysLeft) => ({ ...good(), cert: { validTo, daysLeft, issuer: 'R11' } });
    expect(store.recordCheck(m.id, cert('2027-03-01T00:00:00.000Z', 90))).toEqual([]);
    const [ssl] = store.recordCheck(m.id, cert('2026-12-10T00:00:00.000Z', 9));
    expect(ssl).toMatchObject({ type: 'ssl', cert: { daysLeft: 9 } });
    expect(store.recordCheck(m.id, cert('2026-12-10T00:00:00.000Z', 8))).toEqual([]);
    expect(store.get(m.id).cert).toEqual({ validTo: '2026-12-10T00:00:00.000Z', daysLeft: 8, issuer: 'R11' });
    const [down] = store.recordCheck(m.id, fail());
    expect(down.type).toBe('down');
    expect(store.setPaused(m.id, true)).toMatchObject({ state: 'paused', openIncident: null });
    expect(store.recordCheck(m.id, fail())).toEqual([]); // pausado: não grava
    expect(store.setPaused(m.id, false).state).toBe('pending');
  });

  it('série de tempo de resposta, barras por dia, página pública sem detalhes técnicos', () => {
    const s = createMonitorStore(':memory:', { now: () => clock });
    const m = s.create({ name: 'API', url: 'https://api.exemplo.com.br/saude', confirm: 1 });
    const start = clock;
    for (let i = 0; i < 8; i += 1) {
      s.recordCheck(m.id, i === 4 ? fail('status 503 (esperado 200-399)') : good(100 + i * 10), clock);
      clock += 5 * 60_000;
    }
    const series = s.series(m.id, '24h');
    const filled = series.buckets.filter((b) => b.checks);
    expect(filled.reduce((a, b) => a + b.checks, 0)).toBe(8);
    expect(filled.reduce((a, b) => a + b.failed, 0)).toBe(1);
    expect(Number.isInteger(filled[0].avg)).toBe(true);
    const days = s.daily(m.id, 3);
    expect(days).toHaveLength(3);
    expect(days.at(-1).incidents).toBe(1);
    expect(days[0].uptime).toBeNull(); // antes de começar a monitorar
    s.saveSettings({ title: 'Status da Loja' });
    const pub = s.publicStatus();
    expect(pub).toMatchObject({ title: 'Status da Loja', overall: 'up', monitors: [{ name: 'API', state: 'up' }] });
    expect(JSON.stringify(pub)).not.toContain('api.exemplo.com.br');
    expect(JSON.stringify(pub)).not.toContain('503');
    expect(pub.incidents[0]).toMatchObject({ monitor: 'API', durationMs: 5 * 60_000 });
    // retenção: apaga checagens velhas, mantém o incidente
    clock = start + 100 * 86_400_000;
    expect(s.prune(90)).toBe(8);
    expect(s.incidents()).toHaveLength(1);
  });
});

describe('avisos', () => {
  const store = createMonitorStore(':memory:');
  const m = store.create({ name: 'Loja', url: 'https://loja.exemplo.com.br' });
  const event = { type: 'down', monitor: store.get(m.id), incident: { cause: 'status 502 (esperado 200-399)', startedAt: '2026-12-07T13:00:00.000Z' } };

  it('mensagem em português e formato de cada destino', () => {
    // o horário do aviso segue o fuso do servidor (TZ); padrão America/Sao_Paulo
    const tz = process.env.TZ;
    process.env.TZ = 'America/Sao_Paulo';
    expect(message(event, { publicUrl: 'https://status.exemplo.com.br' })).toBe(`🔴 Loja está FORA DO AR (https://loja.exemplo.com.br/)\nMotivo: status 502 (esperado 200-399)\nDesde 07/12/2026, 10:00:00\nhttps://status.exemplo.com.br/#/monitor/${m.id}`);
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
    expect(message({ type: 'up', monitor: event.monitor, incident: { durationMs: 3_900_000 } })).toContain('Ficou fora do ar por 1 h 5 min');
    expect(payload('https://discord.com/api/webhooks/1/x', event, 'oi')).toEqual({ content: 'oi' });
    expect(payload('https://hooks.slack.com/services/x', event, 'oi')).toEqual({ text: 'oi' });
    expect(payload('https://n8n.exemplo.com/webhook/x', event, 'oi')).toMatchObject({ event: 'down', text: 'oi', monitor: { name: 'Loja', target: 'https://loja.exemplo.com.br/' } });
  });

  it('manda só para os webhooks que assinam o evento e registra cada entrega', async () => {
    store.saveSettings({ webhooks: [{ name: 'Discord', url: 'https://discord.com/api/webhooks/1/x', events: ['down', 'up'] }, { name: 'Só certificado', url: 'https://n8n.exemplo.com/x', events: ['ssl'] }, { name: 'Fora', url: 'https://fora.exemplo.com/x', events: ['down'] }] });
    const calls = [];
    const fetchFn = async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      if (url.includes('fora')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      return new Response(null, { status: 204 });
    };
    expect(await notify(store, [event], { fetchFn })).toBe(2);
    expect(calls.map((c) => c[0])).toEqual(['https://discord.com/api/webhooks/1/x', 'https://fora.exemplo.com/x']);
    expect(store.deliveries().map((d) => [d.target, d.ok, d.detail])).toEqual(
      expect.arrayContaining([
        ['Discord', true, 'HTTP 204'],
        ['Fora', false, 'falha de rede (ECONNREFUSED)'],
      ]),
    );
    expect(() => store.saveSettings({ webhooks: [{ url: 'nada', events: [] }] })).toThrow(ValidationError);
  });
});
