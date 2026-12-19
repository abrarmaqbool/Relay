import { Router } from 'express';
import { createSessionController } from '../controllers/session.controller.js';
import { createParticipantController } from '../controllers/participant.controller.js';
import { createHostAuthMiddleware, extractBearerToken } from '../middleware/hostAuth.js';
import { isValidUuid } from '../utils/crypto.js';

export function createSessionRoutes({
  sessionService,
  participantService,
  qrService,
  requireHostAuth = createHostAuthMiddleware(),
}) {
  const router = Router();
  const sessionController = createSessionController(sessionService, qrService);
  const participantController = createParticipantController(participantService);

  router.post('/sessions', sessionController.create);
  router.post('/sessions/lookup', sessionController.lookupHostSessions);

  // Participant joining & reconnect verification routes (Module 4)
  router.post('/sessions/:code/join', participantController.joinSession);
  router.get('/sessions/:code/me', participantController.getParticipantMe);

  // Host QR & shareable join link route (Module 4)
  router.get('/sessions/:id/qr', requireHostAuth, sessionController.getSessionQr);

  // Dispatches GET /api/sessions/:id (Host UUID / Host auth) vs GET /api/sessions/:code (public join lookup)
  router.get('/sessions/:param', (req, res, next) => {
    const param = req.params.param;
    const hasHostAuthHeader = Boolean(extractBearerToken(req));
    if (isValidUuid(param) || hasHostAuthHeader) {
      req.params.id = param;
      return requireHostAuth(req, res, (err) => {
        if (err) return next(err);
        return sessionController.getAuthorizedSession(req, res);
      });
    }
    req.params.code = param;
    return participantController.getJoinableSession(req, res, next);
  });

  router.patch('/sessions/:id/settings', requireHostAuth, sessionController.updateSettings);
  router.delete('/sessions/:id', requireHostAuth, sessionController.deleteDraft);

  return router;
}
