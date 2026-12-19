async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data?.error?.message || 'Request failed');
    err.status = response.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

export function listHostQuestions(sessionId, hostToken) {
  return apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/questions`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${hostToken}`,
    },
  });
}

export function moderateQuestion(sessionId, questionId, hostToken, payload) {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(sessionId)}/questions/${encodeURIComponent(questionId)}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${hostToken}`,
      },
      body: JSON.stringify(payload),
    },
  );
}

export function listParticipantQuestions(sessionCode) {
  return apiRequest(`/api/sessions/code/${encodeURIComponent(sessionCode)}/questions`, {
    method: 'GET',
  });
}

export function submitParticipantQuestion(sessionCode, participantToken, payload) {
  return apiRequest(`/api/sessions/code/${encodeURIComponent(sessionCode)}/questions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${participantToken}`,
    },
    body: JSON.stringify(payload),
  });
}
