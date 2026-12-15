export interface AppConfig {
  nodeEnv: string;
  port: number;
  apiPrefix: string;
  corsOrigin: string;
  frontendUrl: string;
  jwt: { secret: string; expiresIn: string };
  payment: {
    driver: "mock" | "mercadopago";
    accessToken: string;
    publicKey: string;
    useSandbox: boolean;
    notificationUrl: string;
    /** Assinatura secreta do webhook (painel do MP). Vazia = nao valida x-signature */
    webhookSecret: string;
  };
  /** Remetente impresso nas etiquetas e na declaracao de conteudo dos Correios */
  sender: {
    name: string;
    document: string;
    phone: string;
    email: string;
    street: string;
    number: string;
    complement: string;
    district: string;
    city: string;
    state: string;
    zipCode: string;
  };
  business: {
    freeShippingThresholdCents: number;
  };
  /** Cotacao real de frete (Correios) pelo Melhor Envio. Origem: sender.zipCode */
  melhorEnvio: {
    token: string;
    baseUrl: string;
    /** E-mail de contato tecnico que o Melhor Envio exige no User-Agent */
    contactEmail: string;
    /** Compra e gera a etiqueta sozinho quando o pagamento e aprovado (debita a carteira do Melhor Envio) */
    autoLabel: boolean;
    /** Intervalo da consulta de rastreio (minutos); 0 desliga */
    trackingSyncMinutes: number;
  };
  security: {
    /** Chave AES-256 (base64, 32 bytes) para cifrar CPF e documentos em repouso */
    dataEncryptionKey: string;
    /** Nome do cookie httpOnly da sessao */
    sessionCookie: string;
    /** Cookie httpOnly da sessao do backoffice (separado do de cliente) */
    adminSessionCookie: string;
    cookieSecure: boolean;
    swaggerEnabled: boolean;
    /** Login de admin exige o codigo de 6 digitos enviado por e-mail */
    adminLoginCodeRequired: boolean;
    /** Tentativas de login antes do bloqueio temporario */
    maxFailedLogins: number;
    lockMinutes: number;
    /** Dias que a trilha de auditoria fica guardada (padrao 5 anos: prazo do CDC e fiscal) */
    auditRetentionDays: number;
  };
  mail: {
    driver: "log" | "smtp";
    from: string;
    sacInbox: string;
    smtp: { host: string; port: number; secure: boolean; user: string; pass: string };
    /**
     * Chave da API do Resend. Com ela o envio vai por HTTPS (porta 443) em vez de SMTP: o Railway
     * bloqueia as portas de SMTP de saida (25/465/587) fora do plano Pro. Sem RESEND_API_KEY, vale
     * a senha do SMTP quando o host e o do Resend (a senha do SMTP do Resend e a propria chave).
     */
    resendApiKey: string;
  };
  invoice: {
    /** mock: gera numero interno; trocar por um emissor de NF-e real (ver docs) */
    provider: "mock";
  };
}

export default (): AppConfig => ({
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: parseInt(process.env.PORT ?? "3333", 10),
  apiPrefix: process.env.API_PREFIX ?? "api",
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
  frontendUrl: process.env.FRONTEND_URL ?? "http://localhost:5173",
  jwt: {
    secret: process.env.JWT_SECRET ?? "domingo-dev-secret",
    expiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  },
  payment: {
    driver: (process.env.PAYMENT_DRIVER as "mock" | "mercadopago") ?? "mock",
    // Sandbox: credenciais de teste (MP_*_TEST); senao, as de producao
    accessToken:
      (process.env.MP_USE_SANDBOX !== "false" ? process.env.MP_ACCESS_TOKEN_TEST : process.env.MP_ACCESS_TOKEN) ?? "",
    publicKey: (process.env.MP_USE_SANDBOX !== "false" ? process.env.MP_PUBLIC_KEY_TEST : process.env.MP_PUBLIC_KEY) ?? "",
    useSandbox: process.env.MP_USE_SANDBOX !== "false",
    notificationUrl: process.env.MP_NOTIFICATION_URL ?? "",
    webhookSecret:
      (process.env.MP_USE_SANDBOX !== "false" ? process.env.MP_WEBHOOK_SECRET_TEST : process.env.MP_WEBHOOK_SECRET) ?? "",
  },
  sender: {
    name: process.env.SENDER_NAME ?? "Roupa de Domingo",
    document: process.env.SENDER_DOCUMENT ?? "",
    phone: process.env.SENDER_PHONE ?? "",
    email: process.env.SENDER_EMAIL ?? "sac@roupadedomingo.com.br",
    street: process.env.SENDER_STREET ?? "",
    number: process.env.SENDER_NUMBER ?? "",
    complement: process.env.SENDER_COMPLEMENT ?? "",
    district: process.env.SENDER_DISTRICT ?? "",
    city: process.env.SENDER_CITY ?? "",
    state: process.env.SENDER_STATE ?? "",
    zipCode: (process.env.SENDER_ZIP_CODE ?? "").replace(/\D/g, ""),
  },
  melhorEnvio: {
    // Sandbox: token da conta de testes (MELHOR_ENVIO_TOKEN_SANDBOX); senao, o da conta real
    token:
      (process.env.MELHOR_ENVIO_SANDBOX === "true"
        ? process.env.MELHOR_ENVIO_TOKEN_SANDBOX
        : process.env.MELHOR_ENVIO_TOKEN) ?? "",
    baseUrl:
      process.env.MELHOR_ENVIO_SANDBOX === "true" ? "https://sandbox.melhorenvio.com.br" : "https://melhorenvio.com.br",
    contactEmail: process.env.MELHOR_ENVIO_CONTACT_EMAIL ?? process.env.SENDER_EMAIL ?? "sac@roupadedomingo.com.br",
    autoLabel: process.env.MELHOR_ENVIO_AUTO_LABEL !== "false",
    trackingSyncMinutes: parseInt(process.env.MELHOR_ENVIO_TRACKING_SYNC_MINUTES ?? "60", 10),
  },
  business: {
    freeShippingThresholdCents: parseInt(
      process.env.FREE_SHIPPING_THRESHOLD_CENTS ?? "50000",
      10,
    ),
  },
  security: {
    dataEncryptionKey: process.env.DATA_ENCRYPTION_KEY ?? "",
    sessionCookie: process.env.SESSION_COOKIE_NAME ?? "rd_session",
    adminSessionCookie: process.env.ADMIN_SESSION_COOKIE_NAME ?? "rd_admin_session",
    cookieSecure:
      process.env.COOKIE_SECURE !== undefined
        ? process.env.COOKIE_SECURE === "true"
        : process.env.NODE_ENV === "production",
    swaggerEnabled:
      process.env.SWAGGER_ENABLED !== undefined
        ? process.env.SWAGGER_ENABLED === "true"
        : process.env.NODE_ENV !== "production",
    adminLoginCodeRequired: (process.env.ADMIN_LOGIN_CODE_REQUIRED ?? process.env.ADMIN_2FA_REQUIRED) !== "false",
    maxFailedLogins: parseInt(process.env.MAX_FAILED_LOGINS ?? "5", 10),
    lockMinutes: parseInt(process.env.LOGIN_LOCK_MINUTES ?? "15", 10),
    auditRetentionDays: parseInt(process.env.AUDIT_RETENTION_DAYS ?? "1825", 10),
  },
  mail: {
    driver: (process.env.MAIL_DRIVER as "log" | "smtp") ?? "log",
    from: process.env.MAIL_FROM ?? "Roupa de Domingo <nao-responda@roupadedomingo.com.br>",
    sacInbox: process.env.MAIL_SAC_INBOX ?? "sac@roupadedomingo.com.br",
    smtp: {
      host: process.env.SMTP_HOST ?? "",
      port: parseInt(process.env.SMTP_PORT ?? "587", 10),
      secure: process.env.SMTP_SECURE === "true",
      user: process.env.SMTP_USER ?? "",
      pass: process.env.SMTP_PASS ?? "",
    },
    resendApiKey:
      process.env.RESEND_API_KEY ?? (process.env.SMTP_HOST === "smtp.resend.com" ? (process.env.SMTP_PASS ?? "") : ""),
  },
  invoice: {
    provider: "mock",
  },
});
