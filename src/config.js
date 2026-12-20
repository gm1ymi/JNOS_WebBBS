'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Lightweight zero-dependency .env parser.
 * Supports KEY=VALUE lines, single/double quoted values, and # comments.
 */
function parseEnvFile(filePath) {
    const result = {};
    if (!fs.existsSync(filePath)) return result;

    try {
        const content = fs.readFileSync(filePath, 'utf8');
        for (const rawLine of content.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const eqIdx = line.indexOf('=');
            if (eqIdx === -1) continue;

            const key = line.slice(0, eqIdx).trim();
            let val = line.slice(eqIdx + 1).trim();
            if (
                (val.startsWith('"') && val.endsWith('"')) ||
                (val.startsWith("'") && val.endsWith("'"))
            ) {
                val = val.slice(1, -1);
            }
            result[key] = val;
        }
    } catch (err) {
        console.error(`Failed to parse ${filePath}:`, err.message);
    }
    return result;
}

function loadJsonConfig(filePath) {
    if (!fs.existsSync(filePath)) return {};
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
        console.error(`Failed to parse ${filePath}:`, err.message);
        return {};
    }
}

function parseBool(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    if (typeof val === 'boolean') return val;
    const lower = String(val).trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
    if (['0', 'false', 'no', 'off'].includes(lower)) return false;
    return fallback;
}

function parseNonNegativeInt(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const n = parseInt(val, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parsePositiveInt(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const n = parseInt(val, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseTrustProxy(val) {
    if (val === undefined || val === null || val === '' || val === false) return false;
    if (val === true) return true;
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0) return val;
    const s = String(val).trim();
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (s.toLowerCase() === 'loopback') return 'loopback';
    return parseBool(s, false);
}

function parseList(val) {
    if (Array.isArray(val)) {
        return val.map((item) => String(item).trim()).filter(Boolean);
    }
    if (typeof val !== 'string' || !val.trim()) return [];
    return val.split(',').map((item) => item.trim()).filter(Boolean);
}

function parseCallsignList(val) {
    return parseList(val).map((c) => normalizeCallsign(c)).filter(Boolean);
}

function parseTriState(val, fallback = 'auto') {
    if (val === undefined || val === null || val === '') return fallback;
    if (typeof val === 'boolean') return val;
    const lower = String(val).trim().toLowerCase();
    if (lower === 'auto') return 'auto';
    if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
    if (['0', 'false', 'no', 'off'].includes(lower)) return false;
    return fallback;
}

/**
 * Normalizes a JNOS callsign / username (strips whitespace, uppercase).
 */
function normalizeCallsign(raw) {
    return String(raw || '').trim().toUpperCase();
}

/**
 * Validates amateur radio callsign or JNOS ftpusers login name format
 * before forwarding to JNOS TCP login (mitigates junk logins / BLACKLIST_BAD_LOGINS).
 * Allows standard amateur callsigns (3-7 alphanumerics with at least one letter and digit,
 * optional -SSID 0..15), plus explicit 'SYSOP' or 'GUEST' if ever used.
 */
function isValidCallsign(raw) {
    const call = normalizeCallsign(raw);
    if (!call || call.length < 3 || call.length > 10) return false;
    if (/[^\x21-\x7E]/.test(call)) return false;
    // Standard amateur callsign with optional -SSID (0..15)
    const match = /^([A-Z0-9]{3,7})(?:-(\d{1,2}))?$/.exec(call);
    if (!match) return false;
    const base = match[1];
    const ssid = match[2];
    if (ssid !== undefined) {
        const n = parseInt(ssid, 10);
        if (n < 0 || n > 15) return false;
    }
    if (base === 'SYSOP') return ssid === undefined;
    // Must contain at least one letter and at least one digit (matches JNOS mailbox.c:920-926)
    return /[A-Z]/.test(base) && /[0-9]/.test(base);
}

function loadConfig(options = {}) {
    const baseDir = options.baseDir || path.resolve(__dirname, '..');
    const env = options.env || process.env;
    const dotEnv = parseEnvFile(path.join(baseDir, '.env'));
    const jsonCfg = loadJsonConfig(path.join(baseDir, 'config.json'));

    const pick = (envKey, jsonKey, fallback) => {
        if (env[envKey] !== undefined && env[envKey] !== '') return env[envKey];
        if (dotEnv[envKey] !== undefined && dotEnv[envKey] !== '') return dotEnv[envKey];
        if (jsonCfg[jsonKey] !== undefined && jsonCfg[jsonKey] !== '') return jsonCfg[jsonKey];
        return fallback;
    };

    const jnosHost = String(pick('JNOS_HOST', 'jnosHost', '127.0.0.1')).trim();

    return {
        port: parsePositiveInt(pick('PORT', 'port', 3100), 3100),
        host: String(pick('HOST', 'host', '127.0.0.1')).trim(),
        stationCallsign: String(pick('STATION_CALLSIGN', 'stationCallsign', '')).trim(),
        stationTitle: String(pick('STATION_TITLE', 'stationTitle', 'JNOS 2.0r Web BBS')).trim(),

        jnosHost,
        jnosPort: parsePositiveInt(pick('JNOS_PORT', 'jnosPort', 23), 23),
        jnosConnectTimeoutMs: parsePositiveInt(
            pick('JNOS_CONNECT_TIMEOUT_MS', 'jnosConnectTimeoutMs', 8000),
            8000
        ),
        jnosCommandTimeoutMs: parsePositiveInt(
            pick('JNOS_COMMAND_TIMEOUT_MS', 'jnosCommandTimeoutMs', 15000),
            15000
        ),

        jnosConversEnabled: parseBool(
            pick('JNOS_CONVERS_ENABLED', 'jnosConversEnabled', true),
            true
        ),
        jnosConversHost: String(
            pick('JNOS_CONVERS_HOST', 'jnosConversHost', jnosHost)
        ).trim(),
        jnosConversPort: parsePositiveInt(
            pick('JNOS_CONVERS_PORT', 'jnosConversPort', 3600),
            3600
        ),
        jnosConversDefaultChannel: parseNonNegativeInt(
            pick('JNOS_CONVERS_DEFAULT_CHANNEL', 'jnosConversDefaultChannel', 0),
            0
        ),

        bbsMaxSessions: parsePositiveInt(
            pick('BBS_MAX_SESSIONS', 'bbsMaxSessions', 10),
            10
        ),
        bbsIdleTimeoutSeconds: parsePositiveInt(
            pick('BBS_IDLE_TIMEOUT_SECONDS', 'bbsIdleTimeoutSeconds', 900),
            900
        ),
        maxWsClients: parsePositiveInt(pick('MAX_WS_CLIENTS', 'maxWsClients', 50), 50),
        apiRateLimitPerMin: parsePositiveInt(
            pick('API_RATE_LIMIT_PER_MIN', 'apiRateLimitPerMin', 120),
            120
        ),

        allowedCallsigns: parseCallsignList(
            pick('ALLOWED_CALLSIGNS', 'allowedCallsigns', '')
        ),
        sysopCallsigns: parseCallsignList(
            pick('SYSOP_CALLSIGNS', 'sysopCallsigns', '')
        ),
        opsDashboardUrl: String(pick('OPS_DASHBOARD_URL', 'opsDashboardUrl', '')).trim(),
        allowRawTerminal: parseBool(
            pick('ALLOW_RAW_TERMINAL', 'allowRawTerminal', false),
            false
        ),

        authSessionHours: parsePositiveInt(
            pick('AUTH_SESSION_HOURS', 'authSessionHours', 12),
            12
        ),
        authMaxFailedAttempts: parsePositiveInt(
            pick('AUTH_MAX_FAILED_ATTEMPTS', 'authMaxFailedAttempts', 5),
            5
        ),
        authLockoutMinutes: parsePositiveInt(
            pick('AUTH_LOCKOUT_MINUTES', 'authLockoutMinutes', 15),
            15
        ),
        authCookieSecure: parseTriState(
            pick('AUTH_COOKIE_SECURE', 'authCookieSecure', 'auto'),
            'auto'
        ),

        trustProxy: parseTrustProxy(pick('TRUST_PROXY', 'trustProxy', false)),
        allowedOrigins: parseList(pick('ALLOWED_ORIGINS', 'allowedOrigins', '')),
        disallowRobots: parseBool(pick('DISALLOW_ROBOTS', 'disallowRobots', true), true)
    };
}

module.exports = {
    loadConfig,
    parseEnvFile,
    parseTrustProxy,
    normalizeCallsign,
    isValidCallsign
};
