import { escapeHtml } from '../utils/dom.js';
import { routeUrl } from '../utils/routes.js';
import {
  getAllHostTokens,
  getHostTokenForSession,
  saveHostSession,
} from '../utils/host-store.js';
import {
  deleteHostSession,
  getHostSession,
  lookupHostSessions,
  updateSessionSettings,
} from '../api/sessions.api.js';
import { mountHostShell } from '../components/host-shell.js';
import { renderKpiCard } from '../components/poll-widgets.js';
import {
  initDropdowns,
  openModal,
  renderAlert,
  renderEmptyState,
  renderLoadingState,
  showToast,
} from '../components/feedback.js';

let loadedSummary = null;
let loadedSessions = [];
let currentStatusFilter = 'all';

function formatSessionDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function renderStatusBadge(status) {
  if (status === 'active') {
    return `<span class="badge badge-live"><span class="badge-dot" aria-hidden="true"></span><span>Live</span></span>`;
  }
  if (status === 'draft') {
    return `<span class="badge badge-secondary">Draft</span>`;
  }
  if (status === 'closed') {
    return `<span class="badge badge-warning">Closed</span>`;
  }
  return `<span class="badge badge-neutral">Ended</span>`;
}

function renderRowActions(session) {
  const buttons = [];

  if (session.status === 'active') {
    buttons.push(
      `<a href="${escapeHtml(routeUrl('hostLive', { id: session.id }))}" class="btn btn-primary btn-sm">Open Live</a>`
    );
  } else if (session.status === 'draft') {
    buttons.push(
      `<a href="${escapeHtml(routeUrl('hostBuilder', { id: session.id }))}" class="btn btn-secondary btn-sm">Edit</a>`
    );
    buttons.push(
      `<button type="button" class="btn btn-danger btn-sm" data-delete-id="${escapeHtml(session.id)}">Delete</button>`
    );
  } else {
    buttons.push(
      `<button type="button" class="btn btn-secondary btn-sm" data-reopen-id="${escapeHtml(session.id)}">Reopen</button>`
    );
    buttons.push(
      `<a href="${escapeHtml(routeUrl('hostResults', { id: session.id }))}" class="btn btn-tint btn-sm">Results</a>`
    );
  }

  buttons.push(
    `<button type="button" class="btn-icon" data-key-id="${escapeHtml(session.id)}" aria-label="View Session recovery key" title="Session Recovery Key">
       <span class="material-symbols-outlined icon-16" aria-hidden="true">key</span>
     </button>`
  );

  return `<div style="display:inline-flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;">${buttons.join('')}</div>`;
}

function renderMetrics() {
  const kpiGrid = document.getElementById('host-kpi-grid');
  if (!kpiGrid) return;

  const s = loadedSummary || {
    totalSessions: 0,
    liveSessions: 0,
    totalParticipants: 0,
    totalPolls: 0,
    totalQuestions: 0,
  };

  const cards = [
    {
      label: 'Total Sessions',
      value: String(s.totalSessions),
      subtext: s.liveSessions ? `${s.liveSessions} live right now` : 'No live Sessions',
      subtextTone: s.liveSessions ? 'mint' : 'muted',
      icon: 'co_present',
      iconBg: 'primary',
    },
    {
      label: 'Total Participants',
      value: String(s.totalParticipants),
      subtext: 'Across your Sessions',
      subtextTone: 'muted',
      icon: 'groups',
      iconBg: 'secondary',
    },
    {
      label: 'Total Polls',
      value: String(s.totalPolls),
      subtext: 'Configured in Sessions',
      subtextTone: 'muted',
      icon: 'poll',
      iconBg: 'mint',
    },
    {
      label: 'Total Questions',
      value: String(s.totalQuestions),
      subtext: 'Submitted in Q&A',
      subtextTone: 'muted',
      icon: 'quiz',
      iconBg: 'yellow',
    },
  ];

  kpiGrid.innerHTML = cards.map(renderKpiCard).join('');
}

function renderSessionsTable() {
  const container = document.getElementById('recent-sessions-container');
  if (!container) return;

  if (loadedSessions.length === 0) {
    container.innerHTML = `<div style="padding:24px;">${renderEmptyState({
      icon: 'co_present',
      title: 'No Sessions yet',
      description: 'Create your first classroom Session to generate a join code and manage live activities.',
      actionLabel: 'Create New Session',
      actionHref: routeUrl('hostBuilder'),
    })}</div>`;
    return;
  }

  const filtered =
    currentStatusFilter === 'all'
      ? loadedSessions
      : loadedSessions.filter((s) => s.status === currentStatusFilter);

  if (filtered.length === 0) {
    container.innerHTML = `<div style="padding:24px;">${renderEmptyState({
      icon: 'filter_list_off',
      title: 'No Sessions match this filter',
      description: 'Switch the status filter above or create a new Session.',
    })}</div>`;
    return;
  }

  container.innerHTML = `
    <div class="table-wrap" data-component-id="table-standard">
      <table class="data-table">
        <thead>
          <tr>
            <th scope="col">Session Title</th>
            <th scope="col">Date</th>
            <th scope="col">Participants</th>
            <th scope="col">Status</th>
            <th scope="col" class="is-right">Action</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (session) => `
            <tr>
              <td>
                <div style="display:flex;flex-direction:column;gap:2px;">
                  <span class="type-title-md">${escapeHtml(session.title)}</span>
                  <span class="type-mono-md text-muted" style="font-size:12px;">Code: ${escapeHtml(session.code)}</span>
                </div>
              </td>
              <td class="type-body-md text-muted tabular-nums" style="white-space:nowrap;">${escapeHtml(formatSessionDate(session.createdAt))}</td>
              <td class="type-body-md tabular-nums">${session.participantCount ?? 0}</td>
              <td>${renderStatusBadge(session.status)}</td>
              <td class="is-right">${renderRowActions(session)}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  container.querySelectorAll('[data-reopen-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-reopen-id');
      const token = getHostTokenForSession(id);
      if (!token) {
        showToast('Host credential missing for this Session', 'error');
        return;
      }
      btn.disabled = true;
      try {
        await updateSessionSettings(id, token, { status: 'active' });
        showToast('Session reopened and marked Live', 'success');
        await loadDashboardData();
      } catch (err) {
        showToast(err.message || 'Unable to reopen Session', 'error');
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-key-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-key-id');
      const session = loadedSessions.find((s) => s.id === id);
      const token = getHostTokenForSession(id);
      if (!session || !token) return;
      openRecoveryKeyModal(session, token);
    });
  });

  container.querySelectorAll('[data-delete-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-delete-id');
      const session = loadedSessions.find((s) => s.id === id);
      const token = getHostTokenForSession(id);
      if (!session || !token) {
        showToast('Host credential missing for this Draft Session', 'error');
        return;
      }
      openModal({
        title: 'Delete Draft Session?',
        bodyHtml: `<p class="type-body-md text-muted">Deleting <strong>${escapeHtml(session.title)}</strong> (${escapeHtml(session.code)}) permanently removes this draft and its queued polls.</p>`,
        footerHtml: `
          <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
          <button type="button" class="btn btn-danger" id="confirm-delete-draft-btn">Delete Draft</button>
        `,
        onMount: (modalEl, close) => {
          const confirmBtn = modalEl.querySelector('#confirm-delete-draft-btn');
          confirmBtn?.addEventListener('click', async () => {
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Deleting...';
            try {
              await deleteHostSession(id, token);
              close();
              showToast('Draft session deleted', 'info');
              await loadDashboardData();
            } catch (err) {
              confirmBtn.disabled = false;
              confirmBtn.textContent = 'Delete Draft';
              showToast(err.message || 'Unable to delete draft session', 'error');
            }
          });
        },
      });
    });
  });
}

function openRecoveryKeyModal(session, token) {
  openModal({
    title: 'Host Session Recovery Key',
    bodyHtml: `
      <p class="type-body-md text-muted">Keep these credentials private. You can use them to recover Host access for <strong>${escapeHtml(session.title)}</strong> on another browser.</p>
      <label class="field">
        <span class="field-label">Session ID</span>
        <input type="text" class="input" readonly value="${escapeHtml(session.id)}">
      </label>
      <label class="field">
        <span class="field-label">Host Credential Token</span>
        <input type="text" class="input" readonly value="${escapeHtml(token)}">
      </label>
    `,
    footerHtml: `<button type="button" class="btn btn-primary" data-modal-close>Done</button>`,
  });
}

function openRecoverSessionModal() {
  openModal({
    title: 'Recover Host Session',
    bodyHtml: `
      <p class="type-body-md text-muted">Enter the Session ID and Host Credential Token saved when the Session was created.</p>
      <div id="recover-error-box" class="is-hidden"></div>
      <form id="recover-session-form" style="display:flex;flex-direction:column;gap:12px;">
        <label class="field">
          <span class="field-label">Session ID (UUID)</span>
          <input type="text" id="recover-session-id" class="input" placeholder="e.g. 550e8400-e29b-41d4-a716-446655440000" required>
        </label>
        <label class="field">
          <span class="field-label">Host Credential Token</span>
          <input type="password" id="recover-host-token" class="input" placeholder="Paste your saved host token" required>
        </label>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="button" class="btn btn-primary" id="recover-submit-btn">Verify &amp; Recover</button>
    `,
    onMount: (modalEl, close) => {
      const submitBtn = modalEl.querySelector('#recover-submit-btn');
      const errBox = modalEl.querySelector('#recover-error-box');
      submitBtn?.addEventListener('click', async () => {
        const id = (modalEl.querySelector('#recover-session-id')?.value || '').trim();
        const token = (modalEl.querySelector('#recover-host-token')?.value || '').trim();
        if (!id || !token) {
          errBox.innerHTML = renderAlert({
            variant: 'error',
            title: 'Missing fields',
            message: 'Both Session ID and Host Credential Token are required.',
          });
          errBox.classList.remove('is-hidden');
          return;
        }
        submitBtn.disabled = true;
        errBox.classList.add('is-hidden');
        try {
          const res = await getHostSession(id, token);
          saveHostSession({
            sessionId: res.session.id,
            code: res.session.code,
            title: res.session.title,
            hostToken: token,
          });
          close();
          showToast('Session recovered successfully', 'success');
          await loadDashboardData();
        } catch (err) {
          errBox.innerHTML = renderAlert({
            variant: 'error',
            title: 'Recovery failed',
            message: err.message || 'Unable to verify Host credential.',
          });
          errBox.classList.remove('is-hidden');
          submitBtn.disabled = false;
        }
      });
    },
  });
}

async function loadDashboardData() {
  const kpiGrid = document.getElementById('host-kpi-grid');
  const sessionsEl = document.getElementById('recent-sessions-container');
  const errorBox = document.getElementById('host-dashboard-error');

  if (errorBox) errorBox.classList.add('is-hidden');

  const tokens = getAllHostTokens();
  if (tokens.length === 0) {
    loadedSummary = null;
    loadedSessions = [];
    renderMetrics();
    renderSessionsTable();
    return;
  }

  if (kpiGrid) {
    kpiGrid.innerHTML = Array.from({ length: 4 })
      .map(() => renderLoadingState('Loading metric...'))
      .join('');
  }
  if (sessionsEl) {
    sessionsEl.innerHTML = `<div style="padding:24px;">${renderLoadingState('Loading your Sessions...')}</div>`;
  }

  try {
    const data = await lookupHostSessions(tokens);
    loadedSummary = data.summary;
    loadedSessions = data.sessions || [];
    renderMetrics();
    renderSessionsTable();
  } catch (err) {
    loadedSummary = null;
    loadedSessions = [];
    renderMetrics();
    renderSessionsTable();
    if (errorBox) {
      errorBox.innerHTML = renderAlert({
        variant: 'error',
        title: 'Could not load Sessions from server',
        message: err.message || 'Verify the backend server and database connection.',
      });
      errorBox.classList.remove('is-hidden');
    }
  }
}

function initHostDashboard() {
  mountHostShell({ activeNav: 'dashboard' });
  initDropdowns();

  document.getElementById('host-recover-session-btn')?.addEventListener('click', openRecoverSessionModal);

  document.querySelectorAll('[data-session-filter]').forEach((item) => {
    item.addEventListener('click', () => {
      currentStatusFilter = item.getAttribute('data-session-filter') || 'all';
      const label = document.getElementById('sessions-filter-label');
      if (label) label.textContent = item.textContent;
      document.querySelectorAll('[data-session-filter]').forEach((other) => {
        other.classList.toggle('is-selected', other === item);
      });
      renderSessionsTable();
    });
  });

  loadDashboardData();
}

initHostDashboard();
