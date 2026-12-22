'use strict';

const net = require('net');
const { IAC, WILL, WONT, DO, DONT, SB, SE, OPT_ECHO, OPT_SUPPRESS_GA, OPT_LINEMODE } = require('../src/bbs/telnetCodec');

/**
 * UUencodes a Buffer identically to JNOS mboxfile.c:51-98 for testing `DU <filename>`.
 */
function uuencodeBuffer(buf, filename = 'file.bin') {
    const lines = [`begin 644 ${filename}`];
    for (let offset = 0; offset < buf.length; offset += 45) {
        const chunk = buf.subarray(offset, Math.min(offset + 45, buf.length));
        let line = String.fromCharCode(chunk.length + 32);
        for (let i = 0; i < chunk.length; i += 3) {
            const b0 = chunk[i];
            const b1 = i + 1 < chunk.length ? chunk[i + 1] : 0;
            const b2 = i + 2 < chunk.length ? chunk[i + 2] : 0;
            const c0 = (b0 >> 2) & 0x3f;
            const c1 = (((b0 << 4) & 0x30) | ((b1 >> 4) & 0x0f)) & 0x3f;
            const c2 = (((b1 << 2) & 0x3c) | ((b2 >> 6) & 0x03)) & 0x3f;
            const c3 = b2 & 0x3f;
            line +=
                String.fromCharCode(c0 + 32) +
                String.fromCharCode(c1 + 32) +
                String.fromCharCode(c2 + 32) +
                String.fromCharCode(c3 + 32);
        }
        lines.push(line);
    }
    lines.push(' ');
    lines.push('end');
    lines.push(`size ${buf.length}`);
    return lines.join('\r\n') + '\r\n';
}

function createDefaultDataset() {
    return {
        users: {
            k1ymi: { password: 'secret', sysop: true, canSend: true, canUpload: true },
            n2nov: { password: 'hamradio', sysop: false, canSend: true, canUpload: false },
            n2mh: { password: 'packet', sysop: false, canSend: true, canUpload: true }
        },
        areaMeta: [
            { id: 'hold', desc: 'Held messages awaiting sysop review' },
            { id: 'usa', desc: 'US General Bulletins' },
            { id: 'wx', desc: 'Weather & Space Weather' },
            { id: 'packet', desc: 'AX.25 / JNOS / NETROM Tech' },
            { id: 'amsat', desc: 'Amateur Satellite News' }
        ],
        areas: {
            k1ymi: [
                {
                    num: 1,
                    status: 'Y',
                    deleted: false,
                    to: 'k1ymi',
                    from: 'n2mh',
                    date: 'Dec 17',
                    size: 512,
                    subject: 'NET/ROM quality tuning notes',
                    msgId: '<77301@n2mh.ampr.org>',
                    rLines: ['R:261217/1420Z 77301@N2MH.#NNJ.NJ.USA.NOAM JNOS2.0r'],
                    body: 'Good signal on axip2. Suggested quality 192 for LFALLS <-> MHNOD.\n\n73 de Mark, N2MH'
                },
                {
                    num: 2,
                    status: 'N',
                    deleted: false,
                    to: 'k1ymi',
                    from: 'k2jji',
                    date: 'Dec 19',
                    size: 302,
                    subject: 'Forwarding schedule update',
                    msgId: '<88412@k2jji.ampr.org>',
                    rLines: ['R:261219/2204Z 88412@K2JJI.#ENY.NY.USA.NOAM JNOS2.0r'],
                    body: 'Andrew,\n\nI bumped our mbox kick interval to every 30 minutes.\nEverything queued cleanly tonight.\n\n73, K2JJI'
                },
                {
                    num: 3,
                    status: 'N',
                    deleted: false,
                    to: 'k1ymi',
                    from: 'n2nov',
                    date: 'Dec 20',
                    size: 418,
                    subject: 'AX.25 v2.2 link check on axip0',
                    msgId: '<158921@n2nov.ampr.org>',
                    rLines: [
                        'R:261220/1812Z 4421@N2NOV.#NYC.NY.USA.NOAM [Staten Island, NY] FBB7.07',
                        'R:261220/1813Z 158921@K1YMI.#MV.NY.USA.NOAM [Little Falls, NY] JNOS2.0r'
                    ],
                    body: 'Hi Andrew,\n\nSaw your JNOS 2.0r dashboard tracking SABME/XID frames cleanly on axip0.\nLet me know when you want to test the new HTML BBS frontend over 44net!\n\n73 de Charles, N2NOV'
                }
            ],
            n2nov: [
                {
                    num: 1,
                    status: 'N',
                    deleted: false,
                    to: 'n2nov',
                    from: 'k1ymi',
                    date: 'Dec 20',
                    size: 240,
                    subject: 'Welcome to K1YMI Web BBS',
                    msgId: '<158922@k1ymi.ampr.org>',
                    rLines: ['R:261220/1830Z 158922@K1YMI.#MV.NY.USA.NOAM JNOS2.0r'],
                    body: 'Testing private mailbox isolation for N2NOV.\n\n73 de K1YMI'
                }
            ],
            hold: [
                {
                    num: 1,
                    status: 'H',
                    deleted: false,
                    to: 'wx',
                    from: 'n2mh',
                    date: 'Dec 20',
                    size: 840,
                    subject: 'Flash Flood Watch: Mohawk Valley NY',
                    msgId: '<Y1H307R_PWXB@n2mh.bbs>',
                    rLines: ['R:261220/1259Z @:N2MH.#NNJ.NJ.USA.NOAM'],
                    body: 'NWS Bulletin held for sysop review.\nRelease hold to approve and clear BM_HOLD.'
                }
            ],
            usa: [
                {
                    num: 1,
                    status: 'Y',
                    deleted: false,
                    to: 'usa',
                    from: 've4klm',
                    date: 'Dec 15',
                    size: 960,
                    subject: 'JNOS 2.0r maintenance notes',
                    msgId: '<20261215@ve4klm.ampr.org>',
                    rLines: ['R:261215/1600Z @:VE4KLM.#MB.CAN.NOAM'],
                    body: 'Reminder to keep AxHeardFile backups scheduled via AT commands.\n\n73 Maiko, VE4KLM'
                },
                {
                    num: 2,
                    status: 'N',
                    deleted: false,
                    to: 'usa',
                    from: 'w1aw',
                    date: 'Dec 20',
                    size: 1240,
                    subject: 'ARLB022 Amateur Radio Packet Update',
                    msgId: '<ARLB022@w1aw.ct.usa.noam>',
                    rLines: [
                        'R:261220/1100Z @:W1AW.#CT.CT.USA.NOAM',
                        'R:261220/1115Z @:N2NOV.#NYC.NY.USA.NOAM'
                    ],
                    body: 'QST de W1AW\nARRL Bulletin 22 ARLB022\nRegional packet networks continue expanding AX.25 v2.2.\nNNNN'
                }
            ],
            wx: [
                {
                    num: 1,
                    status: 'Y',
                    deleted: false,
                    to: 'wx',
                    from: 'n4sd',
                    date: 'Dec 20',
                    size: 1520,
                    subject: 'Space Weather 3-Day Forecast (SFI 178)',
                    msgId: '<99104@n4sd.bbs>',
                    rLines: ['R:261220/0600Z @:N4SD.#NC.USA.NOAM'],
                    body: 'Solar Flux Index: 178\nGeomagnetic Field: Quiet (Kp=2)\nHF Propagation: Good on 20m/15m/10m.'
                }
            ],
            packet: [],
            amsat: []
        },
        files: {
            'jnos-help.txt': {
                modified: '2026-12-10',
                description: 'Quick reference for K1YMI BBS & packet commands',
                content: Buffer.from('K1YMI-4 JNOS 2.0r Quick Help\nCommands: A, L, R, V, SP, SB, SR, SC, K, W, D, U, WP, B\n', 'utf8')
            },
            'netrom-nodes.txt': {
                modified: '2026-12-19',
                description: 'Regional Northeast NET/ROM aliases & frequencies',
                content: Buffer.from('LFALLS:K1YMI-4\nNOVNOD:N2NOV-7\nMHNOD:N2MH-8\nUFNOD:NC2C-1\n', 'utf8')
            },
            'sample.bin': {
                modified: '2026-12-20',
                description: 'Binary test payload for DU uuencode verification',
                content: Buffer.from([0x00, 0x01, 0x02, 0x7f, 0x80, 0xfe, 0xff, 0x41, 0x42, 0x43])
            }
        }
    };
}

/**
 * Starts a local mock JNOS 2.0r Mailbox TCP server matching JNOS 2.0r C behavior.
 */
function createMockJnosMailboxServer(options = {}) {
    const data = options.dataset || createDefaultDataset();
    const initialExpert = options.initialExpert ?? false;
    const initialAreaPrefix = options.initialAreaPrefix ?? false;
    const sendQuery = options.sendQuery ?? false;
    const stats = { connections: 0, cleanByes: 0, lastCommands: [] };

    const server = net.createServer((socket) => {
        stats.connections++;
        const state = {
            phase: 'LOGIN', // LOGIN | PASSWORD | CMD | SEND_CC | SEND_SUBJ | SEND_BODY | SEND_QUERY | HOLD_WAIT | UPLOAD_BODY
            user: null,
            userRec: null,
            area: '',
            currentMsg: 1,
            expert: initialExpert,
            areaPrefix: initialAreaPrefix,
            morerows: 24,
            pendingSend: null,
            pendingHold: null,
            pendingUpload: null,
            lineBuf: ''
        };

        function sendPrompt() {
            let out = '';
            if (state.areaPrefix) {
                out += `Area: ${state.area} `;
            }
            if (state.expert) {
                out += `(#${state.currentMsg}) >\r\n`;
            } else {
                out += `Current msg# ${state.currentMsg}.\r\n?,A,B,C,D,F,H,I,J,K,L,M,N,P,R,S,T,U,V,W,X >\r\n`;
            }
            socket.write(out);
        }

        function formatListLine(m) {
            const cur = m.num === state.currentMsg ? '>' : ' ';
            const del = m.deleted ? 'D' : ' ';
            const st = m.status;
            const num = String(m.num).padStart(3, ' ');
            const to = m.to.slice(0, 13).padEnd(13, ' ');
            const from = m.from.slice(0, 8).padEnd(8, ' ');
            const date = m.date.slice(0, 6).padEnd(6, ' ');
            const size = String(m.size).padStart(4, ' ');
            const subj = m.subject.slice(0, 35);
            return `${cur}${del}${st} ${num} ${to} ${from} ${date} ${size} ${subj}\r\n`;
        }

        function handleCommand(rawLine) {
            const line = rawLine.trim();
            stats.lastCommands.push(line);
            if (stats.lastCommands.length > 50) stats.lastCommands.shift();

            const parts = line.split(/\s+/).filter(Boolean);
            if (parts.length === 0) {
                sendPrompt();
                return;
            }
            const cmdUpper = parts[0].toUpperCase();

            // Bye
            if (cmdUpper === 'B' || cmdUpper === 'BYE') {
                stats.cleanByes++;
                socket.write(`Thank you ${state.user.toUpperCase()}, for calling k1ymi.ampr.org JNOS.\r\n`);
                socket.end();
                return;
            }

            // Expert / Area / More toggles (mailbox.c:2127-2136)
            if (cmdUpper === 'XM') {
                state.morerows = parts[1] !== undefined ? parseInt(parts[1], 10) : state.morerows;
                sendPrompt();
                return;
            }
            if (cmdUpper === 'XA') {
                state.areaPrefix = !state.areaPrefix;
                sendPrompt();
                return;
            }
            if (cmdUpper === 'X') {
                state.expert = !state.expert;
                sendPrompt();
                return;
            }

            // Areas: AF, AN, A [name]
            if (cmdUpper === 'AF') {
                let out = `Current message area is: ${state.area}\r\n\r\nAvailable areas are:\r\n\r\n`;
                out += `${state.user.padEnd(10, ' ')}  Your private mail area\r\n`;
                for (const meta of data.areaMeta) {
                    if (meta.id === 'hold' && !state.userRec.sysop) continue;
                    out += `${meta.id.padEnd(10, ' ')}  ${meta.desc}\r\n`;
                }
                socket.write(out);
                sendPrompt();
                return;
            }
            if (cmdUpper === 'AN') {
                // Exact JNOS 2.0r listnewmail() format (mboxcmd.c:1076-1116):
                // prints ONLY area names (no counts), wrapping after 6 columns
                const withNew = [];
                for (const meta of data.areaMeta) {
                    if (meta.id === 'hold' && !state.userRec.sysop) continue;
                    const list = data.areas[meta.id] || [];
                    const newCnt = list.filter((m) => !m.deleted && (m.status === 'N' || m.status === 'H')).length;
                    if (newCnt > 0) withNew.push(meta.id);
                }
                if (withNew.length === 0) {
                    socket.write('No new bulletins since last login\r\n');
                } else {
                    let out = `New mail in: ${withNew[0]}  `;
                    let col = 2;
                    for (let i = 1; i < withNew.length; i++) {
                        out += `${withNew[i]}  `;
                        if (col++ === 6) {
                            out += '\r\n';
                            col = 0;
                        }
                    }
                    socket.write(out + '\r\n');
                }
                sendPrompt();
                return;
            }
            if (cmdUpper === 'A') {
                const target = (parts[1] || '').toLowerCase();
                if (!target) {
                    socket.write(`Current message area is: ${state.area}\r\n`);
                    sendPrompt();
                    return;
                }
                if (target === 'hold' && !state.userRec.sysop) {
                    socket.write(`No such message area: ${target}\r\n`);
                    sendPrompt();
                    return;
                }
                if (!data.areas[target]) {
                    socket.write(`No such message area: ${target}\r\n`);
                    sendPrompt();
                    return;
                }
                state.area = target;
                const list = data.areas[target];
                const newCnt = list.filter((m) => !m.deleted && (m.status === 'N' || m.status === 'H')).length;
                state.currentMsg = list.length ? list[0].num : 0;
                const prefix = target === state.user ? 'You have ' : `${target}: `;
                socket.write(`${prefix}${list.length} messages -  ${newCnt} new.\r\n`);
                sendPrompt();
                return;
            }

            // List: LA, L, LH, LS, L<, L>
            if (['LA', 'L', 'LH', 'LS', 'L<', 'L>'].includes(cmdUpper)) {
                const list = data.areas[state.area] || [];
                const arg = parts.slice(1).join(' ').toLowerCase();
                let filtered = list.slice();
                if (cmdUpper === 'L') {
                    filtered = filtered.filter((m) => m.status === 'N' || m.status === 'H');
                } else if (cmdUpper === 'LH') {
                    filtered = filtered.filter((m) => m.status === 'H');
                } else if (cmdUpper === 'LS') {
                    filtered = filtered.filter((m) => m.subject.toLowerCase().includes(arg));
                } else if (cmdUpper === 'L<') {
                    filtered = filtered.filter((m) => m.from.toLowerCase().includes(arg));
                } else if (cmdUpper === 'L>') {
                    filtered = filtered.filter((m) => m.to.toLowerCase().includes(arg));
                }

                const newCnt = list.filter((m) => m.status === 'N' || m.status === 'H').length;
                if (filtered.length === 0) {
                    socket.write(`Mail area: ${state.area}\r\n${list.length} messages -  ${newCnt} new\r\n\r\nNo messages\r\n`);
                } else {
                    let out = `Mail area: ${state.area}\r\n${list.length} messages -  ${newCnt} new\r\n\r\n`;
                    out += 'St.  #  TO            FROM     DATE   SIZE SUBJECT\r\n';
                    for (const m of filtered) {
                        out += formatListLine(m);
                    }
                    socket.write(out);
                }
                sendPrompt();
                return;
            }

            // Read / Verbose: R <n>, V <n>
            if (cmdUpper === 'R' || cmdUpper === 'V') {
                const num = parseInt(parts[1], 10);
                const list = data.areas[state.area] || [];
                const msg = list.find((m) => m.num === num);
                if (!msg) {
                    socket.write(`Invalid Message number ${num}\r\n`);
                    sendPrompt();
                    return;
                }
                state.currentMsg = msg.num;
                if (msg.status === 'N') msg.status = 'Y';

                const flagStr = msg.deleted ? '[Deleted]' : msg.status === 'H' ? '[Held]' : '';
                let out = `Message #${msg.num} ${flagStr}\r\n`;
                if (cmdUpper === 'V') {
                    out += `From ${msg.from}@${msg.from}.ampr.org Sun Dec 20 18:13:00 2026\r\n`;
                    out += `Message-Id: ${msg.msgId}\r\n`;
                }
                out += `From: ${msg.from}@${msg.from}.ampr.org\r\n`;
                out += `To: ${msg.to}\r\n`;
                if (msg.cc) out += `Cc: ${msg.cc}\r\n`;
                out += `Date: ${msg.date} 2026 18:13:00 EST\r\n`;
                out += `Subject: ${msg.subject}\r\n\r\n`;
                if (cmdUpper === 'V' && msg.rLines && msg.rLines.length) {
                    out += msg.rLines.join('\r\n') + '\r\n\r\n';
                }
                out += msg.body.replace(/\n/g, '\r\n') + '\r\n';
                socket.write(out);

                if (msg.status === 'H') {
                    state.phase = 'HOLD_WAIT';
                    state.pendingHold = msg;
                    socket.write(
                        Buffer.concat([
                            Buffer.from('Release Msg Hold? (y/n/k):'),
                            Buffer.from([IAC, WILL, OPT_ECHO, IAC, WILL, OPT_SUPPRESS_GA])
                        ])
                    );
                    return;
                }

                sendPrompt();
                return;
            }

            // Send: SP, SB, ST, SC, SR
            if (['SP', 'SB', 'ST', 'SC', 'SR'].includes(cmdUpper)) {
                if (!state.userRec.canSend) {
                    socket.write("Sorry, only mail to 'sysop' allowed!\r\n");
                    sendPrompt();
                    return;
                }
                if (cmdUpper === 'SR') {
                    const num = parseInt(parts[1] || String(state.currentMsg), 10);
                    const orig = (data.areas[state.area] || []).find((m) => m.num === num);
                    if (!orig) {
                        socket.write(`Invalid Message number ${num}\r\n`);
                        sendPrompt();
                        return;
                    }
                    const subj = /^Re:/i.test(orig.subject) ? orig.subject : `Re: ${orig.subject}`;
                    state.pendingSend = { type: 'SR', to: orig.from, cc: '', subject: subj, lines: [] };
                    state.phase = 'SEND_BODY';
                    socket.write(`Subject: ${subj}\r\nEnter message.  End with /EX or ^Z in first column (^A aborts):\r\n`);
                    return;
                }
                const to = parts[1];
                if (!to) {
                    socket.write('S command syntax error.\r\n');
                    sendPrompt();
                    return;
                }
                state.pendingSend = { type: cmdUpper, to, cc: '', subject: '', lines: [] };
                if (cmdUpper === 'SC') {
                    state.phase = 'SEND_CC';
                    socket.write('Cc: ');
                } else {
                    state.phase = 'SEND_SUBJ';
                    socket.write('Subject:\r\n');
                }
                return;
            }

            // Kill / Unkill: K <n>, KU <n>
            if (cmdUpper === 'K' || cmdUpper === 'KU') {
                const num = parseInt(parts[1], 10);
                const list = data.areas[state.area] || [];
                const msg = list.find((m) => m.num === num);
                if (!msg) {
                    socket.write(`Invalid Message number ${num}\r\n`);
                    sendPrompt();
                    return;
                }
                if (state.area !== state.user && !state.userRec.sysop) {
                    socket.write('Permission denied.\r\n');
                    sendPrompt();
                    return;
                }
                msg.deleted = cmdUpper === 'K';
                socket.write(`Msg ${num} ${cmdUpper === 'KU' ? 'Un-' : ''}Killed.\r\n`);
                sendPrompt();
                return;
            }

            // Move: MM <n> <area>
            if (cmdUpper === 'MM') {
                const num = parseInt(parts[1], 10);
                const target = (parts[2] || '').toLowerCase();
                const list = data.areas[state.area] || [];
                const idx = list.findIndex((m) => m.num === num);
                if (idx === -1) {
                    socket.write(`Invalid Message number ${num}\r\n`);
                    sendPrompt();
                    return;
                }
                if (!data.areas[target]) {
                    socket.write(`No such message area: ${target}\r\n`);
                    sendPrompt();
                    return;
                }
                const [msg] = list.splice(idx, 1);
                const targetList = data.areas[target];
                const nextNum = targetList.reduce((max, m) => Math.max(max, m.num), 0) + 1;
                msg.num = nextNum;
                msg.to = target;
                targetList.push(msg);
                socket.write(`Message #${num} moved to ${target} as #${nextNum}.\r\n`);
                sendPrompt();
                return;
            }

            // File Areas: W, D, DU, U
            if (cmdUpper === 'W') {
                let out = '';
                for (const [name, f] of Object.entries(data.files)) {
                    out += `${name.padEnd(22, ' ')} ${String(f.content.length).padStart(7, ' ')}  ${f.modified}  ${f.description}\r\n`;
                }
                socket.write(out);
                sendPrompt();
                return;
            }
            if (cmdUpper === 'D' || cmdUpper === 'DU') {
                const name = parts[1];
                const f = data.files[name];
                if (!f) {
                    socket.write(`Can't open "${name}": No such file or directory\r\n`);
                    sendPrompt();
                    return;
                }
                if (cmdUpper === 'DU') {
                    socket.write(uuencodeBuffer(f.content, name));
                } else {
                    socket.write(f.content.toString('utf8').replace(/\n/g, '\r\n'));
                    if (!f.content.toString('utf8').endsWith('\n')) socket.write('\r\n');
                }
                sendPrompt();
                return;
            }
            if (cmdUpper === 'U') {
                const name = parts[1];
                if (!state.userRec.canUpload) {
                    socket.write('Permission denied.\r\n');
                    sendPrompt();
                    return;
                }
                state.pendingUpload = { name, lines: [] };
                state.phase = 'UPLOAD_BODY';
                socket.write('Send file,  Enter message.  End with /EX or ^Z in first column (^A aborts):\r\n');
                return;
            }

            // Node tools
            if (cmdUpper === 'WP') {
                const call = (parts[1] || '').toUpperCase();
                socket.write(
                    `${call} @ ${call.toLowerCase()}.ampr.org (#NYC.NY.USA.NOAM)\r\nHome BBS: ${call}.NY.USA.NOAM\r\n`
                );
                sendPrompt();
                return;
            }
            if (cmdUpper === 'I') {
                socket.write(
                    'JNOS 2.0r (Linux) — K1YMI-4 (LFALLS)\r\nQTH: Mohawk Valley / Little Falls, NY\r\nPorts: vhf, uhf, axip0, axip2\r\n'
                );
                sendPrompt();
                return;
            }
            if (cmdUpper === '?' || cmdUpper === 'H') {
                socket.write('Commands: A AF AN B D DU F I IH J K KU L LA LH LS M MM N NR P PI R S SB SC SP SR ST U V W WP X XA XM\r\n');
                sendPrompt();
                return;
            }
            if (cmdUpper === 'P') {
                socket.write('Interface  Description\r\naxip0      AXIP Wormhole -> N2NOV-7\r\nuhf        441.025 MHz 9600b KISS\r\nvhf        145.050 MHz 1200b KISS\r\n');
                sendPrompt();
                return;
            }
            if (cmdUpper === 'N') {
                socket.write('NET/ROM Nodes:\r\nLFALLS:K1YMI-4   NOVNOD:N2NOV-7   MHNOD:N2MH-8   UFNOD:NC2C-1\r\n');
                sendPrompt();
                return;
            }
            if (cmdUpper === 'NR') {
                socket.write('Interface  Callsign   Quality  Obs\r\naxip0      N2NOV-7    192      6\r\naxip2      N2MH-8     192      6\r\n');
                sendPrompt();
                return;
            }
            if (cmdUpper === 'J') {
                socket.write('Callsign   Port    Time Since   Bytes\r\nN2NOV-7    axip0   00:00:02:14  7451200\r\nNC2C-1     uhf     00:00:18:45  2024110\r\n');
                sendPrompt();
                return;
            }
            if (cmdUpper === 'IH') {
                socket.write('IP Address       Interface  Since\r\n44.68.180.1      axip0      00:00:14\r\n');
                sendPrompt();
                return;
            }
            if (cmdUpper === 'M') {
                socket.write(`Active MBox Sessions:\r\n1. ${state.user}  (127.0.0.1)  Area: ${state.area}\r\n`);
                sendPrompt();
                return;
            }
            if (cmdUpper === 'PI') {
                const host = parts[1] || '44.0.0.1';
                socket.write(`44.68.180.2 (${host}): icmp_seq=0 rtt=24 ms\r\n`);
                sendPrompt();
                return;
            }
            if (cmdUpper === 'F') {
                const target = parts[1] || state.user;
                socket.write(`Finger info for ${target}: Last login today via Web BBS.\r\n`);
                sendPrompt();
                return;
            }

            socket.write(`Unknown command "${parts[0]}".\r\n`);
            sendPrompt();
        }

        function commitPendingSend() {
            const ps = state.pendingSend;
            state.pendingSend = null;
            const destBase = ps.to.split('@')[0].toLowerCase();
            const targetArea = data.areas[destBase] ? destBase : state.user;
            const list = data.areas[targetArea];
            const nextNum = list.reduce((max, m) => Math.max(max, m.num), 0) + 1;
            const body = ps.lines.join('\n');
            list.push({
                num: nextNum,
                status: 'N',
                deleted: false,
                to: ps.to,
                cc: ps.cc,
                from: state.user,
                date: 'Dec 20',
                size: body.length + 120,
                subject: ps.subject,
                msgId: `<${159000 + nextNum}@k1ymi.ampr.org>`,
                rLines: ['R:261220/1900Z @:K1YMI.#MV.NY.USA.NOAM JNOS2.0r'],
                body
            });
            socket.write(`Msg queued (job #${159000 + nextNum}).\r\n`);
            sendPrompt();
        }

        function processText(chunkText) {
            // Single-char tkeywait states (HOLD_WAIT / SEND_QUERY)
            if (state.phase === 'HOLD_WAIT' || state.phase === 'SEND_QUERY') {
                const ch = chunkText.replace(/[\r\n\0]/g, '')[0];
                if (!ch) return;
                const lower = ch.toLowerCase();
                // Simulate tkeywait backspace erase + WONT ECHO
                const promptLen = state.phase === 'HOLD_WAIT' ? 26 : 20;
                socket.write(
                    Buffer.concat([
                        Buffer.from('\b'.repeat(promptLen) + ' '.repeat(promptLen) + '\b'.repeat(promptLen)),
                        Buffer.from([IAC, WONT, OPT_ECHO, IAC, WONT, OPT_SUPPRESS_GA])
                    ])
                );

                if (state.phase === 'HOLD_WAIT') {
                    const msg = state.pendingHold;
                    state.pendingHold = null;
                    if (lower === 'y') msg.status = 'Y';
                    else if (lower === 'k') msg.deleted = true;
                    state.phase = 'CMD';
                    sendPrompt();
                } else {
                    state.phase = 'CMD';
                    if (lower === 'n') {
                        state.pendingSend = null;
                        socket.write('Msg aborted.\r\n');
                        sendPrompt();
                    } else {
                        commitPendingSend();
                    }
                }
                return;
            }

            state.lineBuf += chunkText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            let idx;
            while ((idx = state.lineBuf.indexOf('\n')) !== -1) {
                const line = state.lineBuf.slice(0, idx);
                state.lineBuf = state.lineBuf.slice(idx + 1);

                if (state.phase === 'LOGIN') {
                    const call = line.trim().toLowerCase();
                    state.user = call;
                    state.phase = 'PASSWORD';
                    socket.write(Buffer.concat([Buffer.from([IAC, WILL, OPT_ECHO]), Buffer.from('Password: ')]));
                } else if (state.phase === 'PASSWORD') {
                    const pass = line.trim();
                    const rec = data.users[state.user];
                    socket.write(Buffer.from([IAC, WONT, OPT_ECHO]));
                    if (!rec || rec.password !== pass) {
                        socket.write('\r\nLogin incorrect\r\nlogin: ');
                        state.phase = 'LOGIN';
                        state.user = null;
                    } else {
                        state.userRec = rec;
                        state.area = state.user;
                        if (!data.areas[state.area]) data.areas[state.area] = [];
                        state.currentMsg = data.areas[state.area].length ? data.areas[state.area][0].num : 0;
                        state.phase = 'CMD';
                        socket.write(`\r\n[JNOS-2.0r-B1FHIM$]\r\nWelcome ${state.user.toUpperCase()} to K1YMI-4 JNOS 2.0r Mock BBS\r\n`);
                        sendPrompt();
                    }
                } else if (state.phase === 'SEND_CC') {
                    state.pendingSend.cc = line.trim();
                    state.phase = 'SEND_SUBJ';
                    socket.write('Subject:\r\n');
                } else if (state.phase === 'SEND_SUBJ') {
                    state.pendingSend.subject = line.trim();
                    state.phase = 'SEND_BODY';
                    socket.write('Enter message.  End with /EX or ^Z in first column (^A aborts):\r\n');
                } else if (state.phase === 'SEND_BODY') {
                    if (line.startsWith('\x01')) {
                        state.pendingSend = null;
                        state.phase = 'CMD';
                        socket.write('Msg aborted.\r\n');
                        sendPrompt();
                    } else if (line.toLowerCase() === '/ex' || line.startsWith('\x1a')) {
                        if (sendQuery) {
                            state.phase = 'SEND_QUERY';
                            socket.write(
                                Buffer.concat([
                                    Buffer.from('Send message? (y/n):'),
                                    Buffer.from([IAC, WILL, OPT_ECHO, IAC, WILL, OPT_SUPPRESS_GA])
                                ])
                            );
                        } else {
                            state.phase = 'CMD';
                            commitPendingSend();
                        }
                    } else {
                        state.pendingSend.lines.push(line);
                    }
                } else if (state.phase === 'UPLOAD_BODY') {
                    if (line.toLowerCase() === '/ex' || line.startsWith('\x1a')) {
                        const up = state.pendingUpload;
                        state.pendingUpload = null;
                        state.phase = 'CMD';
                        data.files[up.name] = {
                            modified: '2026-12-20',
                            description: 'Uploaded via Web BBS',
                            content: Buffer.from(up.lines.join('\n') + '\n', 'utf8')
                        };
                        sendPrompt();
                    } else {
                        state.pendingUpload.lines.push(line);
                    }
                } else if (state.phase === 'CMD') {
                    handleCommand(line);
                }
            }
        }

        // Strip incoming Telnet IAC negotiation bytes from client
        socket.on('data', (buf) => {
            const out = [];
            for (let i = 0; i < buf.length; i++) {
                if (buf[i] === IAC) {
                    const cmd = buf[i + 1];
                    if (cmd === WILL || cmd === WONT || cmd === DO || cmd === DONT) {
                        i += 2;
                    } else if (cmd === SB) {
                        while (i < buf.length && !(buf[i] === IAC && buf[i + 1] === SE)) i++;
                        i++;
                    } else {
                        i++;
                    }
                } else {
                    out.push(buf[i]);
                }
            }
            if (out.length > 0) {
                processText(Buffer.from(out).toString('utf8'));
            }
        });

        // Send initial JNOS banner + Telnet negotiation + login prompt
        socket.write(
            Buffer.concat([
                Buffer.from([IAC, DO, OPT_LINEMODE, IAC, WILL, OPT_SUPPRESS_GA]),
                Buffer.from('JNOS (k1ymi.ampr.org)\r\n\r\nlogin: ')
            ])
        );
    });

    return { server, data, stats };
}

/**
 * Starts a local mock JNOS Convers (port 3600) TCP server matching convers.c behavior.
 */
function createMockConversServer() {
    const clients = new Set();

    function broadcast(channel, text, exclude = null) {
        for (const c of clients) {
            if (c !== exclude && c.name && c.channel === channel && !c.socket.destroyed) {
                c.socket.write(`${text}\r\n`);
            }
        }
    }

    const server = net.createServer((socket) => {
        const client = { socket, name: null, channel: 0, lineBuf: '' };
        clients.add(client);

        socket.on('data', (chunk) => {
            client.lineBuf += chunk.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            let idx;
            while ((idx = client.lineBuf.indexOf('\n')) !== -1) {
                const line = client.lineBuf.slice(0, idx).trim();
                client.lineBuf = client.lineBuf.slice(idx + 1);
                if (!line) continue;

                if (line.startsWith('/')) {
                    const parts = line.slice(1).split(/\s+/);
                    const cmd = (parts[0] || '').toLowerCase();

                    if (cmd === 'name') {
                        client.name = (parts[1] || 'anon').toLowerCase();
                        client.channel = parts[2] !== undefined ? parseInt(parts[2], 10) || 0 : 0;
                        socket.write(`*** Welcome ${client.name} to JNOS Convers (channel ${client.channel}).\r\n`);
                        broadcast(client.channel, `*** ${client.name} signed on.`, client);
                    } else if (cmd === 'channel' || cmd === 'c') {
                        const nextCh = parseInt(parts[1], 10);
                        if (Number.isInteger(nextCh) && nextCh >= 0) {
                            const prev = client.channel;
                            client.channel = nextCh;
                            broadcast(prev, `*** ${client.name} switched to channel ${nextCh}.`, client);
                            broadcast(nextCh, `*** ${client.name} signed on.`, client);
                            socket.write(`*** Switched to channel ${nextCh}.\r\n`);
                        }
                    } else if (cmd === 'who') {
                        socket.write('User       Host        Via         Channel  Time   Personal\r\n');
                        for (const c of clients) {
                            if (!c.name) continue;
                            socket.write(
                                `${c.name.padEnd(10, ' ')} k1ymi       web         ${String(c.channel).padStart(7, ' ')}  00:01  Mock User\r\n`
                            );
                        }
                        socket.write(`n2nov      n2nov       axip0             0  01:12  Charles\r\n`);
                    } else if (cmd === 'msg' || cmd === 'write') {
                        const target = (parts[1] || '').toLowerCase();
                        const text = parts.slice(2).join(' ');
                        let found = false;
                        for (const c of clients) {
                            if (c.name === target && !c.socket.destroyed) {
                                c.socket.write(`*${client.name}* ${text}\r\n`);
                                found = true;
                            }
                        }
                        if (!found) socket.write(`*** User ${target} not found.\r\n`);
                    } else if (cmd === 'bye' || cmd === 'quit' || cmd === 'exit') {
                        if (client.name) broadcast(client.channel, `*** ${client.name} signed off.`, client);
                        socket.end();
                    }
                } else if (client.name) {
                    broadcast(client.channel, `<${client.name}>: ${line}`, client);
                }
            }
        });

        socket.on('close', () => {
            if (client.name) broadcast(client.channel, `*** ${client.name} signed off.`, client);
            clients.delete(client);
        });
    });

    return { server, clients };
}

if (require.main === module) {
    const mboxPort = parseInt(process.env.MOCK_JNOS_PORT || '2323', 10);
    const convPort = parseInt(process.env.MOCK_CONVERS_PORT || '3601', 10);
    const mbox = createMockJnosMailboxServer();
    const conv = createMockConversServer();

    mbox.server.listen(mboxPort, '127.0.0.1', () => {
        console.log(`Mock JNOS 2.0r Mailbox listening on 127.0.0.1:${mboxPort}`);
        console.log('Test accounts: k1ymi / secret (SYSOP)  |  n2nov / hamradio (regular)');
    });
    conv.server.listen(convPort, '127.0.0.1', () => {
        console.log(`Mock JNOS 2.0r Convers listening on 127.0.0.1:${convPort}`);
    });
}

module.exports = {
    uuencodeBuffer,
    createDefaultDataset,
    createMockJnosMailboxServer,
    createMockConversServer
};
