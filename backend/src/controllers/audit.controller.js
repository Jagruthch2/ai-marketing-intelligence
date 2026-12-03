import { z } from 'zod';
import { normalizeUrl, UrlError } from '../utils/url.utils.js';
import { AuditError } from '../services/audit.service.js';

// strictObject rejects any extra property, so callers cannot pass crawl limits, DNS or HTTP
// settings, prompts, model names or other internal options.
const auditRequestSchema = z.strictObject({
  url: z.string({ error: 'url is required and must be a string.' }).trim().max(2048).superRefine((value, ctx) => {
    try {
      normalizeUrl(value);
    } catch (err) {
      if (!(err instanceof UrlError)) throw err;
      ctx.addIssue({ code: 'custom', message: err.message });
    }
  }),
});

const BUSY_RETRY_AFTER_SECONDS = 30;

// Creates the POST /api/audit handler. One audit may run at a time (the crawl and the OpenAI call are
// expensive); the slot belongs to this controller instance and is always released in `finally`.
export function createAuditController({ runAudit }) {
  let auditRunning = false;

  return async function handleAudit(req, res, next) {
    const parsed = auditRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request.',
        code: 'INVALID_REQUEST',
        details: parsed.error.issues.map((issue) => ({ field: issue.path.join('.') || 'body', message: issue.message })),
      });
    }

    if (auditRunning) {
      res.set('Retry-After', String(BUSY_RETRY_AFTER_SECONDS));
      return res.status(429).json({
        error: 'Another audit is already running. Try again shortly.',
        code: 'AUDIT_BUSY',
      });
    }

    auditRunning = true;
    const abortController = new AbortController();
    // 'close' on the response also fires after a normal finish, so only abort if it did not finish.
    const onClose = () => {
      if (!res.writableFinished) abortController.abort();
    };
    res.on('close', onClose);

    try {
      const report = await runAudit(parsed.data.url, { signal: abortController.signal });
      if (abortController.signal.aborted) return undefined; // the client is gone
      return res.status(200).json(report);
    } catch (err) {
      if (abortController.signal.aborted) return undefined;
      if (err instanceof AuditError) {
        return res.status(err.httpStatus).json({ error: err.message, code: err.code });
      }
      return next(err);
    } finally {
      auditRunning = false;
      res.off('close', onClose);
    }
  };
}
