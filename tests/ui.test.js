// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnTestServer } from './helpers/spawn-server.js';

const nodeFetch = globalThis.fetch;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
let server;
let site;
let hook;
let adminKey;

async function waitFor(check, { timeout = 5000, message = 'condição' } = {}) {
  const start = Date.now();
  for (;;) {
    try {
      const value = check();
      if (value) return value;
    } catch {
      // ainda não
    }
    if (Date.now() - start > timeout) throw new Error(`tempo esgotado esperando ${message}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
function text(s, root) {
  const el = typeof s === 'string' ? $(s, root) : s;
  if (!el) return undefined;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out = [];
  while (walker.nextNode()) out.push(walker.currentNode.nodeValue);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}
const submit = (form) => form.dispatchEvent(new Event('submit', { cancelable: true }));
const ready = () => waitFor(() => document.body.dataset.state === 'ready', { message: 'página pronta' });
async function go(hash) {
  document.body.dataset.state = 'navegando';
  location.hash = hash;
  await ready();
}
const button = (label, root = document) => $$('button', root).find((b) => b.textContent.trim() === label);
const hideToast = () => ($('#toast').hidden = true);
const toastText = () => waitFor(() => !$('#toast').hidden && $('#toast').textContent, { message: 'aviso' });

beforeAll(async () => {
  server = await spawnTestServer(path.resolve(__dirname, 'helpers/test-server.mjs'));
  site = /SITE=(\S+)/.exec(server.output)[1];
  hook = /HOOK=(\S+)/.exec(server.output)[1];
  adminKey = /ADMIN_KEY=(\S+)/.exec(server.output)[1];
  globalThis.fetch = (p, init) => nodeFetch(String(p).startsWith('http') ? p : server.base + p, init);
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  window.confirm = vi.fn(() => true);
  document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  await import('../src/main.js');
});
afterAll(() => server?.stop());

describe('painel', () => {
  it('pede a chave (recusa a errada) e mostra a lista vazia com o convite', async () => {
    let input = await waitFor(() => $('#dialog[open] #admin-key'), { message: 'diálogo da chave' });
    input.value = 'chave-errada-errada';
    submit(input.form);
    input = await waitFor(() => $('#dialog[open] #admin-key') && text('#dialog .error') && $('#admin-key'), { message: 'chave recusada' });
    expect(text('#dialog .error')).toBe('Chave inválida. Confira e tente de novo.');
    input.value = adminKey;
    submit(input.form);
    await waitFor(() => $('.empty h2'), { message: 'lista vazia' });
    expect(text('.empty h2')).toBe('Nenhum monitor ainda');
  });

  it('novo monitor: erros por campo; criado, já checado, abre o detalhe', async () => {
    $('#new-monitor').click();
    const form = await waitFor(() => $('#monitor-form'), { message: 'formulário' });
    expect($('#tcp-fields').hidden).toBe(true);
    form.elements.name.value = 'Loja';
    form.elements.url.value = 'ftp://exemplo';
    form.elements.expectStatus.value = '2xx';
    submit(form);
    await waitFor(() => text('[data-error="url"]', form), { message: 'erro da URL' });
    expect(text('[data-error="url"]', form)).toBe('Endereço inválido. Use http:// ou https://.');
    expect(text('[data-error="expectStatus"]', form)).toMatch(/Status esperado inválido/);
    form.elements.url.value = site;
    form.elements.expectStatus.value = '200-299';
    form.elements.keyword.value = 'Comprar';
    form.elements.confirm.value = '1';
    hideToast();
    submit(form);
    expect(await toastText()).toBe('"Loja" criado: está no ar.');
    await waitFor(() => text('#mon-name') === 'Loja', { message: 'detalhe' });
    await ready();
    expect(text('.page__head .state')).toBe('▲ No ar');
    expect(text('.tiles')).toContain('Disponibilidade 24 h 100%');
    expect($('svg.chart')).not.toBeNull();
    expect($$('.days .day')).toHaveLength(90);
    expect(text('#checks tbody tr')).toMatch(/OK · 200/);
  });

  it('o site cai: "Checar agora" mostra a falha, o incidente e o alerta na lista', async () => {
    await nodeFetch(`${site}/derrubar`, { method: 'POST' });
    hideToast();
    $('#check-now').click();
    expect(await toastText()).toBe('Falhou: status 503 (esperado 200-299)');
    await waitFor(() => text('.page__head .state') === '▼ Fora do ar', { message: 'fora do ar' });
    expect(text('.alert')).toMatch(/^Fora do ar há \d+ s: status 503/);
    expect(text('#incidents li')).toMatch(/^Em andamento/);
    await go('#/');
    expect(text('.alert')).toBe('1 fora do ar agora: Loja');
    expect(text('.mon')).toMatch(/Fora do ar status 503 \(esperado 200-299\) · há \d+ s/);
    expect($$('.recent i').map((i) => i.className)).toEqual(['ok', 'bad']);
    // volta
    await nodeFetch(`${site}/derrubar`, { method: 'POST' });
    await go(`#/monitor/${$('.mon').dataset.id}`);
    hideToast();
    $('#check-now').click();
    expect(await toastText()).toMatch(/^No ar · \d+ ms$/);
    await waitFor(() => text('.page__head .state') === '▲ No ar', { message: 'voltou' });
    expect(text('#incidents li')).toMatch(/^\d+ s/);
  });

  it('editar, pausar e retomar', async () => {
    button('Editar').click();
    const form = await waitFor(() => $('#monitor-form'), { message: 'edição' });
    expect(form.elements.url.value).toBe(`${site}/`);
    form.elements.name.value = 'Loja virtual';
    hideToast();
    submit(form);
    expect(await toastText()).toBe('Monitor salvo.');
    await waitFor(() => text('#mon-name') === 'Loja virtual', { message: 'nome novo' });
    hideToast();
    $('#pause').click();
    expect(await toastText()).toBe('Monitor pausado.');
    await waitFor(() => text('.page__head .state') === 'Ⅱ Pausado' && $('#check-now').disabled, { message: 'pausado' });
    $('#pause').click();
    await waitFor(() => text('.page__head .state') === '… Aguardando', { message: 'retomado' });
  });

  it('incidentes e configurações: página de status e webhook com teste de verdade', async () => {
    await go('#/incidentes');
    expect($$('#all-incidents tbody tr')).toHaveLength(1);
    expect(text('#all-incidents tbody tr')).toMatch(/^Loja virtual .+ \d+ s status 503/);

    await go('#/configuracoes');
    const page = $('#page-form');
    page.elements.title.value = '';
    submit(page);
    await waitFor(() => text('[data-error="title"]', page), { message: 'erro do título' });
    page.elements.title.value = 'Status da Loja';
    hideToast();
    submit(page);
    expect(await toastText()).toBe('Página de status salva.');
    await ready();
    const form = $('#hook-form');
    form.elements.name.value = 'Automação';
    form.elements.url.value = `${hook}/webhook`;
    hideToast();
    button('Mandar teste', form).click();
    expect(await toastText()).toBe('Teste entregue (HTTP 204).');
    await waitFor(() => text('#deliveries li')?.startsWith('Automação · teste'), { message: 'entrega listada' });
    hideToast();
    submit(form);
    expect(await toastText()).toBe('Webhook adicionado.');
    await waitFor(() => text('#hooks li')?.startsWith('Automação'), { message: 'webhook salvo' });
    expect(text('#hooks li')).toContain('Caiu · Voltou · Certificado vencendo');
  });
});

describe('página de status pública', () => {
  it('mostra a situação geral, os serviços públicos com 90 dias e os incidentes, sem endereços', async () => {
    document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../status.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    vi.resetModules();
    await import('../src/status.js');
    await waitFor(() => $('#services'), { message: 'página de status' });
    expect(text('h1')).toBe('Status da Loja');
    expect(text('#overall')).toBe('✓ Todos os serviços estão funcionando');
    expect(text('#services li .svc__head')).toMatch(/^Loja virtual … Aguardando \d/);
    expect($$('#services .day')).toHaveLength(90);
    expect(text('#public-incidents li')).toMatch(/^Loja virtual fora do ar por \d+ s/);
    expect(document.body.textContent).not.toContain('127.0.0.1');
  });
});
