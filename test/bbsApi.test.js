'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWebBbsApp } = require('../server');
const { createMockJnosMailboxServer } = require('../scripts/mock-jnos-server');

async function startTestStack(appOverrides = {}) {
    const mock = createMockJnosMailboxServer();
    await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
    const jnosPort = mock.server.address().port;

    const appInst = createWebBbsApp({
        host: '127.0.0.1',
        port: 0,
        jnosHost: '127.0.0.1',
        jnosPort,
        jnosConversEnabled: false,
        sysopCallsigns: ['K1YMI'],
        allowRawTerminal: true,
        authMaxFailedAttempts: 3,
        ...appOverrides
    });

    await new Promise((resolve) => appInst.server.listen(0, '127.0.0.1', resolve));
    const webPort = appInst.server.address().port;
    const baseUrl = `http://127.0.0.1:${webPort}`;

    return {
        mock,
        appInst,
        baseUrl,
        async close() {
            await appInst.close();
            await new Promise((resolve) => mock.server.close(resolve));
        }
    };
}

function extractCookie(resp) {
    const raw = resp.headers.get('set-cookie');
    if (!raw) return '';
    return raw.split(';')[0];
}

test('BBS API enforces auth, callsign validation before JNOS TCP, CSRF origin, and brute-force lockout', async () => {
    const stack = await startTestStack();
    try {
        // Unauthenticated API access -> 401
        const unauth = await fetch(`${stack.baseUrl}/api/bbs/areas`);
        assert.equal(unauth.status, 401);

        // Invalid callsign rejected BEFORE touching JNOS TCP socket (protects BLACKLIST_BAD_LOGINS!)
        const badCall = await fetch(`${stack.baseUrl}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ callsign: 'not_a_call!', password: 'x' })
        });
        assert.equal(badCall.status, 401);
        assert.equal(stack.mock.stats.connections, 0);

        // Cross-origin login rejected -> 403
        const crossOrigin = await fetch(`${stack.baseUrl}/login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                Origin: 'https://evil.example'
            },
            body: JSON.stringify({ callsign: 'K1YMI', password: 'secret' })
        });
        assert.equal(crossOrigin.status, 403);

        // Brute-force lockout after 3 failed attempts
        for (let i = 0; i < 2; i++) {
            const fail = await fetch(`${stack.baseUrl}/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ callsign: 'K1YMI', password: 'wrong' })
            });
            assert.equal(fail.status, 401);
        }
        const locked = await fetch(`${stack.baseUrl}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ callsign: 'K1YMI', password: 'secret' })
        });
        assert.equal(locked.status, 429);
    } finally {
        await stack.close();
    }
});

test('BBS API full end-to-end mail, hold release, files, node tools, privilege isolation, and clean Bye logout', async () => {
    const stack = await startTestStack();
    try {
        // 1. Login as SYSOP (K1YMI)
        const loginResp = await fetch(`${stack.baseUrl}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ callsign: 'k1ymi', password: 'secret' })
        });
        assert.equal(loginResp.status, 200);
        const sysopCookie = extractCookie(loginResp);
        assert.match(sysopCookie, /^jnos_bbs_session=/);

        // 2. Check /api/bbs/me
        const me = await (await fetch(`${stack.baseUrl}/api/bbs/me`, { headers: { Cookie: sysopCookie } })).json();
        assert.equal(me.callsign, 'K1YMI');
        assert.equal(me.isSysop, true);
        assert.equal(me.allowRawTerminal, true);

        // 3. List areas + full Scan (AN) + messages + verbose read
        const areas = await (await fetch(`${stack.baseUrl}/api/bbs/areas`, { headers: { Cookie: sysopCookie } })).json();
        assert.ok(areas.areas.some((a) => a.id === 'k1ymi'));
        assert.ok(areas.areas.some((a) => a.id === 'hold'));
        // Even with real JNOS AN (names only), broker probes exact unread counts
        assert.equal(areas.areas.find((a) => a.id === 'k1ymi').unread, 2);
        assert.equal(areas.areas.find((a) => a.id === 'usa').unread, 1);

        const scanned = await (
            await fetch(`${stack.baseUrl}/api/bbs/areas?scan=1`, { headers: { Cookie: sysopCookie } })
        ).json();
        assert.equal(scanned.scanned, true);
        assert.equal(scanned.currentArea, 'k1ymi');
        assert.equal(scanned.areas.find((a) => a.id === 'usa').total, 2);
        assert.equal(scanned.areas.find((a) => a.id === 'usa').unread, 1);
        assert.equal(scanned.areas.find((a) => a.id === 'wx').total, 1);
        assert.equal(scanned.areas.find((a) => a.id === 'wx').unread, 0);

        const msgs = await (
            await fetch(`${stack.baseUrl}/api/bbs/areas/k1ymi/messages`, { headers: { Cookie: sysopCookie } })
        ).json();
        assert.equal(msgs.messages.length, 3);

        const detail = await (
            await fetch(`${stack.baseUrl}/api/bbs/areas/k1ymi/messages/3?verbose=1`, { headers: { Cookie: sysopCookie } })
        ).json();
        assert.equal(detail.num, 3);
        assert.equal(detail.rLines.length, 2);

        // 4. Send message via SP + CSRF rejection on cross-origin POST
        const csrfBlock = await fetch(`${stack.baseUrl}/api/bbs/messages`, {
            method: 'POST',
            headers: {
                Cookie: sysopCookie,
                'Content-Type': 'application/json',
                Origin: 'https://evil.example'
            },
            body: JSON.stringify({ type: 'SP', to: 'n2nov', subject: 'Bad', body: 'Blocked' })
        });
        assert.equal(csrfBlock.status, 403);

        const sent = await fetch(`${stack.baseUrl}/api/bbs/messages`, {
            method: 'POST',
            headers: { Cookie: sysopCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'SC',
                to: 'n2nov',
                cc: 'n2mh',
                subject: 'Web BBS Test',
                body: 'Hello from standalone Web BBS!\n/EX\nStill here!'
            })
        });
        assert.equal(sent.status, 201);

        // 5. Release held message
        const holdRes = await fetch(`${stack.baseUrl}/api/bbs/areas/hold/messages/1/hold`, {
            method: 'POST',
            headers: { Cookie: sysopCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'release' })
        });
        assert.equal(holdRes.status, 200);
        const holdJson = await holdRes.json();
        assert.equal(holdJson.holdOutcome, 'release');

        // 6. Files list, download, upload
        const files = await (await fetch(`${stack.baseUrl}/api/bbs/files`, { headers: { Cookie: sysopCookie } })).json();
        assert.ok(files.files.some((f) => f.name === 'jnos-help.txt'));

        const dlResp = await fetch(`${stack.baseUrl}/api/bbs/files/jnos-help.txt`, {
            headers: { Cookie: sysopCookie }
        });
        assert.equal(dlResp.status, 200);
        assert.match(await dlResp.text(), /Quick Help/);

        // 7. Node tools (WP & ports)
        const wp = await (
            await fetch(`${stack.baseUrl}/api/bbs/tools/wp?arg=N2NOV`, { headers: { Cookie: sysopCookie } })
        ).json();
        assert.match(wp.output, /N2NOV @ n2nov\.ampr\.org/);

        // 8. Sysop raw command allowed; regular user blocked from raw command!
        const rawOk = await fetch(`${stack.baseUrl}/api/bbs/raw`, {
            method: 'POST',
            headers: { Cookie: sysopCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ command: 'P' })
        });
        assert.equal(rawOk.status, 200);

        const regLogin = await fetch(`${stack.baseUrl}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ callsign: 'N2NOV', password: 'hamradio' })
        });
        assert.equal(regLogin.status, 200);
        const regCookie = extractCookie(regLogin);

        const rawDenied = await fetch(`${stack.baseUrl}/api/bbs/raw`, {
            method: 'POST',
            headers: { Cookie: regCookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ command: 'P' })
        });
        assert.equal(rawDenied.status, 403);

        // 9. Clean logout sends B to JNOS and invalidates cookie
        const byeResp = await fetch(`${stack.baseUrl}/logout`, {
            method: 'POST',
            headers: { Cookie: sysopCookie, Accept: 'application/json' }
        });
        assert.equal(byeResp.status, 200);
        assert.ok(stack.mock.stats.cleanByes >= 1);

        const afterLogout = await fetch(`${stack.baseUrl}/api/bbs/me`, { headers: { Cookie: sysopCookie } });
        assert.equal(afterLogout.status, 401);
    } finally {
        await stack.close();
    }
});
