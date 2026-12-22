'use strict';

window.JnosMailView = (function () {
    const { apiFetch, escapeHtml, showToast } = window.JnosApi;

    const mailLayout = document.getElementById('mail-layout');
    const areaListEl = document.getElementById('area-list');
    const messageListEl = document.getElementById('message-list');
    const readerContentEl = document.getElementById('reader-content');
    const areaTitleEl = document.getElementById('current-area-title');
    const areaMetaEl = document.getElementById('current-area-meta');
    const navUnreadBadge = document.getElementById('nav-unread-badge');
    const metaActiveArea = document.getElementById('meta-active-area');

    const btnReply = document.getElementById('btn-reply');
    const btnReplyCc = document.getElementById('btn-reply-cc');
    const btnMove = document.getElementById('btn-move');
    const btnReleaseHold = document.getElementById('btn-release-hold');
    const btnKill = document.getElementById('btn-kill');
    const btnUnkill = document.getElementById('btn-unkill');
    const btnToggleVerbose = document.getElementById('btn-toggle-verbose');

    const composeModal = document.getElementById('compose-modal');
    const composeTitle = document.getElementById('compose-title');
    const composeTypeRow = document.getElementById('compose-type-row');
    const composeTo = document.getElementById('compose-to');
    const composeCc = document.getElementById('compose-cc');
    const composeSubject = document.getElementById('compose-subject');
    const composeBody = document.getElementById('compose-body');
    const composeForm = document.getElementById('compose-form');
    const btnSendCompose = document.getElementById('btn-send-compose');

    const moveModal = document.getElementById('move-modal');
    const moveTitle = document.getElementById('move-title');
    const moveTargetSelect = document.getElementById('move-target-area');
    const moveForm = document.getElementById('move-form');

    const state = {
        user: null,
        areas: [],
        activeArea: '',
        messages: [],
        areaTotal: 0,
        areaUnread: 0,
        selectedMsgNum: null,
        selectedMsg: null,
        filter: 'all',
        searchRaw: '',
        verbose: false,
        composeMode: 'compose', // 'compose' | 'sr'
        replyToArea: '',
        replyToNum: null
    };

    function setMobilePane(pane) {
        mailLayout.setAttribute('data-mobile-pane', pane);
    }

    function updateNavUnreadBadge() {
        const total = state.areas.reduce((sum, a) => sum + (Number(a.unread) || 0), 0);
        navUnreadBadge.textContent = String(total);
    }

    function renderAreas() {
        areaListEl.innerHTML = '';
        if (state.areas.length === 0) {
            areaListEl.innerHTML = '<li class="muted" style="padding:8px;font-size:12px;">No areas returned.</li>';
            return;
        }

        for (const area of state.areas) {
            const li = document.createElement('li');
            const btn = document.createElement('button');
            const isActive = area.id === state.activeArea;
            btn.className = `area-btn${isActive ? ' active' : ''}`;
            const countTooltip =
                area.total !== null && area.total !== undefined
                    ? `${area.unread} new / ${area.total} total`
                    : `${area.unread} new`;
            btn.title = area.description ? `${area.description} (${countTooltip})` : countTooltip;

            const nameSpan = document.createElement('span');
            nameSpan.className = 'truncate';
            nameSpan.textContent = area.label || area.id;

            const countSpan = document.createElement('span');
            const hasNew = area.unread > 0;
            const isHold = area.type === 'hold';
            countSpan.className = `area-count${isHold && hasNew ? ' has-hold' : hasNew ? ' has-new' : ''}`;
            countSpan.textContent = String(area.unread || 0);
            countSpan.title = countTooltip;

            btn.appendChild(nameSpan);
            btn.appendChild(countSpan);
            btn.addEventListener('click', () => {
                selectArea(area.id);
                setMobilePane('list');
            });

            li.appendChild(btn);
            areaListEl.appendChild(li);
        }
        updateNavUnreadBadge();
    }

    function renderMessageList() {
        const meta = state.areas.find((a) => a.id === state.activeArea);
        areaTitleEl.textContent = `Area: ${meta ? meta.label : state.activeArea || '---'}`;
        areaMetaEl.textContent = `${state.areaTotal} message${state.areaTotal === 1 ? '' : 's'} — ${state.areaUnread} new`;
        metaActiveArea.textContent = state.activeArea || '---';

        messageListEl.innerHTML = '';
        if (state.messages.length === 0) {
            messageListEl.innerHTML =
                '<div class="muted" style="padding:24px;text-align:center;font-size:12.5px;">No messages match this view.</div>';
            return;
        }

        for (const msg of state.messages) {
            const btn = document.createElement('button');
            const isSelected = msg.num === state.selectedMsgNum;
            btn.className = `msg-row${isSelected ? ' selected' : ''}${msg.deleted ? ' deleted' : ''}`;

            const statusChar = msg.deleted ? 'D' : msg.status;
            const unread = msg.status === 'N' || msg.status === 'H';

            btn.innerHTML = `
                <div class="msg-row-top">
                    <div class="msg-row-sender">
                        <span class="status-badge status-${escapeHtml(statusChar)}">${escapeHtml(statusChar)}</span>
                        <span class="mono truncate" style="font-size:12px;font-weight:700;">${escapeHtml(msg.from.toUpperCase())}</span>
                        <span class="muted truncate" style="font-size:11.5px;">→ ${escapeHtml(msg.to)}</span>
                    </div>
                    <span class="mono muted" style="font-size:11px;flex-shrink:0;">#${escapeHtml(msg.num)} · ${escapeHtml(msg.date)}</span>
                </div>
                <div class="msg-subject truncate${unread ? ' unread' : ''}">${escapeHtml(msg.subject || '(no subject)')}</div>
                <div class="msg-meta">${escapeHtml(msg.size)} bytes${msg.deleted ? ' · marked killed' : ''}</div>
            `;

            btn.addEventListener('click', () => {
                openMessage(msg.num);
                setMobilePane('reader');
            });

            messageListEl.appendChild(btn);
        }
    }

    function updateReaderToolbar() {
        const msg = state.selectedMsg;
        const hasMsg = Boolean(msg);
        btnReply.disabled = !hasMsg;
        btnReplyCc.disabled = !hasMsg;
        btnMove.disabled = !hasMsg;
        btnKill.disabled = !hasMsg;
        btnToggleVerbose.disabled = !hasMsg;

        btnToggleVerbose.textContent = state.verbose ? 'Headers: Verbose R: (V)' : 'Headers: Compact (R)';

        const isHeld = hasMsg && msg.held;
        btnReleaseHold.classList.toggle('hidden', !isHeld);

        const listItem = state.messages.find((m) => m.num === state.selectedMsgNum);
        const isDeleted = hasMsg && (msg.deleted || (listItem && listItem.deleted));
        btnKill.classList.toggle('hidden', isDeleted);
        btnUnkill.classList.toggle('hidden', !isDeleted);
    }

    function renderReader(loading = false) {
        updateReaderToolbar();
        if (loading) {
            readerContentEl.innerHTML = '<div class="reader-empty">Loading message from JNOS...</div>';
            return;
        }
        const msg = state.selectedMsg;
        if (!msg) {
            readerContentEl.innerHTML = '<div class="reader-empty">Select a message to read</div>';
            return;
        }

        const listItem = state.messages.find((m) => m.num === msg.num);
        const subject = msg.subject || (listItem ? listItem.subject : '(no subject)');
        const from = msg.from || (listItem ? listItem.from : '');
        const to = msg.to || (listItem ? listItem.to : state.activeArea);
        const date = msg.date || (listItem ? listItem.date : '');

        let holdBannerHtml = '';
        if (msg.held) {
            holdBannerHtml = `
                <div class="hold-banner">
                    <span><strong>Held Message:</strong> Currently held for sysop review (read safely without releasing).</span>
                    <div style="display:flex;gap:6px;">
                        <button id="inline-release-hold" class="btn btn-sm btn-warn">Release Hold (y)</button>
                        <button id="inline-kill-hold" class="btn btn-sm btn-danger">Kill Held Msg (k)</button>
                    </div>
                </div>`;
        }

        let verboseBlock = '';
        if (state.verbose && (msg.rLines.length > 0 || msg.rawHeaders.length > 0)) {
            const lines = [];
            if (msg.messageId) lines.push(`Message-Id: ${msg.messageId}`);
            for (const h of msg.rawHeaders) {
                if (!/^(?:From|To|Cc|Date|Subject):/i.test(h)) lines.push(h);
            }
            for (const r of msg.rLines) lines.push(r);
            if (lines.length > 0) {
                verboseBlock = `
                    <div class="rline-box">
                        <div class="rline-box-title">JNOS Verbose Headers &amp; Forwarding Route (V ${escapeHtml(msg.num)})</div>
                        ${lines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}
                    </div>`;
            }
        } else if (msg.path) {
            verboseBlock = `
                <div class="rline-box">
                    <div class="rline-box-title">Route Path</div>
                    <div>${escapeHtml(msg.path)}</div>
                </div>`;
        }

        readerContentEl.innerHTML = `
            ${holdBannerHtml}
            <div class="reader-header-card">
                <div class="reader-subject-row">
                    <h1 class="reader-subject">${escapeHtml(subject)}</h1>
                    <span class="status-badge">Msg #${escapeHtml(msg.num)}</span>
                </div>
                <div class="reader-meta-grid">
                    <div><strong>From:</strong> ${escapeHtml(from)}</div>
                    <div><strong>To:</strong> ${escapeHtml(to)}</div>
                    ${msg.cc ? `<div><strong>Cc:</strong> ${escapeHtml(msg.cc)}</div>` : ''}
                    <div><strong>Date:</strong> ${escapeHtml(date)}</div>
                    ${msg.messageId ? `<div><strong>Msg-ID:</strong> ${escapeHtml(msg.messageId)}</div>` : ''}
                </div>
            </div>
            ${verboseBlock}
            <pre class="reader-body">${escapeHtml(msg.body || '(empty message body)')}</pre>
        `;

        const inlineRel = document.getElementById('inline-release-hold');
        if (inlineRel) inlineRel.addEventListener('click', () => handleHoldAction('release'));
        const inlineKill = document.getElementById('inline-kill-hold');
        if (inlineKill) inlineKill.addEventListener('click', () => handleHoldAction('kill'));
    }

    async function loadAreas({ autoSelect = false, scan = false } = {}) {
        try {
            const url = scan ? '/api/bbs/areas?scan=1' : '/api/bbs/areas';
            const data = await apiFetch(url);
            state.areas = data.areas || [];
            if (!state.activeArea || autoSelect) {
                state.activeArea = data.currentArea || (state.areas[0] ? state.areas[0].id : '');
            }
            renderAreas();
            if (autoSelect && state.activeArea) {
                await selectArea(state.activeArea);
            }
            return data;
        } catch (err) {
            showToast(err.message, { error: true });
            return null;
        }
    }

    function buildQueryParams() {
        const params = new URLSearchParams();
        params.set('filter', state.filter);
        const raw = state.searchRaw.trim();
        if (raw) {
            if (/^from:/i.test(raw)) {
                params.set('from', raw.slice(5).trim());
            } else if (/^to:/i.test(raw)) {
                params.set('to', raw.slice(3).trim());
            } else {
                params.set('q', raw);
            }
        }
        return params.toString();
    }

    async function selectArea(areaId, { keepSelected = false } = {}) {
        state.activeArea = areaId;
        if (!keepSelected) {
            state.selectedMsgNum = null;
            state.selectedMsg = null;
        }
        renderAreas();
        messageListEl.innerHTML = '<div class="muted" style="padding:20px;text-align:center;font-size:12px;">Loading area via JNOS...</div>';
        if (!keepSelected) renderReader(false);

        try {
            const qs = buildQueryParams();
            const data = await apiFetch(`/api/bbs/areas/${encodeURIComponent(areaId)}/messages?${qs}`);
            state.messages = data.messages || [];
            state.areaTotal = data.total || 0;
            state.areaUnread = data.unread || 0;

            const areaEntry = state.areas.find((a) => a.id === areaId);
            if (areaEntry) {
                areaEntry.total = state.areaTotal;
                areaEntry.unread = state.areaUnread;
            }

            renderAreas();
            renderMessageList();

            if (!keepSelected && state.messages.length > 0 && window.innerWidth > 960) {
                await openMessage(state.messages[0].num);
            }
        } catch (err) {
            messageListEl.innerHTML = `<div class="muted" style="padding:20px;text-align:center;font-size:12px;">${escapeHtml(err.message)}</div>`;
            showToast(err.message, { error: true });
        }
    }

    async function openMessage(num) {
        state.selectedMsgNum = num;
        renderMessageList();
        renderReader(true);

        try {
            const verboseParam = state.verbose ? '1' : '0';
            const data = await apiFetch(
                `/api/bbs/areas/${encodeURIComponent(state.activeArea)}/messages/${encodeURIComponent(num)}?verbose=${verboseParam}`
            );
            state.selectedMsg = data;

            // Update local unread indicator cleanly
            const row = state.messages.find((m) => m.num === num);
            if (row && row.status === 'N') {
                row.status = 'Y';
                state.areaUnread = Math.max(0, state.areaUnread - 1);
                const areaEntry = state.areas.find((a) => a.id === state.activeArea);
                if (areaEntry && areaEntry.unread > 0) areaEntry.unread--;
            }

            renderAreas();
            renderMessageList();
            renderReader(false);
        } catch (err) {
            state.selectedMsg = null;
            renderReader(false);
            showToast(err.message, { error: true });
        }
    }

    async function handleHoldAction(action) {
        if (!state.selectedMsgNum || !state.activeArea) return;
        try {
            await apiFetch(
                `/api/bbs/areas/${encodeURIComponent(state.activeArea)}/messages/${encodeURIComponent(state.selectedMsgNum)}/hold`,
                { method: 'POST', body: { action } }
            );
            showToast(action === 'release' ? `Released hold on #${state.selectedMsgNum}` : `Killed held msg #${state.selectedMsgNum}`);
            await loadAreas();
            await selectArea(state.activeArea);
        } catch (err) {
            showToast(err.message, { error: true });
        }
    }

    function openCompose({ mode = 'compose', title = 'Compose BBS Message', type = 'SP', to = '', cc = '', subject = '', replyToArea = '', replyToNum = null } = {}) {
        state.composeMode = mode;
        state.replyToArea = replyToArea;
        state.replyToNum = replyToNum;

        composeTitle.textContent = title;
        composeTo.value = to;
        composeCc.value = cc;
        composeSubject.value = subject;
        composeBody.value = '';

        const isSr = mode === 'sr';
        composeTypeRow.classList.toggle('hidden', isSr);
        composeTo.disabled = isSr;
        composeCc.disabled = isSr;
        composeSubject.disabled = isSr;

        if (!isSr) {
            const radio = composeForm.querySelector(`input[name="msgType"][value="${type}"]`);
            if (radio) radio.checked = true;
        }

        composeModal.classList.remove('hidden');
        (isSr ? composeBody : composeTo).focus();
    }

    function closeCompose() {
        composeModal.classList.add('hidden');
    }

    function openMoveModal() {
        if (!state.selectedMsgNum) return;
        moveTitle.textContent = `Move Message #${state.selectedMsgNum} (MM)`;
        moveTargetSelect.innerHTML = '';
        for (const a of state.areas) {
            if (a.id === state.activeArea) continue;
            const opt = document.createElement('option');
            opt.value = a.id;
            opt.textContent = a.label || a.id;
            moveTargetSelect.appendChild(opt);
        }
        moveModal.classList.remove('hidden');
    }

    function init(userInfo) {
        state.user = userInfo;

        // Mobile pane switcher
        document.querySelectorAll('.mobile-pane-btn').forEach((btn) => {
            btn.addEventListener('click', () => setMobilePane(btn.dataset.pane));
        });

        // Area scan (AF + AN + exact per-area new counts)
        const scanBtn = document.getElementById('btn-scan-new');
        scanBtn.addEventListener('click', async () => {
            scanBtn.disabled = true;
            scanBtn.textContent = 'Scanning...';
            try {
                const data = await loadAreas({ scan: true });
                if (data) {
                    const totalNew = data.totalNew || 0;
                    showToast(
                        `Scanned ${data.scannedCount || data.areas.length} areas — ${totalNew} new message${totalNew === 1 ? '' : 's'}`
                    );
                }
            } finally {
                scanBtn.disabled = false;
                scanBtn.textContent = 'Scan (AN)';
            }
        });

        // Filters
        document.querySelectorAll('.filter-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.filter = btn.dataset.mfilter;
                document.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
                if (state.activeArea) selectArea(state.activeArea);
            });
        });

        // Search & refresh
        const searchForm = document.getElementById('mail-search-form');
        const searchInput = document.getElementById('mail-search');
        searchForm.addEventListener('submit', (e) => {
            e.preventDefault();
            state.searchRaw = searchInput.value;
            if (state.activeArea) selectArea(state.activeArea);
        });
        searchInput.addEventListener('search', () => {
            if (searchInput.value === '' && state.searchRaw !== '') {
                state.searchRaw = '';
                if (state.activeArea) selectArea(state.activeArea);
            }
        });
        document.getElementById('btn-refresh-list').addEventListener('click', () => {
            if (state.activeArea) selectArea(state.activeArea);
        });

        // Reader actions
        btnToggleVerbose.addEventListener('click', () => {
            state.verbose = !state.verbose;
            if (state.selectedMsgNum) openMessage(state.selectedMsgNum);
        });

        btnReply.addEventListener('click', () => {
            const msg = state.selectedMsg;
            if (!msg) return;
            const listItem = state.messages.find((m) => m.num === msg.num);
            const from = msg.from || (listItem ? listItem.from : '');
            const subj = msg.subject || (listItem ? listItem.subject : '');
            openCompose({
                mode: 'sr',
                title: `Reply to #${msg.num} (SR ${msg.num})`,
                to: from,
                subject: /^Re:/i.test(subj) ? subj : `Re: ${subj}`,
                replyToArea: state.activeArea,
                replyToNum: msg.num
            });
        });

        btnReplyCc.addEventListener('click', () => {
            const msg = state.selectedMsg;
            if (!msg) return;
            const listItem = state.messages.find((m) => m.num === msg.num);
            const from = (msg.from || (listItem ? listItem.from : '')).split(/\s+/)[0];
            const subj = msg.subject || (listItem ? listItem.subject : '');
            openCompose({
                mode: 'compose',
                title: `Reply with CC (SC)`,
                type: 'SP',
                to: from,
                cc: msg.cc || '',
                subject: /^Re:/i.test(subj) ? subj : `Re: ${subj}`
            });
        });

        btnMove.addEventListener('click', openMoveModal);
        btnReleaseHold.addEventListener('click', () => handleHoldAction('release'));

        btnKill.addEventListener('click', async () => {
            if (!state.selectedMsgNum) return;
            try {
                const res = await apiFetch(
                    `/api/bbs/areas/${encodeURIComponent(state.activeArea)}/messages/${encodeURIComponent(state.selectedMsgNum)}`,
                    { method: 'DELETE' }
                );
                showToast(res.response || `Killed message #${state.selectedMsgNum}`);
                await selectArea(state.activeArea);
            } catch (err) {
                showToast(err.message, { error: true });
            }
        });

        btnUnkill.addEventListener('click', async () => {
            if (!state.selectedMsgNum) return;
            try {
                const res = await apiFetch(
                    `/api/bbs/areas/${encodeURIComponent(state.activeArea)}/messages/${encodeURIComponent(state.selectedMsgNum)}?unkill=1`,
                    { method: 'DELETE' }
                );
                showToast(res.response || `Un-killed message #${state.selectedMsgNum}`);
                await selectArea(state.activeArea, { keepSelected: true });
                await openMessage(state.selectedMsgNum);
            } catch (err) {
                showToast(err.message, { error: true });
            }
        });

        // Compose modal wiring
        document.getElementById('btn-open-compose').addEventListener('click', () => openCompose());
        document.getElementById('btn-close-compose').addEventListener('click', closeCompose);
        document.getElementById('btn-cancel-compose').addEventListener('click', closeCompose);

        composeForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            btnSendCompose.disabled = true;
            btnSendCompose.textContent = 'Sending...';
            try {
                let payload;
                if (state.composeMode === 'sr') {
                    payload = {
                        type: 'SR',
                        replyToArea: state.replyToArea,
                        replyToNum: state.replyToNum,
                        body: composeBody.value
                    };
                } else {
                    const checked = composeForm.querySelector('input[name="msgType"]:checked');
                    payload = {
                        type: checked ? checked.value : 'SP',
                        to: composeTo.value.trim(),
                        cc: composeCc.value.trim(),
                        subject: composeSubject.value.trim(),
                        body: composeBody.value
                    };
                }

                const res = await apiFetch('/api/bbs/messages', {
                    method: 'POST',
                    body: payload
                });
                closeCompose();
                showToast(res.response || `Sent (${res.command})`);
                await loadAreas();
                if (state.activeArea) await selectArea(state.activeArea, { keepSelected: true });
            } catch (err) {
                showToast(err.message, { error: true });
            } finally {
                btnSendCompose.disabled = false;
                btnSendCompose.textContent = 'Send via JNOS';
            }
        });

        // Move modal wiring
        document.getElementById('btn-close-move').addEventListener('click', () => moveModal.classList.add('hidden'));
        document.getElementById('btn-cancel-move').addEventListener('click', () => moveModal.classList.add('hidden'));
        moveForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const targetArea = moveTargetSelect.value;
            if (!targetArea || !state.selectedMsgNum) return;
            try {
                const res = await apiFetch(
                    `/api/bbs/areas/${encodeURIComponent(state.activeArea)}/messages/${encodeURIComponent(state.selectedMsgNum)}/move`,
                    { method: 'POST', body: { targetArea } }
                );
                moveModal.classList.add('hidden');
                showToast(res.response || `Moved #${state.selectedMsgNum} to ${targetArea}`);
                await loadAreas();
                await selectArea(state.activeArea);
            } catch (err) {
                showToast(err.message, { error: true });
            }
        });

        loadAreas({ autoSelect: true });
    }

    return {
        init,
        loadAreas
    };
})();
