'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    sanitizeSingleLineArg,
    sanitizeFilename,
    sanitizeRecipient,
    sanitizeCcList,
    sanitizeMessageBody,
    parseAreaList,
    parseMessageList,
    parseMessageBody,
    parseFileListing,
    uudecode,
    parseWhitepages
} = require('../src/bbs/bbsParsers');
const { uuencodeBuffer } = require('../scripts/mock-jnos-server');

test('parseAreaList merges AF descriptions with AN unread counts', () => {
    const af = [
        'Current message area is: k1ymi',
        '',
        'Available areas are:',
        '',
        'k1ymi       Your private mail area',
        '# comment line ignored',
        'hold        Held messages awaiting sysop review',
        'usa         US General Bulletins',
        'wx          Weather & Space Weather'
    ].join('\n');

    const an = [
        'k1ymi: 4 messages -  2 new.',
        'hold: 1 message -  1 new.',
        'usa: 14 messages -  1 new.'
    ].join('\n');

    const parsed = parseAreaList(af, an, 'K1YMI');
    assert.equal(parsed.currentArea, 'k1ymi');
    assert.equal(parsed.areas.length, 4);

    const priv = parsed.areas.find((a) => a.id === 'k1ymi');
    assert.equal(priv.type, 'private');
    assert.equal(priv.unread, 2);
    assert.equal(priv.total, 4);

    const hold = parsed.areas.find((a) => a.id === 'hold');
    assert.equal(hold.type, 'hold');
    assert.equal(hold.unread, 1);

    const wx = parsed.areas.find((a) => a.id === 'wx');
    assert.equal(wx.type, 'public');
    assert.equal(wx.unread, 0);
});

test('parseAreaList parses real JNOS 2.0r multi-line AN output (area names without counts)', () => {
    const af = [
        'Current message area is: k1ymi',
        '',
        'Available areas are:',
        '',
        'k1ymi       Your private mail area',
        'usa         US General Bulletins',
        'wx          Weather & Space Weather',
        'packet      AX.25 Tech',
        'amsat       Satellites',
        'all         All Bulletins',
        'tech        Tech Talk',
        'ares        EmComm'
    ].join('\n');

    const an = [
        'New mail in: usa  wx  packet  amsat  all  ',
        'tech  ares  '
    ].join('\n');

    const parsed = parseAreaList(af, an, 'K1YMI');
    for (const id of ['usa', 'wx', 'packet', 'amsat', 'all', 'tech', 'ares']) {
        const area = parsed.areas.find((a) => a.id === id);
        assert.ok(area, `expected area ${id}`);
        assert.equal(area.flaggedNew, true, `expected ${id} flaggedNew`);
    }
    const priv = parsed.areas.find((a) => a.id === 'k1ymi');
    assert.equal(priv.flaggedNew, false);
});

test('parseMessageList parses exact bmutil.c:409-413 fixed-column rows', () => {
    const output = [
        'Mail area: k1ymi',
        '3 messages -  2 new',
        '',
        'St.  #  TO            FROM     DATE   SIZE SUBJECT',
        '  Y   1 k1ymi         n2mh     Dec 17  512 NET/ROM quality tuning notes',
        ' DN   2 k1ymi         k2jji    Dec 19  302 Forwarding schedule update',
        '> H   3 hold          n2nov    Dec 20  418 AX.25 v2.2 link check on axip0'
    ].join('\n');

    const parsed = parseMessageList(output);
    assert.equal(parsed.area, 'k1ymi');
    assert.equal(parsed.total, 3);
    assert.equal(parsed.unread, 2);
    assert.equal(parsed.messages.length, 3);

    assert.deepEqual(parsed.messages[0], {
        current: false,
        deleted: false,
        status: 'Y',
        num: 1,
        to: 'k1ymi',
        from: 'n2mh',
        date: 'Dec 17',
        size: 512,
        subject: 'NET/ROM quality tuning notes'
    });

    assert.equal(parsed.messages[1].deleted, true);
    assert.equal(parsed.messages[1].status, 'N');
    assert.equal(parsed.messages[2].current, true);
    assert.equal(parsed.messages[2].status, 'H');
});

test('parseMessageBody separates RFC822 headers, R: lines, held flag, and body', () => {
    const raw = [
        'Message #3 [Held]',
        'From n2nov@n2nov.ampr.org Sun Dec 20 18:13:00 2026',
        'Message-Id: <158921@n2nov.ampr.org>',
        'From: n2nov@n2nov.ampr.org',
        'To: k1ymi',
        'Date: Dec 20 2026 18:13:00 EST',
        'Subject: AX.25 v2.2 link check',
        '',
        'R:261220/1812Z 4421@N2NOV.#NYC.NY.USA.NOAM FBB7.07',
        'R:261220/1813Z 158921@K1YMI.#MV.NY.USA.NOAM JNOS2.0r',
        '',
        'Hi Andrew,',
        '',
        '73 de N2NOV'
    ].join('\n');

    const parsed = parseMessageBody(raw, { verbose: true });
    assert.equal(parsed.num, 3);
    assert.equal(parsed.held, true);
    assert.equal(parsed.deleted, false);
    assert.equal(parsed.from, 'n2nov@n2nov.ampr.org');
    assert.equal(parsed.subject, 'AX.25 v2.2 link check');
    assert.equal(parsed.messageId, '<158921@n2nov.ampr.org>');
    assert.equal(parsed.rLines.length, 2);
    assert.equal(parsed.body, 'Hi Andrew,\n\n73 de N2NOV');
});

test('sanitizeMessageBody escapes /EX lines and strips CTRL-A / CTRL-Z / control chars', () => {
    const input = 'Hello\n/EX\n/ex\n  /Ex  \n\x01abort\n\x1aeof\n\tindented line\r\nOK';
    const lines = sanitizeMessageBody(input);
    assert.deepEqual(lines, [
        'Hello',
        ' /EX',
        ' /ex',
        ' /Ex',
        'abort',
        'eof',
        '\tindented line',
        'OK'
    ]);
});

test('Sanitizers reject traversal, newlines, and JNOS command injection chars', () => {
    assert.equal(sanitizeFilename('../etc/passwd'), null);
    assert.equal(sanitizeFilename('good-file_1.txt'), 'good-file_1.txt');
    assert.equal(sanitizeRecipient('n2nov@n2nov.ampr.org'), 'n2nov@n2nov.ampr.org');
    assert.equal(sanitizeRecipient('n2nov < spoofed'), null);
    assert.equal(sanitizeRecipient('n2nov\r\nK 1'), null);
    assert.equal(sanitizeCcList('n2mh, k2jji@k2jji.ampr.org'), 'n2mh, k2jji@k2jji.ampr.org');
    assert.equal(sanitizeSingleLineArg('usa\r\nB'), null);
});

test('parseFileListing and uudecode handle JNOS W and DU outputs', () => {
    const wOut = [
        '-rw-r--r-- 1 root root 14512 Dec 10 14:22 jnos-help.txt',
        'drwxr-xr-x 2 root root  4096 Dec 11 09:00 manuals',
        'ares-freqs.csv   3100  2026-11-28  Local packet channels'
    ].join('\n');

    const listing = parseFileListing(wOut);
    assert.equal(listing.error, null);
    assert.equal(listing.files.length, 3);
    assert.equal(listing.files[0].name, 'jnos-help.txt');
    assert.equal(listing.files[0].size, 14512);
    assert.equal(listing.files[1].isDir, true);
    assert.equal(listing.files[2].description, 'Local packet channels');

    const original = Buffer.from([0x00, 0x01, 0x02, 0x41, 0x42, 0x7f, 0x80, 0xff]);
    const encoded = uuencodeBuffer(original, 'test.bin');
    const decoded = uudecode(encoded);
    assert.ok(decoded);
    assert.equal(decoded.filename, 'test.bin');
    assert.deepEqual(decoded.buffer, original);
});

test('parseWhitepages extracts callsign and hierarchical address', () => {
    const wp = parseWhitepages('N2NOV @ n2nov.ampr.org (#NYC.NY.USA.NOAM)\nHome BBS: N2NOV.NY.USA.NOAM');
    assert.equal(wp.entries.length, 1);
    assert.equal(wp.entries[0].callsign, 'N2NOV');
    assert.equal(wp.entries[0].address, 'n2nov.ampr.org');
});
