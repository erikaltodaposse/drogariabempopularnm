import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, employeeAgent, SECRET } from './helpers.js';
import { createApp } from '../server/app.js';
import { goalView, goalsSource, openDaysLeft } from '../server/lib/metas.js';

const data = (jan, feb = null) => ({
  atualizado_em: '2027-01-15 10:00:00',
  meses: [
    { mes: '2027-01', meta: 1000, supermeta: 1200, vendido: jan },
    { mes: '2027-02', meta: 1100, supermeta: 1300, vendido: feb },
  ],
});

test('dias de loja aberta: segunda a sábado, sem 1º de janeiro nem Natal', () => {
  assert.equal(openDaysLeft('2027-01-01'), 25);
  assert.equal(openDaysLeft('2027-01-30'), 1);
  assert.equal(openDaysLeft('2027-01-31'), 0);
});

test('antes de começar, mostra a meta do primeiro mês', () => {
  const g = goalView(data(null), '2026-12-30');
  assert.deepEqual([g.started, g.month, g.goal, g.super_goal], [false, '2027-01', 1000, 1200]);
});

test('falta para a meta, depois para a supermeta, e supermeta batida', () => {
  const a = goalView(data(400), '2027-01-29');
  assert.deepEqual([a.level, a.left, a.days_left, a.per_day], ['nenhuma', 600, 2, 300]);
  const b = goalView(data(1000), '2027-01-29');
  assert.deepEqual([b.level, b.left], ['meta', 200]);
  const c = goalView(data(1200), '2027-01-29');
  assert.deepEqual([c.level, c.left, c.per_day], ['supermeta', 0, null]);
  assert.equal(goalView(data(null), '2027-01-02').sold, 0);
});

test('mês encerrado entra no histórico com o resultado', () => {
  const g = goalView(data(1050, 10), '2027-02-03');
  assert.equal(g.month, '2027-02');
  assert.deepEqual(g.history, [{ month: '2027-01', sold: 1050, level: 'meta' }]);
  assert.equal(goalView(data(1, 1), '2027-03-01'), null);
});

test('leitura do painel: manda a chave, guarda 10 minutos e mantém a última leitura se falhar', async () => {
  let calls = 0;
  let ok = true;
  const src = goalsSource({ url: 'https://painel.exemplo/', key: 'k', fetchImpl: async (url, opts) => {
    calls++;
    assert.equal(url, 'https://painel.exemplo/api/metas');
    assert.equal(opts.headers['X-Painel-Chave'], 'k');
    return ok ? Response.json(data(5)) : new Response('', { status: 502 });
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
  const app = createApp({ db, sessionSecret: SECRET, secureCookies: false, now: () => clock.now, goals: async () => data(400) });
  await request(app).get('/api/metas').expect(401);
  const ana = await employeeAgent(app, request);
  assert.equal((await ana.get('/api/metas').expect(200)).body.goal.sold, 400);
});
