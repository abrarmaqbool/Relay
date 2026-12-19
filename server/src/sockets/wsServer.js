import { WebSocket, WebSocketServer } from 'ws';
import { config as defaultConfig } from '../config/env.js';
import { verifyTokenHash, hashToken } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { findSessionByIdWithAuth } from '../repositories/session.repository.js';
import {
  findParticipantBySessionAndTokenHash,
  findSessionByCode,
  touchParticipantLastSeen,
} from '../repositories/participant.repository.js';
import { ConnectionManager } from './connectionManager.js';
import {
  AUTH_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  MAX_MESSAGE_BYTES,
  RATE_LIMIT_MAX_MESSAGES,
  RATE_LIMIT_WINDOW_MS,
  WS_ERROR_CODES,
  WS_EVENTS,
  WS_PATH,
  createAckEvent,
  createErrorEvent,
  createServerEvent,
} from './protocol.js';
import {
  parseAndValidateEnvelope,
  validateJoinPayload,
  validateNotificationPayload,
} from './validator.js';
import { validateSubmitResponsePayload } from '../validators/poll.validator.js';

export function createRelayWsServer({
  httpServer,
  appConfig = defaultConfig,
  repos = {
    findSessionByIdWithAuth,
    findSessionByCode,
    findParticipantBySessionAndTokenHash,
    touchParticipantLastSeen,
  },
  pollService = null,
  qaService = null,
  sessionService = null,
  connectionManager = new ConnectionManager(),
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  authTimeoutMs = AUTH_TIMEOUT_MS,
  rateLimitMax = RATE_LIMIT_MAX_MESSAGES,
  rateLimitWindowMs = RATE_LIMIT_WINDOW_MS,
} = {}) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: WS_PATH,
    maxPayload: MAX_MESSAGE_BYTES,
  });

  if (pollService && typeof pollService.setBroadcaster === 'function') {
    pollService.setBroadcaster({
      broadcastEvent(sessionId, eventType, payload, options = {}) {
        return connectionManager.broadcastToSession(
          sessionId,
          createServerEvent(eventType, sessionId, payload),
          options
        );
      },
    });
  }

  if (qaService && typeof qaService.setBroadcaster === 'function') {
    qaService.setBroadcaster((sessionId, event) => {
      const options = event.targetRole ? { roles: [event.targetRole] } : {};
      return connectionManager.broadcastToSession(
        sessionId,
        createServerEvent(event.type, sessionId, event.payload),
        options
      );
    });
  }

  if (sessionService && typeof sessionService.setBroadcaster === 'function') {
    sessionService.setBroadcaster((sessionId, event) =>
      connectionManager.broadcastToSession(
        sessionId,
        createServerEvent(event.type, sessionId, event.payload),
      )
    );
  }

  function sendError(ws, { requestId = null, sessionId = null, code, message }) {
    connectionManager.sendJson(
      ws,
      createErrorEvent({ requestId, sessionId, code, message })
    );
  }

  function checkRateLimit(ws) {
    const now = Date.now();
    if (!ws.relayRate || now - ws.relayRate.windowStart >= rateLimitWindowMs) {
      ws.relayRate = { count: 1, windowStart: now };
      return true;
    }
    ws.relayRate.count += 1;
    return ws.relayRate.count <= rateLimitMax;
  }

  async function authenticateJoin(payload) {
    const validated = validateJoinPayload(payload);
    if (!validated.ok) {
      return { ok: false, code: WS_ERROR_CODES.INVALID_ENVELOPE, message: validated.message };
    }

    const { token, sessionId, sessionCode } = validated;

    // 1. Try Host authentication when sessionId is provided
    if (sessionId) {
      const hostSession = await repos.findSessionByIdWithAuth(sessionId);
      if (!hostSession) {
        return { ok: false, code: WS_ERROR_CODES.SESSION_NOT_FOUND, message: 'Session not found.' };
      }
      if (verifyTokenHash(token, hostSession.hostTokenHash)) {
        const { hostTokenHash: _h, ...safeSession } = hostSession;
        return {
          ok: true,
          role: 'host',
          session: safeSession,
          participant: null,
        };
      }
    }

    // 2. Try Participant authentication via sessionCode (or fallback lookup)
    let targetSession = null;
    if (sessionCode) {
      targetSession = await repos.findSessionByCode(sessionCode);
    } else if (sessionId) {
      const s = await repos.findSessionByIdWithAuth(sessionId);
      if (s) {
        const { hostTokenHash: _h, ...safeSession } = s;
        targetSession = safeSession;
      }
    }

    if (!targetSession) {
      return { ok: false, code: WS_ERROR_CODES.SESSION_NOT_FOUND, message: 'Session not found.' };
    }

    if (targetSession.status !== 'active') {
      return {
        ok: false,
        code: WS_ERROR_CODES.SESSION_NOT_ACTIVE,
        message: 'Session is not active.',
      };
    }

    const participant = await repos.findParticipantBySessionAndTokenHash(
      targetSession.id,
      hashToken(token)
    );

    if (!participant) {
      return {
        ok: false,
        code: WS_ERROR_CODES.AUTH_FAILED,
        message: 'Invalid credential for this Session.',
      };
    }

    const touched = (await repos.touchParticipantLastSeen(participant.id)) || participant;
    return {
      ok: true,
      role: 'participant',
      session: targetSession,
      participant: touched,
    };
  }

  async function buildSessionStatePayload(context, session) {
    let pollSnapshot = { activePoll: null, myResponseOptionId: null };
    if (pollService && typeof pollService.getSessionPollSnapshot === 'function') {
      pollSnapshot = await pollService.getSessionPollSnapshot(
        session,
        context.role,
        context.participantId
      );
    }

    let qaQuestions = [];
    if (qaService && typeof qaService.getSessionQaSnapshot === 'function') {
      const qaSnapshot = await qaService.getSessionQaSnapshot(session.id, {
        includePending: context.role === 'host',
      });
      qaQuestions = qaSnapshot.questions || [];
    }

    return {
      session,
      role: context.role,
      onlineCount: connectionManager.getOnlineParticipantCount(context.sessionId),
      hostConnected: connectionManager.isHostOnline(context.sessionId),
      activePoll: pollSnapshot.activePoll,
      myResponseOptionId: pollSnapshot.myResponseOptionId,
      qaQuestions,
      serverTime: new Date().toISOString(),
    };
  }

  wss.on('connection', (ws, req) => {
    const origin = req.headers.origin;
    if (
      origin &&
      appConfig.isProduction &&
      appConfig.corsOrigins.length > 0 &&
      !appConfig.corsOrigins.includes(origin)
    ) {
      sendError(ws, {
        code: WS_ERROR_CODES.FORBIDDEN,
        message: 'WebSocket origin is not allowed.',
      });
      ws.close(4003, 'Origin denied');
      return;
    }

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const authTimer = setTimeout(() => {
      if (!connectionManager.getContext(ws) && ws.readyState === WebSocket.OPEN) {
        sendError(ws, {
          code: WS_ERROR_CODES.AUTH_TIMEOUT,
          message: 'Authentication timed out. Send JOIN_SESSION immediately after connecting.',
        });
        ws.close(4008, 'Authentication timeout');
      }
    }, authTimeoutMs);
    authTimer.unref?.();

    ws.on('message', async (rawData) => {
      connectionManager.metrics.messagesReceived += 1;

      if (!checkRateLimit(ws)) {
        sendError(ws, {
          code: WS_ERROR_CODES.RATE_LIMITED,
          message: 'Rate limit exceeded. Slow down message frequency.',
        });
        return;
      }

      const parsed = parseAndValidateEnvelope(rawData);
      if (!parsed.ok) {
        sendError(ws, {
          requestId: parsed.requestId || null,
          code: parsed.code,
          message: parsed.message,
        });
        return;
      }

      const { type, requestId, payload } = parsed.envelope;
      const context = connectionManager.getContext(ws);

      // Unauthenticated socket handling
      if (!context) {
        if (type === WS_EVENTS.PING) {
          connectionManager.sendJson(ws, {
            type: WS_EVENTS.PONG,
            requestId,
            payload: { clientTime: payload.clientTime ?? null, serverTime: Date.now() },
          });
          return;
        }

        if (type !== WS_EVENTS.JOIN_SESSION) {
          sendError(ws, {
            requestId,
            code: WS_ERROR_CODES.AUTH_REQUIRED,
            message: 'Authenticate with JOIN_SESSION before sending events.',
          });
          return;
        }

        try {
          const auth = await authenticateJoin(payload);
          if (!auth.ok) {
            sendError(ws, { requestId, code: auth.code, message: auth.message });
            ws.close(4001, auth.message);
            return;
          }

          clearTimeout(authTimer);

          const newContext = {
            ws,
            sessionId: auth.session.id,
            sessionCode: auth.session.code,
            role: auth.role,
            participantId: auth.participant?.id || null,
            displayName: auth.participant?.displayName || null,
            isAnonymous: auth.participant ? auth.participant.isAnonymous : false,
            session: auth.session,
          };

          const { replacedExisting } = connectionManager.registerSocket(ws, newContext);
          const onlineCount = connectionManager.getOnlineParticipantCount(newContext.sessionId);
          const hostConnected = connectionManager.isHostOnline(newContext.sessionId);

          connectionManager.sendJson(
            ws,
            createServerEvent(WS_EVENTS.JOIN_SUCCESS, newContext.sessionId, {
              role: newContext.role,
              session: auth.session,
              participant: auth.participant,
              onlineCount,
              hostConnected,
            })
          );

          connectionManager.sendJson(
            ws,
            createServerEvent(
              WS_EVENTS.SESSION_STATE,
              newContext.sessionId,
              await buildSessionStatePayload(newContext, auth.session)
            )
          );

          if (requestId) {
            connectionManager.sendJson(
              ws,
              createAckEvent(requestId, newContext.sessionId, { joined: true })
            );
          }

          if (newContext.role === 'participant') {
            const presenceEvent = replacedExisting
              ? WS_EVENTS.PARTICIPANT_RECONNECTED
              : WS_EVENTS.PARTICIPANT_JOINED;

            connectionManager.broadcastToSession(
              newContext.sessionId,
              createServerEvent(presenceEvent, newContext.sessionId, {
                participantId: newContext.participantId,
                displayName: newContext.isAnonymous ? 'Anonymous' : newContext.displayName || 'Anonymous',
                onlineCount,
              }),
              { excludeSocket: ws }
            );

            connectionManager.broadcastToSession(
              newContext.sessionId,
              createServerEvent(WS_EVENTS.PARTICIPANT_COUNT_UPDATED, newContext.sessionId, {
                onlineCount,
              })
            );
          } else {
            connectionManager.broadcastToSession(
              newContext.sessionId,
              createServerEvent(WS_EVENTS.HOST_STATUS_UPDATED, newContext.sessionId, {
                hostConnected: true,
              }),
              { excludeSocket: ws }
            );
          }
        } catch (err) {
          logger.error('WebSocket JOIN_SESSION error', { message: err.message });
          sendError(ws, {
            requestId,
            code: WS_ERROR_CODES.INTERNAL_ERROR,
            message: 'Unable to join Session over WebSocket.',
          });
        }
        return;
      }

      // Authenticated socket event routing
      switch (type) {
        case WS_EVENTS.PING: {
          connectionManager.sendJson(ws, {
            type: WS_EVENTS.PONG,
            requestId,
            sessionId: context.sessionId,
            payload: {
              clientTime: payload.clientTime ?? null,
              serverTime: Date.now(),
            },
          });
          break;
        }

        case WS_EVENTS.SESSION_STATE: {
          connectionManager.sendJson(
            ws,
            createServerEvent(
              WS_EVENTS.SESSION_STATE,
              context.sessionId,
              await buildSessionStatePayload(context, context.session)
            )
          );
          if (requestId) {
            connectionManager.sendJson(
              ws,
              createAckEvent(requestId, context.sessionId, { synchronized: true })
            );
          }
          break;
        }

        case WS_EVENTS.POLL_SUBMIT_RESPONSE: {
          if (context.role !== 'participant' || !context.participantId) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.FORBIDDEN,
              message: 'Only Session Participants can submit Poll responses.',
            });
            return;
          }

          if (!pollService) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.INTERNAL_ERROR,
              message: 'Poll service is unavailable.',
            });
            return;
          }

          const check = validateSubmitResponsePayload(payload);
          if (!check.ok) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.INVALID_ENVELOPE,
              message: check.message,
            });
            return;
          }

          try {
            const result = await pollService.submitResponse({
              session: context.session,
              participant: { id: context.participantId },
              pollId: check.pollId,
              optionId: check.optionId,
            });

            if (!result.ok) {
              sendError(ws, {
                requestId,
                sessionId: context.sessionId,
                code: result.code,
                message: result.message,
              });
              return;
            }

            connectionManager.sendJson(
              ws,
              createServerEvent(WS_EVENTS.POLL_RESPONSE_RECORDED, context.sessionId, {
                pollId: result.pollId,
                optionId: result.optionId,
              })
            );

            if (requestId) {
              connectionManager.sendJson(
                ws,
                createAckEvent(requestId, context.sessionId, {
                  pollId: result.pollId,
                  optionId: result.optionId,
                  recorded: true,
                })
              );
            }
          } catch (err) {
            logger.error('POLL_SUBMIT_RESPONSE failed', { message: err.message });
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.INTERNAL_ERROR,
              message: 'Unable to record Poll response.',
            });
          }
          break;
        }

        case WS_EVENTS.QA_SUBMIT_QUESTION: {
          if (context.role !== 'participant' || !context.participantId) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.FORBIDDEN,
              message: 'Only Session Participants can submit Q&A questions.',
            });
            return;
          }

          if (!qaService) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.INTERNAL_ERROR,
              message: 'Q&A service is unavailable.',
            });
            return;
          }

          try {
            const { question } = await qaService.submitQuestion(
              context.sessionId,
              context.participantId,
              payload
            );
            if (requestId) {
              connectionManager.sendJson(
                ws,
                createAckEvent(requestId, context.sessionId, { question })
              );
            }
          } catch (err) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: err.code || WS_ERROR_CODES.INVALID_ENVELOPE,
              message: err.message || 'Unable to submit question.',
            });
          }
          break;
        }

        case WS_EVENTS.QA_VOTE: {
          if (context.role !== 'participant' || !context.participantId) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.FORBIDDEN,
              message: 'Only Session Participants can upvote Q&A questions.',
            });
            return;
          }

          if (!qaService) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.INTERNAL_ERROR,
              message: 'Q&A service is unavailable.',
            });
            return;
          }

          try {
            const result = await qaService.voteQuestion(
              context.sessionId,
              context.participantId,
              payload
            );
            if (requestId) {
              connectionManager.sendJson(
                ws,
                createAckEvent(requestId, context.sessionId, result)
              );
            }
          } catch (err) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: err.code || WS_ERROR_CODES.INVALID_ENVELOPE,
              message: err.message || 'Unable to upvote question.',
            });
          }
          break;
        }

        case WS_EVENTS.SESSION_NOTIFICATION: {
          if (context.role !== 'host') {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.FORBIDDEN,
              message: 'Only the Session Host can broadcast notifications.',
            });
            return;
          }

          const check = validateNotificationPayload(payload);
          if (!check.ok) {
            sendError(ws, {
              requestId,
              sessionId: context.sessionId,
              code: WS_ERROR_CODES.INVALID_ENVELOPE,
              message: check.message,
            });
            return;
          }

          const delivered = connectionManager.broadcastToSession(
            context.sessionId,
            createServerEvent(WS_EVENTS.SESSION_NOTIFICATION, context.sessionId, {
              message: check.message,
              level: check.level,
            })
          );

          if (requestId) {
            connectionManager.sendJson(
              ws,
              createAckEvent(requestId, context.sessionId, { delivered })
            );
          }
          break;
        }

        default: {
          sendError(ws, {
            requestId,
            sessionId: context.sessionId,
            code: WS_ERROR_CODES.UNKNOWN_EVENT,
            message: `Unsupported WebSocket event type "${type}".`,
          });
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      const removed = connectionManager.unregisterSocket(ws);
      if (!removed) return;

      if (removed.role === 'participant') {
        const onlineCount = connectionManager.getOnlineParticipantCount(removed.sessionId);
        connectionManager.broadcastToSession(
          removed.sessionId,
          createServerEvent(WS_EVENTS.PARTICIPANT_DISCONNECTED, removed.sessionId, {
            participantId: removed.participantId,
            onlineCount,
          })
        );
        connectionManager.broadcastToSession(
          removed.sessionId,
          createServerEvent(WS_EVENTS.PARTICIPANT_COUNT_UPDATED, removed.sessionId, {
            onlineCount,
          })
        );
      } else if (removed.role === 'host') {
        connectionManager.broadcastToSession(
          removed.sessionId,
          createServerEvent(WS_EVENTS.HOST_STATUS_UPDATED, removed.sessionId, {
            hostConnected: connectionManager.isHostOnline(removed.sessionId),
          })
        );
      }
    });

    ws.on('error', (err) => {
      logger.warn('WebSocket client socket error', { message: err.message });
    });
  });

  // Protocol-level Ping/Pong heartbeat to detect and clean up stale connections
  const heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  return {
    wss,
    connectionManager,
    getMetrics: () => connectionManager.getMetrics(),
    shutdown() {
      clearInterval(heartbeatTimer);
      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
          client.close(1001, 'Server shutting down');
        }
      }
      return new Promise((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
