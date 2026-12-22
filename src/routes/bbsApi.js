'use strict';

const express = require('express');
const { isAllowedOrigin } = require('../auth');
const { JnosBrokerError, ALLOWLISTED_TOOLS } = require('../bbs/jnosBroker');

/**
 * Simple in-memory fixed-window API rate limiter per client IP.
 */
function createRateLimiter(limitPerMin) {
    const maxReq = Math.max(10, Number(limitPerMin) || 120);
    const buckets = new Map();
    const MAX_KEYS = 2000;

    return (req, res, next) => {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const now = Date.now();
        let entry = buckets.get(ip);

        if (!entry || now >= entry.resetAt) {
            if (buckets.size >= MAX_KEYS) {
                const oldest = buckets.keys().next().value;
                if (oldest !== undefined) buckets.delete(oldest);
            }
            entry = { count: 0, resetAt: now + 60_000 };
            buckets.set(ip, entry);
        }

        entry.count++;
        if (entry.count > maxReq) {
            const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            res.set('Retry-After', String(retryAfter));
            return res.status(429).json({ error: 'Rate limit exceeded. Please slow down.' });
        }
        return next();
    };
}

function sendBrokerError(res, err) {
    if (err instanceof JnosBrokerError) {
        return res.status(err.statusCode || 500).json({
            error: err.message,
            code: err.code
        });
    }
    console.error('Unexpected BBS API error:', err);
    return res.status(500).json({ error: 'Internal BBS broker error.' });
}

function createBbsApiRouter({ config, auth, broker }) {
    const router = express.Router();
    const jsonParser = express.json({ limit: '256kb' });

    router.use(createRateLimiter(config.apiRateLimitPerMin));

    // CSRF Origin enforcement for all state-changing HTTP methods
    router.use((req, res, next) => {
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            if (!isAllowedOrigin(req, config.allowedOrigins, { requireForBrowser: true })) {
                return res.status(403).json({ error: 'Cross-origin request rejected.' });
            }
        }
        return next();
    });

    // Attach active JNOS broker session (if JNOS dropped idle TCP socket, force clean re-login)
    router.use((req, res, next) => {
        const authSession = req.authSession;
        if (!authSession) {
            return res.status(401).json({ error: 'Authentication required.' });
        }
        const jnosSession = broker.getSession(authSession.brokerSessionId);
        if (!jnosSession) {
            auth.revokeSession(authSession.token);
            res.setHeader('Set-Cookie', auth.buildClearCookie(req));
            return res.status(401).json({
                error: 'Your JNOS mailbox session expired or disconnected. Please log in again.',
                code: 'SESSION_EXPIRED'
            });
        }
        req.jnosSession = jnosSession;
        return next();
    });

    // GET /api/bbs/me — session & station metadata
    router.get('/me', (req, res) => {
        const s = req.jnosSession;
        res.json({
            callsign: s.callsign,
            isSysop: s.isSysop,
            currentArea: s.currentArea,
            currentMsg: s.currentMsg,
            normalized: s.normalized,
            welcomeBanner: s.welcomeBanner,
            stationCallsign: config.stationCallsign || '',
            stationTitle: config.stationTitle || 'JNOS 2.0r Web BBS',
            conversEnabled: Boolean(config.jnosConversEnabled),
            conversDefaultChannel: config.jnosConversDefaultChannel,
            opsDashboardUrl: s.isSysop ? config.opsDashboardUrl || '' : '',
            allowRawTerminal: Boolean(s.isSysop && config.allowRawTerminal),
            activeSessions: broker.getActiveCount(),
            maxSessions: config.bbsMaxSessions,
            availableTools: Object.keys(ALLOWLISTED_TOOLS)
        });
    });

    // GET /api/bbs/areas — AF + AN combined area list (use ?scan=1 to probe exact new counts for all areas)
    router.get('/areas', async (req, res) => {
        try {
            const scan = req.query.scan === '1' || req.query.scan === 'true';
            const data = await req.jnosSession.listAreas({ scan });
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // GET /api/bbs/areas/:area/messages — LA / L / LH / LS / L< / L>
    router.get('/areas/:area/messages', async (req, res) => {
        try {
            const data = await req.jnosSession.listMessages(req.params.area, {
                filter: String(req.query.filter || 'all').toLowerCase(),
                q: String(req.query.q || ''),
                from: String(req.query.from || ''),
                to: String(req.query.to || '')
            });
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // GET /api/bbs/areas/:area/messages/:num — R <num> or V <num>
    router.get('/areas/:area/messages/:num', async (req, res) => {
        try {
            const verbose = req.query.verbose === '1' || req.query.verbose === 'true';
            const data = await req.jnosSession.readMessage(req.params.area, req.params.num, {
                verbose
            });
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // POST /api/bbs/areas/:area/messages/:num/hold — Release or Kill a held message
    router.post('/areas/:area/messages/:num/hold', jsonParser, async (req, res) => {
        try {
            const action = String(req.body?.action || '').trim().toLowerCase();
            if (!['release', 'kill'].includes(action)) {
                return res.status(400).json({ error: 'Invalid hold action. Expected "release" or "kill".' });
            }
            const data = await req.jnosSession.readMessage(req.params.area, req.params.num, {
                verbose: false,
                holdAction: action
            });
            res.json({
                ok: true,
                action,
                holdPrompted: data.holdPrompted,
                holdOutcome: data.holdOutcome,
                message: data
            });
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // POST /api/bbs/messages — Compose / Reply (SP, SB, ST, SC, SR)
    router.post('/messages', jsonParser, async (req, res) => {
        try {
            const { type, to, cc, subject, body, replyToArea, replyToNum } = req.body || {};
            const data = await req.jnosSession.sendMessage({
                type,
                to,
                cc,
                subject,
                body,
                replyToArea,
                replyToNum
            });
            res.status(201).json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // DELETE /api/bbs/areas/:area/messages/:num — Kill (K) or Unkill (KU)
    router.delete('/areas/:area/messages/:num', async (req, res) => {
        try {
            const unkill = req.query.unkill === '1' || req.query.unkill === 'true';
            const data = await req.jnosSession.killMessage(req.params.area, req.params.num, {
                unkill
            });
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // POST /api/bbs/areas/:area/messages/:num/move — Move message (MM)
    router.post('/areas/:area/messages/:num/move', jsonParser, async (req, res) => {
        try {
            const targetArea = String(req.body?.targetArea || '').trim();
            if (!targetArea) {
                return res.status(400).json({ error: 'targetArea is required.' });
            }
            const data = await req.jnosSession.moveMessage(req.params.area, req.params.num, targetArea);
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // GET /api/bbs/files — List public file area (W)
    router.get('/files', async (req, res) => {
        try {
            const subpath = String(req.query.path || '');
            const data = await req.jnosSession.listFiles(subpath);
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // GET /api/bbs/files/:filename — Download file (D or DU)
    router.get('/files/:filename', async (req, res) => {
        try {
            const binary = req.query.binary === '1' || req.query.binary === 'true';
            const data = await req.jnosSession.downloadFile(req.params.filename, { binary });
            const safeHeaderName = data.filename.replace(/["\\\r\n]/g, '_');
            res.setHeader('Content-Disposition', `attachment; filename="${safeHeaderName}"`);
            res.setHeader('Content-Type', binary ? 'application/octet-stream' : 'text/plain; charset=utf-8');
            res.send(data.content);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // POST /api/bbs/files — Upload text file (U <filename>)
    router.post('/files', jsonParser, async (req, res) => {
        try {
            const { filename, content } = req.body || {};
            if (!filename || typeof content !== 'string') {
                return res.status(400).json({ error: 'filename and text content are required.' });
            }
            const data = await req.jnosSession.uploadTextFile(filename, content);
            res.status(201).json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // GET /api/bbs/tools/:tool — Allowlisted JNOS node utilities
    router.get('/tools/:tool', async (req, res) => {
        try {
            const arg = String(req.query.arg || req.query.q || '');
            const data = await req.jnosSession.runTool(req.params.tool, arg);
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    // GET /api/bbs/protocol-log — Per-user JNOS protocol inspector ring buffer
    router.get('/protocol-log', (req, res) => {
        res.json({ entries: req.jnosSession.getProtocolLog() });
    });

    router.delete('/protocol-log', (req, res) => {
        req.jnosSession.clearProtocolLog();
        res.json({ ok: true });
    });

    // POST /api/bbs/raw — Sysop-only raw command bar (when ALLOW_RAW_TERMINAL=true)
    router.post('/raw', jsonParser, async (req, res) => {
        if (!config.allowRawTerminal) {
            return res.status(403).json({ error: 'Raw terminal commands are disabled in server configuration.' });
        }
        if (!req.jnosSession.isSysop) {
            return res.status(403).json({ error: 'Sysop privileges required.' });
        }
        try {
            const data = await req.jnosSession.runRawCommand(req.body?.command || '');
            res.json(data);
        } catch (err) {
            sendBrokerError(res, err);
        }
    });

    return router;
}

module.exports = {
    createBbsApiRouter
};
