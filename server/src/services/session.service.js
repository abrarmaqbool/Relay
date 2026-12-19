import { AppError } from '../utils/appError.js';
import { generateHostToken, generateSessionCode, hashToken } from '../utils/crypto.js';
import {
  deleteDraftSession,
  findSessionsByTokenHashes,
  insertSession,
  updateSessionSettings,
} from '../repositories/session.repository.js';
import { logger } from '../utils/logger.js';

const MAX_CODE_RETRIES = 5;

const ALLOWED_TRANSITIONS = {
  draft: new Set(['draft', 'active', 'closed', 'completed']),
  active: new Set(['active', 'closed', 'completed']),
  closed: new Set(['closed', 'active', 'completed']),
  completed: new Set(['completed', 'active']),
};

export function canTransitionSessionStatus(fromStatus, toStatus) {
  const allowed = ALLOWED_TRANSITIONS[fromStatus];
  return Boolean(allowed && allowed.has(toStatus));
}

export function createSessionService({
  repo = {
    insertSession,
    findSessionsByTokenHashes,
    updateSessionSettings,
    deleteDraftSession,
  },
  codeGenerator = generateSessionCode,
  tokenGenerator = generateHostToken,
} = {}) {
  let broadcaster = null;

  return {
    setBroadcaster(fn) {
      broadcaster = typeof fn === 'function' ? fn : null;
    },
    async createSession(input) {
      const hostToken = tokenGenerator();
      const hostTokenHash = hashToken(hostToken);

      for (let attempt = 1; attempt <= MAX_CODE_RETRIES; attempt += 1) {
        const code = codeGenerator();
        try {
          const session = await repo.insertSession({
            code,
            title: input.title,
            description: input.description,
            hostTokenHash,
            sessionMode: input.sessionMode,
            allowAnonymousJoining: input.allowAnonymousJoining,
            showResultsAutomatically: input.showResultsAutomatically,
            status: input.status,
          });

          logger.info('Session created', {
            sessionId: session.id,
            code: session.code,
            status: session.status,
          });

          let broadcaster = null;

  return {
    setBroadcaster(fn) {
      broadcaster = typeof fn === 'function' ? fn : null;
    },
            session,
            // Returned once at creation time; only its hash is stored in PostgreSQL
            hostToken,
          };
        } catch (err) {
          // PostgreSQL unique_violation (23505) on uq_sessions_code: retry with a new code
          const isCodeCollision =
            err?.code === '23505' &&
            (!err.constraint || err.constraint === 'uq_sessions_code');
          if (isCodeCollision && attempt < MAX_CODE_RETRIES) {
            logger.warn('Session code collision detected; retrying', { attempt });
            continue;
          }
          if (isCodeCollision) {
            throw new AppError('Unable to allocate a unique session code. Please retry.', {
              statusCode: 503,
              code: 'CODE_GENERATION_FAILED',
            });
          }
          throw err;
        }
      }

      throw new AppError('Unable to allocate a unique session code.', {
        statusCode: 503,
        code: 'CODE_GENERATION_FAILED',
      });
    },

    async getHostDashboardSummary(tokens) {
      if (!tokens.length) {
        let broadcaster = null;

  return {
    setBroadcaster(fn) {
      broadcaster = typeof fn === 'function' ? fn : null;
    },
          summary: {
            totalSessions: 0,
            liveSessions: 0,
            totalParticipants: 0,
            totalPolls: 0,
            totalQuestions: 0,
          },
          sessions: [],
        };
      }

      const uniqueHashes = [...new Set(tokens.map((t) => hashToken(t)))];
      const sessions = await repo.findSessionsByTokenHashes(uniqueHashes);

      const summary = sessions.reduce(
        (acc, s) => {
          acc.totalSessions += 1;
          if (s.status === 'active') acc.liveSessions += 1;
          acc.totalParticipants += s.participantCount || 0;
          acc.totalPolls += s.pollCount || 0;
          acc.totalQuestions += s.questionCount || 0;
          return acc;
        },
        {
          totalSessions: 0,
          liveSessions: 0,
          totalParticipants: 0,
          totalPolls: 0,
          totalQuestions: 0,
        }
      );

      let broadcaster = null;

  return {
    setBroadcaster(fn) {
      broadcaster = typeof fn === 'function' ? fn : null;
    }, summary, sessions };
    },

    async updateSettings(currentSession, updates) {
      if (updates.status !== undefined && !canTransitionSessionStatus(currentSession.status, updates.status)) {
        throw new AppError(
          `Cannot transition Session from "${currentSession.status}" to "${updates.status}"`,
          {
            statusCode: 409,
            code: 'INVALID_STATUS_TRANSITION',
            details: {
              currentStatus: currentSession.status,
              requestedStatus: updates.status,
            },
          }
        );
      }

      const updated = await repo.updateSessionSettings(currentSession.id, updates);
      if (!updated) {
        throw new AppError('Session not found', {
          statusCode: 404,
          code: 'SESSION_NOT_FOUND',
        });
      }

      logger.info('Session settings updated', {
        sessionId: updated.id,
        status: updated.status,
      });

      if (broadcaster && updated.status === 'completed' && currentSession.status !== 'completed') {
        broadcaster(updated.id, {
          type: 'SESSION_ENDED',
          payload: { sessionId: updated.id, status: updated.status },
        });
      }

      if (broadcaster && updates.openEndedPrompt !== undefined && updated.openEndedPrompt) {
        broadcaster(updated.id, {
          type: 'SESSION_NOTIFICATION',
          payload: {
            level: 'info',
            message: `New Q&A prompt: ${updated.openEndedPrompt}`,
            openEndedPrompt: updated.openEndedPrompt,
          },
        });
      }

      return updated;
    },

    async deleteSession(currentSession) {
      if (currentSession.status !== 'draft') {
        throw new AppError('Only draft sessions can be deleted', {
          statusCode: 409,
          code: 'ONLY_DRAFT_DELETABLE',
        });
      }
      const deleted = await repo.deleteDraftSession(currentSession.id);
      if (!deleted) {
        throw new AppError('Draft session not found', {
          statusCode: 404,
          code: 'SESSION_NOT_FOUND',
        });
      }
      logger.info('Draft session deleted', { sessionId: currentSession.id });
      return { deleted: true, id: currentSession.id };
    },
  };
}
