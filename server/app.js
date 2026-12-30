import express from 'express';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { sendError } from './http.js';
import { authRouter, meRouter } from './routes/auth.js';
import { managerRouter } from './routes/manager.js';
import { dayRouter } from './routes/day.js';
import { countsRouter } from './routes/counts.js';
import { inovaRouter } from './routes/inova.js';
import { painelRouter } from './routes/painel.js';
import { metasRouter } from './routes/metas.js';
import { goalsSource } from './lib/metas.js';
import { diskPhotoStore, blobPhotoStore } from './lib/photos.js';

/**
 * Monta o app sem abrir porta, para os testes usarem com supertest.
 * `db` é uma conexão de openDb(); `sessionSecret` assina o cookie; `now` permite fixar o relógio nos testes;
 * `photos` é onde as fotos ficam (Vercel Blob se houver token, senão a pasta de uploads).
 */
export function createApp({
  db,
  sessionSecret,
  secureCookies = config.isProduction,
  publicDir = config.publicDir,
  photos = config.blobToken || config.blobStoreId
    ? blobPhotoStore(config.blobToken || undefined)
    : diskPhotoStore(config.uploadsDir),
  trustProxy = config.onVercel ? 1 : 'loopback',
  now = () => new Date(),
  painelKey = config.painelKey,
  // Metas e vendas do dia, lidas do painel da Selma (os testes trocam).
  goals = goalsSource({ url: config.painelUrl, key: painelKey }),
  // Busca dos CSVs do Inova no Drive: variáveis de ambiente e fetch (os testes trocam os dois).
  inovaDrive = { env: process.env, fetchImpl: (...args) => fetch(...args) },
}) {
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET precisa ter pelo menos 32 caracteres.');
  }

  const app = express();
  app.locals.db = db;
  app.locals.now = now;
  app.locals.photos = photos;
  app.locals.inovaDrive = inovaDrive;
  app.disable('x-powered-by');
  // Para o limite de tentativas de login ver o IP real: na Vercel o proxy da plataforma reescreve
  // X-Forwarded-For; num servidor próprio, só o proxy local (Caddy) é confiável.
  app.set('trust proxy', trustProxy);

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser(sessionSecret));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  app.use('/api/auth', authRouter({ secureCookies }));
  app.use('/api/me', meRouter());
  app.use('/api/day', dayRouter());
  app.use('/api/manager', managerRouter());
  app.use('/api/counts', countsRouter());
  app.use('/api/inova', inovaRouter());
  app.use('/api/painel', painelRouter({ chave: painelKey }));
  app.use('/api/metas', metasRouter({ source: goals }));
  app.use('/api', (req, res) => sendError(res, 404, 'not_found', 'Rota não encontrada.'));

  app.use(express.static(publicDir, { index: 'index.html' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return sendError(res, 400, 'invalid_json', 'O corpo da requisição não é um JSON válido.');
    }
    if (err.status && err.code) return sendError(res, err.status, err.code, err.message);
    console.error(`[erro] ${req.method} ${req.path}: ${err.message}`);
    sendError(res, 500, 'internal_error', 'Algo deu errado no servidor. Tente de novo.');
  });

  return app;
}
