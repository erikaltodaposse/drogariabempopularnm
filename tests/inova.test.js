import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, MANAGER, employeeAgent, BRUNO, MONDAY } from './helpers.js';
import { at } from './scenario.js';
import { parseCsv, readInovaCsv, isControlled, pickItems, listPoints, weekBonus, weekStart, streakOf, weekDots } from '../server/lib/inova.js';

// ---------- Funções puras ----------

test('lê o CSV do Inova com BOM, aspas e cabeçalho copiado do Google Docs', () => {
  const rows = parseCsv('\uFEFF"produto";"estoque\\_atual"\r\n"SABONETE ""NEUTRO"";90G";"-2.00"\r\n\r\n"X";"1"');
  assert.deepEqual(rows, [{ produto: 'SABONETE "NEUTRO";90G', estoque_atual: '-2.00' }, { produto: 'X', estoque_atual: '1' }]);
});

test('reconhece os dois relatórios e recusa outro arquivo', () => {
  const repor = readInovaCsv('"produto";"ean";"curva_abc";"estoque";"estoque_minimo_demanda";"estoque_ideal_demanda";"ultima_venda";"preco_venda"\n"A";"789";"A";"-3.00";"1";"3";"2026-12-09";"15.99"');
  assert.equal(repor.kind, 'repor');
  assert.deepEqual(
    { stock: repor.items[0].stock, curve: repor.items[0].curve, last_sale: repor.items[0].last_sale, key: repor.items[0].key },
    { stock: -3, curve: 'A', last_sale: '2026-12-09', key: 'ean:789' },
  );
  const faltas = readInovaCsv('"produto";"ean";"vezes_em_falta";"ultima_falta";"estoque_atual";"curva_abc"\n"B SEM EAN";"";"3";"2026-12-14 16:05";"58.00";""');
  assert.equal(faltas.kind, 'faltas');
  assert.equal(faltas.items[0].key, 'nome:B SEM EAN');
  assert.equal(faltas.items[0].shortage_times, 3);
  assert.ok(readInovaCsv('"vendedor";"vendas"\n"BRUNO";"1"').error);
});

test('controlados ficam com o farmacêutico', () => {
  for (const name of ['DULOXETINA 60MG CAP DURA BLX30 344/98-C1', 'VENLAFAXINA 75MG C 30 CA C1', 'GARDENAL 100MG C/20 CPR (B1)-REFERENCIA',
    'DIMESILATO LISDEXANFETAMINA 50MG 30CPS EMS A3', 'DULOXETINA (C1) 60MG X30 CAP RETARD GEOLAB /C1']) {
    assert.ok(isControlled(name), name);
  }
  for (const name of ['COMPLEXO B C 50 CP', 'FLORAMAIS 1BI ZINCO C6 CA', 'VITAMINA C 1.000MG 30CPR KATIGUA', 'NINHO FASES PREBIO 1 400G']) {
    assert.ok(!isControlled(name), name);
  }
});

test('a lista do dia vem por prioridade e pula controlados e quem foi contado há pouco', () => {
  const item = (id, extra) => ({ id, name: `P${id}`, curve: null, stock: 0, last_sale: null, in_shortage: 0, shortage_times: 0, controlled: 0, ...extra });
  const items = [
    item(1, { stock: -2 }),
    item(2, { stock: -30 }),
    item(3, { stock: -50, controlled: 1 }),
    item(4, { stock: 5, in_shortage: 1, shortage_times: 1 }),
    item(5, { stock: 8, in_shortage: 1, shortage_times: 4 }),
    item(6, { stock: 0, curve: 'A', last_sale: '2026-12-10' }),
    item(7, { stock: 0, curve: 'B', last_sale: '2026-12-15' }),
    item(8, { stock: 0, curve: 'A', last_sale: '2025-01-01' }), // não vende há mais de 60 dias
    item(9, { stock: -1 }),
  ];
  const picked = pickItems(items, { recent: new Set([9]), today: '2026-12-17' });
  assert.deepEqual(picked.map((p) => [p.item.id, p.reason]), [
    [2, 'negativo'], [1, 'negativo'], [5, 'falta'], [4, 'falta'], [6, 'zerado_a'], [7, 'zerado'],
  ]);
  assert.equal(pickItems(items, { today: '2026-12-17', limit: 2 }).length, 2);
});

test('com o estoque completo, a lista segue para o resto da loja depois das prioridades', () => {
  const item = (id, extra) => ({ id, name: `P${id}`, curve: null, stock: 5, last_sale: null, in_shortage: 0, shortage_times: 0, controlled: 0, in_full: 1, ...extra });
  const items = [
    item(1, { curve: 'C', last_sale: '2026-12-10' }),
    item(2, { curve: 'A', last_sale: '2026-12-01' }),
    item(3, { curve: 'A', last_sale: '2026-12-15' }),
    item(4, { curve: 'A', last_sale: '2026-12-16' }), // já contado: espera os que nunca foram
    item(5, { curve: 'B', stock: -1 }),
    item(6, { in_full: 0 }), // saiu do arquivo completo
    item(7, { controlled: 1 }),
    item(8, { stock: 0 }), // zerado sem venda não tem o que contar
    item(9, {}),
  ];
  const picked = pickItems(items, { lastCount: new Map([[4, '2026-10-01']]), today: '2026-12-17' });
  assert.deepEqual(picked.map((p) => [p.item.id, p.reason]), [
    [5, 'negativo'], [3, 'geral'], [2, 'geral'], [1, 'geral'], [9, 'geral'], [4, 'geral'],
  ]);
});

test('importa o estoque completo em blocos, sem apagar o que os outros arquivos trouxeram', async () => {
  const { app } = await makeApp();
  const m = await managerAgent(app);
  await importCsv(m, 'faltas_30d.csv', faltasCsv());
  const full = (n) => ['"produto";"ean";"curva_abc";"estoque_loja";"ultima_venda";"preco_venda"',
    '"DORALGINA C/10 COMP";"7896714291000";"B";"57.00";"2026-12-15";"8.50"',
    ...Array.from({ length: n }, (_, i) => `"ITEM ""${i}""";"${1000000 + i}";"C";"3.00";"";"9.90"`)].join('\n');
  const res = await importCsv(m, 'estoque_completo.csv', full(1200));
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { kind: 'estoque', rows: 1201 });
  const db = app.locals.db;
  const d = await db.get("SELECT * FROM inova_items WHERE item_key = 'ean:7896714291000'");
  assert.deepEqual([d.stock, d.curve, d.in_shortage, d.shortage_times, d.in_full, d.price], [57, 'B', 1, 1, 1, 8.5]);
  const plain = await db.get("SELECT * FROM inova_items WHERE item_key = 'ean:1000007'");
  assert.deepEqual([plain.name, plain.stock, plain.last_sale, plain.controlled], ['ITEM "7"', 3, null, 0]);
  // No arquivo seguinte, quem não veio sai da contagem geral.
  await importCsv(m, 'estoque_completo.csv', full(10));
  const status = (await m.get('/api/inova/status').expect(200)).body;
  assert.equal(status.items.full, 11);
  assert.equal(status.imports.estoque.rows, 11);
});

test('pontos proporcionais e bônus da semana', () => {
  assert.equal(listPoints(40, 15, 15), 40);
  assert.equal(listPoints(40, 10, 15), 27);
  assert.equal(listPoints(40, 0, 15), 0);
  assert.equal(weekStart('2026-12-17'), '2026-12-14');
  assert.equal(weekStart('2026-12-14'), '2026-12-14');
  assert.equal(weekStart('2026-12-20'), '2026-12-14'); // domingo fica com a semana que passou
  assert.equal(weekBonus({ points: 560, fullLists: 6, target: 540, countDays: 5, value: 25 }).achieved, true);
  // Bateu os pontos mas pulou a contagem dois dias: não ganha.
  const missed = weekBonus({ points: 560, fullLists: 4, target: 540, countDays: 5, value: 25 });
  assert.equal(missed.achieved, false);
  assert.equal(missed.lists_left, 1);
});

test('sequência de listas completas e as bolinhas da semana', () => {
  const days = [
    { date: '2026-12-01', full: true },
    { date: '2026-12-02', full: true },
    { date: '2026-12-03', full: true },
    { date: '2026-12-04', full: false },
    { date: '2026-12-07', full: true }, // fim de semana no meio não quebra: só conta dia que teve lista
    { date: '2026-12-08', full: true },
    { date: '2026-12-09', full: false }, // hoje, ainda contando: não quebra
  ];
  assert.deepEqual(streakOf(days, '2026-12-09'), { current: 2, best: 3 });
  assert.deepEqual(streakOf(days, '2026-12-10'), { current: 0, best: 3 }); // ontem ficou incompleta
  assert.deepEqual(streakOf([], '2026-12-09'), { current: 0, best: 0 });

  const dots = weekDots('2026-12-14', [
    { date: '2026-12-14', total: 15, counted: 15 },
    { date: '2026-12-15', total: 15, counted: 9 },
    { date: '2026-12-17', total: 15, counted: 4 },
  ], '2026-12-17');
  assert.deepEqual(dots.map((d) => d.status), ['full', 'partial', 'none', 'today', 'future', 'future']);
  assert.equal(dots[3].counted, 4);
});

// ---------- API ----------

async function managerAgent(app) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login/password').send(MANAGER).expect(200);
  return agent;
}

const REPOR_HEADER = '"produto";"ean";"curva_abc";"estoque";"estoque_minimo_demanda";"estoque_ideal_demanda";"ultima_venda";"preco_venda"';
const FALTAS_HEADER = '"produto";"ean";"vezes_em_falta";"ultima_falta";"estoque_atual";"curva_abc"';

/** 3 negativos (um controlado), 20 zerados curva A com venda recente; faltas: 2 com estoque positivo. */
function reporCsv() {
  const lines = [
    REPOR_HEADER,
    '"NINHO FASES PREBIO 1 400G";"7891000001080";"A";"-28.00";"1";"5";"2026-12-08";"60.00"',
    '"INFRALAX 30COMP";"7896004705682";"B";"-5.00";"1";"3";"2026-12-03";"20.00"',
    '"DULOXETINA 60MG CAP DURA BLX30 344/98-C1";"7896006297376";"A";"-40.00";"1";"3";"2026-12-11";"90.00"',
  ];
  for (let i = 0; i < 20; i++) {
    lines.push(`"PRODUTO A ${String(i).padStart(2, '0')}";"78900000000${String(i).padStart(2, '0')}";"A";"0.00";"1";"3";"2026-${i < 10 ? '12' : '11'}-${String(10 + (i % 10)).padStart(2, '0')}";"10.00"`);
  }
  return lines.join('\n');
}
function faltasCsv() {
  return [
    FALTAS_HEADER,
    '"DORALGINA C/10 COMP";"7896714291000";"1";"2026-12-15 16:50";"58.00";""',
    '"FLORAMAIS 1BI ZINCO C6 CA";"7898593053557";"4";"2026-12-12 10:50";"2.00";""',
    '"NINHO FASES PREBIO 1 400G";"7891000001080";"1";"2026-12-08 10:03";"-28.00";"A"',
  ].join('\n');
}

async function importCsv(m, name, text) {
  return m.post('/api/inova/import').attach('file', Buffer.from(`\uFEFF${text}`, 'utf8'), { filename: name, contentType: 'text/csv' });
}

/** Troca "Conferir preços" da Ana (primeira funcionária) pela contagem guiada, de 30 pontos, em todos os dias. */
async function giveAnaInovaTask(m) {
  for (let weekday = 1; weekday <= 6; weekday++) {
    const body = (await m.get(`/api/manager/checklist/${weekday}`).expect(200)).body.checklist;
    for (const s of body.sections) {
      for (const t of s.tasks) {
        if (t.text.startsWith('Conferir preços')) Object.assign(t, { text: 'Contagem guiada do Inova', points: 30, auto: 'inova', due_time: '09:00' });
      }
    }
    await m.put(`/api/manager/checklist/${weekday}`).send({ cleaning_focus: body.cleaning_focus, sections: body.sections }).expect(200);
  }
}

const findTask = (day, auto) => day.sections.flatMap((s) => s.tasks).find((t) => t.auto === auto);

test('contagem guiada: lista às cegas, pontos proporcionais, divergências e bônus da semana', async () => {
  const DAY = '2026-12-14'; // segunda
  const { app, clock } = await makeApp({ now: at(DAY, '08:30') });
  const m = await managerAgent(app);
  await giveAnaInovaTask(m);
  const ana = await employeeAgent(app, request);
  const bruno = await employeeAgent(app, request, BRUNO);

  // Sem nada importado, a tarefa é marcada à mão.
  let day = (await ana.get(`/api/day/${DAY}`).expect(200)).body;
  assert.equal(day.inova_available, false);
  const task = findTask(day.day, 'inova');
  assert.equal(task.points, 30);
  await ana.put(`/api/day/${DAY}/tasks/${task.id}`).expect(200);
  await ana.delete(`/api/day/${DAY}/tasks/${task.id}`).expect(200);
  assert.equal((await ana.get('/api/inova/today').expect(200)).body.list.total, 0);

  // A gerência importa os dois relatórios. Arquivo errado é recusado.
  assert.equal((await importCsv(m, 'vendedores_30d.csv', '"vendedor";"vendas"\n"BRUNO";"1"')).status, 400);
  await ana.post('/api/inova/import').attach('file', Buffer.from(reporCsv()), 'x.csv').expect(403);
  let res = await importCsv(m, 'estoque_para_repor.csv', reporCsv());
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { kind: 'repor', rows: 23 });
  assert.equal((await importCsv(m, 'faltas_30d.csv', faltasCsv())).body.kind, 'faltas');
  const status = (await m.get('/api/inova/status').expect(200)).body;
  assert.deepEqual(status.items, { total: 25, negative: 2, shortage_in_stock: 2, controlled: 1, full: 0 });
  assert.equal(status.imports.repor.rows, 23);

  // No dia seguinte a Ana abre o app e a lista do dia é montada com os dados importados.
  clock.now = at('2026-12-15', '08:30');
  const D2 = '2026-12-15';
  day = (await ana.get(`/api/day/${D2}`).expect(200)).body;
  assert.equal(day.inova_available, true);
  await ana.put(`/api/day/${D2}/tasks/${findTask(day.day, 'inova').id}`).expect(409);
  let list = (await ana.get('/api/inova/today').expect(200)).body.list;
  assert.equal(list.total, 15);
  assert.deepEqual(list.items.slice(0, 4).map((i) => i.name), ['NINHO FASES PREBIO 1 400G', 'INFRALAX 30COMP', 'FLORAMAIS 1BI ZINCO C6 CA', 'DORALGINA C/10 COMP']);
  assert.ok(!list.items.some((i) => i.name.includes('DULOXETINA')), 'controlado fora da lista');
  // Às cegas: nada do estoque do Inova nem do motivo chega à funcionária.
  assert.deepEqual(Object.keys(list.items[0]).sort(), ['counted_at', 'counted_qty', 'ean', 'id', 'name']);

  // Bruno não tem a tarefa: não tem lista.
  assert.equal((await bruno.get('/api/inova/today').expect(200)).body.list, null);
  await bruno.put(`/api/inova/today/${list.items[0].id}`).send({ qty: 1 }).expect(404);

  // Conta 10 dos 15: o Ninho bate errado (achou 3, sistema -28), o resto zerado bate 0.
  await ana.put(`/api/inova/today/${list.items[0].id}`).send({ qty: -1 }).expect(400);
  await ana.put(`/api/inova/today/${list.items[0].id}`).send({ qty: 3 }).expect(200);
  await ana.put(`/api/inova/today/${list.items[1].id}`).send({ qty: '0' }).expect(200);
  await ana.put(`/api/inova/today/${list.items[2].id}`).send({ qty: 2 }).expect(200); // Floramais: bate
  await ana.put(`/api/inova/today/${list.items[3].id}`).send({ qty: 0 }).expect(200); // Doralgina: sistema 58, achou 0
  for (const item of list.items.slice(4, 10)) await ana.put(`/api/inova/today/${item.id}`).send({ qty: 0 }).expect(200);
  res = await ana.get('/api/inova/today').expect(200);
  assert.equal(res.body.list.counted, 10);
  assert.equal(res.body.list.earned, 20);
  day = (await ana.get(`/api/day/${D2}`).expect(200)).body;
  const t = findTask(day.day, 'inova');
  assert.equal(t.done, true);
  assert.equal(t.earned, 20);
  const fullDay = day.day.points.earned;

  // Contar os 15 vale os 30 pontos; corrigir um não muda nada.
  for (const item of list.items.slice(10)) await ana.put(`/api/inova/today/${item.id}`).send({ qty: 0 }).expect(200);
  await ana.put(`/api/inova/today/${list.items[1].id}`).send({ qty: 1 }).expect(200);
  day = (await ana.get(`/api/day/${D2}`).expect(200)).body;
  assert.equal(findTask(day.day, 'inova').earned, 30);
  assert.equal(day.day.points.earned, fullDay + 10);

  // Divergências: Ninho (3 × -28), Infralax (1 × -5), Doralgina (0 × 58).
  let div = (await m.get('/api/inova/divergences').expect(200)).body;
  assert.deepEqual(div.open.map((d) => [d.name, d.counted_qty, d.system_stock, d.diff]).sort(), [
    ['DORALGINA C/10 COMP', 0, 58, -58],
    ['INFRALAX 30COMP', 1, -5, 6],
    ['NINHO FASES PREBIO 1 400G', 3, -28, 31],
  ]);
  const csv = await m.get('/api/inova/divergences.csv').expect(200);
  assert.match(csv.text, /7891000001080;NINHO FASES PREBIO 1 400G;3;-28;31;Ana/);
  const ninho = div.open.find((d) => d.name.startsWith('NINHO'));
  await m.post(`/api/inova/counts/${ninho.id}/resolve`).expect(200);
  await m.post(`/api/inova/counts/${ninho.id}/resolve`).expect(404);
  div = (await m.get('/api/inova/divergences').expect(200)).body;
  assert.equal(div.open.length, 2);
  assert.equal(div.resolved[0].resolved_by, 'Gerência');

  // Arquivo de coletor para o Inventário do Inova: "ean;quantidade", só diferenças em aberto com EAN.
  const coletor = await m.get('/api/inova/coletor.txt').expect(200);
  assert.match(coletor.headers['content-disposition'], /coletor-inova-2026-12-15\.txt/);
  const expected = div.open.filter((d) => d.ean).map((d) => `${d.ean};${d.counted_qty}`).sort();
  assert.ok(expected.length > 0);
  assert.deepEqual(coletor.text.trim().split('\r\n').sort(), expected);
  assert.doesNotMatch(coletor.text, /NINHO|7891000001080/);
  await ana.get('/api/inova/coletor.txt').expect(403);
  const bulk = (await m.post('/api/inova/divergences/resolve-coletor').expect(200)).body;
  assert.equal(bulk.resolved, expected.length);
  div = (await m.get('/api/inova/divergences').expect(200)).body;
  assert.equal(div.open.length, 2 - expected.length);
  assert.equal((await m.get('/api/inova/coletor.txt').expect(200)).text, '');

  // Dia seguinte: o que foi contado ontem não volta; a lista anda para os próximos produtos.
  clock.now = at('2026-12-16', '08:30');
  await ana.get('/api/day/2026-12-16').expect(200);
  const next = (await ana.get('/api/inova/today').expect(200)).body.list;
  const yesterday = new Set(list.items.map((i) => i.name));
  assert.ok(next.total > 0 && next.total < 15);
  assert.ok(next.items.every((i) => !yesterday.has(i.name)));

  // Painel: bônus da semana só para quem tem a contagem guiada.
  const team = (await m.get('/api/manager/team').expect(200)).body.team;
  const anaBonus = team.find((x) => x.employee.name === 'Ana').week_bonus;
  assert.equal(team.find((x) => x.employee.name === 'Bruno').week_bonus, null);
  assert.equal(anaBonus.current.from, '2026-12-14');
  assert.equal(anaBonus.current.full_lists, 1);
  assert.equal(anaBonus.current.target, 450);
  assert.equal(anaBonus.current.value, 25);
  assert.equal(anaBonus.current.achieved, false);
  assert.equal(anaBonus.last.from, '2026-12-07');

  // "Minha semana" na tela da Ana: bolinhas, sequência, o que já resolveu e o mês. Bruno não tem.
  const prog = (await ana.get('/api/inova/progress').expect(200)).body.progress;
  assert.deepEqual(prog.week.days.map((d) => d.status), ['none', 'full', 'today', 'future', 'future', 'future']);
  assert.equal(prog.week.full_lists, 1);
  assert.deepEqual(prog.streak, { current: 1, best: 1 });
  assert.equal(prog.impact.counted, list.total);
  assert.equal(prog.impact.found, 3);
  assert.equal(prog.impact.fixed, 1 + expected.length);
  assert.deepEqual(prog.month, { key: '2026-12', won: 0, value: 0 });
  assert.equal(prog.recent.length, 4);
  assert.equal(prog.recent.at(-1).current, true);
  assert.equal(prog.today_full, false);
  assert.ok(!JSON.stringify(prog).includes('system_stock'));
  assert.equal((await bruno.get('/api/inova/progress').expect(200)).body.progress, null);
  await m.get('/api/inova/progress').expect(403);

  // Fechado o dia, a lista não muda mais.
  clock.now = at('2026-12-16', '18:00');
  await ana.post('/api/day/2026-12-16/close').expect(200);
  await ana.put(`/api/inova/today/${next.items[0].id}`).send({ qty: 1 }).expect(409);
});

test('a meta da semana se ajusta em Ajustes', async () => {
  const { app } = await makeApp({ now: at(MONDAY, '10:00') });
  const m = await managerAgent(app);
  let s = (await m.get('/api/manager/settings').expect(200)).body.settings;
  assert.deepEqual([s.bonus_semana_valor, s.bonus_semana_pontos, s.bonus_semana_dias_contagem], [25, 450, 4]);
  s = (await m.put('/api/manager/settings').send({ bonus_semana_valor: '30,5', bonus_semana_pontos: 570, bonus_semana_dias_contagem: 6 }).expect(200)).body.settings;
  assert.deepEqual([s.bonus_semana_valor, s.bonus_semana_pontos, s.bonus_semana_dias_contagem], [30.5, 570, 6]);
  await m.put('/api/manager/settings').send({ bonus_semana_dias_contagem: 9 }).expect(400);
});
