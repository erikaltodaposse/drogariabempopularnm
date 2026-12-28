// Gestão da contagem guiada do Inova (aba Contagens): importar os CSVs do Inova, ver a lista de hoje de cada
// pessoa e as divergências para ajustar no Inova.
import { api } from '../api.js';
import { h, fill, showError, busy } from '../dom.js';
import { formatWhen } from '../format.js';

const KIND_LABEL = { repor: 'Estoque para repor', faltas: 'Faltas dos últimos 30 dias', estoque: 'Estoque completo da loja' };

const fmtQty = (n) => (n == null ? '–' : String(Math.round(n * 100) / 100).replace('.', ','));
const signed = (n) => (n == null ? '–' : `${n > 0 ? '+' : ''}${fmtQty(n)}`);

export function inovaManager() {
  const statusCard = h('section', { class: 'card', 'aria-labelledby': 'inova-title' }, h('p', { class: 'boot' }, 'Carregando os dados do Inova…'));
  const divCard = h('section', { class: 'card', 'aria-labelledby': 'div-title' });

  // ---------- Importar ----------
  const importError = h('p', { class: 'alert alert-error', role: 'alert', hidden: true });
  const importOk = h('p', { class: 'alert alert-ok', role: 'status', hidden: true });
  const file = h('input', { id: 'inova-file', type: 'file', accept: '.csv,text/csv', multiple: true });
  const send = h('button', { type: 'button', class: 'btn' }, 'Importar do Inova');
  send.addEventListener('click', async () => {
    showError(importError, '');
    showError(importOk, '');
    const files = [...file.files];
    if (!files.length) return showError(importError, 'Escolha os arquivos do Inova (CSV).');
    const done = [];
    try {
      await busy(send, 'Importando…', async () => {
        for (const f of files) {
          const res = await api.inovaImport(f);
          done.push(`${KIND_LABEL[res.kind]}: ${res.rows} produtos`);
        }
      });
      file.value = '';
      showError(importOk, `Importado. ${done.join(' · ')}. As listas novas valem a partir da próxima vez que a pessoa abrir o dia.`);
      await load();
    } catch (err) {
      showError(importError, done.length ? `${done.join(' · ')} importado. ${err.message}` : err.message);
    }
  });

  // Busca no Drive agora (quando a busca automática está configurada).
  const syncBtn = h('button', { type: 'button', class: 'btn btn-outline mt' }, 'Buscar no Drive agora');
  syncBtn.addEventListener('click', async () => {
    showError(importError, '');
    showError(importOk, '');
    try {
      const res = await busy(syncBtn, 'Buscando…', () => api.inovaSync());
      const ok = res.results.filter((r) => !r.error).map((r) => `${KIND_LABEL[r.kind]}: ${r.rows} produtos`);
      const bad = res.results.filter((r) => r.error).map((r) => `${r.file}: ${r.error}`);
      if (ok.length) showError(importOk, `Buscado no Drive. ${ok.join(' · ')}.`);
      if (bad.length) showError(importError, bad.join(' '));
      await load();
    } catch (err) {
      showError(importError, err.message);
    }
  });

  function renderStatus(s) {
    const imp = (kind) => {
      const i = s.imports[kind];
      return h('li', {}, h('strong', {}, `${KIND_LABEL[kind]}: `),
        i ? `${i.rows} produtos, importado ${formatWhen(i.created_at)}${i.created_by ? ` por ${i.created_by}` : ''}` : 'ainda não importado');
    };
    fill(
      statusCard,
      h('h2', { id: 'inova-title' }, 'Contagem guiada do Inova'),
      h('p', { class: 'muted' }, 'Quem tem a tarefa "contagem guiada do Inova" recebe 15 produtos por dia, escolhidos nesta ordem: estoque negativo no Inova, faltou para cliente mas o Inova diz que tem, zerado com venda recente e, com o estoque completo importado, o resto da loja. Controlados ficam de fora. A pessoa digita quanto achou sem ver o número do sistema.'),
      s.items.total > 0 && h('div', { class: 'inova-stats' },
        h('div', {}, h('strong', {}, String(s.items.negative)), 'com estoque negativo'),
        h('div', {}, h('strong', {}, String(s.items.shortage_in_stock)), 'faltaram mas o Inova diz que tem'),
        h('div', {}, h('strong', {}, String(s.items.controlled)), 'controlados (fora da lista)'),
        s.items.full > 0 && h('div', {}, h('strong', {}, String(s.items.full)), 'com estoque na loja toda')),
      h('ul', { class: 'pending-list' }, imp('repor'), imp('faltas'), imp('estoque')),
      s.today.length > 0 && h('div', { class: 'mt' },
        h('h3', { class: 'sub-title' }, 'Listas de hoje'),
        h('ul', { class: 'pending-list' }, s.today.map((t) => h('li', {},
          h('strong', {}, `${t.employee.name}: `),
          `${t.counted} de ${t.total} contados`,
          t.diverged ? ` · ${t.diverged} ${t.diverged === 1 ? 'diferença' : 'diferenças'}` : '')))),
      s.drive.configured
        ? h('p', { class: 'count-next' }, h('strong', {}, 'Busca automática ligada: '), 'o app busca os arquivos na pasta do Inova no Drive todo dia às 6h.')
        : h('p', { class: 'muted' }, 'Busca automática no Drive desligada. Enquanto isso, importe os arquivos abaixo.'),
      s.drive.configured && syncBtn,
      h('div', { class: 'field mt' },
        h('label', { for: file.id }, s.drive.configured ? 'Ou importe à mão (CSV)' : 'Arquivos do Inova (CSV)'),
        file,
        h('p', { class: 'field-hint' }, 'Use os arquivos estoque_para_repor.csv, faltas_30d.csv e estoque_completo.csv da pasta do Inova no Drive. Pode escolher todos de uma vez.')),
      importError,
      importOk,
      send,
    );
  }

  // ---------- Divergências ----------
  function divItem(d, resolved) {
    const error = h('p', { class: 'alert alert-error', role: 'alert', hidden: true });
    const btn = h('button', { type: 'button', class: resolved ? 'mini' : 'btn btn-outline' }, resolved ? 'Desfazer' : 'Ajustado no Inova');
    btn.addEventListener('click', async () => {
      try {
        await busy(btn, 'Salvando…', () => (resolved ? api.inovaUnresolve(d.id) : api.inovaResolve(d.id)));
        await loadDivergences();
      } catch (err) {
        showError(error, err.message);
      }
    });
    return h('li', { class: 'div-item' },
      h('strong', {}, d.name),
      h('p', { class: 'muted flush' }, [d.ean && `Cód. ${d.ean}`, d.curve && `curva ${d.curve}`, d.reason].filter(Boolean).join(' · ')),
      h('p', { class: 'div-nums' },
        h('span', {}, `Inova: ${fmtQty(d.system_stock)}`),
        h('span', {}, `Contado: ${fmtQty(d.counted_qty)}`),
        h('span', { class: d.diff > 0 ? 'diff-up' : 'diff-down' }, `Diferença: ${signed(d.diff)}`)),
      h('p', { class: 'when' }, resolved
        ? `Ajustado ${formatWhen(d.resolved_at)}${d.resolved_by ? ` por ${d.resolved_by}` : ''}`
        : `Contado por ${d.counted_by} ${formatWhen(d.counted_at)}`),
      error,
      btn);
  }

  // Arquivo de coletor: o Inventário do Inova importa "código de barras;quantidade".
  function coletorBox(open) {
    const withEan = open.filter((d) => d.ean).length;
    if (!withEan) return null;
    const error = h('p', { class: 'error', role: 'alert', hidden: true });
    const done = h('button', { type: 'button', class: 'btn btn-outline' }, 'Já importei no Inova');
    done.addEventListener('click', async () => {
      if (!window.confirm(`Marcar as ${withEan} diferenças do arquivo como ajustadas no Inova?`)) return;
      try {
        await busy(done, 'Salvando…', () => api.inovaResolveColetor());
        await loadDivergences();
      } catch (err) {
        showError(error, err.message);
      }
    });
    const semEan = open.length - withEan;
    return h('div', { class: 'coletor-box' },
      h('p', {}, h('strong', {}, `Arquivo para o Inventário do Inova (${withEan} produtos)`)),
      h('p', { class: 'field-hint' },
        'No Inova, abra o Inventário, importe por arquivo de coletor e escolha o formato "CodigoBarras/código interno;Quantidade (separados por ponto e vírgula)". '
        + 'Importe no mesmo dia da contagem: o que vender depois de contado muda o estoque.'
        + (semEan ? ` ${semEan} produto(s) sem código de barras ficam de fora e precisam de ajuste à mão.` : '')),
      h('div', { class: 'row-actions' },
        h('a', { class: 'btn', href: '/api/inova/coletor.txt' }, 'Baixar arquivo do coletor'),
        done),
      error);
  }

  function renderDivergences(data) {
    fill(
      divCard,
      h('div', { class: 'sec-head' },
        h('h2', { id: 'div-title' }, 'Para ajustar no Inova'),
        h('span', { class: 'sec-count' }, String(data.open.length))),
      data.open.length
        ? [
            h('p', { class: 'muted' }, 'Produtos em que a quantidade contada não bate com o Inova. Ajuste no Inova e toque em "Ajustado no Inova". O Inova pode ter vendido ou recebido o produto entre a importação e a contagem: confira antes de ajustar.'),
            coletorBox(data.open),
            h('a', { class: 'btn btn-outline mt', href: '/api/inova/divergences.csv' }, 'Baixar planilha das diferenças'),
            h('ul', { class: 'div-list mt' }, data.open.map((d) => divItem(d, false))),
          ]
        : h('p', { class: 'muted' }, 'Nenhuma diferença em aberto.'),
      data.resolved?.length > 0 && h('details', { class: 'count-done mt' },
        h('summary', {}, `Ajustados recentemente (${data.resolved.length})`),
        h('ul', { class: 'div-list' }, data.resolved.map((d) => divItem(d, true)))),
    );
  }

  async function loadDivergences() {
    try {
      renderDivergences(await api.inovaDivergences());
    } catch (err) {
      fill(divCard, h('p', { class: 'alert alert-error', role: 'alert' }, err.message));
    }
  }

  async function load() {
    try {
      renderStatus(await api.inovaStatus());
    } catch (err) {
      fill(statusCard, h('p', { class: 'alert alert-error', role: 'alert' }, err.message));
    }
    await loadDivergences();
  }

  load();
  return h('div', {}, statusCard, divCard);
}
