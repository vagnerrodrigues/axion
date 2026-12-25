/** Confere a configuração de e-mail: `node dist/mail/test-cli.js voce@empresa.com`. */
import nodemailer from "nodemailer";
import { mailConfig } from "./mail.config.js";
import { testText } from "./mail.templates.js";

const to = process.argv[2];
const config = mailConfig();
if (!to) { console.error("uso: node dist/mail/test-cli.js destinatario@dominio"); process.exit(2); }
if (!config) { console.error("E-mail desligado: defina SMTP_HOST e MAIL_FROM."); process.exit(1); }
try {
  await nodemailer.createTransport(config.transport).sendMail({ from: config.from, to, subject: "AXION", text: testText("pt-BR") });
  console.log(`Enviado para ${to} via ${config.transport.host}:${config.transport.port}.`);
} catch (e) {
  console.error(`Falhou: ${(e as Error).message}`);
  process.exit(1);
}
