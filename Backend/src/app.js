import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { ZodError } from 'zod';
import { config } from './config.js';
import { db } from './db.js';
import { router } from './routes.js';
import { gatewayConfigured } from './services/payments.js';
import { HttpError } from './lib/rules.js';
import { UPLOAD_DIR } from './services/storage.js';
export const app = express();
// Railway (like Render) puts one proxy in front of us, so req.ip must come from
// the last X-Forwarded-For hop. Without this every visitor looks like the proxy
// and they all share one rate-limit bucket -- one busy shopper would lock out
// the rest.
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: config.CORS_ORIGIN.split(',') }));
app.use(express.json({ limit: '256kb' }));
// Dev-only: serves images saved by services/storage.js when Cloudinary
// isn't configured. Empty (and harmless) once real Cloudinary is set up.
app.use('/uploads', express.static(UPLOAD_DIR));
app.use('/api', rateLimit({ windowMs: 60000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
app.get('/health', async (req, res) => { await db.$queryRaw`SELECT 1`; res.json({ status: 'ok', demo: config.DEMO_MODE, onlinePayments: gatewayConfigured() }); });
app.use('/api', router);
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((error, req, res, next) => {
  if (error instanceof ZodError) return res.status(400).json({ error: error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (error.code === 'P2002') return res.status(409).json({ error: 'This record or request already exists' });
  if (error.code === 'P2003') return res.status(409).json({ error: 'Referenced record is missing or still in use' });
  if (error.code === 'P2025') return res.status(404).json({ error: 'Record not found' });
  if (error.code === 'P2034') return res.status(409).json({ error: 'Concurrent change; please retry' });
  if (error.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'Images must be under 5 MB' });
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
  if (status >= 500 || !error.message) console.error(req.method, req.originalUrl, status, error.message || error);
  // Never an empty reason: the panels show this text as it is.
  // A 503 we raised ourselves (HttpError) says what is switched off, in words
  // written for the user, so it is shown; any other 5xx stays generic.
  const ownMessage = error instanceof HttpError && status === 503 && error.message;
  res.status(status).json({ error: status >= 500 ? (ownMessage || 'Service unavailable; check server configuration and retry') : (error.message || 'The request could not be completed') });
});
