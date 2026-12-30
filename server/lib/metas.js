// Meta e supermeta de vendas do mês. Os valores e o vendido vêm do painel da Selma (GET /api/metas, com a mesma
// PAINEL_CHAVE que ele usa para ler o Checkpoint): este repositório é público e não guarda faturamento nem metas.
import { addDays, weekdayOf } from './date.js';

const TTL_MS = 10 * 60 * 1000;
const CLOSED_DAYS = new Set(['01-01', '12-25']);

/** Dias de loja aberta (segunda a sábado, menos 1º de janeiro e Natal) de `from` até o fim do mês, contando `from`. */
export function openDaysLeft(from) {
  let n = 0;
  for (let d = from; d.slice(0, 7) === from.slice(0, 7); d = addDays(d, 1)) {
    if (weekdayOf(d) !== 0 && !CLOSED_DAYS.has(d.slice(5))) n++;
  }
  return n;
}

const level = (m) => (m.vendido >= m.supermeta ? 'supermeta' : m.vendido >= m.meta ? 'meta' : 'nenhuma');

/** O que o cartão mostra: o mês de hoje (ou o primeiro que vem, antes de as metas começarem) e os já encerrados. */
export function goalView(data, today) {
  const month = today.slice(0, 7);
  const months = [...(data?.meses ?? [])].sort((a, b) => a.mes.localeCompare(b.mes));
  const current = months.find((m) => m.mes === month);
  const next = months.find((m) => m.mes > month);
  if (!current && !next) return null;
  const history = months
    .filter((m) => m.mes < month && m.vendido != null)
    .map((m) => ({ month: m.mes, sold: m.vendido, level: level(m) }))
    .reverse();
  if (!current) return { started: false, month: next.mes, goal: next.meta, super_goal: next.supermeta, history };

  const sold = current.vendido ?? 0;
  const reached = level({ ...current, vendido: sold });
  const target = reached === 'nenhuma' ? current.meta : current.supermeta;
  const left = Math.max(0, target - sold);
  const days = openDaysLeft(today);
  return {
    started: true,
    month,
    goal: current.meta,
    super_goal: current.supermeta,
    sold,
    level: reached,
    left,
    days_left: days,
    per_day: left > 0 && days > 0 ? Math.ceil(left / days) : null,
    updated_at: data.atualizado_em ?? null,
    history,
  };
}

/** Lê o painel com cache de 10 minutos. Se ele falhar, vale a última leitura boa; sem nenhuma, devolve null. */
export function goalsSource({ url, key, fetchImpl = (...args) => fetch(...args) }) {
  let cache = { at: 0, data: null };
  return async (now = new Date()) => {
    if (!url || !key) return null;
    if (now.getTime() - cache.at < TTL_MS) return cache.data;
    try {
      const res = await fetchImpl(`${url.replace(/\/+$/, '')}/api/metas`, {
        headers: { 'X-Painel-Chave': key }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`o painel respondeu ${res.status}`);
      cache = { at: now.getTime(), data: await res.json() };
    } catch (err) {
      console.error(`[metas] ${err.message}`);
    }
    return cache.data;
  };
}
