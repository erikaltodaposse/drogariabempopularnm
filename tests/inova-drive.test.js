import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { makeApp, MANAGER } from './helpers.js';
import { driveConfig, parseServiceAccount } from '../server/lib/inova-import.js';

const REPOR = '"produto";"ean";"curva_abc";"estoque";"estoque_minimo_demanda";"estoque_ideal_demanda";"ultima_venda";"preco_venda"\n'
  + '"NINHO FASES PREBIO 1 400G";"7891000001080";"A";"-28.00";"1";"5";"2026-12-08";"60.00"\n'
  + '"INFRALAX 30COMP";"7896004705682";"B";"-5.00";"1";"3";"2026-12-03";"20.00"';
const FALTAS = '"produto";"ean";"vezes_em_falta";"ultima_falta";"estoque_atual";"curva_abc"\n'
  + '"DORALGINA C/10 COMP";"7896714291000";"1";"2026-12-15 16:50";"58.00";""';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ACCOUNT = {
  client_email: 'inova@drogaria.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
};

const response = (body, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/** Drive de mentira: confere o token assinado e entrega os dois CSVs da pasta. */
function fakeGoogle(calls) {
  return async (url, opts = {}) => {
    calls.push(url);
    if (url === 'https://oauth2.googleapis.com/token') {
      const assertion = new URLSearchParams(String(opts.body)).get('assertion');
      const [head, claim, sig] = assertion.split('.');
      const ok = crypto.createVerify('RSA-SHA256').update(`${head}.${claim}`).verify(publicKey, Buffer.from(sig, 'base64url'));
      const payload = JSON.parse(Buffer.from(claim, 'base64url').toString());
      if (!ok || payload.iss !== ACCOUNT.client_email || !payload.scope.endsWith('drive.readonly')) return response({}, 400);
      return response({ access_token: 'tok' });
    }
    if (opts.headers?.Authorization !== 'Bearer tok') return response({}, 401);
    if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
      const q = new URL(url).searchParams.get('q');
      if (!q.includes("'pasta123' in parents")) return response({ files: [] });
      if (q.includes("name = 'estoque_para_repor.csv'")) return response({ files: [{ id: 'f-repor' }] });
      if (q.includes("name = 'faltas_30d.csv'")) return response({ files: [{ id: 'f-faltas' }] });
      return response({ files: [] });
    }
    if (url.includes('/files/f-repor?alt=media')) return response(`\uFEFF${REPOR}`);
    if (url.includes('/files/f-faltas?alt=media')) return response(FALTAS);
    return response({}, 404);
  };
}

test('configuração da busca no Drive', () => {
  const json = JSON.stringify(ACCOUNT);
  assert.equal(parseServiceAccount(Buffer.from(json).toString('base64')).client_email, ACCOUNT.client_email);
  assert.equal(parseServiceAccount('{"x":1}'), null);
  assert.equal(driveConfig({}), null);
  assert.equal(driveConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: json }), null, 'conta sem pasta nem arquivos');
  assert.equal(driveConfig({ GOOGLE_SERVICE_ACCOUNT_JSON: json, INOVA_DRIVE_FOLDER_ID: 'p' }).mode, 'conta');
  assert.equal(driveConfig({ INOVA_REPOR_FILE_ID: 'a', INOVA_FALTAS_FILE_ID: 'b' }).mode, 'link');
});

test('busca automática com conta de serviço: o cron importa os dois arquivos da pasta', async () => {
  const calls = [];
  const env = { GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(ACCOUNT), INOVA_DRIVE_FOLDER_ID: 'pasta123', CRON_SECRET: 's'.repeat(32) };
  const { app } = await makeApp({ inovaDrive: { env, fetchImpl: fakeGoogle(calls) } });

  await request(app).get('/api/inova/cron').expect(401);
  await request(app).get('/api/inova/cron').set('Authorization', 'Bearer errado').expect(401);
  const res = await request(app).get('/api/inova/cron').set('Authorization', `Bearer ${env.CRON_SECRET}`).expect(200);
  assert.deepEqual(res.body.results, [{ kind: 'repor', rows: 2 }, { kind: 'faltas', rows: 1 }]);

  const m = request.agent(app);
  await m.post('/api/auth/login/password').send(MANAGER).expect(200);
  const status = (await m.get('/api/inova/status').expect(200)).body;
  assert.deepEqual(status.drive, { configured: true, mode: 'conta' });
  assert.equal(status.imports.repor.created_by, 'busca automática');
  assert.deepEqual(status.items, { total: 3, negative: 2, shortage_in_stock: 1, controlled: 0, full: 0 });

  // A gerência também pode buscar na hora.
  const now = (await m.post('/api/inova/sync').expect(200)).body;
  assert.equal(now.results.length, 2);
  assert.equal((await m.get('/api/inova/status').expect(200)).body.imports.faltas.created_by, 'Gerência');
});

test('busca pelo link público e falhas do Drive', async () => {
  const env = { INOVA_REPOR_FILE_ID: 'id-repor', INOVA_FALTAS_FILE_ID: 'id-faltas', CRON_SECRET: 'c'.repeat(32) };
  const fetchImpl = async (url) => (url.includes('id=id-repor') ? response(REPOR) : response('', 403));
  const { app } = await makeApp({ inovaDrive: { env, fetchImpl } });
  const res = await request(app).get('/api/inova/cron').set('Authorization', `Bearer ${env.CRON_SECRET}`).expect(200);
  assert.deepEqual(res.body.results[0], { kind: 'repor', rows: 2 });
  assert.match(res.body.results[1].error, /403/);

  // Sem nada configurado, o botão avisa e o cron não roda.
  const { app: bare } = await makeApp();
  const m = request.agent(bare);
  await m.post('/api/auth/login/password').send(MANAGER).expect(200);
  assert.match((await m.post('/api/inova/sync').expect(409)).body.message, /não está configurada/);
  assert.equal((await m.get('/api/inova/status').expect(200)).body.drive.configured, false);
  await request(bare).get('/api/inova/cron').set('Authorization', 'Bearer x').expect(401);
});
