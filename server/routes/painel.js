// Resumo para o painel da Selma (dashboard externo): contagem de estoque e tarefas do dia, em números agregados.
// Não exige sessão: é lido por outro servidor com a chave PAINEL_CHAVE (variável de ambiente), enviada em
// `X-Painel-Chave` ou `?chave=`. Sem a variável, a rota fica desligada. Não devolve PIN, foto nem anotação pessoal.
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { ah, sendError } from '../http.js';
import { dateKey, todayKey, addDays } from '../lib/date.js';
import { getSettings, isWorkday } from '../lib/checklist.js';
import { loadDayRows, summarize, dayStats } from '../lib/report.js';

function keyMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Dias úteis no intervalo (from, to], pelo calendário de expediente. */
function workdaysBetween(settings, from, to) {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (isWorkday(settings, d)) n++;
  return n;
}

/** Soma `n` dias úteis a partir de `from`. */
function addWorkdays(settings, from, n) {
  let d = from;
  while (n > 0) { d = addDays(d, 1); if (isWorkday(settings, d)) n--; }
  return d;
}

/** Contagem em andamento (ou terminada) em números: andamento, onde parou, quem contou e ritmo. */
export function countSummary(count, parts, { today, settings }) {
  const done = parts.filter((p) => p.done_at).sort((a, b) => a.done_at.localeCompare(b.done_at));
  const next = parts.find((p) => !p.done_at) ?? null;
  const last = done.at(-1) ?? null;
  const days = [...new Set(done.map((p) => dateKey(new Date(p.done_at))))].sort();
  const lastDay = days.at(-1) ?? null;
  const byPerson = new Map();
  for (const p of done) {
    const k = p.done_by_name ?? '?';
    const cur = byPerson.get(k) ?? { nome: k, partes: 0, dias: new Set() };
    cur.partes++; cur.dias.add(dateKey(new Date(p.done_at)));
    byPerson.set(k, cur);
  }
  const porDia = days.length ? done.length / days.length : null;
  const restantes = parts.length - done.length;
  const diasPrevistos = porDia && restantes ? Math.ceil(restantes / porDia) : 0;
  return {
    id: count.id,
    titulo: count.title,
    criada_em: count.created_at,
    terminada_em: count.closed_at ?? null,
    total: parts.length,
    feitas: done.length,
    comecou_em: done[0]?.done_at ?? null,
    ultima: last ? { nome: last.name, por: last.done_by_name ?? null, em: last.done_at } : null,
    proxima: next ? { nome: next.name, nota: next.note ?? null, nota_por: next.note_by_name ?? null, nota_em: next.note_at ?? null } : null,
    dias_com_contagem: days.length,
    partes_por_dia: porDia ? Math.round(porDia * 10) / 10 : null,
    // Dias úteis passados sem ninguém contar, desde a última parte (ou desde a criação, se nada foi contado).
    dias_uteis_sem_contar: count.closed_at ? 0 : workdaysBetween(settings, lastDay ?? dateKey(new Date(count.created_at)), today),
    previsao_fim: !count.closed_at && diasPrevistos ? addWorkdays(settings, today, diasPrevistos) : null,
    por_pessoa: [...byPerson.values()].map((v) => ({ nome: v.nome, partes: v.partes, dias: v.dias.size })).sort((a, b) => b.partes - a.partes),
  };
}

export function painelRouter({ chave = process.env.PAINEL_CHAVE || '' } = {}) {
  const router = express.Router();

  router.get('/resumo', ah(async (req, res) => {
    if (!chave) return sendError(res, 503, 'painel_off', 'Defina PAINEL_CHAVE para ligar o resumo do painel.');
    if (!keyMatches(req.get('x-painel-chave') ?? req.query.chave, chave)) {
      return sendError(res, 401, 'invalid_key', 'Chave do painel inválida.');
    }
    const db = req.app.locals.db;
    const now = req.app.locals.now();
    const today = todayKey(now);
    const settings = await getSettings(db);
    const partsSql = `SELECT p.*, d.name AS done_by_name, n.name AS note_by_name
      FROM stock_count_parts p LEFT JOIN users d ON d.id = p.done_by LEFT JOIN users n ON n.id = p.note_by
      WHERE p.count_id = ? ORDER BY p.position, p.id`;
    const view = async (c) => countSummary(c, await db.all(partsSql, [c.id]), { today, settings });

    const abertas = await db.all('SELECT * FROM stock_counts WHERE closed_at IS NULL AND cancelled_at IS NULL ORDER BY created_at, id');
    const fechadas = await db.all('SELECT * FROM stock_counts WHERE closed_at IS NOT NULL AND cancelled_at IS NULL ORDER BY closed_at DESC LIMIT 10');

    // Equipe: o dia de hoje de cada um e a adesão dos últimos 30 dias.
    const from30 = addDays(today, -30);
    const employees = await db.all("SELECT id, name, created_at FROM users WHERE role = 'employee' AND active = 1 ORDER BY id");
    const equipe = [];
    for (const emp of employees) {
      const rows = await loadDayRows(db, emp.id, from30, today);
      const todayRow = rows.find((r) => r.date === today) ?? null;
      const s = summarize(rows, { today, meta: settings.meta, bonusBase: 0, workdays: settings.workdays, from: from30 > emp.created_at.slice(0, 10) ? from30 : emp.created_at.slice(0, 10), to: today });
      const t = todayRow ? dayStats(todayRow) : null;
      equipe.push({
        nome: emp.name,
        hoje: t ? { feitas: t.done, total: t.total, pontos: t.earned, meta: settings.meta, fechou: Boolean(todayRow.closed_at) } : null,
        dias30: { trabalhados: s.worked_days, adesao: s.adherence, faixa: s.tier?.label ?? null, faltas: s.missing_workdays, pontualidade: s.punctuality.ratio },
      });
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      hoje: today,
      expediente: isWorkday(settings, today),
      loja: settings.storeName,
      contagem: { aberta: abertas.length ? await view(abertas[0]) : null, outras_abertas: abertas.length > 1 ? abertas.length - 1 : 0, terminadas: await Promise.all(fechadas.map(view)) },
      equipe,
    });
  }));

  return router;
}
