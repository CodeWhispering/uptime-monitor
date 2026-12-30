/**
 * As checagens de verdade: pedido HTTP(S) (status esperado, palavra que deve ou não aparecer,
 * certificado TLS) e conexão TCP (banco de dados, SMTP, qualquer porta). Usa node:http/https e
 * node:net direto, não fetch, para medir o tempo e ler o certificado do servidor.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const MAX_BODY = 1024 * 1024; // para procurar a palavra, lê no máximo 1 MB da página
const UA = 'Pulso/1.0 (monitor de disponibilidade)';

const ERRORS = {
  ENOTFOUND: 'endereço não encontrado (DNS)',
  EAI_AGAIN: 'falha temporária de DNS',
  ECONNREFUSED: 'conexão recusada (nada escutando nessa porta)',
  ECONNRESET: 'a conexão caiu no meio',
  EHOSTUNREACH: 'servidor inalcançável',
  ENETUNREACH: 'rede inalcançável',
  CERT_HAS_EXPIRED: 'certificado TLS vencido',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'certificado TLS autoassinado',
  SELF_SIGNED_CERT_IN_CHAIN: 'certificado TLS autoassinado na cadeia',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'não foi possível verificar o certificado TLS',
  ERR_TLS_CERT_ALTNAME_INVALID: 'o certificado TLS não é deste domínio',
  EPROTO: 'erro no protocolo TLS',
};
export const explainError = (error) => ERRORS[error?.code] ?? (error?.code ? `erro de rede (${error.code})` : error?.message ?? 'erro desconhecido');

/** Dias até o certificado vencer (arredondado para baixo). */
export function certInfo(cert, now = Date.now()) {
  if (!cert?.valid_to) return null;
  const validTo = new Date(cert.valid_to).getTime();
  if (!Number.isFinite(validTo)) return null;
  return { validTo: new Date(validTo).toISOString(), daysLeft: Math.floor((validTo - now) / 86_400_000), issuer: cert.issuer?.O ?? cert.issuer?.CN ?? null, subject: cert.subject?.CN ?? null };
}

/** "200-299,301" → função que diz se o status serve. */
export function statusMatcher(spec) {
  const parts = String(spec || '200-399')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = /^(\d{3})(?:\s*-\s*(\d{3}))?$/.exec(p);
      if (!m) throw new Error(`Status esperado inválido: "${p}". Use algo como 200-299 ou 200,301.`);
      const a = Number(m[1]);
      const b = Number(m[2] ?? m[1]);
      if (a < 100 || b > 599 || b < a) throw new Error(`Faixa de status inválida: "${p}".`);
      return [a, b];
    });
  return (code) => parts.some(([a, b]) => code >= a && code <= b);
}

/**
 * Checa uma URL. Nunca lança: devolve { ok, status, ms, error, cert }.
 * @param {{ url: string, method?: string, expectStatus?: string, keyword?: string, keywordMode?: 'contains'|'absent', timeoutMs?: number, followRedirects?: boolean, headers?: object }} m
 */
export function checkHttp(m, { now = () => Date.now(), maxRedirects = 5 } = {}) {
  const started = performance.now();
  const matches = statusMatcher(m.expectStatus);
  const timeoutMs = m.timeoutMs ?? 10_000;
  const done = (r) => ({ ms: Math.round(performance.now() - started), status: null, cert: null, error: null, ...r });

  return new Promise((resolve) => {
    let finished = false;
    let cert = null;
    const finish = (r) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(done({ cert, ...r }));
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: `sem resposta em ${(timeoutMs / 1000).toLocaleString('pt-BR')} s` });
      current?.destroy();
    }, timeoutMs);
    let current;

    const go = (target, hops) => {
      let url;
      try {
        url = new URL(target);
      } catch {
        return finish({ ok: false, error: 'endereço inválido' });
      }
      const lib = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
      if (!lib) return finish({ ok: false, error: 'só http:// e https://' });
      current = lib.request(url, { method: m.method || 'GET', headers: { 'User-Agent': UA, Accept: '*/*', ...(m.headers ?? {}) }, agent: false }, (res) => {
        if (url.protocol === 'https:' && !cert) cert = certInfo(res.socket.getPeerCertificate?.(), now());
        const code = res.statusCode;
        if (m.followRedirects !== false && code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (hops >= maxRedirects) return finish({ ok: false, status: code, error: 'redirecionamentos demais' });
          return go(new URL(res.headers.location, url).href, hops + 1);
        }
        const chunks = [];
        let size = 0;
        const needBody = Boolean(m.keyword);
        res.on('data', (c) => {
          if (!needBody) return;
          if (size < MAX_BODY) {
            chunks.push(c);
            size += c.length;
          }
        });
        res.on('error', (e) => finish({ ok: false, status: code, error: explainError(e) }));
        res.on('end', () => {
          if (!matches(code)) return finish({ ok: false, status: code, error: `status ${code} (esperado ${m.expectStatus || '200-399'})` });
          if (needBody) {
            const body = Buffer.concat(chunks).toString('utf8');
            const found = body.toLowerCase().includes(m.keyword.toLowerCase());
            if (m.keywordMode === 'absent' && found) return finish({ ok: false, status: code, error: `a página tem "${m.keyword}" (não deveria)` });
            if (m.keywordMode !== 'absent' && !found) return finish({ ok: false, status: code, error: `"${m.keyword}" não aparece na página` });
          }
          return finish({ ok: true, status: code });
        });
      });
      current.on('error', (e) => finish({ ok: false, error: explainError(e) }));
      current.end();
      return undefined;
    };
    go(m.url, 0);
  });
}

/** Abre uma conexão TCP com host:porta (banco, SMTP, SSH…). */
export function checkTcp({ host, port, timeoutMs = 10_000 }) {
  const started = performance.now();
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const end = (r) => {
      socket.destroy();
      resolve({ ms: Math.round(performance.now() - started), status: null, cert: null, error: null, ...r });
    };
    socket.setTimeout(timeoutMs, () => end({ ok: false, error: `sem resposta em ${(timeoutMs / 1000).toLocaleString('pt-BR')} s` }));
    socket.once('connect', () => end({ ok: true }));
    socket.once('error', (e) => end({ ok: false, error: explainError(e) }));
  });
}

export const runCheck = (monitor, o) => (monitor.type === 'tcp' ? checkTcp(monitor) : checkHttp(monitor, o));
