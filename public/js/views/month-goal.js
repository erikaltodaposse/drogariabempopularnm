// "Meta do mês": quanto a loja já vendeu, a meta e a supermeta, e se os meses anteriores bateram.
import { api } from '../api.js';
import { h, fill } from '../dom.js';

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthName = (key) => MONTHS[Number(key.slice(5, 7)) - 1];
const upper = (s) => s.replace(/^./, (c) => c.toUpperCase());
const money = (v) => `R$ ${Math.round(v).toLocaleString('pt-BR')}`;
const RESULT = { supermeta: '🏆 Supermeta batida', meta: '✓ Meta batida', nenhuma: 'Não bateu' };

function headline(g) {
  if (g.level === 'supermeta') return { done: true, text: 'Supermeta batida! Parabéns, equipe!' };
  const perDay = g.per_day ? ` São cerca de ${money(g.per_day)} por dia de loja aberta.` : '';
  if (g.level === 'meta') return { done: true, text: `Meta batida! Faltam ${money(g.left)} para a supermeta.${perDay}` };
  return { done: false, text: `Faltam ${money(g.left)} para a meta.${perDay}` };
}

function goalRow(label, sold, target) {
  const pct = Math.min(100, Math.floor((sold / target) * 100));
  return h('div', { class: 'mg-row' },
    h('p', {}, h('strong', {}, `${label}: ${money(target)}`), h('span', {}, sold >= target ? '✓ batida' : `${pct}%`)),
    h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: 'bar-fill', style: `width:${pct}%` })));
}

export function monthGoalSection() {
  const root = h('section', { class: 'card month-goal', 'aria-labelledby': 'month-goal-title', hidden: true });

  function render(g) {
    root.hidden = !g;
    if (!g) return;
    const title = h('div', { class: 'sec-head' }, h('h2', { id: 'month-goal-title' }, `Meta de ${monthName(g.month)}`));
    const history = g.history.length > 0 && h('ul', { class: 'mw-weeks', 'aria-label': 'Meses anteriores' }, g.history.map((m) =>
      h('li', { class: m.level === 'nenhuma' ? '' : 'won' }, h('span', {}, upper(monthName(m.month))), h('span', {}, RESULT[m.level]))));
    if (!g.started) {
      fill(root, title,
        h('p', { class: 'goal-msg' }, `Começa em ${monthName(g.month)}. A meta é de toda a equipe.`),
        h('p', { class: 'mg-target' }, h('strong', {}, 'Meta: '), money(g.goal)),
        h('p', { class: 'mg-target' }, h('strong', {}, 'Supermeta: '), money(g.super_goal)),
        history);
      return;
    }
    const head = headline(g);
    const at = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d:\d\d)/.exec(g.updated_at ?? '');
    fill(root, title,
      h('p', { class: `goal-msg${head.done ? ' done' : ''}`, role: 'status' }, head.text),
      h('p', { class: 'big' }, `${money(g.sold)} vendidos`),
      goalRow('Meta', g.sold, g.goal),
      goalRow('Supermeta', g.sold, g.super_goal),
      at && h('p', { class: 'muted' }, `Vendas da loja até ${at[3]}/${at[2]} às ${at[4]}`),
      history);
  }

  api.monthGoal().then((res) => render(res.goal)).catch(() => {
    // O cartão é um extra: se falhar, o resto do dia continua funcionando.
  });
  return root;
}
