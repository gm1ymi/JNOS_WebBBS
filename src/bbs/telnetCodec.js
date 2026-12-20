'use strict';

// Telnet protocol constants (RFC 854 / JNOS telnet.h)
const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const GA = 249;
const SE = 240;

const OPT_BINARY = 0;
const OPT_ECHO = 1;
const OPT_SUPPRESS_GA = 3;
const OPT_LINEMODE = 34;

/**
 * Stateful Telnet IAC stream decoder/negotiator tailored for JNOS 2.0r mailbox TCP.
 * Strips Telnet IAC sequences and subnegotiations across arbitrarily fragmented chunks,
 * and generates minimal RFC-compliant responses matching JNOS mailbox.c / bmutil.c.
 */
class TelnetCodec {
    constructor() {
        this._state = 'DATA';
        this._cmd = 0;
    }

    reset() {
        this._state = 'DATA';
        this._cmd = 0;
    }

    /**
     * Feeds a raw Buffer from the TCP socket.
     * Returns { text: string, reply: Buffer }.
     */
    feed(chunk) {
        if (!chunk || chunk.length === 0) {
            return { text: '', reply: Buffer.alloc(0) };
        }

        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const dataOut = [];
        const replyOut = [];

        for (let i = 0; i < buf.length; i++) {
            const byte = buf[i];

            switch (this._state) {
                case 'DATA':
                    if (byte === IAC) {
                        this._state = 'IAC';
                    } else if (byte !== 0x00) {
                        // Strip NUL bytes (RFC 854 CR-NUL padding)
                        dataOut.push(byte);
                    }
                    break;

                case 'IAC':
                    if (byte === IAC) {
                        // Escaped literal 0xFF
                        dataOut.push(IAC);
                        this._state = 'DATA';
                    } else if (byte === WILL || byte === WONT || byte === DO || byte === DONT) {
                        this._cmd = byte;
                        this._state = 'IAC_OPT';
                    } else if (byte === SB) {
                        this._state = 'SB';
                    } else {
                        // 2-byte command (GA, NOP, AYT, etc.) — ignore
                        this._state = 'DATA';
                    }
                    break;

                case 'IAC_OPT':
                    this._negotiate(this._cmd, byte, replyOut);
                    this._state = 'DATA';
                    break;

                case 'SB':
                    if (byte === IAC) {
                        this._state = 'SB_IAC';
                    }
                    break;

                case 'SB_IAC':
                    if (byte === SE) {
                        this._state = 'DATA';
                    } else if (byte === IAC) {
                        // Escaped 0xFF inside subnegotiation
                        this._state = 'SB';
                    } else {
                        this._state = 'SB';
                    }
                    break;
            }
        }

        let text = Buffer.from(dataOut).toString('utf8');
        // Normalize CRLF and bare CR to LF
        text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        return {
            text,
            reply: replyOut.length ? Buffer.from(replyOut) : Buffer.alloc(0)
        };
    }

    _negotiate(cmd, opt, replyOut) {
        if (cmd === WILL) {
            if (opt === OPT_ECHO || opt === OPT_SUPPRESS_GA || opt === OPT_BINARY) {
                replyOut.push(IAC, DO, opt);
            } else {
                replyOut.push(IAC, DONT, opt);
            }
        } else if (cmd === WONT) {
            if (opt === OPT_ECHO || opt === OPT_SUPPRESS_GA || opt === OPT_BINARY) {
                replyOut.push(IAC, DONT, opt);
            }
        } else if (cmd === DO) {
            if (opt === OPT_SUPPRESS_GA || opt === OPT_BINARY) {
                replyOut.push(IAC, WILL, opt);
            } else {
                // Decline ECHO, LINEMODE, NAWS, TTYPE etc. so JNOS stays in simple line mode
                replyOut.push(IAC, WONT, opt);
            }
        } else if (cmd === DONT) {
            if (opt === OPT_ECHO || opt === OPT_LINEMODE) {
                replyOut.push(IAC, WONT, opt);
            }
        }
    }
}

/**
 * Applies terminal backspace erase sequences (such as JNOS tkeywait's `\b \b` prompt wipe)
 * and strips bell (`\x07`) control chars while preserving printable text and tabs/newlines.
 */
function cleanTerminalText(text) {
    if (!text) return '';
    const out = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\x08') {
            // Backspace deletes previous char on the same line
            if (out.length > 0 && out[out.length - 1] !== '\n') {
                out.pop();
            }
        } else if (ch === '\x07') {
            // Strip BEL
        } else {
            out.push(ch);
        }
    }
    return out.join('');
}

// --- JNOS 2.0r Prompt Detectors ---

const LOGIN_PROMPT_RE = /(?:^|\n)\s*(?:login|callsign)\s*:\s*$/i;
const PASSWORD_PROMPT_RE = /(?:^|\n)\s*Password(?:\s*\[[0-9a-fA-F]+\])?\s*:\s*$/i;
const MFA_PROMPT_RE = /(?:^|\n)\s*Auth\s*:\s*$/i;
const LOGIN_FAILED_RE = /(?:^|\n)\s*(?:Login incorrect|Invalid callsign|Access denied|You are excluded|Sorry,.*not allowed)/i;

// Normalized JNOS prompt after `XM 0`, `XA` (Area:), `X` (Expert):
// Matches `Area: k1ymi (#4) >` with optional trailing newline (mailbox.c:983-990)
const STRICT_AREA_EXPERT_PROMPT_RE = /(?:^|\n)Area:\s+(\S+)\s+\(#(\d+)\)\s+>\s*$/;

// Initial / non-normalized prompts (mailbox.c:970-1003):
// 1. Area + Expert: `Area: k1ymi (#4) >`
// 2. Expert only (no Area): `(#4) >`
// 3. Area + Non-expert menu: `Area: k1ymi Current msg# 4.\n...,X >`
// 4. Non-expert menu only: `Current msg# 4.\n...,X >`
// 5. Generic JNOS command menu line ending with `> ` or `>\n` (e.g. `A,B,C,...,X >`)
const INITIAL_EXPERT_NO_AREA_RE = /(?:^|\n)\(#(\d+)\)\s+>\s*$/;
const INITIAL_VERBOSE_WITH_AREA_RE = /(?:^|\n)Area:\s+(\S+)\s+Current msg#\s+(\d+)\.[\s\S]*?>\s*$/;
const INITIAL_VERBOSE_NO_AREA_RE = /(?:^|\n)Current msg#\s+(\d+)\.[\s\S]*?>\s*$/;
const INITIAL_MENU_FALLBACK_RE = /(?:^|\n)[^\n]*\b(?:A,B|B,C|H,I|L,M|R,S)[^\n]*>\s*$/;

// Interactive sub-prompts
const SUBJECT_PROMPT_RE = /(?:^|\n)Subject:\s*$/i;
const CC_PROMPT_RE = /(?:^|\n)Cc:\s*$/i;
const ENTER_MSG_PROMPT_RE = /(?:^|\n)(?:Enter message\.|Send file,)[^\n]*?(?:\n|$)/i;
const RELEASE_HOLD_PROMPT_RE = /Release Msg Hold\?\s*\(y\/n\/k\)\s*:\s*$/i;
const SEND_QUERY_PROMPT_RE = /Send message\?\s*\([^)]+\)\s*:\s*$/i;
const MOVE_CONFIRM_PROMPT_RE = /Move\s*\([^)]*\)\s*\?\s*$/i;
const MORE_PROMPT_RE = /--More--\s*$|More\?\s*\(y\/n\)\s*$/i;

function isLoginPrompt(text) {
    return LOGIN_PROMPT_RE.test(text);
}

function isPasswordPrompt(text) {
    return PASSWORD_PROMPT_RE.test(text);
}

function isMfaPrompt(text) {
    return MFA_PROMPT_RE.test(text);
}

function isLoginFailed(text) {
    return LOGIN_FAILED_RE.test(text);
}

/**
 * Checks whether the accumulated buffer ends with a JNOS command prompt.
 * When `strict` is true (after broker session normalization), ONLY matches
 * `Area: <area> (#<n>) >` to avoid false positives inside message text.
 */
function parseCommandPrompt(rawText, { strict = true } = {}) {
    if (!rawText) return null;
    const text = cleanTerminalText(rawText);

    let m = STRICT_AREA_EXPERT_PROMPT_RE.exec(text);
    if (m) {
        return {
            area: m[1],
            currentMsg: parseInt(m[2], 10),
            isExpert: true,
            hasAreaPrefix: true,
            body: text.slice(0, m.index),
            prompt: m[0].trim()
        };
    }

    if (strict) return null;

    m = INITIAL_EXPERT_NO_AREA_RE.exec(text);
    if (m) {
        return {
            area: null,
            currentMsg: parseInt(m[1], 10),
            isExpert: true,
            hasAreaPrefix: false,
            body: text.slice(0, m.index),
            prompt: m[0].trim()
        };
    }

    m = INITIAL_VERBOSE_WITH_AREA_RE.exec(text);
    if (m) {
        return {
            area: m[1],
            currentMsg: parseInt(m[2], 10),
            isExpert: false,
            hasAreaPrefix: true,
            body: text.slice(0, m.index),
            prompt: m[0].trim()
        };
    }

    m = INITIAL_VERBOSE_NO_AREA_RE.exec(text);
    if (m) {
        return {
            area: null,
            currentMsg: parseInt(m[1], 10),
            isExpert: false,
            hasAreaPrefix: false,
            body: text.slice(0, m.index),
            prompt: m[0].trim()
        };
    }

    m = INITIAL_MENU_FALLBACK_RE.exec(text);
    if (m) {
        return {
            area: null,
            currentMsg: 0,
            isExpert: false,
            hasAreaPrefix: false,
            body: text.slice(0, m.index),
            prompt: m[0].trim()
        };
    }

    return null;
}

function isSubjectPrompt(text) {
    return SUBJECT_PROMPT_RE.test(text);
}

function isCcPrompt(text) {
    return CC_PROMPT_RE.test(text);
}

function isEnterMessagePrompt(text) {
    return ENTER_MSG_PROMPT_RE.test(text);
}

function isReleaseHoldPrompt(text) {
    return RELEASE_HOLD_PROMPT_RE.test(text);
}

function isSendQueryPrompt(text) {
    return SEND_QUERY_PROMPT_RE.test(text);
}

function isMoveConfirmPrompt(text) {
    return MOVE_CONFIRM_PROMPT_RE.test(text);
}

function isMorePrompt(text) {
    return MORE_PROMPT_RE.test(text);
}

module.exports = {
    IAC,
    DONT,
    DO,
    WONT,
    WILL,
    SB,
    GA,
    SE,
    OPT_BINARY,
    OPT_ECHO,
    OPT_SUPPRESS_GA,
    OPT_LINEMODE,
    TelnetCodec,
    cleanTerminalText,
    isLoginPrompt,
    isPasswordPrompt,
    isMfaPrompt,
    isLoginFailed,
    parseCommandPrompt,
    isSubjectPrompt,
    isCcPrompt,
    isEnterMessagePrompt,
    isReleaseHoldPrompt,
    isSendQueryPrompt,
    isMoveConfirmPrompt,
    isMorePrompt
};
