'use strict';

const net = require('net');
const { TelnetCodec, cleanTerminalText } = require('./telnetCodec');

/**
 * Parses a single incoming line from JNOS Convers (convers.c) into a structured UI event.
 */
function parseConversLine(rawLine) {
    const line = cleanTerminalText(String(rawLine || '')).trimEnd();
    if (!line.trim()) return null;

    // System notification: "*** (13:41) n2nov signed on." or "*** n2nov switched to channel 100."
    if (line.startsWith('***')) {
        return {
            type: 'system',
            text: line.replace(/^\*{3}\s*/, '').trim(),
            raw: line
        };
    }

    // Private /msg: "*n2nov* hi there" or "<*n2nov*>: hi there"
    let m = /^<*\*([A-Za-z0-9@._-]+)\*>?:?\s+(.*)$/.exec(line);
    if (m) {
        return {
            type: 'private',
            from: m[1],
            text: m[2],
            raw: line
        };
    }

    // Standard Convers message: "<n2nov>: Afternoon all" or "<n2nov@host>: text"
    m = /^<([A-Za-z0-9@._-]+)>:?\s+(.*)$/.exec(line);
    if (m) {
        return {
            type: 'message',
            from: m[1],
            text: m[2],
            raw: line
        };
    }

    return {
        type: 'info',
        text: line,
        raw: line
    };
}

/**
 * Parses `/who` lines from JNOS Convers (ShowConfUsers) to extract callsign / host / channel.
 * Example formats:
 *   "User       Host        Via         Channel  Time   Personal"
 *   "k1ymi      k1ymi       web               0  00:05  Andrew"
 *   "n2nov      n2nov       axip0             0  01:12  Charles"
 */
function parseConversWhoLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return null;
    if (/^(?:User\s+Host|---|Total\s+users|\*\*\*)/i.test(trimmed)) return null;

    const m = /^([A-Za-z0-9-]+)\s+(\S+)\s+(\S+)\s+(\d+)\s+([\d:]+)(?:\s+(.*))?$/.exec(trimmed);
    if (m) {
        return {
            callsign: m[1].toLowerCase(),
            host: m[2],
            via: m[3],
            channel: parseInt(m[4], 10),
            time: m[5],
            personal: (m[6] || '').trim()
        };
    }

    // Quick /who format: "Channel 0: k1ymi n2nov nc2c"
    const quick = /^Channel\s+(\d+)(?:\s*\([^)]*\))?:\s*(.+)$/i.exec(trimmed);
    if (quick) {
        const channel = parseInt(quick[1], 10);
        const users = quick[2]
            .trim()
            .split(/\s+/)
            .filter((u) => /^[A-Za-z0-9@._-]+$/.test(u))
            .map((u) => ({
                callsign: u.toLowerCase(),
                host: '',
                via: '',
                channel,
                time: '',
                personal: ''
            }));
        return { quickChannel: channel, users };
    }

    return null;
}

/**
 * Sanitizes outbound Convers chat input.
 * Prevents newline injection and blocks `/name` callsign spoofing (the authenticated
 * callsign from the JNOS mailbox login is always enforced by the server).
 */
function sanitizeConversInput(raw) {
    const clean = String(raw || '').replace(/[\r\n\x00-\x1F\x7F]/g, '').trim();
    if (!clean || clean.length > 500) return { ok: false, error: 'Message must be 1–500 printable characters.' };
    if (/^\/name\b/i.test(clean)) {
        return { ok: false, error: 'Changing callsign via /name is disabled; using your authenticated callsign.' };
    }
    if (/^\/(?:bye|quit|exit)\b/i.test(clean)) {
        return { ok: false, error: 'Use Disconnect to leave Convers.' };
    }
    return { ok: true, text: clean };
}

/**
 * Attaches the `/convers` Socket.IO namespace bridging authenticated web users
 * directly to JNOS Convers (convers.c, default port 3600) without blocking
 * their JNOS Mailbox command queue.
 */
function attachConversBridge({ io, auth, config }) {
    const namespace = io.of('/convers');
    const activeBridges = new Map(); // socket.id -> { socket, tcp, callsign, channel, ... }

    namespace.use((socket, next) => {
        if (!config.jnosConversEnabled) {
            return next(new Error('Convers bridge is disabled by server configuration.'));
        }
        const session = auth.getSessionFromRequest(socket.request);
        if (!session) {
            return next(new Error('Authentication required'));
        }
        socket.bbsSession = session;
        return next();
    });

    namespace.on('connection', (socket) => {
        const session = socket.bbsSession;
        const callsign = session.callsign.toLowerCase();
        const defaultChannel = Number.isInteger(config.jnosConversDefaultChannel)
            ? config.jnosConversDefaultChannel
            : 0;

        const bridge = {
            socket,
            sessionToken: session.token,
            callsign,
            channel: defaultChannel,
            tcp: null,
            connected: false,
            closing: false,
            codec: new TelnetCodec(),
            lineBuf: '',
            whoCapture: null
        };
        activeBridges.set(socket.id, bridge);

        function closeTcp(sendBye = true) {
            if (bridge.closing) return;
            bridge.closing = true;
            bridge.connected = false;
            if (bridge.tcp && !bridge.tcp.destroyed) {
                if (sendBye) {
                    try {
                        bridge.tcp.write('/bye\r\n');
                    } catch {
                        // ignore
                    }
                }
                const sock = bridge.tcp;
                setTimeout(() => {
                    if (!sock.destroyed) sock.destroy();
                }, 200).unref();
            }
            bridge.tcp = null;
        }

        function connectConvers(channel = defaultChannel) {
            closeTcp(true);
            bridge.closing = false;
            bridge.channel = channel;
            bridge.lineBuf = '';
            bridge.codec.reset();

            const tcp = net.createConnection({
                host: config.jnosConversHost || config.jnosHost || '127.0.0.1',
                port: config.jnosConversPort || 3600
            });
            bridge.tcp = tcp;

            const connTimer = setTimeout(() => {
                if (!bridge.connected && !tcp.destroyed) {
                    tcp.destroy();
                    socket.emit('convers:status', {
                        connected: false,
                        channel: bridge.channel,
                        error: `Timed out connecting to JNOS Convers (${config.jnosConversHost}:${config.jnosConversPort})`
                    });
                }
            }, config.jnosConnectTimeoutMs || 8000);
            if (connTimer.unref) connTimer.unref();

            tcp.once('connect', () => {
                clearTimeout(connTimer);
                bridge.connected = true;
                // Identify with authenticated callsign + target channel (convers.c:3073)
                tcp.write(`/name ${callsign} ${bridge.channel}\r\n`);
                socket.emit('convers:status', {
                    connected: true,
                    callsign: session.callsign,
                    channel: bridge.channel
                });
                // Request initial /who shortly after joining
                setTimeout(() => {
                    if (bridge.connected && bridge.tcp && !bridge.tcp.destroyed) {
                        requestWho();
                    }
                }, 250).unref();
            });

            tcp.on('data', (chunk) => {
                const { text, reply } = bridge.codec.feed(chunk);
                if (reply.length > 0 && !tcp.destroyed) {
                    tcp.write(reply);
                }
                if (!text) return;

                bridge.lineBuf += text;
                let nlIdx;
                while ((nlIdx = bridge.lineBuf.indexOf('\n')) !== -1) {
                    const line = bridge.lineBuf.slice(0, nlIdx);
                    bridge.lineBuf = bridge.lineBuf.slice(nlIdx + 1);
                    handleIncomingLine(line);
                }
            });

            tcp.on('error', (err) => {
                clearTimeout(connTimer);
                bridge.connected = false;
                socket.emit('convers:status', {
                    connected: false,
                    channel: bridge.channel,
                    error: `Convers connection error: ${err.message}`
                });
            });

            tcp.on('close', () => {
                clearTimeout(connTimer);
                const wasConnected = bridge.connected;
                bridge.connected = false;
                if (wasConnected && !bridge.closing) {
                    socket.emit('convers:status', {
                        connected: false,
                        channel: bridge.channel,
                        error: 'Disconnected from JNOS Convers.'
                    });
                }
            });
        }

        function requestWho() {
            if (!bridge.connected || !bridge.tcp || bridge.tcp.destroyed) return;
            bridge.whoCapture = { users: [], timer: null };
            bridge.whoCapture.timer = setTimeout(() => {
                if (bridge.whoCapture) {
                    socket.emit('convers:who', {
                        channel: bridge.channel,
                        users: bridge.whoCapture.users
                    });
                    bridge.whoCapture = null;
                }
            }, 350);
            if (bridge.whoCapture.timer.unref) bridge.whoCapture.timer.unref();
            bridge.tcp.write('/who\r\n');
        }

        function handleIncomingLine(rawLine) {
            const trimmed = cleanTerminalText(rawLine).trim();
            if (!trimmed) return;

            if (bridge.whoCapture) {
                const parsedWho = parseConversWhoLine(trimmed);
                if (parsedWho) {
                    if (Array.isArray(parsedWho.users)) {
                        bridge.whoCapture.users.push(...parsedWho.users);
                    } else {
                        bridge.whoCapture.users.push(parsedWho);
                    }
                    return;
                }
                if (/^(?:User\s+Host|---|Total\s+users)/i.test(trimmed)) {
                    return;
                }
            }

            const event = parseConversLine(trimmed);
            if (event) {
                event.ts = new Date().toISOString();
                socket.emit('convers:event', event);

                // Refresh /who when someone signs on/off or switches channels
                if (event.type === 'system' && /signed on|signed off|switched to channel/i.test(event.text)) {
                    setTimeout(() => {
                        if (bridge.connected) requestWho();
                    }, 200).unref();
                }
            }
        }

        socket.on('convers:connect', (payload = {}) => {
            const ch = parseInt(payload?.channel, 10);
            const targetChan = Number.isInteger(ch) && ch >= 0 && ch <= 32767 ? ch : defaultChannel;
            connectConvers(targetChan);
        });

        socket.on('convers:join', (payload = {}) => {
            const ch = parseInt(payload?.channel, 10);
            if (!Number.isInteger(ch) || ch < 0 || ch > 32767) {
                socket.emit('convers:error', { error: 'Channel must be a number between 0 and 32767.' });
                return;
            }
            if (!bridge.connected || !bridge.tcp || bridge.tcp.destroyed) {
                connectConvers(ch);
                return;
            }
            bridge.channel = ch;
            bridge.tcp.write(`/channel ${ch}\r\n`);
            socket.emit('convers:status', {
                connected: true,
                callsign: session.callsign,
                channel: bridge.channel
            });
            setTimeout(() => requestWho(), 250).unref();
        });

        socket.on('convers:who', () => {
            requestWho();
        });

        socket.on('convers:send', (payload = {}) => {
            if (!bridge.connected || !bridge.tcp || bridge.tcp.destroyed) {
                socket.emit('convers:error', { error: 'Not connected to JNOS Convers.' });
                return;
            }
            const res = sanitizeConversInput(payload?.text);
            if (!res.ok) {
                socket.emit('convers:error', { error: res.error });
                return;
            }

            if (/^\/who\b/i.test(res.text)) {
                requestWho();
                return;
            }
            const chanMatch = /^\/(?:c|ch|chan|channel)\s+(\d+)$/i.exec(res.text);
            if (chanMatch) {
                const ch = parseInt(chanMatch[1], 10);
                if (ch >= 0 && ch <= 32767) {
                    bridge.channel = ch;
                    bridge.tcp.write(`/channel ${ch}\r\n`);
                    socket.emit('convers:status', {
                        connected: true,
                        callsign: session.callsign,
                        channel: bridge.channel
                    });
                    setTimeout(() => requestWho(), 250).unref();
                    return;
                }
            }

            bridge.tcp.write(`${res.text}\r\n`);

            // Echo user's own public message locally (JNOS Convers does not echo back to sender)
            if (!res.text.startsWith('/')) {
                socket.emit('convers:event', {
                    type: 'message',
                    from: callsign,
                    self: true,
                    text: res.text,
                    ts: new Date().toISOString()
                });
            }
        });

        socket.on('convers:disconnect', () => {
            closeTcp(true);
            socket.emit('convers:status', {
                connected: false,
                channel: bridge.channel
            });
        });

        socket.on('disconnect', () => {
            closeTcp(true);
            activeBridges.delete(socket.id);
        });
    });

    return {
        disconnectSession(sessionToken) {
            for (const [sockId, bridge] of activeBridges.entries()) {
                if (bridge.sessionToken === sessionToken) {
                    if (bridge.tcp && !bridge.tcp.destroyed) {
                        try {
                            bridge.tcp.write('/bye\r\n');
                        } catch {
                            // ignore
                        }
                        bridge.tcp.destroy();
                    }
                    bridge.socket.disconnect(true);
                    activeBridges.delete(sockId);
                }
            }
        },
        closeAll() {
            for (const [, bridge] of activeBridges.entries()) {
                if (bridge.tcp && !bridge.tcp.destroyed) {
                    try {
                        bridge.tcp.write('/bye\r\n');
                    } catch {
                        // ignore
                    }
                    bridge.tcp.destroy();
                }
                bridge.socket.disconnect(true);
            }
            activeBridges.clear();
        }
    };
}

module.exports = {
    parseConversLine,
    parseConversWhoLine,
    sanitizeConversInput,
    attachConversBridge
};
