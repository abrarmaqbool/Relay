import {
  validateCreateSessionPayload,
  validateLookupSessionsPayload,
  validateUpdateSettingsPayload,
} from '../validators/session.validator.js';

export function createSessionController(sessionService, qrService) {
  return {
    async create(req, res, next) {
      try {
        const input = validateCreateSessionPayload(req.body);
        const result = await sessionService.createSession(input);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },

    async lookupHostSessions(req, res, next) {
      try {
        const tokens = validateLookupSessionsPayload(req.body);
        const result = await sessionService.getHostDashboardSummary(tokens);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },

    getAuthorizedSession(req, res) {
      res.status(200).json({ session: req.hostSession });
    },

    async updateSettings(req, res, next) {
      try {
        const updates = validateUpdateSettingsPayload(req.body);
        const session = await sessionService.updateSettings(req.hostSession, updates);
        res.status(200).json({ session });
      } catch (err) {
        next(err);
      }
    },

    async getSessionQr(req, res, next) {
      try {
        const qr = await qrService.generateSessionQr({
          sessionCode: req.hostSession.code,
          reqProtocol: req.protocol,
          reqHost: req.get('host') || '',
        });
        res.status(200).json(qr);
      } catch (err) {
        next(err);
      }
    },

    async deleteDraft(req, res, next) {
      try {
        const result = await sessionService.deleteSession(req.hostSession);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  };
}
