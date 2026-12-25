/** E-mail de saída por variáveis de ambiente (ADR-036). Sem SMTP_HOST e MAIL_FROM, fica desligado. */
export function mailConfig(env: NodeJS.ProcessEnv = process.env) {
  const host = env.SMTP_HOST?.trim();
  const from = env.MAIL_FROM?.trim();
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT || 587);
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465;
  const user = env.SMTP_USER?.trim();
  return {
    from,
    transport: {
      host, port, secure,
      // Com usuário e senha, não manda credencial em texto aberto, a não ser que peçam explicitamente.
      requireTLS: !secure && !!user && env.SMTP_REQUIRE_TLS !== "off",
      auth: user ? { user, pass: env.SMTP_PASSWORD ?? "" } : undefined,
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    },
    /** Endereço usado nos links dos e-mails: o mesmo que as pessoas digitam no navegador. */
    baseUrl: (env.WEB_ORIGIN || "http://localhost:3000").replace(/\/+$/, ""),
    groupSeconds: Number(env.MAIL_GROUP_SECONDS || 60),
    excerpt: env.MAIL_EXCERPT !== "off",
  };
}
