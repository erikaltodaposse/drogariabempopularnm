// "Minha semana": para quem tem a contagem guiada do Inova acompanhar a própria evolução. Mostra o bônus da semana
// (um dia por bolinha), a sequência de listas completas, o que o trabalho já resolveu e os bônus do mês.
// Só totais: o estoque do Inova continua fora da tela (contagem às cegas).
import { api } from '../api.js';
import { h, fill } from '../dom.js';

const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const DOT_LABEL = { full: 'lista completa', partial: 'lista incompleta', today: 'hoje', future: 'ainda vai chegar', none: 'sem lista' };

const money = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',').replace(',00', '')}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function bar(done, total) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: 'bar-fill', style: `width:${pct}%` }));
}

/** Frase do topo: comemora a lista de hoje e diz o que falta para o bônus. */
function headline(p) {
  const w = p.week;
  if (w.achieved) return { done: true, text: `Bônus da semana garantido: ${money(w.value)}!` };
  const missing = [];
  if (w.lists_left > 0) missing.push(plural(w.lists_left, 'lista completa', 'listas completas'));
  if (w.points_left > 0) missing.push(`${w.points_left} pontos`);
  const tail = `Faltam ${missing.join(' e ')} para os ${money(w.value)}.`;
  if (p.today_full) {
    const more = w.lists_left > 0 ? ` Mais ${plural(w.lists_left, 'dia', 'dias')} e o bônus é seu.` : ` ${tail}`;
    return { done: true, text: `Lista de hoje completa!${more}` };
  }
  return { done: false, text: tail };
}

export function myWeekSection() {
  const root = h('section', { class: 'card my-week', 'aria-labelledby': 'my-week-title', hidden: true });

  function render(p) {
    if (!p) {
      root.hidden = true;
      return;
    }
    root.hidden = false;
    const w = p.week;
    const head = headline(p);
    const streakText = p.streak.current > 0
      ? `${p.streak.current === 1 ? 'dia' : 'dias seguidos'} com a lista completa`
      : 'Complete a lista hoje para começar uma sequência';
    fill(
      root,
      h('div', { class: 'sec-head' }, h('h2', { id: 'my-week-title' }, 'Minha semana')),
      h('p', { class: `goal-msg${head.done ? ' done' : ''}`, role: 'status' }, head.text),

      h('div', { class: 'mw-bonus' },
        h('p', {}, h('strong', {}, `${w.points} de ${w.target} pontos`), ` · ${w.full_lists} de ${w.count_days} listas completas`),
        bar(w.points, w.target),
        h('ol', { class: 'mw-dots', 'aria-label': 'Listas da semana' }, w.days.map((d, i) =>
          h('li', { class: `mw-dot ${d.status}`, title: DOT_LABEL[d.status] },
            h('span', { class: 'mw-ball', 'aria-hidden': 'true' }, d.status === 'full' ? '✓' : d.status === 'today' && d.total ? String(d.counted) : ''),
            h('span', { class: 'mw-day' }, WEEKDAYS[i]),
            h('span', { class: 'sr-only' }, `: ${DOT_LABEL[d.status]}${d.status === 'today' && d.total ? `, ${d.counted} de ${d.total}` : ''}`))))),

      h('div', { class: 'inova-stats mw-stats' },
        h('div', {}, h('strong', {}, `🔥 ${p.streak.current}`), h('span', {}, streakText),
          p.streak.best > 0 && h('span', { class: 'when' }, `Seu recorde: ${p.streak.best}`)),
        h('div', {}, h('strong', {}, String(p.impact.counted)), h('span', {}, 'produtos conferidos por você')),
        h('div', {}, h('strong', {}, String(p.impact.found)), h('span', {}, 'diferenças que você achou'),
          p.impact.fixed > 0 && h('span', { class: 'when' }, `${p.impact.fixed} já acertadas no Inova`))),

      h('div', { class: 'mw-month' },
        h('p', {}, h('strong', {}, `${MONTHS[Number(p.month.key.slice(5, 7)) - 1].replace(/^./, (c) => c.toUpperCase())}: `),
          p.month.won > 0 ? `${plural(p.month.won, 'bônus ganho', 'bônus ganhos')} (${money(p.month.value)})` : 'nenhum bônus ainda. Esta semana pode ser a primeira!'),
        h('ul', { class: 'mw-weeks', 'aria-label': 'Últimas 4 semanas' }, p.recent.map((r) =>
          h('li', { class: r.achieved ? 'won' : r.current ? 'now' : '' },
            h('span', {}, r.current ? 'Esta semana' : `Semana de ${r.from.slice(8, 10)}/${r.from.slice(5, 7)}`),
            h('span', {}, r.achieved ? `✓ ${money(w.value)}` : r.current ? `${r.points} pts até agora` : `${r.points} pts`))))),
    );
  }

  async function refresh() {
    try {
      render((await api.inovaProgress()).progress);
    } catch {
      // O cartão é um extra: se falhar, o resto do dia continua funcionando.
    }
  }

  refresh();
  return { root, refresh };
}
