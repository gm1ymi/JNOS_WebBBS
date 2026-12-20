'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JnosBroker, JnosBrokerError } = require('../src/bbs/jnosBroker');
const { createMockJnosMailboxServer } = require('../scripts/mock-jnos-server');

async function startMock(options = {}) {
    const mock = createMockJnosMailboxServer(options);
    await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
    const port = mock.server.address().port;
    return {
        ...mock,
        port,
        close: () => new Promise((resolve) => mock.server.close(resolve))
    };
}

test('JnosBroker logs in, normalizes XM 0 / XA / X, serializes concurrent commands, and sends clean B on close', async () => {
    const mock = await startMock({ initialExpert: false, initialAreaPrefix: false });
    const broker = new JnosBroker({
        jnosHost: '127.0.0.1',
        jnosPort: mock.port,
        bbsMaxSessions: 2
    });

    try {
        const session = await broker.createAuthenticatedSession({
            callsign: 'K1YMI',
            password: 'secret',
            isSysop: true
        });
        assert.equal(session.normalized, true);
        assert.equal(session.currentArea, 'k1ymi');

        // Run concurrent requests — broker queue MUST serialize them cleanly without interleaving
        const [areas, msgs, info] = await Promise.all([
            session.listAreas(),
            session.listMessages('k1ymi'),
            session.runTool('info')
        ]);

        assert.ok(areas.areas.some((a) => a.id === 'k1ymi' && a.type === 'private'));
        assert.ok(areas.areas.some((a) => a.id === 'hold' && a.type === 'hold'));
        assert.equal(msgs.messages.length, 3);
        assert.match(info.output, /JNOS 2\.0r/);

        // Password must NEVER appear in protocol log
        const protoText = session.getProtocolLog().map((e) => e.text).join('\n');
        assert.equal(protoText.includes('secret'), false);
        assert.match(protoText, /Password: \*{8}/);

        await broker.closeSession(session.id);
        assert.equal(mock.stats.cleanByes, 1);
    } finally {
        await broker.closeAll();
        await mock.close();
    }
});

test('JnosBroker does NOT toggle off XA/X when JNOS user already has expert+area prompt active', async () => {
    const mock = await startMock({ initialExpert: true, initialAreaPrefix: true });
    const broker = new JnosBroker({ jnosHost: '127.0.0.1', jnosPort: mock.port });

    try {
        const session = await broker.createAuthenticatedSession({
            callsign: 'K1YMI',
            password: 'secret',
            isSysop: true
        });
        assert.equal(session.normalized, true);
        assert.equal(mock.stats.lastCommands.includes('XA'), false);
        assert.equal(mock.stats.lastCommands.includes('X'), false);
        assert.equal(mock.stats.lastCommands.includes('XM 0'), true);
    } finally {
        await broker.closeAll();
        await mock.close();
    }
});

test('JnosBroker safely reads held messages without releasing, then releases explicitly, and handles Mbsendquery + /EX escaping', async () => {
    const mock = await startMock({ sendQuery: true });
    const broker = new JnosBroker({ jnosHost: '127.0.0.1', jnosPort: mock.port });

    try {
        const session = await broker.createAuthenticatedSession({
            callsign: 'K1YMI',
            password: 'secret',
            isSysop: true
        });

        // Safe read keeps hold intact
        const read1 = await session.readMessage('hold', 1, { verbose: true });
        assert.equal(read1.holdPrompted, true);
        assert.equal(read1.holdOutcome, 'kept_held');
        assert.equal(mock.data.areas.hold[0].status, 'H');

        // Explicit release clears BM_HOLD
        const read2 = await session.readMessage('hold', 1, { holdAction: 'release' });
        assert.equal(read2.holdOutcome, 'release');
        assert.equal(mock.data.areas.hold[0].status, 'Y');

        // Send with `/EX` inside body + Mbsendquery enabled -> body is escaped and message still completes!
        const sent = await session.sendMessage({
            type: 'SP',
            to: 'k1ymi',
            subject: 'Escape test',
            body: 'Line 1\n/EX\nLine after slash-ex\n\x01not-aborted'
        });
        assert.equal(sent.ok, true);
        const created = mock.data.areas.k1ymi[mock.data.areas.k1ymi.length - 1];
        assert.equal(created.subject, 'Escape test');
        assert.match(created.body, / \/EX/);
        assert.match(created.body, /Line after slash-ex/);

        // Binary download via DU + text upload via U
        const bin = await session.downloadFile('sample.bin', { binary: true });
        assert.deepEqual(bin.content, mock.data.files['sample.bin'].content);

        const up = await session.uploadTextFile('notes.txt', 'Line A\n/EX\nLine B');
        assert.equal(up.ok, true);
        assert.ok(mock.data.files['notes.txt']);
    } finally {
        await broker.closeAll();
        await mock.close();
    }
});

test('JnosBroker enforces BBS_MAX_SESSIONS cap and reaps idle sessions cleanly with B', async () => {
    const mock = await startMock();
    const broker = new JnosBroker({
        jnosHost: '127.0.0.1',
        jnosPort: mock.port,
        bbsMaxSessions: 1,
        bbsIdleTimeoutSeconds: 30
    });

    try {
        const s1 = await broker.createAuthenticatedSession({ callsign: 'K1YMI', password: 'secret' });
        await assert.rejects(
            () => broker.createAuthenticatedSession({ callsign: 'N2NOV', password: 'hamradio' }),
            (err) => err instanceof JnosBrokerError && err.code === 'CAPACITY' && err.statusCode === 503
        );

        // Simulate idle session aging past timeout
        s1.lastActivityAt = Date.now() - 60_000;
        const reaped = await broker.reapIdleSessions();
        assert.equal(reaped, 1);
        assert.equal(broker.getActiveCount(), 0);
        assert.equal(mock.stats.cleanByes, 1);
    } finally {
        await broker.closeAll();
        await mock.close();
    }
});
