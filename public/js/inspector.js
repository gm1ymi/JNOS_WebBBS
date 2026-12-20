'use strict';

window.JnosInspector = (function () {
    const drawer = document.getElementById('protocol-inspector');
    const logBox = document.getElementById('protocol-log');
    const toggleBtn = document.getElementById('btn-toggle-inspector');
    const refreshBtn = document.getElementById('btn-refresh-proto');
    const clearBtn = document.getElementById('btn-clear-proto');
    const rawForm = document.getElementById('raw-cmd-form');
    const rawInput = document.getElementById('raw-cmd-input');

    let isOpen = false;
    let pendingTimer = null;

    function renderEntries(entries) {
        logBox.innerHTML = '';
        if (!entries || entries.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'muted';
            empty.textContent = 'No JNOS broker traffic logged yet.';
            logBox.appendChild(empty);
            return;
        }
        for (const item of entries) {
            const row = document.createElement('div');
            const dir = item.dir || 'RX';
            row.className = dir === 'TX' ? 'proto-tx' : dir === 'SYS' ? 'proto-sys' : 'proto-rx';
            const time = item.ts ? item.ts.slice(11, 19) : '';
            row.textContent = `[${time} ${dir}] ${item.text}`;
            logBox.appendChild(row);
        }
        logBox.scrollTop = logBox.scrollHeight;
    }

    async function refresh() {
        if (!isOpen) return;
        try {
            const resp = await fetch('/api/bbs/protocol-log', {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' }
            });
            if (!resp.ok) return;
            const data = await resp.json();
            renderEntries(data.entries || []);
        } catch {
            // ignore transient polling errors
        }
    }

    function notifyActivity() {
        if (!isOpen) return;
        clearTimeout(pendingTimer);
        pendingTimer = setTimeout(refresh, 150);
    }

    function init(userInfo) {
        if (userInfo && userInfo.allowRawTerminal) {
            rawForm.classList.remove('hidden');
        }

        toggleBtn.addEventListener('click', () => {
            isOpen = !isOpen;
            drawer.classList.toggle('hidden', !isOpen);
            if (isOpen) refresh();
        });

        refreshBtn.addEventListener('click', () => refresh());

        clearBtn.addEventListener('click', async () => {
            try {
                await window.JnosApi.apiFetch('/api/bbs/protocol-log', { method: 'DELETE' });
                renderEntries([]);
            } catch (err) {
                window.JnosApi.showToast(err.message, { error: true });
            }
        });

        rawForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const cmd = rawInput.value.trim();
            if (!cmd) return;
            rawInput.value = '';
            try {
                const res = await window.JnosApi.apiFetch('/api/bbs/raw', {
                    method: 'POST',
                    body: { command: cmd }
                });
                window.JnosApi.showToast(`Ran "${res.command}"`);
                await refresh();
                if (res.output) {
                    const pre = document.createElement('div');
                    pre.className = 'proto-rx';
                    pre.style.whiteSpace = 'pre-wrap';
                    pre.textContent = res.output;
                    logBox.appendChild(pre);
                    logBox.scrollTop = logBox.scrollHeight;
                }
            } catch (err) {
                window.JnosApi.showToast(err.message, { error: true });
            }
        });
    }

    return {
        init,
        refresh,
        notifyActivity
    };
})();
