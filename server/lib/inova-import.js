// Importação dos CSVs do Inova: pela gerência (arquivo enviado) ou direto da pasta do Google Drive, onde o
// Inova deixa estoque_para_repor.csv, faltas_30d.csv e estoque_completo.csv atualizados.
import crypto from 'node:crypto';
import { nowISO } from './date.js';
import { logAudit } from './audit.js';
import { readInovaCsv } from './inova.js';

// O estoque completo vem primeiro: os outros dois, mais específicos, completam os dados por cima.
export const DRIVE_FILES = { estoque: 'estoque_completo.csv', repor: 'estoque_para_repor.csv', faltas: 'faltas_30d.csv' };
// Se este arquivo ainda não existe na pasta, a busca segue sem ele e sem acusar erro.
const OPTIONAL = new Set(['estoque']);
const FLAGS = { repor: 'in_restock', faltas: 'in_shortage', estoque: 'in_full' };
const FULL_CHUNK = 500;

/** A loja toda são milhares de produtos: grava em blocos, um comando por bloco, para caber no tempo da Vercel. */
async function importFull(tx, items, at) {
  for (let from = 0; from < items.length; from += FULL_CHUNK) {
    const rows = items.slice(from, from + FULL_CHUNK).map((i) => ({ ...i, controlled: i.controlled ? 1 : 0 }));
    await tx.run(
      `INSERT INTO inova_items (item_key, ean, name, curve, stock, last_sale, price, in_full, controlled, updated_at)
       SELECT j.value ->> 'key', j.value ->> 'ean', j.value ->> 'name', j.value ->> 'curve', j.value ->> 'stock',
              j.value ->> 'last_sale', j.value ->> 'price', 1, j.value ->> 'controlled', ?
       FROM json_each(?) AS j WHERE true
       ON CONFLICT(item_key) DO UPDATE SET ean = excluded.ean, name = excluded.name,
         curve = COALESCE(excluded.curve, inova_items.curve), stock = excluded.stock,
         last_sale = COALESCE(excluded.last_sale, inova_items.last_sale), price = excluded.price, in_full = 1,
         controlled = excluded.controlled, updated_at = excluded.updated_at`,
      [at, JSON.stringify(rows)],
    );
  }
}

/** Grava os produtos de um CSV. Quem não veio no arquivo deixa de estar na lista daquele relatório. */
export async function importItems(tx, kind, items, at) {
  await tx.run(`UPDATE inova_items SET ${FLAGS[kind]} = 0`);
  if (kind === 'estoque') return importFull(tx, items, at);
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

/**
 * Lê e grava um CSV do Inova numa transação. `by` = id de quem importou (nulo na busca automática).
 * Devolve { kind, rows } ou { error }.
 */
export async function importInovaCsv(db, text, { by = null, filename = null, source = 'arquivo', now = new Date() } = {}) {
  const parsed = readInovaCsv(text);
  if (parsed.error) return { error: parsed.error };
  const at = nowISO(now);
  await db.transaction(async (tx) => {
    await importItems(tx, parsed.kind, parsed.items, at);
    await tx.run('INSERT INTO inova_imports (kind, filename, rows, created_by, created_at) VALUES (?, ?, ?, ?, ?)', [
      parsed.kind, filename, parsed.items.length, by, at,
    ]);
    await logAudit(tx, by, 'inova.import', { kind: parsed.kind, rows: parsed.items.length, source }, now);
  });
  return { kind: parsed.kind, rows: parsed.items.length };
}

// ---------- Google Drive ----------

/** Conta de serviço do Google: JSON puro ou em base64, como vem do Google Cloud. */
export function parseServiceAccount(raw) {
  if (!raw) return null;
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  try {
    const json = JSON.parse(text);
    return json.client_email && json.private_key ? json : null;
  } catch {
    return null;
  }
}

/** Como o app chega aos arquivos: conta de serviço (pasta ou ids) ou link público (ids). Nulo se nada configurado. */
export function driveConfig(env = process.env) {
  const account = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const folderId = (env.INOVA_DRIVE_FOLDER_ID || '').trim();
  const ids = {
    repor: (env.INOVA_REPOR_FILE_ID || '').trim(),
    faltas: (env.INOVA_FALTAS_FILE_ID || '').trim(),
    estoque: (env.INOVA_ESTOQUE_FILE_ID || '').trim(),
  };
  if (account && (folderId || ids.repor || ids.faltas)) return { mode: 'conta', account, folderId, ids };
  if (!account && (ids.repor || ids.faltas)) return { mode: 'link', ids };
  return null;
}

export function driveConfigured(env = process.env) {
  return driveConfig(env) !== null;
}

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function accessToken(account, fetchImpl, now) {
  const iat = Math.floor(now.getTime() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat,
    exp: iat + 3600,
  }));
  const signature = b64url(crypto.createSign('RSA-SHA256').update(`${head}.${claim}`).sign(account.private_key));
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${signature}` }),
  });
  if (!res.ok) throw new Error('O Google recusou a conta de serviço. Confira a chave cadastrada na Vercel.');
  return (await res.json()).access_token;
}

async function findInFolder(folderId, name, token, fetchImpl) {
  const q = `'${folderId.replace(/'/g, '')}' in parents and name = '${name}' and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)`
    + '&orderBy=modifiedTime%20desc&supportsAllDrives=true&includeItemsFromAllDrives=true';
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('Não consegui listar a pasta do Inova no Drive. A pasta foi compartilhada com a conta de serviço?');
  return (await res.json()).files?.[0]?.id ?? null;
}

async function download(cfg, id, token, fetchImpl) {
  const url = cfg.mode === 'conta'
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`
    : `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download`;
  const res = await fetchImpl(url, cfg.mode === 'conta' ? { headers: { Authorization: `Bearer ${token}` } } : {});
  if (!res.ok) throw new Error(`O Drive não entregou o arquivo (erro ${res.status}).`);
  return res.text();
}

/**
 * Busca os CSVs do Inova no Drive e importa cada um. O estoque_completo.csv é opcional.
 * Devolve { results: [{ kind, rows } | { file, error }] } ou { error } se nada estiver configurado.
 */
export async function syncFromDrive(db, { env = process.env, fetchImpl = fetch, now = new Date(), by = null } = {}) {
  const cfg = driveConfig(env);
  if (!cfg) return { error: 'A busca no Drive não está configurada. Veja "Busca automática no Drive" no README.' };
  const results = [];
  let token = null;
  try {
    if (cfg.mode === 'conta') token = await accessToken(cfg.account, fetchImpl, now);
  } catch (err) {
    return { error: err.message };
  }
  for (const [kind, name] of Object.entries(DRIVE_FILES)) {
    try {
      const id = cfg.ids[kind] || (cfg.mode === 'conta' && cfg.folderId ? await findInFolder(cfg.folderId, name, token, fetchImpl) : null);
      if (!id) {
        if (!OPTIONAL.has(kind)) results.push({ file: name, error: 'Arquivo não encontrado na pasta.' });
        continue;
      }
      const text = await download(cfg, id, token, fetchImpl);
      const r = await importInovaCsv(db, text, { by, filename: name, source: 'drive', now });
      results.push(r.error ? { file: name, error: r.error } : r);
    } catch (err) {
      results.push({ file: name, error: err.message });
    }
  }
  return { results };
}
