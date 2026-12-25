# API v1 (resumo)

Todas as rotas abaixo exigem `Authorization: Bearer <token>` de uma sessão com tenant escolhido.
Papéis: `admin`, `manager`, `coordinator`, `technician` (equipe). Valores financeiros só para admin/gestor.

| Método | Rota | Quem | O que faz |
| --- | --- | --- | --- |
| GET | /v1/clients?q= | equipe | Lista clientes (nome, domínio, CNPJ) |
| POST | /v1/clients | admin, gestor, coordenador | Cria cliente |
| GET | /v1/clients/:id | equipe | Cliente com contatos e contratos |
| PATCH | /v1/clients/:id | admin, gestor, coordenador | Atualiza cliente |
| POST | /v1/clients/:id/contacts | equipe | Cria contato |
| GET | /v1/contracts?clientId= | equipe | Lista contratos |
| POST / PATCH | /v1/contracts[/:id] | admin, gestor | Cria ou altera contrato |
| GET | /v1/contracts/:id/usage | equipe | Consumo do período (alerta 80%/100%); receita, custo e margem só para gestão |
| GET / POST | /v1/sla-policies | equipe / admin, gestor | Políticas de SLA com metas por prioridade e calendário opcional |
| POST | /v1/sla-policies/standard | admin, gestor | Cria a política padrão (seg–sex 08–18, America/Sao_Paulo) se não houver padrão; `{ locale }` define o nome. Toda organização nova já nasce com ela |
| GET | /v1/tickets?status=active&assignee=me&q=&before= | equipe | Fila com filtros, busca (ADR-034) por número, assunto, descrição, empresa ou pessoa, paginação por `before` |
| POST | /v1/tickets | equipe | Abre chamado; SLA vem do contrato ou da política padrão, em horas úteis |
| GET | /v1/tickets/:id | equipe | Chamado com mensagens e horas |
| PATCH | /v1/tickets/:id | equipe | Altera status, prioridade, responsável etc. Exige `version` (trava otimista). Pausa o SLA em `pending_*`/`on_hold` |
| POST | /v1/tickets/:id/messages | equipe | Mensagem pública ou interna; a primeira pública marca a primeira resposta. `attachmentIds` liga anexos já enviados; `timeEntry` ({minutes, billable, workDate}) aponta as horas no mesmo envio, com o texto como descrição (tudo ou nada); o apontamento fica ligado à mensagem (`messageId`) |
| POST | /v1/tickets/:id/attachments?name= | equipe | Envia um anexo (corpo `application/octet-stream`, até 15 MB, tipo em `x-file-type`) |
| GET | /v1/tickets/:id/attachments/:attachmentId | equipe | Baixa o anexo (sempre como download) |
| GET | /v1/tickets/:id/attachments/:attachmentId/preview | equipe | A imagem para miniatura e visualização (PNG, JPEG, GIF ou WebP conferido pelos bytes). 415 `not_an_image` para o resto, SVG incluso |
| GET | /v1/portal/tickets?q= | solicitante | Os chamados da própria pessoa, com `unread`, `lastMessage` e, na busca, `match` (trecho que casou). `q` vê número, assunto, descrição e mensagens públicas |
| GET | /v1/portal/ticket-options | solicitante | Tipos e categorias em uso para abrir chamado; `POST /v1/portal/tickets` aceita `typeId` e `categoryId` dessa lista |
| POST | /v1/portal/tickets/:id/messages | solicitante | `{ body?, attachmentIds? }`: texto, anexos ou os dois |
| POST | /v1/portal/tickets/:id/attachments?name= | solicitante | Como o da equipe, só em chamado da própria pessoa. 409 `ticket_closed`; 429 `daily_limit` acima de 200 MB por pessoa em 24 h |
| GET | /v1/portal/tickets/:id/attachments/:attachmentId · /preview | solicitante | Baixa / mostra. Só anexo de mensagem pública: o de nota interna responde 404 |
| GET | /v1/portal/knowledge?q= · /:id | solicitante | Artigos publicados, liberados para clientes e válidos para a empresa da pessoa |
| POST | /v1/tickets/:id/time-entries | equipe | Aponta horas no chamado (debita o contrato) |
| GET | /v1/tickets/:id/history | equipe | Trilha de auditoria do chamado (até 200 eventos, mais recente primeiro, com nome de quem fez) |
| PATCH | /v1/tickets/:id/time-entries/:entryId | quem apontou ou gestor | Corrige tempo, data, descrição ou faturável (custo e valor/hora gravados não mudam) |
| DELETE | /v1/tickets/:id/time-entries/:entryId | quem apontou ou gestor | Exclui o apontamento; período de contrato fechado recusa com 409 `period_closed` |

Erros seguem `{ code }`: `validation_failed`, `not_found`, `version_conflict`, `duplicate`,
`invalid_reference`, `forbidden_role`, `tenant_not_selected`.

## IA (ADR-010)

| Método | Rota | Quem | O quê |
|---|---|---|---|
| GET | /v1/ai/status | equipe | IA ligada?, provedor e modelo |
| GET | /v1/tickets/:id/ai | equipe | Últimas execuções e sugestões do chamado, `job` (triagem automática: `queued`, `running`, `done`, `skipped`, `failed`) e `autoCategory` |
| GET | /v1/tickets?ai=pending | equipe | Chamados com sugestão esperando decisão. Toda linha da lista traz `categoryName` e `suggestion` |
| PATCH | /v1/tenant | admin | `aiTriageMode`: `auto_category` (padrão), `suggest` ou `off` (ADR-012) |
| PATCH | /v1/tenant | admin | `aiPortalDailyRuns`: perguntas à IA por cliente do portal em 24 h; `null` (padrão) = sem limite |
| POST | /v1/tickets/:id/ai/triage | equipe | Roda a triagem; cria execução + sugestão pendente. 503 `ai_disabled`, 429 `ai_quota` |
| POST | /v1/tickets/:id/kb-draft | equipe | A IA rascunha um artigo a partir do chamado resolvido; devolve o `id` do rascunho. 409 `ticket_not_resolved`, 502 `ai_failed`, 503 `ai_disabled`, 429 `ai_quota` |
| GET, POST | /v1/kb/articles | equipe | Lista (`status`, `q`; `index` = `indexed`, `queued`, `retrying` ou null) e cria rascunho `{ title, symptom?, cause?, solution?, steps?, notes?, locale?, visibility?, categoryId? }` |
| GET, PATCH | /v1/kb/articles/:id | equipe | Lê e altera (`body` é montado dos campos, só leitura; 400 `content_required` se todos ficarem vazios). Publicar, arquivar ou mexer em artigo publicado: admin, gestor, coordenador (403 `publisher_required`) |
| GET | /v1/kb/search | equipe | Testa a busca da IA: `q`, `audience` = `team` ou `client`. Devolve `{ semantic, items: [{ id, title, visibility, similarity, passage }] }` |
| POST | /v1/ai/approvals/:id/approve | equipe | Aplica a sugestão no chamado (mesma transação, auditado) |
| POST | /v1/ai/approvals/:id/reject | equipe | Descarta a sugestão. `{ reason? }` |

### Assistente em linguagem natural (ADR-011)

| Método | Rota | Quem | O quê |
|---|---|---|---|
| POST | /v1/ai/assistant/messages | equipe | `{ message, conversationId?, locale?, page? }`. Responde em `text/event-stream`: `start`, `tool`, `text`, `done` (mensagem gravada, com `refs` e `proposals`) ou `error`. Fechar a conexão interrompe a IA. Antes do fluxo: 403 `module_disabled`, 404, 429 `ai_quota`, 503 `ai_disabled` |
| GET | /v1/ai/assistant/conversations | equipe | Últimas 50 conversas da própria pessoa |
| GET | /v1/ai/assistant/conversations/:id | dona | Mensagens com fontes e propostas |
| DELETE | /v1/ai/assistant/conversations/:id | dona | Apaga a conversa e cancela propostas pendentes |
| * | /v1/portal/assistant/... | solicitante | Mesmas rotas acima (`messages`, `conversations`), mais `GET status` e `POST proposals/:id/approve` ou `/reject`. Só alcança os chamados da própria pessoa. 429 `ai_person_quota`: teto diário por cliente |

**Central da IA** (só admin e gestor; `days` = 7, 30 ou 90, padrão 30). Os números cobrem o modo atual do servidor: demonstração e IA real não se somam. Texto e conteúdo das conversas nunca aparecem.

| Método | Rota | Quem | O que faz |
|---|---|---|---|
| GET | /v1/ai/center | gestão | Estado da IA, uso contra o limite diário, totais, decisões, série por dia, falhas e modelos |
| GET | /v1/ai/center/skills | gestão | Habilidades com autonomia, uso, última vez e aprovação |
| GET | /v1/ai/center/runs | gestão | Execuções, 30 por página. `skill`, `status` (`succeeded`, `failed`, `refused`, `pending`) e `before` (id de `next`) |

Propostas do assistente usam `/v1/ai/approvals/:id/approve` e `/reject`, só pela dona da conversa. 409 `proposal_stale`: o chamado mudou depois da proposta.

## Insights

| Método | Rota | Quem | O quê |
|---|---|---|---|
| GET | /v1/insights/cockpit | equipe | Indicadores da tela inicial: chamados ativos/sem responsável, abertos e resolvidos hoje e no mês, SLA estourado e a vencer em 4 h, por prioridade, clientes, horas (hoje, mês, faturáveis), sugestões de IA pendentes, série de 14 dias, top clientes e fila urgente. "Hoje" no fuso da organização |

## Equipe e administração (migração 0004)

| Método | Rota | Quem | O quê |
|---|---|---|---|
| GET / PATCH | /v1/tenant | equipe / admin | Dados da organização (nome, idioma padrão, fuso, moeda) |
| GET | /v1/people | equipe | Pessoas ativas do tenant (para atribuir chamados) |
| GET | /v1/team/members | admin, gerente | Membros com papel, status e MFA |
| PATCH | /v1/team/members/:identityId | admin, gerente | `{ role?, active? }`. Só admin mexe em admin. 409 `last_admin`. Desativar revoga as sessões da pessoa no tenant |
| GET / POST | /v1/team/invitations | admin, gerente | Convites abertos / novo convite `{ email, role }`. O token volta **uma vez** (7 dias). 409 `already_member` |
| DELETE | /v1/team/invitations/:id | admin, gerente | Revoga convite |
| GET / POST / PUT | /v1/teams[/:id] | equipe / gestão | Times com `memberIds` e `leadIds` |
| GET / POST / PUT | /v1/categories[/:id] | equipe / gestão | Árvore Categoria › Serviço › Item › Subitem › Detalhe (`parentId`, time e prioridade padrão). 400 `too_many_levels` acima de cinco níveis, `category_cycle` se o pai estiver abaixo dela (ADR-033) |
| GET / POST / PUT | /v1/ticket-types[/:id] | equipe / gestão | Tipos de chamado: `{ name, description?, baseType, portal, active }`. No chamado, `typeId` define o `type` do sistema |
| GET | /v1/auth/invitations/:token | público | Prévia do convite. 404 `invitation_not_found`, 410 `invitation_expired` |
| POST | /v1/auth/invitations/:token/accept | público | Conta nova: `{ name, password ≥12 }`; conta existente: `{ password }`. Devolve sessão já no tenant |
| PATCH | /v1/auth/me | logado | `{ name?, locale?, timezone? }` |
| POST | /v1/auth/password | logado | `{ currentPassword, newPassword }`. 204; encerra as outras sessões |

Limite estrito (10/min por IP, `AUTH_RATE_LIMIT_PER_MIN`) em signup, login, troca de senha e convites.

## MFA TOTP (migração 0005)

| Método | Rota | Quem | O quê |
|---|---|---|---|
| POST | /v1/auth/login | público | Com MFA ligado devolve `{ status: "mfa_required", token }`: sessão pendente (10 min) que só serve para `mfa/verify` e `logout` (demais rotas: 401 `mfa_required`) |
| POST | /v1/auth/mfa/verify | sessão pendente | `{ code }` (6 dígitos ou código de recuperação). Promove a sessão e segue como o login (`ok` ou `select_tenant`). 401 `invalid_code` |
| POST | /v1/auth/mfa/setup | logado | `{ password }` → `{ secret, otpauthUrl }` (pendente até confirmar). 503 `mfa_unavailable` sem `APP_ENCRYPTION_KEY` |
| POST | /v1/auth/mfa/enable | logado | `{ code }` → `{ recoveryCodes }` (10, uso único, mostrados uma vez) |
| POST | /v1/auth/mfa/disable | logado | `{ password, code }`. 204 |

Segredo cifrado com AES-256-GCM (`APP_ENCRYPTION_KEY`, 32 bytes hex); códigos de recuperação só como hash.
O mesmo passo de 30 s não é aceito duas vezes. Aceitar convite com conta que tem MFA exige `code`.

## Sessão do navegador

Login, cadastro, aceite de convite e `mfa/verify` gravam o cookie `axion_session` (httpOnly, SameSite=Lax,
Secure quando `PUBLIC_URL` é https ou `COOKIE_SECURE=true`). Com cookie, toda escrita exige o cabeçalho
`x-axion-csrf: 1` (senão 403 `csrf`). Integrações usam `Authorization: Bearer <token>` e não precisam dele.

## Console da plataforma (migração 0006)

Só para operadores (`platform_admins`, mantida pelo migrate a partir de `PLATFORM_ADMIN_EMAILS`). As leituras entre
tenants passam por funções `SECURITY DEFINER` que conferem o operador; o papel `axion_app` segue sem BYPASSRLS.

| Método | Rota | O quê |
|---|---|---|
| GET | /v1/platform/tenants | Todas as organizações com status, usuários, chamados abertos e de 30 dias, IA 30 dias, última atividade |
| POST | /v1/platform/tenants | `{ name, adminEmail, locale }`: cria com SLA padrão e devolve `inviteToken` (uma vez) |
| GET | /v1/platform/tenants/:id/admins | Administradores ativos e se têm MFA |
| POST | /v1/platform/tenants/:id/suspend · /reactivate | Suspensa: ninguém entra e as sessões abertas caem (403 `tenant_suspended`) |

`GET /v1/auth/me` devolve `platformAdmin: boolean`.

### Conta master e solicitações (migração 0007)

- Conta master: operador sem organização. Login devolve `{ status: "platform" }` e a sessão só serve para `/v1/platform/*`.
  Criada pelo migrate com `PLATFORM_ADMIN_EMAILS` + `PLATFORM_ADMIN_INITIAL_PASSWORD` (só se o e-mail não existir).
- `SIGNUP_MODE=approval` (padrão): `POST /v1/auth/signup` devolve 202 `{ status: "pending" }`, cria a conta e o pedido.
  Login antes da decisão: 403 `tenant_pending` (ou `tenant_rejected`). `open` cria na hora; `closed` devolve 403 `signup_closed`.

| Método | Rota | O quê |
|---|---|---|
| GET | /v1/platform/requests?status=pending | Pedidos (até 500) com quem pediu |
| POST | /v1/platform/requests/:id/approve | Cria a organização (SLA padrão) com quem pediu como admin; o pedido só fecha se ainda estava pendente |
| POST | /v1/platform/requests/:id/reject | Recusa |

Console exige do operador: senha inicial já trocada (403 `password_change_required`, coluna `must_change_password`,
migração 0008) e MFA ligado (403 `mfa_setup_required`; `PLATFORM_REQUIRE_MFA=false` só em teste).

## Ops / Observabilidade (migração 0015)

| Método | Rota | Quem | O quê |
|---|---|---|---|
| GET | /v1/ops/sefaz?ufs=SP,SC | equipe | Disponibilidade da NF-e por autorizador: estado atual por serviço, disponibilidade da Autorização (24 h / 7 dias), linha do tempo de 24 h em janelas de 30 min, ocorrências de 7 dias. `?ufs=` vazio = todos; sem o parâmetro usa as UFs da página de status |
| GET / PUT | /v1/ops/status-page | equipe / admin, gestor | Página pública da organização `{ slug, enabled, title, ufs }`. 409 `duplicate` se o endereço já é de outra organização. Auditado (`ops.status_page_saved`) |
| GET | /v1/public/status/:slug | público | Mesmo painel, filtrado pelas UFs da página. Só páginas ligadas de organizações ativas; sem mensagem de erro da coleta. 60 req/min por IP |

## AXION Flow (migração 0022, ADR-014)

Exige o módulo `flow` da organização (403 `module_disabled`). Leitura e tarefas: equipe. Desenhar, publicar, cancelar e
retomar: admin e gestor.

| Método | Rota | O quê |
|---|---|---|
| GET | /v1/flows/templates?locale=&kind= | Modelos prontos com o XML no idioma pedido |
| GET / POST | /v1/flows | Lista com contagem de execuções e, para a gestão, `linkKey` do link público ligado; `?kind=process\|automation` filtra / cria de `template`, de `xml` (com `kind`) ou de `formId` (processo que começa por um formulário publicado) |
| GET / PATCH / DELETE | /v1/flows/:id | Detalhe com versões e problemas / salva rascunho (`rev` obrigatório, 409 `version_conflict`) / arquiva |
| POST | /v1/flows/validate | `{ xml, kind }` → `{ issues: [{ code, nodeId, detail }] }` |
| POST | /v1/flows/:id/publish | `{ rev }`. Congela a versão e liga. 422 `flow_invalid` com `issues` |
| POST | /v1/flows/:id/pause · /resume · /versions/:n/restore | Pausar não interrompe o que já está rodando. Restaurar copia a versão para o rascunho |
| POST | /v1/flows/:id/run | `{ ticketId }`. Gatilho manual: equipe; os outros: gestão. 409 `already_running`, 409 `form_only` em processo |
| GET | /v1/flows/:id/start | Formulário de início do processo publicado: `{ name, description, form, currency }` |
| GET | /v1/flows/:id/contract | O que outro processo precisa para iniciar este: `{ start, fields, ends }`. Gestão |
| POST | /v1/flows/:id/start | `{ data }` → `{ instanceId, number, title }`. 422 `form_invalid`, 409 `flow_not_active` |
| GET | /v1/flows/instances?kind=&flowId=&ticketId=&status=&q=&late=true&before= | Execuções e casos (`number`, `title`), mais recentes primeiro. `waitingOn` traz etapa, `owner` ou `role`, `since` e `dueAt`; `q` busca número, título ou quem iniciou |
| GET | /v1/flows/insights?days=30 | Resumo por processo: abertos, atrasados, concluídos, tempo médio (segundos) e a etapa que mais segura. Gestão e coordenação |
| GET | /v1/flows/:id/insights?days=30 | Um processo: `steps` com média, p90, espera atual e parte do tempo; `owners` com quem está cada tarefa; o desenho em `xml` |
| GET | /v1/flows/instances/:id | XML da versão, histórico de etapas, o que está em espera e os dados do caso (`data`, `totals`, `fields`). `trail` traz as setas percorridas (`done`), as que levam à etapa em espera (`now`), as etapas visitadas (`nodes`) e as que esperam (`at`). `parent` e `children` são os casos ligados que a pessoa pode ver |
| POST | /v1/flows/instances/:id/cancel · /retry | Cancelar expira a proposta da IA pendente. Retomar repete a etapa que falhou |
| GET | /v1/flows/tasks?scope=mine\|all\|done&ticketId= | Tarefas abertas, por prazo. `done`: as que eu concluí, com `answer` e `finishedAt` |
| GET | /v1/flows/tasks/:id | A tarefa com `form`, o desenho (`xml`, `trail`), os dados já preenchidos e `notes` (recados de quem decidiu ou repassou) |
| POST | /v1/flows/tasks/:id/complete | `{ outcome, comment, data }`. 422 `form_invalid`, 403 `not_your_task`, 400 `invalid_outcome`, 409 `already_done`, 422 `comment_required`, 403 `own_request` |
| POST | /v1/flows/tasks/:id/reassign | `{ to, comment? }`; `to`: `me`, `starter`, papel, `team:<id>` ou id da pessoa. 400 `invalid_assignee`, 403 `not_your_task` |
| POST | /v1/flows/files?name= | Corpo binário de até 15 MB, tipo em `x-file-type` → `{ id, name, size }` para usar em campo `file` |
| GET | /v1/flows/files/:id | Baixa o arquivo; só quem vê o caso ou quem enviou |
| GET / POST | /v1/forms | Biblioteca (`?archived=true` para a gestão) / cria de `template` (`blank`, `supplier`, `equipment`, `expense`). Modelos em `/v1/forms/templates?locale=` |
| GET / PATCH / DELETE | /v1/forms/:id | Campos publicados em `spec`; gestão recebe também `draft`, `issues`, `versions`, `usedBy` / salva rascunho (`rev`) / arquiva, 409 `form_in_use` |
| POST | /v1/forms/:id/publish · /restore | `{ rev, locale }`. 422 `form_not_ready` com `issues`, 409 `duplicate_record` se o campo único já tiver repetidos / volta como rascunho |
| GET / POST | /v1/forms/:id/records | `?q=&status=&sort=number\|title\|updated&page=` / `{ data }` → `{ pending: false, recordId }` ou, com aprovação, `{ pending: true, instanceId }`. 409 `duplicate_record` com `record` |
| GET | /v1/forms/:id/records.csv?q=&status=&locale= | Exporta até 10 mil registros. Gestão e coordenação |
| GET | /v1/forms/:id/options?q= | Até 50 registros `{ id, number, name }` para o campo `record` |
| GET / PATCH | /v1/forms/records/:id | Registro com histórico / `{ rev, data }` altera ou, com aprovação, propõe. 409 `change_pending`, `nothing_changed`, `version_conflict` |
| POST | /v1/forms/records/:id/archive · /restore | Gestão e coordenação |
| GET / POST | /v1/notifications · /v1/notifications/read | Avisos da própria pessoa / marca como lidos (`ids`, ou todos) |
| GET / POST / PATCH / DELETE | /v1/webhook-endpoints | Destinos de saída. `events` escolhe o que recebem. O segredo aparece só ao criar ou com `rotateSecret` |
| GET | /v1/webhook-endpoints/:id/deliveries?before=&limit= | Envios de eventos, mais recentes primeiro |
| POST | /v1/webhook-endpoints/:id/ping · /deliveries/:deliveryId/retry | Envia um teste / reenvia o que falhou (409 `not_failed`) |
| GET / POST / DELETE | /v1/flows/:id/hook | Endereço de entrada: `{ hook }` / cria ou troca, devolve `path` uma vez / remove |

Proposta de IA de um fluxo é decidida em `POST /v1/ai/approvals/:id/approve` (`reply` opcional com o texto revisado) ou `/reject`.

### Formulários de processo (migração 0024, ADR-022)

`data` é um objeto por chave de campo. Tipos: `text`, `textarea`, `number`, `money`, `date` (`AAAA-MM-DD`), `select`,
`multiselect` (lista), `boolean`, `person` e `client` (id), `table` (lista de linhas) e `info` (só texto na tela).
O erro 422 traz `errors: [{ field, code, detail }]`, com `field` como `itens.0.valor` e `code` entre `required`, `invalid`,
`min`, `max`, `too_long` e `unknown`. Condições e textos leem `data.<campo>`, `totals.<tabela>.<coluna>`, `case.number`,
`case.title` e `starter.name`.

### Webhook de saída
`POST` JSON com `X-Axion-Delivery` (igual nas novas tentativas) e `X-Axion-Signature: t=<epoch>,v1=<hex>`, onde `v1` é o
HMAC-SHA256 de `<epoch>.<corpo>` com o segredo do destino. Responda 2xx em até 10 s. 408, 429 e 5xx são tentados de novo.
A resposta JSON fica em `steps.<nó>.data` para as condições do fluxo.

Eventos que um destino pode assinar: `ticket.created`, `ticket.status_changed`, `ticket.updated`, `ticket.message_added` e
`sla.breached`. Corpo: `{ id, type, occurredAt, data, ticket }`.

### Webhook de entrada
`POST /v1/hooks/<token>`, público, com um objeto JSON de até 64 KB. Os campos ficam em `event.body` no fluxo. Resposta:
`{ started, instanceId?, reason? }`, com `reason` = `condition`, `already_running` ou `duplicate` (mesma `Idempotency-Key`).
Erros: 404 `unknown_hook`, 409 `flow_not_active`, 413 `body_too_large`, 422 `ticket_not_found` ou `flow_error`.

### Subprocessos (migração 0028, ADR-027)

Etapa `bpmn:callActivity` com `axion:config`:

```json
{ "flowId": "<processo>", "map": { "item": "projeto" }, "form": [{ "key": "pedido", "label": "Nº do pedido", "type": "text" }] }
```

`map` liga cada campo do início do outro processo a um campo deste; `form` são os campos dele que voltam. O resultado fica em
`steps.<etapa>.outcome` (id do fim alcançado). Problemas ao publicar: `self_call`, `process_only`, `call_field_required`,
`call_field_type`, `call_return_missing`, `unknown_reference`. Arquivar um processo chamado por outro: 409 `flow_in_use` com
`usedBy`. Falhas da etapa: `subprocess_cancelled`, `subprocess_unavailable`, `subprocess_data`, `chain_limit`.

### Pedidos de fora: portal e link público (migração 0027, ADR-026)
Gestão, com o processo publicado:

| Método | Rota | Uso |
|---|---|---|
| GET / PUT | /v1/flows/:id/access | `{ portal, link, showSteps, showMap, showPeople, showAnswers, message }`; mapa, pessoas ou respostas ligam `showSteps` junto. A resposta traz `linkKey`, `active`, `issues` e `shared` (etapas que o cliente pode ler). 422 `flow_invalid` se um campo mostrar dado interno |
| POST | /v1/flows/:id/access/rotate | Troca o endereço público; o antigo para na hora. 409 `link_off` |
| POST | /v1/flows/instances/:id/tracking | Novo endereço de acompanhamento de um pedido feito pelo link → `{ token }`, mostrado uma vez. Também a coordenação |

Portal (papel `requester`, com sessão):

| Método | Rota | Uso |
|---|---|---|
| GET | /v1/portal/processes · /:id | Processos abertos ao portal / formulário de um |
| POST | /v1/portal/processes/:id/start | `{ data }` → `{ id, number }` |
| GET | /v1/portal/cases · /:id | Os pedidos da própria pessoa / andamento |
| POST | /v1/portal/cases/:id/tasks/:task | `{ outcome?, comment?, data? }`: responde a etapa que voltou |
| POST / GET | /v1/portal/files?name= · /v1/portal/cases/:id/files/:file | Envia (15 MB) / baixa |

Público, sem sessão. O endereço é a credencial:

| Método | Rota | Uso |
|---|---|---|
| GET / POST | /v1/public/requests/:key | Formulário / `{ name, email, company?, data }` → `{ token, number }` |
| POST | /v1/public/requests/:key/files?name= | Arquivo de até 10 MB |
| GET | /v1/public/track/:token | Andamento |
| POST | /v1/public/track/:token/tasks/:task | Responde a etapa que voltou |
| POST / GET | /v1/public/track/:token/files · /files/:file | Envia / baixa |

Andamento (portal e público, migração 0029, ADR-028): `map` (`{ xml, trail }` ou `null`), `current` (`[{ name, since, who?, role? }]`) e
`events`. Em etapa da equipe, o evento traz `by`, `answer`, `body` (comentário) e `fields`/`data` só com a opção correspondente ligada;
os três últimos campos, só se a etapa tem `shared: true` na configuração. O XML sai sem configuração, condição nem anotação.

Limites: `PUBLIC_RATE_LIMIT_PER_MIN` por IP, 300 pedidos por dia por processo e 1 GB por dia de arquivos anônimos por
organização (429 `daily_limit`). Erros: 404 `unknown_link`, 409 `flow_not_active`, 409 `already_done`, 422 `form_invalid`.

## Tokens de API (migração 0023, ADR-021)

| Método | Rota | Quem | O quê |
|---|---|---|---|
| GET / POST | /v1/api-tokens | admin | Lista / cria com `{ name, scopes, expiresInDays }` (1 a 730, ou null). O `token` só vem na criação |
| DELETE | /v1/api-tokens/:id | admin | Revoga na hora |
| GET | /v1/openapi.json | público | Rotas que aceitam token, com esquemas |

Use `Authorization: Bearer axn_...`. Escopos: `tickets:read`, `tickets:write`, `clients:read`, `flows:read`, `flows:run`.
Erros: 401 `invalid_token`, 403 `token_not_allowed` (rota fechada para tokens) ou `missing_scope`.
