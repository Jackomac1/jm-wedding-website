'use strict';

// ============================================================
// RSVP Page Logic
// ============================================================

document.addEventListener('DOMContentLoaded', async () => {

  const rsvpClosed   = document.getElementById('rsvpClosed');
  const rsvpFormWrap = document.getElementById('rsvpFormWrap');

  // ----------------------------------------------------------
  // 1. Check RSVP open/closed status
  // ----------------------------------------------------------
  try {
    const statusRes  = await fetch('/api/rsvp/status');
    const statusData = await statusRes.json();

    if (!statusData.isOpen) {
      if (rsvpClosed)   rsvpClosed.style.display = 'block';
      if (rsvpFormWrap) rsvpFormWrap.style.display = 'none';
      return;
    }
    if (rsvpClosed)   rsvpClosed.style.display = 'none';
    if (rsvpFormWrap) rsvpFormWrap.style.display = 'block';
  } catch (err) {
    console.warn('Could not fetch RSVP status:', err);
    if (rsvpFormWrap) rsvpFormWrap.style.display = 'block';
  }

  // ----------------------------------------------------------
  // 2. Find-your-name RSVP (old invitation links with ?token= also land here)
  // ----------------------------------------------------------
  const guestSearchSection = document.getElementById('guestSearchSection');
  if (guestSearchSection) guestSearchSection.style.display = 'block';
  initGuestSearch();
});

// The guest's site login can expire while the page is open; send them back to the password page
function handleSignedOut(res) {
  if (res.status === 401) { window.location.href = '/enter'; return true; }
  return false;
}

// ============================================================
// Guest-list name-search RSVP flow
// ============================================================
function initGuestSearch() {
  const searchInput   = document.getElementById('guestSearch');
  const resultsList   = document.getElementById('guestSearchResults');
  const partyCard     = document.getElementById('partyRsvpCard');
  const partyTitle    = document.getElementById('partyRsvpTitle');
  const partySubtitle = document.getElementById('partyRsvpSubtitle');
  const membersWrap   = document.getElementById('partyMembersWrap');
  const errorEl       = document.getElementById('partyRsvpError');
  const submitBtn     = document.getElementById('partyRsvpSubmitBtn');
  const successEl     = document.getElementById('partyRsvpSuccess');
  const alreadyNotice = document.getElementById('partyAlreadyNotice');
  const extraFields   = document.getElementById('partyExtraFields');

  if (!searchInput) return;

  let searchTimer = null;
  let currentPartyId = null;
  let currentPartyData = null;
  let partyRsvpEvents = [];
  let songSearchTimer = null;

  function escText(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // ── Show/hide extra fields based on any "attending" selection ──
  function updateExtraFieldsVisibility() {
    const anyAttending = !!membersWrap.querySelector('input[type="radio"][value="yes"]:checked');
    if (extraFields) extraFields.style.display = anyAttending ? 'block' : 'none';
  }

  // ── Load RSVP events once ──────────────────────────────────
  let eventsLoaded = false;
  async function loadPartyEvents() {
    if (eventsLoaded) return;
    eventsLoaded = true;
    try {
      const res = await fetch('/api/rsvp/events');
      partyRsvpEvents = res.ok ? await res.json() : [];
    } catch { partyRsvpEvents = []; }

    const wrap = document.getElementById('partyEventsCheckboxes');
    if (!wrap) return;
    if (!partyRsvpEvents.length) { wrap.innerHTML = '<span style="color:#aaa;font-size:0.9rem;">No events configured.</span>'; return; }

    const weddingEvt = partyRsvpEvents.find(e => e.slug === 'wedding');
    const groups = {}, order = [];
    partyRsvpEvents.forEach(e => {
      if (!groups[e.dayOrder]) { groups[e.dayOrder] = { dayDate: e.dayDate, events: [] }; order.push(e.dayOrder); }
      groups[e.dayOrder].events.push(e);
    });
    order.sort((a, b) => a - b);
    let html = '';
    order.forEach(d => {
      html += '<div class="events-day"><div class="events-day-label">' + escText(groups[d].dayDate) + '</div>';
      groups[d].events.forEach(evt => {
        const checked = evt.slug === (weddingEvt?.slug) ? ' checked' : '';
        html += `<label class="check-label"><input type="checkbox" name="partyEvents" value="${escText(evt.slug)}"${checked}> ${escText(evt.rsvpLabel || evt.title)}</label>`;
      });
      html += '</div>';
    });
    wrap.innerHTML = html;
  }

  // ── Party Spotify song search ──────────────────────────────
  function initPartySongSearch() {
    const songSearch   = document.getElementById('partySongSearch');
    const songResults  = document.getElementById('partySongResults');
    const songSelected = document.getElementById('partySongSelected');
    const songImg      = document.getElementById('partySongImg');
    const songNameDisp = document.getElementById('partySongNameDisplay');
    const songArtDisp  = document.getElementById('partySongArtistDisplay');
    const songClear    = document.getElementById('partySongClear');
    const songUriInput = document.getElementById('partySongUri');
    const songNameVal  = document.getElementById('partySongNameVal');
    if (!songSearch) return;

    function selectSong(track) {
      songUriInput.value = track.uri;
      songNameVal.value  = track.name + ' — ' + track.artist;
      songNameDisp.textContent   = track.name;
      songArtDisp.textContent    = track.artist;
      songImg.src = track.image || ''; songImg.style.display = track.image ? 'block' : 'none';
      songSelected.style.display = 'flex';
      songSearch.style.display   = 'none';
      songResults.innerHTML = ''; songResults.classList.remove('visible');
    }
    function clearSong() {
      songUriInput.value = ''; songNameVal.value = ''; songSearch.value = '';
      songSelected.style.display = 'none'; songSearch.style.display = 'block';
      songSearch.focus();
    }
    if (songClear) songClear.addEventListener('click', clearSong);

    songSearch.addEventListener('input', () => {
      clearTimeout(songSearchTimer);
      const q = songSearch.value.trim();
      if (q.length < 2) { songResults.innerHTML = ''; songResults.classList.remove('visible'); return; }
      songSearchTimer = setTimeout(async () => {
        try {
          const res  = await fetch(`/api/spotify/search?q=${encodeURIComponent(q)}`);
          const data = await res.json();
          songResults.innerHTML = '';
          if (!data.tracks?.length) { songResults.classList.remove('visible'); return; }
          data.tracks.forEach(track => {
            const li = document.createElement('li');
            li.setAttribute('role', 'option'); li.className = 'song-result-item';
            li.innerHTML = (track.image ? `<img src="${track.image}" alt="" width="36" height="36">` : '') +
              `<div class="song-result-info"><span class="song-result-name">${escText(track.name)}</span><span class="song-result-artist">${escText(track.artist)}</span></div>`;
            li.addEventListener('click', () => selectSong(track));
            songResults.appendChild(li);
          });
          songResults.classList.add('visible');
        } catch { /* Spotify unavailable */ }
      }, 350);
    });

    document.addEventListener('click', e => {
      if (!songSearch.contains(e.target) && !songResults.contains(e.target)) songResults.classList.remove('visible');
    });
  }

  // ── Search input ────────────────────────────────────────────
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (q.length < 2) { resultsList.innerHTML = ''; resultsList.classList.remove('visible'); return; }
    searchTimer = setTimeout(async () => {
      try {
        const res  = await fetch(`/api/rsvp/search?q=${encodeURIComponent(q)}`);
        if (handleSignedOut(res)) return;
        const data = await res.json();
        resultsList.innerHTML = '';
        if (!data.length) { resultsList.classList.remove('visible'); return; }
        data.forEach(result => {
          const li = document.createElement('li');
          li.setAttribute('role', 'option'); li.className = 'guest-search-result-item';
          li.innerHTML = `<span class="guest-result-name">${escText(result.name)}</span><span class="guest-result-party">${escText(result.partyName)}</span>`;
          li.addEventListener('click', () => selectGuest(result));
          resultsList.appendChild(li);
        });
        resultsList.classList.add('visible');
      } catch (err) { console.warn('Guest search failed:', err); }
    }, 300);
  });

  document.addEventListener('click', e => {
    if (!searchInput.contains(e.target) && !resultsList.contains(e.target)) resultsList.classList.remove('visible');
  });

  // ── Select a guest → load their party ──────────────────────
  async function selectGuest(result) {
    resultsList.innerHTML = ''; resultsList.classList.remove('visible');
    searchInput.value = result.name;
    currentPartyId = result.partyId;
    try {
      const res = await fetch(`/api/rsvp/party/${encodeURIComponent(result.partyId)}`);
      if (handleSignedOut(res)) return;
      if (!res.ok) throw new Error();
      currentPartyData = await res.json();
      await loadPartyEvents();
      renderPartyCard(currentPartyData);
    } catch {
      errorEl.textContent = 'Could not load party details. Please try again.';
      errorEl.classList.add('visible');
    }
  }

  // ── Render party card ───────────────────────────────────────
  function renderPartyCard(data) {
    const { party, members, alreadySubmitted, canUpdate } = data;

    partyTitle.textContent    = party.name;
    partySubtitle.textContent = members.length === 1
      ? 'Please confirm your attendance below.'
      : 'Please confirm attendance for each person in your party.';

    if (alreadyNotice) alreadyNotice.style.display = alreadySubmitted ? 'block' : 'none';

    // Email and phone are never sent to the browser. If we already have them, say so:
    // leaving the box blank keeps the one on file, typing a new one replaces it.
    const emailEl = document.getElementById('partyEmail');
    if (emailEl) {
      emailEl.value = '';
      emailEl.placeholder = party.hasEmail ? 'On file. Leave blank to keep it' : 'you@example.com';
    }
    const phoneEl = document.getElementById('partyPhone');
    if (phoneEl) {
      phoneEl.value = '';
      if (party.hasPhone) phoneEl.placeholder = 'On file. Leave blank to keep it';
    }
    if (alreadySubmitted && party.dietary) {
      const dietEl = document.getElementById('partyDietary');
      if (dietEl) dietEl.value = party.dietary;
    }
    if (alreadySubmitted && party.message) {
      const msgEl = document.getElementById('partyMessage');
      if (msgEl) msgEl.value = party.message;
    }

    membersWrap.innerHTML = '';
    members.forEach(member => {
      const isAttending = member.rsvpStatus === 'attending';
      const row = document.createElement('div');
      row.className = 'party-member-row'; row.dataset.guestId = member.id;
      row.innerHTML = `
        <div class="party-member-info"><span class="party-member-name">${escText(member.name)}</span></div>
        <div class="party-member-radios">
          <label class="party-radio-label party-radio-yes">
            <input type="radio" name="attendance-${escText(member.id)}" value="yes" ${isAttending ? 'checked' : ''}>
            Attending
          </label>
          <label class="party-radio-label party-radio-no">
            <input type="radio" name="attendance-${escText(member.id)}" value="no" ${member.rsvpStatus === 'declined' ? 'checked' : ''}>
            Not Attending
          </label>
        </div>`;

      row.querySelectorAll('input[type="radio"]').forEach(r => r.addEventListener('change', updateExtraFieldsVisibility));

      if (member.plusOneAllowed) {
        const plusRow = document.createElement('div');
        plusRow.className = 'party-member-row party-plusone-row';
        plusRow.dataset.plusForId = member.id;
        const poAttending = member.plusOneStatus === 'attending';
        plusRow.innerHTML = `
          <div class="party-member-info">
            <span class="party-member-name" style="font-style:italic;">Plus One${member.plusOneName ? ' — ' + escText(member.plusOneName) : ''}</span>
          </div>
          <div class="party-member-radios">
            <label class="party-radio-label party-radio-yes">
              <input type="radio" name="attendance-plus-${escText(member.id)}" value="yes" ${poAttending ? 'checked' : ''}>Attending
            </label>
            <label class="party-radio-label party-radio-no">
              <input type="radio" name="attendance-plus-${escText(member.id)}" value="no" ${member.plusOneStatus === 'declined' ? 'checked' : ''}>Not Attending
            </label>
          </div>
          <div class="party-plusone-name-wrap" style="display:none;">
            <input type="text" class="form-input party-plusone-name" placeholder="Plus one's name (optional)" value="${escText(member.plusOneName || '')}" style="margin-top:0.5rem;">
          </div>`;

        const nameWrap = plusRow.querySelector('.party-plusone-name-wrap');
        plusRow.querySelectorAll('input[type="radio"]').forEach(r => {
          r.addEventListener('change', () => { nameWrap.style.display = plusRow.querySelector('input[value="yes"]').checked ? 'block' : 'none'; });
        });
        if (poAttending) nameWrap.style.display = 'block';

        membersWrap.appendChild(row);
        membersWrap.appendChild(plusRow);
      } else {
        membersWrap.appendChild(row);
      }
    });

    // Restore saved event selections
    if (alreadySubmitted && Array.isArray(party.events)) {
      party.events.forEach(slug => {
        const cb = document.querySelector(`input[name="partyEvents"][value="${slug}"]`);
        if (cb) cb.checked = true;
      });
    }

    // Set initial visibility of extra fields
    updateExtraFieldsVisibility();

    if (!canUpdate) {
      submitBtn.disabled = true; submitBtn.textContent = 'RSVP Deadline Passed';
    } else {
      submitBtn.disabled = false; submitBtn.textContent = alreadySubmitted ? 'Update RSVP' : 'Confirm RSVP';
    }

    errorEl.textContent = ''; errorEl.classList.remove('visible');
    partyCard.style.display = 'block';
    initPartySongSearch();
    partyCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ── Submit ──────────────────────────────────────────────────
  if (submitBtn) {
    submitBtn.addEventListener('click', async () => {
      errorEl.textContent = ''; errorEl.classList.remove('visible');

      const memberRows = membersWrap.querySelectorAll('.party-member-row:not(.party-plusone-row)');
      const responses = [], plusOnes = [];
      let valid = true;

      memberRows.forEach(row => {
        const id      = row.dataset.guestId;
        const checked = row.querySelector('input[type="radio"]:checked');
        if (!checked) { valid = false; return; }
        responses.push({ id, attending: checked.value === 'yes' });

        const plusRow = membersWrap.querySelector(`.party-plusone-row[data-plus-for-id="${id}"]`);
        if (plusRow) {
          const poChecked = plusRow.querySelector('input[type="radio"]:checked');
          plusOnes.push({ guestId: id, attending: poChecked ? poChecked.value === 'yes' : false,
            name: (plusRow.querySelector('.party-plusone-name')?.value || '').trim() });
        }
      });

      if (!valid) {
        errorEl.textContent = 'Please select attending or not attending for each person.';
        errorEl.classList.add('visible');
        return;
      }

      const anyAttending = responses.some(r => r.attending);
      const events   = anyAttending ? [...document.querySelectorAll('input[name="partyEvents"]:checked')].map(cb => cb.value) : [];
      const dietary  = anyAttending ? (document.getElementById('partyDietary')?.value.trim() || '') : '';
      const message  = document.getElementById('partyMessage')?.value.trim() || '';
      const songUri  = anyAttending ? (document.getElementById('partySongUri')?.value || '') : '';
      const songName = anyAttending ? (document.getElementById('partySongNameVal')?.value || '') : '';
      const email    = document.getElementById('partyEmail')?.value.trim() || '';
      const phone    = document.getElementById('partyPhone')?.value.trim() || '';

      submitBtn.disabled = true; submitBtn.textContent = 'Submitting…';

      try {
        const res = await fetch(`/api/rsvp/party/${encodeURIComponent(currentPartyId)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ responses, plusOnes, submittedBy: responses[0]?.id, events, dietary, message, songUri, songName, email, phone })
        });
        const data = await res.json();
        if (res.ok && data.success) {
          partyCard.style.display = 'none';
          successEl.style.display = 'block';
          successEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          errorEl.textContent = data.error || 'Something went wrong. Please try again.';
          errorEl.classList.add('visible');
          submitBtn.disabled = false; submitBtn.textContent = 'Confirm RSVP';
        }
      } catch {
        errorEl.textContent = 'Network error. Please try again.';
        errorEl.classList.add('visible');
        submitBtn.disabled = false; submitBtn.textContent = 'Confirm RSVP';
      }
    });
  }
}
