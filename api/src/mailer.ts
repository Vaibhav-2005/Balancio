import nodemailer from 'nodemailer';

export interface ResetMailer { sendPasswordReset(email: string, url: string): Promise<void> }

export function createResetMailer(): ResetMailer | null {
  const host = process.env.SMTP_HOST;
  const from = process.env.SMTP_FROM;
  if (!host || !from) return null;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  const transport = nodemailer.createTransport({ host, port, secure: port === 465, ...(user && pass ? { auth: { user, pass } } : {}) });
  return {
    async sendPasswordReset(email, url) {
      await transport.sendMail({ from, to: email, subject: 'Reset your Balancio password',
        text: `Use this link to reset your Balancio password. It expires in 30 minutes.\n\n${url}\n\nIf you did not request this, you can ignore this message.` });
    }
  };
}
