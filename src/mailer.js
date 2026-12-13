// Sends email through Gmail's SMTP server using a Gmail "App password".
// If GMAIL_USER / GMAIL_APP_PASSWORD are not set, emails are printed to the
// console instead, so you can still test password reset on your own computer.
const nodemailer = require('nodemailer');

function createMailer({ user, appPassword, fromName = 'SELLING KH' }) {
  if (!user || !appPassword) {
    const outbox = [];
    return {
      mode: 'console',
      outbox,
      async send({ to, subject, text }) {
        outbox.push({ to, subject, text });
        console.log(`\n--- EMAIL (console mode) ---\nTo: ${to}\nSubject: ${subject}\n\n${text}\n----------------------------\n`);
      },
    };
  }
  const transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass: appPassword.replace(/\s+/g, '') },
  });
  return {
    mode: 'gmail',
    async send({ to, subject, text, html }) {
      await transport.sendMail({ from: `"${fromName}" <${user}>`, to, subject, text, html });
    },
  };
}

module.exports = { createMailer };
