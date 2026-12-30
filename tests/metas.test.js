import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, employeeAgent, SECRET } from './helpers.js';
import { createApp } from '../server/app.js';
import { goalView, goalsSource, openDaysLeft } from '../server/lib/metas.js';

// Janeiro de 2027 tem 25 dias de loja aberta: 40 e 48 por dia. Fevereiro tem 24: 50 e 60.
const data = (dias = {}, jan = null, feb = null) => ({
  atualizado_em: '2027-01-15 10:00:00',
  dias,
  meses: [
    { mes: '2027-01', meta: 1000, supermeta: 1200, vendido: jan },
    { mes: '2027-02', meta: 1200, supermeta: 1440, vendido: feb },
  ],
});

test('dias de loja aberta: segunda a sábado, sem 1º de janeiro nem Natal', () => {
  assert.equal(openDaysLeft('2027-01-01'), 25);
  assert.equal(openDaysLeft('2027-01-30'), 1);
  assert.equal(openDaysLeft('2027-01-31'), 0);
});

test('antes de começar, mostra a meta por dia do primeiro mês', () => {
  assert.deepEqual(goalView(data(), '2026-12-30'), { started: false, month: '2027-01', goal: 40, super_goal: 48 });
  assert.equal(goalView(data(), '2027-03-01'), null);
});

test('falta para a meta do dia, depois para a supermeta, e supermeta batida', () => {
  const day = (v) => goalView(data({ '2027-01-15': v }), '2027-01-15');
  assert.deepEqual([day(10).level, day(10).left], ['nenhuma', 30]);
  assert.deepEqual([day(40).level, day(40).left], ['meta', 8]);
  assert.deepEqual([day(48).level, day(48).left], ['supermeta', 0]);
  assert.equal(goalView(data(), '2027-01-15').sold, 0);
});

test('a semana dia a dia, com feriado e dia sem venda registrada', () => {
  const g = goalView(data({ '2027-01-11': 50, '2027-01-12': 41, '2027-01-13': 5, '2027-01-15': 3 }), '2027-01-15');
  assert.deepEqual(g.week.map((d) => d.status), ['supermeta', 'meta', 'missed', 'none', 'today', 'future']);
  const ny = goalView(data({ '2026-12-30': 900 }), '2027-01-01');
  assert.equal(ny.open, false);
  assert.deepEqual(ny.week.map((d) => d.status), ['none', 'none', 'none', 'none', 'closed', 'future']);
});

test('o mês vai só em porcentagem: nenhum valor do mês em reais na resposta', () => {
  const g = goalView(data({ '2027-02-03': 7 }, 1050, 613), '2027-02-03');
  assert.equal(g.month_pct, 51);
  assert.deepEqual(g.history, [{ month: '2027-01', level: 'meta' }]);
  for (const v of ['1050', '613', '1000', '1200', '1440']) assert.ok(!JSON.stringify(g).includes(v), v);
});

test('leitura do painel: manda a chave, guarda 10 minutos e mantém a última leitura se falhar', async () => {
  let calls = 0;
  let ok = true;
  const src = goalsSource({ url: 'https://painel.exemplo/', key: 'k', fetchImpl: async (url, opts) => {
    calls++;
    assert.equal(url, 'https://painel.exemplo/api/metas');
    assert.equal(opts.headers['X-Painel-Chave'], 'k');
    return ok ? Response.json(data({}, 5)) : new Response('', { status: 502 });
  } });
  const t = Date.parse('2027-01-10T12:00:00Z');
  assert.equal((await src(new Date(t))).meses[0].vendido, 5);
  await src(new Date(t + 60_000));
  assert.equal(calls, 1);
  ok = false;
  assert.equal((await src(new Date(t + 11 * 60_000))).meses[0].vendido, 5);
  assert.equal(calls, 2);
  assert.equal(await goalsSource({ url: 'https://x', key: '' })(), null);
});

test('GET /api/metas exige login e devolve o cartão', async () => {
  const { db, clock } = await makeApp();
  clock.now = new Date('2027-01-15T14:00:00Z');
  const app = createApp({ db, sessionSecret: SECRET, secureCookies: false, now: () => clock.now, goals: async () => data({ '2027-01-15': 12 }, 400) });
  await request(app).get('/api/metas').expect(401);
  const ana = await employeeAgent(app, request);
  assert.equal((await ana.get('/api/metas').expect(200)).body.goal.sold, 12);
});
