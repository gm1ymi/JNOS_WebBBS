'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const { loadConfig } = require('./src/config');
const { createAuthManager, isAllowedOrigin } = require('./src/auth');
const { JnosBroker, JnosBrokerError } = require('./src/bbs/jnosBroker');
const { attachConversBridge } = require('./src/bbs/conversBridge');
const { createBbsApiRouter } = require('./src/routes/bbsApi');

function createWebBbsApp(configOverrides = {}) {
    const config = { ...loadConfig(), ...configOverrides };
    const broker = new JnosBroker(config);

    let conversBridge = null;
    const auth = createAuthManager({
        config,
        onSessionExpired: (token, session) => {
            if (session && session.brokerSessionId) {
                broker.closeSession(session.brokerSessionId).catch(() => {});
            }
            if (conversBridge) {
                conversBridge.disconnectSession(token);
            }
        }
    });

    const app = express();
    if (config.trustProxy !== false) {
        app.set('trust proxy', config.trustProxy);
    }
    app.disable('x-powered-by');

    // Strict zero-CDN security headers (offline / 44net friendly)
    app.use((req, res, next) => {
        res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'"
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Referrer-Policy', 'no-referrer');
        if (config.disallowRobots) {
            res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        }
        next();
    });

    if (config.disallowRobots) {
        app.get('/robots.txt', (req, res) => {
            res.type('text/plain').send('User-agent: *\nDisallow: /\n');
        });
    }

    const publicDir = path.join(__dirname, 'public');

    // Public login assets + minimal unauthenticated branding info
    app.get('/css/style.css', (req, res) => {
        res.sendFile(path.join(publicDir, 'css', 'style.css'));
    });
    app.get('/js/login.js', (req, res) => {
        res.sendFile(path.join(publicDir, 'js', 'login.js'));
    });
    app.get('/api/public/info', (req, res) => {
        res.json({
            stationCallsign: config.stationCallsign || '',
            stationTitle: config.stationTitle || 'JNOS 2.0r Web BBS',
            conversEnabled: Boolean(config.jnosConversEnabled)
        });
    });

    // Login & Logout routes
    const loginBodyParser = [
        express.urlencoded({ extended: false, limit: '2kb' }),
        express.json({ limit: '2kb' })
    ];

    app.get('/login', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const session = auth.getSessionFromRequest(req);
        if (session && broker.getSession(session.brokerSessionId)) {
            return res.redirect(302, '/');
        }
        return res.sendFile(path.join(publicDir, 'login.html'));
    });

    app.post('/login', loginBodyParser, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const wantsJson =
            String(req.headers.accept || '').includes('application/json') ||
            String(req.headers['content-type'] || '').includes('application/json');

        if (!isAllowedOrigin(req, config.allowedOrigins, { requireForBrowser: true })) {
            return res.status(403).json({ error: 'Cross-origin request rejected.' });
        }

        const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
        if (auth.isLockedOut(clientIp)) {
            res.set('Retry-After', String(auth.lockoutSeconds));
            const msg = `Too many failed login attempts. Please wait ${Math.ceil(auth.lockoutSeconds / 60)} minutes.`;
            return wantsJson ? res.status(429).json({ error: msg }) : res.redirect(303, '/login?error=locked');
        }

        const rawCallsign = String(req.body?.callsign || req.body?.username || '').trim();
        const password = String(req.body?.password || '');

        // Validate callsign format & allowlist BEFORE opening any TCP socket to JNOS
        // (prevents bad logins from triggering JNOS BLACKLIST_BAD_LOGINS on loopback/TUN IP)
        const check = auth.isCallsignAllowed(rawCallsign);
        if (!check.ok || !password) {
            auth.recordFailedLogin(clientIp);
            const msg = !check.ok ? check.reason : 'Callsign and password are required.';
            return wantsJson ? res.status(401).json({ error: msg }) : res.redirect(303, '/login?error=invalid');
        }

        try {
            const jnosSession = await broker.createAuthenticatedSession({
                callsign: check.callsign,
                password,
                isSysop: check.isSysop
            });

            auth.clearFailedLogins(clientIp);
            const authSession = auth.createSession({
                callsign: check.callsign,
                isSysop: check.isSysop,
                brokerSessionId: jnosSession.id
            });

            res.setHeader('Set-Cookie', auth.buildSessionCookie(authSession.token, req));
            return wantsJson
                ? res.json({ ok: true, callsign: authSession.callsign, isSysop: authSession.isSysop })
                : res.redirect(303, '/');
        } catch (err) {
            if (err instanceof JnosBrokerError && err.code === 'AUTH_FAILED') {
                auth.recordFailedLogin(clientIp);
                return wantsJson
                    ? res.status(401).json({ error: err.message })
                    : res.redirect(303, '/login?error=invalid');
            }
            if (err instanceof JnosBrokerError && err.code === 'CAPACITY') {
                return wantsJson
                    ? res.status(503).json({ error: err.message })
                    : res.redirect(303, '/login?error=capacity');
            }
            const status = err instanceof JnosBrokerError ? err.statusCode : 502;
            const msg = err.message || 'Unable to reach JNOS mailbox.';
            return wantsJson
                ? res.status(status).json({ error: msg })
                : res.redirect(303, '/login?error=unreachable');
        }
    });

    app.post('/logout', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const wantsJson = String(req.headers.accept || '').includes('application/json');

        if (!isAllowedOrigin(req, config.allowedOrigins, { requireForBrowser: true })) {
            return res.status(403).json({ error: 'Cross-origin request rejected.' });
        }

        const session = auth.getSessionFromRequest(req);
        if (session) {
            auth.revokeSession(session.token);
            if (conversBridge) {
                conversBridge.disconnectSession(session.token);
            }
            if (session.brokerSessionId) {
                await broker.closeSession(session.brokerSessionId).catch(() => {});
            }
        }
        res.setHeader('Set-Cookie', auth.buildClearCookie(req));
        return wantsJson ? res.json({ ok: true }) : res.redirect(303, '/login');
    });

    // Global authentication gate — protects /, /js/*, and /api/bbs/*
    app.use((req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        const session = auth.getSessionFromRequest(req);
        if (session && broker.getSession(session.brokerSessionId)) {
            req.authSession = session;
            return next();
        }
        if (session) {
            auth.revokeSession(session.token);
            res.setHeader('Set-Cookie', auth.buildClearCookie(req));
        }

        const isPageNavigation =
            (req.method === 'GET' || req.method === 'HEAD') &&
            !req.path.startsWith('/api/') &&
            !req.path.startsWith('/js/') &&
            String(req.headers.accept || '').includes('text/html');

        if (isPageNavigation) {
            return res.redirect(302, '/login');
        }
        return res.status(401).json({ error: 'Authentication required.' });
    });

    app.use('/api/bbs', createBbsApiRouter({ config, auth, broker }));
    app.use(express.static(publicDir));

    const server = http.createServer(app);
    const maxWsClients = Math.max(1, Number(config.maxWsClients) || 50);

    const io = new Server(server, {
        maxHttpBufferSize: 16 * 1024, // 16 KB cap on chat payloads
        allowRequest: (req, callback) => {
            const session = auth.getSessionFromRequest(req);
            if (!session || !broker.getSession(session.brokerSessionId)) {
                return callback('Authentication required', false);
            }
            if (!isAllowedOrigin(req, config.allowedOrigins)) {
                return callback('Cross-origin WebSocket connection rejected', false);
            }
            if (io.engine && io.engine.clientsCount >= maxWsClients) {
                return callback('Maximum concurrent WebSocket clients reached', false);
            }
            return callback(null, true);
        }
    });

    conversBridge = attachConversBridge({ io, auth, config });

    async function close() {
        if (conversBridge) conversBridge.closeAll();
        await broker.closeAll();
        auth.close();
        await new Promise((resolve) => {
            io.close(() => {
                if (server.listening) {
                    server.close(() => resolve());
                } else {
                    resolve();
                }
            });
        });
    }

    return { app, server, io, config, auth, broker, close };
}

if (require.main === module) {
    const instance = createWebBbsApp();
    const { server, config } = instance;

    server.listen(config.port, config.host, () => {
        console.log(
            `JNOS Web BBS listening on http://${config.host}:${config.port} -> JNOS ${config.jnosHost}:${config.jnosPort}` +
                (config.jnosConversEnabled ? ` | Convers ${config.jnosConversHost}:${config.jnosConversPort}` : '')
        );
    });

    let shuttingDown = false;
    async function shutdown(signal) {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`\nReceived ${signal}; sending clean Bye (B) to active JNOS sessions...`);
        await instance.close();
        process.exit(0);
    }

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = { createWebBbsApp };
