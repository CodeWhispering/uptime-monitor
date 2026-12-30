import '@fontsource/manrope/400.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/800.css';
import '@fontsource/martian-mono/400.css';
import './style.css';

import { ApiError, forgetKey, get, onKeyNeeded, request } from './lib/api.js';
import { $, $$, closeDialog, errorText, fail, fill, fullTime, h, openDialog, relTime, showFieldErrors, toast } from './lib/dom.js';
import { STATE, dayBars, duration, ms, pct, stateBadge } from './lib/view.js';

const REFRESH_MS = 20_000;
let refreshTimer = null;
const targetOf = (m) => (m.type === 'tcp' ? `${m.host}:${m.port}` : m.url.replace(/^https?:\/\//, '').replace(/\/$/, ''));

// ------------------------------------------------------------------ chave de administrador
onKeyNeeded(
  (message) =>
    new Promise((resolve) => {
      const form = h(
        'form',
        { class: 'form', onsubmit: (e) => (e.preventDefault(), closeDialog(), resolve(new FormData(form).get('key').trim() || null)) },
        h('h2', {}, 'Chave de administrador'),
        h('p', { class: 'muted' }, 'Este Pulso está protegido. Informe a ADMIN_KEY configurada no servidor.'),
        message ? h('p', { class: 'error', role: 'alert' }, message) : '',
        h('label', { class: 'field' }, h('span', {}, 'Chave'), h('input', { name: 'key', type: 'password', autocomplete: 'current-password', required: true, id: 'admin-key' })),
        h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => (closeDialog(), resolve(null)) }, 'Cancelar'), h('button', { class: 'btn' }, 'Entrar')),
      );
      openDialog(form);
      $('#admin-key').focus();
    }),
);

// ------------------------------------------------------------------ gráfico pequeno das últimas checagens
function recentBars(recent) {
  if (!recent?.length) return h('span', { class: 'muted small' }, 'sem checagens ainda');
  const max = Math.max(...recent.map((c) => c.ms ?? 0), 1);
  return h(
    'span',
    { class: 'recent', role: 'img', 'aria-label': `Últimas ${recent.length} checagens: ${recent.filter((c) => !c.ok).length} com falha` },
    recent.map((c) => h('i', { class: c.ok ? 'ok' : 'bad', style: { height: `${c.ok ? Math.max(15, (c.ms / max) * 100) : 100}%` }, title: `${fullTime(c.at)} · ${c.ok ? ms(c.ms) : 'falhou'}` })),
  );
}

// ------------------------------------------------------------------ lista de monitores
async function showList(main) {
  const [{ monitors }, ov] = await Promise.all([get('/api/monitors'), get('/api/overview')]);
  const row = (m) =>
    h(
      'li',
      { class: `mon mon--${m.state}`, dataset: { id: m.id } },
      h('a', { class: 'mon__link', href: `#/monitor/${m.id}` }, h('span', { class: 'mon__name' }, m.name), h('span', { class: 'mon__target mono' }, targetOf(m))),
      stateBadge(m.state),
      h('span', { class: 'mon__why small' }, m.state === 'down' ? `${m.openIncident?.cause ?? m.lastError} · há ${duration(Date.now() - Date.parse(m.openIncident?.startedAt ?? m.lastCheckAt))}` : m.lastCheckAt ? `checado ${relTime(m.lastCheckAt)}` : 'ainda não checado'),
      recentBars(m.recent),
      h('span', { class: 'mon__num' }, h('b', {}, pct(m.uptime.d30)), h('small', {}, '30 dias')),
      h('span', { class: 'mon__num' }, h('b', {}, ms(m.response24h.avg)), h('small', {}, 'média 24 h')),
    );
  fill(
    main,
    h(
      'header',
      { class: 'page__head' },
      h('div', {}, h('h1', {}, 'Monitores'), h('p', { class: 'muted', id: 'overview' }, `${ov.total} monitor(es) · ${ov.up} no ar · ${ov.down} fora do ar${ov.paused ? ` · ${ov.paused} pausado(s)` : ''}`)),
      h('button', { type: 'button', class: 'btn', id: 'new-monitor', onclick: () => monitorForm() }, '+ Novo monitor'),
    ),
    ov.down ? h('p', { class: 'alert', role: 'alert' }, h('b', {}, `${ov.down} fora do ar agora: `), monitors.filter((m) => m.state === 'down').map((m) => m.name).join(', ')) : '',
    monitors.length
      ? h('ul', { class: 'mons', id: 'monitors' }, [...monitors].sort((a, b) => (a.state === 'down' ? -1 : 0) - (b.state === 'down' ? -1 : 0)).map(row))
      : h('div', { class: 'empty' }, h('h2', {}, 'Nenhum monitor ainda'), h('p', {}, 'Cadastre o endereço do seu site, da sua API ou a porta do seu banco. O Pulso checa a cada minuto e avisa quando cair.'), h('button', { type: 'button', class: 'btn', onclick: () => monitorForm() }, 'Criar o primeiro monitor')),
  );
}

// ------------------------------------------------------------------ formulário de monitor
function monitorForm(current = null) {
  const m = current ?? { type: 'http', intervalS: 60, timeoutMs: 10_000, confirm: 2, expectStatus: '200-399', method: 'GET', keywordMode: 'contains', sslWarnDays: 14, public: true };
  const field = (name, label, control, hint) => h('label', { class: 'field', dataset: { for: name } }, h('span', {}, label), control, hint ? h('small', { class: 'muted' }, hint) : '', h('small', { class: 'error', 'data-error': name }));
  const input = (name, attrs = {}) => h('input', { name, value: m[name] ?? '', autocomplete: 'off', ...attrs });
  const typeSel = h('select', { name: 'type', onchange: () => toggle() }, h('option', { value: 'http', selected: m.type === 'http' }, 'Site ou API (HTTP/HTTPS)'), h('option', { value: 'tcp', selected: m.type === 'tcp' }, 'Porta TCP (banco, e-mail, SSH…)'));
  const httpBox = h(
    'div',
    { class: 'form__group', id: 'http-fields' },
    field('url', 'Endereço', input('url', { placeholder: 'https://minhaloja.com.br', inputmode: 'url' })),
    h(
      'div',
      { class: 'row' },
      field('expectStatus', 'Status esperado', input('expectStatus', { placeholder: '200-399' }), 'Ex.: 200-299 ou 200,301'),
      field('method', 'Método', h('select', { name: 'method' }, ['GET', 'HEAD'].map((x) => h('option', { value: x, selected: m.method === x }, x)))),
    ),
    h(
      'div',
      { class: 'row' },
      field('keyword', 'Palavra na página (opcional)', input('keyword', { placeholder: 'Comprar' })),
      field('keywordMode', 'A palavra deve', h('select', { name: 'keywordMode' }, h('option', { value: 'contains', selected: m.keywordMode !== 'absent' }, 'aparecer'), h('option', { value: 'absent', selected: m.keywordMode === 'absent' }, 'não aparecer'))),
    ),
    field('sslWarnDays', 'Avisar quando o certificado TLS vencer em (dias)', input('sslWarnDays', { type: 'number', min: 0, max: 90 }), '0 desliga o aviso.'),
  );
  const tcpBox = h('div', { class: 'row', id: 'tcp-fields' }, field('host', 'Servidor', input('host', { placeholder: 'db.minhaempresa.com.br' })), field('port', 'Porta', input('port', { type: 'number', min: 1, max: 65535, placeholder: '5432' })));
  const toggle = () => {
    httpBox.hidden = typeSel.value !== 'http';
    tcpBox.hidden = typeSel.value !== 'tcp';
  };
  const form = h(
    'form',
    {
      class: 'form',
      id: 'monitor-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const d = Object.fromEntries(new FormData(form));
        const body = { name: d.name, type: d.type, intervalS: Number(d.intervalS), timeoutMs: Math.round(Number(d.timeoutS) * 1000), confirm: Number(d.confirm), public: form.elements.public.checked };
        if (d.type === 'http') Object.assign(body, { url: d.url, expectStatus: d.expectStatus, method: d.method, keyword: d.keyword, keywordMode: d.keywordMode, sslWarnDays: Number(d.sslWarnDays) });
        else Object.assign(body, { host: d.host, port: d.port === '' ? '' : Number(d.port) });
        const btn = $('button[type="submit"]', form);
        btn.disabled = true;
        btn.textContent = current ? 'Salvando…' : 'Criando e checando…';
        try {
          const { data } = await request(current ? `/api/monitors/${current.id}` : '/api/monitors', { method: current ? 'PUT' : 'POST', body });
          closeDialog();
          toast(current ? 'Monitor salvo.' : `"${data.name}" criado: ${data.state === 'up' ? 'está no ar' : data.lastError ? `primeira checagem falhou (${data.lastError})` : 'checando'}.`);
          if (current) route();
          else location.hash = `#/monitor/${data.id}`;
        } catch (error) {
          if (error instanceof ApiError && error.details?.timeoutMs) error.details.timeoutS = error.details.timeoutMs.replace(/1\.000 a 60\.000/, '1 a 60').replace('Tempo limite', 'Tempo limite (s)');
          if (!showFieldErrors(form, error)) $('[data-error="form"]', form).textContent = errorText(error);
          btn.disabled = false;
          btn.textContent = current ? 'Salvar' : 'Criar monitor';
        }
      },
    },
    h('h2', {}, current ? `Editar "${current.name}"` : 'Novo monitor'),
    field('name', 'Nome', input('name', { placeholder: 'Loja virtual', maxlength: 80, required: true })),
    field('type', 'O que checar', typeSel),
    httpBox,
    tcpBox,
    h(
      'div',
      { class: 'row row--3' },
      field('intervalS', 'Checar a cada', h('select', { name: 'intervalS' }, [[30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min'], [600, '10 min'], [1800, '30 min'], [3600, '1 h']].map(([v, l]) => h('option', { value: v, selected: m.intervalS === v }, l)))),
      field('timeoutS', 'Tempo limite (s)', h('input', { name: 'timeoutS', type: 'number', min: 1, max: 60, value: Math.round((m.timeoutMs ?? 10_000) / 1000) })),
      field('confirm', 'Alarmar após', h('select', { name: 'confirm' }, [1, 2, 3, 5].map((v) => h('option', { value: v, selected: m.confirm === v }, `${v} falha${v > 1 ? 's seguidas' : ''}`)))),
    ),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'public', checked: m.public !== false }), 'Mostrar na página de status pública'),
    h('p', { class: 'error', 'data-error': 'form', role: 'alert' }),
    h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn btn--ghost', onclick: closeDialog }, 'Cancelar'), h('button', { type: 'submit', class: 'btn' }, current ? 'Salvar' : 'Criar monitor')),
  );
  toggle();
  openDialog(form);
  form.elements.name.focus();
}

// ------------------------------------------------------------------ gráfico do tempo de resposta
function responseChart(series) {
  const W = 1100;
  const H = 260;
  const pad = { l: 64, r: 12, t: 12, b: 28 };
  const pts = series.buckets;
  const maxV = Math.max(10, ...pts.map((b) => b.max ?? 0));
  const step = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((s) => maxV / s <= 4) ?? 10_000;
  const top = Math.ceil(maxV / step) * step;
  const x = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - v / top) * (H - pad.t - pad.b);
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `Tempo de resposta médio, ${series.range}` });
  for (let v = 0; v <= top; v += step) {
    svg.append(el('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }), el('text', { x: pad.l - 8, y: y(v), class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'central' }, `${v.toLocaleString('pt-BR')} ms`));
  }
  // linha da média, interrompida onde não houve checagem boa
  let d = '';
  pts.forEach((b, i) => {
    if (b.avg === null) return;
    d += `${d && pts[i - 1]?.avg !== null && pts[i - 1]?.avg !== undefined ? 'L' : 'M'}${x(i).toFixed(1)},${y(b.avg).toFixed(1)}`;
  });
  svg.append(el('path', { d, class: 'line' }));
  // falhas: marca vermelha no pé do gráfico
  const fmt = (iso) => new Date(iso).toLocaleString('pt-BR', series.range === '24h' ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit' });
  const colW = (W - pad.l - pad.r) / Math.max(1, pts.length - 1);
  pts.forEach((b, i) => {
    if (b.failed) svg.append(el('rect', { x: x(i) - Math.max(1.5, colW / 2) / 2, y: H - pad.b - 6, width: Math.max(1.5, colW / 2), height: 6, class: 'failmark' }));
    const g = el('g', { class: 'hover' });
    g.append(el('title', {}, `${fmt(b.at)} · ${b.checks ? `média ${ms(b.avg)}, máx. ${ms(b.max)}${b.failed ? ` · ${b.failed} falha(s)` : ''}` : 'sem checagens'}`), el('rect', { x: x(i) - colW / 2, y: pad.t, width: colW, height: H - pad.t - pad.b, class: 'hit' }));
    if (b.avg !== null) g.append(el('circle', { cx: x(i), cy: y(b.avg), r: 4, class: 'dot' }));
    svg.append(g);
  });
  for (const i of [0, Math.floor(pts.length / 2), pts.length - 1]) svg.append(el('text', { x: x(i), y: H - 6, class: 'tick', 'text-anchor': i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle' }, fmt(pts[i].at)));
  return svg;
}

// ------------------------------------------------------------------ detalhe do monitor
let currentRange = '24h';
async function showMonitor(main, id, range = currentRange) {
  currentRange = range;
  const [m, series, { checks }, { incidents }, { days }] = await Promise.all([get(`/api/monitors/${id}`), get(`/api/monitors/${id}/series?range=${range}`), get(`/api/monitors/${id}/checks?limit=15`), get(`/api/incidents?monitor=${id}&limit=20`), get(`/api/monitors/${id}/daily`)]);
  const act = async (path, label) => {
    try {
      const { data } = await request(`/api/monitors/${id}/${path}`, { method: 'POST' });
      if (path === 'check') toast(data.result ? (data.result.ok ? `No ar · ${ms(data.result.ms)}` : `Falhou: ${data.result.error}`) : 'Monitor pausado: retome para checar.');
      else toast(label);
      showMonitor(main, id, range);
    } catch (error) {
      fail(error);
    }
  };
  const tile = (label, value, hint, tone = '') => h('div', { class: `tile${tone ? ` tile--${tone}` : ''}` }, h('span', {}, label), h('b', {}, value), hint ? h('small', {}, hint) : '');
  const cert = m.cert;
  fill(
    main,
    h('a', { class: 'back', href: '#/' }, '← Monitores'),
    h(
      'header',
      { class: 'page__head page__head--mon' },
      h('div', {}, h('h1', { id: 'mon-name' }, m.name), h('p', { class: 'mono muted target' }, m.type === 'tcp' ? `TCP ${m.host}:${m.port}` : `${m.method} ${m.url}`), stateBadge(m.state)),
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'button', class: 'btn', id: 'check-now', disabled: m.paused, onclick: (e) => ((e.target.disabled = true), (e.target.textContent = 'Checando…'), act('check')) }, 'Checar agora'),
        h('button', { type: 'button', class: 'btn btn--ghost', id: 'pause', onclick: () => act(m.paused ? 'resume' : 'pause', m.paused ? 'Monitor retomado.' : 'Monitor pausado.') }, m.paused ? 'Retomar' : 'Pausar'),
        h('button', { type: 'button', class: 'btn btn--ghost', id: 'edit', onclick: () => monitorForm(m) }, 'Editar'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn--ghost btn--danger',
            id: 'delete',
            onclick: async () => {
              if (!window.confirm(`Apagar "${m.name}" com todo o histórico?`)) return;
              try {
                await request(`/api/monitors/${id}`, { method: 'DELETE' });
                toast('Monitor apagado.');
                location.hash = '#/';
              } catch (error) {
                fail(error);
              }
            },
          },
          'Apagar',
        ),
      ),
    ),
    m.state === 'down' && m.openIncident ? h('p', { class: 'alert', role: 'alert' }, h('b', {}, `Fora do ar há ${duration(Date.now() - Date.parse(m.openIncident.startedAt))}: `), m.openIncident.lastError ?? m.openIncident.cause) : '',
    h(
      'section',
      { class: 'tiles', 'aria-label': 'Números' },
      tile('Disponibilidade 24 h', pct(m.uptime.h24)),
      tile('7 dias', pct(m.uptime.d7)),
      tile('30 dias', pct(m.uptime.d30)),
      tile('Resposta média 24 h', ms(m.response24h.avg), m.response24h.p95 ? `95% abaixo de ${ms(m.response24h.p95)}` : ''),
      cert ? tile('Certificado TLS', `${cert.daysLeft} dias`, `vence em ${new Date(cert.validTo).toLocaleDateString('pt-BR')}${cert.issuer ? ` · ${cert.issuer}` : ''}`, cert.daysLeft <= m.sslWarnDays ? 'warn' : '') : tile('Última checagem', m.lastCheckAt ? relTime(m.lastCheckAt) : '—', m.lastStatus ? `HTTP ${m.lastStatus} · ${ms(m.lastMs)}` : m.lastMs !== null ? ms(m.lastMs) : ''),
    ),
    h(
      'section',
      { class: 'card' },
      h(
        'header',
        { class: 'card__head' },
        h('h2', {}, 'Tempo de resposta'),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Período' }, ['24h', '7d', '30d'].map((r) => h('button', { type: 'button', 'aria-pressed': String(r === range), onclick: () => showMonitor(main, id, r) }, r.replace('h', ' h').replace('d', ' dias')))),
      ),
      responseChart(series),
      h('p', { class: 'legend small muted' }, h('i', { class: 'legend__line', 'aria-hidden': 'true' }), 'média das checagens boas ', h('i', { class: 'legend__fail', 'aria-hidden': 'true' }), ' falha'),
    ),
    h('section', { class: 'card' }, h('header', { class: 'card__head' }, h('h2', {}, 'Últimos 90 dias'), h('span', { class: 'muted small' }, `${pct(m.uptime.d90)} no período`)), dayBars(days, { label: m.name }), h('p', { class: 'days__ends small muted' }, h('span', {}, 'há 90 dias'), h('span', {}, 'hoje'))),
    h(
      'div',
      { class: 'cols2' },
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Incidentes'),
        incidents.length
          ? h('ul', { class: 'incs', id: 'incidents' }, incidents.map((i) => h('li', { class: i.endedAt ? '' : 'is-open' }, h('b', {}, i.endedAt ? duration(i.durationMs) : 'Em andamento'), h('span', {}, fullTime(i.startedAt)), h('small', { class: 'muted' }, i.cause))))
          : h('p', { class: 'muted' }, 'Nenhum incidente. 🎉'),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Últimas checagens'),
        h(
          'table',
          { class: 'checks', id: 'checks' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Quando'), h('th', {}, 'Resultado'), h('th', { class: 'n' }, 'Tempo'))),
          h('tbody', {}, checks.map((c) => h('tr', { class: c.ok ? '' : 'is-bad' }, h('td', { title: fullTime(c.at) }, relTime(c.at)), h('td', {}, c.ok ? `OK${c.status ? ` · ${c.status}` : ''}` : c.error), h('td', { class: 'n mono' }, ms(c.ms))))),
        ),
      ),
    ),
  );
}

// ------------------------------------------------------------------ incidentes
async function showIncidents(main) {
  const { incidents } = await get('/api/incidents?limit=200');
  fill(
    main,
    h('header', { class: 'page__head' }, h('div', {}, h('h1', {}, 'Incidentes'), h('p', { class: 'muted' }, 'Abertos depois das falhas seguidas configuradas em cada monitor; começam na primeira falha.'))),
    incidents.length
      ? h(
          'table',
          { class: 'table', id: 'all-incidents' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Monitor'), h('th', {}, 'Início'), h('th', {}, 'Duração'), h('th', {}, 'Causa'))),
          h('tbody', {}, incidents.map((i) => h('tr', { class: i.endedAt ? '' : 'is-open' }, h('td', {}, h('a', { href: `#/monitor/${i.monitorId}` }, i.monitor)), h('td', {}, fullTime(i.startedAt)), h('td', {}, i.endedAt ? duration(i.durationMs) : h('b', { class: 'down' }, 'em andamento')), h('td', { class: 'small' }, i.cause)))),
        )
      : h('div', { class: 'empty' }, h('p', {}, 'Nenhum incidente registrado.')),
  );
}

// ------------------------------------------------------------------ configurações
async function showSettings(main) {
  const s = await get('/api/settings');
  const hooks = [...s.webhooks];
  const EVENTS = { down: 'Caiu', up: 'Voltou', ssl: 'Certificado vencendo' };
  const save = async (patch, form, okMsg) => {
    try {
      await request('/api/settings', { method: 'PUT', body: patch });
      toast(okMsg);
      showSettings(main);
    } catch (error) {
      if (!form || !showFieldErrors(form, error)) fail(error);
    }
  };
  const pageForm = h(
    'form',
    { class: 'form card', id: 'page-form', onsubmit: (e) => (e.preventDefault(), save({ title: pageForm.elements.title.value, description: pageForm.elements.description.value }, pageForm, 'Página de status salva.')) },
    h('h2', {}, 'Página de status pública'),
    h('p', { class: 'muted small' }, 'Para seus clientes: mostra o nome, a situação e a disponibilidade dos monitores marcados como públicos, sem endereços nem erros técnicos. ', h('a', { href: '/status.html', target: '_blank', rel: 'noopener', id: 'status-link' }, 'Abrir a página ↗')),
    h('label', { class: 'field' }, h('span', {}, 'Título'), h('input', { name: 'title', value: s.title, maxlength: 80 }), h('small', { class: 'error', 'data-error': 'title' })),
    h('label', { class: 'field' }, h('span', {}, 'Descrição (opcional)'), h('input', { name: 'description', value: s.description, maxlength: 300 })),
    h('div', { class: 'dialog__actions' }, h('button', { class: 'btn' }, 'Salvar')),
  );
  const hookForm = h(
    'form',
    {
      class: 'form',
      id: 'hook-form',
      onsubmit: (e) => {
        e.preventDefault();
        const f = hookForm.elements;
        const events = Object.keys(EVENTS).filter((k) => f[`ev-${k}`].checked);
        save({ webhooks: [...hooks, { name: f.name.value, url: f.url.value, events }] }, hookForm, 'Webhook adicionado.');
      },
    },
    h('div', { class: 'row' }, h('label', { class: 'field' }, h('span', {}, 'Nome'), h('input', { name: 'name', placeholder: 'Discord da equipe', maxlength: 60 })), h('label', { class: 'field' }, h('span', {}, 'Endereço do webhook'), h('input', { name: 'url', placeholder: 'https://discord.com/api/webhooks/…', inputmode: 'url' }), h('small', { class: 'error', 'data-error': 'webhooks.url' }))),
    h('fieldset', { class: 'events' }, h('legend', {}, 'Avisar quando'), Object.entries(EVENTS).map(([k, l]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: `ev-${k}`, checked: true }), l)), h('small', { class: 'error', 'data-error': 'webhooks.events' })),
    h(
      'div',
      { class: 'dialog__actions' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--ghost',
          id: 'test-hook',
          onclick: async () => {
            try {
              const { data } = await request('/api/settings/test-webhook', { method: 'POST', body: { name: hookForm.elements.name.value, url: hookForm.elements.url.value } });
              toast(data.delivery.ok ? `Teste entregue (${data.delivery.detail}).` : `O teste não chegou: ${data.delivery.detail}.`);
              showDeliveries();
            } catch (error) {
              if (!showFieldErrors(hookForm, error)) fail(error);
            }
          },
        },
        'Mandar teste',
      ),
      h('button', { class: 'btn' }, 'Adicionar'),
    ),
  );
  const showDeliveries = async () => {
    const { deliveries } = await get('/api/settings');
    fill(
      $('#deliveries'),
      deliveries.length
        ? deliveries.map((d) => h('li', { class: d.ok ? 'ok' : 'bad' }, h('span', { class: 'state-dot', 'aria-hidden': 'true' }), h('span', {}, h('b', {}, d.target), ` · ${d.event === 'down' ? 'caiu' : d.event === 'up' ? 'voltou' : d.event === 'ssl' ? 'certificado' : d.event}${d.monitor ? ` · ${d.monitor}` : ''}`), h('small', { class: 'muted' }, `${d.ok ? 'entregue' : 'falhou'}: ${d.detail ?? ''} · ${relTime(d.at)}`)))
        : h('li', { class: 'muted' }, 'Nenhum aviso enviado ainda.'),
    );
  };
  fill(
    main,
    h('header', { class: 'page__head' }, h('div', {}, h('h1', {}, 'Configurações'))),
    h(
      'div',
      { class: 'cols2' },
      pageForm,
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Avisos por webhook'),
        h('p', { class: 'muted small' }, 'Discord e Slack recebem a mensagem pronta; outros endereços (n8n, Zapier, Make, um bot) recebem um JSON com o evento.'),
        hooks.length
          ? h(
              'ul',
              { class: 'hooks', id: 'hooks' },
              hooks.map((w, i) => h('li', {}, h('span', {}, h('b', {}, w.name), h('small', { class: 'mono muted' }, w.url.replace(/(webhooks\/\d+\/).+/, '$1…')), h('small', {}, w.events.map((e) => EVENTS[e]).join(' · '))), h('button', { type: 'button', class: 'icon', 'aria-label': `Remover ${w.name}`, onclick: () => save({ webhooks: hooks.filter((_, j) => j !== i) }, null, 'Webhook removido.') }, '×'))),
            )
          : h('p', { class: 'muted' }, 'Nenhum webhook: os incidentes ficam só no painel.'),
        hookForm,
        h('h3', {}, 'Últimos envios'),
        h('ul', { class: 'deliveries', id: 'deliveries' }),
      ),
    ),
  );
  showDeliveries();
}

// ------------------------------------------------------------------ rotas
async function route() {
  clearTimeout(refreshTimer);
  const hash = location.hash.slice(1) || '/';
  const main = $('#main');
  const m = /^\/monitor\/(\d+)$/.exec(hash);
  const page = m ? 'monitor' : { '/': 'lista', '/incidentes': 'incidentes', '/configuracoes': 'configuracoes' }[hash] ?? 'lista';
  for (const a of $$('.nav a')) a.toggleAttribute('aria-current', a.dataset.page === (page === 'monitor' ? 'lista' : page));
  document.body.dataset.state = 'loading';
  try {
    if (m) await showMonitor(main, Number(m[1]));
    else if (page === 'incidentes') await showIncidents(main);
    else if (page === 'configuracoes') await showSettings(main);
    else await showList(main);
  } catch (error) {
    fill(main, h('div', { class: 'empty' }, h('p', { role: 'alert' }, errorText(error)), error instanceof ApiError && error.status === 401 ? h('button', { type: 'button', class: 'btn', onclick: route }, 'Informar a chave') : ''));
  }
  document.body.dataset.state = 'ready';
  // a lista e o monitor se atualizam sozinhos (sem roubar o foco de quem está digitando)
  if (page === 'lista' || page === 'monitor') {
    refreshTimer = setTimeout(() => {
      if (!$('#dialog').open && !document.hidden && location.hash.slice(1) === hash) route();
    }, REFRESH_MS);
  }
}
$('#logout')?.addEventListener('click', () => (forgetKey(), toast('Chave esquecida nesta aba.'), route()));
window.addEventListener('hashchange', route);
route();
export { STATE };
