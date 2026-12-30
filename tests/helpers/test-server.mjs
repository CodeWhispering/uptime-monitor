/**
 * Sobe o Pulso de verdade (banco em memória) com dois sites locais de teste: um que responde
 * e outro que pode ser "derrubado" por POST /derrubar (para o painel ver um incidente de verdade).
 * Imprime PORT=, SITE= e ADMIN_KEY=. O agendador fica parado: as checagens saem pelo "Checar agora".
 */
import http from 'node:http';
import { createUptimeServer } from '../../server/app.js';
import { createMonitorStore } from '../../server/monitors.js';
import { createScheduler } from '../../server/scheduler.js';

let down = false;
const site = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/derrubar') {
    down = !down;
    return res.end(String(down));
  }
  if (down) return res.writeHead(503).end('fora');
  return res.end('<button>Comprar</button>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const received = [];
const hook = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c)).on('end', () => (received.push(b), res.writeHead(204).end()));
});
await new Promise((r) => hook.listen(0, '127.0.0.1', r));

const adminKey = 'chave-de-teste-com-16+';
const store = createMonitorStore(':memory:');
const scheduler = createScheduler(store, { log: { error() {} } });
const server = createUptimeServer({ store, scheduler, adminKey, corsOrigins: ['http://localhost:3000'] });
server.listen(0, '127.0.0.1', () => console.log(`SITE=http://127.0.0.1:${site.address().port}\nHOOK=http://127.0.0.1:${hook.address().port}\nADMIN_KEY=${adminKey}\nPORT=${server.address().port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
