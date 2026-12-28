// Ajustes de dados que rodam uma vez só na subida do servidor, depois das migrações. Cada ajuste grava uma
// chave em settings quando termina e não roda de novo. Servem para mudanças que o Erik pediu no checklist
// que está no ar, sem depender de alguém entrar na gestão.
import { nowISO, todayKey } from './date.js';
import { getSettings, loadTemplate, createChecklistVersion } from './checklist.js';
import { parseChecklist } from './validate.js';
import { logAudit } from './audit.js';

export const INOVA_TASK_TEXT = 'Contagem de estoque guiada pelo Inova (15 produtos)';

/**
 * 17/12/2026, Erik: "as outras atividades podem ser tiradas, deixar só a parte de contagem de estoque" e "tirar a
 * parte de limpeza". A Jaqueline fica só com a contagem guiada do Inova, valendo a meta do dia (menos o "fechar o
 * dia", se houver). Tarefas de "Todos" passam para os outros funcionários, para o dia deles não mudar.
 */
async function jaquelineOnlyInovaCount(db, now) {
  const employees = await db.all("SELECT id, name FROM users WHERE role = 'employee' AND active = 1 ORDER BY id");
  const jaq = employees.find((e) => /jaqueline/i.test(e.name));
  if (!jaq) return { skipped: 'Funcionária Jaqueline não encontrada.' };
  const others = employees.filter((e) => e.id !== jaq.id).map((e) => e.id);
  const settings = await getSettings(db);
  const today = todayKey(now);
  const changed = [];
  for (let weekday = 0; weekday < 7; weekday++) {
    const template = await loadTemplate(db, weekday);
    if (!template) continue;
    const plain = (t, assignee) => ({
      text: t.text,
      points: t.points,
      requires_photo: Boolean(t.requires_photo),
      auto: t.auto,
      due_time: t.due_time,
      assignee,
    });
    let closePoints = 0;
    const sections = template.sections.map((s) => {
      const tasks = [];
      for (const t of s.tasks) {
        if (t.auto === 'close') {
          tasks.push(plain(t, null));
          closePoints = t.points;
        } else if (t.assignee == null) {
          for (const id of others) tasks.push(plain(t, id)); // de "Todos" para cada um dos outros
        } else if (Number(t.assignee) !== jaq.id) {
          tasks.push(plain(t, t.assignee));
        }
      }
      return { title: s.title, subtitle: s.subtitle, tasks };
    });
    sections.unshift({
      title: 'Contagem de estoque',
      subtitle: null,
      tasks: [{
        text: INOVA_TASK_TEXT,
        points: Math.max(0, settings.meta - closePoints),
        requires_photo: false,
        auto: 'inova',
        due_time: '09:00',
        assignee: jaq.id,
      }],
    });
    const parsed = parseChecklist({
      cleaning_focus: template.cleaning_focus,
      sections: sections.filter((s) => s.tasks.length > 0),
    }, employees.map((e) => e.id));
    if (parsed.error) throw new Error(`Checklist do dia ${weekday}: ${parsed.error}`);
    await createChecklistVersion(db, weekday, parsed.value, today);
    changed.push(weekday);
  }
  await logAudit(db, null, 'checklist.fix', { fix: 'jaqueline_so_contagem_inova', weekdays: changed }, now);
  return { weekdays: changed };
}

/**
 * 28/12/2026, Erik: com 42 horas cada um trabalha 5 dias por semana, e o máximo passa a ser 500 pontos. O bônus
 * de 540 pontos e 5 listas ficava impossível; passa para 450 (90% de 5 × 100) e 4 listas. O valor não muda.
 */
async function weekBonusFiveDays(db, now) {
  const before = (await getSettings(db)).weekBonus;
  const values = { bonus_semana_pontos: '450', bonus_semana_dias_contagem: '4' };
  for (const [key, value] of Object.entries(values)) {
    await db.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value],
    );
  }
  await logAudit(db, null, 'settings.fix', { fix: 'bonus_semana_5_dias', before, after: values }, now);
  return { before };
}

export const DATA_FIXES = [
  { key: 'ajuste_2026_12_17_jaqueline_so_contagem', run: jaquelineOnlyInovaCount },
  { key: 'ajuste_2026_12_28_bonus_semana_5_dias', run: weekBonusFiveDays },
];

/** Roda os ajustes pendentes. Um ajuste que pula (ex.: pessoa não encontrada) tenta de novo na próxima subida. */
export async function applyDataFixes(db, now = new Date()) {
  const done = [];
  for (const fix of DATA_FIXES) {
    if (await db.get('SELECT 1 AS x FROM settings WHERE key = ?', [fix.key])) continue;
    const result = await fix.run(db, now);
    if (result.skipped) {
      console.warn(`[ajuste] ${fix.key}: ${result.skipped}`);
      continue;
    }
    await db.run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', [fix.key, nowISO(now)]);
    done.push({ key: fix.key, ...result });
  }
  return done;
}
