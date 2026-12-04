// Isolamento entre usuários no Apps Script, com serviços do Google simulados.
// Roda o código REAL informado em APPS_SCRIPT_FILE (o publicado no editor).
// Sem a variável, os testes são ignorados. Nunca usa a planilha real.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

const FILE = process.env.APPS_SCRIPT_FILE;
const SECRET = 's'.repeat(48);
const skip = FILE ? false : 'defina APPS_SCRIPT_FILE para rodar';

class Sheet {
  constructor() { this.d = []; this.rows = 1000; this.cols = 26; }
  getMaxRows() { return this.rows; } getMaxColumns() { return this.cols; }
  insertRowsAfter(_, n) { this.rows += n; } insertColumnsAfter(_, n) { this.cols += n; }
  getLastRow() { for (let i = this.d.length - 1; i >= 0; i--) if (this.d[i]?.some((v) => v !== '' && v != null)) return i + 1; return 0; }
  getLastColumn() { return Math.max(0, ...this.d.map((r) => { for (let i = (r?.length || 0) - 1; i >= 0; i--) if (r[i] !== '' && r[i] != null) return i + 1; return 0; })); }
  setFrozenRows() {} deleteRows(s, n) { this.d.splice(s - 1, n); }
  getRange(r, c, nr = 1, nc = 1) {
    const self = this;
    const o = {
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => self.d[r - 1 + i]?.[c - 1 + j] ?? '')),
      setValues: (v) => { v.forEach((row, i) => row.forEach((x, j) => { (self.d[r - 1 + i] ??= [])[c - 1 + j] = x; })); return o; },
      setFontWeight: () => o, setNumberFormat: () => o,
    };
    return o;
  }
}

const boot = () => {
  const sheets = new Map(); const mails = []; const cache = new Map();
  const props = { GATEWAY_SECRET: SECRET, GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com', ALLOW_REGISTRATION: 'true', APP_URL: 'https://site.example' };
  const ctx = {
    console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => sheets.get(n) || null, insertSheet: (n) => { const s = new Sheet(); sheets.set(n, s); return s; } }) },
    Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }, getUuid: () => crypto.randomUUID(),
      computeDigest: (_, s) => Array.from(new Int8Array(crypto.createHash('sha256').update(s, 'utf8').digest())) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    MailApp: { sendEmail: (m) => mails.push(m) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ setMimeType() { return this; }, text: t }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 400, getContentText: () => '{}' }) },
    Logger: { log() {} },
  };
  vm.createContext(ctx); vm.runInContext(readFileSync(FILE, 'utf8'), ctx);
  const call = (action, data = {}, token) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({
    action, gateway_secret: SECRET, ...(token ? { access_token: token } : {}),
    ...(/^records\.(create|bulkCreate|update|delete|deleteMany)$/.test(action) ? { idempotency_key: crypto.randomUUID() } : {}), ...data,
  }) } }).text);
  const signup = (email) => {
    assert.equal(call('auth.register', { email, password: 'senha-teste-123' }).status, 'sucesso');
    const code = mails.at(-1).body.match(/\n(\d{6})\n/)[1];
    const r = call('auth.verifyOtp', { email, otp_code: code });
    assert.equal(r.status, 'sucesso');
    return r.data.access_token;
  };
  return { call, signup };
};

const tx = (d) => ({ kind: 'expense', amount: 10, description: d });
const ids = (r) => r.data.items.map((x) => x.id);

test('usuário B não enxerga, altera nem apaga dados do usuário A', { skip }, () => {
  const { call, signup } = boot();
  const a = signup('a@example.com'); const b = signup('b@example.com');
  const created = call('records.create', { entity: 'Transaction', values: tx('segredo de A') }, a);
  assert.equal(created.status, 'sucesso');
  const idA = created.data.id;

  assert.deepEqual(ids(call('records.list', { entity: 'Transaction' }, b)), [], 'listagem de B vazia');
  assert.equal(call('records.count', { entity: 'Transaction' }, b).data, 0);
  assert.equal(call('records.list', { entity: 'Transaction', query: JSON.stringify({ id: idA }) }, b).data.items.length, 0, 'busca por id de A');

  const upd = call('records.update', { entity: 'Transaction', id: idA, values: { description: 'invadido' } }, b);
  assert.equal(upd.status, 'erro'); assert.equal(upd.httpStatus, 404);
  const del = call('records.delete', { entity: 'Transaction', id: idA }, b);
  assert.equal(del.status, 'erro'); assert.equal(del.httpStatus, 404);
  const many = call('records.deleteMany', { entity: 'Transaction', ids: [idA], expected_count: 1, confirmation: 'DELETE' }, b);
  assert.equal(many.status, 'erro');

  const still = call('records.list', { entity: 'Transaction' }, a).data.items;
  assert.equal(still.length, 1); assert.equal(still[0].description, 'segredo de A', 'dado de A intacto');
});

test('B não consegue forjar o dono ao criar registros', { skip }, () => {
  const { call, signup } = boot();
  const a = signup('a@example.com'); const b = signup('b@example.com');
  const idOfA = call('auth.me', {}, a).data.id;
  const r = call('records.create', { entity: 'Transaction', values: { ...tx('forjado'), created_by_id: idOfA, created_by: 'a@example.com' } }, b);
  assert.equal(r.status, 'sucesso');
  assert.equal(call('records.list', { entity: 'Transaction' }, a).data.items.length, 0, 'A não recebe registro forjado por B');
  assert.equal(call('records.list', { entity: 'Transaction' }, b).data.items.length, 1);
  const bulk = call('records.bulkCreate', { entity: 'Transaction', values: [{ ...tx('lote'), created_by_id: idOfA }] }, b);
  assert.equal(bulk.status, 'sucesso');
  assert.equal(call('records.list', { entity: 'Transaction' }, a).data.items.length, 0);
});

test('sem sessão ou com sessão inventada não há acesso a dados', { skip }, () => {
  const { call, signup } = boot();
  const a = signup('a@example.com');
  call('records.create', { entity: 'Account', values: { name: 'Conta A', type: 'checking' } }, a);
  for (const token of [undefined, 'x'.repeat(64)]) {
    const r = call('records.list', { entity: 'Account' }, token);
    assert.equal(r.status, 'erro'); assert.equal(r.httpStatus, 401);
  }
});

test('mensagens de contato anônimas não ficam legíveis para usuários comuns', { skip }, () => {
  const { call, signup } = boot();
  // O primeiro usuário cadastrado vira administrador; o teste usa um usuário comum.
  const admin = signup('admin@example.com');
  const a = signup('a@example.com');
  const sent = call('records.create', { entity: 'ContactMessage', values: { name: 'Visitante', email: 'v@example.com', message: 'mensagem de teste longa o bastante' } });
  assert.equal(sent.status, 'sucesso', JSON.stringify(sent));
  assert.equal(call('records.list', { entity: 'ContactMessage' }, a).data.items.length, 0, 'usuário comum não lê contatos');
  assert.equal(call('records.list', { entity: 'ContactMessage' }, admin).data.items.length, 1, 'administrador lê');
});
