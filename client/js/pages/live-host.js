import { escapeHtml } from '../utils/dom.js';
import { getQueryParam, routeUrl } from '../utils/routes.js';
import { getHostTokenForSession } from '../utils/host-store.js';
import { getHostSession, updateSessionSettings } from '../api/sessions.api.js';
import { closePoll, listPolls, publishPoll, revealPoll } from '../api/polls.api.js';
import { listHostQuestions, moderateQuestion } from '../api/qa.api.js';
import { RelaySocketClient, WS_EVENTS } from '../realtime/ws-client.js';
import { initDropdowns, openModal, renderAlert, renderEmptyState, showToast } from '../components/feedback.js';
import { renderPollResultBars } from '../components/poll-widgets.js';
import { renderQaCard } from '../components/qa-widgets.js';
import { openQrModal, renderQrIconSvg } from '../components/qr-modal.js';

const sessionIdParam = getQueryParam('id', '');
let polls = [];
let questions = [];
let activePollIdx = 0;
let revealCorrect = false;
let qaTab = 'published';
let previewState = 'connected';

let session = { id: sessionIdParam, code: '—', title: 'No Live Session Selected', status: 'draft', participantCount: 0 };
let hasRealSession = false;
let wsClient = null;
let liveOnlineCount = null;
let isEndingSession = false;

function syncEndedSessionUi() {
  const endBtn = document.getElementById('live-end-session-btn');
  if (!endBtn) return;
  const ended = session?.status === 'completed';
  endBtn.disabled = ended;
  const label = endBtn.querySelector('span:last-child');
  if (label) label.textContent = ended ? 'Session Ended' : 'End Session';
}

function normalizeHostQuestion(q) {
  return {
    id: q.id,
    authorLabel: q.isAnonymous ? 'Anonymous' : q.authorLabel || 'Participant',
    isAnonymous: Boolean(q.isAnonymous),
    timeAgo: q.createdAt ? new Date(q.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Just now',
    createdAtMs: q.createdAt ? new Date(q.createdAt).getTime() : Date.now(),
    questionText: q.questionText,
    upvotes: Number(q.upvoteCount ?? q.upvotes ?? 0),
    isPinned: Boolean(q.isPinned),
    status: q.status,
    answerText: q.answerText || '',
  };
}

function renderConnectionState() {
  const indicator = document.getElementById('live-connection-indicator');
  const banner = document.getElementById('live-host-banner');
  if (!indicator || !banner) return;

  if (previewState === 'reconnecting') {
    indicator.className = 'type-label-md';
    indicator.style.color = 'var(--color-on-yellow-container)';
    indicator.innerHTML = `<span class="material-symbols-outlined icon-16" aria-hidden="true">sync</span><span>Reconnecting to WebSocket server...</span>`;
    banner.innerHTML = renderAlert({
      variant: 'warning',
      title: 'Connection interrupted',
      message: 'Attempting exponential backoff reconnect. Session state will resync automatically.',
    });
    banner.classList.remove('is-hidden');
  } else if (previewState === 'offline') {
    indicator.className = 'type-label-md text-error';
    indicator.innerHTML = `<span class="material-symbols-outlined icon-16" aria-hidden="true">wifi_off</span><span>Disconnected from WebSocket server</span>`;
    banner.innerHTML = renderAlert({
      variant: 'error',
      title: 'WebSocket Disconnected',
      message: 'Check your network or server status.',
    });
    banner.classList.remove('is-hidden');
  } else {
    indicator.className = 'type-label-md text-mint';
    indicator.style.color = '';
    const wsLabel = hasRealSession
      ? wsClient?.status === 'connected'
        ? 'WebSocket Active • Real-time sync'
        : 'Connecting to WebSocket...'
      : 'UI Preview • Open a published Session to connect live WebSocket';
    indicator.innerHTML = `<span class="material-symbols-outlined icon-16" aria-hidden="true">wifi</span><span>${wsLabel}</span>`;
    banner.classList.add('is-hidden');
  }
}

function renderHeaderMeta() {
  const titleEl = document.getElementById('live-session-title');
  const codeEl = document.getElementById('live-session-code');
  const countEl = document.getElementById('live-online-count');
  const qrThumb = document.getElementById('live-qr-thumb');

  if (titleEl) titleEl.textContent = session.title;
  if (codeEl) codeEl.textContent = session.code;
  const countVal = liveOnlineCount !== null ? liveOnlineCount : session.participantCount ?? session.participantsCount ?? 0;
  if (countEl) countEl.textContent = String(countVal);
  if (qrThumb) qrThumb.innerHTML = renderQrIconSvg(36);
}

function renderActivePoll() {
  const panel = document.getElementById('live-poll-panel');
  if (!panel) return;

  if (previewState === 'empty' || polls.length === 0) {
    panel.innerHTML = renderEmptyState({
      icon: 'poll',
      title: 'No Polls queued in this Session',
      description: 'Create an MCQ Poll in the Session Builder to publish it to connected Participants.',
      actionLabel: 'Open Poll Builder',
      actionHref: routeUrl('hostBuilder', hasRealSession ? { id: session.id } : { session: session.code }),
    });
    return;
  }

  const poll = polls[activePollIdx];
  const isLive = poll.status === 'published';
  const totalParticipants = liveOnlineCount !== null ? liveOnlineCount : (poll.totalParticipants ?? session.participantCount ?? 0);
  const pct = totalParticipants > 0 ? ((poll.totalResponses / totalParticipants) * 100).toFixed(1) : '0.0';

  panel.innerHTML = `
    <article class="card card-pad-lg" style="display:flex;flex-direction:column;gap:24px;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge badge-primary">Poll ${activePollIdx + 1} of ${polls.length}</span>
          <span class="badge ${isLive ? 'badge-live' : poll.status === 'closed' ? 'badge-error' : 'badge-secondary'}">
            ${isLive ? 'Accepting Responses' : poll.status === 'closed' ? 'Poll Closed' : 'Draft Ready'}
          </span>
        </div>
        <span class="type-mono-md tabular-nums">${poll.totalResponses} / ${totalParticipants} responses (${pct}%)</span>
      </div>

      <h2 class="type-headline-sm">${escapeHtml(poll.questionText)}</h2>

      ${renderPollResultBars(poll, { boxed: true, revealCorrect, showVotes: true })}

      <div class="live-poll-footer">
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <button type="button" id="host-publish-poll-btn" class="btn btn-primary btn-sm" ${poll.status === 'closed' ? 'disabled' : ''}>
            <span class="material-symbols-outlined icon-18" aria-hidden="true">play_arrow</span>
            <span>Publish Poll</span>
          </button>
          <button type="button" id="host-close-poll-btn" class="btn btn-secondary btn-sm" ${poll.status !== 'published' ? 'disabled' : ''}>
            <span class="material-symbols-outlined icon-18" aria-hidden="true">pause</span>
            <span>Close Poll</span>
          </button>
          <button type="button" id="host-reveal-btn" class="btn btn-warning btn-sm">
            <span class="material-symbols-outlined icon-18" aria-hidden="true">${revealCorrect ? 'visibility_off' : 'visibility'}</span>
            <span>${revealCorrect ? 'Hide Correct Answer' : 'Reveal Correct Answer'}</span>
          </button>
        </div>

        <button type="button" id="host-next-poll-btn" class="btn btn-secondary btn-sm" style="color:var(--color-primary);">
          <span>Next Question</span>
          <span class="material-symbols-outlined icon-18" aria-hidden="true">arrow_forward</span>
        </button>
      </div>
    </article>
  `;

  panel.querySelector('#host-publish-poll-btn')?.addEventListener('click', async () => {
    if (!hasRealSession) {
      poll.status = 'published';
      renderActivePoll();
      showToast(`Poll ${activePollIdx + 1} marked live (UI preview)`, 'success');
      return;
    }
    const token = getHostTokenForSession(session.id);
    try {
      const res = await publishPoll(session.id, poll.id, token);
      polls[activePollIdx] = res.poll;
      renderActivePoll();
      showToast(`Poll ${activePollIdx + 1} published to Participants`, 'success');
    } catch (err) {
      showToast(err.message || 'Failed to publish Poll', 'error');
    }
  });

  panel.querySelector('#host-close-poll-btn')?.addEventListener('click', async () => {
    if (!hasRealSession) {
      poll.status = 'closed';
      renderActivePoll();
      showToast(`Poll ${activePollIdx + 1} closed (UI preview)`, 'info');
      return;
    }
    const token = getHostTokenForSession(session.id);
    try {
      const res = await closePoll(session.id, poll.id, token);
      polls[activePollIdx] = res.poll;
      renderActivePoll();
      showToast(`Poll ${activePollIdx + 1} closed`, 'info');
    } catch (err) {
      showToast(err.message || 'Failed to close Poll', 'error');
    }
  });

  panel.querySelector('#host-reveal-btn')?.addEventListener('click', async () => {
    if (!poll.correctAnswerEnabled || !poll.correctOptionId) {
      showToast('No correct answer configured for this Poll. Set one in Poll Builder.', 'info');
      return;
    }
    if (!hasRealSession) {
      revealCorrect = !revealCorrect;
      renderActivePoll();
      return;
    }
    if (!revealCorrect) {
      const token = getHostTokenForSession(session.id);
      try {
        await revealPoll(session.id, poll.id, token);
        revealCorrect = true;
        renderActivePoll();
        showToast('Correct answer revealed to Participants', 'success');
      } catch (err) {
        showToast(err.message || 'Unable to reveal correct answer', 'error');
      }
    } else {
      revealCorrect = false;
      renderActivePoll();
    }
  });

  panel.querySelector('#host-next-poll-btn')?.addEventListener('click', () => {
    if (polls.length <= 1) {
      showToast('Only 1 Poll in this Session. Add more in Poll Builder.', 'info');
      return;
    }
    activePollIdx = (activePollIdx + 1) % polls.length;
    revealCorrect = false;
    renderActivePoll();
    showToast(`Switched to Poll ${activePollIdx + 1} of ${polls.length}`, 'info');
  });
}

function renderQaFeed() {
  const feedEl = document.getElementById('live-qa-feed');
  const countBadge = document.getElementById('live-qa-count-badge');
  const pendingCountEl = document.getElementById('live-qa-pending-count');
  if (!feedEl) return;

  const publishedItems = questions
    .filter((q) => q.status === 'published' || q.status === 'answered')
    .sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.upvotes - a.upvotes);
  const pendingItems = questions.filter((q) => q.status === 'pending');

  if (countBadge) countBadge.textContent = String(publishedItems.length);
  if (pendingCountEl) pendingCountEl.textContent = String(pendingItems.length);

  if (previewState === 'empty') {
    feedEl.innerHTML = `<div style="padding:24px;">${renderEmptyState({
      icon: 'forum',
      title: 'No questions submitted yet',
      description: 'Participants can ask questions once Q&A is open in the live Session.',
    })}</div>`;
    return;
  }

  const visible = qaTab === 'pending' ? pendingItems : publishedItems;
  if (!visible.length) {
    feedEl.innerHTML = `<div style="padding:24px;">${renderEmptyState({
      icon: qaTab === 'pending' ? 'verified' : 'forum',
      title: qaTab === 'pending' ? 'Moderation queue is clear' : 'No published questions yet',
      description: qaTab === 'pending' ? 'All incoming questions have been reviewed.' : 'Questions from Participants will appear here.',
    })}</div>`;
    return;
  }

  feedEl.innerHTML = visible.map((q) => renderQaCard(q, { mode: 'host' })).join('');

  feedEl.querySelectorAll('[data-qa-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const card = btn.closest('[data-qa-id]');
      const qaId = card?.getAttribute('data-qa-id');
      const item = questions.find((q) => q.id === qaId);
      if (!item) return;

      const action = btn.getAttribute('data-qa-action');
      if (action === 'add-answer') {
        openAnswerModal(item);
        return;
      }

      if (hasRealSession) {
        const token = getHostTokenForSession(session.id);
        let payload = null;
        if (action === 'approve') payload = { status: 'published' };
        else if (action === 'mark-answered') payload = { status: 'answered' };
        else if (action === 'toggle-pin') payload = { isPinned: !item.isPinned };
        else if (action === 'delete') payload = { status: 'deleted' };
        if (!payload || !token) return;

        try {
          const res = await moderateQuestion(session.id, qaId, token, payload);
          if (action === 'delete') {
            questions = questions.filter((q) => q.id !== qaId);
            showToast('Question removed', 'info');
          } else if (res?.question) {
            const idx = questions.findIndex((q) => q.id === qaId);
            if (idx >= 0) questions[idx] = normalizeHostQuestion(res.question);
          }
          renderQaFeed();
        } catch (err) {
          showToast(err.message || 'Unable to update question', 'error');
        }
        return;
      }

      if (action === 'approve') {
        item.status = 'published';
        showToast('Question approved for live board (UI preview)', 'success');
        renderQaFeed();
      } else if (action === 'mark-answered') {
        item.status = 'answered';
        showToast('Question marked answered (UI preview)', 'success');
        renderQaFeed();
      } else if (action === 'toggle-pin') {
        item.isPinned = !item.isPinned;
        renderQaFeed();
      } else if (action === 'delete') {
        questions = questions.filter((q) => q.id !== qaId);
        showToast('Question removed (UI preview)', 'info');
        renderQaFeed();
      }
    });
  });
}

function openAnswerModal(question) {
  openModal({
    title: 'Publish Host Answer',
    bodyHtml: `
      <p class="type-body-md text-muted">${escapeHtml(question.questionText)}</p>
      <label class="field">
        <span class="field-label">Written Answer</span>
        <textarea id="host-answer-textarea" rows="3" class="textarea" placeholder="Type an answer to display under this question...">${escapeHtml(question.answerText)}</textarea>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="button" class="btn btn-primary" id="save-host-answer-btn">Save Answer</button>
    `,
    onMount: (modalEl, close) => {
      modalEl.querySelector('#save-host-answer-btn')?.addEventListener('click', async () => {
        const text = (modalEl.querySelector('#host-answer-textarea')?.value || '').trim();
        if (hasRealSession) {
          const token = getHostTokenForSession(session.id);
          try {
            const res = await moderateQuestion(session.id, question.id, token, {
              answerText: text,
              status: text ? 'answered' : question.status,
            });
            if (res?.question) {
              const idx = questions.findIndex((q) => q.id === question.id);
              if (idx >= 0) questions[idx] = normalizeHostQuestion(res.question);
            }
            close();
            renderQaFeed();
            showToast('Host answer updated', 'success');
          } catch (err) {
            showToast(err.message || 'Unable to save answer', 'error');
          }
          return;
        }
        question.answerText = text;
        if (text) question.status = 'answered';
        close();
        renderQaFeed();
        showToast('Host answer updated (UI preview)', 'success');
      });
    },
  });
}

async function hydrateRealSession() {
  if (!sessionIdParam) return;
  const token = getHostTokenForSession(sessionIdParam);
  if (!token) {
    showToast('Host credential missing for this Session ID', 'error');
    return;
  }

  try {
    const [sessionRes, pollsRes, qaRes] = await Promise.all([
      getHostSession(sessionIdParam, token),
      listPolls(sessionIdParam, token),
      listHostQuestions(sessionIdParam, token),
    ]);
    session = sessionRes.session;
    polls = pollsRes.polls || [];
    questions = (qaRes?.questions || []).map(normalizeHostQuestion);
    const pubIdx = polls.findIndex((p) => p.status === 'published');
    activePollIdx = pubIdx >= 0 ? pubIdx : 0;
    hasRealSession = true;
    renderHeaderMeta();
    renderConnectionState();
    renderActivePoll();
    renderQaFeed();
    syncEndedSessionUi();

    wsClient = new RelaySocketClient({
      sessionId: session.id,
      token,
      onStatusChange: (status) => {
        if (status === 'connected') previewState = 'connected';
        else if (status === 'reconnecting') previewState = 'reconnecting';
        else if (status === 'error' || status === 'disconnected') previewState = 'offline';
        renderConnectionState();
      },
    });
    wsClient.on(WS_EVENTS.JOIN_SUCCESS, (msg) => {
      liveOnlineCount = msg.payload?.onlineCount ?? 0;
      renderHeaderMeta();
      renderActivePoll();
    });
    wsClient.on(WS_EVENTS.SESSION_STATE, (msg) => {
      liveOnlineCount = msg.payload?.onlineCount ?? liveOnlineCount;
      if (Array.isArray(msg.payload?.qaQuestions)) {
        questions = msg.payload.qaQuestions.map(normalizeHostQuestion);
        renderQaFeed();
      }
      renderHeaderMeta();
    });
    wsClient.on(WS_EVENTS.QA_QUESTION_PENDING, (msg) => {
      const q = msg.payload?.question;
      if (!q) return;
      questions.unshift(normalizeHostQuestion(q));
      renderQaFeed();
      showToast('New question awaiting moderation', 'info');
    });
    wsClient.on(WS_EVENTS.QA_QUESTION_PUBLISHED, (msg) => {
      const q = msg.payload?.question;
      if (!q) return;
      const idx = questions.findIndex((item) => item.id === q.id);
      const normalized = normalizeHostQuestion(q);
      if (idx >= 0) questions[idx] = normalized;
      else questions.unshift(normalized);
      renderQaFeed();
    });
    wsClient.on(WS_EVENTS.QA_VOTE_UPDATED, (msg) => {
      const { questionId, upvoteCount } = msg.payload || {};
      const target = questions.find((q) => q.id === questionId);
      if (target) {
        target.upvotes = Number(upvoteCount ?? target.upvotes);
        renderQaFeed();
      }
    });
    wsClient.on(WS_EVENTS.QA_QUESTION_UPDATED, (msg) => {
      const q = msg.payload?.question;
      if (!q) return;
      const idx = questions.findIndex((item) => item.id === q.id);
      if (idx >= 0) {
        questions[idx] = normalizeHostQuestion(q);
        renderQaFeed();
      }
    });
    wsClient.on(WS_EVENTS.QA_QUESTION_DELETED, (msg) => {
      const id = msg.payload?.questionId;
      questions = questions.filter((q) => q.id !== id);
      renderQaFeed();
    });
    wsClient.on(WS_EVENTS.PARTICIPANT_COUNT_UPDATED, (msg) => {
      liveOnlineCount = msg.payload?.onlineCount ?? 0;
      renderHeaderMeta();
      renderActivePoll();
    });
    wsClient.on(WS_EVENTS.POLL_RESULTS_UPDATED, (msg) => {
      const target = polls.find((p) => p.id === msg.payload?.pollId);
      if (target) {
        target.totalResponses = msg.payload.responseCount;
        target.results = msg.payload.results;
        renderActivePoll();
      }
    });
    wsClient.on(WS_EVENTS.POLL_CLOSED, (msg) => {
      const target = polls.find((p) => p.id === msg.payload?.pollId);
      if (target) {
        target.status = 'closed';
        if (msg.payload.results) target.results = msg.payload.results;
        if (msg.payload.totalResponses !== undefined) target.totalResponses = msg.payload.totalResponses;
        renderActivePoll();
      }
    });
    wsClient.connect();
  } catch (err) {
    showToast(err.message || 'Unable to load Session details', 'error');
  }
}

function initLiveHost() {
  document.getElementById('live-end-session-btn')?.addEventListener('click', () => {
    openModal({
      title: 'End Live Session?',
      bodyHtml: `
        <p class="type-body-md text-muted">Ending <strong>${escapeHtml(session.title)}</strong> closes live Polls and Q&amp;A and opens Session Results &amp; Analytics.</p>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-modal-close>Keep Live</button>
        <button type="button" class="btn btn-danger" id="confirm-end-session-btn">End &amp; View Results</button>
      `,
      onMount: (modalEl) => {
        const confirmBtn = modalEl.querySelector('#confirm-end-session-btn');
        confirmBtn?.addEventListener('click', async () => {
          if (isEndingSession) return;
          isEndingSession = true;
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Ending...';
          if (hasRealSession) {
            const token = getHostTokenForSession(session.id);
            try {
              await updateSessionSettings(session.id, token, { status: 'completed' });
              session.status = 'completed';
              syncEndedSessionUi();
            } catch (err) {
              isEndingSession = false;
              confirmBtn.disabled = false;
              confirmBtn.textContent = 'End & View Results';
              showToast(err.message || 'Unable to end Session', 'error');
              return;
            }
          }
          window.location.href = routeUrl(
            'hostResults',
            hasRealSession ? { id: session.id } : { session: session.code }
          );
        });
      },
    });
  });

  document.querySelectorAll('[data-qa-filter]').forEach((tab) => {
    tab.addEventListener('click', () => {
      qaTab = tab.getAttribute('data-qa-filter') || 'published';
      document.querySelectorAll('[data-qa-filter]').forEach((other) => {
        const active = other === tab;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-selected', String(active));
      });
      renderQaFeed();
    });
  });

  initDropdowns();
  renderHeaderMeta();

  document.getElementById('live-qr-trigger')?.addEventListener('click', () => {
    const hostToken = hasRealSession ? getHostTokenForSession(session.id) : '';
    openQrModal({
      sessionId: hasRealSession ? session.id : '',
      hostToken,
      sessionCode: session.code,
      sessionTitle: session.title,
    });
  });

  document.querySelectorAll('[data-conn-preview]').forEach((item) => {
    item.addEventListener('click', () => {
      previewState = item.getAttribute('data-conn-preview') || 'connected';
      document.querySelectorAll('[data-conn-preview]').forEach((other) => {
        other.classList.toggle('is-selected', other === item);
      });
      renderConnectionState();
      renderActivePoll();
      renderQaFeed();
    });
  });

  renderConnectionState();
  renderActivePoll();
  renderQaFeed();
  hydrateRealSession();
}

initLiveHost();
