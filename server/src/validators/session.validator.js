import { AppError } from '../utils/appError.js';

export const ALLOWED_SESSION_MODES = new Set(['polls_and_qa', 'polls_only', 'qa_only']);
export const ALLOWED_CREATE_STATUSES = new Set(['draft', 'active']);
export const ALLOWED_SESSION_STATUSES = new Set(['draft', 'active', 'closed', 'completed']);

function validationError(message, fields) {
  return new AppError(message, {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    details: { fields },
  });
}

export function validateCreateSessionPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('Request body must be a JSON object', { body: 'Expected JSON object' });
  }

  const fields = {};

  if (typeof body.title !== 'string' || body.title.trim().length < 3 || body.title.trim().length > 200) {
    fields.title = 'Title is required and must be between 3 and 200 characters.';
  }

  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== 'string' || body.description.trim().length > 2000) {
      fields.description = 'Description must be a string of at most 2000 characters.';
    }
  }

  const sessionMode = body.sessionMode ?? 'polls_and_qa';
  if (typeof sessionMode !== 'string' || !ALLOWED_SESSION_MODES.has(sessionMode)) {
    fields.sessionMode = 'Session mode must be polls_and_qa, polls_only, or qa_only.';
  }

  const allowAnonymousJoining = body.allowAnonymousJoining ?? true;
  if (typeof allowAnonymousJoining !== 'boolean') {
    fields.allowAnonymousJoining = 'allowAnonymousJoining must be a boolean.';
  }

  const showResultsAutomatically = body.showResultsAutomatically ?? false;
  if (typeof showResultsAutomatically !== 'boolean') {
    fields.showResultsAutomatically = 'showResultsAutomatically must be a boolean.';
  }

  const status = body.status ?? 'draft';
  if (typeof status !== 'string' || !ALLOWED_CREATE_STATUSES.has(status)) {
    fields.status = 'Initial status must be draft or active.';
  }

  if (Object.keys(fields).length > 0) {
    throw validationError('Invalid session configuration', fields);
  }

  return {
    title: body.title.trim(),
    description: body.description ? body.description.trim() || null : null,
    sessionMode,
    allowAnonymousJoining,
    showResultsAutomatically,
    status,
  };
}

export function validateLookupSessionsPayload(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.tokens)) {
    throw validationError('tokens must be an array of host credentials', {
      tokens: 'Expected an array of strings',
    });
  }

  if (body.tokens.length > 50) {
    throw validationError('At most 50 session tokens may be queried at once', {
      tokens: 'Maximum 50 tokens allowed',
    });
  }

  const validTokens = [];
  for (const item of body.tokens) {
    if (typeof item !== 'string' || item.trim().length < 10 || item.trim().length > 256) {
      throw validationError('Each token must be a valid credential string', {
        tokens: 'Contains an invalid token format',
      });
    }
    validTokens.push(item.trim());
  }

  return validTokens;
}

export function validateUpdateSettingsPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError('Request body must be a JSON object', { body: 'Expected JSON object' });
  }

  const fields = {};
  const updates = {};

  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || body.title.trim().length < 3 || body.title.trim().length > 200) {
      fields.title = 'Title must be between 3 and 200 characters.';
    } else {
      updates.title = body.title.trim();
    }
  }

  if (body.description !== undefined) {
    if (body.description !== null && (typeof body.description !== 'string' || body.description.trim().length > 2000)) {
      fields.description = 'Description must be null or a string up to 2000 characters.';
    } else {
      updates.description = body.description ? body.description.trim() || null : null;
    }
  }

  if (body.sessionMode !== undefined) {
    if (typeof body.sessionMode !== 'string' || !ALLOWED_SESSION_MODES.has(body.sessionMode)) {
      fields.sessionMode = 'Session mode must be polls_and_qa, polls_only, or qa_only.';
    } else {
      updates.sessionMode = body.sessionMode;
    }
  }

  if (body.allowAnonymousJoining !== undefined) {
    if (typeof body.allowAnonymousJoining !== 'boolean') {
      fields.allowAnonymousJoining = 'allowAnonymousJoining must be a boolean.';
    } else {
      updates.allowAnonymousJoining = body.allowAnonymousJoining;
    }
  }

  if (body.showResultsAutomatically !== undefined) {
    if (typeof body.showResultsAutomatically !== 'boolean') {
      fields.showResultsAutomatically = 'showResultsAutomatically must be a boolean.';
    } else {
      updates.showResultsAutomatically = body.showResultsAutomatically;
    }
  }

  if (body.qaModerationRequired !== undefined) {
    if (typeof body.qaModerationRequired !== 'boolean') {
      fields.qaModerationRequired = 'qaModerationRequired must be a boolean.';
    } else {
      updates.qaModerationRequired = body.qaModerationRequired;
    }
  }

  if (body.openEndedPrompt !== undefined) {
    if (typeof body.openEndedPrompt !== 'string' || body.openEndedPrompt.trim().length > 500) {
      fields.openEndedPrompt = 'openEndedPrompt must be a string up to 500 characters.';
    } else {
      updates.openEndedPrompt = body.openEndedPrompt.trim();
    }
  }

  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !ALLOWED_SESSION_STATUSES.has(body.status)) {
      fields.status = 'Status must be draft, active, closed, or completed.';
    } else {
      updates.status = body.status;
    }
  }

  if (Object.keys(fields).length > 0) {
    throw validationError('Invalid session settings update', fields);
  }

  if (Object.keys(updates).length === 0) {
    throw validationError('At least one updatable setting must be provided', {
      body: 'No valid settings fields provided',
    });
  }

  return updates;
}
