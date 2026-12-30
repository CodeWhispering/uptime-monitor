/**
 * Roda as checagens na hora certa. Cada monitor tem o próximo horário no banco; a cada
 * `tickMs` o agendador pega os que venceram e checa (no máximo `concurrency` ao mesmo tempo).
 * Um monitor nunca é checado duas vezes ao mesmo tempo.
 */
import { notify } from './alerts.js';
import { runCheck } from './checker.js';

export function createScheduler(store, { check = runCheck, tickMs = 5000, concurrency = 8, notifyFn = notify, publicUrl = '', log = console } = {}) {
  const running = new Set();
  let timer = null;

  async function checkOne(monitor) {
    if (running.has(monitor.id)) return null;
    running.add(monitor.id);
    try {
      const result = await check(monitor);
      const events = store.recordCheck(monitor.id, result);
      if (events.length) await notifyFn(store, events, { publicUrl });
      return { result, events };
    } catch (error) {
      log.error?.(`Falha ao checar "${monitor.name}":`, error);
      return null;
    } finally {
      running.delete(monitor.id);
    }
  }

  async function tick() {
    const free = concurrency - running.size;
    if (free <= 0) return 0;
    const due = store.due(free * 2).filter((m) => !running.has(m.id)).slice(0, free);
    await Promise.all(due.map(checkOne));
    return due.length;
  }

  return {
    tick,
    /** Checa agora (botão "Checar agora"), sem esperar o intervalo. */
    checkNow: (id) => {
      const m = store.get(id);
      return m.paused ? null : checkOne(m);
    },
    start() {
      if (timer) return;
      timer = setInterval(() => tick().catch((e) => log.error?.(e)), tickMs);
      tick().catch((e) => log.error?.(e));
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
    get running() {
      return running.size;
    },
  };
}
