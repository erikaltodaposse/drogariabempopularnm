// Contagem guiada pelo Inova Pharma. A gerência importa os CSVs do Inova; o app monta, para quem tem a tarefa
// "contagem guiada do Inova" no checklist, uma lista diária de produtos para contar às cegas. A diferença entre o
// contado e o estoque do Inova vira a lista de ajustes da gerência. O app não grava nada no Inova.
import express from 'express';
import multer from 'multer';
import { ah, requireRole, sendError } from '../http.js';
import { addDays, nowISO, todayKey } from '../lib/date.js';
import { logAudit } from '../lib/audit.js';
import { getSettings, isWorkday, ensureDay, loadTemplate } from '../lib/checklist.js';
import { snapshotTasks, isAssignedTo } from '../lib/snapshot.js';
import { loadDayRows, dayStats } from '../lib/report.js';
import { readInovaCsv, pickItems, listPoints, weekStart, weekBonus, REASONS, RECOUNT_DAYS } from '../lib/inova.js';

const MAX_CSV_BYTES = 5 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_CSV_BYTES, files: 1 } });

function receiveCsv(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return sendError(res, 413, 'file_too_large', 'O arquivo passa de 5 MB.');
    if (err) return sendError(res, 400, 'invalid_upload', 'Não foi possível receber o arquivo. Tente de novo.');
    if (!req.file) return sendError(res, 400, 'file_missing', 'Escolha o arquivo CSV do Inova.');
    next();
  });
}

/** Já foi importado algum produto do Inova? Sem nenhum, a tarefa da contagem guiada é marcada à mão. */
export async function hasInovaData(db) {
  return Boolean(await db.get('SELECT 1 AS x FROM inova_items LIMIT 1'));
}

function inovaTask(snapshot) {
  return snapshotTasks(snapshot).find((t) => t.auto === 'inova') ?? null;
}

/** Grava os produtos de um CSV. Quem não veio no arquivo deixa de estar na lista daquele relatório. */
async function importItems(tx, kind, items, at) {
  const flag = kind === 'repor' ? 'in_restock' : 'in_shortage';
  await tx.run(`UPDATE inova_items SET ${flag} = 0`);
  for (const i of items) {
    if (kind === 'repor') {
      await tx.run(
        `INSERT INTO inova_items (item_key, ean, name, curve, stock, min_stock, ideal_stock, last_sale, price, in_restock, controlled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(item_key) DO UPDATE SET ean = excluded.ean, name = excluded.name,
           curve = COALESCE(excluded.curve, inova_items.curve), stock = excluded.stock, min_stock = excluded.min_stock,
           ideal_stock = excluded.ideal_stock, last_sale = COALESCE(excluded.last_sale, inova_items.last_sale),
           price = excluded.price, in_restock = 1, controlled = excluded.controlled, updated_at = excluded.updated_at`,
        [i.key, i.ean, i.name, i.curve, i.stock, i.min_stock, i.ideal_stock, i.last_sale, i.price, i.controlled ? 1 : 0, at],
      );
    } else {
      await tx.run(
        `INSERT INTO inova_items (item_key, ean, name, curve, stock, shortage_times, last_shortage, in_shortage, controlled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(item_key) DO UPDATE SET ean = excluded.ean, name = excluded.name,
           curve = COALESCE(excluded.curve, inova_items.curve), stock = excluded.stock,
           shortage_times = excluded.shortage_times, last_shortage = excluded.last_shortage, in_shortage = 1,
           controlled = excluded.controlled, updated_at = excluded.updated_at`,
        [i.key, i.ean, i.name, i.curve, i.stock, i.shortage_times, i.last_shortage, i.controlled ? 1 : 0, at],
      );
    }
  }
}

async function listRows(db, userId, date) {
  return db.all(
    `SELECT c.*, i.name, i.ean, i.curve FROM inova_counts c JOIN inova_items i ON i.id = c.item_id
     WHERE c.user_id = ? AND c.date = ? ORDER BY c.position, c.id`,
    [userId, date],
  );
}

/**
 * Lista de hoje da pessoa. Na primeira vez do dia, escolhe os produtos e congela o estoque do Inova daquele momento.
 * Devolve null se a pessoa não tem a tarefa no checklist de hoje.
 */
async function ensureList(db, user, today) {
  if (!isWorkday(await getSettings(db), today)) return null;
  let day;
  try {
    day = await ensureDay(db, user.id, today);
  } catch {
    return null; // sem checklist para hoje
  }
  const task = inovaTask(JSON.parse(day.snapshot));
  if (!task) return null;
  let rows = await listRows(db, user.id, today);
  if (rows.length === 0 && !day.closed_at && await hasInovaData(db)) {
    const items = await db.all('SELECT * FROM inova_items');
    const recent = new Set((await db.all(
      'SELECT DISTINCT item_id FROM inova_counts WHERE counted_qty IS NOT NULL AND date >= ?',
      [addDays(today, -RECOUNT_DAYS)],
    )).map((r) => r.item_id));
    const picks = pickItems(items, { recent, today });
    await db.batch(picks.map(({ item, reason }, position) => [
      'INSERT OR IGNORE INTO inova_counts (user_id, date, item_id, position, reason, system_stock) VALUES (?, ?, ?, ?, ?, ?)',
      [user.id, today, item.id, position, reason, item.stock],
    ]));
    rows = await listRows(db, user.id, today);
  }
  return { day, task, rows };
}

/** O que a funcionária vê: o produto e o que ela contou. Nunca o estoque do Inova nem o motivo (contagem às cegas). */
function employeeView(list) {
  if (!list) return { list: null };
  const counted = list.rows.filter((r) => r.counted_qty != null).length;
  return {
    list: {
      total: list.rows.length,
      counted,
      task_points: list.task.points,
      earned: listPoints(list.task.points, counted, list.rows.length),
      closed: Boolean(list.day.closed_at),
      items: list.rows.map((r) => ({
        id: r.id,
        name: r.name,
        ean: r.ean,
        counted_qty: r.counted_qty,
        counted_at: r.counted_at,
      })),
    },
  };
}

/** A tarefa do checklist vale os pontos da parte da lista contada. Nada contado, nada marcado. */
async function syncTask(db, list, at) {
  const counted = list.rows.filter((r) => r.counted_qty != null).length;
  const total = list.rows.length;
  if (counted === 0) {
    await db.run('DELETE FROM task_checks WHERE day_id = ? AND task_id = ?', [list.day.id, list.task.id]);
    return;
  }
  const points = counted >= total ? null : listPoints(list.task.points, counted, total);
  await db.run(
    `INSERT INTO task_checks (day_id, task_id, done_at, points) VALUES (?, ?, ?, ?)
     ON CONFLICT(day_id, task_id) DO UPDATE SET points = excluded.points`,
    [list.day.id, list.task.id, at, points],
  );
}

/** A pessoa tem a contagem guiada em algum dia da semana do checklist vigente? */
async function hasInovaTask(db, employeeId) {
  for (let weekday = 0; weekday < 7; weekday++) {
    const t = await loadTemplate(db, weekday);
    if (t?.sections.some((s) => s.tasks.some((task) => task.auto === 'inova' && isAssignedTo(task, employeeId)))) return true;
  }
  return false;
}

/** Bônus da semana de `date` (segunda a sábado) para um funcionário. */
async function bonusOfWeek(db, employeeId, date, settings) {
  const from = weekStart(date);
  const to = addDays(from, 5);
  const rows = await loadDayRows(db, employeeId, from, to);
  const points = rows.reduce((sum, r) => sum + dayStats(r).earned, 0);
  const full = await db.all(
    `SELECT date FROM inova_counts WHERE user_id = ? AND date >= ? AND date <= ?
     GROUP BY date HAVING COUNT(*) = COUNT(counted_qty)`,
    [employeeId, from, to],
  );
  return {
    from,
    to,
    ...weekBonus({
      points,
      fullLists: full.length,
      target: settings.weekBonus.target,
      countDays: settings.weekBonus.countDays,
      value: settings.weekBonus.value,
    }),
  };
}

/** Bônus desta semana e da passada, só para quem tem a contagem guiada no checklist. */
export async function weekBonusFor(db, employeeId, today, settings) {
  if (!(await hasInovaTask(db, employeeId))) return null;
  return {
    current: await bonusOfWeek(db, employeeId, today, settings),
    last: await bonusOfWeek(db, employeeId, addDays(weekStart(today), -7), settings),
  };
}

function csvCell(value) {
  const s = value == null ? '' : String(value);
  return /[;"\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

async function divergences(db, { open = true } = {}) {
  const rows = await db.all(
    `SELECT c.id, c.date, c.reason, c.system_stock, c.counted_qty, c.counted_at, c.resolved_at,
            i.name, i.ean, i.curve, u.name AS counted_by, r.name AS resolved_by_name
     FROM inova_counts c
     JOIN inova_items i ON i.id = c.item_id
     JOIN users u ON u.id = c.user_id
     LEFT JOIN users r ON r.id = c.resolved_by
     WHERE c.counted_qty IS NOT NULL AND (c.system_stock IS NULL OR c.counted_qty <> c.system_stock)
       AND ${open ? 'c.resolved_at IS NULL' : 'c.resolved_at IS NOT NULL'}
     ORDER BY ${open ? 'c.counted_at DESC' : 'c.resolved_at DESC'} LIMIT 300`,
  );
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    name: r.name,
    ean: r.ean,
    curve: r.curve,
    reason: REASONS[r.reason] ?? r.reason,
    system_stock: r.system_stock,
    counted_qty: r.counted_qty,
    diff: r.system_stock == null ? null : r.counted_qty - r.system_stock,
    counted_by: r.counted_by,
    counted_at: r.counted_at,
    resolved_at: r.resolved_at,
    resolved_by: r.resolved_by_name ?? null,
  }));
}

export function inovaRouter() {
  const router = express.Router();

  router.param('countId', (req, res, next, raw) => {
    if (!/^\d+$/.test(raw)) return sendError(res, 400, 'invalid_item', 'Produto inválido.');
    req.countId = Number(raw);
    next();
  });

  // ---------- Funcionário: lista de hoje ----------

  router.get('/today', requireRole('employee'), ah(async (req, res) => {
    const db = req.app.locals.db;
    res.json(employeeView(await ensureList(db, req.user, todayKey(req.app.locals.now()))));
  }));

  const editable = [
    ...requireRole('employee'),
    ah(async (req, res, next) => {
      const db = req.app.locals.db;
      const list = await ensureList(db, req.user, todayKey(req.app.locals.now()));
      const row = list?.rows.find((r) => r.id === req.countId);
      if (!row) return sendError(res, 404, 'item_not_found', 'Este produto não está na sua lista de hoje.');
      if (list.day.closed_at) return sendError(res, 409, 'day_closed', 'O dia já foi fechado.');
      req.list = list;
      next();
    }),
  ];

  async function respond(req, res) {
    const db = req.app.locals.db;
    const list = await ensureList(db, req.user, todayKey(req.app.locals.now()));
    await syncTask(db, list, nowISO(req.app.locals.now()));
    res.json(employeeView(list));
  }

  // Quanto achou na loja. Pode corrigir no mesmo dia.
  router.put('/today/:countId', editable, ah(async (req, res) => {
    const raw = req.body?.qty;
    const qty = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (!Number.isInteger(qty) || qty < 0 || qty > 99999) {
      return sendError(res, 400, 'invalid_qty', 'Digite a quantidade que achou, um número inteiro (0 se não achou nenhum).');
    }
    await req.app.locals.db.run('UPDATE inova_counts SET counted_qty = ?, counted_at = ? WHERE id = ?', [
      qty, nowISO(req.app.locals.now()), req.countId,
    ]);
    await respond(req, res);
  }));

  router.delete('/today/:countId', editable, ah(async (req, res) => {
    await req.app.locals.db.run('UPDATE inova_counts SET counted_qty = NULL, counted_at = NULL WHERE id = ?', [req.countId]);
    await respond(req, res);
  }));

  // ---------- Gerência ----------

  const manager = requireRole('manager');

  router.post('/import', manager, receiveCsv, ah(async (req, res) => {
    const db = req.app.locals.db;
    const parsed = readInovaCsv(req.file.buffer.toString('utf8'));
    if (parsed.error) return sendError(res, 400, 'invalid_csv', parsed.error);
    const at = nowISO(req.app.locals.now());
    const filename = String(req.file.originalname ?? '').slice(0, 120) || null;
    await db.transaction(async (tx) => {
      await importItems(tx, parsed.kind, parsed.items, at);
      await tx.run('INSERT INTO inova_imports (kind, filename, rows, created_by, created_at) VALUES (?, ?, ?, ?, ?)', [
        parsed.kind, filename, parsed.items.length, req.user.id, at,
      ]);
      await logAudit(tx, req.user.id, 'inova.import', { kind: parsed.kind, rows: parsed.items.length }, req.app.locals.now());
    });
    res.status(201).json({ kind: parsed.kind, rows: parsed.items.length });
  }));

  router.get('/status', manager, ah(async (req, res) => {
    const db = req.app.locals.db;
    const today = todayKey(req.app.locals.now());
    const imports = {};
    for (const kind of ['repor', 'faltas']) {
      imports[kind] = await db.get(
        `SELECT i.rows, i.filename, i.created_at, u.name AS created_by FROM inova_imports i
         LEFT JOIN users u ON u.id = i.created_by WHERE i.kind = ? ORDER BY i.id DESC LIMIT 1`,
        [kind],
      );
    }
    const n = async (where) => (await db.get(`SELECT COUNT(*) AS n FROM inova_items WHERE ${where}`)).n;
    const lists = await db.all(
      `SELECT u.id, u.name, COUNT(*) AS total, COUNT(c.counted_qty) AS counted,
              SUM(CASE WHEN c.counted_qty IS NOT NULL AND (c.system_stock IS NULL OR c.counted_qty <> c.system_stock) THEN 1 ELSE 0 END) AS diverged
       FROM inova_counts c JOIN users u ON u.id = c.user_id WHERE c.date = ? GROUP BY u.id, u.name ORDER BY u.id`,
      [today],
    );
    res.json({
      imports,
      items: {
        total: await n('1 = 1'),
        negative: await n('stock < 0 AND controlled = 0'),
        shortage_in_stock: await n('in_shortage = 1 AND stock > 0 AND controlled = 0'),
        controlled: await n('controlled = 1'),
      },
      today: lists.map((l) => ({ employee: { id: l.id, name: l.name }, total: l.total, counted: l.counted, diverged: l.diverged })),
    });
  }));

  router.get('/divergences', manager, ah(async (req, res) => {
    const db = req.app.locals.db;
    res.json({ open: await divergences(db), resolved: (await divergences(db, { open: false })).slice(0, 30) });
  }));

  // Planilha das divergências em aberto, para ajustar no Inova (ou importar num inventário, se o Inova aceitar).
  router.get('/divergences.csv', manager, ah(async (req, res) => {
    const rows = await divergences(req.app.locals.db);
    const lines = [
      ['ean', 'produto', 'quantidade_contada', 'estoque_inova', 'diferenca', 'contado_por', 'contado_em'].join(';'),
      ...rows.map((r) => [r.ean, r.name, r.counted_qty, r.system_stock, r.diff, r.counted_by, r.counted_at].map(csvCell).join(';')),
    ];
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="divergencias-inova-${todayKey(req.app.locals.now())}.csv"`);
    res.send(`\uFEFF${lines.join('\r\n')}\r\n`);
  }));

  // "Ajustado no Inova": tira da lista de divergências em aberto. DELETE desfaz.
  router.post('/counts/:countId/resolve', manager, ah(async (req, res) => {
    const db = req.app.locals.db;
    const { changes } = await db.run(
      'UPDATE inova_counts SET resolved_at = ?, resolved_by = ? WHERE id = ? AND counted_qty IS NOT NULL AND resolved_at IS NULL',
      [nowISO(req.app.locals.now()), req.user.id, req.countId],
    );
    if (!changes) return sendError(res, 404, 'item_not_found', 'Divergência não encontrada ou já ajustada.');
    await logAudit(db, req.user.id, 'inova.resolve', { id: req.countId }, req.app.locals.now());
    res.json({ ok: true });
  }));

  router.delete('/counts/:countId/resolve', manager, ah(async (req, res) => {
    const db = req.app.locals.db;
    const { changes } = await db.run('UPDATE inova_counts SET resolved_at = NULL, resolved_by = NULL WHERE id = ? AND resolved_at IS NOT NULL', [req.countId]);
    if (!changes) return sendError(res, 404, 'item_not_found', 'Divergência não encontrada.');
    res.json({ ok: true });
  }));

  return router;
}
