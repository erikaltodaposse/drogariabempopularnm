// Contagem guiada pelo Inova Pharma. Funções puras: leitura dos CSVs do Inova, escolha dos produtos do dia
// e bônus da semana. Nada aqui toca banco ou Express.
import { addDays, weekdayOf } from './date.js';

// Quantos produtos a pessoa conta por dia (combinado com o Erik em 17/12).
export const DAILY_ITEMS = 15;
// Produto contado há menos de 30 dias não volta para a lista: dá tempo de a gerência ajustar no Inova.
export const RECOUNT_DAYS = 30;

// Por que o produto entrou na lista. A funcionária não vê o motivo (a contagem é às cegas); a gerência vê.
export const REASONS = {
  negativo: 'Estoque negativo no Inova',
  falta: 'Faltou para cliente, mas o Inova diz que tem',
  zerado_a: 'Curva A zerado no Inova, com venda recente',
  zerado: 'Zerado no Inova, com venda recente',
  geral: 'Contagem geral da loja',
};

/** Lê um CSV do Inova: separador ";", aspas duplas, BOM opcional. Devolve [{ coluna: valor }]. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ';') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  if (rows.length === 0) return [];
  // Cópias vindas do Google Docs escapam o sublinhado ("estoque\_atual").
  const header = rows[0].map((c) => c.trim().replace(/\\_/g, '_').toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((key, i) => [key, (r[i] ?? '').trim()])));
}

/** Qual relatório do Inova é: "faltas" (faltas_30d.csv), "estoque" (estoque_completo.csv) ou "repor" (estoque_para_repor.csv). */
export function detectKind(rows) {
  const cols = new Set(Object.keys(rows[0] ?? {}));
  if (cols.has('produto') && cols.has('vezes_em_falta')) return 'faltas';
  if (cols.has('produto') && cols.has('estoque_loja')) return 'estoque';
  if (cols.has('produto') && cols.has('estoque') && cols.has('curva_abc')) return 'repor';
  return null;
}

// Controlados da Portaria 344 (C1, B1, A3...) ficam com o farmacêutico, fora da lista da atendente.
const CONTROLLED_RE = /(^|[\s(/-])(A[123]|B[12]|C[1-5])($|[\s)/-])|344\/98/i;
export function isControlled(name) {
  return CONTROLLED_RE.test(String(name));
}

const saleDate = (value) => (/^\d{4}-\d{2}-\d{2}/.test(value ?? '') ? value.slice(0, 10) : null);

function num(value) {
  if (value == null || String(value).trim() === '') return null;
  const n = Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function curve(value) {
  const v = String(value ?? '').trim().toUpperCase();
  return ['A', 'B', 'C'].includes(v) ? v : null;
}

/** Chave estável do produto: o código de barras; sem ele, o nome. */
export function itemKey(ean, name) {
  const e = String(ean ?? '').replace(/\D/g, '');
  return e ? `ean:${e}` : `nome:${String(name).trim().toUpperCase().replace(/\s+/g, ' ')}`;
}

/**
 * Linhas do CSV já normalizadas para gravar em inova_items. Linhas sem produto saem.
 * Devolve { kind, items } ou { error }.
 */
export function readInovaCsv(text) {
  const rows = parseCsv(text);
  if (rows.length === 0) return { error: 'O arquivo está vazio.' };
  const kind = detectKind(rows);
  if (!kind) {
    return { error: 'Não reconheci este arquivo. Envie o estoque_para_repor.csv, o faltas_30d.csv ou o estoque_completo.csv exportados do Inova.' };
  }
  const items = [];
  const seen = new Set();
  for (const r of rows) {
    const name = (r.produto ?? '').trim();
    if (!name) continue;
    const ean = (r.ean ?? '').replace(/\D/g, '') || null;
    const key = itemKey(ean, name);
    if (seen.has(key)) continue; // o mesmo produto duas vezes no arquivo: vale a primeira linha
    seen.add(key);
    const base = { key, ean, name, curve: curve(r.curva_abc), controlled: isControlled(name) };
    if (kind === 'repor') {
      items.push({
        ...base,
        stock: num(r.estoque),
        min_stock: num(r.estoque_minimo_demanda),
        ideal_stock: num(r.estoque_ideal_demanda),
        last_sale: saleDate(r.ultima_venda),
        price: num(r.preco_venda),
      });
    } else if (kind === 'estoque') {
      items.push({ ...base, stock: num(r.estoque_loja), last_sale: saleDate(r.ultima_venda), price: num(r.preco_venda) });
    } else {
      items.push({
        ...base,
        stock: num(r.estoque_atual),
        shortage_times: Math.max(0, Math.trunc(num(r.vezes_em_falta) ?? 0)),
        last_shortage: (r.ultima_falta ?? '').trim() || null,
      });
    }
  }
  if (items.length === 0) return { error: 'O arquivo não tem nenhum produto.' };
  return { kind, items };
}

/**
 * Produtos do dia, em ordem de prioridade:
 * 1. estoque negativo no Inova (com certeza errado), do mais negativo para o menos;
 * 2. faltou para cliente mas o Inova diz que tem (produto perdido na loja ou número errado);
 * 3. curva A zerado no Inova com venda nos últimos 60 dias;
 * 4. outros zerados com venda nos últimos 60 dias, curva B antes de C;
 * 5. o resto da loja (só com o estoque completo importado): produtos com estoque, primeiro os nunca contados,
 *    depois os contados há mais tempo; dentro disso, curva A, B, C e venda mais recente.
 * Ficam de fora os controlados e quem foi contado há menos de RECOUNT_DAYS dias (`recent` = ids).
 * `lastCount` = Map de id do produto para a data da última contagem. `items` = linhas de inova_items. Devolve [{ item, reason }].
 */
export function pickItems(items, { recent = new Set(), lastCount = new Map(), today, limit = DAILY_ITEMS } = {}) {
  const pool = items.filter((i) => !i.controlled && !recent.has(i.id) && i.stock != null);
  const saleFrom = today ? addDays(today, -60) : null;
  const sold = (i) => Boolean(i.last_sale) && (!saleFrom || i.last_sale >= saleFrom);
  const rank = { A: 0, B: 1, C: 2 };
  const byName = (a, b) => a.name.localeCompare(b.name, 'pt-BR');
  const groups = [
    ['negativo', pool.filter((i) => i.stock < 0).sort((a, b) => a.stock - b.stock || byName(a, b))],
    ['falta', pool.filter((i) => i.in_shortage && i.stock > 0)
      .sort((a, b) => b.shortage_times - a.shortage_times || String(b.last_shortage ?? '').localeCompare(String(a.last_shortage ?? '')) || byName(a, b))],
    ['zerado_a', pool.filter((i) => i.stock === 0 && i.curve === 'A' && sold(i))
      .sort((a, b) => b.last_sale.localeCompare(a.last_sale) || byName(a, b))],
    ['zerado', pool.filter((i) => i.stock === 0 && i.curve !== 'A' && sold(i))
      .sort((a, b) => (rank[a.curve] ?? 3) - (rank[b.curve] ?? 3) || b.last_sale.localeCompare(a.last_sale) || byName(a, b))],
    ['geral', pool.filter((i) => i.in_full && i.stock > 0)
      .sort((a, b) => (lastCount.get(a.id) ?? '').localeCompare(lastCount.get(b.id) ?? '')
        || (rank[a.curve] ?? 3) - (rank[b.curve] ?? 3) || (b.last_sale ?? '').localeCompare(a.last_sale ?? '') || byName(a, b))],
  ];
  const picked = [];
  const used = new Set();
  for (const [reason, list] of groups) {
    for (const item of list) {
      if (picked.length >= limit) return picked;
      if (used.has(item.id)) continue;
      used.add(item.id);
      picked.push({ item, reason });
    }
  }
  return picked;
}

/** Pontos da tarefa pela parte da lista contada: 15 de 15 valem tudo, 10 de 15 valem 2/3. */
export function listPoints(taskPoints, counted, total) {
  if (!total || counted <= 0) return 0;
  return Math.round((taskPoints * Math.min(counted, total)) / total);
}

/** Segunda-feira da semana de `date` (a semana da drogaria vai de segunda a sábado). */
export function weekStart(date) {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

/**
 * Bônus da semana: ganha quem fizer `target` pontos na semana e completar a lista do Inova em pelo menos
 * `countDays` dias. `points` = soma dos pontos da semana; `fullLists` = dias com a lista toda contada.
 */
export function weekBonus({ points, fullLists, target, countDays, value }) {
  const pointsOk = points >= target;
  const countsOk = fullLists >= countDays;
  return {
    points,
    target,
    full_lists: fullLists,
    count_days: countDays,
    points_left: Math.max(0, target - points),
    lists_left: Math.max(0, countDays - fullLists),
    achieved: pointsOk && countsOk,
    value,
  };
}

/**
 * Sequência de dias com a lista do Inova completa. `days` = [{ date, full }] em ordem de data, só dias que
 * tiveram lista (domingo, feriado ou dia sem dados não quebram a sequência). O dia de hoje ainda incompleto
 * também não quebra: a pessoa ainda pode terminar. `best` = maior sequência já feita.
 */
export function streakOf(days, today) {
  let best = 0;
  let run = 0;
  for (const d of days) {
    if (d.full) best = Math.max(best, ++run);
    else if (d.date !== today) run = 0;
  }
  let current = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    if (d.full) current++;
    else if (d.date === today) continue;
    else break;
  }
  return { current, best };
}

/**
 * Situação de cada dia da semana (segunda a sábado) para as bolinhas da tela: full (lista completa),
 * partial (contou parte ou nada num dia que já passou), today (hoje, ainda contando), future, none (sem lista).
 */
export function weekDots(from, lists, today) {
  const byDate = new Map(lists.map((l) => [l.date, l]));
  return Array.from({ length: 6 }, (_, i) => {
    const date = addDays(from, i);
    const l = byDate.get(date);
    const base = { date, counted: l?.counted ?? 0, total: l?.total ?? 0 };
    if (l && l.total > 0 && l.counted >= l.total) return { ...base, status: 'full' };
    if (date === today) return { ...base, status: 'today' };
    if (date > today) return { ...base, status: 'future' };
    return { ...base, status: l ? 'partial' : 'none' };
  });
}
