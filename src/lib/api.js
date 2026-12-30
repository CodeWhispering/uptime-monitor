/** Cliente da API (mesmo dos projetos #33 a #40). A chave fica só nesta aba. */
const KEY = 'pulso:chave';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details ?? null;
  }
}

let askKey = null;
let pending = null;
export const onKeyNeeded = (fn) => (askKey = fn);

function readKey() {
  try {
    return sessionStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}
function saveKey(key) {
  try {
    if (key) sessionStorage.setItem(KEY, key);
    else sessionStorage.removeItem(KEY);
  } catch {
    // só na memória
  }
  memory = key;
}
let memory = readKey();

/**
 * Na resposta 401 o diálogo pede a chave (de novo, se a digitada estiver errada) até a pessoa
 * acertar ou cancelar. Uma chave recusada sai do armazenamento.
 * @param {string} path
 * @param {{ method?: string, body?: unknown, type?: string, headers?: object, raw?: boolean }} [options]
 * @returns {Promise<{ data: any, etag: string|null }>}
 */
export async function request(path, { method = 'GET', body, type, headers = {}, raw = false } = {}) {
  for (;;) {
    const h = { ...headers };
    const sent = memory;
    if (memory) h['X-Api-Key'] = memory; // a área da equipe exige a chave também para ler
    if (body !== undefined) h['Content-Type'] = type ?? 'application/json';
    let res;
    try {
      res = await fetch(path, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    } catch {
      throw new ApiError(0, 'network', 'Sem conexão com a API. Ela está rodando?');
    }
    if (res.status === 401 && askKey) {
      const data = await res.json().catch(() => ({}));
      // 401 da página pública (link de agendamento sem token) não é caso de pedir a chave
      if (!['missing_key', 'invalid_key'].includes(data.error?.code)) throw new ApiError(401, data.error?.code ?? 'unauthorized', data.error?.message ?? 'Acesso negado.');
      // Outra requisição paralela já obteve uma chave enquanto esta estava em voo: só repete.
      if (memory && memory !== sent) continue;
      const invalid = data.error?.code === 'invalid_key';
      if (invalid) saveKey('');
      pending ??= askKey(invalid ? 'Chave inválida. Confira e tente de novo.' : '').finally(() => (pending = null));
      const key = await pending;
      if (key) {
        saveKey(key);
        continue;
      }
      throw new ApiError(401, data.error?.code ?? 'missing_key', data.error?.message ?? 'Chave necessária.');
    }
    return finish(res, raw);
  }
}

async function finish(res, raw) {
  if (res.status === 204) return { data: null, etag: null };
  const data = raw ? await res.text() : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `Erro ${res.status}.`, data?.error?.details);
  return { data, etag: res.headers.get('etag') };
}

export const get = async (path) => (await request(path)).data;

/** Baixa um arquivo da API (com a chave no cabeçalho, o que um link comum não consegue). */
export async function download(path, filename) {
  const { data } = await request(path, { raw: true });
  const url = URL.createObjectURL(new Blob([data], { type: filename.endsWith('.json') ? 'application/json' : 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A chave em uso (o envio por partes usa XHR e precisa mandá-la também). */
export const currentKey = () => memory;
/** Sai: esquece a chave desta aba. */
export const forgetKey = () => saveKey('');
