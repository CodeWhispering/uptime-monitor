/** Pequenos utilitários de DOM usados pelo painel e pela página de status. */
import { ApiError } from './api.js';

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style' && typeof v === 'object') for (const [prop, val] of Object.entries(v)) node.style.setProperty(prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), val);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}

/** replaceChildren que aceita listas e ignora vazios, como h(). */
export const fill = (node, ...children) => node.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));

let toastTimer;
export function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4500);
}
export const errorText = (error) => (error instanceof ApiError ? error.message : 'Algo deu errado. Tente de novo.');
export const fail = (error) => toast(errorText(error));

export function openDialog(...content) {
  const d = $('#dialog');
  fill(d, h('div', { class: 'dialog__body' }, ...content));
  if (!d.open) d.showModal();
  return d;
}
export const closeDialog = () => $('#dialog').close();

/** Mostra os erros por campo (details da API) nos <small data-error="campo"> do formulário. */
export function showFieldErrors(form, error) {
  for (const node of $$('[data-error]', form)) node.textContent = '';
  if (!(error instanceof ApiError) || !error.details || typeof error.details !== 'object') return false;
  let shown = false;
  for (const [k, msg] of Object.entries(error.details)) {
    const slot = $(`[data-error="${k}"]`, form);
    if (slot && typeof msg === 'string') {
      slot.textContent = msg;
      shown = true;
    }
  }
  return shown;
}

/** "há 5 minutos", "em 3 dias", "ontem". */
const RTF = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
export function relTime(iso, now = Date.now()) {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 45) return 'agora';
  if (abs < 3600) return RTF.format(Math.round(s / 60), 'minute');
  if (abs < 86_400) return RTF.format(Math.round(s / 3600), 'hour');
  if (abs < 30 * 86_400) return RTF.format(Math.round(s / 86_400), 'day');
  return new Date(iso).toLocaleDateString('pt-BR');
}
export const fullTime = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
