'use strict';

window.JnosConversView = (function () {
    const { showToast } = window.JnosApi;

    const feedEl = document.getElementById('conv-feed');
    const whoListEl = document.getElementById('conv-who-list');
    const titleEl = document.getElementById('conv-chan-title');
    const statusPill = document.getElementById('conv-status-pill');
    const toggleBtn = document.getElementById('btn-conv-toggle');
    const formEl = document.getElementById('conv-form');
    const inputEl = document.getElementById('conv-input');
    const sendBtn = document.getElementById('btn-conv-send');
    const customForm = document.getElementById('conv-custom-chan-form');
    const customInput = document.getElementById('conv-custom-chan');
    const whoBtn = document.getElementById('btn-conv-who');

    let socket = null;
    let connected = false;
    let currentChannel = 0;
    let enabled = true;

    function formatTime(iso) {
        const d = iso ? new Date(iso) : new Date();
        return d.toTimeString().slice(0, 5);
    }

    function appendEvent(ev) {
        const row = document.createElement('div');
        const ts = `[${formatTime(ev.ts)}] `;

        if (ev.type === 'system' || ev.type === 'info') {
            row.className = 'conv-line-system';
            row.textContent = `${ts}${ev.text || ev.raw || ''}`;
        } else if (ev.type === 'private') {
            row.className = 'conv-line-private';
            const timeSpan = document.createElement('span');
            timeSpan.className = 'muted';
            timeSpan.textContent = ts;
            const callSpan = document.createElement('span');
            callSpan.className = 'conv-call';
            callSpan.textContent = `*${ev.from}* `;
            row.appendChild(timeSpan);
            row.appendChild(callSpan);
            row.appendChild(document.createTextNode(ev.text || ''));
        } else {
            const timeSpan = document.createElement('span');
            timeSpan.className = 'muted';
            timeSpan.textContent = ts;
            const callSpan = document.createElement('span');
            callSpan.className = `conv-call${ev.self ? ' self' : ''}`;
            callSpan.textContent = `<${ev.from || '?'}> `;
            row.appendChild(timeSpan);
            row.appendChild(callSpan);
            row.appendChild(document.createTextNode(ev.text || ''));
        }

        feedEl.appendChild(row);
        while (feedEl.children.length > 500) {
            feedEl.removeChild(feedEl.firstChild);
        }
        feedEl.scrollTop = feedEl.scrollHeight;
    }

    function updateChannelUi(ch) {
        currentChannel = ch;
        const known = { 0: 'General', 100: 'Packet Net', 32700: 'Local Only' };
        titleEl.textContent = `#${ch}${known[ch] ? ` ${known[ch]}` : ''} — JNOS Convers`;
        document.querySelectorAll('.chan-btn').forEach((btn) => {
            btn.classList.toggle('active', Number(btn.dataset.chan) === ch);
        });
    }

    function updateStatusUi(isConn, errorMsg) {
        connected = Boolean(isConn);
        statusPill.textContent = connected ? `Channel #${currentChannel} Live` : 'Disconnected';
        statusPill.className = `status-badge${connected ? ' status-N' : ''}`;
        toggleBtn.textContent = connected ? 'Disconnect' : 'Connect';
        inputEl.disabled = !connected;
        sendBtn.disabled = !connected;
        if (errorMsg) {
            appendEvent({ type: 'system', text: errorMsg });
        }
    }

    function renderWho(users) {
        whoListEl.innerHTML = '';
        if (!users || users.length === 0) {
            whoListEl.innerHTML = '<li class="muted">No users reported</li>';
            return;
        }
        for (const u of users) {
            const li = document.createElement('li');
            li.className = 'who-row';
            const left = document.createElement('span');
            left.textContent = u.callsign;
            const right = document.createElement('span');
            right.className = 'muted';
            right.textContent = u.via || `#${u.channel}`;
            li.appendChild(left);
            li.appendChild(right);
            whoListEl.appendChild(li);
        }
    }

    function ensureSocket() {
        if (socket) return socket;
        socket = window.io('/convers', {
            transports: ['websocket', 'polling'],
            withCredentials: true
        });

        socket.on('connect', () => {
            socket.emit('convers:connect', { channel: currentChannel });
        });

        socket.on('connect_error', (err) => {
            updateStatusUi(false, `Convers socket error: ${err.message}`);
        });

        socket.on('convers:status', (status) => {
            if (Number.isInteger(status.channel)) updateChannelUi(status.channel);
            updateStatusUi(status.connected, status.error || '');
        });

        socket.on('convers:event', (ev) => {
            appendEvent(ev);
        });

        socket.on('convers:who', (data) => {
            renderWho(data.users || []);
        });

        socket.on('convers:error', (payload) => {
            showToast(payload?.error || 'Convers error', { error: true });
        });

        socket.on('disconnect', () => {
            updateStatusUi(false);
        });

        return socket;
    }

    function connect(channel = currentChannel) {
        if (!enabled) return;
        updateChannelUi(channel);
        const s = ensureSocket();
        if (s.connected) {
            s.emit('convers:connect', { channel: currentChannel });
        } else {
            s.connect();
        }
    }

    function disconnect() {
        if (socket && socket.connected) {
            socket.emit('convers:disconnect');
        }
        updateStatusUi(false);
    }

    function onActivate() {
        if (enabled && !connected && !socket) {
            connect(currentChannel);
        }
    }

    function init(userInfo) {
        enabled = Boolean(userInfo && userInfo.conversEnabled);
        currentChannel = Number.isInteger(userInfo?.conversDefaultChannel) ? userInfo.conversDefaultChannel : 0;
        updateChannelUi(currentChannel);

        if (!enabled) {
            document.getElementById('nav-convers-btn').classList.add('hidden');
            return;
        }

        toggleBtn.addEventListener('click', () => {
            if (connected) disconnect();
            else connect(currentChannel);
        });

        document.querySelectorAll('.chan-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const ch = parseInt(btn.dataset.chan, 10);
                updateChannelUi(ch);
                if (socket && connected) {
                    socket.emit('convers:join', { channel: ch });
                } else {
                    connect(ch);
                }
            });
        });

        customForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const ch = parseInt(customInput.value, 10);
            if (!Number.isInteger(ch) || ch < 0 || ch > 32767) {
                showToast('Enter a valid channel number (0–32767).', { error: true });
                return;
            }
            customInput.value = '';
            updateChannelUi(ch);
            if (socket && connected) {
                socket.emit('convers:join', { channel: ch });
            } else {
                connect(ch);
            }
        });

        whoBtn.addEventListener('click', () => {
            if (socket && connected) socket.emit('convers:who');
        });

        formEl.addEventListener('submit', (e) => {
            e.preventDefault();
            const text = inputEl.value.trim();
            if (!text || !socket || !connected) return;
            socket.emit('convers:send', { text });
            inputEl.value = '';
        });
    }

    return {
        init,
        onActivate,
        disconnect
    };
})();
