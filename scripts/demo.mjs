/**
 * MODO DEMONSTRAÇÃO (npm run demo): sobe sites FICTÍCIOS aqui mesmo (servidores locais em
 * portas aleatórias), cria monitores para eles e monta 30 dias de histórico fazendo checagens
 * DE VERDADE contra esses servidores, com o relógio adiantado. Os sites respondem conforme a
 * hora simulada (uma queda de madrugada, uma lentidão, um que está fora do ar agora).
 * Depois o Pulso fica rodando normalmente, checando os mesmos sites em tempo real.
 *
 * Usa um banco temporário: não mexe no seu data/pulso.db.
 */
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...a));
const { notify } = await import('../server/alerts.js');
const { runCheck } = await import('../server/checker.js');
const { createMonitorStore } = await import('../server/monitors.js');
const { createScheduler } = await import('../server/scheduler.js');
const { createUptimeServer } = await import('../server/app.js');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argPort = process.argv.indexOf('--porta');
const PORT = argPort > 0 ? Number(process.argv[argPort + 1]) : 3022;
const DAYS = 30;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ------------------------------------------------------------------ relógio simulado
const realNow = Date.now();
let sim = null; // null = hora de verdade
const now = () => sim ?? Date.now();
const at = (daysAgo, h, m = 0) => {
  const d = new Date(realNow - daysAgo * DAY);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
/** Quedas planejadas de cada site fictício: [início, fim, como falha]. */
const outages = {
  loja: [
    [at(12, 14, 20), at(12, 14, 27), 503],
    [at(3, 2, 10), at(3, 2, 47), 503],
  ],
  api: [[at(20, 9, 5), at(20, 10, 17), 'hang']],
  blog: [
    [at(8, 22, 0), at(8, 22, 12), 502],
    [realNow - 26 * MIN, realNow + 6 * HOUR, 502],
  ],
};
const failing = (site) => (outages[site] ?? []).find(([a, b]) => now() >= a && now() < b)?.[2] ?? null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (a, b) => a + Math.round(Math.random() * (b - a));

// ------------------------------------------------------------------ os sites fictícios
function site(name, handler) {
  const s = http.createServer(handler);
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r({ name, server: s, url: `http://127.0.0.1:${s.address().port}` })));
}
const loja = await site('loja', async (req, res) => {
  const f = failing('loja');
  if (f) return res.writeHead(f).end('Serviço indisponível');
  await wait(jitter(3, 14));
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h1>Papelaria Exemplo</h1><button>Comprar</button>');
});
const api = await site('api', async (req, res) => {
  if (failing('api') === 'hang') return undefined; // não responde: vira "sem resposta"
  const hour = new Date(now()).getHours();
  await wait(hour >= 11 && hour <= 13 ? jitter(45, 95) : jitter(8, 26)); // mais lenta no almoço
  res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
});
const painel = await site('painel', async (req, res) => {
  await wait(jitter(4, 11));
  res.end('<title>Painel</title>');
});
const blog = await site('blog', (req, res) => {
  const f = failing('blog');
  if (f) return res.writeHead(f).end('Bad Gateway');
  res.end('<article>Novidades</article>');
});
const db = net.createServer((sock) => sock.end());
await new Promise((r) => db.listen(0, '127.0.0.1', r));
// "n8n" local que recebe os avisos (para a lista de entregas mostrar envios de verdade)
const received = [];
const hook = await site('hook', (req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    received.push(body);
    res.writeHead(204).end();
  });
});

// ------------------------------------------------------------------ monitores e histórico
const store = createMonitorStore(join(mkdtempSync(join(tmpdir(), 'pulso-demo-')), 'demo.db'), { now });
store.saveSettings({ title: 'Status · Papelaria Exemplo', description: 'Situação da loja virtual, da API de pedidos e dos sistemas internos (demonstração com sites fictícios).', webhooks: [{ name: 'Automação (local)', url: `${hook.url}/webhook/pulso`, events: ['down', 'up', 'ssl'] }] });
// banco temporário: durante a montagem do histórico não precisa esperar o disco a cada gravação
store.db.exec('PRAGMA synchronous = OFF');
const monitors = [
  store.create({ name: 'Loja virtual', url: loja.url, keyword: 'Comprar', confirm: 2, intervalS: 60 }),
  store.create({ name: 'API de pedidos', url: `${api.url}/saude`, keyword: '"ok"', confirm: 2, timeoutMs: 5000, intervalS: 60 }),
  store.create({ name: 'Painel administrativo', url: painel.url, confirm: 2, intervalS: 120, public: false }),
  store.create({ name: 'Banco de dados', type: 'tcp', host: '127.0.0.1', port: db.address().port, confirm: 3, intervalS: 60, public: false }),
  store.create({ name: 'Blog', url: blog.url, confirm: 2, intervalS: 60 }),
];

/** Passo do relógio: 1 h no geral, 30 min na última semana, 5 min nas últimas 24 h e 1 min perto das quedas. */
const nearOutage = (t) => Object.values(outages).flat().some(([a, b]) => t >= a - 10 * MIN && t <= b + 10 * MIN);
const start = realNow - DAYS * DAY;
let checks = 0;
console.log('Montando 30 dias de histórico com checagens de verdade contra os sites fictícios (leva menos de um minuto)…');
let shownDay = DAYS;
for (let t = start; t < realNow - MIN; ) {
  sim = t;
  const left = Math.ceil((realNow - t) / DAY);
  if (left % 5 === 0 && left < shownDay) {
    shownDay = left;
    console.log(`  faltam ${left} dias…`);
  }
  // checagens reais, todas ao mesmo tempo; tempo limite curto para a queda "sem resposta" não demorar
  const results = await Promise.all(monitors.map((m) => runCheck({ ...m, timeoutMs: 300 }, { now })));
  for (const [i, m] of monitors.entries()) {
    const result = results[i];
    if (result.error?.startsWith('sem resposta')) result.error = 'sem resposta em 5 s';
    const events = store.recordCheck(m.id, result, t);
    if (events.length && realNow - t < 10 * DAY) await notify(store, events);
    checks += 1;
  }
  const ago = realNow - t;
  let next = t + (nearOutage(t) ? MIN : ago < DAY ? 5 * MIN : ago < 7 * DAY ? 30 * MIN : HOUR);
  // não pula por cima de uma queda: para 10 min antes dela e segue de minuto em minuto
  for (const [a] of Object.values(outages).flat()) if (t < a - 10 * MIN && next > a - 10 * MIN) next = a - 10 * MIN;
  t = next;
}
sim = null;
store.db.exec('PRAGMA synchronous = NORMAL');
console.log(`${checks.toLocaleString('pt-BR')} checagens feitas; ${received.length} aviso(s) recebidos pelo webhook local.`);

// ------------------------------------------------------------------ a partir daqui, tempo real
const scheduler = createScheduler(store, { tickMs: 5000 });
const server = createUptimeServer({ store, scheduler, staticDir: resolve(root, 'dist') });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
scheduler.start();
console.log(`\nMODO DEMONSTRAÇÃO (sites fictícios rodando aqui): painel em http://localhost:${PORT} · status em http://localhost:${PORT}/status`);
if (process.send) process.send({ ready: PORT });
const stop = () => {
  scheduler.stop();
  for (const s of [loja, api, painel, blog, hook]) s.server.close();
  db.close();
  server.close(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
