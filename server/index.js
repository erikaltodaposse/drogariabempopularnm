// Servidor para desenvolvimento local ou servidor próprio. Na Vercel a entrada é api/index.js.
import { config } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { purgeExpiredSessions } from './lib/auth.js';
import { applyDataFixes } from './lib/data-fixes.js';

const db = await openDb();
await purgeExpiredSessions(db);
await applyDataFixes(db).catch((err) => console.error(`[ajuste] ${err.message}`));

const app = createApp({ db, sessionSecret: config.sessionSecret });

const server = app.listen(config.port, () => {
  console.log(`Checkpoint Drogaria rodando em http://localhost:${config.port}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
