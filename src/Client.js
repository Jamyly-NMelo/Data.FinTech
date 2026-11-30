// @ts-nocheck
// Cliente do backend. O navegador fala só com /api (functions/api.js), no mesmo endereço do site.
// A função acrescenta o segredo do gateway e guarda a sessão num cookie HttpOnly.
import { normalizeJsonPayload } from '@/lib/normalize-json';

const API_URL = '/api';
// Apenas um aviso de "há sessão aberta"; o token fica no cookie, que o JavaScript não lê.
const SESSION_FLAG_KEY = 'datafin.session';
const LEGACY_TOKEN_KEY = 'datafin.access_token';
const REQUEST_TIMEOUT_MS = 30000; // o site nunca fica esperando para sempre

// Ações que abrem uma sessão.
const SESSION_ACTIONS = new Set(['auth.login', 'auth.googleLogin', 'auth.verifyOtp']);
// O Apps Script exige uma chave única nestas ações, para não gravar duas vezes.
const IDEMPOTENT_ACTIONS = new Set([
  'records.create', 'records.bulkCreate', 'records.update', 'records.delete', 'records.deleteMany',
]);
// Um 401 nestas ações não significa "sessão expirada".
const NO_EXPIRY_EVENT = new Set([
  'auth.login', 'auth.googleLogin', 'auth.register', 'auth.verifyOtp', 'auth.resendOtp',
  'auth.resetPasswordRequest', 'auth.resetPassword', 'auth.logout', 'auth.publicSettings',
]);

const hasSession = () => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SESSION_FLAG_KEY) === '1';
  } catch {
    return false;
  }
};

const setSessionFlag = (open) => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(LEGACY_TOKEN_KEY);
    if (open) localStorage.setItem(SESSION_FLAG_KEY, '1');
    else localStorage.removeItem(SESSION_FLAG_KEY);
  } catch {
    /* navegador bloqueou o armazenamento */
  }
};

export const clearAccessToken = () => setSessionFlag(false);

// Faz a chamada com tempo limite e só aceita JSON como resposta.
async function fetchJson(input, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const resposta = await fetch(input, { ...init, signal: controller.signal });
    const texto = await resposta.text();
    try {
      return JSON.parse(texto);
    } catch {
      throw new Error('O servidor respondeu em formato inesperado. Tente novamente em instantes.');
    }
  } catch (erro) {
    if (erro.name === 'AbortError') throw new Error('O servidor demorou demais para responder. Tente novamente.');
    throw erro;
  } finally {
    clearTimeout(timer);
  }
}

// Todas as chamadas vão por POST em JSON; o cookie de sessão segue junto automaticamente.
async function enviar(acao, dados) {
  try {
    const corpo = normalizeJsonPayload({
      ...dados,
      action: acao,
      ...(IDEMPOTENT_ACTIONS.has(acao) ? { idempotency_key: crypto.randomUUID() } : {}),
    });
    return await fetchJson(API_URL, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    });
  } catch (erro) {
    console.error('Erro ao falar com o servidor:', erro.message);
    return { status: 'erro', mensagem: erro.message };
  }
}

export const api = {
  async obterDados(acao = 'listar', parametros = {}) {
    return enviar(acao, parametros);
  },
  async salvarDados(dados = {}) {
    const { action, ...resto } = dados;
    return enviar(action, resto);
  },
  // Leitura do PDF no navegador: o arquivo nunca sai do seu computador.
  async enviarFaturaPdf(file) {
    if (!file || file.size < 1 || file.size > 10 * 1024 * 1024) {
      throw new Error('Selecione um PDF com até 10 MiB.');
    }
    const { extractInvoicePdf } = await import('@/lib/finance/pdf-extract');
    return extractInvoicePdf(await file.arrayBuffer());
  },

};

const unwrapResult = (result) => {
  if (result?.status === 'erro' || result?.error) {
    const message = result.mensagem || result.error?.message || result.error || 'Falha ao comunicar com o servidor.';
    const error = new Error(message);
    error.status = result.httpStatus || result.statusCode;
    error.data = result;
    throw error;
  }
  return result && Object.hasOwn(result, 'data') ? result.data : result;
};

async function chamar(action, payload) {
  const tinhaSessao = hasSession();
  const bruto = await enviar(action, payload);
  let dados;
  try {
    dados = unwrapResult(bruto);
  } catch (erro) {
    // Sessão vencida ou inválida: avisa o app para encerrar a sessão e voltar ao login.
    if (tinhaSessao && erro.status === 401 && !NO_EXPIRY_EVENT.has(action) && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('datafin:session-expired'));
    }
    throw erro;
  }
  if (SESSION_ACTIONS.has(action) || action === 'auth.me') setSessionFlag(true);
  return dados;
}

export async function get(action = 'listar', params = {}) {
  return chamar(action, params);
}

export async function post(action, payload = {}) {
  return chamar(action, payload);
}

api.get = get;
api.post = post;

export default api;
