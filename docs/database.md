# Banco de dados do AXION

Postgres 16 + pgvector, um banco compartilhado entre tenants com Row-Level Security (ADR-003).
As migrações SQL em `packages/db/migrations` são a fonte da verdade; `schema.ts` (Drizzle) só
espelha colunas e tipos para consulta.

## Modelo (migração 0002)

```mermaid
erDiagram
  tenants ||--o{ memberships : tem
  identities ||--o{ memberships : participa
  tenants ||--o{ client_orgs : atende
  client_orgs ||--o{ client_contacts : tem
  client_orgs ||--o{ contracts : assina
  sla_policies ||--o{ sla_targets : "meta por prioridade"
  business_calendars ||--o{ calendar_holidays : tem
  business_calendars ||--o{ sla_policies : "conta horas em"
  contracts }o--|| sla_policies : usa
  teams ||--o{ team_members : tem
  memberships ||--o{ team_members : "é"
  service_categories ||--o{ service_categories : "sub"
  tickets }o--|| client_orgs : "de"
  tickets }o--|| client_contacts : "aberto por"
  tickets }o--|| contracts : "consome"
  tickets }o--|| teams : fila
  tickets }o--|| memberships : responsável
  tickets }o--|| service_categories : categoria
  tickets ||--o{ ticket_messages : conversa
  tickets ||--o{ ticket_attachments : anexos
  tickets ||--o{ time_entries : horas
  contracts ||--o{ time_entries : "debita"
  kb_articles ||--o{ kb_chunks : "trechos (RAG)"
  tenants ||--o{ audit_events : "particionada por mês"
```

| Área | Tabelas | Para quê |
|---|---|---|
| Clientes | `client_orgs`, `client_contacts` | Carteira do prestador; contato tem e-mail único por tenant (entrada por e-mail) e acesso opcional ao portal |
| Equipe | `teams`, `team_members` | Filas e técnicos; só membro do tenant entra |
| SLA | `business_calendars`, `calendar_holidays`, `sla_policies`, `sla_targets` | Metas em minutos úteis por prioridade; calendário com feriados |
| Contratos | `contracts` | Banco de horas, mensalidade fixa, horas avulsas, plano de suporte: base da rentabilidade |
| Catálogo | `service_categories`, `ticket_types` | Árvore Categoria › Serviço › Item com equipe e prioridade padrão; tipos de chamado da organização (ADR-033) |
| Chamados | `ticket_counters`, `tickets`, `ticket_messages`, `ticket_attachments` | Número sequencial por tenant, SLA, CSAT, triagem da IA, tags, campos customizados |
| Horas | `time_entries` | Apontamento com custo/hora e valor/hora: consumo do contrato e margem por cliente |
| Conhecimento | `kb_articles`, `kb_chunks`, `kb_index` | Base de conhecimento com busca textual e vetorial (1024 dim.) para o RAG. `kb_index` é a fila de indexação, preenchida por gatilho (ADR-013) |
| Assistente | `ai_conversations`, `ai_messages` | Conversa privada: a RLS exige tenant **e** identidade (ADR-011) |
| Fila de IA | `ai_jobs` | Um trabalho por chamado, criado na transação da abertura. Reserva só por `ai_jobs_claim` (ADR-012) |
| Flow | `flows`, `flow_versions`, `flow_events`, `flow_instances`, `flow_jobs`, `flow_steps` | Automação (ADR-014). `flow_events` é a caixa de saída preenchida por gatilho em `tickets` e `ticket_messages`; `flow_jobs` é a fila e o ponto de espera; versão e histórico são imutáveis |
| Flow, subprocessos | `flow_instances.parent_job_id` | Etapa que abriu o caso (ADR-027). FK composta para `flow_jobs`; apagar a etapa solta o vínculo e mantém o caso |
| Flow, pedidos de fora | `flow_access` | Por onde o cliente inicia o processo (ADR-026) e o que ele acompanha: `show_steps`, `show_map`, `show_people` e `show_answers`, todos desligados ao nascer (ADR-028). `flow_link_resolve` e `flow_track_resolve` são `SECURITY DEFINER`: só dizem de qual organização e processo é o endereço; o resto passa por RLS. Do acompanhamento guarda-se só o hash |
| Formulários | `forms`, `form_versions`, `form_records`, `form_record_events` | Biblioteca e cadastros (ADR-025). Versão e histórico são imutáveis; valor único por índice entre os registros ativos; `flows.form_id` liga o processo de aprovação que o formulário mantém |
| Avisos e integração | `notifications`, `webhook_endpoints` | Sino de cada pessoa; destinos de webhook com segredo cifrado |
| Auditoria | `audit_events` (+ partições) | Append-only, pessoas, agentes de IA, contatos e sistema |

## Regras de modelagem

1. **RLS em tudo que tem `tenant_id`** (ENABLE + FORCE + política). O teste `rls-guard` confere
   tabelas comuns, particionadas e cada partição.
2. **FK composta `(tenant_id, x_id)`** entre tabelas de tenant. FK comum ignora RLS: sem a composta,
   o tenant A conseguiria gravar um chamado apontando para o cliente do tenant B. O
   `desk.test.ts` prova que isso falha.
3. **Pessoa atribuída referencia `memberships(tenant_id, identity_id)`**: só membro do tenant vira
   responsável, aprovador ou dono de apontamento. Desligar alguém = `memberships.deactivated_at`.
4. **Índices começam por `tenant_id`** e espelham as telas reais (fila, meus chamados, cliente,
   contrato, job de SLA). Índices parciais para o que está em aberto.
5. **`uuid_v7()`** nas tabelas de alto volume (chamados, mensagens, horas, trechos): chave ordenada
   no tempo, inserção no fim do índice, menos page split e cache mais quente que UUID v4.
6. **Dinheiro em `numeric`**, nunca float. O driver devolve string: converta na borda.
7. **Limites do papel `axion_app`**: `statement_timeout 30s`, `lock_timeout 10s`,
   `idle_in_transaction_session_timeout 60s`. Valem com e sem PgBouncer.

## Medições (200 mil chamados num tenant, ~1 milhão de mensagens, container de desenvolvimento)

| Consulta | Plano | Tempo |
|---|---|---|
| Fila em andamento, top 50 por prioridade | `tickets_open_queue` | 0,3 ms (era 70 ms sem o índice) |
| Meus chamados abertos | `tickets_assignee_open` | 0,3 ms |
| Chamados do cliente, mais recentes | `tickets_client` | 0,15 ms |
| Conversa de um chamado | `ticket_messages_ticket` | 0,05 ms |
| Histórico de auditoria de um chamado | índice por partição | 0,2 ms |
| Job de SLA (vence na próxima hora) | `tickets_sla_resolution` | 10 ms |

Gerar a massa: `SEED_TENANT_SLUG=carga SEED_ADMIN_EMAIL=carga@demo.axion.local SEED_TICKETS=200000 pnpm db:seed`
(cerca de 80 s).

## Dados de demonstração

`pnpm db:seed` cria a organização `axion-demo`: consultoria SAP Business One fictícia com 6
clientes, contratos de tipos diferentes, 4 equipes, 2 políticas de SLA, catálogo SAP B1
(Financeiro, Fiscal, HANA, Integrações...), 300 chamados de 120 dias, conversas, horas e artigos.
Idempotente (não faz nada se a organização já existe) e determinístico. A senha sai no fim ou vem
de `SEED_PASSWORD`. No servidor:

```powershell
docker compose -f docker-compose.prod.yml --env-file .env.prod --profile seed run --rm seed
```

## Particionamento

`audit_events` é particionada por mês (`created_at`). O migrador chama `maintain_partitions()` em
todo deploy e mantém 12 meses à frente; a partição `DEFAULT` garante que nenhum evento se perde.
Retenção vira `DROP TABLE audit_events_yAAAAmMM` (instantâneo) em vez de `DELETE` em massa.

Ainda **não** particionamos `tickets`, `ticket_messages` e `time_entries`: com índices por tenant
elas aguentam dezenas de milhões de linhas num Postgres só. Gatilho para rever: tabela passando de
~50 GB ou vacuum ficando para trás.

## Caminho de escala

| Estágio | Quando | O que fazer | Pronto? |
|---|---|---|---|
| 1. Servidor único | hoje, até ~50 tenants pequenos | Postgres ajustado (`docker-compose.prod.yml`), pool por processo (`DB_POOL_MAX`), `pg_stat_statements`, backup diário | sim |
| 2. Várias APIs/workers | mais de uma réplica da API ou workers de IA/e-mail | Perfil `pool` (PgBouncer em modo transaction) + `DB_PREPARE=false` | sim, testado |
| 3. Leitura separada | relatórios/Insights pesando na operação | Réplica de leitura por streaming (container Linux no mesmo servidor ou outro) e pool de leitura na API | não |
| 4. Postgres gerenciado | clientes pagantes fora da LAN | RDS/Aurora São Paulo ou Crunchy, PITR com WAL contínuo, réplicas multi-AZ | não |
| 5. Tenants grandes | cliente que exige isolamento ou é muito maior que os outros | Mover o tenant para um banco dedicado (mesmo schema, roteamento por tenant) ou Citus com `tenant_id` como chave de distribuição: o modelo já está pronto para isso porque toda PK/FK carrega `tenant_id` | não |

Com 16 GB e 12 CPUs, o servidor atual aguenta os estágios 1 e 2 com folga. Para o 3, dá para subir
uma réplica num container Linux no próprio servidor, mas o ganho real vem quando ela fica em outra
máquina.

## Ajustes do Postgres em produção

Variáveis do `.env.prod` (padrões entre parênteses): `PG_SHARED_BUFFERS` (1GB),
`PG_EFFECTIVE_CACHE_SIZE` (3GB), `PG_WORK_MEM` (16MB), `PG_MAINTENANCE_WORK_MEM` (256MB),
`PG_MAX_CONNECTIONS` (200), `PG_SLOW_QUERY_MS` (500, loga consulta lenta). Regra de bolso:
`shared_buffers` ≈ 25% da RAM reservada ao banco.

Top consultas:

```sql
SELECT calls, round(mean_exec_time::numeric, 2) AS ms, query
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;
```

## 0017 — apontamento por mensagem e leitura do cliente

- `time_entries.message_id`: o apontamento feito no mesmo envio da mensagem fica ligado a ela
  (FK composta `(tenant_id, message_id)`, índice único: no máximo um apontamento por mensagem).
  Registros antigos foram ligados pelo mesmo autor, texto e horário (< 5 s), fora de períodos fechados.
- `ticket_reads (tenant_id, ticket_id, identity_id, last_read_at)`: o portal grava quando o solicitante
  abre o chamado; a equipe vê "Lida às" nas respostas públicas. RLS `ENABLE` + `FORCE`.
