import '@fontsource/manrope/400.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/800.css';
import './style.css';

import { $, fill, h } from './lib/dom.js';
import { dayBars, duration, pct, stateBadge } from './lib/view.js';

const OVERALL = {
  up: ['Todos os serviços estão funcionando', 'up'],
  partial: ['Alguns serviços estão com problema', 'partial'],
  down: ['Os serviços estão fora do ar', 'down'],
  empty: ['Nenhum serviço publicado ainda', 'none'],
};
const when = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).replace('.', '');

async function load() {
  let data;
  try {
    const res = await fetch('/api/public/status');
    if (!res.ok) throw new Error();
    data = await res.json();
  } catch {
    if (!$('.status__head')) fill($('#status'), h('p', { class: 'status__error', role: 'alert' }, 'Não foi possível carregar a situação dos serviços agora. Tente de novo em instantes.'));
    return;
  }
  document.title = data.title;
  const [text, tone] = OVERALL[data.overall];
  fill(
    $('#status'),
    h('header', { class: 'status__head' }, h('h1', {}, data.title), data.description ? h('p', {}, data.description) : ''),
    h('p', { class: `overall overall--${tone}`, id: 'overall' }, h('i', { 'aria-hidden': 'true' }, tone === 'up' ? '✓' : tone === 'none' ? '·' : '!'), text),
    h(
      'ul',
      { class: 'svc', id: 'services' },
      data.monitors.map((m) => h('li', {}, h('div', { class: 'svc__head' }, h('b', {}, m.name), stateBadge(m.state), h('span', { class: 'svc__pct' }, `${pct(m.uptime90)} em 90 dias`)), dayBars(m.days, { label: m.name }), h('p', { class: 'days__ends' }, h('span', {}, 'há 90 dias'), h('span', {}, 'hoje')))),
    ),
    h(
      'section',
      { class: 'svc-incs' },
      h('h2', {}, 'Incidentes nos últimos 30 dias'),
      data.incidents.length
        ? h('ul', { id: 'public-incidents' }, data.incidents.map((i) => h('li', {}, h('b', {}, i.monitor), h('span', {}, i.endedAt ? `fora do ar por ${duration(i.durationMs)}` : 'fora do ar agora'), h('time', { datetime: i.startedAt }, when(i.startedAt)))))
        : h('p', { class: 'muted' }, 'Nenhum incidente. 🎉'),
    ),
    h('p', { class: 'updated' }, `Atualizado às ${new Date(data.updatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`),
  );
  document.body.dataset.state = 'ready';
}
load();
setInterval(load, 60_000);
