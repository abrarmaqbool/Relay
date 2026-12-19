import { MOCK_POLLS } from '../mock/mock-data.js';
import { escapeHtml } from '../utils/dom.js';
import { getQueryParam, routeUrl } from '../utils/routes.js';
import { getHostTokenForSession, saveHostSession } from '../utils/host-store.js';
import { createSession, getHostSession, updateSessionSettings } from '../api/sessions.api.js';
import { createPoll, listPolls, updatePoll } from '../api/polls.api.js';
import { mountHostShell } from '../components/host-shell.js';
import { renderAlert, showToast } from '../components/feedback.js';
import { openQrModal } from '../components/qr-modal.js';

let draftPolls = [
  {
    id: '',
    persisted: false,
    questionText: '',
    status: 'draft',
    responseTimerSeconds: 60,
    correctAnswerEnabled: false,
    correctOptionId: '',
    anonymousResponses: true,
    options: [
      { id: 'tmp-a', letter: 'A', optionText: '' },
      { id: 'tmp-b', letter: 'B', optionText: '' },
      { id: 'tmp-c', letter: 'C', optionText: '' },
      { id: 'tmp-d', letter: 'D', optionText: '' },
    ],
  },
];
let activePollIndex = 0;
let editingSessionId = getQueryParam('id', '');
let activeSessionCode = '';
let isSubmitting = false;

function getActivePoll() {
  return draftPolls[activePollIndex];
}

function setFieldError(inputEl, errorEl, message) {
  if (!inputEl || !errorEl) return;
  if (message) {
    inputEl.classList.add('is-invalid');
    errorEl.textContent = message;
    errorEl.classList.remove('is-hidden');
  } else {
    inputEl.classList.remove('is-invalid');
    errorEl.textContent = '';
    errorEl.classList.add('is-hidden');
  }
}

function clearAllErrors() {
  document.getElementById('builder-validation-alert')?.classList.add('is-hidden');
  setFieldError(
    document.getElementById('session-title-input'),
    document.getElementById('session-title-error'),
    ''
  );
  setFieldError(
    document.getElementById('session-desc-input'),
    document.getElementById('session-desc-error'),
    ''
  );
}

function setSubmittingState(submitting) {
  isSubmitting = submitting;
  const draftBtn = document.getElementById('builder-save-draft-btn');
  const pubBtn = document.getElementById('builder-publish-session-btn');
  if (draftBtn) draftBtn.disabled = submitting;
  if (pubBtn) pubBtn.disabled = submitting;
}

function renderPollQueue() {
  const strip = document.getElementById('poll-queue-strip');
  const counter = document.getElementById('builder-question-counter');
  if (!strip) return;

  if (counter) {
    counter.textContent = `Poll ${activePollIndex + 1} of ${draftPolls.length}`;
  }

  strip.innerHTML = `
    ${draftPolls
      .map(
        (_poll, idx) => `
      <button type="button" class="poll-queue-pill ${idx === activePollIndex ? 'is-active' : ''}" data-select-poll="${idx}">
        Poll ${idx + 1}
      </button>`
      )
      .join('')}
    <button type="button" id="builder-add-poll-btn" class="poll-queue-pill" style="color:var(--color-primary);">
      + Add Poll
    </button>
  `;

  strip.querySelectorAll('[data-select-poll]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncCurrentPollFields();
      activePollIndex = Number(btn.getAttribute('data-select-poll'));
      renderActivePoll();
    });
  });

  strip.querySelector('#builder-add-poll-btn')?.addEventListener('click', () => {
    if (draftPolls.length >= 8) {
      showToast('Preview queue supports up to 8 Polls', 'warning');
      return;
    }
    syncCurrentPollFields();
    const num = draftPolls.length + 1;
    draftPolls.push({
      id: '',
      persisted: false,
      questionText: '',
      status: 'draft',
      responseTimerSeconds: 60,
      correctAnswerEnabled: false,
      correctOptionId: '',
      anonymousResponses: true,
      options: [
        { id: `tmp-${num}a`, letter: 'A', optionText: '' },
        { id: `tmp-${num}b`, letter: 'B', optionText: '' },
      ],
    });
    activePollIndex = draftPolls.length - 1;
    renderActivePoll();
  });
}

function syncCurrentPollFields() {
  const poll = getActivePoll();
  if (!poll) return;
  const qInput = document.getElementById('poll-question-input');
  const timerSel = document.getElementById('poll-timer-select');
  const anonCheck = document.getElementById('poll-anon-responses');
  const correctToggle = document.getElementById('toggle-correct-answer');

  if (qInput) poll.questionText = qInput.value;
  if (timerSel) poll.responseTimerSeconds = Number(timerSel.value);
  if (anonCheck) poll.anonymousResponses = anonCheck.checked;
  if (correctToggle) poll.correctAnswerEnabled = correctToggle.checked;

  document.querySelectorAll('[data-option-text-idx]').forEach((input) => {
    const idx = Number(input.getAttribute('data-option-text-idx'));
    if (poll.options[idx]) poll.options[idx].optionText = input.value;
  });
}

function renderOptionsList() {
  const poll = getActivePoll();
  const listEl = document.getElementById('builder-options-list');
  const addBtn = document.getElementById('builder-add-option-btn');
  if (!listEl || !poll) return;

  listEl.innerHTML = poll.options
    .map((opt, idx) => {
      const isCorrect = poll.correctAnswerEnabled && poll.correctOptionId === opt.id;
      const canRemove = poll.options.length > 2;
      return `
        <div class="builder-option-row ${isCorrect ? 'is-correct-choice' : ''}">
          <input
            type="radio"
            name="correct_opt"
            class="radio"
            aria-label="Mark option ${escapeHtml(opt.letter)} as correct"
            data-correct-radio="${escapeHtml(opt.id)}"
            ${isCorrect ? 'checked' : ''}
            ${poll.correctAnswerEnabled ? '' : 'disabled'}
          >
          <span class="option-letter">${escapeHtml(opt.letter)}</span>
          <input
            type="text"
            class="input"
            data-option-text-idx="${idx}"
            value="${escapeHtml(opt.optionText ?? opt.text ?? '')}"
            placeholder="Enter option ${escapeHtml(opt.letter)}"
          >
          <button
            type="button"
            class="btn-icon btn-icon--danger"
            data-remove-opt="${idx}"
            aria-label="Remove option ${escapeHtml(opt.letter)}"
            ${canRemove ? '' : 'disabled'}
          >
            <span class="material-symbols-outlined icon-16" aria-hidden="true">close</span>
          </button>
        </div>
      `;
    })
    .join('');

  if (addBtn) {
    addBtn.disabled = poll.options.length >= 6;
  }

  listEl.querySelectorAll('[data-correct-radio]').forEach((radio) => {
    radio.addEventListener('change', () => {
      poll.correctOptionId = radio.getAttribute('data-correct-radio') || '';
      renderOptionsList();
    });
  });

  listEl.querySelectorAll('[data-remove-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (poll.options.length <= 2) return;
      syncCurrentPollFields();
      const idx = Number(btn.getAttribute('data-remove-opt'));
      const removed = poll.options.splice(idx, 1)[0];
      if (removed && poll.correctOptionId === removed.id) {
        poll.correctOptionId = poll.options[0]?.id || '';
      }
      poll.options.forEach((opt, i) => {
        opt.letter = String.fromCharCode(65 + i);
      });
      renderOptionsList();
    });
  });
}

function renderActivePoll() {
  const poll = getActivePoll();
  if (!poll) return;

  renderPollQueue();

  const qInput = document.getElementById('poll-question-input');
  const timerSel = document.getElementById('poll-timer-select');
  const anonCheck = document.getElementById('poll-anon-responses');
  const correctToggle = document.getElementById('toggle-correct-answer');

  if (qInput) qInput.value = poll.questionText || '';
  if (timerSel) timerSel.value = String(poll.responseTimerSeconds ?? poll.timerSeconds ?? 60);
  if (anonCheck) anonCheck.checked = Boolean(poll.anonymousResponses);
  if (correctToggle) correctToggle.checked = Boolean(poll.correctAnswerEnabled);

  const savePollBtn = document.getElementById('builder-save-poll-btn');
  if (savePollBtn) {
    savePollBtn.disabled = poll.status !== 'draft';
    savePollBtn.textContent = poll.persisted
      ? poll.status === 'draft'
        ? 'Update Poll'
        : `Poll (${poll.status})`
      : 'Save Poll';
  }

  renderOptionsList();
}

let activeBuilderMode = 'mcq';

function switchTab(mode) {
  activeBuilderMode = mode === 'open' ? 'open' : 'mcq';
  const mcqPanel = document.getElementById('panel-mcq');
  const openPanel = document.getElementById('panel-open');
  const tabMcq = document.getElementById('tab-mcq');
  const tabOpen = document.getElementById('tab-open');
  const saveBtn = document.getElementById('builder-save-poll-btn');

  const isMcq = activeBuilderMode !== 'open';
  mcqPanel?.classList.toggle('is-hidden', !isMcq);
  openPanel?.classList.toggle('is-hidden', isMcq);
  tabMcq?.classList.toggle('is-active', isMcq);
  tabOpen?.classList.toggle('is-active', !isMcq);
  tabMcq?.setAttribute('aria-selected', String(isMcq));
  tabOpen?.setAttribute('aria-selected', String(!isMcq));
  if (saveBtn) {
    saveBtn.textContent = isMcq ? 'Save Poll' : 'Save Open-Ended Prompt';
  }
}

function collectSessionPayload(targetStatus) {
  const titleEl = document.getElementById('session-title-input');
  const descEl = document.getElementById('session-desc-input');
  const modeEl = document.getElementById('session-mode-select');
  const anonEl = document.getElementById('setting-anon-join');
  const autoResEl = document.getElementById('setting-auto-results');

  return {
    title: (titleEl?.value || '').trim(),
    description: (descEl?.value || '').trim() || null,
    sessionMode: modeEl?.value || 'polls_and_qa',
    allowAnonymousJoining: Boolean(anonEl?.checked),
    showResultsAutomatically: Boolean(autoResEl?.checked),
    qaModerationRequired: document.getElementById('qa-moderation-select')?.value === 'moderated',
    openEndedPrompt: (document.getElementById('qa-prompt-input')?.value || '').trim(),
    status: targetStatus,
  };
}

async function submitSession(targetStatus) {
  if (isSubmitting) return;
  clearAllErrors();

  const payload = collectSessionPayload(targetStatus);
  const titleEl = document.getElementById('session-title-input');
  const titleErrEl = document.getElementById('session-title-error');
  const alertBox = document.getElementById('builder-validation-alert');

  if (payload.title.length < 3) {
    setFieldError(titleEl, titleErrEl, 'Session title must be at least 3 characters.');
    titleEl?.focus();
    return;
  }

  setSubmittingState(true);
  try {
    let savedSession;
    if (editingSessionId) {
      const token = getHostTokenForSession(editingSessionId);
      if (!token) {
        throw new Error('Host credential not found for this Session. Recover it from Host Dashboard.');
      }
      const res = await updateSessionSettings(editingSessionId, token, payload);
      savedSession = res.session;
    } else {
      const res = await createSession(payload);
      savedSession = res.session;
      editingSessionId = savedSession.id;
      saveHostSession({
        sessionId: savedSession.id,
        code: savedSession.code,
        title: savedSession.title,
        hostToken: res.hostToken,
      });
    }

    activeSessionCode = savedSession.code;
    const codePill = document.getElementById('builder-session-code-pill');
    if (codePill) {
      codePill.textContent = savedSession.code;
      codePill.classList.remove('is-hidden');
    }

    if (targetStatus === 'active') {
      showToast(`Session ${savedSession.code} published!`, 'success');
      window.setTimeout(() => {
        window.location.href = routeUrl('hostLive', { id: savedSession.id });
      }, 250);
    } else {
      showToast(`Draft saved (Code: ${savedSession.code})`, 'success');
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('id', savedSession.id);
      window.history.replaceState({}, '', nextUrl.toString());
    }
  } catch (err) {
    if (err.details?.fields) {
      if (err.details.fields.title) {
        setFieldError(titleEl, titleErrEl, err.details.fields.title);
      }
      if (err.details.fields.description) {
        setFieldError(
          document.getElementById('session-desc-input'),
          document.getElementById('session-desc-error'),
          err.details.fields.description
        );
      }
    }
    if (alertBox) {
      alertBox.innerHTML = renderAlert({
        variant: 'error',
        title: 'Unable to save Session',
        message: err.message || 'Check your inputs and server connection.',
      });
      alertBox.classList.remove('is-hidden');
    }
  } finally {
    setSubmittingState(false);
  }
}

async function saveCurrentPollToServer() {
  if (isSubmitting) return;
  clearAllErrors();
  syncCurrentPollFields();

  const alertBox = document.getElementById('builder-validation-alert');
  const savePollBtn = document.getElementById('builder-save-poll-btn');
  const poll = getActivePoll();

  // Ensure a Session exists first (auto-create draft if Host hasn't saved Session yet)
  if (activeBuilderMode === 'open') {
    const promptText = (document.getElementById('qa-prompt-input')?.value || '').trim();
    if (!promptText) {
      showToast('Enter an open-ended prompt first.', 'warning');
      return;
    }
    if (!editingSessionId) {
      await submitSession('draft');
      return;
    }
    const token = getHostTokenForSession(editingSessionId);
    if (savePollBtn) savePollBtn.disabled = true;
    const qaModerationRequired = document.getElementById('qa-moderation-select')?.value === 'moderated';
    try {
      await updateSessionSettings(editingSessionId, token, {
        openEndedPrompt: promptText,
        qaModerationRequired,
      });
      showToast('Open-ended prompt saved & published to Student Q&A', 'success');
    } catch (err) {
      showToast(err.message || 'Unable to save open-ended prompt', 'error');
    } finally {
      if (savePollBtn) savePollBtn.disabled = false;
    }
    return;
  }

  if (!editingSessionId) {
    const sessionPayload = collectSessionPayload('draft');
    if (sessionPayload.title.length < 3) {
      setFieldError(
        document.getElementById('session-title-input'),
        document.getElementById('session-title-error'),
        'Enter a Session Title (at least 3 characters) before saving a Poll.'
      );
      return;
    }
    const created = await createSession(sessionPayload);
    editingSessionId = created.session.id;
    activeSessionCode = created.session.code;
    saveHostSession({
      sessionId: created.session.id,
      code: created.session.code,
      title: created.session.title,
      hostToken: created.hostToken,
    });
    const codePill = document.getElementById('builder-session-code-pill');
    if (codePill) {
      codePill.textContent = created.session.code;
      codePill.classList.remove('is-hidden');
    }
  }

  const token = getHostTokenForSession(editingSessionId);
  if (!token) {
    showToast('Host credential missing for this Session', 'error');
    return;
  }

  const optionTexts = poll.options.map((o) => (o.optionText ?? o.text ?? '').trim());
  const correctIdx = poll.correctAnswerEnabled
    ? Math.max(0, poll.options.findIndex((o) => o.id === poll.correctOptionId))
    : null;

  const pollPayload = {
    questionText: (poll.questionText || '').trim(),
    options: optionTexts,
    correctAnswerEnabled: Boolean(poll.correctAnswerEnabled),
    ...(poll.correctAnswerEnabled ? { correctOptionIndex: correctIdx } : {}),
    responseTimerSeconds: Number(poll.responseTimerSeconds || 0),
    anonymousResponses: Boolean(poll.anonymousResponses),
  };

  if (savePollBtn) savePollBtn.disabled = true;
  try {
    const res = poll.persisted && poll.id
      ? await updatePoll(editingSessionId, poll.id, token, pollPayload)
      : await createPoll(editingSessionId, token, pollPayload);

    draftPolls[activePollIndex] = { ...res.poll, persisted: true };
    renderActivePoll();
    showToast(`Poll ${activePollIndex + 1} saved to Session`, 'success');
  } catch (err) {
    if (alertBox) {
      alertBox.innerHTML = renderAlert({
        variant: 'error',
        title: 'Unable to save Poll',
        message: err.message || 'Check your Poll question and options.',
      });
      alertBox.classList.remove('is-hidden');
    }
  } finally {
    if (savePollBtn) savePollBtn.disabled = false;
  }
}

async function hydrateExistingSession() {
  if (!editingSessionId) return;
  const token = getHostTokenForSession(editingSessionId);
  const alertBox = document.getElementById('builder-validation-alert');

  if (!token) {
    if (alertBox) {
      alertBox.innerHTML = renderAlert({
        variant: 'error',
        title: 'Host authorization required',
        message: 'No stored Host credential for this Session ID. Recover the Session from Host Dashboard.',
      });
      alertBox.classList.remove('is-hidden');
    }
    return;
  }

  try {
    const [{ session }, pollsRes] = await Promise.all([
      getHostSession(editingSessionId, token),
      listPolls(editingSessionId, token),
    ]);
    activeSessionCode = session.code;
    const titleEl = document.getElementById('session-title-input');
    const descEl = document.getElementById('session-desc-input');
    const modeEl = document.getElementById('session-mode-select');
    const anonEl = document.getElementById('setting-anon-join');
    const autoResEl = document.getElementById('setting-auto-results');
    const pageTitle = document.getElementById('builder-page-title');
    const codePill = document.getElementById('builder-session-code-pill');

    if (titleEl) titleEl.value = session.title;
    if (descEl) descEl.value = session.description || '';
    if (modeEl) modeEl.value = session.sessionMode;
    if (anonEl) anonEl.checked = Boolean(session.allowAnonymousJoining);
    if (autoResEl) autoResEl.checked = Boolean(session.showResultsAutomatically);
    if (pageTitle) pageTitle.textContent = 'Edit Session & Poll Builder';
    if (codePill) {
      codePill.textContent = session.code;
      codePill.classList.remove('is-hidden');
    }

    if (Array.isArray(pollsRes?.polls) && pollsRes.polls.length > 0) {
      draftPolls = pollsRes.polls.map((p) => ({ ...p, persisted: true }));
      activePollIndex = 0;
      renderActivePoll();
    }
  } catch (err) {
    if (alertBox) {
      alertBox.innerHTML = renderAlert({
        variant: 'error',
        title: 'Failed to load Session',
        message: err.message || 'Unable to retrieve Session details.',
      });
      alertBox.classList.remove('is-hidden');
    }
  }
}

function initBuilder() {
  mountHostShell({ activeNav: 'builder' });

  const initialMode = getQueryParam('mode', 'mcq');
  switchTab(initialMode);
  renderActivePoll();
  hydrateExistingSession();

  document.getElementById('tab-mcq')?.addEventListener('click', () => switchTab('mcq'));
  document.getElementById('tab-open')?.addEventListener('click', () => switchTab('open'));

  document.getElementById('toggle-correct-answer')?.addEventListener('change', (e) => {
    const poll = getActivePoll();
    poll.correctAnswerEnabled = e.target.checked;
    if (poll.correctAnswerEnabled && !poll.correctOptionId && poll.options[0]) {
      poll.correctOptionId = poll.options[0].id;
    }
    renderOptionsList();
  });

  document.getElementById('builder-add-option-btn')?.addEventListener('click', () => {
    const poll = getActivePoll();
    if (poll.options.length >= 6) return;
    syncCurrentPollFields();
    const letter = String.fromCharCode(65 + poll.options.length);
    poll.options.push({
      id: `tmp-${Date.now()}-${letter}`,
      letter,
      optionText: '',
    });
    renderOptionsList();
  });

  document.getElementById('builder-save-poll-btn')?.addEventListener('click', () => {
    saveCurrentPollToServer();
  });

  document.getElementById('builder-preview-qr-btn')?.addEventListener('click', () => {
    const title = (document.getElementById('session-title-input')?.value || '').trim() || 'Relay Session';
    const hostToken = editingSessionId ? getHostTokenForSession(editingSessionId) : '';
    openQrModal({
      sessionId: editingSessionId || '',
      hostToken,
      sessionCode: activeSessionCode || 'DRAFT',
      sessionTitle: title,
    });
  });

  document.getElementById('builder-save-draft-btn')?.addEventListener('click', () => {
    submitSession('draft');
  });

  document.getElementById('builder-publish-session-btn')?.addEventListener('click', () => {
    submitSession('active');
  });
}

initBuilder();
