# Web Login

A small website where people can **create an account, log in, log out and reset a
forgotten password**. Reset links are emailed through **Gmail**. There is also an
optional **"Continue with Google"** button.

Built with Node.js + Express. The database is SQLite, which is built into Node.js,
so there is nothing else to install.

## Run it on your computer

1. Install **Node.js 22.13 or newer** from https://nodejs.org
2. In this folder, run:
   ```bash
   npm install
   cp .env.example .env
   ```
3. Open `.env` and set `SESSION_SECRET` to a long random string. You can make one with:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
4. Start the site:
   ```bash
   npm start
   ```
5. Open http://localhost:3000

Until you add Gmail settings, password-reset emails are **printed in the terminal**
instead of sent, so you can test everything straight away.

## Send real reset emails with Gmail

1. Sign in to the Gmail account the emails should come from.
2. Turn on **2-Step Verification**: https://myaccount.google.com/security
3. Create an **App password**: https://myaccount.google.com/apppasswords
   (name it "Web Login"; Google shows a 16-letter password once).
4. In `.env` set:
   ```
   GMAIL_USER=yourname@gmail.com
   GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
   ```
5. Restart with `npm start`. The terminal will say `Emails are sent from yourname@gmail.com`.

Gmail allows about 500 emails a day from a normal account, which is plenty for a small site.

## Optional: "Continue with Google" button

1. Go to https://console.cloud.google.com/apis/credentials and create a project.
2. Set up the **OAuth consent screen** (External, add your app name and email).
3. **Create credentials → OAuth client ID → Web application**.
4. Under *Authorized redirect URIs* add `http://localhost:3000/auth/google/callback`
   (and later `https://your-domain.com/auth/google/callback`).
5. Put the Client ID and Client secret in `.env` as `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`, then restart. The button appears on the login and sign-up pages.

If someone signs in with Google using an email that already has an account, the two are linked.

## Pages

| Page | What it does |
|---|---|
| `/register` | Create an account (name, email, password) |
| `/login` | Log in with email and password, or with Google |
| `/forgot` | Ask for a password-reset email |
| `/reset/<token>` | Choose a new password from the emailed link |
| `/` | Home page; shows who is logged in |

Set `REQUIRE_GMAIL=true` in `.env` to only allow `@gmail.com` addresses when registering.

## Security built in

- Passwords are hashed with bcrypt (never stored as plain text).
- Reset links are random, work once, expire after 1 hour, and only a hash is stored.
  Changing the password logs the account out on every other device.
- "Forgot password" gives the same answer whether or not the email exists.
- Every form has a CSRF token; login, sign-up and reset are rate-limited.
- Session cookies are HttpOnly and SameSite; secure headers via Helmet.
- Google sign-in checks the `state` value and requires a verified Google email.

## Put it online

Any Node.js host works (Render, Railway, Fly.io, a VPS). Set the same values from
`.env` as environment variables there, and set `BASE_URL` to your real `https://` address
(it is used in the email links, and turns on secure cookies). Keep the `data/` folder on
a persistent disk so accounts are not lost when the server restarts.

## Tests

```bash
npm test
```
Runs 12 end-to-end tests covering sign-up, login, logout, password reset and Google sign-in.

## Files

```
server.js            starts the site, reads .env
src/app.js           all routes: register, login, logout, forgot, reset, Google
src/views.js         HTML pages
src/db.js            database tables
src/sessionStore.js  keeps logins in the database
src/mailer.js        sends email through Gmail
public/style.css     look and feel
test/                automated tests
```
