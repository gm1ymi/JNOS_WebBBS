'use strict';

(async function () {
    const { apiFetch, showToast } = window.JnosApi;

    const THEME_KEY = 'jnos_webbbs_theme';
    const themeSelect = document.getElementById('theme-select');
    const brandTitle = document.getElementById('brand-title');
    const userCallsignEl = document.getElementById('user-callsign');
    const sysopBadge = document.getElementById('user-sysop-badge');
    const opsLink = document.getElementById('nav-ops-link');
    const metaPromptMode = document.getElementById('meta-prompt-mode');
    const metaSessionCount = document.getElementById('meta-session-count');
    const logoutBtn = document.getElementById('btn-logout');

    function applyTheme(theme) {
        const safe = ['dark', 'phosphor', 'amber'].includes(theme) ? theme : 'dark';
        document.documentElement.setAttribute('data-theme', safe);
        themeSelect.value = safe;
        try {
            localStorage.setItem(THEME_KEY, safe);
        } catch {
            // ignore
        }
    }

    try {
        applyTheme(localStorage.getItem(THEME_KEY) || 'dark');
    } catch {
        applyTheme('dark');
    }
    themeSelect.addEventListener('change', () => applyTheme(themeSelect.value));

    // Navigation view switching
    function switchView(target) {
        document.querySelectorAll('.view-section').forEach((sec) => {
            sec.classList.toggle('hidden', sec.id !== `view-${target}`);
        });
        document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.view === target);
        });

        if (target === 'convers') window.JnosConversView.onActivate();
        if (target === 'files') window.JnosFilesView.onActivate();
        if (target === 'tools') window.JnosToolsView.onActivate();
    }

    document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
        btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Clean Bye (B) logout
    logoutBtn.addEventListener('click', async () => {
        logoutBtn.disabled = true;
        try {
            window.JnosConversView.disconnect();
            await fetch('/logout', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { Accept: 'application/json' }
            });
        } catch {
            // proceed to login page regardless
        }
        window.location.replace('/login');
    });

    // Close modals with Escape
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
        }
    });

    // Bootstrap authenticated session
    try {
        const me = await apiFetch('/api/bbs/me');

        const titleLabel = me.stationCallsign
            ? `${me.stationCallsign} ${me.stationTitle || 'JNOS 2.0r'}`
            : me.stationTitle || 'JNOS 2.0r Web BBS';
        brandTitle.textContent = titleLabel;
        document.title = `${titleLabel} — ${me.callsign}`;

        userCallsignEl.textContent = me.callsign;
        sysopBadge.classList.toggle('hidden', !me.isSysop);

        if (me.isSysop && me.opsDashboardUrl) {
            opsLink.href = me.opsDashboardUrl;
            opsLink.classList.remove('hidden');
        }

        metaPromptMode.textContent = me.normalized ? 'XM 0 / XA / X' : 'XM 0';
        metaSessionCount.textContent = `${me.activeSessions} / ${me.maxSessions}`;

        window.JnosInspector.init(me);
        window.JnosMailView.init(me);
        window.JnosConversView.init(me);
        window.JnosFilesView.init();
        window.JnosToolsView.init();
    } catch (err) {
        showToast(err.message || 'Failed to initialize Web BBS session.', { error: true });
    }
})();
