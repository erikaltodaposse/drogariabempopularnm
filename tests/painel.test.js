import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, MANAGER, employeeAgent, BRUNO, SECRET } from './helpers.js';
import { at } from './scenario.js';
import { createApp } from '../server/app.js';
import { diskPhotoStore } from '../server/lib/photos.js';

const CHAVE = 'chave-do-painel-de-teste';

async function appComChave() {
  const base = await makeApp();
  const app = createApp({ db: base.db, sessionSecret: SECRET, secureCookies: false, now: () => base.clock.now, photos: diskPhotoStore(base.uploadsDir), painelKey: CHAVE });
  return { ...base, app };
}

test('resumo do painel: desligado sem chave, 401 com chave errada', async () => {
  const { app } = await makeApp();
  await request(app).get('/api/painel/resumo').expect(503);
  const { app: app2 } = await appComChave();
  await request(app2).get('/api/painel/resumo').expect(401);
  await request(app2).get('/api/painel/resumo').set('X-Painel-Chave', 'errada').expect(401);
});

test('resumo do painel: andamento da contagem, quem contou, dias parados e equipe', async () => {
  const { app, clock } = await appComChave();
  const m = request.agent(app);
  await m.post('/api/auth/login/password').send(MANAGER).expect(200);
  const count = (await m.post('/api/counts').send({ title: 'Inventário', parts: 'A\nB\nC\nD' }).expect(201)).body.count;
  const [a, b] = count.parts;

  clock.now = at('2026-10-26', '16:00'); // segunda
  const ana = await employeeAgent(app, request);
  await ana.put(`/api/counts/${count.id}/parts/${a.id}`).expect(200);
  await ana.put(`/api/counts/${count.id}/parts/${b.id}`).expect(200);
  const bruno = await employeeAgent(app, request, BRUNO);
  await bruno.put(`/api/counts/${count.id}/parts/${count.parts[2].id}/note`).send({ note: 'parei nos xaropes' }).expect(200);

  // Quinta: ninguém contou terça nem quarta.
  clock.now = at('2026-10-29', '10:00');
  const r = (await request(app).get('/api/painel/resumo').set('X-Painel-Chave', CHAVE).expect(200)).body;
  assert.equal(r.hoje, '2026-10-29');
  const c = r.contagem.aberta;
  assert.equal(c.titulo, 'Inventário');
  assert.equal(c.total, 4);
  assert.equal(c.feitas, 2);
  assert.equal(c.ultima.nome, 'B');
  assert.equal(c.ultima.por, 'Ana');
  assert.equal(c.proxima.nome, 'C');
  assert.equal(c.proxima.nota, 'parei nos xaropes');
  assert.equal(c.proxima.nota_por, 'Bruno');
  assert.equal(c.dias_com_contagem, 1);
  assert.equal(c.partes_por_dia, 2);
  assert.equal(c.dias_uteis_sem_contar, 3); // ter, qua, qui
  assert.equal(c.previsao_fim, '2026-10-30'); // faltam 2 partes a 2 por dia: 1 dia útil
  assert.deepEqual(c.por_pessoa, [{ nome: 'Ana', partes: 2, dias: 1 }]);
  assert.equal(r.contagem.terminadas.length, 0);
  assert.equal(r.equipe.length, 2);
  assert.equal(r.equipe[0].nome, 'Ana');
  assert.ok('dias30' in r.equipe[0]);
  assert.ok(!JSON.stringify(r).includes('pin'));

  // Termina a contagem: entra nas terminadas com zero dias parados.
  await bruno.put(`/api/counts/${count.id}/parts/${count.parts[2].id}`).expect(200);
  await bruno.put(`/api/counts/${count.id}/parts/${count.parts[3].id}`).expect(200);
  const r2 = (await request(app).get('/api/painel/resumo?chave=' + CHAVE).expect(200)).body;
  assert.equal(r2.contagem.aberta, null);
  assert.equal(r2.contagem.terminadas[0].feitas, 4);
  assert.equal(r2.contagem.terminadas[0].dias_uteis_sem_contar, 0);
  assert.deepEqual(r2.contagem.terminadas[0].por_pessoa.map((p) => p.nome), ['Ana', 'Bruno']);
});
