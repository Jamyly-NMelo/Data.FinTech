/** Camada de persistência: acesso ao banco desacoplado da interface. */

import api from '@/services/api';
import { ENTITY_SCHEMAS, buildBackupPayload, replaceBackupData, toInsertable } from '@/lib/finance/backup';

// Limites do Apps Script: o resultado de cada gravação é guardado numa única célula
// (até 50 mil caracteres) e cada exclusão aceita no máximo 200 IDs.
const MAX_BATCH_ITEMS = 50;
const MAX_BATCH_CHARS = 35000;
const SYSTEM_CHARS_PER_RECORD = 300;
const DELETE_BATCH = 200;

const splitForCreate = (values) => {
  const batches = [];
  let batch = [];
  let size = 0;
  values.forEach((value) => {
    const cost = JSON.stringify(value).length + SYSTEM_CHARS_PER_RECORD;
    if (batch.length && (batch.length >= MAX_BATCH_ITEMS || size + cost > MAX_BATCH_CHARS)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(value);
    size += cost;
  });
  if (batch.length) batches.push(batch);
  return batches;
};

/** Ordem de gravação: coleções referenciadas primeiro. */
export const RESTORE_ORDER = [
  'Account',
  'Category',
  'Investment',
  'TaxScenario',
  'Debt',
  'CardInvoice',
  'Transaction',
  'Budget',
  'InvestmentOperation',
  'Goal',
  'Pricing',
];

const pageOf = (result) => {
  if (Array.isArray(result)) return { items: result, next_cursor: null, has_more: false };
  return { items: result?.items ?? [], next_cursor: result?.next_cursor ?? null, has_more: Boolean(result?.has_more) };
};

export const firstOf = (result) => pageOf(result).items[0] ?? null;

export async function fetchPage(entity, query = {}, { sort = '-created_date', limit = 50, cursor = null } = {}) {
  const options = { sort, limit };
  if (cursor) options.cursor = cursor;
  const result = await api.get('records.list', { entity, query, ...options });
  return pageOf(result);
}

export async function fetchAll(entity, query = {}, { sort = '-created_date', pageSize = 200, max = 3000 } = {}) {
  const items = [];
  let cursor = null;
  let pages = 0;
  do {
    const page = await fetchPage(entity, query, { sort, limit: pageSize, cursor });
    items.push(...page.items);
    cursor = page.has_more && page.next_cursor ? page.next_cursor : null;
    pages += 1;
  } while (cursor && items.length < max && pages < 40);
  return items;
}

export const countRecords = (entity, query = {}) => api.get('records.count', { entity, query });
export const createRecord = (entity, values) => api.post('records.create', { entity, values });
export const updateRecord = (entity, id, values) => api.post('records.update', { entity, id, values });
export const deleteRecord = (entity, id) => api.post('records.delete', { entity, id });
export const deleteRecords = async (entity, ids = []) => {
  const unique = [...new Set(ids.filter(Boolean))];
  for (let index = 0; index < unique.length; index += DELETE_BATCH) {
    const batch = unique.slice(index, index + DELETE_BATCH);
    await api.post('records.deleteMany', { entity, ids: batch, expected_count: batch.length, confirmation: 'DELETE' });
  }
  return { deleted: unique.length };
};

/** Grava em lotes. Se um lote falhar, remove o que os anteriores criaram. */
export const createRecords = async (entity, values = []) => {
  const created = [];
  try {
    for (const batch of splitForCreate(values)) {
      const result = await api.post('records.bulkCreate', { entity, values: batch });
      if (!Array.isArray(result)) throw new Error('O servidor não confirmou a gravação.');
      created.push(...result);
    }
  } catch (error) {
    if (created.length) {
      try {
        await deleteRecords(entity, created.map((record) => record.id));
      } catch (rollbackError) {
        throw new Error(`${error.message} Parte dos registros foi gravada e não pôde ser removida (${rollbackError.message}).`);
      }
    }
    throw error;
  }
  return created;
};

export const deleteAllOf = async (entity) => {
  // Sempre relê a primeira página: os registros apagados deixam de aparecer.
  for (let round = 0; round < 500; round += 1) {
    const { items } = await fetchPage(entity, {}, { limit: DELETE_BATCH });
    if (items.length === 0) return;
    await deleteRecords(entity, items.map((record) => record.id));
  }
  throw new Error(`Não foi possível limpar todos os registros de ${entity}.`);
};

/** Conjunto de trabalho usado pelos indicadores e gráficos. */
export async function loadWorkspaceData() {
  const [accounts, categories, transactions, budgets, goals, debts, investments, operations, pricings, scenarios, invoices] =
    await Promise.all([
      fetchAll('Account'),
      fetchAll('Category'),
      fetchAll('Transaction', { status: { $ne: 'cancelled' } }, { sort: '-due_date' }),
      fetchAll('Budget'),
      fetchAll('Goal'),
      fetchAll('Debt'),
      fetchAll('Investment'),
      fetchAll('InvestmentOperation', {}, { sort: '-date' }),
      fetchAll('Pricing'),
      fetchAll('TaxScenario'),
      fetchAll('CardInvoice'),
    ]);

  return { accounts, categories, transactions, budgets, goals, debts, investments, operations, pricings, scenarios, invoices };
}

/** Tudo, inclusive cancelados — usado na exportação. */
export const exportWorkspaceData = async () => {
  const [
    Account,
    Category,
    Transaction,
    Budget,
    Goal,
    Debt,
    CardInvoice,
    Investment,
    InvestmentOperation,
    Pricing,
    TaxScenario,
  ] = await Promise.all([
    fetchAll('Account'),
    fetchAll('Category'),
    fetchAll('Transaction'),
    fetchAll('Budget'),
    fetchAll('Goal'),
    fetchAll('Debt'),
    fetchAll('CardInvoice'),
    fetchAll('Investment'),
    fetchAll('InvestmentOperation'),
    fetchAll('Pricing'),
    fetchAll('TaxScenario'),
  ]);
  return {
    Account,
    Category,
    Transaction,
    Budget,
    Goal,
    Debt,
    CardInvoice,
    Investment,
    InvestmentOperation,
    Pricing,
    TaxScenario,
  };
};

async function writeCollections(collections) {
  const idMap = new Map();

  for (const entity of RESTORE_ORDER) {
    const rows = Array.isArray(collections[entity]) ? collections[entity] : [];
    if (rows.length === 0) continue;
    const references = ENTITY_SCHEMAS[entity]?.references || {};

    const prepared = rows.map((row) => {
      const record = toInsertable(row);
      Object.entries(references).forEach(([field, target]) => {
        const source = row[field];
        if (!source) return;
        const mapped = idMap.get(`${target}:${source}`);
        if (mapped) record[field] = mapped;
        else delete record[field];
      });
      return record;
    });

    const created = await createRecords(entity, prepared);
    created.forEach((record, index) => {
      const source = rows[index]?.__source_id || rows[index]?.id;
      if (source && record?.id) idMap.set(`${entity}:${source}`, record.id);
    });
  }

  return idMap;
}

/**
 * Substitui os dados do usuário pelos do arquivo validado.
 * Uma cópia de segurança é guardada antes; se algo falhar, ela é reaplicada.
 */
export const replaceWorkspaceData = async (validatedData, { onProgress } = {}) => {
  onProgress?.('Preparando cópia de segurança');
  const snapshot = buildBackupPayload(await exportWorkspaceData()).data;
  return replaceBackupData(validatedData, {
    snapshot,
    clear: async () => {
      for (const entity of RESTORE_ORDER) {
        onProgress?.(`Limpando ${entity}`);
        await deleteAllOf(entity);
      }
    },
    write: writeCollections,
    onProgress,
  });
};