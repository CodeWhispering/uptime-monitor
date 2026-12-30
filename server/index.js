/**
 * Inicia o Pulso: API, painel, página de status e o agendador das checagens.
 * Variáveis (veja .env.example): PORT, HOST, DATABASE_FILE, ADMIN_KEY, PUBLIC_URL,
 * RETENTION_DAYS, CONCURRENCY, CORS_ORIGINS, RATE_LIMIT, TRUST_PROXY.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// O módulo node:sqlite ainda é marcado como experimental no Node 22: esconde só esse aviso.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...args) => (String(warning).includes('SQLite') ? undefined : emitWarning.call(process, warning, ...args));

const { loadEnvFile } = await import('./http.js');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await loadEnvFile(resolve(root, '.env'));
const { createMonitorStore } = await import('./monitors.js');
const { createScheduler } = await import('./scheduler.js');
const { createUptimeServer } = await import('./app.js');

const env = process.env;
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const int = (name, fallback, min, max) => {
  const v = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
  if (!Number.isInteger(v) || v < min || v > max) fail(`${name} deve ser um número inteiro de ${min} a ${max}.`);
  return v;
};
const adminKey = (env.ADMIN_KEY ?? '').trim();
if (adminKey && adminKey.length < 16) fail('ADMIN_KEY precisa ter pelo menos 16 caracteres. Gere uma com: node -e "console.log(crypto.randomBytes(24).toString(\'base64url\'))"');
const publicUrl = (env.PUBLIC_URL ?? '').trim().replace(/\/$/, '');
if (publicUrl && !/^https?:\/\/[^\s]+$/.test(publicUrl)) fail('PUBLIC_URL deve ser um endereço http(s), como https://status.minhaempresa.com.br.');
const host = env.HOST || '127.0.0.1';
const port = int('PORT', 3022, 1, 65_535);
if (!adminKey && !['127.0.0.1', 'localhost', '::1'].includes(host)) console.warn('Atenção: HOST não é local e ADMIN_KEY está vazia; qualquer um na rede poderá mexer nos monitores.');

const store = createMonitorStore(resolve(root, env.DATABASE_FILE || 'data/pulso.db'));
const scheduler = createScheduler(store, { concurrency: int('CONCURRENCY', 8, 1, 64), publicUrl });
const dist = resolve(root, 'dist');
const server = createUptimeServer({
  store,
  scheduler,
  adminKey,
  publicUrl,
  staticDir: env.SERVE_STATIC !== 'false' && existsSync(dist) ? dist : null,
  corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY === 'true',
  rateLimit: { limit: int('RATE_LIMIT', 600, 10, 1_000_000), windowMs: 60_000 },
});

const retentionDays = int('RETENTION_DAYS', 90, 1, 3650);
const prune = () => {
  const n = store.prune(retentionDays);
  if (n) console.log(`Retenção: ${n} checagem(ns) com mais de ${retentionDays} dias apagada(s).`);
};
prune();
const pruneTimer = setInterval(prune, 6 * 3600_000);

server.listen(port, host, () => {
  console.log(`Pulso em http://${host === '0.0.0.0' ? 'localhost' : host}:${port}${existsSync(dist) ? '' : ' (rode npm run build para o painel)'} · página de status em /status`);
  scheduler.start();
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    scheduler.stop();
    clearInterval(pruneTimer);
    server.close(() => {
      store.close();
      process.exit(0);
    });
  });
}
