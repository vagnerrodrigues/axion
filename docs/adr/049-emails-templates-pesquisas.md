# ADR-049 — E-mails da plataforma, templates editáveis e CSAT/NPS

## Decisão (2026-12-27)
**E-mail.** Tudo passa pela fila `email_outbox` (ADR-037), na mesma transação de quem originou. A fila aceita
destinatário sem vínculo (convite, contato sem portal). Eventos: convite, redefinição de senha (inclusive
"esqueci a senha"), chamado novo para a equipe, citação, abertura/resposta/status para o cliente, CSAT e NPS.
Quem recebe é conferido de novo na hora do envio. O segredo de um link fica cifrado na fila e é apagado depois.

**Templates.** Texto padrão no código (`mail.templates.ts`, pt-BR/en/es); a organização sobrescreve assunto e corpo em
`notification_templates` (sem linha = padrão). Variáveis `{{nome}}` validadas ao salvar; o HTML é montado pela
plataforma, sempre escapado. A redefinição de senha só usa texto personalizado quando a pessoa tem uma organização.

**Regras** (`notification_settings`): eventos desligáveis, CSAT ao fechar (ou ao resolver), validade do link,
NPS periódico (desligado por padrão) e intervalo mínimo entre e-mails de pesquisa.

**Pesquisas** (`surveys`): CSAT de 1 a 5, uma por chamado; NPS de 0 a 10 por contato e período. Resposta única, por
link público (segredo no fragmento da URL; abrir o link não responde) ou no portal. A nota de CSAT também vai para
`tickets.csat_score`, que o painel já lia. Indicadores: CSAT = notas 4 e 5; NPS = % de 9-10 menos % de 0-6.

## Consultas
`GET /v1/surveys` e `GET /v1/surveys/summary` (período, cliente, técnico, chamado). Técnico vê só os próprios.
No código: `surveySummary` e `listSurveys` em `apps/api/src/surveys/surveys.ts`.

## Consequências
- Contato de cliente **sem** acesso ao portal passa a receber abertura, resposta e conclusão por e-mail assim que o
  SMTP for ligado (desligável em Configurações). Quem tem portal continua decidindo nas próprias preferências.
- Não há e-mail de entrada: responder o e-mail não cai no chamado.
- O NPS periódico roda de hora em hora no processo que tem o worker de e-mail.
