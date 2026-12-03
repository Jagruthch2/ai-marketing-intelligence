import { Router } from 'express';
import { createAuditController } from '../controllers/audit.controller.js';

export function createAuditRouter({ runAudit }) {
  const router = Router();
  router.post('/audit', createAuditController({ runAudit }));
  return router;
}
