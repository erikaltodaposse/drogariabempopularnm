// Meta e supermeta de vendas do dia. Os valores e o vendido vêm do painel da Selma (GET /api/metas, com a mesma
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

const level = (sold, meta, supermeta) => (sold >= supermeta ? 'supermeta' : sold >= meta ? 'meta' : 'nenhuma');
const isOpen = (d) => weekdayOf(d) !== 0 && !CLOSED_DAYS.has(d.slice(5));

/** Meta do dia: a do mês dividida pelos dias de loja aberta do mês. */
function dayGoal(m) {
  const days = openDaysLeft(`${m.mes}-01`);
  return { goal: Math.round(m.meta / days), super_goal: Math.round(m.supermeta / days) };
}

/**
 * O que o cartão mostra: o dia de hoje, a semana dia a dia e o mês só em porcentagem. Os valores do mês em reais
 * nunca saem daqui: o Erik não quer que os funcionários vejam quanto a loja vende no mês.
 */
export function goalView(data, today) {
  const month = today.slice(0, 7);
  const months = [...(data?.meses ?? [])].sort((a, b) => a.mes.localeCompare(b.mes));
  const current = months.find((m) => m.mes === month);
  if (!current) {
    const next = months.find((m) => m.mes > month);
    return next ? { started: false, month: next.mes, ...dayGoal(next) } : null;
  }

  const sales = data.dias ?? {};
  const { goal, super_goal } = dayGoal(current);
  const sold = sales[today] ?? 0;
  const reached = level(sold, goal, super_goal);
  const target = reached === 'nenhuma' ? goal : super_goal;

  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const week = Array.from({ length: 6 }, (_, i) => {
    const date = addDays(monday, i);
    const m = months.find((x) => x.mes === date.slice(0, 7));
    let status;
    if (!isOpen(date)) status = 'closed';
    else if (date > today) status = 'future';
    else if (!m || (sales[date] == null && date !== today)) status = 'none';
    else {
      const g = dayGoal(m);
      status = level(sales[date] ?? 0, g.goal, g.super_goal);
      if (status === 'nenhuma') status = date === today ? 'today' : 'missed';
    }
    return { date, status };
  });

  const total = current.vendido ?? 0;
  const history = months
    .filter((m) => m.mes < month && m.vendido != null)
    .map((m) => ({ month: m.mes, level: level(m.vendido, m.meta, m.supermeta) }))
    .reverse();
  return {
    started: true,
    open: isOpen(today),
    month,
    goal,
    super_goal,
    sold,
    level: reached,
    left: Math.max(0, target - sold),
    week,
    month_pct: Math.min(100, Math.floor((total / current.meta) * 100)),
    month_level: level(total, current.meta, current.supermeta),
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
