/** Pedaços de interface usados pelo painel e pela página de status. */
import { h } from './dom.js';

export const STATE = {
  up: { label: 'No ar', icon: '▲' },
  down: { label: 'Fora do ar', icon: '▼' },
  pending: { label: 'Aguardando', icon: '…' },
  paused: { label: 'Pausado', icon: 'Ⅱ' },
};

/** Etiqueta de estado: sempre com símbolo e texto, não só cor. */
export const stateBadge = (state) => h('span', { class: `state state--${state}` }, h('i', { 'aria-hidden': 'true' }, STATE[state]?.icon ?? '?'), STATE[state]?.label ?? state);

/** 99,98% (sem arredondar para 100% enquanto houver qualquer queda). */
export function pct(u) {
  if (u === null || u === undefined) return '—';
  const v = Math.floor(u * 10_000) / 100;
  return `${v.toLocaleString('pt-BR', { minimumFractionDigits: v === 100 ? 0 : 2, maximumFractionDigits: 2 })}%`;
}
export const ms = (v) => (v === null || v === undefined ? '—' : `${Math.round(v).toLocaleString('pt-BR')} ms`);

export function duration(msValue) {
  if (msValue === null || msValue === undefined) return 'em andamento';
  const s = Math.round(msValue / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const hh = Math.floor(m / 60);
  if (hh < 48) return `${hh} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `${Math.round(hh / 24)} dias`;
}

const DATE = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short' });
const dayLabel = (iso) => DATE.format(new Date(`${iso}T12:00:00`)).replace('.', '');

/** Tom de um dia: sem dados, 100%, quase (≥ 99%), ruim. */
export const dayTone = (d) => (d.uptime === null ? 'none' : d.uptime >= 0.99999 ? 'up' : d.uptime >= 0.99 ? 'partial' : 'down');

/** 90 barras, uma por dia, com o detalhe no título (passar o mouse ou tocar). */
export function dayBars(days, { label = '' } = {}) {
  return h(
    'div',
    { class: 'days', role: 'img', 'aria-label': `${label} disponibilidade por dia nos últimos ${days.length} dias` },
    days.map((d) => {
      const tone = dayTone(d);
      const text = d.uptime === null ? `${dayLabel(d.date)}: sem dados` : `${dayLabel(d.date)}: ${pct(d.uptime)}${d.incidents ? ` · ${d.incidents} incidente(s)` : ''}`;
      return h('span', { class: `day day--${tone}`, title: text, 'data-date': d.date });
    }),
  );
}
export { dayLabel };
