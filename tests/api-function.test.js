import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api.js';

const ORIGIN = 'https://site.example';
const ENV = { GATEWAY_SECRET: 'g'.repeat(40), APPS_SCRIPT_URL: 'https://script.google.com/macros/s/ABC/exec' };
const TOKEN = 't'.repeat(64);
const COOKIE = `__Host-datafin.session=${TOKEN}`;

const call = async (body, { headers = {}, upstream = { status: 'sucesso', data: null }, env = ENV, method = 'POST' } = {}) => {
  const sent = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(upstream));
  };
  try {
    const response = await onRequest({
      env,
      request: new Request(`${ORIGIN}/api`, {
        method,
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
        ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
      }),
    });
    return { status: response.status, cookie: response.headers.get('Set-Cookie'), json: await response.json(), sent };
  } finally {
    globalThis.fetch = original;
  }
};

test('acrescenta o segredo no servidor e ignora segredo e token do navegador', async () => {
  const r = await call({ action: 'auth.me', gateway_secret: 'falso', access_token: 'falso' }, { headers: { Cookie: COOKIE } });
  assert.equal(r.status, 200);
  assert.equal(r.sent[0].body.gateway_secret, ENV.GATEWAY_SECRET);
  assert.equal(r.sent[0].body.access_token, TOKEN);
  const anonymous = await call({ action: 'auth.me', access_token: 'falso' });
  assert.equal('access_token' in anonymous.sent[0].body, false);
});

test('login grava cookie HttpOnly e não devolve o token ao navegador', async () => {
  for (const action of ['auth.login', 'auth.verifyOtp', 'auth.googleLogin']) {
    const r = await call({ action }, { upstream: { status: 'sucesso', data: { access_token: TOKEN, user: { id: '1' } } } });
    assert.match(r.cookie, /^__Host-datafin\.session=t+; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/);
    assert.equal(JSON.stringify(r.json).includes(TOKEN), false);
  }
});

test('logout e sessão recusada apagam o cookie; senha errada não', async () => {
  const headers = { Cookie: COOKIE };
  assert.match((await call({ action: 'auth.logout' }, { headers })).cookie, /Max-Age=0/);
  const upstream = { status: 'erro', mensagem: 'Autenticacao necessaria.', httpStatus: 401 };
  assert.match((await call({ action: 'records.list' }, { headers, upstream })).cookie, /Max-Age=0/);
  assert.equal((await call({ action: 'auth.login' }, { headers, upstream })).cookie, null);
});

test('segredo recusado pelo Apps Script vira erro de configuração, sem apagar a sessão', async () => {
  const upstream = { status: 'erro', mensagem: 'Requisicao nao autorizada.', httpStatus: 401 };
  const r = await call({ action: 'auth.me' }, { headers: { Cookie: COOKIE }, upstream });
  assert.equal(r.status, 503);
  assert.equal(r.cookie, null);
});

test('recusa outra origem, outro tipo de conteúdo, GET, corpo grande e JSON inválido', async () => {
  const body = { action: 'auth.me' };
  const cases = [
    [await call(body, { headers: { Origin: 'https://invasor.example' } }), 403],
    [await call(body, { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403],
    [await call(body, { headers: { 'Content-Type': 'text/plain' } }), 415],
    [await call(body, { method: 'GET' }), 405],
    [await call({ action: 'x', blob: 'a'.repeat(1024 * 1024) }), 413],
    [await call('{', {}), 400],
    [await call('[]', {}), 400],
  ];
  for (const [r, status] of cases) {
    assert.equal(r.status, status);
    assert.equal(r.sent.length, 0);
  }
});

test('sem configuração válida não chama ninguém', async () => {
  for (const env of [{}, { ...ENV, GATEWAY_SECRET: '' }, { ...ENV, APPS_SCRIPT_URL: 'https://evil.example/macros/s/A/exec' }]) {
    const r = await call({ action: 'auth.me' }, { env });
    assert.equal(r.status, 503);
    assert.equal(r.sent.length, 0);
  }
});
