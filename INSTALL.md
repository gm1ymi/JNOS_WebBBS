# JNOS 2.0r Standalone Web BBS — Complete Installation & Configuration Guide

This guide walks step by step through installing all dependencies (including **Node.js 22 LTS**), verifying **JNOS 2.0r** network/mailbox settings, deploying **JNOS_WebBBS** on your Linux JNOS host (**Debian / Ubuntu / Raspberry Pi OS** or **Fedora / CentOS Stream / Rocky / AlmaLinux / RHEL**), setting up `systemd`, configuring `ufw` / `firewalld` & SELinux, and optionally adding an HTTPS reverse proxy.

---

## Table of Contents

1. [How JNOS Web BBS Works](#1-how-jnos-web-bbs-works)
2. [Prerequisites & Installing Node.js 22 LTS](#2-prerequisites--installing-nodejs-22-lts)
   - [2.1 Debian / Ubuntu / Raspberry Pi OS](#21-debian--ubuntu--raspberry-pi-os)
   - [2.2 Fedora](#22-fedora)
   - [2.3 CentOS Stream / Rocky / AlmaLinux / RHEL](#23-centos-stream--rocky--almalinux--rhel)
3. [Verifying JNOS 2.0r Configuration (`autoexec.nos` & `ftpusers`)](#3-verifying-jnos-20r-configuration-autoexecnos--ftpusers)
4. [Creating a Dedicated Service User (Recommended)](#4-creating-a-dedicated-service-user-recommended)
5. [Cloning & Installing JNOS_WebBBS](#5-cloning--installing-jnos_webbbs)
6. [Configuring `.env`](#6-configuring-env)
7. [Interactive Smoke Test](#7-interactive-smoke-test)
8. [Setting Up the `systemd` Service](#8-setting-up-the-systemd-service)
9. [Firewall, SELinux & Optional HTTPS Reverse Proxy (Nginx / Caddy)](#9-firewall-selinux--optional-https-reverse-proxy-nginx--caddy)
10. [Updating & Maintenance](#10-updating--maintenance)
11. [Troubleshooting](#11-troubleshooting)

---

## 1. How JNOS Web BBS Works

`JNOS_WebBBS` requires **zero modifications to JNOS 2.0r C source code** and **never reads or writes `/jnos/spool/mail/*` files directly**. Instead, it runs as an independent Node.js web app on your Linux host and opens local TCP sessions to JNOS's own services:

| Service | Default Port | Purpose |
|---|---|---|
| **JNOS_WebBBS HTTP/WS** | `3100` | Web browser UI (Mail, Convers, Files, Node Tools) |
| **JNOS 2.0r Mailbox TCP** | `23` | Authenticates users directly against `/jnos/ftpusers`, enforces native JNOS `m->privs`, maintains `.ind` & `users.dat` integrity |
| **JNOS 2.0r Convers TCP** | `3600` *(optional)* | Dedicated real-time WebSocket bridge for Convers chat rooms |

Because it only talks to JNOS over local/TUN TCP, the `JNOS_WebBBS` process does **not** need root privileges or filesystem access to `/jnos`. Everything stays completely self-contained inside the `JNOS_WebBBS` folder.

---

## 2. Prerequisites & Installing Node.js 22 LTS

You need:
- A Linux host running **JNOS 2.0r** (**Debian 11/12/13, Ubuntu 22.04/24.04, Raspberry Pi OS**, or **Fedora / CentOS Stream 9+ / Rocky / AlmaLinux / RHEL**)
- **Node.js 20 or newer** (**Node.js 22 LTS** recommended)
- `git`, `curl`, and `nc` (for quick port checks)

### 2.1 Debian / Ubuntu / Raspberry Pi OS

Default Debian/Ubuntu repositories often ship outdated Node.js versions. Install Node.js 22 LTS from NodeSource:

```bash
sudo apt update
sudo apt install -y ca-certificates curl gnupg git netcat-openbsd
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

### 2.2 Fedora

On modern Fedora releases (Fedora 40+), Node.js 22 LTS is available directly in the standard `dnf` repositories:

```bash
sudo dnf install -y git curl nmap-ncat nodejs22 npm
```

*(If your Fedora version provides Node 22 under the default package name, `sudo dnf install -y git curl nmap-ncat nodejs npm` works directly. If `node -v` is older than `v20`, install Node 22 LTS via NodeSource:)*

```bash
curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
sudo dnf install -y nodejs
```

### 2.3 CentOS Stream / Rocky / AlmaLinux / RHEL

Install base tools and Node.js 22 LTS using the AppStream module (CentOS Stream 9 / Rocky 9 / AlmaLinux 9 / RHEL 9):

```bash
sudo dnf install -y ca-certificates curl git nmap-ncat
sudo dnf module reset -y nodejs
sudo dnf module enable -y nodejs:22
sudo dnf install -y nodejs
```

*(If the `nodejs:22` AppStream module is not available on your CentOS/RHEL release, install Node.js 22 LTS from NodeSource instead:)*

```bash
curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
sudo dnf install -y nodejs
```

### 2.4 Verify Installed Versions (All Distros)

```bash
node -v       # should print v22.x.x (or >= v20.x.x)
npm -v
git --version
```

---

## 3. Verifying JNOS 2.0r Configuration (`autoexec.nos` & `ftpusers`)

### 3.1 Confirm JNOS Mailbox & Convers TCP Reachability

Find the IP address your Linux host uses to reach JNOS (typically the JNOS side of your `tun0` interface, e.g., `44.x.x.x` or `192.168.x.x`, or `127.0.0.1` depending on your routing):

```bash
ip addr show tun0
```

Test connecting to JNOS's mailbox TCP port (`23`) from the Linux host:

```bash
# Quick port check (replace with your JNOS IP):
nc -vz 127.0.0.1 23
# Optional — check Convers port if you use Convers:
nc -vz 127.0.0.1 3600
```

You can also do a quick manual check with `telnet <JNOS_IP> 23` to verify you see JNOS's `login:` prompt and can log in with a callsign from `/jnos/ftpusers`, then type `B` to disconnect.

### 3.2 Recommended `autoexec.nos` Directives

Open your JNOS `autoexec.nos` (commonly `/jnos/autoexec.nos`) and confirm:

1. **Mailbox TCP listener is started:**
   ```text
   start telnet
   ```
2. **Convers daemon (optional — needed only if `JNOS_CONVERS_ENABLED=true`):**
   ```text
   start convers
   ```
3. **Slot budget (`mbox maxusers` vs `BBS_MAX_SESSIONS`):**
   Make sure `BBS_MAX_SESSIONS` in `.env` (default `10`) is comfortably **lower** than JNOS's `mbox maxusers` limit so browser users can never starve RF/AX.25 users.
4. **Idle timeout (`mbox tdisc` vs `BBS_IDLE_TIMEOUT_SECONDS`):**
   Keep `BBS_IDLE_TIMEOUT_SECONDS` in `.env` (default `900` = 15 minutes) slightly shorter than JNOS's `mbox tdisc` so the Node.js broker proactively sends a clean `B` (`bye`) command and JNOS flushes `users.dat` `lastread` pointers cleanly.
5. **`BLACKLIST_BAD_LOGINS` caution:**
   If your JNOS 2.0r binary was compiled with `BLACKLIST_BAD_LOGINS`, repeated bad logins from the Node.js host's TUN/loopback IP could cause JNOS to blacklist that IP. `JNOS_WebBBS` mitigates this by validating callsign format and rate-limiting failed logins per browser IP **before** opening a TCP socket to JNOS — you should also review your `mbox blacklist` configuration in JNOS so your local Linux host IP won't accidentally be locked out.

### 3.3 Confirm `/jnos/ftpusers` Accounts

Users log into `JNOS_WebBBS` with their real JNOS `/jnos/ftpusers` callsign and password (there is no duplicate user database). JNOS natively enforces every user's exact permissions (`NO_SENDCMD`, `NO_READCMD`, `FTP_READ`, `FTP_CREATE`, `SYSOP_CMD`, etc.).

---

## 4. Creating a Dedicated Service User (Recommended)

If you plan to run `JNOS_WebBBS` as a background `systemd` service in `/opt/JNOS_WebBBS`, create an unprivileged system user (same command on both Debian and Fedora/CentOS):

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin jnosbbs
```

*(If you prefer to run it under your normal Linux user account in your home directory, you can skip this step and adjust the paths/user in Sections 5 and 8.)*

---

## 5. Cloning & Installing JNOS_WebBBS

### 5.1 Clone the Repository

Choose `/opt/JNOS_WebBBS` (standard for system services) or a folder in your home directory:

```bash
sudo mkdir -p /opt/JNOS_WebBBS
sudo chown "$USER":"$USER" /opt/JNOS_WebBBS
cd /opt
```

Because `JNOS_WebBBS` is a **private** GitHub repository, Git over HTTPS will not accept your GitHub account password. Use one of these methods:

- **Option A — SSH Deploy Key (recommended for servers):**
  ```bash
  ssh-keygen -t ed25519 -C "jnos-web-bbs" -f ~/.ssh/id_jnos_webbbs -N ""
  cat ~/.ssh/id_jnos_webbbs.pub
  # Add that public key at: https://github.com/gm1ymi/JNOS_WebBBS/settings/keys
  GIT_SSH_COMMAND="ssh -i ~/.ssh/id_jnos_webbbs" git clone git@github.com:gm1ymi/JNOS_WebBBS.git /opt/JNOS_WebBBS
  ```
- **Option B — HTTPS with a Fine-Grained Personal Access Token:**
  Create a read-only token for `JNOS_WebBBS` at https://github.com/settings/personal-access-tokens/new, then clone and enter your GitHub username + the token as the password:
  ```bash
  git clone https://github.com/gm1ymi/JNOS_WebBBS.git /opt/JNOS_WebBBS
  ```

### 5.2 Install Node.js Dependencies

```bash
cd /opt/JNOS_WebBBS
npm install
```

This installs only `express` and `socket.io` (pure JavaScript — no C compiler, no frontend bundler) strictly inside `/opt/JNOS_WebBBS/node_modules/`.

### 5.3 Run the Built-In Automated Test Suite

Verify the installation and Node.js runtime with the built-in tests (runs against an isolated local mock JNOS server, touching nothing on your live JNOS):

```bash
npm test
```

All 20 tests should pass in ~1–2 seconds.

---

## 6. Configuring `.env`

Copy the example environment file and edit it for your station:

```bash
cp .env.example .env
chmod 600 .env
nano .env
```

Review and set these key options:

```ini
# Listen address:
#   - Use 0.0.0.0 to access directly over your LAN (e.g. http://<jnos-box-ip>:3100)
#   - Use 127.0.0.1 if placing Nginx/Caddy in front on the same machine
HOST=0.0.0.0
PORT=3100

# Station branding shown on login screen & top header
STATION_CALLSIGN=K1YMI-4
STATION_TITLE=JNOS 2.0r Web BBS

# JNOS 2.0r Mailbox TCP target (set to your JNOS TUN/44net/loopback IP)
JNOS_HOST=127.0.0.1
JNOS_PORT=23

# Convers chat bridge (set JNOS_CONVERS_ENABLED=false if you do not run Convers)
JNOS_CONVERS_ENABLED=true
JNOS_CONVERS_HOST=127.0.0.1
JNOS_CONVERS_PORT=3600
JNOS_CONVERS_DEFAULT_CHANNEL=0

# Session caps (keep BBS_MAX_SESSIONS below JNOS MbMaxUsers!)
BBS_MAX_SESSIONS=10
BBS_IDLE_TIMEOUT_SECONDS=900

# Access control
# Leave ALLOWED_CALLSIGNS blank to allow any valid amateur callsign in /jnos/ftpusers,
# or specify a comma-separated list (e.g. K1YMI,N2NOV,N2MH)
ALLOWED_CALLSIGNS=
# Comma-separated sysop callsigns (enables SYSOP badge, Held Mail actions, Ops Dashboard link)
SYSOP_CALLSIGNS=K1YMI
# Optional URL to your separate JNOS_Dashboard instance (visible only to sysops)
OPS_DASHBOARD_URL=
# Optional sysop raw command input inside the Protocol Inspector drawer (default false)
ALLOW_RAW_TERMINAL=false

# Brute-force & cookie security
AUTH_SESSION_HOURS=12
AUTH_MAX_FAILED_ATTEMPTS=5
AUTH_LOCKOUT_MINUTES=15
AUTH_COOKIE_SECURE=auto

# Set TRUST_PROXY=loopback if running behind Nginx/Caddy on the same host
TRUST_PROXY=false
```

---

## 7. Interactive Smoke Test

Before enabling `systemd`, test interactively in your terminal:

```bash
cd /opt/JNOS_WebBBS
npm start
```

You should see output like:

```text
JNOS Web BBS listening on http://0.0.0.0:3100 -> JNOS 127.0.0.1:23 | Convers 127.0.0.1:3600
```

Now verify:
1. Open `http://<your-jnos-host-ip>:3100` in a browser. *(If you are on Fedora/CentOS with `firewalld` enabled, open port `3100` in Section 9 first!)*
2. Sign in with your JNOS `/jnos/ftpusers` callsign and password.
3. Click **JNOS Protocol Log** in the top bar to confirm the broker ran `XM 0` and normalized the `Area: <area> (#N) >` prompt.
4. Browse your private mailbox and public areas (`AF`/`AN`), read a message (try toggling **Headers: Compact (R)** / **Verbose R: (V)**), check **Node & Tools**, and test **Convers Chat** (if enabled).
5. Click **Bye (B)** to log out — verify in JNOS (`MBox Users` / `M`) that the session closed cleanly.
6. Press `Ctrl+C` in the terminal to stop the manual test run.

*(Tip: you can also test completely offline against the built-in simulator by running `npm run sim` in one terminal and `JNOS_HOST=127.0.0.1 JNOS_PORT=2323 JNOS_CONVERS_PORT=3601 SYSOP_CALLSIGNS=K1YMI npm start` in another, then logging in as `K1YMI` / `secret`.)*

---

## 8. Setting Up the `systemd` Service

1. If you created the `jnosbbs` service user in Section 4, set ownership on `/opt/JNOS_WebBBS`:
   ```bash
   sudo chown -R jnosbbs:jnosbbs /opt/JNOS_WebBBS
   ```
   *(On Fedora / CentOS / RHEL with SELinux enabled, restore standard file contexts just in case: `sudo restorecon -Rv /opt/JNOS_WebBBS`.)*

2. Confirm the path to your Node binary (`which node` — typically `/usr/bin/node`, or `/usr/bin/node-22` on some Fedora setups), then install and edit the unit file:
   ```bash
   sudo cp /opt/JNOS_WebBBS/deploy/jnos-web-bbs.service /etc/systemd/system/jnos-web-bbs.service
   sudo nano /etc/systemd/system/jnos-web-bbs.service
   ```
   Uncomment `User=jnosbbs` and `Group=jnosbbs` (or set your chosen user) and verify `WorkingDirectory=/opt/JNOS_WebBBS` and `ExecStart=/usr/bin/node /opt/JNOS_WebBBS/server.js`.

3. Enable and start the service:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now jnos-web-bbs
   sudo systemctl status jnos-web-bbs
   ```

4. View live logs anytime with:
   ```bash
   sudo journalctl -u jnos-web-bbs -f
   ```

---

## 9. Firewall, SELinux & Optional HTTPS Reverse Proxy (Nginx / Caddy)

### 9.1 LAN-Only Access (Direct Port `3100`, No Reverse Proxy)

Keep `HOST=0.0.0.0` in `.env`. Allow port `3100` from your local LAN subnet (replace `192.168.1.0/24` with your LAN CIDR):

- **Debian / Ubuntu (`ufw`):**
  ```bash
  sudo ufw allow from 192.168.1.0/24 to any port 3100 proto tcp
  sudo ufw status
  ```

- **Fedora / CentOS / Rocky / AlmaLinux / RHEL (`firewalld`):**
  ```bash
  # Restrict port 3100 to your LAN subnet:
  sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="192.168.1.0/24" port protocol="tcp" port="3100" accept'
  sudo firewall-cmd --reload
  sudo firewall-cmd --list-all
  ```
  *(Or to allow port `3100` on the default zone without a CIDR filter: `sudo firewall-cmd --permanent --add-port=3100/tcp && sudo firewall-cmd --reload`.)*

### 9.2 Public / 44net HTTPS Access via Reverse Proxy (Recommended)

Because users enter their real JNOS `ftpusers` passwords, **always use HTTPS** if exposing `JNOS_WebBBS` beyond a trusted local LAN.

1. In `.env`, bind to loopback and trust the local proxy:
   ```ini
   HOST=127.0.0.1
   PORT=3100
   TRUST_PROXY=loopback
   AUTH_COOKIE_SECURE=auto
   ```
   Then restart: `sudo systemctl restart jnos-web-bbs`.

2. **Open HTTP/HTTPS on the firewall (and allow SELinux proxy connect on Fedora/CentOS):**
   - **Debian / Ubuntu (`ufw`):**
     ```bash
     sudo apt install -y nginx
     sudo ufw allow 'Nginx Full'
     ```
   - **Fedora / CentOS / RHEL (`firewalld` + SELinux):**
     ```bash
     sudo dnf install -y nginx
     sudo firewall-cmd --permanent --add-service=http
     sudo firewall-cmd --permanent --add-service=https
     sudo firewall-cmd --reload
     # Required on SELinux-enforcing hosts so Nginx/Caddy can proxy to 127.0.0.1:3100:
     sudo setsebool -P httpd_can_network_connect 1
     sudo systemctl enable --now nginx
     ```

3. **Nginx server block** (`/etc/nginx/sites-available/jnos-web-bbs` on Debian, or `/etc/nginx/conf.d/jnos-web-bbs.conf` on Fedora/CentOS — includes WebSocket upgrade headers required by `/convers`):
   ```nginx
   server {
       listen 443 ssl http2;
       server_name bbs.example.org;

       ssl_certificate     /etc/letsencrypt/live/bbs.example.org/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/bbs.example.org/privkey.pem;

       location / {
           proxy_pass http://127.0.0.1:3100;
           proxy_http_version 1.1;
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_read_timeout 3600s;
       }
   }
   ```
   Test and reload Nginx: `sudo nginx -t && sudo systemctl reload nginx`.

4. **Caddy alternative** (automatic Let's Encrypt HTTPS + WebSockets out of the box):
   ```caddy
   bbs.example.org {
       reverse_proxy 127.0.0.1:3100
   }
   ```

---

## 10. Updating & Maintenance

To pull future updates cleanly:

```bash
cd /opt/JNOS_WebBBS
sudo -u jnosbbs git pull
sudo -u jnosbbs npm install
sudo -u jnosbbs npm test
sudo systemctl restart jnos-web-bbs
```

*(If you cloned with a custom SSH deploy key, prefix `git pull` with `GIT_SSH_COMMAND="ssh -i ~/.ssh/id_jnos_webbbs"` or configure `~/.ssh/config`.)*

---

## 11. Troubleshooting

| Symptom | Likely Cause & Fix |
|---|---|
| **Cannot load webpage on port 3100 from another PC** | 1) `HOST` in `.env` is still `127.0.0.1` — change to `HOST=0.0.0.0` for direct LAN access and check `ss -tlnp \| grep 3100`.<br>2) Firewall is blocking port `3100` — check `sudo ufw status` (Debian) or `sudo firewall-cmd --list-all` (Fedora/CentOS). |
| **Nginx returns `502 Bad Gateway` on Fedora/CentOS/RHEL** | SELinux is blocking Nginx from connecting to `127.0.0.1:3100`. Run `sudo setsebool -P httpd_can_network_connect 1`. |
| **`Cannot connect to JNOS mailbox` on login** | Wrong `JNOS_HOST` or `JNOS_PORT` in `.env`, or `start telnet` is not active in JNOS. Test manually with `nc -vz <JNOS_HOST> <JNOS_PORT>` from the Linux host. |
| **`Login incorrect` with a valid account** | Verify the callsign/password works via `telnet <JNOS_HOST> 23`. Check whether `ALLOWED_CALLSIGNS` in `.env` excludes the callsign. |
| **HTTP 429 `Too many failed login attempts`** | Per-IP brute-force protection tripped (default: 5 failures / 15 min). Wait for the window to expire or restart `jnos-web-bbs`. |
| **Login succeeds then immediately redirects back to `/login`** | Serving over plain HTTP with `AUTH_COOKIE_SECURE=true`, or behind an HTTPS reverse proxy without `TRUST_PROXY=loopback` + `X-Forwarded-Proto: https`. |
| **Convers tab shows `Convers connection error`** | JNOS Convers daemon isn't running (`start convers` on port `3600`) or `JNOS_CONVERS_HOST` differs from `JNOS_HOST`. Set `JNOS_CONVERS_ENABLED=false` if you don't run Convers. |
| **A JNOS command times out or parses oddly** | Click **JNOS Protocol Log** in the top header to inspect the exact `[TX]` / `[RX]` exchange with your JNOS 2.0r build. |
