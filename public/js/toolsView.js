'use strict';

window.JnosToolsView = (function () {
    const { apiFetch, showToast } = window.JnosApi;

    const wpForm = document.getElementById('wp-form');
    const wpInput = document.getElementById('wp-input');
    const wpResult = document.getElementById('wp-result');
    const stationInfoOut = document.getElementById('station-info-output');
    const loadInfoBtn = document.getElementById('btn-load-info');
    const toolOut = document.getElementById('tool-output');
    const pingForm = document.getElementById('ping-form');
    const pingInput = document.getElementById('ping-input');
    const fingerForm = document.getElementById('finger-form');
    const fingerInput = document.getElementById('finger-input');

    let infoLoaded = false;

    async function loadStationInfo() {
        stationInfoOut.textContent = 'Running JNOS Info (I)...';
        try {
            const data = await apiFetch('/api/bbs/tools/info');
            infoLoaded = true;
            stationInfoOut.textContent = data.output || '(no info.hlp output)';
        } catch (err) {
            stationInfoOut.textContent = err.message;
        }
    }

    async function runTool(tool, arg = '') {
        toolOut.textContent = `Running ${tool.toUpperCase()}${arg ? ` ${arg}` : ''} via JNOS broker...`;
        try {
            const qs = arg ? `?arg=${encodeURIComponent(arg)}` : '';
            const data = await apiFetch(`/api/bbs/tools/${encodeURIComponent(tool)}${qs}`);
            toolOut.textContent = data.output || `(no output from ${data.command})`;
        } catch (err) {
            toolOut.textContent = err.message;
            showToast(err.message, { error: true });
        }
    }

    function onActivate() {
        if (!infoLoaded) loadStationInfo();
    }

    function init() {
        loadInfoBtn.addEventListener('click', loadStationInfo);

        wpForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const call = wpInput.value.trim().toUpperCase();
            if (!call) return;
            wpResult.textContent = `Querying JNOS Whitepages for ${call}...`;
            try {
                const data = await apiFetch(`/api/bbs/tools/wp?arg=${encodeURIComponent(call)}`);
                wpResult.textContent = data.output || 'No whitepages entry found.';
            } catch (err) {
                wpResult.textContent = err.message;
                showToast(err.message, { error: true });
            }
        });

        document.querySelectorAll('.tool-btn').forEach((btn) => {
            btn.addEventListener('click', () => runTool(btn.dataset.tool));
        });

        pingForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const host = pingInput.value.trim();
            if (!host) return;
            runTool('ping', host);
        });

        fingerForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const target = fingerInput.value.trim();
            runTool('finger', target);
        });
    }

    return {
        init,
        onActivate
    };
})();
