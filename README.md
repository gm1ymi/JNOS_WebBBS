# JNOS 2.0r Standalone Web BBS Frontend (`JNOS_WebBBS`)

A standalone, zero-build HTML Web BBS frontend and local TCP protocol broker for **JNOS 2.0r**. Allows licensed amateur radio operators (and sysops) to read/send personal mail and bulletins, manage held messages, browse/download/upload files, join live Convers chat channels, and run node utilities (`WP`, `Info`, `Nodes`, `Ports`, `JHeard`, `Finger`, `Ping`) directly in a modern browser — **without needing a Telnet client** and with **zero modifications to JNOS 2.0r C source code**.

## Architecture Highlights

- **100% Native JNOS Integrity:** Never writes directly to `/jnos/spool/mail/*.txt` or `*.ind`. All reads/writes flow through a stateful per-user local TCP session to JNOS 2.0r's mailbox interface (`mailbox.c` / `bmutil.c` / `mboxfile.c`), preserving JNOS `ftpusers` permissions (`m->privs`), `users.dat` `lastread` pointers, `rewrite` rules, BID deduplication, `mlock()` safety, and SMTP/FBB forwarding.
- **Deterministic Telnet Broker:** Strips/negotiates Telnet `IAC` options cleanly, disables `-more-` paging (`XM 0`), normalizes `Area: <area> (#<n>) >` prompts without accidentally toggling off existing `XA`/`X` user flags, serializes concurrent HTTP commands per socket, escapes `/EX` / `^Z` / `^A` in message bodies, handles `Release Msg Hold? (y/n/k):` safely, and sends clean `B` (`bye`) on logout or idle timeout.
- **Dedicated Convers Bridge:** Bridges `/convers` Socket.IO directly to JNOS Convers (`port 3600`) using the user's verified callsign without blocking their mailbox queue.
- **Zero-Build, Offline-Ready UI:** Vanilla HTML/CSS/JS with strict `default-src 'self'` CSP (zero external CDN requests — works seamlessly on isolated 44net/LAN links) and 3 themes (`Modern Dark`, `Phosphor Green`, `Amber CRT`).

## Quick Start

For a complete, step-by-step installation guide (installing Node.js 22 LTS, configuring JNOS `autoexec.nos`, setting up `systemd`, and optional Nginx/Caddy HTTPS), see **[INSTALL.md](INSTALL.md)**.

```bash
npm install
cp .env.example .env
# Edit .env with your HOST, JNOS_HOST, JNOS_PORT, STATION_CALLSIGN, and SYSOP_CALLSIGNS
npm start
```

### Try Locally with the Built-In JNOS 2.0r Simulator

You can test the full UI right away without connecting to a live JNOS instance:

```bash
# Terminal 1: Start the mock JNOS 2.0r Mailbox (port 2323) & Convers (port 3601) simulator
npm run sim

# Terminal 2: Start JNOS_WebBBS pointed at the mock server
JNOS_HOST=127.0.0.1 JNOS_PORT=2323 JNOS_CONVERS_PORT=3601 SYSOP_CALLSIGNS=K1YMI ALLOW_RAW_TERMINAL=true npm start
```

Open `http://127.0.0.1:3100` and log in with:
- **Sysop account:** `K1YMI` / `secret`
- **Regular user:** `N2NOV` / `hamradio`

## Running Automated Tests

```bash
npm test
```

## Important JNOS 2.0r `autoexec.nos` Tuning Notes

1. **`BLACKLIST_BAD_LOGINS` Protection:**
   - `JNOS_WebBBS` enforces strict per-client-IP brute-force lockouts (`AUTH_MAX_FAILED_ATTEMPTS` / `AUTH_LOCKOUT_MINUTES`) and validates callsign syntax **before** opening any TCP connection to JNOS.
   - If your JNOS 2.0r binary was compiled with `BLACKLIST_BAD_LOGINS`, make sure your Node.js loopback/TUN source IP is exempted or that `mbox blacklist` won't block your host IP if multiple users mistype passwords.
2. **Protect RF / AX.25 Users (`BBS_MAX_SESSIONS` vs `MbMaxUsers`):**
   - Keep `BBS_MAX_SESSIONS` (default `10`) comfortably below your JNOS `mbox maxusers` limit so browser users can never exhaust RF/AX.25 mailbox slots.
3. **Idle Timeouts (`BBS_IDLE_TIMEOUT_SECONDS` vs `mbox tdisc`):**
   - Set `BBS_IDLE_TIMEOUT_SECONDS` slightly shorter than JNOS's `mbox tdisc` so the Node.js broker proactively sends `B` (`bye`) to flush `users.dat` `lastread` pointers cleanly.
4. **HTTPS Reverse Proxy:**
   - Run `JNOS_WebBBS` bound to `HOST=127.0.0.1` behind Nginx or Caddy with TLS, set `TRUST_PROXY=loopback` (or `1`), and keep `AUTH_COOKIE_SECURE=auto` (or `true`).
   - Example Nginx WebSocket snippet:
     ```nginx
     location / {
         proxy_pass http://127.0.0.1:3100;
         proxy_http_version 1.1;
         proxy_set_header Host $host;
         proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
         proxy_set_header X-Forwarded-Proto $scheme;
         proxy_set_header Upgrade $http_upgrade;
         proxy_set_header Connection "upgrade";
     }
     ```
