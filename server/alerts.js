/**
 * Avisos por webhook: Discord e Slack recebem a mensagem no formato deles; qualquer outro
 * endereço recebe um JSON com o evento (para n8n, Zapier, Make, um bot próprio…).
 * Cada envio fica registrado (deu certo ou o motivo da falha) para aparecer no painel.
 */
import { targetOf } from './monitors.js';

const fmtDuration = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
};
export { fmtDuration };

/** Texto do aviso, em português. */
export function message(event, { publicUrl = '' } = {}) {
  const m = event.monitor;
  const where = targetOf(m);
  const link = publicUrl ? `\n${publicUrl}/#/monitor/${m.id}` : '';
  if (event.type === 'down') return `🔴 ${m.name} está FORA DO AR (${where})\nMotivo: ${event.incident.cause}\nDesde ${new Date(event.incident.startedAt).toLocaleString('pt-BR', { timeZone: process.env.TZ || 'America/Sao_Paulo' })}${link}`;
  if (event.type === 'up') return `🟢 ${m.name} voltou (${where})\nFicou fora do ar por ${fmtDuration(event.incident.durationMs)}${link}`;
  if (event.type === 'ssl') return `🟠 O certificado TLS de ${m.name} vence em ${event.cert.daysLeft} dia(s) (${new Date(event.cert.validTo).toLocaleDateString('pt-BR')}). Renove para o site não aparecer como "não seguro".${link}`;
  return `${m.name}: ${event.type}`;
}

/** Corpo do pedido conforme o destino. */
export function payload(url, event, text) {
  const host = new URL(url).hostname;
  if (/(^|\.)discord(app)?\.com$/.test(host)) return { content: text };
  if (host === 'hooks.slack.com') return { text };
  return {
    event: event.type,
    text,
    monitor: { id: event.monitor.id, name: event.monitor.name, target: targetOf(event.monitor), state: event.monitor.state },
    incident: event.incident ?? null,
    cert: event.cert ?? null,
    at: new Date().toISOString(),
  };
}

/**
 * Manda os eventos para os webhooks que assinam cada tipo. Não lança: registra cada entrega.
 * @param {ReturnType<import('./monitors.js').createMonitorStore>} store
 */
export async function notify(store, events, { fetchFn = fetch, publicUrl = '', timeoutMs = 8000 } = {}) {
  const hooks = store.getSettings().webhooks;
  const jobs = [];
  for (const e of events) {
    const text = message(e, { publicUrl });
    for (const w of hooks.filter((h) => h.events.includes(e.type))) {
      jobs.push(
        (async () => {
          try {
            const res = await fetchFn(w.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Pulso/1.0' }, body: JSON.stringify(payload(w.url, e, text)), signal: AbortSignal.timeout(timeoutMs) });
            store.logDelivery({ event: e.type, monitorId: e.monitor.id, target: w.name, ok: res.ok, detail: res.ok ? `HTTP ${res.status}` : `HTTP ${res.status}: o destino recusou` });
          } catch (error) {
            store.logDelivery({ event: e.type, monitorId: e.monitor.id, target: w.name, ok: false, detail: error.name === 'TimeoutError' ? 'sem resposta do destino' : `falha de rede (${error.cause?.code ?? error.message})` });
          }
        })(),
      );
    }
  }
  await Promise.all(jobs);
  return jobs.length;
}
