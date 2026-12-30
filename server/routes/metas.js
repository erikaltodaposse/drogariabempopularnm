import express from 'express';
import { ah, requireAuth } from '../http.js';
import { todayKey } from '../lib/date.js';
import { goalView } from '../lib/metas.js';

/** Meta do dia, para quem está logado. `goal` nulo = sem meta cadastrada ou painel fora do ar. */
export function metasRouter({ source }) {
  const router = express.Router();
  router.get('/', requireAuth(), ah(async (req, res) => {
    const now = req.app.locals.now();
    res.set('Cache-Control', 'no-store');
    res.json({ goal: goalView(await source(now), todayKey(now)) });
  }));
  return router;
}
