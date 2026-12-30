/**
 * Monitores, checagens, incidentes e números de disponibilidade, em SQLite (node:sqlite).
 *
 * Um incidente só abre depois de N falhas seguidas ("confirmar após", padrão 2), para uma
 * oscilação isolada não acordar ninguém de madrugada. Ele começa na primeira falha da sequência
 * e fecha na primeira checagem boa. A disponibilidade é calculada pelo tempo fora do ar (a
 * duração dos incidentes), não pela proporção de checagens.
 */
import { randomBytes } from 'node:crypto';
import { openDatabase, transaction } from './db.js';
import { statusMatcher } from './checker.js';

export class ValidationError extends Error {
  constructor(details, message = 'Confira os campos destacados.') {
    super(message);
    this.details = details;
  }
}
export class NotFoundError extends Error {}

const MIGRATIONS = [
  `CREATE TABLE monitors (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     type TEXT NOT NULL CHECK (type IN ('http', 'tcp')),
     url TEXT, host TEXT, port INTEGER,
     method TEXT NOT NULL DEFAULT 'GET',
     expect_status TEXT NOT NULL DEFAULT '200-399',
     keyword TEXT, keyword_mode TEXT NOT NULL DEFAULT 'contains',
     interval_s INTEGER NOT NULL DEFAULT 60,
     timeout_ms INTEGER NOT NULL DEFAULT 10000,
     confirm INTEGER NOT NULL DEFAULT 2,
     ssl_warn_days INTEGER NOT NULL DEFAULT 14,
     public INTEGER NOT NULL DEFAULT 1,
     paused INTEGER NOT NULL DEFAULT 0,
     state TEXT NOT NULL DEFAULT 'pending',
     fail_streak INTEGER NOT NULL DEFAULT 0,
     fail_since INTEGER,
     first_check_at INTEGER, last_check_at INTEGER, next_check_at INTEGER,
     last_ms INTEGER, last_status INTEGER, last_error TEXT,
     cert_valid_to TEXT, cert_days INTEGER, cert_issuer TEXT, cert_alerted TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   );
   CREATE TABLE checks (
     id INTEGER PRIMARY KEY,
     monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
     at INTEGER NOT NULL, ok INTEGER NOT NULL, ms INTEGER, status INTEGER, error TEXT
   );
   CREATE INDEX checks_monitor_at ON checks (monitor_id, at);
   CREATE TABLE incidents (
     id INTEGER PRIMARY KEY,
     monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
     started_at INTEGER NOT NULL, confirmed_at INTEGER NOT NULL, ended_at INTEGER,
     cause TEXT NOT NULL, last_error TEXT, failed_checks INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX incidents_monitor ON incidents (monitor_id, started_at);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE deliveries (
     id INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL, monitor_id INTEGER,
     target TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT
   );`,
];

const DEFAULT_SETTINGS = { title: 'Status dos serviços', description: '', webhooks: [] };
const DAY = 86_400_000;

// ------------------------------------------------------------------ validação
const int = (v, { min, max, field, label }, errors) => {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isInteger(n) || n < min || n > max) {
    errors[field] = `${label}: um número inteiro de ${min.toLocaleString('pt-BR')} a ${max.toLocaleString('pt-BR')}.`;
    return null;
  }
  return n;
};

/** Confere e completa um monitor vindo do painel. Lança ValidationError com o erro de cada campo. */
export function normalizeMonitor(input, current = null) {
  const b = { ...(current ?? {}), ...(input ?? {}) };
  const errors = {};
  const out = {};
  out.name = String(b.name ?? '').trim();
  if (!out.name) errors.name = 'Dê um nome (ex.: "Loja virtual").';
  else if (out.name.length > 80) errors.name = 'No máximo 80 caracteres.';
  out.type = b.type === 'tcp' ? 'tcp' : 'http';
  if (out.type === 'http') {
    const url = String(b.url ?? '').trim();
    let parsed = null;
    try {
      parsed = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`);
    } catch {
      parsed = null;
    }
    if (!url) errors.url = 'Informe o endereço (ex.: https://minhaloja.com.br).';
    else if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) errors.url = 'Endereço inválido. Use http:// ou https://.';
    else if (parsed.username || parsed.password) errors.url = 'Não coloque usuário e senha no endereço.';
    out.url = parsed ? parsed.href : url;
    out.method = ['GET', 'HEAD'].includes(String(b.method).toUpperCase()) ? String(b.method).toUpperCase() : 'GET';
    out.expectStatus = String(b.expectStatus ?? '200-399').trim() || '200-399';
    try {
      statusMatcher(out.expectStatus);
    } catch (error) {
      errors.expectStatus = error.message;
    }
    out.keyword = String(b.keyword ?? '').trim().slice(0, 200) || null;
    out.keywordMode = b.keywordMode === 'absent' ? 'absent' : 'contains';
    if (out.keyword && out.method === 'HEAD') errors.keyword = 'Para procurar uma palavra, use o método GET (HEAD não traz a página).';
    out.sslWarnDays = int(b.sslWarnDays ?? 14, { min: 0, max: 90, field: 'sslWarnDays', label: 'Aviso do certificado' }, errors);
    out.host = null;
    out.port = null;
  } else {
    out.host = String(b.host ?? '').trim();
    if (!out.host) errors.host = 'Informe o servidor (ex.: db.minhaempresa.com.br).';
    else if (!/^[a-z0-9.-]+$|^\[?[0-9a-f:]+\]?$/i.test(out.host)) errors.host = 'Servidor inválido (só o nome ou o IP, sem http://).';
    out.port = int(b.port, { min: 1, max: 65_535, field: 'port', label: 'Porta' }, errors);
    Object.assign(out, { url: null, method: 'GET', expectStatus: '200-399', keyword: null, keywordMode: 'contains', sslWarnDays: 0 });
  }
  out.intervalS = int(b.intervalS ?? 60, { min: 20, max: 3600, field: 'intervalS', label: 'Intervalo' }, errors);
  out.timeoutMs = int(b.timeoutMs ?? 10_000, { min: 1000, max: 60_000, field: 'timeoutMs', label: 'Tempo limite' }, errors);
  out.confirm = int(b.confirm ?? 2, { min: 1, max: 10, field: 'confirm', label: 'Confirmar após' }, errors);
  out.public = b.public !== false;
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return out;
}

export function normalizeWebhook(input) {
  const errors = {};
  const url = String(input?.url ?? '').trim();
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (!parsed || !['https:', 'http:'].includes(parsed.protocol)) errors.url = 'Endereço do webhook inválido (https://…).';
  const events = (Array.isArray(input?.events) ? input.events : ['down', 'up', 'ssl']).filter((e) => ['down', 'up', 'ssl'].includes(e));
  if (!events.length) errors.events = 'Escolha pelo menos um evento.';
  const name = String(input?.name ?? '').trim().slice(0, 60) || (parsed ? parsed.hostname : 'Webhook');
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { id: input?.id && /^[\w-]{4,40}$/.test(input.id) ? input.id : `w-${randomBytes(4).toString('hex')}`, name, url: parsed.href, events };
}

// ------------------------------------------------------------------ conversões
const toMonitor = (r) =>
  r && {
    id: r.id,
    name: r.name,
    type: r.type,
    url: r.url,
    host: r.host,
    port: r.port,
    method: r.method,
    expectStatus: r.expect_status,
    keyword: r.keyword,
    keywordMode: r.keyword_mode,
    intervalS: r.interval_s,
    timeoutMs: r.timeout_ms,
    confirm: r.confirm,
    sslWarnDays: r.ssl_warn_days,
    public: Boolean(r.public),
    paused: Boolean(r.paused),
    state: r.paused ? 'paused' : r.state,
    failStreak: r.fail_streak,
    lastCheckAt: r.last_check_at && new Date(r.last_check_at).toISOString(),
    nextCheckAt: r.next_check_at && new Date(r.next_check_at).toISOString(),
    lastMs: r.last_ms,
    lastStatus: r.last_status,
    lastError: r.last_error,
    cert: r.cert_valid_to ? { validTo: r.cert_valid_to, daysLeft: r.cert_days, issuer: r.cert_issuer } : null,
    createdAt: new Date(r.created_at).toISOString(),
  };
const toIncident = (r, name) =>
  r && {
    id: r.id,
    monitorId: r.monitor_id,
    monitor: name ?? r.name,
    startedAt: new Date(r.started_at).toISOString(),
    confirmedAt: new Date(r.confirmed_at).toISOString(),
    endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
    durationMs: (r.ended_at ?? null) === null ? null : r.ended_at - r.started_at,
    cause: r.cause,
    lastError: r.last_error,
    failedChecks: r.failed_checks,
  };

/** Onde o monitor aponta, para mostrar ("minhaloja.com.br", "db:5432"). */
export const targetOf = (m) => (m.type === 'tcp' ? `${m.host}:${m.port}` : m.url);

// ------------------------------------------------------------------ o armazenamento
/**
 * @param {string} file arquivo do banco (ou ":memory:")
 * @param {{ now?: () => number }} [o]
 */
export function createMonitorStore(file, { now = () => Date.now() } = {}) {
  const db = openDatabase(file, MIGRATIONS);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);

  function getRow(id) {
    const r = one('SELECT * FROM monitors WHERE id = ?', Number(id));
    if (!r) throw new NotFoundError('Monitor não encontrado.');
    return r;
  }

  // ------------------------------------------------------------ monitores
  function create(input) {
    const m = normalizeMonitor(input);
    const t = now();
    const r = run(
      `INSERT INTO monitors (name, type, url, host, port, method, expect_status, keyword, keyword_mode, interval_s, timeout_ms, confirm, ssl_warn_days, public, next_check_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      m.name, m.type, m.url, m.host, m.port, m.method, m.expectStatus, m.keyword, m.keywordMode, m.intervalS, m.timeoutMs, m.confirm, m.sslWarnDays, m.public ? 1 : 0, t, t, t,
    );
    return get(Number(r.lastInsertRowid));
  }

  function update(id, input) {
    const current = toMonitor(getRow(id));
    const m = normalizeMonitor(input, current);
    const targetChanged = targetOf(m) !== targetOf(current) || m.type !== current.type;
    run(
      `UPDATE monitors SET name = ?, type = ?, url = ?, host = ?, port = ?, method = ?, expect_status = ?, keyword = ?, keyword_mode = ?, interval_s = ?, timeout_ms = ?,
         confirm = ?, ssl_warn_days = ?, public = ?, updated_at = ?, next_check_at = ?${targetChanged ? ", cert_valid_to = NULL, cert_days = NULL, cert_issuer = NULL, cert_alerted = NULL" : ''}
       WHERE id = ?`,
      m.name, m.type, m.url, m.host, m.port, m.method, m.expectStatus, m.keyword, m.keywordMode, m.intervalS, m.timeoutMs, m.confirm, m.sslWarnDays, m.public ? 1 : 0, now(), now(), Number(id),
    );
    return get(id);
  }

  function remove(id) {
    getRow(id);
    run('DELETE FROM monitors WHERE id = ?', Number(id));
  }

  /** Pausar fecha um incidente aberto (não faz sentido ficar "fora do ar" enquanto ninguém olha). */
  function setPaused(id, paused) {
    const r = getRow(id);
    transaction(db, () => {
      if (paused && r.state === 'down') run('UPDATE incidents SET ended_at = ? WHERE monitor_id = ? AND ended_at IS NULL', now(), r.id);
      run("UPDATE monitors SET paused = ?, state = CASE WHEN ? THEN 'pending' ELSE state END, fail_streak = 0, fail_since = NULL, next_check_at = ? WHERE id = ?", paused ? 1 : 0, paused ? 1 : 0, now(), r.id);
    });
    return get(id);
  }

  function get(id) {
    const m = toMonitor(getRow(id));
    return { ...m, ...summary(m.id) };
  }

  /** Lista para o painel: estado, últimas checagens (para o gráfico pequeno) e disponibilidade. */
  function list() {
    return all('SELECT * FROM monitors ORDER BY name COLLATE NOCASE').map((r) => {
      const m = toMonitor(r);
      return { ...m, ...summary(m.id), recent: all('SELECT at, ok, ms FROM (SELECT at, ok, ms FROM checks WHERE monitor_id = ? ORDER BY at DESC LIMIT 40) ORDER BY at', m.id).map((c) => ({ at: new Date(c.at).toISOString(), ok: Boolean(c.ok), ms: c.ms })) };
    });
  }

  function due(limit = 50) {
    return all('SELECT * FROM monitors WHERE paused = 0 AND (next_check_at IS NULL OR next_check_at <= ?) ORDER BY next_check_at LIMIT ?', now(), limit).map(toMonitor);
  }

  // ------------------------------------------------------------ resultado de uma checagem
  /**
   * Grava a checagem e atualiza o estado. Devolve os eventos que viram alerta:
   * { type: 'down' | 'up' | 'ssl', monitor, incident? }.
   */
  function recordCheck(id, result, at = now()) {
    return transaction(db, () => {
      const r = getRow(id);
      if (r.paused) return [];
      const events = [];
      run('INSERT INTO checks (monitor_id, at, ok, ms, status, error) VALUES (?, ?, ?, ?, ?, ?)', r.id, at, result.ok ? 1 : 0, result.ms ?? null, result.status ?? null, result.ok ? null : String(result.error ?? 'falhou').slice(0, 300));
      let state = r.state;
      let streak = result.ok ? 0 : r.fail_streak + 1;
      let since = result.ok ? null : (r.fail_since ?? at);
      if (!result.ok) {
        const open = one('SELECT * FROM incidents WHERE monitor_id = ? AND ended_at IS NULL', r.id);
        if (open) run('UPDATE incidents SET failed_checks = failed_checks + 1, last_error = ? WHERE id = ?', result.error ?? null, open.id);
        else if (streak >= r.confirm) {
          const inc = run('INSERT INTO incidents (monitor_id, started_at, confirmed_at, cause, last_error, failed_checks) VALUES (?, ?, ?, ?, ?, ?)', r.id, since, at, String(result.error ?? 'falhou').slice(0, 300), result.error ?? null, streak);
          state = 'down';
          events.push({ type: 'down', incident: toIncident(one('SELECT * FROM incidents WHERE id = ?', Number(inc.lastInsertRowid)), r.name) });
        }
      } else {
        const open = one('SELECT * FROM incidents WHERE monitor_id = ? AND ended_at IS NULL', r.id);
        if (open) {
          run('UPDATE incidents SET ended_at = ? WHERE id = ?', at, open.id);
          events.push({ type: 'up', incident: toIncident(one('SELECT * FROM incidents WHERE id = ?', open.id), r.name) });
        }
        state = 'up';
        streak = 0;
        since = null;
      }
      // certificado TLS: avisa uma vez por certificado (renovou, avisa de novo quando chegar a hora do novo)
      const cert = result.cert;
      let certAlerted = r.cert_alerted;
      if (cert && r.ssl_warn_days > 0 && cert.daysLeft <= r.ssl_warn_days && r.cert_alerted !== cert.validTo) {
        certAlerted = cert.validTo;
        events.push({ type: 'ssl', cert });
      }
      run(
        `UPDATE monitors SET state = ?, fail_streak = ?, fail_since = ?, first_check_at = COALESCE(first_check_at, ?), last_check_at = ?, next_check_at = ?,
           last_ms = ?, last_status = ?, last_error = ?, cert_valid_to = COALESCE(?, cert_valid_to), cert_days = COALESCE(?, cert_days), cert_issuer = COALESCE(?, cert_issuer), cert_alerted = ?
         WHERE id = ?`,
        state, streak, since, at, at, at + r.interval_s * 1000, result.ms ?? null, result.status ?? null, result.ok ? null : (result.error ?? null),
        cert?.validTo ?? null, cert?.daysLeft ?? null, cert?.issuer ?? null, certAlerted, r.id,
      );
      const monitor = toMonitor(getRow(r.id));
      return events.map((e) => ({ ...e, monitor }));
    });
  }

  // ------------------------------------------------------------ números
  /** Disponibilidade entre from e to: 1 - (tempo em incidentes / tempo monitorado). */
  function uptime(id, from, to = now()) {
    const r = one('SELECT first_check_at, created_at FROM monitors WHERE id = ?', id);
    if (!r?.first_check_at) return null;
    const start = Math.max(from, r.first_check_at);
    if (to <= start) return null;
    const rows = all('SELECT started_at, ended_at FROM incidents WHERE monitor_id = ? AND started_at < ? AND (ended_at IS NULL OR ended_at > ?)', id, to, start);
    let down = 0;
    for (const i of rows) down += Math.min(i.ended_at ?? to, to) - Math.max(i.started_at, start);
    return Math.max(0, 1 - down / (to - start));
  }

  function responseStats(id, from, to = now()) {
    const rows = all('SELECT ms FROM checks WHERE monitor_id = ? AND at >= ? AND at <= ? AND ok = 1 AND ms IS NOT NULL ORDER BY ms', id, from, to);
    if (!rows.length) return { avg: null, p95: null, min: null, max: null, count: 0 };
    const ms = rows.map((x) => x.ms);
    return { avg: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length), p95: ms[Math.min(ms.length - 1, Math.ceil(ms.length * 0.95) - 1)], min: ms[0], max: ms.at(-1), count: ms.length };
  }

  function summary(id) {
    const t = now();
    const open = one('SELECT * FROM incidents WHERE monitor_id = ? AND ended_at IS NULL', id);
    return {
      uptime: { h24: uptime(id, t - DAY, t), d7: uptime(id, t - 7 * DAY, t), d30: uptime(id, t - 30 * DAY, t), d90: uptime(id, t - 90 * DAY, t) },
      response24h: responseStats(id, t - DAY, t),
      openIncident: open ? toIncident(open) : null,
    };
  }

  /** Série do tempo de resposta (média e máximo por faixa) e falhas, para o gráfico do monitor. */
  function series(id, range = '24h') {
    getRow(id);
    const spans = { '24h': [DAY, 15 * 60_000], '7d': [7 * DAY, 2 * 3600_000], '30d': [30 * DAY, 6 * 3600_000] };
    const [span, step] = spans[range] ?? spans['24h'];
    const t = now();
    const from = Math.floor((t - span) / step) * step;
    // node:sqlite manda números do JS como REAL: o CAST garante a divisão inteira (a faixa certa)
    const rows = all(
      `SELECT (at - CAST(? AS INTEGER)) / CAST(? AS INTEGER) AS b, COUNT(*) AS n, SUM(ok) AS good, AVG(CASE WHEN ok = 1 THEN ms END) AS avg, MAX(CASE WHEN ok = 1 THEN ms END) AS max
       FROM checks WHERE monitor_id = ? AND at >= ? GROUP BY b ORDER BY b`,
      from, step, id, from,
    );
    const byBucket = new Map(rows.map((x) => [Number(x.b), x]));
    const buckets = [];
    for (let b = 0; from + b * step <= t; b += 1) {
      const x = byBucket.get(b);
      buckets.push({ at: new Date(from + b * step).toISOString(), checks: x?.n ?? 0, failed: x ? x.n - x.good : 0, avg: x?.avg === null || x?.avg === undefined ? null : Math.round(x.avg), max: x?.max ?? null });
    }
    return { range, stepMs: step, buckets };
  }

  /** Uma barra por dia (hora local do servidor): disponibilidade e incidentes do dia. */
  function daily(id, days = 90) {
    const r = one('SELECT first_check_at FROM monitors WHERE id = ?', id);
    const t = now();
    const today = new Date(t);
    today.setHours(0, 0, 0, 0);
    const out = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const start = new Date(today);
      start.setDate(today.getDate() - i);
      const end = new Date(start);
      end.setDate(start.getDate() + 1);
      const from = start.getTime();
      const to = Math.min(end.getTime(), t);
      const hasData = r?.first_check_at && r.first_check_at < to;
      const incidents = hasData ? one('SELECT COUNT(*) AS n FROM incidents WHERE monitor_id = ? AND started_at < ? AND (ended_at IS NULL OR ended_at > ?)', id, to, from).n : 0;
      out.push({ date: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`, uptime: hasData ? uptime(id, from, to) : null, incidents });
    }
    return out;
  }

  function checks(id, { limit = 50, failedOnly = false } = {}) {
    getRow(id);
    return all(`SELECT at, ok, ms, status, error FROM checks WHERE monitor_id = ?${failedOnly ? ' AND ok = 0' : ''} ORDER BY at DESC LIMIT ?`, id, limit).map((c) => ({ at: new Date(c.at).toISOString(), ok: Boolean(c.ok), ms: c.ms, status: c.status, error: c.error }));
  }

  function incidents({ monitorId = null, limit = 50 } = {}) {
    const rows = monitorId
      ? all('SELECT i.*, m.name FROM incidents i JOIN monitors m ON m.id = i.monitor_id WHERE i.monitor_id = ? ORDER BY i.started_at DESC LIMIT ?', Number(monitorId), limit)
      : all('SELECT i.*, m.name FROM incidents i JOIN monitors m ON m.id = i.monitor_id ORDER BY i.started_at DESC LIMIT ?', limit);
    return rows.map((r) => toIncident(r));
  }

  // ------------------------------------------------------------ página pública
  function publicStatus() {
    const s = getSettings();
    const monitors = all('SELECT * FROM monitors WHERE public = 1 ORDER BY name COLLATE NOCASE').map(toMonitor);
    const items = monitors.map((m) => ({ id: m.id, name: m.name, state: m.state, uptime90: uptime(m.id, now() - 90 * DAY), days: daily(m.id, 90) }));
    const down = items.filter((x) => x.state === 'down').length;
    const ids = monitors.map((m) => m.id);
    const recent = ids.length
      ? all(`SELECT i.*, m.name FROM incidents i JOIN monitors m ON m.id = i.monitor_id WHERE i.monitor_id IN (${ids.map(() => '?').join(',')}) AND i.started_at >= ? ORDER BY i.started_at DESC LIMIT 20`, ...ids, now() - 30 * DAY).map((r) => {
          // a página pública não mostra o erro técnico nem o endereço: só o que aconteceu e quando
          const { lastError, cause, ...rest } = toIncident(r);
          return rest;
        })
      : [];
    return { title: s.title, description: s.description, overall: !items.length ? 'empty' : down === 0 ? 'up' : down === items.length ? 'down' : 'partial', monitors: items, incidents: recent, updatedAt: new Date(now()).toISOString() };
  }

  // ------------------------------------------------------------ configurações e entregas
  function getSettings() {
    const out = { ...DEFAULT_SETTINGS };
    for (const r of all('SELECT key, value FROM settings')) out[r.key] = JSON.parse(r.value);
    return out;
  }
  function saveSettings(patch) {
    const errors = {};
    const next = {};
    if (patch.title !== undefined) {
      next.title = String(patch.title).trim().slice(0, 80);
      if (!next.title) errors.title = 'Dê um título para a página de status.';
    }
    if (patch.description !== undefined) next.description = String(patch.description).trim().slice(0, 300);
    if (patch.webhooks !== undefined) {
      if (!Array.isArray(patch.webhooks) || patch.webhooks.length > 10) errors.webhooks = 'No máximo 10 webhooks.';
      else {
        try {
          next.webhooks = patch.webhooks.map(normalizeWebhook);
        } catch (error) {
          if (!(error instanceof ValidationError)) throw error;
          Object.assign(errors, Object.fromEntries(Object.entries(error.details).map(([k, v]) => [`webhooks.${k}`, v])));
        }
      }
    }
    if (Object.keys(errors).length) throw new ValidationError(errors);
    transaction(db, () => {
      for (const [k, v] of Object.entries(next)) run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v));
    });
    return getSettings();
  }
  function logDelivery({ event, monitorId = null, target, ok, detail = null }) {
    run('INSERT INTO deliveries (at, event, monitor_id, target, ok, detail) VALUES (?, ?, ?, ?, ?, ?)', now(), event, monitorId, target, ok ? 1 : 0, detail ? String(detail).slice(0, 300) : null);
    run('DELETE FROM deliveries WHERE id <= (SELECT id FROM deliveries ORDER BY id DESC LIMIT 1 OFFSET 200)');
  }
  const deliveries = (limit = 30) => all('SELECT d.*, m.name FROM deliveries d LEFT JOIN monitors m ON m.id = d.monitor_id ORDER BY d.id DESC LIMIT ?', limit).map((d) => ({ at: new Date(d.at).toISOString(), event: d.event, monitor: d.name, target: d.target, ok: Boolean(d.ok), detail: d.detail }));

  /** Apaga checagens mais antigas que `days` (os incidentes ficam). */
  function prune(days = 90) {
    return Number(run('DELETE FROM checks WHERE at < ?', now() - days * DAY).changes);
  }

  const overview = () => {
    const rows = all('SELECT state, paused FROM monitors');
    const count = (s) => rows.filter((r) => (r.paused ? 'paused' : r.state) === s).length;
    return { total: rows.length, up: count('up'), down: count('down'), pending: count('pending'), paused: count('paused'), openIncidents: one('SELECT COUNT(*) AS n FROM incidents WHERE ended_at IS NULL').n };
  };

  return { db, create, update, remove, setPaused, get, list, due, recordCheck, uptime, responseStats, series, daily, checks, incidents, publicStatus, getSettings, saveSettings, logDelivery, deliveries, prune, overview, close: () => db.close() };
}
