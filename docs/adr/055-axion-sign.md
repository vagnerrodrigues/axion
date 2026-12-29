# ADR-055 — AXION Sign (assinatura eletrônica)

**Decisão:** módulo nativo de assinatura eletrônica, com o Autentique como referência de paridade.

- Envio de PDF, até 20 signatários (assinar, aprovar, testemunha), em ordem ou em paralelo, prazo, recusa,
  lembrete/link novo, cancelamento, vínculo opcional a empresa e chamado.
- Assinatura sem conta, por link pessoal (segredo no fragmento; no banco só o hash). Código por e-mail opcional.
- Evidências em `sign_events`: só INSERT, encadeadas por SHA-256. Ao concluir, o PDF recebe carimbo por página
  e um registro de assinaturas; o arquivo final tem o hash guardado e é conferido em `/verify` pelo código.
- Visibilidade: gestor vê todos os documentos; o resto da equipe, só os que criou.

**Validade:** assinatura eletrônica (MP 2.200-2/2001, art. 10, § 2º; Lei 14.063/2020). Não há assinatura
ICP-Brasil/PAdES; quando houver exigência de certificado, ela entra como próxima etapa.

**Fora desta entrega:** posicionar campos na página, modelos com variáveis, DOCX, WhatsApp/SMS, selfie/biometria,
certificado ICP-Brasil, envio em lote, lembrete automático, API/webhooks, passo de assinatura no Flow.
A IP da evidência depende do proxy repassar `X-Forwarded-For` (`trust proxy 1`).
