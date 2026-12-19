/**
 * REST API client for Module 3 Session Management endpoints.
 */

async function requestJson(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
    });
  } catch {
    const netErr = new Error('Unable to reach the Relay server. Check that the backend is running.');
    netErr.code = 'NETWORK_ERROR';
    netErr.status = 0;
    throw netErr;
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const apiErr = new Error(data?.error?.message || `Request failed (${response.status})`);
    apiErr.code = data?.error?.code || 'API_ERROR';
    apiErr.status = response.status;
    apiErr.details = data?.error?.details;
    throw apiErr;
  }

  return data;
}

export function createSession(payload) {
  return requestJson('/api/sessions', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function lookupHostSessions(tokens) {
  return requestJson('/api/sessions/lookup', {
    method: 'POST',
    body: JSON.stringify({ tokens }),
  });
}

export function getHostSession(sessionId, hostToken) {
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${hostToken}`,
    },
  });
}

export function updateSessionSettings(sessionId, hostToken, updates) {
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/settings`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${hostToken}`,
    },
    body: JSON.stringify(updates),
  });
}

export function getSessionQr(sessionId, hostToken) {
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/qr`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${hostToken}`,
    },
  });
}

export function deleteHostSession(sessionId, hostToken) {
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${hostToken}`,
    },
  });
}
