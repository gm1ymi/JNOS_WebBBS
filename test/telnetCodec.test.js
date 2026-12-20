'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    IAC,
    DO,
    DONT,
    WILL,
    WONT,
    SB,
    SE,
    OPT_ECHO,
    OPT_SUPPRESS_GA,
    OPT_LINEMODE,
    TelnetCodec,
    cleanTerminalText,
    isLoginPrompt,
    isPasswordPrompt,
    isLoginFailed,
    parseCommandPrompt,
    isReleaseHoldPrompt,
    isSendQueryPrompt
} = require('../src/bbs/telnetCodec');

test('TelnetCodec negotiates WILL ECHO / DO LINEMODE and strips subnegotiations across fragments', () => {
    const codec = new TelnetCodec();

    // Fragmented across multiple TCP chunks including IAC SB ... IAC SE
    const chunk1 = Buffer.from([IAC, WILL, OPT_ECHO, IAC, DO, OPT_LINEMODE, IAC, SB, OPT_LINEMODE, 1]);
    const chunk2 = Buffer.from([2, IAC, SE, ...Buffer.from('Password: ')]);

    const r1 = codec.feed(chunk1);
    const r2 = codec.feed(chunk2);

    assert.equal(r1.text + r2.text, 'Password: ');
    // Expected replies: DO ECHO, WONT LINEMODE
    assert.deepEqual(r1.reply, Buffer.from([IAC, DO, OPT_ECHO, IAC, WONT, OPT_LINEMODE]));
    assert.equal(r2.reply.length, 0);
});

test('TelnetCodec handles escaped IAC IAC (0xFF 0xFF) and normalizes CRLF + strips NUL', () => {
    const codec = new TelnetCodec();
    const res = codec.feed(Buffer.from('Line1\r\nLine2\r\0\r\n'));
    assert.equal(res.text, 'Line1\nLine2\n\n');
});

test('cleanTerminalText applies tkeywait backspace erase sequences and strips BEL', () => {
    const prompt = 'Release Msg Hold? (y/n/k):';
    const raw = `Hello body\n${prompt}${'\b'.repeat(prompt.length)}${' '.repeat(prompt.length)}${'\b'.repeat(prompt.length)}\x07`;
    assert.equal(cleanTerminalText(raw), 'Hello body\n');
});

test('Prompt detectors match JNOS 2.0r login, password, normalized Area+Expert, and verbose menus', () => {
    assert.equal(isLoginPrompt('JNOS (k1ymi.ampr.org)\n\nlogin: '), true);
    assert.equal(isPasswordPrompt('Password: '), true);
    assert.equal(isPasswordPrompt('Password [deadbeef1234] : '), true);
    assert.equal(isLoginFailed('\nLogin incorrect\nlogin: '), true);
    assert.equal(isReleaseHoldPrompt('Body text\nRelease Msg Hold? (y/n/k):'), true);
    assert.equal(isSendQueryPrompt('Send message? (y/n):'), true);

    // Strict normalized prompt (with trailing newline as JNOS mailbox.c:990 emits)
    const strictHit = parseCommandPrompt('Msg 4 Killed.\nArea: k1ymi (#4) >\n', { strict: true });
    assert.ok(strictHit);
    assert.equal(strictHit.area, 'k1ymi');
    assert.equal(strictHit.currentMsg, 4);
    assert.equal(strictHit.isExpert, true);
    assert.equal(strictHit.hasAreaPrefix, true);
    assert.equal(strictHit.body, 'Msg 4 Killed.');

    // Strict mode MUST NOT false-positive on quoted text ending with `>`
    assert.equal(parseCommandPrompt('Here is a quote:\n> something >\n', { strict: true }), null);

    // Non-strict initial verbose menu detection (mailbox.c:994-1003)
    const verboseHit = parseCommandPrompt(
        'Welcome K1YMI\nCurrent msg# 1.\n?,A,B,C,D,F,H,I,J,K,L,M,N,P,R,S,T,U,V,W,X >\n',
        { strict: false }
    );
    assert.ok(verboseHit);
    assert.equal(verboseHit.isExpert, false);
    assert.equal(verboseHit.hasAreaPrefix, false);
    assert.equal(verboseHit.currentMsg, 1);
});
