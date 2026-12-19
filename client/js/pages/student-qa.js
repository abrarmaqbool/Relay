import { MOCK_QA_QUESTIONS, MOCK_SESSIONS } from '../mock/mock-data.js';
import { getQueryParam, routeUrl } from '../utils/routes.js';
import { getPreviewState } from '../utils/storage.js';
import { getParticipantSession, removeParticipantSession } from '../utils/participant-store.js';
import { verifyParticipantSession } from '../api/participants.api.js';
import { listParticipantQuestions, submitParticipantQuestion } from '../api/qa.api.js';
import { RelaySocketClient, WS_EVENTS } from '../realtime/ws-client.js';
import { mountParticipantHeader } from '../components/participant-header.js';
import { renderAlert, renderEmptyState, showToast } from '../components/feedback.js';
import { renderQaCard } from '../components/qa-widgets.js';

const sessionCode = getQueryParam('code', '').toUpperCase();
let session = MOCK_SESSIONS.find((s) => s.code === (sessionCode || 'CS-4029')) || MOCK_SESSIONS[0];
const previewState = getPreviewState();
let participantLabel = previewState.participantName || 'Anonymous';

let questions = sessionCode
  ? []
  : structuredClone(MOCK_QA_QUESTIONS).filter((q) => q.status !== 'pending');
let sortMode = 'popular';
let viewMode = sessionCode ? 'empty' : 'ready'; // ready | moderated | empty
let activeWsClient = null;
const votedIds = new Set();

function normalizeQuestion(q) {
  return {
    id: q.id,
    authorLabel: q.isAnonymous ? 'Anonymous' : q.authorLabel || 'Participant',
    isAnonymous: Boolean(q.isAnonymous),
    timeAgo: q.createdAt ? new Date(q.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Just now',
    createdAtMs: q.createdAt ? new Date(q.createdAt).getTime() : Date.now(),
    questionText: q.questionText,
    upvotes: Number(q.upvoteCount ?? q.upvotes ?? 0),
    hasVoted: votedIds.has(q.id) || Boolean(q.hasVoted),
    isPinned: Boolean(q.isPinned),
    status: q.status,
    answerText: q.answerText || '',
  };
}

function updateHeader() {
  mountParticipantHeader({
    sessionCode: session.code,
    sessionTitle: session.title,
    participantLabel,
    activeTab: 'qa',
    qaCount: viewMode === 'empty' ? 0 : questions.length,
    connectionState: 'connected',
  });
}

async function verifyJoinedParticipant() {
  if (!sessionCode) return;
  const stored = getParticipantSession(sessionCode);
  if (!stored?.participantToken) {
    window.location.href = routeUrl('studentJoin', { code: sessionCode });
    return;
  }
  try {
    const res = await verifyParticipantSession(sessionCode, stored.participantToken);
    session = res.session;
    participantLabel = res.participant.displayName || 'Anonymous';
    updateHeader();

    const wsClient = new RelaySocketClient({
      sessionCode: session.code,
      token: stored.participantToken,
      onStatusChange: (status) => {
        mountParticipantHeader({
          sessionCode: session.code,
          sessionTitle: session.title,
          participantLabel,
          activeTab: 'qa',
          qaCount: viewMode === 'empty' ? 0 : questions.length,
          connectionState: status === 'connected' ? 'connected' : status === 'reconnecting' || status === 'connecting' ? 'reconnecting' : 'offline',
        });
      },
    });
    wsClient.on(WS_EVENTS.SESSION_STATE, (msg) => {
      if (Array.isArray(msg.payload?.qaQuestions)) {
        questions = msg.payload.qaQuestions
          .filter((q) => q.status !== 'pending' && q.status !== 'deleted')
          .map(normalizeQuestion);
        viewMode = questions.length === 0 ? 'empty' : 'ready';
        renderQuestions();
      }
    });
    wsClient.on(WS_EVENTS.QA_QUESTION_PUBLISHED, (msg) => {
      const q = msg.payload?.question;
      if (!q) return;
      const idx = questions.findIndex((item) => item.id === q.id);
      const normalized = normalizeQuestion(q);
      if (idx >= 0) questions[idx] = normalized;
      else questions.unshift(normalized);
      viewMode = 'ready';
      renderQuestions();
    });
    wsClient.on(WS_EVENTS.QA_VOTE_UPDATED, (msg) => {
      const { questionId, upvoteCount } = msg.payload || {};
      const target = questions.find((q) => q.id === questionId);
      if (target) {
        target.upvotes = Number(upvoteCount ?? target.upvotes);
        renderQuestions();
      }
    });
    wsClient.on(WS_EVENTS.QA_QUESTION_UPDATED, (msg) => {
      const q = msg.payload?.question;
      if (!q) return;
      const idx = questions.findIndex((item) => item.id === q.id);
      if (idx >= 0) {
        questions[idx] = normalizeQuestion(q);
        renderQuestions();
      }
    });
    wsClient.on(WS_EVENTS.QA_QUESTION_DELETED, (msg) => {
      const id = msg.payload?.questionId;
      questions = questions.filter((q) => q.id !== id);
      viewMode = questions.length === 0 ? 'empty' : 'ready';
      renderQuestions();
    });
    wsClient.on(WS_EVENTS.SESSION_NOTIFICATION, (msg) => {
      if (msg.payload?.openEndedPrompt !== undefined) {
        session.openEndedPrompt = msg.payload.openEndedPrompt;
        renderQuestions();
      }
      if (msg.payload?.message) showToast(msg.payload.message, msg.payload.level || 'info');
    });
    wsClient.on(WS_EVENTS.SESSION_ENDED, () => {
      showToast('This session has been ended by the Host.', 'info');
      const input = document.getElementById('student-qa-input');
      const submitBtn = document.querySelector('#student-qa-form button[type="submit"]');
      if (input) input.disabled = true;
      if (submitBtn) submitBtn.disabled = true;
    });
    activeWsClient = wsClient;
    wsClient.connect();

    const listRes = await listParticipantQuestions(session.code);
    if (Array.isArray(listRes?.questions)) {
      questions = listRes.questions.map(normalizeQuestion);
      viewMode = questions.length === 0 ? 'empty' : 'ready';
      renderQuestions();
    }
  } catch (err) {
    if (err.code === 'PARTICIPANT_TOKEN_INVALID' || err.code === 'PARTICIPANT_AUTH_REQUIRED') {
      removeParticipantSession(sessionCode);
      window.location.href = routeUrl('studentJoin', { code: sessionCode });
    }
  }
}

function renderQuestions() {
  const listEl = document.getElementById('student-qa-list');
  const totalEl = document.getElementById('student-qa-total');
  const bannerEl = document.getElementById('qa-status-banner');
  if (!listEl || !totalEl || !bannerEl) return;

  updateHeader();

  if (session?.openEndedPrompt) {
    bannerEl.innerHTML = renderAlert({
      variant: 'info',
      title: 'Host Open-Ended Question',
      message: session.openEndedPrompt,
    });
    bannerEl.classList.remove('is-hidden');
  } else if (viewMode === 'moderated') {
    bannerEl.innerHTML = renderAlert({
      variant: 'info',
      title: 'Moderation Enabled (Preview)',
      message: 'Submitted questions are queued for Host review before appearing on the public Q&A board.',
    });
    bannerEl.classList.remove('is-hidden');
  } else {
    bannerEl.classList.add('is-hidden');
  }

  if (viewMode === 'empty') {
    totalEl.textContent = '0 Questions';
    listEl.innerHTML = renderEmptyState({
      icon: 'forum',
      title: 'No questions submitted yet',
      description: 'Ask the first question above so your Host and peers can see and upvote it.',
    });
    return;
  }

  totalEl.textContent = `${questions.length} Question${questions.length === 1 ? '' : 's'}`;

  const sorted = [...questions].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return Number(b.isPinned) - Number(a.isPinned);
    if (sortMode === 'newest') return b.createdAtMs - a.createdAtMs;
    return b.upvotes - a.upvotes;
  });

  listEl.innerHTML = sorted.map((q) => renderQaCard(q, { mode: 'participant' })).join('');

  listEl.querySelectorAll('[data-qa-upvote]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('[data-qa-id]');
      const id = card?.getAttribute('data-qa-id');
      const target = questions.find((q) => q.id === id);
      if (!target) return;

      if (activeWsClient) {
        if (votedIds.has(id)) {
          showToast('You have already upvoted this question', 'info');
          return;
        }
        votedIds.add(id);
        target.hasVoted = true;
        activeWsClient
          .sendCommand(WS_EVENTS.QA_VOTE, { questionId: id })
          .catch((err) => {
            votedIds.delete(id);
            target.hasVoted = false;
            renderQuestions();
            showToast(err?.message || 'Unable to upvote question', 'warning');
          });
        renderQuestions();
        return;
      }

      target.hasVoted = !target.hasVoted;
      target.upvotes += target.hasVoted ? 1 : -1;
      renderQuestions();
    });
  });
}

function initStudentQa() {
  const input = document.getElementById('student-qa-input');
  const counter = document.getElementById('qa-char-counter');
  const form = document.getElementById('student-qa-form');
  const anonCheck = document.getElementById('student-qa-anon');

  input?.addEventListener('input', () => {
    if (counter) counter.textContent = `${input.value.length} / 280`;
  });

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = (input?.value || '').trim();
    if (!text) {
      input?.classList.add('is-invalid');
      showToast('Enter a question before sending', 'warning');
      input?.focus();
      return;
    }
    input?.classList.remove('is-invalid');

    if (sessionCode) {
      const stored = getParticipantSession(sessionCode);
      const submitBtn = form.querySelector('button[type="submit"]');
      const payload = {
        questionText: text,
        isAnonymous: anonCheck?.checked ?? true,
      };
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending...';
      }
      const sendPromise =
        activeWsClient && activeWsClient.ws?.readyState === WebSocket.OPEN
          ? activeWsClient.sendCommand(WS_EVENTS.QA_SUBMIT_QUESTION, payload)
          : submitParticipantQuestion(sessionCode, stored?.participantToken || '', payload);

      sendPromise
        .then((res) => {
          input.value = '';
          if (counter) counter.textContent = '0 / 280';
          const q = res?.payload?.question || res?.question;
          if (q && q.status !== 'pending' && !questions.some((item) => item.id === q.id)) {
            questions.unshift(normalizeQuestion(q));
            viewMode = 'ready';
            renderQuestions();
          }
          if (q?.status === 'pending') {
            showToast('Question submitted for Host moderation', 'info');
          } else {
            showToast('Question posted to Q&A board', 'success');
          }
        })
        .catch((err) => {
          showToast(err?.message || 'Unable to submit question', 'warning');
        })
        .finally(() => {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Send Question';
          }
        });
      return;
    }

    if (viewMode === 'moderated') {
      input.value = '';
      if (counter) counter.textContent = '0 / 280';
      showToast('Question sent to Host moderation queue (UI preview)', 'info');
      return;
    }

    const useAnon = anonCheck?.checked ?? true;
    questions.unshift({
      id: `qa-${Date.now()}`,
      authorLabel: useAnon ? 'Anonymous' : previewState.participantName || 'Participant',
      isAnonymous: useAnon,
      timeAgo: 'Just now',
      createdAtMs: Date.now(),
      questionText: text,
      upvotes: 1,
      hasVoted: true,
      isPinned: false,
      status: 'published',
      answerText: '',
    });

    input.value = '';
    if (counter) counter.textContent = '0 / 280';
    viewMode = 'ready';
    renderQuestions();
    showToast('Question added to live board preview', 'success');
  });

  document.querySelectorAll('[data-qa-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sortMode = btn.getAttribute('data-qa-sort') || 'popular';
      document.querySelectorAll('[data-qa-sort]').forEach((other) => {
        const active = other === btn;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-selected', String(active));
      });
      renderQuestions();
    });
  });

  document.querySelectorAll('[data-qa-preview]').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewMode = btn.getAttribute('data-qa-preview') || 'ready';
      renderQuestions();
    });
  });

  renderQuestions();
  verifyJoinedParticipant();
}

initStudentQa();
