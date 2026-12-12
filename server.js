require('dotenv').config({ quiet: true });
const { createApp } = require('./src/app');

const env = process.env;
const { app, mailer } = createApp({
  baseUrl: env.BASE_URL,
  sessionSecret: env.SESSION_SECRET,
  dbFile: env.DB_FILE,
  requireGmail: env.REQUIRE_GMAIL === 'true',
  gmailUser: env.GMAIL_USER,
  gmailAppPassword: env.GMAIL_APP_PASSWORD,
  googleClientId: env.GOOGLE_CLIENT_ID,
  googleClientSecret: env.GOOGLE_CLIENT_SECRET,
});

const port = Number(env.PORT) || 3000;
app.listen(port, () => {
  console.log(`Web Login running at ${env.BASE_URL || `http://localhost:${port}`}`);
  console.log(mailer.mode === 'gmail'
    ? `Emails are sent from ${env.GMAIL_USER}`
    : 'GMAIL_USER not set: reset emails are printed here in the console instead of sent.');
  console.log(env.GOOGLE_CLIENT_ID ? '"Continue with Google" is on.' : '"Continue with Google" is off (no GOOGLE_CLIENT_ID).');
});
