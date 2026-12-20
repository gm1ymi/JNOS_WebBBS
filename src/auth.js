'use strict';

const crypto = require('crypto');
const { normalizeCallsign, isValidCallsign } = require('./config');

const SESSION_COOKIE_NAME = 'jnos_bbs_session';
const MAX_SESSIONS = 200;
const MAX_LOCKOUT_KEYS = 2000;

/**
 * Parses the Cookie header into a key/value map without external dependencies.
 */
function parseCookies(cookieHeader) {
    const cookies = {};
    if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;
    for (const part of cookieHeader.split(';')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1) continue;
        const key = part.slice(0, eqIdx).trim();
        const val = part.slice(eqIdx + 1).trim();
        if (!key) continue;
        try {
            cookies[key] = decodeURIComponent(val);
        } catch {
            cookies[key] = val;
        }
    }
    return cookies;
}

/**
 * Validates that a browser request's Origin header (or Referer when Origin is omitted
 * on state-changing requests) matches the request Host or configured allowedOrigins.
 */
function isAllowedOrigin(req, allowedOrigins = [], { requireForBrowser = false } = {}) {
    const origin = req.headers?.origin;
    const reqHost = String(req.headers?.host || '').trim().toLowerCase();
    const normalizedAllowed = allowedOrigins.map((o) => String(o).trim().toLowerCase()).filter(Boolean);

    if (origin) {
        let parsedOrigin;
        try {
            parsedOrigin = new URL(origin);
        } catch {
            return false;
        }
        if (reqHost && parsedOrigin.host.toLowerCase() === reqHost) {
            return true;
        }
        return normalizedAllowed.includes(parsedOrigin.origin.toLowerCase());
    }

    const referer = req.headers?.referer;
    if (referer) {
        let parsedRef;
        try {
            parsedRef = new URL(referer);
        } catch {
            return false;
        }
        if (reqHost && parsedRef.host.toLowerCase() === reqHost) {
            return true;
        }
        return normalizedAllowed.includes(parsedRef.origin.toLowerCase());
    }

    // Sec-Fetch-Site modern browser check when Origin/Referer omitted
    const fetchSite = String(req.headers?.['sec-fetch-site'] || '').toLowerCase();
    if (fetchSite) {
        return fetchSite === 'same-origin' || fetchSite === 'none';
    }

    return true;
}

function createAuthManager({ config, now = () => Date.now(), onSessionExpired = null }) {
    const sessionTtlMs = Math.max(1, Number(config.authSessionHours) || 12) * 3600 * 1000;
    const maxFailedAttempts = Math.max(1, Number(config.authMaxFailedAttempts) || 5);
    const lockoutWindowMs = Math.max(1, Number(config.authLockoutMinutes) || 15) * 60 * 1000;

    const allowedSet = new Set((config.allowedCallsigns || []).map(normalizeCallsign).filter(Boolean));
    const sysopSet = new Set((config.sysopCallsigns || []).map(normalizeCallsign).filter(Boolean));

    // Map<sessionToken, { callsign, isSysop, brokerSessionId, createdAt, expiresAt }>
    const sessions = new Map();
    // Map<ip, number[]> timestamps of failed login attempts
    const failedAttempts = new Map();

    function pruneExpiredSessions() {
        const current = now();
        for (const [token, session] of sessions.entries()) {
            if (session.expiresAt <= current) {
                sessions.delete(token);
                if (typeof onSessionExpired === 'function') {
                    onSessionExpired(token, session);
                }
            }
        }
    }

    function isCallsignAllowed(rawCallsign) {
        const call = normalizeCallsign(rawCallsign);
        if (!isValidCallsign(call)) {
            return { ok: false, reason: 'Invalid amateur radio callsign format.' };
        }
        if (allowedSet.size > 0 && !allowedSet.has(call)) {
            return { ok: false, reason: 'This callsign is not authorized for web BBS access.' };
        }
        return { ok: true, callsign: call, isSysop: sysopSet.has(call) };
    }

    function createSession({ callsign, isSysop = false, brokerSessionId }) {
        pruneExpiredSessions();
        while (sessions.size >= MAX_SESSIONS) {
            const oldestToken = sessions.keys().next().value;
            if (oldestToken === undefined) break;
            const evicted = sessions.get(oldestToken);
            sessions.delete(oldestToken);
            if (typeof onSessionExpired === 'function') {
                onSessionExpired(oldestToken, evicted);
            }
        }

        const token = crypto.randomBytes(32).toString('base64url');
        const createdAt = now();
        const record = {
            callsign: normalizeCallsign(callsign),
            isSysop: Boolean(isSysop),
            brokerSessionId,
            createdAt,
            expiresAt: createdAt + sessionTtlMs
        };
        sessions.set(token, record);
        return { token, ...record };
    }

    function getSessionFromRequest(req) {
        const cookies = parseCookies(req.headers?.cookie);
        const token = cookies[SESSION_COOKIE_NAME];
        if (!token) return null;

        const session = sessions.get(token);
        if (!session) return null;

        if (session.expiresAt <= now()) {
            sessions.delete(token);
            if (typeof onSessionExpired === 'function') {
                onSessionExpired(token, session);
            }
            return null;
        }
        return { token, ...session };
    }

    function revokeSession(token) {
        if (!token) return null;
        const existing = sessions.get(token) || null;
        sessions.delete(token);
        return existing;
    }

    function isLockedOut(ip) {
        const attempts = failedAttempts.get(ip);
        if (!attempts) return false;
        const cutoff = now() - lockoutWindowMs;
        while (attempts.length > 0 && attempts[0] <= cutoff) {
            attempts.shift();
        }
        if (attempts.length === 0) {
            failedAttempts.delete(ip);
            return false;
        }
        return attempts.length >= maxFailedAttempts;
    }

    function recordFailedLogin(ip) {
        const current = now();
        const cutoff = current - lockoutWindowMs;
        let attempts = failedAttempts.get(ip);
        if (!attempts) {
            if (failedAttempts.size >= MAX_LOCKOUT_KEYS) {
                const oldestKey = failedAttempts.keys().next().value;
                if (oldestKey !== undefined) failedAttempts.delete(oldestKey);
            }
            attempts = [];
            failedAttempts.set(ip, attempts);
        }
        while (attempts.length > 0 && attempts[0] <= cutoff) {
            attempts.shift();
        }
        attempts.push(current);
    }

    function clearFailedLogins(ip) {
        failedAttempts.delete(ip);
    }

    function shouldUseSecureCookie(req) {
        if (config.authCookieSecure === true) return true;
        if (config.authCookieSecure === false) return false;
        if (req.secure) return true;
        if (config.trustProxy !== false) {
            const proto = String(req.headers?.['x-forwarded-proto'] || '')
                .split(',')[0]
                .trim()
                .toLowerCase();
            if (proto === 'https') return true;
        }
        return false;
    }

    function buildSessionCookie(token, req) {
        const maxAgeSec = Math.floor(sessionTtlMs / 1000);
        const parts = [
            `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
            'Path=/',
            'HttpOnly',
            'SameSite=Lax',
            `Max-Age=${maxAgeSec}`
        ];
        if (shouldUseSecureCookie(req)) parts.push('Secure');
        return parts.join('; ');
    }

    function buildClearCookie(req) {
        const parts = [
            `${SESSION_COOKIE_NAME}=`,
            'Path=/',
            'HttpOnly',
            'SameSite=Lax',
            'Max-Age=0'
        ];
        if (shouldUseSecureCookie(req)) parts.push('Secure');
        return parts.join('; ');
    }

    const cleanupTimer = setInterval(pruneExpiredSessions, 5 * 60 * 1000);
    if (cleanupTimer.unref) cleanupTimer.unref();

    return {
        lockoutSeconds: Math.floor(lockoutWindowMs / 1000),
        isCallsignAllowed,
        createSession,
        getSessionFromRequest,
        revokeSession,
        isLockedOut,
        recordFailedLogin,
        clearFailedLogins,
        buildSessionCookie,
        buildClearCookie,
        close() {
            clearInterval(cleanupTimer);
            sessions.clear();
            failedAttempts.clear();
        }
    };
}

module.exports = {
    SESSION_COOKIE_NAME,
    parseCookies,
    isAllowedOrigin,
    createAuthManager
};
