'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    parseConversLine,
    parseConversWhoLine,
    sanitizeConversInput
} = require('../src/bbs/conversBridge');

test('parseConversLine classifies chat, system, and private /msg lines', () => {
    const msg = parseConversLine('<n2nov>: Afternoon all on axip0');
    assert.equal(msg.type, 'message');
    assert.equal(msg.from, 'n2nov');
    assert.equal(msg.text, 'Afternoon all on axip0');

    const sys = parseConversLine('*** (13:41) n2mh signed on.');
    assert.equal(sys.type, 'system');
    assert.equal(sys.text, '(13:41) n2mh signed on.');

    const priv = parseConversLine('*k2jji* meet on channel 100');
    assert.equal(priv.type, 'private');
    assert.equal(priv.from, 'k2jji');
    assert.equal(priv.text, 'meet on channel 100');
});

test('parseConversWhoLine parses tabular and quick /who outputs', () => {
    const row = parseConversWhoLine('n2nov      n2nov       axip0             0  01:12  Charles');
    assert.deepEqual(row, {
        callsign: 'n2nov',
        host: 'n2nov',
        via: 'axip0',
        channel: 0,
        time: '01:12',
        personal: 'Charles'
    });

    const quick = parseConversWhoLine('Channel 100 (Packet Net): k1ymi n2nov nc2c');
    assert.equal(quick.quickChannel, 100);
    assert.equal(quick.users.length, 3);
    assert.equal(quick.users[1].callsign, 'n2nov');
});

test('sanitizeConversInput strips control chars and blocks /name callsign spoofing', () => {
    assert.equal(sanitizeConversInput('/name W1AW 0').ok, false);
    assert.equal(sanitizeConversInput('/bye').ok, false);
    const ok = sanitizeConversInput('Hello\r\npacket\x07 world');
    assert.equal(ok.ok, true);
    assert.equal(ok.text, 'Hellopacket world');
});
