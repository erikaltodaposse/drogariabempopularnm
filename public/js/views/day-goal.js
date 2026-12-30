// "Meta do dia": quanto a loja vendeu hoje, a meta e a supermeta do dia, a semana e o mês só em porcentagem.
import { api } from '../api.js';
import { h, fill } from '../dom.js';

const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthName = (key) => MONTHS[Number(key.slice(5, 7)) - 1];
const upper = (s) => s.replace(/^./, (c) => c.toUpperCase());
const money = (v) => `R$ ${Math.round(v).toLocaleString('pt-BR')}`;
const RESULT = { supermeta: '🏆 Supermeta batida', meta: '✓ Meta batida', nenhuma: 'Não bateu' };
const DOT = {
  supermeta: ['full', '🏆', 'supermeta batida'],
  meta: ['full', '✓', 'meta batida'],
  missed: ['partial', '', 'não bateu a meta'],
  today: ['today', '', 'hoje'],
  future: ['future', '', 'ainda vai chegar'],
  closed: ['closed', '–', 'loja fechada'],
  none: ['none', '', 'sem meta'],
};

function headline(g) {
  if (!g.open) return { done: false, text: 'Loja fechada hoje.' };
  if (g.level === 'supermeta') return { done: true, text: 'Supermeta do dia batida! Parabéns, equipe!' };
  if (g.level === 'meta') return { done: true, text: `Meta do dia batida! Faltam ${money(g.left)} para a supermeta.` };
  return { done: false, text: `Faltam ${money(g.left)} para a meta de hoje.` };
}

function bar(pct) {
  return h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: 'bar-fill', style: `width:${pct}%` }));
}

function goalRow(label, sold, target) {
  const pct = Math.min(100, Math.floor((sold / target) * 100));
  return h('div', { class: 'mg-row' },
    h('p', {}, h('strong', {}, `${label}: ${money(target)}`), h('span', {}, sold >= target ? '✓ batida' : `${pct}%`)),
    bar(pct));
}

export function dayGoalSection() {
  const root = h('section', { class: 'card day-goal', 'aria-labelledby': 'day-goal-title', hidden: true });

  function render(g) {
    root.hidden = !g;
    if (!g) return;
    const title = h('div', { class: 'sec-head' }, h('h2', { id: 'day-goal-title' }, 'Meta do dia'));
    if (!g.started) {
      fill(root, title,
        h('p', { class: 'goal-msg' }, `Começa em ${monthName(g.month)}. A meta é de toda a equipe.`),
        h('p', { class: 'mg-target' }, h('strong', {}, 'Meta: '), `${money(g.goal)} por dia`),
        h('p', { class: 'mg-target' }, h('strong', {}, 'Supermeta: '), `${money(g.super_goal)} por dia`));
      return;
    }
    const head = headline(g);
    const at = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d:\d\d)/.exec(g.updated_at ?? '');
    const monthText = g.month_level === 'nenhuma' ? `${g.month_pct}% da meta` : RESULT[g.month_level];
    fill(root, title,
      h('p', { class: `goal-msg${head.done ? ' done' : ''}`, role: 'status' }, head.text),
      g.open && [
        h('p', { class: 'big' }, `${money(g.sold)} vendidos hoje`),
        goalRow('Meta', g.sold, g.goal),
        goalRow('Supermeta', g.sold, g.super_goal),
        at && h('p', { class: 'muted' }, `Vendas da loja até ${at[3]}/${at[2]} às ${at[4]}`),
      ],
      h('ol', { class: 'mw-dots', 'aria-label': 'Metas da semana' }, g.week.map((d, i) => {
        const [cls, mark, label] = DOT[d.status];
        return h('li', { class: `mw-dot ${cls}`, title: label },
          h('span', { class: 'mw-ball', 'aria-hidden': 'true' }, mark),
          h('span', { class: 'mw-day' }, WEEKDAYS[i]),
          h('span', { class: 'sr-only' }, `: ${label}`));
      })),
      h('div', { class: 'mg-row' },
        h('p', {}, h('strong', {}, upper(monthName(g.month))), h('span', {}, monthText)),
        bar(g.month_pct)),
      g.history.length > 0 && h('ul', { class: 'mw-weeks', 'aria-label': 'Meses anteriores' }, g.history.map((m) =>
        h('li', { class: m.level === 'nenhuma' ? '' : 'won' }, h('span', {}, upper(monthName(m.month))), h('span', {}, RESULT[m.level])))));
  }

  api.dayGoal().then((res) => render(res.goal)).catch(() => {
    // O cartão é um extra: se falhar, o resto do dia continua funcionando.
  });
  return root;
}
