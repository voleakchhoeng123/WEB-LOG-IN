# Put SELLING KH online at milo-digital.cv

This guide uses a small rented server (a "VPS") running Ubuntu 24.04. It costs about $5 a month and
keeps your shop's database on its own disk, which is the simplest setup for this project.
You do the steps once; after that, updating the site takes one command.

You need: the domain (done), a VPS, and a terminal on your computer.

---

## 1. Rent a server
Create an **Ubuntu 24.04** server at DigitalOcean, Hetzner, Vultr or similar (1 GB of memory is enough).
Add your **SSH key** when asked (safer than a password). Write down the server's **IP address**,
for example `203.0.113.10`. The commands below use that example; replace it with yours.

## 2. Point the domain at the server (ola.cv)
In your ola.cv dashboard, open the **⋮ menu** next to `milo-digital.cv` and find the DNS settings.
Add:

| Type  | Name  | Value |
|-------|-------|-------|
| A     | `@`   | your server's IP address |
| CNAME | `www` | `milo-digital.cv` |

If the domain has a **redirect / forwarding** rule, remove it, or it will override these records.
Check it worked (can take a few minutes, sometimes longer):
```bash
dig +short milo-digital.cv      # should print your server's IP
```
Do the next steps while you wait.

## 3. Set up the server
Connect, then run these. (Lines starting with `#` are comments.)
```bash
ssh root@203.0.113.10

# firewall: allow SSH, web and secure web only
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable

# Node.js 22 (the shop needs 22.13 or newer)
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs rsync
node -v        # must say v22.13 or higher

# Caddy: the web server that handles https for you
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get install -y caddy

# a normal user that runs the shop (not root), and its folders
useradd --system --home /opt/selling-kh --shell /usr/sbin/nologin sellingkh
mkdir -p /opt/selling-kh/data /opt/selling-kh/backups
```

## 4. Upload the shop
On **your computer**, inside the project folder:
```bash
rsync -av --exclude node_modules --exclude data --exclude backups --exclude .env --exclude .git \
  ./ root@203.0.113.10:/opt/selling-kh/
```
Back on the **server**:
```bash
cd /opt/selling-kh
chown -R sellingkh:sellingkh /opt/selling-kh
sudo -u sellingkh npm ci --omit=dev
```

### 4b. Bring your current shop (optional)
To keep the products, customers, orders, balances and payment screenshots you already have on your computer,
copy your database across **before the first start** (step 6). On **your computer**, stop the shop, then:
```bash
npm run backup                                   # makes a safe copy in ./backups and prints its name
scp backups/<the-file-it-printed> root@203.0.113.10:/opt/selling-kh/data/app.db
```
On the **server**: `chown sellingkh:sellingkh /opt/selling-kh/data/app.db`.
Your admin account comes with it, so log in with the admin you already use, and **change its password** if it is
still a simple one (More → My account). Skip this step to start with an empty shop instead.

## 5. Settings
```bash
cd /opt/selling-kh
cp deploy/env.production.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # copy this output
nano .env          # paste it as SESSION_SECRET, set ADMIN_EMAIL and ADMIN_PASSWORD, payment accounts, etc.
                   # also copy TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (and BAKONG_TOKEN, GMAIL_* if you use them)
                   # from the .env on your computer
chown sellingkh:sellingkh .env && chmod 600 .env
```
Because the address starts with `https://`, the site **will not create the default `admin12345` login**.
`ADMIN_EMAIL` and `ADMIN_PASSWORD` are what you will log in with, so choose a strong password.

## 6. Start the shop
```bash
cp deploy/selling-kh.service /etc/systemd/system/selling-kh.service
systemctl daemon-reload
systemctl enable --now selling-kh
systemctl status selling-kh --no-pager        # should say "active (running)"
journalctl -u selling-kh -n 20 --no-pager     # should include "Admin account created: ..."
```

## 7. Turn on https
```bash
cp deploy/Caddyfile /etc/caddy/Caddyfile
systemctl reload caddy
```
Caddy gets the certificate by itself the first time someone visits (the DNS records from step 2 must
already be working). Then open:

- https://milo-digital.cv/healthz → should show `ok`
- https://milo-digital.cv/login → the one Log in page for everyone. Admins use their `ADMIN_EMAIL` / `ADMIN_PASSWORD`
  and land on the Dashboard; customers land on the home page

You land on the dashboard. Add your products in **Admin → Products**.

Because `BASE_URL` is now `https://milo-digital.cv`, Telegram product messages get a real **🛒 BUY NOW** button
that opens the product on any phone. If you typed a temporary address in **More → Notifications → Shop link**,
clear it (or set it to `https://milo-digital.cv`).
Want the 13 sample digital products first? `cd /opt/selling-kh && sudo -u sellingkh npm run seed`.

## 8. Backups and alerts (important)
Everything (customers, orders, the codes you typed) is in one file, `data/app.db`. **The shop backs it up by itself
every night** at 3 AM Cambodia time (`BACKUP_HOUR`) into `/opt/selling-kh/backups`, keeping the newest 14.

A copy on the same server does not help if the server is lost, so turn on the **locked copy in Telegram**: put a long
passphrase in `.env` (and on paper), then restart:
```bash
BACKUP_PASSPHRASE=four random words here
```
Every night the backup is locked with it (AES-256) and sent to your Telegram chat. **More → Backups** shows the last
backup and has **Back up now**. To use one: download the `.locked` file from Telegram, then on any computer with the
shop's folder:
```bash
npm run restore-backup -- app-2026-12-13-03-00-00-000.db.locked   # asks for the passphrase if it is not in .env
sudo systemctl stop selling-kh                                   # then, on the server:
mv /opt/selling-kh/data/app.db /opt/selling-kh/data/app.db.old    # keep the old one until you are sure
cp app-2026-12-13-03-00-00-000.db /opt/selling-kh/data/app.db && chown sellingkh: /opt/selling-kh/data/app.db
sudo systemctl start selling-kh
```
`npm run backup` makes one at once. The backup files contain customer data and password hashes: keep them private.
(Your VPS provider's paid "snapshots" option is a good extra layer.)

### Know when the shop is down
- The shop sends a Telegram message when it **starts again after being down** (and for how long), and when an **error**
  happens (at most one every 15 minutes). Switch it under **More → Notifications → Shop health**.
- A shop that is completely off cannot send anything, so also add a free **outside monitor**: create an account at
  https://uptimerobot.com, *Add New Monitor* → type **HTTP(s)**, URL `https://milo-digital.cv/healthz`, every 5 minutes.
  Under *Alert contacts* add your email (and Telegram, if offered). You then hear within minutes if the site cannot be
  reached at all.

### Protect the admin login
In **More → My account → Two-step login**, every admin and staff member can add a 6-digit code from a phone app
(Google Authenticator or Microsoft Authenticator). Do it for the Owner account first, and keep the 8 recovery codes on
paper. If a staff member loses their phone, an Owner can turn their code off on their Staff page.

## 9. Updating the site later
From the project folder on your computer:
```bash
rsync -av --exclude node_modules --exclude data --exclude backups --exclude .env --exclude .git \
  ./ root@203.0.113.10:/opt/selling-kh/
ssh root@203.0.113.10 "cd /opt/selling-kh && chown -R sellingkh:sellingkh . && sudo -u sellingkh npm ci --omit=dev && systemctl restart selling-kh"
```
Your `.env`, `data/` and `backups/` are never overwritten.

---

## If something is wrong

| Problem | What to check |
|---|---|
| Browser says the site can't be reached | DNS not ready: `dig +short milo-digital.cv` must show your server's IP. Wait, and check for a leftover redirect rule at ola.cv. |
| "Not secure" / certificate error | Ports 80 and 443 must be open (step 3) and DNS correct. See `journalctl -u caddy -n 50 --no-pager`. |
| 502 Bad Gateway | The shop isn't running: `systemctl status selling-kh` and `journalctl -u selling-kh -n 50 --no-pager`. A common cause is an empty `SESSION_SECRET`. |
| Can't log in as admin | Log in on `/login` (admins and customers share it). The email and password are exactly those in `.env`. After changing `ADMIN_PASSWORD`, run `systemctl restart selling-kh`. |
| Customers don't get password-reset emails | Fill in `GMAIL_USER` and `GMAIL_APP_PASSWORD` (see README), then restart. |
| No Telegram messages | `journalctl -u selling-kh -n 50 --no-pager` should say "Telegram alerts are on". Check both TELEGRAM_ values in `.env`, that you pressed Start in the bot, then `systemctl restart selling-kh`. |
| "Continue with Google" fails | Add `https://milo-digital.cv/auth/google/callback` as an authorized redirect URI in Google Cloud. |

## Not using a VPS?
Render, Railway and Fly.io also work. Set the same settings from `deploy/env.production.example` as
environment variables, add `milo-digital.cv` as a custom domain in their dashboard (they show you which
DNS records to add at ola.cv and handle https), and **attach a persistent disk/volume mounted where
`DB_FILE` points**, otherwise the database is wiped on every restart. Use `/healthz` as the health check.
