import express from 'express';
import { createAuditRouter } from './routes/audit.routes.js';
import { runAudit as defaultRunAudit } from './services/audit.service.js';

// Builds the Express app without starting a server, so tests can import it.
// options.runAudit lets tests replace the audit service.
export function createApp({ runAudit = defaultRunAudit } = {}) {
  const app = express();
  app.disable('x-powered-by');

  // Website content and user input are untrusted; keep request bodies small.
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use('/api', createAuditRouter({ runAudit }));

  // Unknown routes return JSON instead of Express's default HTML page.
  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Error handler (4 arguments required). Never leak stack traces to clients.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body too large' });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }
    console.error(err.message);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
