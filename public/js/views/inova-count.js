// Contagem guiada do Inova na tela do funcionário: os produtos do dia, um campo para a quantidade achada e o
// andamento. A contagem é às cegas: o número do sistema não aparece aqui.
import { api } from '../api.js';
import { h, fill, showError } from '../dom.js';
import { formatTime } from '../format.js';

function progressBar(done, total) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: 'bar-fill', style: `width:${pct}%` }));
}

/**
 * Lista de hoje, dentro da tarefa "contagem guiada do Inova" do checklist.
 * `onChange`: chamado depois de cada contagem salva (os pontos do dia mudam).
 */
export function inovaCountSection({ onChange = null } = {}) {
  const root = h('div', { class: 'counts inova' });
  const error = h('p', { class: 'alert alert-error', role: 'alert', hidden: true });
  let list = null;
  let editing = null; // id do produto com o campo aberto para corrigir
  let pending = false;

  async function act(fn, focusId) {
    if (pending) return;
    pending = true;
    showError(error, '');
    try {
      list = (await fn()).list;
      editing = null;
      render(focusId);
      onChange?.();
    } catch (err) {
      showError(error, err.message);
    } finally {
      pending = false;
    }
  }

  function itemRow(item, index) {
    const counted = item.counted_qty != null;
    const name = h('span', { class: 'task-text' }, item.name);
    const meta = h('span', { class: 'task-meta' },
      item.ean && h('span', { class: 'when' }, `Cód. ${item.ean}`),
      counted && h('span', { class: 'tag tag-soft' }, `Contado: ${item.counted_qty}`),
      counted && item.counted_at && h('span', { class: 'when' }, `às ${formatTime(item.counted_at)}`));
    if (counted && editing !== item.id) {
      return h('li', { class: 'task-item inova-item done' },
        h('div', { class: 'task done', id: `inova-${item.id}`, tabindex: '-1' },
          h('span', { class: 'box', 'aria-hidden': 'true' }),
          h('span', { class: 'task-body' }, name, meta)),
        !list.closed && h('button', { type: 'button', class: 'link-btn', onclick: () => { editing = item.id; render(`qty-${item.id}`); } }, 'Corrigir'));
    }
    const input = h('input', {
      id: `qty-${item.id}`,
      type: 'number',
      inputmode: 'numeric',
      min: '0',
      max: '99999',
      step: '1',
      value: counted ? String(item.counted_qty) : '',
      'aria-label': `Quantidade achada de ${item.name}`,
      disabled: list.closed,
    });
    const nextId = list.items[index + 1] ? `qty-${list.items[index + 1].id}` : null;
    const save = () => {
      const qty = input.value.trim();
      if (qty === '') { showError(error, 'Digite a quantidade que achou (0 se não achou nenhum).'); input.focus(); return; }
      act(() => api.inovaCount(item.id, Number(qty)), counted ? `inova-${item.id}` : nextId ?? `inova-${item.id}`);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    return h('li', { class: 'task-item inova-item' },
      h('div', { class: 'task-body' }, name, meta),
      !list.closed && h('div', { class: 'inova-entry' },
        input,
        h('button', { type: 'button', class: 'mini', onclick: save }, counted ? 'Salvar' : 'Contei'),
        counted && h('button', { type: 'button', class: 'mini', onclick: () => { editing = null; render(); } }, 'Cancelar')));
  }

  function render(focusId) {
    if (!list || list.total === 0) {
      fill(root, h('p', { class: 'muted' }, 'Hoje não há produtos para contar. A gerência ainda não importou os dados do Inova.'));
      return;
    }
    const todo = list.items.filter((i) => i.counted_qty == null || i.id === editing);
    const done = list.items.filter((i) => i.counted_qty != null && i.id !== editing);
    fill(
      root,
      h('div', { class: 'sec-head' },
        h('h3', {}, 'Produtos de hoje'),
        h('span', { class: `sec-count${list.counted === list.total ? ' full' : ''}`, 'aria-label': `${list.counted} de ${list.total} contados` }, `${list.counted}/${list.total}`)),
      progressBar(list.counted, list.total),
      h('p', { class: 'muted' }, list.counted === list.total
        ? `Lista completa: ${list.task_points} pontos.`
        : 'Procure cada produto na loja e no estoque e digite quantas unidades achou. Não achou nenhum? Digite 0.'),
      error,
      h('ul', { class: 'tasks' }, todo.map((item) => itemRow(item, list.items.indexOf(item)))),
      done.length > 0 && h('details', { class: 'count-done', open: todo.length === 0 },
        h('summary', {}, `Já contados (${done.length})`),
        h('ul', { class: 'tasks' }, done.map((item) => itemRow(item, list.items.indexOf(item))))),
    );
    if (focusId) document.getElementById(focusId)?.focus();
  }

  async function load() {
    try {
      list = (await api.inovaToday()).list;
      render();
    } catch (err) {
      fill(root, h('p', { class: 'alert alert-error', role: 'alert' }, err.message));
    }
  }

  load();
  return root;
}
