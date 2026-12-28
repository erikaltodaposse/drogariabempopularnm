import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, MANAGER } from './helpers.js';
import { seed } from '../server/seed.js';
import { getSettings, loadTemplate, createChecklistVersion } from '../server/lib/checklist.js';
import { applyDataFixes, INOVA_TASK_TEXT } from '../server/lib/data-fixes.js';
import { buildSnapshot, snapshotTasks } from '../server/lib/snapshot.js';

const NOW = new Date('2026-12-17T16:00:00Z');

test('a Jaqueline fica só com a contagem guiada; o Bruno não perde nada', async () => {
  const { db } = await freshDb();
  await seed(db, { MANAGER_EMAIL: MANAGER.email, MANAGER_PASSWORD: MANAGER.password, EMPLOYEE_1_NAME: 'Jaqueline', EMPLOYEE_2_NAME: 'Bruno' });
  const [jaq, bruno] = (await db.all("SELECT id FROM users WHERE role = 'employee' ORDER BY id")).map((r) => r.id);

  // Como no ar: uma tarefa de "Todos" (CRM) além das de cada um.
  const before = await loadTemplate(db, 1);
  const sections = before.sections.map((s) => ({ ...s, tasks: s.tasks.map((t) => ({ ...t })) }));
  sections[0].tasks.push({ text: 'Uso do CRM', points: 5, requires_photo: 0, auto: null, due_time: '17:00', assignee: null });
  await createChecklistVersion(db, 1, { cleaning_focus: before.cleaning_focus, sections }, '2026-12-17');
  const brunoBefore = snapshotTasks(buildSnapshot(await loadTemplate(db, 1), bruno)).map((t) => [t.text, t.points]).sort();

  const done = await applyDataFixes(db, NOW);
  assert.equal(done.length, 2);
  assert.deepEqual(done[0].weekdays, [0, 1, 2, 3, 4, 5, 6]);

  const after = await loadTemplate(db, 1);
  const jaqTasks = snapshotTasks(buildSnapshot(after, jaq));
  // Só a contagem guiada e o "fechar o dia" (que é de todos): 90 + 10 = 100.
  assert.deepEqual(jaqTasks.map((t) => [t.text, t.points, t.auto]), [
    [INOVA_TASK_TEXT, 90, 'inova'],
    ['Fechar o dia no app e enviar o resumo', 10, 'close'],
  ]);
  assert.ok(!jaqTasks.some((t) => /limpeza/i.test(t.text)));
  const brunoAfter = snapshotTasks(buildSnapshot(after, bruno)).map((t) => [t.text, t.points]).sort();
  assert.deepEqual(brunoAfter, brunoBefore);

  // Roda uma vez só.
  assert.deepEqual(await applyDataFixes(db, NOW), []);
  assert.equal((await loadTemplate(db, 1)).version, after.version);
});

test('sem Jaqueline, o ajuste espera e não marca como feito', async () => {
  const { db } = await freshDb();
  await seed(db, { MANAGER_EMAIL: MANAGER.email, MANAGER_PASSWORD: MANAGER.password, EMPLOYEE_1_NAME: 'Ana', EMPLOYEE_2_NAME: 'Bruno' });
  await applyDataFixes(db, NOW);
  assert.deepEqual(await applyDataFixes(db, NOW), []);
  assert.equal(await db.get("SELECT 1 FROM settings WHERE key = 'ajuste_2026_12_17_jaqueline_so_contagem'"), null);
});

test('o bônus da semana que está no ar passa para 450 pontos e 4 listas, uma vez só', async () => {
  const { db } = await freshDb();
  await seed(db, { MANAGER_EMAIL: MANAGER.email, MANAGER_PASSWORD: MANAGER.password, EMPLOYEE_1_NAME: 'Jaqueline', EMPLOYEE_2_NAME: 'Bruno' });
  const set = (key, value) => db.run('UPDATE settings SET value = ? WHERE key = ?', [value, key]);
  await set('bonus_semana_pontos', '540');
  await set('bonus_semana_dias_contagem', '5');
  await set('bonus_semana_valor', '30');

  await applyDataFixes(db, NOW);
  assert.deepEqual((await getSettings(db)).weekBonus, { value: 30, target: 450, countDays: 4 });

  // Se a gestão mudar depois, a próxima subida não desfaz.
  await set('bonus_semana_pontos', '400');
  await applyDataFixes(db, NOW);
  assert.equal((await getSettings(db)).weekBonus.target, 400);
});
