'use strict';

(function () {
    const THEME_KEY = 'jnos_webbbs_theme';
    const themeSelect = document.getElementById('theme-select');
    const errorBox = document.getElementById('login-error');
    const form = document.getElementById('login-form');
    const callsignInput = document.getElementById('callsign');
    const passwordInput = document.getElementById('password');
    const submitBtn = document.getElementById('btn-submit');
    const stationHeading = document.getElementById('station-heading');

    function applyTheme(theme) {
        const safe = ['dark', 'phosphor', 'amber'].includes(theme) ? theme : 'dark';
        document.documentElement.setAttribute('data-theme', safe);
        themeSelect.value = safe;
        try {
            localStorage.setItem(THEME_KEY, safe);
        } catch {
            // ignore storage errors
        }
    }

    try {
        applyTheme(localStorage.getItem(THEME_KEY) || 'dark');
    } catch {
        applyTheme('dark');
    }

    themeSelect.addEventListener('change', () => applyTheme(themeSelect.value));

    function showError(msg) {
        if (!msg) {
            errorBox.classList.add('hidden');
            errorBox.textContent = '';
            return;
        }
        errorBox.textContent = msg;
        errorBox.classList.remove('hidden');
    }

    // Show query-param error if redirected
    const params = new URLSearchParams(window.location.search);
    const errParam = params.get('error');
    if (errParam === 'invalid') showError('Invalid callsign or JNOS password.');
    else if (errParam === 'locked') showError('Too many failed attempts. Please wait and try again.');
    else if (errParam === 'capacity') showError('Maximum concurrent Web BBS sessions reached.');
    else if (errParam === 'unreachable') showError('Unable to connect to JNOS mailbox.');

    // Fetch public station branding
    fetch('/api/public/info')
        .then((r) => (r.ok ? r.json() : null))
        .then((info) => {
            if (!info) return;
            const label = info.stationCallsign
                ? `${info.stationCallsign} ${info.stationTitle || 'JNOS Web BBS'}`
                : info.stationTitle || 'JNOS 2.0r Web BBS';
            stationHeading.textContent = label;
            document.title = `${label} — Login`;
        })
        .catch(() => {});

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        showError('');
        const callsign = callsignInput.value.trim().toUpperCase();
        const password = passwordInput.value;
        if (!callsign || !password) {
            showError('Callsign and password are required.');
            return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Authenticating with JNOS...';

        try {
            const resp = await fetch('/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json'
                },
                body: JSON.stringify({ callsign, password })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                showError(data.error || 'Authentication failed.');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Connect to JNOS Mailbox';
                passwordInput.select();
                return;
            }
            window.location.replace('/');
        } catch {
            showError('Network error while connecting to Web BBS server.');
            submitBtn.disabled = false;
            submitBtn.textContent = 'Connect to JNOS Mailbox';
        }
    });
})();
