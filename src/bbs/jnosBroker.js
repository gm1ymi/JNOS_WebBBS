'use strict';

const net = require('net');
const crypto = require('crypto');
const {
    TelnetCodec,
    cleanTerminalText,
    isLoginPrompt,
    isPasswordPrompt,
    isMfaPrompt,
    isLoginFailed,
    parseCommandPrompt,
    isSubjectPrompt,
    isCcPrompt,
    isEnterMessagePrompt,
    isReleaseHoldPrompt,
    isSendQueryPrompt,
    isMoveConfirmPrompt,
    isMorePrompt
} = require('./telnetCodec');
const {
    sanitizeSingleLineArg,
    sanitizeFilename,
    sanitizeRecipient,
    sanitizeCcList,
    sanitizeSubject,
    sanitizeMessageBody,
    parseAreaList,
    parseAreaSummary,
    parseMessageList,
    parseMessageBody,
    parseFileListing,
    uudecode,
    parseWhitepages
} = require('./bbsParsers');

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB defensive cap per command
const MAX_PROTOCOL_LOG_ENTRIES = 150;

const ALLOWLISTED_TOOLS = Object.freeze({
    info: { cmd: 'I', takesArg: false },
    help: { cmd: '?', takesArg: false },
    wp: { cmd: 'WP', takesArg: true, argRequired: true, argPattern: /^[A-Za-z0-9*?._@-]{2,40}$/ },
    jheard: { cmd: 'J', takesArg: false },
    nodes: { cmd: 'N', takesArg: true, argRequired: false, argPattern: /^[A-Za-z0-9*-]{1,16}$/ },
    ports: { cmd: 'P', takesArg: false },
    users: { cmd: 'M', takesArg: false },
    iheard: { cmd: 'IH', takesArg: false },
    nroutes: { cmd: 'NR', takesArg: false },
    ping: { cmd: 'PI', takesArg: true, argRequired: true, argPattern: /^[A-Za-z0-9.-]{1,80}$/ },
    finger: { cmd: 'F', takesArg: true, argRequired: false, argPattern: /^[A-Za-z0-9._@-]{1,80}$/ }
});

class JnosBrokerError extends Error {
    constructor(message, code = 'BROKER_ERROR', statusCode = 500) {
        super(message);
        this.name = 'JnosBrokerError';
        this.code = code;
        this.statusCode = statusCode;
    }
}

/**
 * Single authenticated per-user TCP session to JNOS 2.0r Mailbox.
 * Serializes all commands through an internal FIFO queue so concurrent
 * HTTP requests never interleave on the TCP socket.
 */
class JnosSession {
    constructor({
        id,
        callsign,
        isSysop = false,
        host,
        port,
        connectTimeoutMs = 8000,
        commandTimeoutMs = 15000,
        onClose = null
    }) {
        this.id = id || crypto.randomBytes(16).toString('hex');
        this.callsign = String(callsign).trim().toUpperCase();
        this.jnosUser = this.callsign.toLowerCase();
        this.isSysop = Boolean(isSysop);
        this.host = host;
        this.port = port;
        this.connectTimeoutMs = connectTimeoutMs;
        this.commandTimeoutMs = commandTimeoutMs;
        this._onClose = onClose;

        this.socket = null;
        this.codec = new TelnetCodec();
        this.connected = false;
        this.closing = false;
        this.normalized = false;
        this.currentArea = this.jnosUser;
        this.currentMsg = 0;
        this.welcomeBanner = '';
        this.createdAt = Date.now();
        this.lastActivityAt = Date.now();

        this._buffer = '';
        this._waiter = null;
        this._queue = Promise.resolve();
        this._protocolLog = [];
    }

    _logProto(dir, text) {
        const entry = {
            ts: new Date().toISOString(),
            dir,
            text: String(text).slice(0, 300)
        };
        this._protocolLog.push(entry);
        if (this._protocolLog.length > MAX_PROTOCOL_LOG_ENTRIES) {
            this._protocolLog.shift();
        }
    }

    getProtocolLog() {
        return this._protocolLog.slice();
    }

    clearProtocolLog() {
        this._protocolLog = [];
    }

    _touch() {
        this.lastActivityAt = Date.now();
    }

    /**
     * Connects to JNOS TCP mailbox, authenticates via login:/Password:,
     * and normalizes the session with XM 0, XA (if needed), and X (if needed).
     */
    async connectAndLogin(password) {
        await this._openSocket();

        try {
            // 1. Wait for JNOS login prompt
            const loginPromptRes = await this._waitFor((buf) => {
                if (isLoginPrompt(buf)) return { type: 'login', text: buf };
                if (isLoginFailed(buf)) return { type: 'failed', text: buf };
                return null;
            }, this.connectTimeoutMs);

            if (loginPromptRes.type === 'failed') {
                throw new JnosBrokerError('JNOS rejected connection before login.', 'AUTH_FAILED', 401);
            }

            // 2. Send callsign
            this._writeLine(this.jnosUser, `login: ${this.jnosUser}`);

            // 3. Wait for Password prompt (or direct command prompt / failure)
            const afterUser = await this._waitFor((buf) => {
                if (isPasswordPrompt(buf)) return { type: 'password', text: buf };
                if (isLoginFailed(buf)) return { type: 'failed', text: buf };
                const prompt = parseCommandPrompt(buf, { strict: false });
                if (prompt) return { type: 'prompt', prompt, text: buf };
                return null;
            }, this.connectTimeoutMs);

            if (afterUser.type === 'failed') {
                throw new JnosBrokerError('Invalid callsign or access denied by JNOS.', 'AUTH_FAILED', 401);
            }

            let initialPrompt = afterUser.type === 'prompt' ? afterUser.prompt : null;

            if (afterUser.type === 'password') {
                // Send password (NEVER log raw password in protocol log!)
                this._writeLine(String(password ?? ''), 'Password: ********');

                const afterPass = await this._waitFor((buf) => {
                    if (isLoginFailed(buf) || isLoginPrompt(buf)) {
                        return { type: 'failed', text: buf };
                    }
                    if (isMfaPrompt(buf)) {
                        return { type: 'mfa', text: buf };
                    }
                    const prompt = parseCommandPrompt(buf, { strict: false });
                    if (prompt) return { type: 'prompt', prompt, text: buf };
                    return null;
                }, this.connectTimeoutMs);

                if (afterPass.type === 'failed') {
                    throw new JnosBrokerError('Login incorrect (verified against JNOS ftpusers).', 'AUTH_FAILED', 401);
                }
                if (afterPass.type === 'mfa') {
                    throw new JnosBrokerError(
                        'JNOS requires J2MFA authentication which is not enabled in this broker configuration.',
                        'MFA_REQUIRED',
                        403
                    );
                }
                initialPrompt = afterPass.prompt;
            }

            this.welcomeBanner = cleanTerminalText(initialPrompt.body || '').trim();
            if (initialPrompt.area) this.currentArea = initialPrompt.area.toLowerCase();
            if (Number.isFinite(initialPrompt.currentMsg)) this.currentMsg = initialPrompt.currentMsg;

            this._logProto('RX', `Authenticated as ${this.callsign} (${initialPrompt.prompt})`);

            // 4. Session normalization:
            //    - Always disable -more- pagination (`XM 0`)
            //    - Only toggle `XA` if `Area:` prefix is NOT already active (XA toggles MBX_AREA!)
            //    - Only toggle `X` if Expert prompt `(#N) >` is NOT already active (X toggles MBX_EXPERT!)
            let promptState = initialPrompt;
            promptState = await this._sendRawAndWaitPrompt('XM 0', { strict: false, logText: 'XM 0 (disable -more-)' });

            if (!promptState.hasAreaPrefix) {
                promptState = await this._sendRawAndWaitPrompt('XA', { strict: false, logText: 'XA (enable Area: prompt)' });
            }

            if (!promptState.isExpert) {
                promptState = await this._sendRawAndWaitPrompt('X', { strict: false, logText: 'X (enable compact prompt)' });
            }

            this.normalized = Boolean(promptState.hasAreaPrefix && promptState.isExpert);
            if (promptState.area) this.currentArea = promptState.area.toLowerCase();
            if (Number.isFinite(promptState.currentMsg)) this.currentMsg = promptState.currentMsg;

            this._logProto('RX', promptState.prompt || `Area: ${this.currentArea} (#${this.currentMsg}) >`);
            this._touch();
            return this;
        } catch (err) {
            this._destroySocket();
            throw err;
        }
    }

    _openSocket() {
        return new Promise((resolve, reject) => {
            const socket = net.createConnection({ host: this.host, port: this.port });
            this.socket = socket;
            let settled = false;

            const connectTimer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    socket.destroy();
                    reject(
                        new JnosBrokerError(
                            `Timed out connecting to JNOS mailbox at ${this.host}:${this.port}`,
                            'ETIMEDOUT',
                            504
                        )
                    );
                }
            }, this.connectTimeoutMs);
            if (connectTimer.unref) connectTimer.unref();

            socket.once('connect', () => {
                if (!settled) {
                    settled = true;
                    clearTimeout(connectTimer);
                    this.connected = true;
                    this._logProto('SYS', `Connected to JNOS mailbox ${this.host}:${this.port}`);
                    resolve();
                }
            });

            socket.on('data', (chunk) => {
                this._handleData(chunk);
            });

            socket.on('error', (err) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(connectTimer);
                    reject(
                        new JnosBrokerError(
                            `Cannot connect to JNOS mailbox (${this.host}:${this.port}): ${err.message}`,
                            err.code || 'ECONNREFUSED',
                            502
                        )
                    );
                } else {
                    this._failWaiter(
                        new JnosBrokerError(`JNOS socket error: ${err.message}`, err.code || 'SOCKET_ERROR', 502)
                    );
                }
            });

            socket.on('close', () => {
                this.connected = false;
                if (!settled) {
                    settled = true;
                    clearTimeout(connectTimer);
                    reject(new JnosBrokerError('JNOS closed connection during handshake.', 'DISCONNECTED', 502));
                } else if (!this.closing) {
                    this._failWaiter(
                        new JnosBrokerError('JNOS mailbox session closed unexpectedly.', 'DISCONNECTED', 502)
                    );
                }
                if (typeof this._onClose === 'function') {
                    this._onClose(this);
                }
            });
        });
    }

    _handleData(chunk) {
        const { text, reply } = this.codec.feed(chunk);
        if (reply.length > 0 && this.socket && !this.socket.destroyed) {
            this.socket.write(reply);
        }
        if (text) {
            this._buffer += text;
            if (this._buffer.length > MAX_RESPONSE_BYTES) {
                this._buffer = this._buffer.slice(-MAX_RESPONSE_BYTES);
            }
            this._checkWaiter();
        }
    }

    _waitFor(matcher, timeoutMs = this.commandTimeoutMs) {
        return new Promise((resolve, reject) => {
            if (!this.connected || !this.socket || this.socket.destroyed) {
                return reject(new JnosBrokerError('JNOS session is not connected.', 'DISCONNECTED', 502));
            }
            if (this._waiter) {
                return reject(new JnosBrokerError('Concurrent wait on JNOS socket.', 'INTERNAL_ERROR', 500));
            }

            const timer = setTimeout(() => {
                const preview = cleanTerminalText(this._buffer).slice(-160).replace(/\n/g, '\\n');
                this._waiter = null;
                this._buffer = '';
                reject(
                    new JnosBrokerError(
                        `Timed out waiting for JNOS response (tail: "${preview}")`,
                        'ETIMEDOUT',
                        504
                    )
                );
            }, timeoutMs);
            if (timer.unref) timer.unref();

            this._waiter = { matcher, resolve, reject, timer };
            // Check immediately in case data already arrived in buffer
            this._checkWaiter();
        });
    }

    _checkWaiter() {
        if (!this._waiter) return;
        const { matcher, resolve, timer } = this._waiter;
        const matched = matcher(this._buffer);
        if (matched) {
            clearTimeout(timer);
            this._waiter = null;
            this._buffer = '';
            resolve(matched);
        }
    }

    _failWaiter(err) {
        if (!this._waiter) return;
        const { reject, timer } = this._waiter;
        clearTimeout(timer);
        this._waiter = null;
        this._buffer = '';
        reject(err);
    }

    _writeRaw(data, logText = null) {
        if (!this.connected || !this.socket || this.socket.destroyed) {
            throw new JnosBrokerError('JNOS session is disconnected.', 'DISCONNECTED', 502);
        }
        if (logText !== null) {
            this._logProto('TX', logText);
        }
        this.socket.write(data);
    }

    _writeLine(line, logText = line) {
        this._writeRaw(`${line}\r\n`, logText);
    }

    _enqueue(fn) {
        const task = this._queue.then(() => {
            this._touch();
            return fn();
        });
        // Keep queue chain healthy even if one task throws
        this._queue = task.catch(() => {});
        return task;
    }

    async _sendRawAndWaitPrompt(cmd, { strict = this.normalized, logText = cmd, timeoutMs = this.commandTimeoutMs } = {}) {
        this._buffer = '';
        this._writeLine(cmd, logText);

        let accumulated = '';
        while (true) {
            const res = await this._waitFor((buf) => {
                const prompt = parseCommandPrompt(buf, { strict });
                if (prompt) return { type: 'prompt', prompt };
                if (isMorePrompt(buf)) return { type: 'more', text: buf };
                return null;
            }, timeoutMs);

            if (res.type === 'more') {
                accumulated += res.text.replace(/--More--\s*$|More\?\s*\(y\/n\)\s*$/i, '');
                this._writeRaw(' ');
                continue;
            }

            const body = cleanTerminalText(accumulated + res.prompt.body);
            if (res.prompt.area) this.currentArea = res.prompt.area.toLowerCase();
            if (Number.isFinite(res.prompt.currentMsg)) this.currentMsg = res.prompt.currentMsg;

            return {
                ...res.prompt,
                body
            };
        }
    }

    /**
     * Ensures the JNOS session is currently positioned in `area`.
     */
    async _selectAreaInternal(area, { force = false } = {}) {
        const safeArea = sanitizeSingleLineArg(area, { maxLength: 32, pattern: /^[A-Za-z0-9._/-]+$/ });
        if (!safeArea) {
            throw new JnosBrokerError('Invalid area name.', 'VALIDATION', 400);
        }
        const normalizedArea = safeArea.toLowerCase();
        if (!force && this.currentArea === normalizedArea) {
            return { area: this.currentArea, switched: false, summary: null };
        }

        const res = await this._sendRawAndWaitPrompt(`A ${normalizedArea}`);
        const summary = parseAreaSummary(res.body);
        if (summary.error) {
            this._logProto('RX', summary.error);
            throw new JnosBrokerError(summary.error, 'AREA_NOT_FOUND', 404);
        }
        this._logProto('RX', `${this.currentArea}: ${summary.total} messages - ${summary.unread} new`);
        return { area: this.currentArea, switched: true, summary, raw: res.body };
    }

    // ==================== HIGH-LEVEL BBS OPERATIONS ====================

    /**
     * Lists areas via `AF` + `AN`.
     * Because JNOS 2.0r `AN` (`listnewmail()` in mboxcmd.c:1076-1116) prints only area names
     * without numeric counts, we probe exact `total` and `new` counts via `A <area>`
     * (which is read-only and does NOT advance `users.dat` / `.usr` `lastread` pointers):
     *   - Default (`scan: false`): probes private mailbox, `hold`, current area, and areas flagged by `AN`.
     *   - Full scan (`scan: true`, triggered by "Scan (AN)"): probes EVERY area in `AF` to get exact
     *     new bulletin counts across the entire BBS, then restores the user's original area.
     */
    listAreas({ scan = false } = {}) {
        return this._enqueue(async () => {
            const originalArea = this.currentArea;
            const af = await this._sendRawAndWaitPrompt('AF');
            const an = await this._sendRawAndWaitPrompt('AN');
            const parsed = parseAreaList(af.body, an.body, this.callsign);

            // Ensure private mailbox is always first, then hold, then alphabetical
            parsed.areas.sort((a, b) => {
                if (a.type === 'private' && b.type !== 'private') return -1;
                if (b.type === 'private' && a.type !== 'private') return 1;
                if (a.type === 'hold' && b.type !== 'hold') return -1;
                if (b.type === 'hold' && a.type !== 'hold') return 1;
                return a.id.localeCompare(b.id);
            });

            // Determine which areas to probe for exact JNOS `nmsgs` / `newmsgs` counts
            const toProbe = parsed.areas.filter(
                (a) =>
                    scan ||
                    a.type === 'private' ||
                    a.type === 'hold' ||
                    a.id === originalArea ||
                    a.flaggedNew
            );

            let scannedCount = 0;
            for (const area of toProbe) {
                const safeArea = sanitizeSingleLineArg(area.id, {
                    maxLength: 32,
                    pattern: /^[A-Za-z0-9._/-]+$/
                });
                if (!safeArea) continue;
                try {
                    const res = await this._sendRawAndWaitPrompt(`A ${safeArea.toLowerCase()}`);
                    const summary = parseAreaSummary(res.body);
                    if (!summary.error) {
                        area.total = summary.total;
                        area.unread = summary.unread;
                        area.flaggedNew = summary.unread > 0;
                        scannedCount++;
                    }
                } catch {
                    // Skip unreadable/restricted area without failing the full area list
                }
            }

            // Restore the user's previously active area so subsequent commands stay consistent
            if (originalArea && this.currentArea !== originalArea) {
                const safeOrig = sanitizeSingleLineArg(originalArea, {
                    maxLength: 32,
                    pattern: /^[A-Za-z0-9._/-]+$/
                });
                if (safeOrig) {
                    await this._sendRawAndWaitPrompt(`A ${safeOrig.toLowerCase()}`).catch(() => {});
                }
            }

            const totalNew = parsed.areas.reduce((sum, a) => sum + (a.unread || 0), 0);
            this._logProto(
                'RX',
                `Loaded ${parsed.areas.length} areas (probed ${scannedCount}, ${totalNew} new, active: ${this.currentArea})`
            );
            return {
                currentArea: this.currentArea,
                scanned: Boolean(scan),
                scannedCount,
                totalNew,
                areas: parsed.areas
            };
        });
    }

    listMessages(area, { filter = 'all', q = '', from = '', to = '' } = {}) {
        return this._enqueue(async () => {
            await this._selectAreaInternal(area, { force: true });

            let cmd = 'LA';
            const cleanQ = q ? sanitizeSingleLineArg(q, { maxLength: 60, pattern: /^[\x20-\x7E]+$/ }) : null;
            const cleanFrom = from ? sanitizeSingleLineArg(from, { maxLength: 40 }) : null;
            const cleanTo = to ? sanitizeSingleLineArg(to, { maxLength: 40 }) : null;

            if (cleanFrom) {
                cmd = `L< ${cleanFrom}`;
            } else if (cleanTo) {
                cmd = `L> ${cleanTo}`;
            } else if (cleanQ) {
                cmd = `LS ${cleanQ}`;
            } else if (filter === 'held') {
                cmd = 'LH';
            } else if (filter === 'new' || filter === 'unread') {
                cmd = 'L';
            }

            const res = await this._sendRawAndWaitPrompt(cmd);
            const parsed = parseMessageList(res.body);
            // Reverse newest-first for modern webmail UX while preserving exact JNOS message numbers
            parsed.messages.sort((a, b) => b.num - a.num);

            this._logProto('RX', `${this.currentArea}: listed ${parsed.messages.length} msg(s) via ${cmd}`);
            return {
                area: this.currentArea,
                total: parsed.total,
                unread: parsed.unread,
                messages: parsed.messages
            };
        });
    }

    readMessage(area, num, { verbose = false, holdAction = null } = {}) {
        return this._enqueue(async () => {
            const msgNum = parseInt(num, 10);
            if (!Number.isInteger(msgNum) || msgNum < 1) {
                throw new JnosBrokerError('Invalid message number.', 'VALIDATION', 400);
            }
            if (holdAction && !['release', 'kill'].includes(holdAction)) {
                throw new JnosBrokerError('Invalid hold action (expected release or kill).', 'VALIDATION', 400);
            }

            await this._selectAreaInternal(area);
            const cmd = `${verbose ? 'V' : 'R'} ${msgNum}`;
            this._buffer = '';
            this._writeLine(cmd);

            let collectedBody = '';
            let holdPrompted = false;
            let holdOutcome = null;

            while (true) {
                const res = await this._waitFor((buf) => {
                    if (isReleaseHoldPrompt(buf)) return { type: 'hold', text: buf };
                    if (isMorePrompt(buf)) return { type: 'more', text: buf };
                    const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                    if (prompt) return { type: 'prompt', prompt };
                    return null;
                });

                if (res.type === 'more') {
                    collectedBody += res.text.replace(/--More--\s*$|More\?\s*\(y\/n\)\s*$/i, '');
                    this._writeRaw(' ');
                    continue;
                }

                if (res.type === 'hold') {
                    holdPrompted = true;
                    collectedBody += res.text.replace(/Release Msg Hold\?\s*\(y\/n\/k\)\s*:\s*$/i, '');
                    const key = holdAction === 'release' ? 'y' : holdAction === 'kill' ? 'k' : 'n';
                    holdOutcome = holdAction || 'kept_held';
                    // JNOS tkeywait() reads a single char (bmutil.c:1717-1748)
                    this._writeRaw(key, `Release Msg Hold? (y/n/k): ${key}`);
                    continue;
                }

                collectedBody += res.prompt.body;
                if (res.prompt.area) this.currentArea = res.prompt.area.toLowerCase();
                if (Number.isFinite(res.prompt.currentMsg)) this.currentMsg = res.prompt.currentMsg;
                break;
            }

            const cleaned = cleanTerminalText(collectedBody);
            const parsed = parseMessageBody(cleaned, { verbose });
            if (parsed.error) {
                this._logProto('RX', parsed.error);
                throw new JnosBrokerError(parsed.error, 'MSG_NOT_FOUND', 404);
            }

            // If we just released/killed the hold, reflect updated state
            if (holdAction === 'release') parsed.held = false;
            if (holdAction === 'kill') parsed.deleted = true;

            this._logProto(
                'RX',
                `Message #${parsed.num || msgNum} (${parsed.body.length} chars${holdPrompted ? `, hold=${holdOutcome}` : ''})`
            );

            return {
                area: this.currentArea,
                ...parsed,
                holdPrompted,
                holdOutcome
            };
        });
    }

    sendMessage({ type = 'SP', to = '', cc = '', subject = '', body = '', replyToArea = '', replyToNum = null } = {}) {
        return this._enqueue(async () => {
            const upperType = String(type || 'SP').trim().toUpperCase();
            if (!['SP', 'SB', 'ST', 'SC', 'SR'].includes(upperType)) {
                throw new JnosBrokerError('Invalid send command type (allowed: SP, SB, ST, SC, SR).', 'VALIDATION', 400);
            }

            const safeLines = sanitizeMessageBody(body);
            if (!safeLines.some((l) => l.trim().length > 0)) {
                throw new JnosBrokerError('Message body cannot be empty.', 'VALIDATION', 400);
            }

            let cmd = '';
            let safeSubject = '';
            let safeCc = '';

            if (upperType === 'SR') {
                const msgNum = parseInt(replyToNum, 10);
                if (!replyToArea || !Number.isInteger(msgNum) || msgNum < 1) {
                    throw new JnosBrokerError('SR reply requires replyToArea and replyToNum.', 'VALIDATION', 400);
                }
                await this._selectAreaInternal(replyToArea);
                cmd = `SR ${msgNum}`;
            } else {
                const safeTo = sanitizeRecipient(to);
                if (!safeTo) {
                    throw new JnosBrokerError('Invalid recipient address.', 'VALIDATION', 400);
                }
                safeSubject = sanitizeSubject(subject);
                if (!safeSubject) {
                    throw new JnosBrokerError('Subject is required.', 'VALIDATION', 400);
                }
                if (cc && String(cc).trim()) {
                    safeCc = sanitizeCcList(cc);
                    if (safeCc === null) {
                        throw new JnosBrokerError('Invalid Cc recipient address.', 'VALIDATION', 400);
                    }
                }
                // If Cc is provided, automatically upgrade to SC (JNOS mboxmail.c:1859)
                const effectiveType = safeCc ? 'SC' : upperType;
                cmd = `${effectiveType} ${safeTo}`;
            }

            this._buffer = '';
            this._writeLine(cmd);

            // Step through JNOS send state machine: [Cc:] -> [Subject:] -> Enter message.
            let step = await this._waitFor((buf) => {
                if (isCcPrompt(buf)) return { type: 'cc', text: buf };
                if (isSubjectPrompt(buf)) return { type: 'subject', text: buf };
                if (isEnterMessagePrompt(buf)) return { type: 'enter', text: buf };
                const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                if (prompt) return { type: 'error_prompt', prompt };
                return null;
            });

            if (step.type === 'error_prompt') {
                const errText = cleanTerminalText(step.prompt.body).trim() || 'JNOS rejected send command.';
                this._logProto('RX', errText);
                const status = /permission|not permitted|only mail to/i.test(errText) ? 403 : 400;
                throw new JnosBrokerError(errText, 'SEND_REJECTED', status);
            }

            if (step.type === 'cc') {
                this._writeLine(safeCc, `Cc: ${safeCc}`);
                step = await this._waitFor((buf) => {
                    if (isSubjectPrompt(buf)) return { type: 'subject', text: buf };
                    if (isEnterMessagePrompt(buf)) return { type: 'enter', text: buf };
                    const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                    if (prompt) return { type: 'error_prompt', prompt };
                    return null;
                });
                if (step.type === 'error_prompt') {
                    const errText = cleanTerminalText(step.prompt.body).trim() || 'JNOS aborted message after Cc.';
                    throw new JnosBrokerError(errText, 'SEND_REJECTED', 400);
                }
            }

            if (step.type === 'subject') {
                this._writeLine(safeSubject, `Subject: ${safeSubject}`);
                step = await this._waitFor((buf) => {
                    if (isEnterMessagePrompt(buf)) return { type: 'enter', text: buf };
                    const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                    if (prompt) return { type: 'error_prompt', prompt };
                    return null;
                });
                if (step.type === 'error_prompt') {
                    const errText = cleanTerminalText(step.prompt.body).trim() || 'JNOS aborted message after Subject.';
                    throw new JnosBrokerError(errText, 'SEND_REJECTED', 400);
                }
            }

            // Stream sanitized body + /EX terminator
            const payload = safeLines.join('\r\n') + '\r\n/EX\r\n';
            this._writeRaw(payload, `<${safeLines.length} lines, ${payload.length} bytes> ... /EX`);

            // Wait for either Mbsendquery ("Send message? (y/n):") or final command prompt
            let finalBody = '';
            while (true) {
                const done = await this._waitFor((buf) => {
                    if (isSendQueryPrompt(buf)) return { type: 'send_query', text: buf };
                    const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                    if (prompt) return { type: 'prompt', prompt };
                    return null;
                });

                if (done.type === 'send_query') {
                    this._writeRaw('y', 'Send message? y');
                    continue;
                }

                finalBody = cleanTerminalText(done.prompt.body).trim();
                if (done.prompt.area) this.currentArea = done.prompt.area.toLowerCase();
                if (Number.isFinite(done.prompt.currentMsg)) this.currentMsg = done.prompt.currentMsg;
                break;
            }

            this._logProto('RX', finalBody || 'Message accepted by JNOS.');
            return {
                ok: true,
                command: cmd,
                response: finalBody || 'Msg queued.',
                area: this.currentArea
            };
        });
    }

    killMessage(area, num, { unkill = false } = {}) {
        return this._enqueue(async () => {
            const msgNum = parseInt(num, 10);
            if (!Number.isInteger(msgNum) || msgNum < 1) {
                throw new JnosBrokerError('Invalid message number.', 'VALIDATION', 400);
            }
            await this._selectAreaInternal(area);
            const cmd = `${unkill ? 'KU' : 'K'} ${msgNum}`;
            const res = await this._sendRawAndWaitPrompt(cmd);
            const text = res.body.trim();
            this._logProto('RX', text || `${cmd} completed`);

            if (/permission denied|no permission/i.test(text)) {
                throw new JnosBrokerError(text, 'PERMISSION_DENIED', 403);
            }
            if (/invalid message|no messages/i.test(text)) {
                throw new JnosBrokerError(text, 'MSG_NOT_FOUND', 404);
            }
            return { ok: true, response: text, area: this.currentArea };
        });
    }

    moveMessage(area, num, targetArea) {
        return this._enqueue(async () => {
            const msgNum = parseInt(num, 10);
            if (!Number.isInteger(msgNum) || msgNum < 1) {
                throw new JnosBrokerError('Invalid message number.', 'VALIDATION', 400);
            }
            const safeTarget = sanitizeSingleLineArg(targetArea, { maxLength: 32, pattern: /^[A-Za-z0-9._/-]+$/ });
            if (!safeTarget) {
                throw new JnosBrokerError('Invalid target area name.', 'VALIDATION', 400);
            }

            await this._selectAreaInternal(area);
            const cmd = `MM ${msgNum} ${safeTarget.toLowerCase()}`;
            this._buffer = '';
            this._writeLine(cmd);

            let finalText = '';
            while (true) {
                const res = await this._waitFor((buf) => {
                    if (isMoveConfirmPrompt(buf)) return { type: 'confirm', text: buf };
                    const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                    if (prompt) return { type: 'prompt', prompt };
                    return null;
                });

                if (res.type === 'confirm') {
                    this._writeLine('y', 'Move confirm: y');
                    continue;
                }

                finalText = cleanTerminalText(res.prompt.body).trim();
                if (res.prompt.area) this.currentArea = res.prompt.area.toLowerCase();
                if (Number.isFinite(res.prompt.currentMsg)) this.currentMsg = res.prompt.currentMsg;
                break;
            }

            this._logProto('RX', finalText || `${cmd} completed`);
            if (/permission denied|no permission/i.test(finalText)) {
                throw new JnosBrokerError(finalText, 'PERMISSION_DENIED', 403);
            }
            if (/unknown command|invalid|no such/i.test(finalText)) {
                throw new JnosBrokerError(finalText, 'MOVE_FAILED', 400);
            }

            return { ok: true, response: finalText || `Moved #${msgNum} to ${safeTarget}.`, area: this.currentArea };
        });
    }

    listFiles(subpath = '') {
        return this._enqueue(async () => {
            let cmd = 'W';
            if (subpath && String(subpath).trim()) {
                const safeSub = sanitizeSingleLineArg(subpath, { maxLength: 80, pattern: /^[A-Za-z0-9._/-]+$/ });
                if (!safeSub || safeSub.includes('..')) {
                    throw new JnosBrokerError('Invalid directory path.', 'VALIDATION', 400);
                }
                cmd = `W ${safeSub}`;
            }
            const res = await this._sendRawAndWaitPrompt(cmd);
            const parsed = parseFileListing(res.body);
            if (parsed.error) {
                this._logProto('RX', parsed.error);
                const status = /permission/i.test(parsed.error) ? 403 : 400;
                throw new JnosBrokerError(parsed.error, 'FILE_ERROR', status);
            }
            this._logProto('RX', `Listed ${parsed.files.length} file(s) via ${cmd}`);
            return parsed;
        });
    }

    downloadFile(filename, { binary = false } = {}) {
        return this._enqueue(async () => {
            const safeName = sanitizeFilename(filename);
            if (!safeName) {
                throw new JnosBrokerError('Invalid filename.', 'VALIDATION', 400);
            }
            const cmd = `${binary ? 'DU' : 'D'} ${safeName}`;
            const res = await this._sendRawAndWaitPrompt(cmd, { timeoutMs: Math.max(this.commandTimeoutMs, 30000) });
            const trimmed = res.body.trim();

            if (/^Permission denied/i.test(trimmed)) {
                throw new JnosBrokerError(trimmed, 'PERMISSION_DENIED', 403);
            }
            if (/^Can't open\b/i.test(trimmed)) {
                throw new JnosBrokerError(trimmed, 'FILE_NOT_FOUND', 404);
            }

            if (binary) {
                const decoded = uudecode(res.body);
                if (!decoded) {
                    throw new JnosBrokerError('Failed to decode uuencoded JNOS file transfer.', 'DECODE_ERROR', 502);
                }
                this._logProto('RX', `Downloaded ${safeName} (${decoded.buffer.length} bytes binary via DU)`);
                return {
                    filename: safeName,
                    binary: true,
                    content: decoded.buffer
                };
            }

            this._logProto('RX', `Downloaded ${safeName} (${Buffer.byteLength(res.body, 'utf8')} bytes text via D)`);
            return {
                filename: safeName,
                binary: false,
                content: Buffer.from(res.body, 'utf8')
            };
        });
    }

    uploadTextFile(filename, content) {
        return this._enqueue(async () => {
            const safeName = sanitizeFilename(filename);
            if (!safeName) {
                throw new JnosBrokerError('Invalid filename.', 'VALIDATION', 400);
            }
            const safeLines = sanitizeMessageBody(content);
            const cmd = `U ${safeName}`;

            this._buffer = '';
            this._writeLine(cmd);

            const step = await this._waitFor((buf) => {
                if (isEnterMessagePrompt(buf)) return { type: 'enter', text: buf };
                const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                if (prompt) return { type: 'error_prompt', prompt };
                return null;
            });

            if (step.type === 'error_prompt') {
                const errText = cleanTerminalText(step.prompt.body).trim() || 'Upload denied by JNOS.';
                const status = /permission/i.test(errText) ? 403 : 400;
                throw new JnosBrokerError(errText, 'UPLOAD_DENIED', status);
            }

            const payload = safeLines.join('\r\n') + '\r\n/EX\r\n';
            this._writeRaw(payload, `<upload ${safeName}: ${safeLines.length} lines> ... /EX`);

            const done = await this._waitFor((buf) => {
                const prompt = parseCommandPrompt(buf, { strict: this.normalized });
                return prompt ? { prompt } : null;
            });

            const text = cleanTerminalText(done.prompt.body).trim();
            this._logProto('RX', text || `Uploaded ${safeName}`);
            return { ok: true, filename: safeName, response: text || `Uploaded ${safeName}` };
        });
    }

    runTool(toolKey, arg = '') {
        return this._enqueue(async () => {
            const key = String(toolKey || '').trim().toLowerCase();
            const spec = ALLOWLISTED_TOOLS[key];
            if (!spec) {
                throw new JnosBrokerError(`Unsupported node tool: ${key}`, 'VALIDATION', 400);
            }

            let cmd = spec.cmd;
            const rawArg = String(arg || '').trim();
            if (spec.takesArg && rawArg) {
                const safeArg = sanitizeSingleLineArg(rawArg, { maxLength: 80, pattern: spec.argPattern });
                if (!safeArg) {
                    throw new JnosBrokerError(`Invalid argument for tool ${key}.`, 'VALIDATION', 400);
                }
                cmd = `${spec.cmd} ${safeArg}`;
            } else if (spec.argRequired) {
                throw new JnosBrokerError(`Tool ${key} requires an argument.`, 'VALIDATION', 400);
            }

            const res = await this._sendRawAndWaitPrompt(cmd);
            const output = res.body.trim();
            this._logProto('RX', `${cmd} -> ${output.split('\n').length} line(s)`);

            if (key === 'wp') {
                return { tool: key, command: cmd, output, parsed: parseWhitepages(output) };
            }
            return { tool: key, command: cmd, output };
        });
    }

    runRawCommand(commandLine) {
        return this._enqueue(async () => {
            if (!this.isSysop) {
                throw new JnosBrokerError('Raw terminal commands require sysop privileges.', 'FORBIDDEN', 403);
            }
            const clean = String(commandLine || '').replace(/[\r\n\x00-\x1F\x7F]/g, '').trim();
            if (!clean || clean.length > 200) {
                throw new JnosBrokerError('Invalid raw command.', 'VALIDATION', 400);
            }
            // Prevent breaking session prompt contract or hanging interactive modes via raw bar
            const firstToken = clean.split(/\s+/)[0].toUpperCase();
            if (['B', 'BYE', 'X', 'XA', 'XM', 'CONV', 'CONVERS', 'T', 'TELNET', 'C', 'CONNECT'].includes(firstToken)) {
                throw new JnosBrokerError(
                    `Command "${firstToken}" is blocked in the inline raw command bar to protect session state.`,
                    'VALIDATION',
                    400
                );
            }
            const res = await this._sendRawAndWaitPrompt(clean);
            const output = res.body.trim();
            this._logProto('RX', output.split('\n')[0] || '(ok)');
            return { command: clean, output, area: this.currentArea, currentMsg: this.currentMsg };
        });
    }

    /**
     * Gracefully sends `B` (bye) to JNOS so JNOS runs exitbbs(), saves users.dat
     * lastread pointers, and frees the `struct mbx` slot cleanly.
     */
    async close() {
        if (this.closing) return;
        this.closing = true;
        this._failWaiter(new JnosBrokerError('Session closing.', 'CLOSING', 499));

        if (!this.socket || this.socket.destroyed) {
            this.connected = false;
            return;
        }

        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                this._destroySocket();
                resolve();
            };

            const timer = setTimeout(finish, 1500);
            if (timer.unref) timer.unref();

            this.socket.once('close', () => {
                clearTimeout(timer);
                finish();
            });

            try {
                this._logProto('TX', 'B (clean JNOS bye)');
                this.socket.write('B\r\n');
            } catch {
                clearTimeout(timer);
                finish();
            }
        });
    }

    _destroySocket() {
        this.connected = false;
        if (this.socket && !this.socket.destroyed) {
            this.socket.destroy();
        }
    }
}

/**
 * Bounded pool of authenticated per-user JNOS TCP sessions with idle reaper.
 */
class JnosBroker {
    constructor(config = {}) {
        this.host = config.jnosHost || '127.0.0.1';
        this.port = config.jnosPort || 23;
        this.connectTimeoutMs = config.jnosConnectTimeoutMs || 8000;
        this.commandTimeoutMs = config.jnosCommandTimeoutMs || 15000;
        this.maxSessions = Math.max(1, Number(config.bbsMaxSessions) || 10);
        this.idleTimeoutMs = Math.max(30, Number(config.bbsIdleTimeoutSeconds) || 900) * 1000;

        this.sessions = new Map();

        const checkIntervalMs = Math.min(30000, Math.max(5000, Math.floor(this.idleTimeoutMs / 4)));
        this._reaperTimer = setInterval(() => {
            this.reapIdleSessions().catch(() => {});
        }, checkIntervalMs);
        if (this._reaperTimer.unref) this._reaperTimer.unref();
    }

    getActiveCount() {
        return this.sessions.size;
    }

    getSession(sessionId) {
        if (!sessionId) return null;
        const session = this.sessions.get(sessionId);
        if (!session || !session.connected) {
            if (session) this.sessions.delete(sessionId);
            return null;
        }
        return session;
    }

    async createAuthenticatedSession({ callsign, password, isSysop = false }) {
        await this.reapIdleSessions();
        if (this.sessions.size >= this.maxSessions) {
            throw new JnosBrokerError(
                `Maximum concurrent Web BBS sessions (${this.maxSessions}) reached. Please try again later.`,
                'CAPACITY',
                503
            );
        }

        const session = new JnosSession({
            callsign,
            isSysop,
            host: this.host,
            port: this.port,
            connectTimeoutMs: this.connectTimeoutMs,
            commandTimeoutMs: this.commandTimeoutMs,
            onClose: (s) => {
                this.sessions.delete(s.id);
            }
        });

        await session.connectAndLogin(password);
        this.sessions.set(session.id, session);
        return session;
    }

    async closeSession(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session) return;
        this.sessions.delete(sessionId);
        await session.close();
    }

    async reapIdleSessions(nowMs = Date.now()) {
        const toClose = [];
        for (const [id, session] of this.sessions.entries()) {
            if (!session.connected || nowMs - session.lastActivityAt >= this.idleTimeoutMs) {
                toClose.push(id);
            }
        }
        await Promise.all(toClose.map((id) => this.closeSession(id)));
        return toClose.length;
    }

    async closeAll() {
        clearInterval(this._reaperTimer);
        const ids = Array.from(this.sessions.keys());
        await Promise.all(ids.map((id) => this.closeSession(id)));
    }
}

module.exports = {
    ALLOWLISTED_TOOLS,
    JnosBrokerError,
    JnosSession,
    JnosBroker
};
