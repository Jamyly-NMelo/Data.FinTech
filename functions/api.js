// Cloudflare Pages Function: intermediário entre o navegador e o Apps Script (rota /api).
// Só ele conhece o GATEWAY_SECRET. O token de sessão fica num cookie HttpOnly,
// fora do alcance do JavaScript da página.
//
// Variáveis do ambiente (Cloudflare Pages → Settings → Variables and Secrets):
//   GATEWAY_SECRET   (tipo Secret) o mesmo valor das Propriedades do script no Apps Script
//   APPS_SCRIPT_URL  URL /exec da implantação; se ausente, usa VITE_APPS_SCRIPT_URL

const SESSION_COOKIE = '__Host-datafin.session';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 28000;
const SESSION_ACTIONS = new Set(['auth.login', 'auth.verifyOtp', 'auth.googleLogin']);
const APPS_SCRIPT_PATH = /^\/macros\/s\/[^/]+\/exec$/;
// Mensagem do Apps Script quando o gateway_secret está errado: não é sessão vencida.
const GATEWAY_REJECTED = 'Requisicao nao autorizada.';

const sessionCookie = (token) =>
  `${SESSION_COOKIE}=${token ? encodeURIComponent(token) : ''}; Path=/; ` +
  `Max-Age=${token ? SESSION_MAX_AGE : 0}; HttpOnly; Secure; SameSite=Strict`;

const reply = (status, body, cookie) => {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  if (cookie !== undefined) headers.append('Set-Cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
};

const fail = (status, mensagem, cookie) =>
  reply(status, { status: 'erro', mensagem, httpStatus: status }, cookie);

const readSession = (request) => {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const [name, ...value] = part.split('=');
    if (name.trim() !== SESSION_COOKIE) continue;
    try {
      return decodeURIComponent(value.join('=').trim()) || null;
    } catch {
      return null;
    }
  }
  return null;
};

// Lê o corpo em partes para não aceitar mais do que o limite.
const readBody = async (request) => {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
};

const upstreamUrl = (env) => {
  try {
    const url = new URL(env.APPS_SCRIPT_URL || env.VITE_APPS_SCRIPT_URL);
    const valid =
      url.protocol === 'https:' && url.hostname === 'script.google.com' && APPS_SCRIPT_PATH.test(url.pathname);
    return valid ? url.href : null;
  } catch {
    return null;
  }
};

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') return fail(405, 'Use POST.');

  // Proteção contra CSRF: só aceita JSON enviado pela própria origem do site.
  const origin = new URL(request.url).origin;
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (request.headers.get('Origin') !== origin || (fetchSite && fetchSite !== 'same-origin')) {
    return fail(403, 'Origem não autorizada.');
  }
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) {
    return fail(415, 'Envie JSON.');
  }

  const url = upstreamUrl(env);
  if (!url || !env.GATEWAY_SECRET) {
    console.error('Configuração ausente: GATEWAY_SECRET ou APPS_SCRIPT_URL.');
    return fail(503, 'O servidor ainda não foi configurado.');
  }

  const text = await readBody(request);
  if (text === null) return fail(413, 'Requisição grande demais.');
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return fail(400, 'JSON inválido.');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.action !== 'string') {
    return fail(400, 'Ação não informada.');
  }

  const { action } = payload;
  // O navegador nunca escolhe o segredo nem o token: ambos vêm do servidor.
  delete payload.access_token;
  delete payload.gateway_secret;
  const session = readSession(request);

  let result;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        ...payload,
        ...(session ? { access_token: session } : {}),
        gateway_secret: env.GATEWAY_SECRET,
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    result = JSON.parse(await response.text());
  } catch (error) {
    console.error('Falha ao falar com o Apps Script:', error?.name);
    return fail(502, 'O serviço de dados não respondeu. Tente novamente.');
  }

  if (!result || !['sucesso', 'erro'].includes(result.status)) {
    return fail(502, 'Resposta inválida do serviço de dados.');
  }

  if (result.status === 'erro') {
    if (result.mensagem === GATEWAY_REJECTED) {
      console.error('O Apps Script recusou o GATEWAY_SECRET.');
      return fail(503, 'O servidor não está configurado corretamente.');
    }
    const status = Number(result.httpStatus);
    const safeStatus = status >= 400 && status <= 599 ? status : 400;
    // Sessão recusada: apaga o cookie. Um erro de senha no login não mexe nele.
    const expired = safeStatus === 401 && session && !SESSION_ACTIONS.has(action);
    return reply(safeStatus, result, expired ? sessionCookie(null) : undefined);
  }

  const token = result.data?.access_token;
  if (token !== undefined) delete result.data.access_token;

  if (SESSION_ACTIONS.has(action)) {
    if (typeof token !== 'string' || token.length < 32) {
      return fail(502, 'O serviço de autenticação não criou uma sessão.');
    }
    return reply(200, result, sessionCookie(token));
  }
  if (action === 'auth.renew' && session) return reply(200, result, sessionCookie(session));
  if (action === 'auth.logout') return reply(200, result, sessionCookie(null));
  return reply(200, result);
}
