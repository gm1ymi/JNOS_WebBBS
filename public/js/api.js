'use strict';

window.JnosApi = (function () {
    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatBytes(bytes) {
        const n = Number(bytes);
        if (!Number.isFinite(n) || n < 0) return '-';
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    let toastTimer = null;
    function showToast(message, { error = false, duration = 3500 } = {}) {
        const el = document.getElementById('toast');
        if (!el) return;
        el.textContent = String(message || '');
        el.classList.toggle('error', Boolean(error));
        el.classList.remove('hidden');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            el.classList.add('hidden');
        }, duration);
    }

    async function apiFetch(url, options = {}) {
        const headers = {
            Accept: 'application/json',
            ...(options.headers || {})
        };
        if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
            headers['Content-Type'] = 'application/json';
            options = { ...options, body: JSON.stringify(options.body) };
        }

        const resp = await fetch(url, {
            credentials: 'same-origin',
            ...options,
            headers
        });

        if (resp.status === 401) {
            window.location.replace('/login');
            throw new Error('Session expired. Redirecting to login...');
        }

        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            const err = new Error(data.error || `Request failed (${resp.status})`);
            err.status = resp.status;
            err.code = data.code || '';
            throw err;
        }

        // Notify protocol inspector drawer if open
        if (window.JnosInspector && typeof window.JnosInspector.notifyActivity === 'function') {
            window.JnosInspector.notifyActivity();
        }
        return data;
    }

    return {
        escapeHtml,
        formatBytes,
        showToast,
        apiFetch
    };
})();
