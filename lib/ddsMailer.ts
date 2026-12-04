import nodemailer, { type SendMailOptions } from "nodemailer";

export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST &&
      (process.env.SMTP_FROM || process.env.SMTP_USER) &&
      process.env.SMTP_USER &&
      process.env.SMTP_PASSWORD,
  );
}

export async function sendSmtpMail(options: Omit<SendMailOptions, "from">): Promise<void> {
  const host = process.env.SMTP_HOST;
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const user = process.env.SMTP_USER;
  const password = process.env.SMTP_PASSWORD;
  if (!host || !from || !user || !password) {
    throw new Error("Configuration SMTP incomplète.");
  }

  const transporter = nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: { user, pass: password },
  });
  await transporter.sendMail({ ...options, from });
}

export async function sendVerificationEmail(to: string, token: string): Promise<void> {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://digitds.cloud";
  const confirmationUrl = new URL("/verify-email", siteUrl);
  confirmationUrl.hash = token;
  const link = confirmationUrl.toString();

  await sendSmtpMail({
    to,
    subject: "Confirmez votre adresse e-mail - Digital Docs Solutions",
    text: [
      "Bonjour,",
      "",
      "Pour confirmer votre adresse e-mail et activer votre compte DDS, ouvrez ce lien :",
      link,
      "",
      "Ce lien est valable 24 heures et ne peut être utilisé qu'une seule fois.",
      "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.",
    ].join("\n"),
    html: [
      "<p>Bonjour,</p>",
      "<p>Pour confirmer votre adresse e-mail et activer votre compte DDS, cliquez sur le bouton ci-dessous.</p>",
      `<p><a href="${link}">Confirmer mon adresse e-mail</a></p>`,
      "<p>Ce lien est valable 24 heures et ne peut être utilisé qu'une seule fois.</p>",
      "<p>Si vous n'êtes pas à l'origine de cette demande, ignorez ce message.</p>",
    ].join(""),
  });
}
