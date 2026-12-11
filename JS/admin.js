'use strict';

// ============================================================
// Admin Dashboard JavaScript
// Used by: admin/dashboard.html
// ============================================================

// Populated by loadStats() — used by renderRsvpTable() for the Events column
let eventLabels = {};

// ----------------------------------------------------------
// 1. Load Stats
// ----------------------------------------------------------
async function loadStats() {
  try {
    const res  = await fetch('/api/admin/stats');
    if (!res.ok) return;
    const data = await res.json();

    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val !== undefined ? val : '—';
    };

    set('statTotal',        data.total);
    set('statAttending',    data.attending);
    set('statNotAttending', data.notAttending);
    set('statTotalGuests',  data.totalGuests);

    // Cache labels for use by loadRsvps
    if (data.eventLabels) eventLabels = data.eventLabels;

    // Event breakdown
    const breakdown = document.getElementById('eventBreakdown');
    if (breakdown) {
      const entries = data.eventLabels ? Object.entries(data.eventLabels) : [];
      if (!entries.length) {
        breakdown.innerHTML = '<span style="color:var(--admin-muted);font-size:0.875rem;">No RSVP events configured.</span>';
      } else {
        breakdown.innerHTML = entries.map(([id, label]) => {
          const count = (data.eventCounts && data.eventCounts[id]) || 0;
          return `
            <div style="background:var(--admin-bg);border:1px solid var(--admin-border);border-radius:var(--radius-sm);padding:0.6rem 0.875rem;display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
              <span style="font-size:0.82rem;color:var(--admin-text);">${label}</span>
              <span style="font-size:1.1rem;font-weight:700;color:var(--admin-accent);min-width:2ch;text-align:right;">${count}</span>
            </div>`;
        }).join('');
      }
    }

  } catch (err) {
    console.warn('loadStats error:', err);
  }
}

// ----------------------------------------------------------
// 2. Load RSVP Status
// ----------------------------------------------------------
async function loadRsvpStatus() {
  try {
    const res  = await fetch('/api/admin/rsvp-status');
    if (!res.ok) return;
    const data = await res.json();
    updateToggleUI(data.isOpen);
  } catch (err) {
    console.warn('loadRsvpStatus error:', err);
  }
}

function updateToggleUI(isOpen) {
  const toggle = document.getElementById('rsvpToggle');
  const label  = document.getElementById('toggleLabel');

  if (toggle) {
    toggle.checked = isOpen;
    toggle.setAttribute('aria-checked', String(isOpen));
  }

  if (label) {
    label.textContent = isOpen ? 'OPEN' : 'CLOSED';
    label.className   = 'toggle-status-label ' + (isOpen ? 'open' : 'closed');
  }
}

// ----------------------------------------------------------
// 3. Toggle RSVP open/closed
// ----------------------------------------------------------
async function toggleRsvp() {
  try {
    const res  = await fetch('/api/admin/rsvp/toggle', { method: 'POST' });
    if (!res.ok) throw new Error('Toggle failed');
    const data = await res.json();
    updateToggleUI(data.isOpen);
    showDashboardMessage(`RSVP is now ${data.isOpen ? 'OPEN' : 'CLOSED'}.`, 'success');
    loadStats();
  } catch (err) {
    showDashboardMessage('Failed to toggle RSVP status. Please try again.', 'error');
    // Revert the checkbox
    loadRsvpStatus();
  }
}

// ----------------------------------------------------------
// 3b. Date-submitted filter (shared by both response tables)
// ----------------------------------------------------------
let cachedRsvpRows      = [];   // RSVP Responses table rows
let cachedPartyResponses = [];  // Guest List RSVP Responses rows
const rsvpDateFilter = { from: null, to: null };   // local-time Date bounds; to is exclusive

function startOfLocalDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function dateInputValue(d) {
  return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
}
function parseDateInput(v) {
  if (!v) return null;
  const [y, m, d] = v.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function inDateFilter(iso) {
  if (!rsvpDateFilter.from && !rsvpDateFilter.to) return true;
  if (!iso) return false;
  const t = new Date(iso);
  if (isNaN(t)) return false;
  if (rsvpDateFilter.from && t < rsvpDateFilter.from) return false;
  if (rsvpDateFilter.to   && t >= rsvpDateFilter.to)  return false;
  return true;
}
function newestFirst(key) {
  return (a, b) => new Date(b[key] || 0) - new Date(a[key] || 0);
}
function formatSubmitted(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function applyDatePreset(preset) {
  const today = startOfLocalDay(new Date());
  if (preset === 'all')       { rsvpDateFilter.from = null; rsvpDateFilter.to = null; }
  if (preset === 'today')     { rsvpDateFilter.from = today; rsvpDateFilter.to = addDays(today, 1); }
  if (preset === 'yesterday') { rsvpDateFilter.from = addDays(today, -1); rsvpDateFilter.to = today; }
  if (preset === '7')         { rsvpDateFilter.from = addDays(today, -6); rsvpDateFilter.to = addDays(today, 1); }
  if (preset === '30')        { rsvpDateFilter.from = addDays(today, -29); rsvpDateFilter.to = addDays(today, 1); }
  const fromEl = document.getElementById('rdfFrom'), toEl = document.getElementById('rdfTo');
  if (fromEl) fromEl.value = dateInputValue(rsvpDateFilter.from);
  if (toEl)   toEl.value   = rsvpDateFilter.to ? dateInputValue(addDays(rsvpDateFilter.to, -1)) : '';
}

function updateDateFilterSummary() {
  const el = document.getElementById('rdfSummary');
  if (!el) return;
  const total = cachedPartyResponses.length;
  const shown = cachedPartyResponses.filter(p => inDateFilter(p.submittedAt)).length;
  el.textContent = (rsvpDateFilter.from || rsvpDateFilter.to)
    ? `Showing ${shown} of ${total} guest list ${total === 1 ? 'response' : 'responses'} for the selected dates. Times are in your local time.`
    : `Showing all ${total} guest list ${total === 1 ? 'response' : 'responses'}, newest first.`;
}

function rerenderFilteredResponses() {
  renderPartyResponses();
  renderRsvpTable();
  updateDateFilterSummary();
}

function initDateFilter() {
  const preset = document.getElementById('rdfPreset');
  if (!preset) return;
  const fromEl = document.getElementById('rdfFrom'), toEl = document.getElementById('rdfTo');
  preset.addEventListener('change', () => {
    if (preset.value !== 'custom') applyDatePreset(preset.value);
    rerenderFilteredResponses();
  });
  const onCustom = () => {
    preset.value = 'custom';
    let from = parseDateInput(fromEl.value), toDay = parseDateInput(toEl.value);
    if (from && toDay && toDay < from) { const t = from; from = toDay; toDay = t; }
    rsvpDateFilter.from = from;
    rsvpDateFilter.to   = toDay ? addDays(toDay, 1) : null;
    rerenderFilteredResponses();
  };
  fromEl.addEventListener('change', onCustom);
  toEl.addEventListener('change', onCustom);
  document.getElementById('rdfClear').addEventListener('click', () => {
    preset.value = 'all'; applyDatePreset('all'); rerenderFilteredResponses();
  });
}
document.addEventListener('DOMContentLoaded', initDateFilter);

// ----------------------------------------------------------
// 4. Load RSVPs Table
// ----------------------------------------------------------
async function loadRsvps() {
  const tbody = document.getElementById('rsvpTableBody');
  if (!tbody) return;

  tbody.innerHTML = `
    <tr>
      <td colspan="8">
        <div class="empty-state">
          <div class="empty-state-icon">⏳</div>
          <p>Loading…</p>
        </div>
      </td>
    </tr>`;

  try {
    const partyRes  = await fetch('/api/admin/guestlist/responses');
    const partyRows = partyRes.ok ? await partyRes.json() : [];

    // Map party responses into table rows
    const partyMapped = partyRows.map(p => {
      const attendingMembers = p.members.filter(m => m.rsvpStatus === 'attending');
      const declinedMembers  = p.members.filter(m => m.rsvpStatus === 'declined');
      const hasAttending     = attendingMembers.length > 0 ||
        p.members.some(m => m.plusOneAllowed && m.plusOneStatus === 'attending');

      const guestNames = [];
      p.members.forEach(m => {
        guestNames.push(m.name + (m.rsvpStatus === 'attending' ? ' ✓' : m.rsvpStatus === 'declined' ? ' ✗' : ''));
        if (m.plusOneAllowed && m.plusOneName) {
          guestNames.push(m.plusOneName + (m.plusOneStatus === 'attending' ? ' ✓' : m.plusOneStatus === 'declined' ? ' ✗' : '') + ' (Plus One)');
        }
      });

      return {
        _isParty: true,
        partyId: p.partyId,
        guest_name: p.partyName,
        email: p.email || null,
        attending: hasAttending ? 'yes' : (declinedMembers.length === p.members.length ? 'no' : 'pending'),
        guest_names: guestNames,
        guest_count: guestNames.length,
        events: p.events || [],
        dietary_restrictions: p.dietary || null,
        message: p.message || null,
        submitted_at: p.submittedAt
      };
    });

    cachedRsvpRows = partyMapped;
    renderRsvpTable();
  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align:center;color:#999;padding:2rem;">
          Failed to load RSVPs. Please refresh.
        </td>
      </tr>`;
  }
}

function renderRsvpTable() {
  const tbody = document.getElementById('rsvpTableBody');
  if (!tbody) return;
  try {
    const allRows = cachedRsvpRows.filter(r => inDateFilter(r.submitted_at)).sort(newestFirst('submitted_at'));
    const filtered = !!(rsvpDateFilter.from || rsvpDateFilter.to);

    if (!allRows.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8">
            <div class="empty-state">
              <div class="empty-state-icon">📋</div>
              <p>${filtered && cachedRsvpRows.length ? 'No RSVPs submitted in the selected dates.' : 'No RSVPs yet.'}</p>
            </div>
          </td>
        </tr>`;
      return;
    }

    tbody.innerHTML = allRows.map(row => {
      const attending = row.attending === 'yes';
      const isPending = row.attending === 'pending';
      const badge = attending
        ? '<span class="status-badge badge-attending">✓ Attending</span>'
        : isPending
          ? '<span class="status-badge badge-not-attending" style="background:var(--admin-bg);color:var(--admin-muted);border:1px solid var(--admin-border);">Pending</span>'
          : '<span class="status-badge badge-not-attending">✗ Declined</span>';

      const date = formatSubmitted(row.submitted_at);

      const eventNames = (row.events || []).map(id => eventLabels[id] || id).join(', ');


      return `
        <tr>
          <td class="cell-name">${escHtml(row.guest_name)}</td>
          <td class="cell-muted cell-wrap">${escHtml(row.email || '—')}</td>
          <td>${badge}</td>
          <td class="cell-muted cell-wrap" title="${escHtml((row.guest_names || []).join(', '))}">${escHtml(truncate((row.guest_names || []).join(', '), 40)) || row.guest_count || '—'}</td>
          <td class="cell-muted cell-wrap" title="${escHtml(eventNames)}">${escHtml(truncate(eventNames, 50)) || '—'}</td>
          <td class="cell-muted cell-wrap" title="${escHtml(row.dietary_restrictions || '')}">${escHtml(truncate(row.dietary_restrictions, 40)) || '—'}</td>
          <td class="cell-muted cell-wrap" title="${escHtml(row.message || '')}">${escHtml(truncate(row.message, 50)) || '—'}</td>
          <td class="cell-muted" style="white-space:nowrap;">${date}</td>
        </tr>`;
    }).join('');

  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align:center;color:#999;padding:2rem;">
          Failed to load RSVPs. Please refresh.
        </td>
      </tr>`;
  }
}

// ----------------------------------------------------------
async function deleteRsvp(id, name) {
  if (!confirm(`Delete RSVP from "${name}"? This cannot be undone.`)) return;

  try {
    const res = await fetch(`/api/admin/rsvps/${id}`, { method: 'DELETE' });
    if (res.ok) {
      showDashboardMessage(`Deleted RSVP from ${name}.`, 'success');
      loadRsvps();
      loadStats();
    } else {
      showDashboardMessage('Failed to delete RSVP.', 'error');
    }
  } catch {
    showDashboardMessage('Network error. Please try again.', 'error');
  }
}

// ----------------------------------------------------------
// 6. Song Requests
// ----------------------------------------------------------
async function loadSongRequests() {
  const el = document.getElementById('songRequestsList');
  if (!el) return;

  try {
    const partyRes = await fetch('/api/admin/guestlist/responses');

    const partySongs = partyRes.ok
      ? (await partyRes.json()).filter(p => p.songName).map(p => ({ name: p.partyName, song: p.songName, uri: p.songUri || '' }))
      : [];

    const songs = partySongs;

    if (!songs.length) {
      el.innerHTML = '<span style="color:var(--admin-muted);font-size:0.875rem;">No song requests yet.</span>';
      return;
    }

    el.innerHTML = `
      <div class="admin-table-wrap" role="region" aria-label="Song requests" tabindex="0">
      <table class="admin-table" style="min-width:0;">
        <thead>
          <tr>
            <th scope="col">Guest / Party</th>
            <th scope="col">Song</th>
            <th scope="col">Spotify URI</th>
          </tr>
        </thead>
        <tbody>
          ${songs.map(s => `
            <tr>
              <td class="cell-name">${escHtml(s.name)}</td>
              <td>${escHtml(s.song)}</td>
              <td class="cell-muted" style="font-size:0.8rem;word-break:break-all;">${escHtml(s.uri || '—')}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      </div>`;
  } catch {
    el.innerHTML = '<span style="color:var(--admin-muted);font-size:0.875rem;">Failed to load song requests.</span>';
  }
}

// ----------------------------------------------------------
// 6b. Party RSVP Responses (guest list system)
// ----------------------------------------------------------
async function loadPartyResponses() {
  const el = document.getElementById('partyResponsesList');
  if (!el) return;

  try {
    const res  = await fetch('/api/admin/guestlist/responses');
    if (!res.ok) throw new Error();
    cachedPartyResponses = await res.json();
    renderPartyResponses();
    updateDateFilterSummary();
  } catch {
    el.innerHTML = '<span style="color:var(--admin-muted);font-size:0.875rem;">Failed to load party responses.</span>';
  }
}

function renderPartyResponses() {
  const el = document.getElementById('partyResponsesList');
  if (!el) return;
  try {
    const data = cachedPartyResponses.filter(p => inDateFilter(p.submittedAt)).sort(newestFirst('submittedAt'));

    if (!data.length) {
      el.innerHTML = '<span style="color:var(--admin-muted);font-size:0.875rem;">' +
        (cachedPartyResponses.length ? 'No guest list RSVPs were submitted in the selected dates.' : 'No party RSVPs submitted yet.') + '</span>';
      return;
    }

    el.innerHTML = `
      <div class="admin-table-wrap" role="region" tabindex="0">
        <table class="admin-table" style="min-width:0;">
          <thead>
            <tr>
              <th scope="col">Party</th>
              <th scope="col">Guests</th>
              <th scope="col">Email</th>
              <th scope="col">Phone</th>
              <th scope="col">Dietary</th>
              <th scope="col">Song</th>
              <th scope="col">Submitted</th>
            </tr>
          </thead>
          <tbody>
            ${data.map(p => {
              const memberList = p.members.map(m => {
                const icon = m.rsvpStatus === 'attending' ? '✓' : m.rsvpStatus === 'declined' ? '✗' : '?';
                let line = icon + ' ' + escHtml(m.name);
                if (m.plusOneAllowed && m.plusOneName) {
                  const poIcon = m.plusOneStatus === 'attending' ? '✓' : m.plusOneStatus === 'declined' ? '✗' : '?';
                  line += '<br><span style="opacity:0.7;font-style:italic;">' + poIcon + ' ' + escHtml(m.plusOneName) + ' (Plus One)</span>';
                } else if (m.plusOneAllowed) {
                  const poIcon = m.plusOneStatus === 'attending' ? '✓' : m.plusOneStatus === 'declined' ? '✗' : '?';
                  line += '<br><span style="opacity:0.7;font-style:italic;">' + poIcon + ' Plus One</span>';
                }
                return line;
              }).join('<br>');
              const date = formatSubmitted(p.submittedAt);
              return '<tr>' +
                '<td class="cell-name">' + escHtml(p.partyName) + '</td>' +
                '<td class="cell-muted" style="font-size:0.8rem;">' + memberList + '</td>' +
                '<td class="cell-muted">' + escHtml(p.email || '—') + '</td>' +
                '<td class="cell-muted">' + escHtml(p.phone || '—') + '</td>' +
                '<td class="cell-muted cell-wrap" title="' + escHtml(p.dietary) + '">' + (escHtml(truncate(p.dietary, 40)) || '—') + '</td>' +
                '<td class="cell-muted cell-wrap" title="' + escHtml(p.songName) + '">' + (escHtml(truncate(p.songName, 40)) || '—') + '</td>' +
                '<td class="cell-muted" style="white-space:nowrap;">' + date + '</td>' +
                '</tr>';
            }).join('')}
          </tbody>
        </table>
      </div>`;
  } catch {
    el.innerHTML = '<span style="color:var(--admin-muted);font-size:0.875rem;">Failed to load party responses.</span>';
  }
}

// ----------------------------------------------------------
// 7. Export Song URIs
// ----------------------------------------------------------
async function exportSongUris() {
  try {
    const partyRes = await fetch('/api/admin/guestlist/responses');

    const partyLines = partyRes.ok
      ? (await partyRes.json()).filter(p => p.songUri).map(p => `${p.songUri}  # ${p.songName} (${p.partyName})`)
      : [];

    const allLines = partyLines;
    if (!allLines.length) {
      showDashboardMessage('No song requests to export.', 'error');
      return;
    }

    const blob = new Blob([allLines.join('\n')], { type: 'text/plain' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = 'song-requests.txt';
    a.click();
    URL.revokeObjectURL(url);
  } catch {
    showDashboardMessage('Failed to export song requests.', 'error');
  }
}

// ----------------------------------------------------------
// 8. Export CSV
// ----------------------------------------------------------
function exportCsv() {
  window.location.href = '/api/admin/guestlist/export';
}

// ----------------------------------------------------------
// 8b. Backups
// ----------------------------------------------------------
async function loadBackupStatus() {
  const el = document.getElementById('backupStatus');
  if (!el) return;
  try {
    const res = await fetch('/api/admin/backup/status');
    if (!res.ok) throw new Error();
    const d = await res.json();
    const last = d.lastBackupEmailAt ? formatSubmitted(d.lastBackupEmailAt) : 'not sent yet';
    el.textContent = d.to === 'off'
      ? 'Weekly backup emails are turned off.'
      : `A backup of the guest list and site data is emailed to ${d.to} every ${d.everyDays} days. Last sent: ${last}.`;
  } catch {
    el.textContent = 'Could not load backup status.';
  }
}

async function emailBackupNow(btn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    const res = await fetch('/api/admin/backup/email-now', { method: 'POST' });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || 'Failed');
    showDashboardMessage(`Backup emailed to ${d.to}.`, 'success');
    loadBackupStatus();
  } catch (err) {
    showDashboardMessage(err.message || 'Backup email failed.', 'error');
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

// ----------------------------------------------------------
// 7. Dashboard messages
// ----------------------------------------------------------
function showDashboardMessage(msg, type = 'success') {
  const successEl = document.getElementById('dashboardSuccess');
  const errorEl   = document.getElementById('dashboardError');

  if (!successEl || !errorEl) return;

  successEl.classList.remove('visible');
  errorEl.classList.remove('visible');

  if (type === 'success') {
    successEl.textContent = msg;
    successEl.classList.add('visible');
    setTimeout(() => successEl.classList.remove('visible'), 4000);
  } else {
    errorEl.textContent = msg;
    errorEl.classList.add('visible');
    setTimeout(() => errorEl.classList.remove('visible'), 6000);
  }
}

// ----------------------------------------------------------
// Utilities
// ----------------------------------------------------------
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function truncate(str, len) {
  if (!str) return '';
  return str.length > len ? str.slice(0, len) + '…' : str;
}
