'use strict';

/**
 * Pure JNOS 2.0r output parsers and input sanitizers.
 * Designed around exact printf formats from JNOS 2.0r C sources:
 *  - bmutil.c:409-413 (dolistnotes)
 *  - mboxmail.c:548-575 (doarea AF / AN)
 *  - bmutil.c:1172-1275 (doreadmsg R / V)
 *  - mboxfile.c:51-98, 252-292 (uuencode / dowhat)
 */

/**
 * Sanitizes a single-line JNOS command argument (area name, callsign, host, filename).
 * Rejects control characters, newlines, and leading hyphens or shell-like metacharacters.
 */
function sanitizeSingleLineArg(raw, { maxLength = 80, pattern = /^[A-Za-z0-9._:@\/-]+$/ } = {}) {
    const val = String(raw ?? '').trim();
    if (!val || val.length > maxLength) return null;
    if (/[\r\n\x00-\x1F\x7F]/.test(val)) return null;
    if (pattern && !pattern.test(val)) return null;
    return val;
}

/**
 * Sanitizes a JNOS mailbox filename for D/DU/U commands (prevents path traversal).
 */
function sanitizeFilename(raw) {
    const val = sanitizeSingleLineArg(raw, {
        maxLength: 120,
        pattern: /^[A-Za-z0-9._-]+$/
    });
    if (!val) return null;
    if (val === '.' || val === '..' || val.includes('..')) return null;
    return val;
}

/**
 * Sanitizes a JNOS mail recipient address (callsign, area, user@host, user@bbs.hroute).
 */
function sanitizeRecipient(raw) {
    const val = String(raw ?? '').trim();
    if (!val || val.length > 160) return null;
    if (/[\r\n\x00-\x1F\x7F]/.test(val)) return null;
    // Disallow characters JNOS treats as send-line separators (< from, $ bid) or whitespace injection
    if (/[\s<$?*[\],;:+="]/.test(val)) return null;
    if (!/^[A-Za-z0-9._#%!@/-]+$/.test(val)) return null;
    return val;
}

/**
 * Sanitizes a comma/space-separated CC list for JNOS `SC`.
 */
function sanitizeCcList(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';
    const tokens = text.split(/[,\s]+/).filter(Boolean);
    const cleaned = [];
    for (const token of tokens) {
        const safe = sanitizeRecipient(token);
        if (!safe) return null;
        cleaned.push(safe);
    }
    return cleaned.join(', ');
}

/**
 * Sanitizes a single-line message Subject (strips control chars & newlines).
 */
function sanitizeSubject(raw) {
    const val = String(raw ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim();
    if (!val) return null;
    return val.slice(0, 120);
}

/**
 * Sanitizes a multi-line message or text-file upload body so NO user line can
 * prematurely terminate or abort a JNOS `S*` or `U` command:
 *  - Strips NUL, CTRL-A (0x01 abort), CTRL-Z (0x1A EOF), and non-tab control chars.
 *  - Escapes any line whose trimmed lowercase value is `/ex` by prepending a space.
 * Returns array of clean lines.
 */
function sanitizeMessageBody(body) {
    const normalized = String(body ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const rawLines = normalized.split('\n');
    return rawLines.map((line) => {
        // Strip all ASCII control chars except horizontal tab (0x09)
        let clean = line.replace(/[\x00-\x08\x0B-\x1F\x7F]/g, '');
        if (clean.trim().toLowerCase() === '/ex') {
            clean = ' ' + clean.trim();
        }
        return clean;
    });
}

/**
 * Parses `AN` (Area New) output into a Map<lowercaseAreaId, { total, unread, flaggedNew }>.
 * Supports real JNOS 2.0r `listnewmail()` format (mboxcmd.c:1076-1116):
 *   - "New mail in: usa  wx  packet  \namsat  tech  "
 *   - "No new bulletins since last login"
 * As well as explicit count formats:
 *   - "usa: 14 messages -  1 new."
 *   - "New mail in: k1ymi (2), hold (1)"
 *   - "Area usa has 3 new messages"
 */
function parseAreaNew(anText) {
    const counts = new Map();
    if (!anText) return counts;

    const lines = String(anText).replace(/\r\n/g, '\n').split('\n');
    let inNewMailContinuation = false;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
            inNewMailContinuation = false;
            continue;
        }
        if (/^(?:no new|checking|areas with new|current message)/i.test(line)) {
            inNewMailContinuation = false;
            continue;
        }

        // Format: "New mail in: usa  wx  packet" (real JNOS 2.0r mboxcmd.c:1098)
        // or "New mail in: k1ymi (2), hold (1)"
        const inlineMatch = /^New mail in:\s*(.+)$/i.exec(line);
        if (inlineMatch) {
            const rest = inlineMatch[1].trim();
            if (/\(\d+\)/.test(rest)) {
                inNewMailContinuation = false;
                for (const part of rest.split(',')) {
                    const pm = /^([A-Za-z0-9._/-]+)\s*\((\d+)\)/.exec(part.trim());
                    if (pm) {
                        const unread = parseInt(pm[2], 10);
                        counts.set(pm[1].toLowerCase(), { total: null, unread, flaggedNew: unread > 0 });
                    }
                }
            } else {
                inNewMailContinuation = true;
                for (const tok of rest.split(/[\s,]+/).filter(Boolean)) {
                    if (/^[A-Za-z0-9._/-]+$/.test(tok)) {
                        counts.set(tok.toLowerCase(), { total: null, unread: 1, flaggedNew: true });
                    }
                }
            }
            continue;
        }

        // Wrapped continuation lines after "New mail in: ..." (mboxcmd.c:1103 wraps every 6 cols)
        if (inNewMailContinuation) {
            const tokens = line.split(/[\s,]+/).filter(Boolean);
            if (tokens.length > 0 && tokens.every((t) => /^[A-Za-z0-9._/-]+$/.test(t))) {
                for (const tok of tokens) {
                    counts.set(tok.toLowerCase(), { total: null, unread: 1, flaggedNew: true });
                }
                continue;
            }
            inNewMailContinuation = false;
        }

        // Format: "usa: 14 messages -  1 new." or "usa   14 messages - 1 new"
        let m = /^([A-Za-z0-9._/-]+)\s*:?\s+(\d+)\s+messages?\s*[-–]\s*(\d+)\s+new/i.exec(line);
        if (m) {
            const unread = parseInt(m[3], 10);
            counts.set(m[1].toLowerCase(), {
                total: parseInt(m[2], 10),
                unread,
                flaggedNew: unread > 0
            });
            continue;
        }

        // Format: "Area usa has 3 new message(s)" or "usa  3 new"
        m = /^(?:Area\s+)?([A-Za-z0-9._/-]+)\s+(?:has\s+)?(\d+)\s+new/i.exec(line);
        if (m) {
            const unread = parseInt(m[2], 10);
            counts.set(m[1].toLowerCase(), { total: null, unread, flaggedNew: unread > 0 });
            continue;
        }

        // Format: "usa  14  3" (area, total, new columns)
        m = /^([A-Za-z0-9._/-]+)\s+(\d+)\s+(\d+)$/.exec(line);
        if (m) {
            const unread = parseInt(m[3], 10);
            counts.set(m[1].toLowerCase(), {
                total: parseInt(m[2], 10),
                unread,
                flaggedNew: unread > 0
            });
        }
    }

    return counts;
}

/**
 * Parses `AF` (Area Full) + optional `AN` (Area New) output into a structured list.
 * Matches mboxmail.c:548-558:
 *   Current message area is: k1ymi
 *   Available areas are:
 *   k1ymi       Your private mail area
 *   usa         US General Bulletins
 */
function parseAreaList(afText, anText = '', userCallsign = '') {
    const newCounts = parseAreaNew(anText);
    const areas = [];
    const seen = new Set();
    const userLower = String(userCallsign || '').trim().toLowerCase();
    let currentArea = null;

    const lines = String(afText || '').replace(/\r\n/g, '\n').split('\n');
    let inList = false;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        const curMatch = /^Current message area is:\s*(\S+)/i.exec(line);
        if (curMatch) {
            currentArea = curMatch[1].toLowerCase();
            continue;
        }

        if (/^Available areas are:/i.test(line)) {
            inList = true;
            continue;
        }

        if (/^Type AF\b/i.test(line) || /^AF <name>/i.test(line)) {
            continue;
        }

        if (line.startsWith('#')) continue;

        // Parse "<area>   <description>"
        if (inList || (userLower && line.toLowerCase().startsWith(userLower + ' '))) {
            const m = /^([A-Za-z0-9._/-]+)(?:\s+(.*))?$/.exec(line);
            if (!m) continue;
            const id = m[1].toLowerCase();
            if (seen.has(id)) continue;
            seen.add(id);

            const desc = (m[2] || '').trim();
            const isPrivate = (userLower && id === userLower) || /your private mail area/i.test(desc);
            const isHold = id === 'hold';
            const stats = newCounts.get(id) || { total: null, unread: 0, flaggedNew: false };

            areas.push({
                id,
                label: isPrivate ? `${id} (Private)` : isHold ? `${id} (Held)` : id,
                type: isPrivate ? 'private' : isHold ? 'hold' : 'public',
                description: desc || (isPrivate ? 'Your private mail area' : ''),
                unread: stats.unread || 0,
                total: stats.total,
                flaggedNew: Boolean(stats.flaggedNew)
            });
        }
    }

    // Merge any area that appeared in AN but not AF (e.g., private mailbox or hold)
    for (const [id, stats] of newCounts.entries()) {
        if (!seen.has(id)) {
            seen.add(id);
            const isPrivate = userLower && id === userLower;
            const isHold = id === 'hold';
            areas.push({
                id,
                label: isPrivate ? `${id} (Private)` : isHold ? `${id} (Held)` : id,
                type: isPrivate ? 'private' : isHold ? 'hold' : 'public',
                description: isPrivate ? 'Your private mail area' : isHold ? 'Held messages' : '',
                unread: stats.unread || 0,
                total: stats.total,
                flaggedNew: Boolean(stats.flaggedNew)
            });
        }
    }

    return {
        currentArea,
        areas
    };
}

/**
 * Parses `A <area>` area switch summary output.
 * Matches mboxmail.c:593-610:
 *   "You have 4 messages -  2 new."
 *   "usa: 14 messages -  1 new."
 *   "usa: 1 message  -  1 new."
 *   "amsat: 0 messages."
 *   "You have 0 messages."
 */
function parseAreaSummary(text) {
    const out = { total: 0, unread: 0, error: null };
    if (!text) return out;

    const noArea = /No such message area:\s*(\S+)/i.exec(text);
    if (noArea) {
        out.error = `No such message area: ${noArea[1]}`;
        return out;
    }

    // Scan from the bottom up so any `.doc` area intro text printed before the summary is ignored
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        const m = /^(?:You have|[A-Za-z0-9._/-]+:)\s+(\d+)\s+messages?\s*(?:-\s*(\d+)\s+new)?\.?$/i.exec(line);
        if (m) {
            out.total = parseInt(m[1], 10);
            out.unread = m[2] !== undefined ? parseInt(m[2], 10) : 0;
            return out;
        }
    }

    const fallback = /(\d+)\s+messages?\s*(?:-\s*(\d+)\s+new)?/i.exec(text);
    if (fallback) {
        out.total = parseInt(fallback[1], 10);
        out.unread = fallback[2] !== undefined ? parseInt(fallback[2], 10) : 0;
    }
    return out;
}

/**
 * Parses JNOS 2.0r `LA` / `L` / `LH` / `LS` / `L<` / `L>` output.
 * Exact format from bmutil.c:409-413:
 *   St.  #  TO            FROM     DATE   SIZE SUBJECT
 *   > N   4 k1ymi         n2nov    Dec 20  418 AX.25 v2.2 link check on axip0
 *   tprintf(" %3d %-13.13s %-8.8s %-6.6s %4ld %-35.35s\n", ...)
 */
function parseMessageList(text) {
    const result = {
        area: null,
        total: 0,
        unread: 0,
        messages: []
    };

    if (!text) return result;
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');

    for (const rawLine of lines) {
        if (!rawLine.trim()) continue;

        const areaMatch = /^Mail area:\s*(\S+)/i.exec(rawLine.trim());
        if (areaMatch) {
            result.area = areaMatch[1].toLowerCase();
            continue;
        }

        const countMatch = /^(\d+)\s+messages?\s*-\s*(\d+)\s+new/i.exec(rawLine.trim());
        if (countMatch) {
            result.total = parseInt(countMatch[1], 10);
            result.unread = parseInt(countMatch[2], 10);
            continue;
        }

        if (/^St\.\s+#\s+TO\s+FROM/i.test(rawLine.trim())) continue;
        if (/^No messages\b/i.test(rawLine.trim())) continue;

        // Primary exact-column parser matching bmutil.c:409-413:
        // Col 0: '>' or ' ' (current)
        // Col 1: 'D' or ' ' (deleted)
        // Col 2: 'H' | 'Y' | 'N' (status)
        // Followed by: space + num + to + from + date (Mon DD) + size + subject
        const rowMatch = /^([ >])([ D])([HYN])\s+(\d+)\s+(\S+)\s+(\S+)\s+([A-Z][a-z]{2}\s+\d{1,2})\s+(\d+)(?:\s+(.*))?$/.exec(rawLine);
        if (rowMatch) {
            result.messages.push({
                current: rowMatch[1] === '>',
                deleted: rowMatch[2] === 'D',
                status: rowMatch[3],
                num: parseInt(rowMatch[4], 10),
                to: rowMatch[5],
                from: rowMatch[6],
                date: rowMatch[7].replace(/\s+/g, ' '),
                size: parseInt(rowMatch[8], 10),
                subject: (rowMatch[9] || '').trim()
            });
            continue;
        }

        // Fallback tolerant parser if TO or FROM was blank/truncated in fixed columns
        if (rawLine.length >= 38 && /^[ >][ D][HYN]/.test(rawLine)) {
            const numPart = rawLine.slice(3, 8).trim();
            if (/^\d+$/.test(numPart)) {
                const to = rawLine.slice(8, 21).trim();
                const from = rawLine.slice(22, 30).trim();
                const date = rawLine.slice(31, 37).trim().replace(/\s+/g, ' ');
                const rest = rawLine.slice(38);
                const sizeSubj = /^\s*(\d+)\s*(.*)$/.exec(rest);
                if (sizeSubj) {
                    result.messages.push({
                        current: rawLine[0] === '>',
                        deleted: rawLine[1] === 'D',
                        status: rawLine[2],
                        num: parseInt(numPart, 10),
                        to,
                        from,
                        date,
                        size: parseInt(sizeSubj[1], 10),
                        subject: (sizeSubj[2] || '').trim()
                    });
                }
            }
        }
    }

    if (result.total === 0 && result.messages.length > 0) {
        result.total = result.messages.length;
        result.unread = result.messages.filter((m) => m.status === 'N' || m.status === 'H').length;
    }

    return result;
}

/**
 * Parses `R <num>` or `V <num>` message output from JNOS bmutil.c:1172-1275.
 * Separates:
 *  - message number & [Held]/[Deleted] flags
 *  - RFC822 headers (From, To, Cc, Date, Subject, Message-Id, Path, etc.)
 *  - R: packet forwarding trace lines
 *  - Plain-text body
 */
function parseMessageBody(text, { verbose = false } = {}) {
    const raw = String(text || '').replace(/\r\n/g, '\n');
    const lines = raw.split('\n');

    let num = null;
    let held = false;
    let deleted = false;
    let error = null;
    let idx = 0;

    // Skip leading blank lines
    while (idx < lines.length && !lines[idx].trim()) idx++;

    if (idx < lines.length) {
        const first = lines[idx].trim();
        if (/^(?:Invalid Message number|No messages|Permission denied|Error accessing msg)/i.test(first)) {
            error = first;
            return {
                num,
                held,
                deleted,
                verbose,
                headers: {},
                rawHeaders: [],
                rLines: [],
                body: '',
                raw,
                error
            };
        }

        const banner = /^Message\s+#(\d+)(?:\s+\[(Deleted|Held)\])?/i.exec(first);
        if (banner) {
            num = parseInt(banner[1], 10);
            if (banner[2]) {
                const flag = banner[2].toLowerCase();
                deleted = flag === 'deleted';
                held = flag === 'held';
            }
            idx++;
        }
    }

    const headers = {};
    const rawHeaders = [];
    const rLines = [];

    // Optional mbox envelope "From user@host ..." line in verbose mode
    if (idx < lines.length && /^From\s+\S+/.test(lines[idx]) && !/^From:/i.test(lines[idx])) {
        rawHeaders.push(lines[idx]);
        headers.envelopeFrom = lines[idx];
        idx++;
    }

    // Parse RFC822 headers until first blank line
    let lastHeaderKey = null;
    while (idx < lines.length) {
        const line = lines[idx];
        if (line.trim() === '') {
            idx++;
            break;
        }
        // Continuation line
        if (/^[ \t]+/.test(line) && lastHeaderKey) {
            headers[lastHeaderKey] += ' ' + line.trim();
            rawHeaders.push(line);
            idx++;
            continue;
        }
        const hm = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(line);
        if (hm) {
            const key = hm[1].toLowerCase();
            const val = hm[2].trim();
            if (headers[key]) {
                headers[key] += ', ' + val;
            } else {
                headers[key] = val;
            }
            lastHeaderKey = key;
            rawHeaders.push(line);
            idx++;
        } else {
            // No blank line separated headers from body; stop header parsing
            break;
        }
    }

    // Collect leading R: lines (and optional Path: line in compact mode)
    while (idx < lines.length) {
        const line = lines[idx];
        if (line.startsWith('R:')) {
            rLines.push(line);
            idx++;
        } else if (/^Path:\s*/i.test(line) && !headers.path) {
            headers.path = line.replace(/^Path:\s*/i, '').trim();
            idx++;
        } else if (line.trim() === '' && rLines.length > 0) {
            idx++;
            break;
        } else {
            break;
        }
    }

    const body = lines.slice(idx).join('\n').replace(/\n+$/, '');

    return {
        num,
        held,
        deleted,
        verbose: Boolean(verbose),
        from: headers.from || '',
        to: headers.to || '',
        cc: headers.cc || '',
        date: headers.date || '',
        subject: headers.subject || '',
        messageId: headers['message-id'] || '',
        path: headers.path || '',
        headers,
        rawHeaders,
        rLines,
        body,
        raw,
        error
    };
}

/**
 * Parses JNOS `W` (`What` / `dir(file, 1)`) file directory listing.
 * Supports Unix `ls -l` style, JNOS `dirutil.c` style, and simple tabular listings.
 */
function parseFileListing(text) {
    const files = [];
    if (!text) return { files, error: null, raw: '' };

    const raw = String(text).replace(/\r\n/g, '\n');
    const trimmed = raw.trim();
    if (/^(?:Permission denied|Can't read directory)/i.test(trimmed)) {
        return { files, error: trimmed.split('\n')[0], raw };
    }

    const lines = raw.split('\n');
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^total\s+\d+/i.test(line)) continue;
        if (/^Directory of\b/i.test(line)) continue;
        if (/^\d+\s+files?\s+listed/i.test(line)) continue;

        // Unix `ls -l` format: -rw-r--r-- 1 root root 14512 Dec 10 14:22 jnos-help.txt
        let m = /^([d\-l])[rwxstST\-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Z][a-z]{2}\s+\d{1,2}\s+[\d:]+)\s+(.+)$/.exec(line);
        if (m) {
            const name = m[4].trim();
            if (name === '.' || name === '..') continue;
            files.push({
                name,
                size: parseInt(m[2], 10),
                modified: m[3].replace(/\s+/g, ' '),
                isDir: m[1] === 'd',
                description: ''
            });
            continue;
        }

        // JNOS dirutil.c format: "jnos-help.txt   14512  Dec 10 2026  Quick reference..."
        // or "jnos-help.txt    14512  2026-12-10  Description"
        m = /^([A-Za-z0-9._-]+\/?)\s+(\d+|<DIR>)\s+(\d{4}-\d{2}-\d{2}(?:\s+[\d:]+)?|[A-Z][a-z]{2}\s+\d{1,2}(?:\s+[\d:]+)?)(?:\s+(.*))?$/.exec(line);
        if (m) {
            const isDir = m[2] === '<DIR>' || m[1].endsWith('/');
            const name = m[1].replace(/\/$/, '');
            if (name === '.' || name === '..') continue;
            files.push({
                name,
                size: isDir ? 0 : parseInt(m[2], 10),
                modified: m[3].replace(/\s+/g, ' '),
                isDir,
                description: (m[4] || '').trim()
            });
            continue;
        }

        // Minimal 2-column format: "filename.txt   14512"
        m = /^([A-Za-z0-9._-]+)\s+(\d+)$/.exec(line);
        if (m) {
            files.push({
                name: m[1],
                size: parseInt(m[2], 10),
                modified: '',
                isDir: false,
                description: ''
            });
        }
    }

    return { files, error: null, raw };
}

/**
 * Decodes uuencoded output produced by JNOS `DU <filename>` (mboxfile.c:51-98).
 * Returns { filename, mode, buffer } or null if not valid uuencoded data.
 */
function uudecode(text) {
    if (!text) return null;
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');
    let beginIdx = -1;
    let mode = '644';
    let filename = 'download.bin';

    for (let i = 0; i < lines.length; i++) {
        const m = /^begin\s+([0-7]{3,4})\s+(.+)$/.exec(lines[i].trim());
        if (m) {
            mode = m[1];
            filename = m[2].trim();
            beginIdx = i + 1;
            break;
        }
    }
    if (beginIdx === -1) return null;

    const bytes = [];
    for (let i = beginIdx; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === 'end') break;
        if (!line.length) continue;

        const lenChar = line.charCodeAt(0);
        // Backtick (96) or space (32) encodes length 0
        const lineLen = (lenChar - 32) & 0x3f;
        if (lineLen === 0) continue;

        let pos = 1;
        let written = 0;
        while (written < lineLen && pos + 3 < line.length) {
            const c0 = (line.charCodeAt(pos++) - 32) & 0x3f;
            const c1 = (line.charCodeAt(pos++) - 32) & 0x3f;
            const c2 = (line.charCodeAt(pos++) - 32) & 0x3f;
            const c3 = (line.charCodeAt(pos++) - 32) & 0x3f;

            if (written < lineLen) {
                bytes.push(((c0 << 2) | (c1 >> 4)) & 0xff);
                written++;
            }
            if (written < lineLen) {
                bytes.push(((c1 << 4) | (c2 >> 2)) & 0xff);
                written++;
            }
            if (written < lineLen) {
                bytes.push(((c2 << 6) | c3) & 0xff);
                written++;
            }
        }
    }

    return {
        filename,
        mode,
        buffer: Buffer.from(bytes)
    };
}

/**
 * Parses JNOS `WP <call>` whitepages lookup output (wpages.c).
 */
function parseWhitepages(text) {
    const raw = String(text || '').replace(/\r\n/g, '\n').trim();
    const entries = [];
    if (!raw || /not found|no match|usage:/i.test(raw)) {
        return { entries, raw };
    }

    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        // Common WP formats: "N2NOV @ n2nov.ampr.org (#NYC.NY.USA.NOAM)" or "N2NOV n2nov.ny.usa.noam ..."
        const m = /^([A-Z0-9-]+)\s*(?:@\s*|\s+)(\S+)(?:\s+(.*))?$/i.exec(trimmed);
        if (m && /[0-9]/.test(m[1])) {
            entries.push({
                callsign: m[1].toUpperCase(),
                address: m[2],
                info: (m[3] || '').trim()
            });
        }
    }

    return { entries, raw };
}

module.exports = {
    sanitizeSingleLineArg,
    sanitizeFilename,
    sanitizeRecipient,
    sanitizeCcList,
    sanitizeSubject,
    sanitizeMessageBody,
    parseAreaNew,
    parseAreaList,
    parseAreaSummary,
    parseMessageList,
    parseMessageBody,
    parseFileListing,
    uudecode,
    parseWhitepages
};
