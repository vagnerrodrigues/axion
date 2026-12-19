-- AXION · núcleo do Desk + base de escala
--
-- O que entra aqui:
--   1. Utilitários: uuid_v7() (chave ordenada no tempo), set_updated_at(), particionamento mensal.
--   2. Auditoria particionada por mês (a tabela que mais cresce na plataforma).
--   3. Domínio do prestador de TI: clientes, contatos, equipes, calendários, SLA, contratos,
--      catálogo, chamados, conversas, anexos, apontamento de horas e base de conhecimento (RAG).
--
-- Regras de modelagem (valem para as próximas migrações):
--   * Toda tabela de tenant tem RLS ENABLE + FORCE + política por app_tenant_id().
--   * Toda referência entre tabelas de tenant é FK COMPOSTA (tenant_id, x_id). FK comum ignora
--     RLS, então sem isso o tenant A conseguiria apontar um chamado para um cliente do tenant B.
--   * Pessoa atribuída (responsável, técnico) referencia memberships(tenant_id, identity_id):
--     só quem é membro do tenant pode receber trabalho.
--   * Índices começam por tenant_id (todas as consultas são por tenant).
--   * Tabelas de alto volume usam uuid_v7(): inserção sequencial no índice, menos page split.

-- Estatísticas por consulta (top queries, tempo médio). Só coleta se o servidor tiver
-- shared_preload_libraries=pg_stat_statements (docker-compose.prod.yml já liga).
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- ---------------------------------------------------------------------------
-- 1. Utilitários
-- ---------------------------------------------------------------------------

-- UUID v7 (RFC 9562): 48 bits de timestamp em ms + aleatório. Nativo só no Postgres 18.
CREATE FUNCTION uuid_v7() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
              PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
              FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid
$$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- Cria partições mensais [from_month, now + months_ahead] para uma tabela particionada por
-- created_at. Cada partição herda a regra de RLS (ENABLE + FORCE + política por tenant).
-- Idempotente: roda em toda migração (ver maintain_partitions()).
CREATE FUNCTION ensure_monthly_partitions(parent regclass, from_month date, months_ahead int)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  m      date := date_trunc('month', from_month)::date;
  last_m date := (date_trunc('month', now()) + make_interval(months => months_ahead))::date;
  part   text;
  made   int := 0;
BEGIN
  WHILE m <= last_m LOOP
    part := format('%s_y%sm%s', parent::text, to_char(m, 'YYYY'), to_char(m, 'MM'));
    IF to_regclass(part) IS NULL THEN
      BEGIN
        EXECUTE format('CREATE TABLE %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
                       part, parent, m, (m + interval '1 month')::date);
      EXCEPTION WHEN check_violation THEN
        -- Já há linhas desse mês na partição DEFAULT: não quebra o deploy; ficam lá.
        RAISE NOTICE 'partição % não criada: há linhas desse intervalo na DEFAULT', part;
        m := (m + interval '1 month')::date;
        CONTINUE;
      END;
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', part);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', part);
      EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())',
                     part || '_tenant', part);
      made := made + 1;
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN made;
END $$;

-- Chamada pelo migrador a cada deploy: mantém 12 meses de partições à frente.
-- Novas tabelas particionadas entram aqui (redefina a função na migração que as criar).
CREATE FUNCTION maintain_partitions() RETURNS int LANGUAGE plpgsql AS $$
BEGIN
  RETURN ensure_monthly_partitions('audit_events', now()::date, 12);
END $$;

-- ---------------------------------------------------------------------------
-- 2. Auditoria particionada por mês
-- ---------------------------------------------------------------------------
-- PK passa a ser (id, created_at): exigência do Postgres para tabela particionada.
-- Partição DEFAULT pega qualquer linha fora do intervalo criado (nunca perde evento).

ALTER TABLE audit_events RENAME TO audit_events_legacy;
DROP TRIGGER audit_events_no_update ON audit_events_legacy;
ALTER INDEX audit_events_tenant_created RENAME TO audit_events_legacy_tenant_created;

CREATE TABLE audit_events (
  id          bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_type  actor_type NOT NULL,
  actor_id    uuid,
  action      text NOT NULL,
  target_type text,
  target_id   text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE audit_events_default PARTITION OF audit_events DEFAULT;
ALTER TABLE audit_events_default ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events_default FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_events_default_tenant ON audit_events_default
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

SELECT ensure_monthly_partitions('audit_events',
  coalesce((SELECT min(created_at)::date FROM audit_events_legacy), now()::date), 12);

INSERT INTO audit_events (id, tenant_id, actor_type, actor_id, action, target_type, target_id, metadata, ip, created_at)
  OVERRIDING SYSTEM VALUE
  SELECT id, tenant_id, actor_type, actor_id, action, target_type, target_id, metadata, ip, created_at
  FROM audit_events_legacy;
SELECT setval(pg_get_serial_sequence('audit_events', 'id'),
              coalesce((SELECT max(id) FROM audit_events_legacy), 0) + 1, false);
DROP TABLE audit_events_legacy;

CREATE INDEX audit_events_tenant_created ON audit_events (tenant_id, created_at DESC);
-- Linha do tempo de um objeto (ex.: histórico de um chamado).
CREATE INDEX audit_events_target ON audit_events (tenant_id, target_type, target_id, created_at DESC);

CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_events_tenant ON audit_events
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON audit_events TO axion_app;

-- Comentários e mensagens podem vir de contatos do cliente (portal, e-mail).
ALTER TYPE actor_type ADD VALUE IF NOT EXISTS 'contact';

-- ---------------------------------------------------------------------------
-- 3. Domínio do Desk
-- ---------------------------------------------------------------------------

CREATE TYPE record_status    AS ENUM ('active', 'inactive');
CREATE TYPE ticket_type      AS ENUM ('incident', 'service_request', 'problem', 'change', 'question');
CREATE TYPE ticket_status    AS ENUM ('new', 'open', 'pending_customer', 'pending_vendor', 'on_hold',
                                      'resolved', 'closed', 'cancelled');
CREATE TYPE ticket_priority  AS ENUM ('critical', 'high', 'medium', 'low');
CREATE TYPE ticket_channel   AS ENUM ('portal', 'email', 'phone', 'chat', 'whatsapp', 'api', 'monitoring', 'agent');
CREATE TYPE message_visibility AS ENUM ('public', 'internal');
CREATE TYPE contract_type    AS ENUM ('hours_bank', 'fixed_fee', 'time_and_materials', 'support_plan');
CREATE TYPE contract_status  AS ENUM ('draft', 'active', 'suspended', 'ended');
CREATE TYPE billing_period   AS ENUM ('monthly', 'quarterly', 'yearly', 'contract_total');
CREATE TYPE kb_status        AS ENUM ('draft', 'published', 'archived');

-- Alvos das FKs compostas
ALTER TABLE memberships ADD COLUMN deactivated_at timestamptz;
ALTER TABLE client_orgs ADD CONSTRAINT client_orgs_tenant_id_id UNIQUE (tenant_id, id);

-- ---- Clientes e contatos ---------------------------------------------------
ALTER TABLE client_orgs
  ADD COLUMN legal_name   text,
  ADD COLUMN tax_id       text,                    -- CNPJ / CPF / EIN / NIF
  ADD COLUMN status       record_status NOT NULL DEFAULT 'active',
  ADD COLUMN tier         text,                    -- ex.: gold, silver (livre por tenant)
  ADD COLUMN external_ref text,                    -- código no ERP (SAP B1 CardCode etc.)
  ADD COLUMN account_manager_id uuid,
  ADD COLUMN notes        text,
  ADD COLUMN updated_at   timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT client_orgs_account_manager_fk FOREIGN KEY (tenant_id, account_manager_id)
    REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (account_manager_id);
CREATE UNIQUE INDEX client_orgs_tenant_tax_id ON client_orgs (tenant_id, tax_id) WHERE tax_id IS NOT NULL;
CREATE UNIQUE INDEX client_orgs_tenant_external_ref ON client_orgs (tenant_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX client_orgs_tenant_name ON client_orgs (tenant_id, lower(name));
CREATE TRIGGER client_orgs_updated_at BEFORE UPDATE ON client_orgs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE client_contacts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_org_id uuid NOT NULL,
  name          text NOT NULL,
  email         citext,
  phone         text,
  job_title     text,
  is_vip        boolean NOT NULL DEFAULT false,
  identity_id   uuid REFERENCES identities(id) ON DELETE SET NULL,  -- acesso ao portal
  locale        locale_code,
  status        record_status NOT NULL DEFAULT 'active',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id) ON DELETE CASCADE
);
-- E-mail identifica o contato na entrada por e-mail: único por tenant.
CREATE UNIQUE INDEX client_contacts_tenant_email ON client_contacts (tenant_id, email) WHERE email IS NOT NULL;
CREATE INDEX client_contacts_org ON client_contacts (tenant_id, client_org_id);
CREATE TRIGGER client_contacts_updated_at BEFORE UPDATE ON client_contacts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---- Equipes ---------------------------------------------------------------
CREATE TABLE teams (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text,
  email       citext,                                -- caixa de entrada da fila
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE team_members (
  tenant_id   uuid NOT NULL,
  team_id     uuid NOT NULL,
  identity_id uuid NOT NULL,
  is_lead     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, team_id, identity_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES teams (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE
);
CREATE INDEX team_members_identity ON team_members (tenant_id, identity_id);

-- ---- Calendários de atendimento e SLA --------------------------------------
-- hours: {"mon":[["08:00","18:00"]], ..., "sun":[]}  (vazio = não atende)
CREATE TABLE business_calendars (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       text NOT NULL,
  timezone   text NOT NULL DEFAULT 'America/Sao_Paulo',
  hours      jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE calendar_holidays (
  tenant_id   uuid NOT NULL,
  calendar_id uuid NOT NULL,
  day         date NOT NULL,
  name        text NOT NULL,
  PRIMARY KEY (tenant_id, calendar_id, day),
  FOREIGN KEY (tenant_id, calendar_id) REFERENCES business_calendars (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE sla_policies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL,
  calendar_id uuid,                                  -- null = 24x7
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, calendar_id) REFERENCES business_calendars (tenant_id, id)
);
CREATE UNIQUE INDEX sla_policies_one_default ON sla_policies (tenant_id) WHERE is_default;

-- Metas em minutos úteis (contados no calendário da política).
CREATE TABLE sla_targets (
  tenant_id              uuid NOT NULL,
  sla_policy_id          uuid NOT NULL,
  priority               ticket_priority NOT NULL,
  first_response_minutes int NOT NULL CHECK (first_response_minutes > 0),
  resolution_minutes     int NOT NULL CHECK (resolution_minutes > 0),
  PRIMARY KEY (tenant_id, sla_policy_id, priority),
  FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES sla_policies (tenant_id, id) ON DELETE CASCADE
);

-- ---- Contratos (base da rentabilidade por cliente) -------------------------
CREATE TABLE contracts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_org_id   uuid NOT NULL,
  code            text NOT NULL,
  name            text NOT NULL,
  type            contract_type NOT NULL,
  status          contract_status NOT NULL DEFAULT 'draft',
  starts_on       date NOT NULL,
  ends_on         date,
  sla_policy_id   uuid,
  billing_period  billing_period NOT NULL DEFAULT 'monthly',
  hours_included  numeric(10,2),                     -- por período (banco de horas / plano)
  rollover_hours  boolean NOT NULL DEFAULT false,
  recurring_fee   numeric(14,2),                     -- valor fixo por período
  hourly_rate     numeric(12,2),                     -- valor da hora dentro do contrato
  overage_rate    numeric(12,2),                     -- valor da hora excedente
  currency        char(3) NOT NULL DEFAULT 'BRL',
  external_ref    text,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id),
  FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES sla_policies (tenant_id, id)
);
CREATE INDEX contracts_client ON contracts (tenant_id, client_org_id, status);
CREATE TRIGGER contracts_updated_at BEFORE UPDATE ON contracts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---- Catálogo de serviços / categorias (hierárquico) -----------------------
CREATE TABLE service_categories (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id        uuid,
  name             text NOT NULL,
  description      text,
  default_team_id  uuid,
  default_priority ticket_priority,
  default_type     ticket_type,
  status           record_status NOT NULL DEFAULT 'active',
  sort_order       int NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES service_categories (tenant_id, id),
  FOREIGN KEY (tenant_id, default_team_id) REFERENCES teams (tenant_id, id) ON DELETE SET NULL (default_team_id)
);
CREATE UNIQUE INDEX service_categories_name ON service_categories (tenant_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), name);

-- ---- Chamados --------------------------------------------------------------
-- Número sequencial por tenant (#1, #2...). Contador por tenant: sem sequence global, sem buracos
-- entre tenants. O lock é por linha do tenant, então tenants não disputam entre si.
CREATE TABLE ticket_counters (
  tenant_id   uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  last_number bigint NOT NULL DEFAULT 0
);

CREATE TABLE tickets (
  id                    uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number                bigint NOT NULL DEFAULT 0 CHECK (number > 0),  -- 0 = trigger atribui
  type                  ticket_type NOT NULL DEFAULT 'incident',
  status                ticket_status NOT NULL DEFAULT 'new',
  priority              ticket_priority NOT NULL DEFAULT 'medium',
  channel               ticket_channel NOT NULL DEFAULT 'portal',
  subject               text NOT NULL,
  description           text,
  client_org_id         uuid,
  contact_id            uuid,
  requester_identity_id uuid REFERENCES identities(id) ON DELETE SET NULL,
  assignee_id           uuid,
  team_id               uuid,
  category_id           uuid,
  contract_id           uuid,
  sla_policy_id         uuid,
  parent_ticket_id      uuid,                        -- problema pai / chamado mesclado
  -- SLA (calculado pela aplicação no calendário da política; a pausa congela o relógio)
  first_response_due_at timestamptz,
  resolution_due_at     timestamptz,
  first_responded_at    timestamptz,
  resolved_at           timestamptz,
  closed_at             timestamptz,
  sla_paused_at         timestamptz,
  sla_paused_minutes    int NOT NULL DEFAULT 0,
  first_response_breached boolean NOT NULL DEFAULT false,
  resolution_breached   boolean NOT NULL DEFAULT false,
  -- Satisfação
  csat_score            smallint CHECK (csat_score BETWEEN 1 AND 5),
  csat_comment          text,
  -- IA: sugestões de triagem com confiança (aplicadas ou não ficam registradas na auditoria)
  ai_triage             jsonb,
  tags                  text[] NOT NULL DEFAULT '{}',
  custom_fields         jsonb NOT NULL DEFAULT '{}'::jsonb,
  external_ref          text,                        -- Message-ID do e-mail, id em outro sistema
  created_by_type       actor_type NOT NULL DEFAULT 'user',
  created_by_id         uuid,
  version               int NOT NULL DEFAULT 1,      -- trava otimista
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  search                tsvector GENERATED ALWAYS AS (
                          setweight(to_tsvector('simple', coalesce(subject, '')), 'A') ||
                          setweight(to_tsvector('simple', coalesce(description, '')), 'B')) STORED,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES client_contacts (tenant_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (assignee_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES teams (tenant_id, id) ON DELETE SET NULL (team_id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES service_categories (tenant_id, id) ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES contracts (tenant_id, id),
  FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES sla_policies (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE SET NULL (parent_ticket_id)
);

CREATE FUNCTION tickets_assign_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number IS NULL OR NEW.number = 0 THEN
    INSERT INTO ticket_counters AS c (tenant_id, last_number) VALUES (NEW.tenant_id, 1)
      ON CONFLICT (tenant_id) DO UPDATE SET last_number = c.last_number + 1
      RETURNING c.last_number INTO NEW.number;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tickets_number BEFORE INSERT ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_assign_number();

CREATE FUNCTION tickets_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER tickets_updated BEFORE UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_touch();

-- Índices pensados para as telas e jobs reais:
-- Filas: chamados abertos por status/prioridade, mais recentes primeiro.
CREATE INDEX tickets_queue ON tickets (tenant_id, status, priority, created_at DESC);
-- Fila principal "em andamento" ordenada por prioridade: top-50 lido direto do índice
-- (medido: 70 ms -> 0,3 ms com 200 mil chamados no tenant).
CREATE INDEX tickets_open_queue ON tickets (tenant_id, priority, created_at DESC)
  WHERE status NOT IN ('resolved', 'closed', 'cancelled');
-- "Meus chamados" e carga por técnico/equipe: só os que ainda estão em andamento.
CREATE INDEX tickets_assignee_open ON tickets (tenant_id, assignee_id, priority)
  WHERE status NOT IN ('resolved', 'closed', 'cancelled');
CREATE INDEX tickets_team_open ON tickets (tenant_id, team_id, priority)
  WHERE status NOT IN ('resolved', 'closed', 'cancelled');
-- Visão por cliente e por contrato (portal do cliente, rentabilidade).
CREATE INDEX tickets_client ON tickets (tenant_id, client_org_id, created_at DESC);
CREATE INDEX tickets_contract ON tickets (tenant_id, contract_id, created_at DESC) WHERE contract_id IS NOT NULL;
-- Job de SLA: varre só o que pode estourar.
CREATE INDEX tickets_sla_resolution ON tickets (resolution_due_at)
  WHERE status IN ('new', 'open') AND NOT resolution_breached;
CREATE INDEX tickets_sla_first_response ON tickets (first_response_due_at)
  WHERE first_responded_at IS NULL AND status IN ('new', 'open') AND NOT first_response_breached;
-- Busca textual e por tags.
CREATE INDEX tickets_search ON tickets USING gin (search);
CREATE INDEX tickets_tags ON tickets USING gin (tags);
CREATE INDEX tickets_parent ON tickets (tenant_id, parent_ticket_id) WHERE parent_ticket_id IS NOT NULL;
CREATE UNIQUE INDEX tickets_external_ref ON tickets (tenant_id, channel, external_ref) WHERE external_ref IS NOT NULL;

-- ---- Conversa do chamado ---------------------------------------------------
CREATE TABLE ticket_messages (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id   uuid NOT NULL,
  visibility  message_visibility NOT NULL DEFAULT 'public',
  author_type actor_type NOT NULL,
  author_id   uuid,
  body        text NOT NULL,
  body_format text NOT NULL DEFAULT 'markdown' CHECK (body_format IN ('markdown', 'html', 'text')),
  channel     ticket_channel,
  external_ref text,                                 -- Message-ID do e-mail
  created_at  timestamptz NOT NULL DEFAULT now(),
  edited_at   timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX ticket_messages_ticket ON ticket_messages (tenant_id, ticket_id, created_at);

-- Arquivo fica no storage de objetos (S3/MinIO); aqui só metadados.
CREATE TABLE ticket_attachments (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id    uuid NOT NULL,
  message_id   uuid,
  file_name    text NOT NULL,
  content_type text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  storage_key  text NOT NULL,
  sha256       char(64),
  uploaded_by_type actor_type NOT NULL,
  uploaded_by_id   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, message_id) REFERENCES ticket_messages (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX ticket_attachments_ticket ON ticket_attachments (tenant_id, ticket_id);

-- ---- Apontamento de horas (consumo de contrato e custo) --------------------
CREATE TABLE time_entries (
  id            uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  identity_id   uuid NOT NULL,                       -- quem trabalhou
  ticket_id     uuid,
  client_org_id uuid,
  contract_id   uuid,
  work_date     date NOT NULL,
  minutes       int NOT NULL CHECK (minutes > 0 AND minutes <= 1440),
  billable      boolean NOT NULL DEFAULT true,
  description   text,
  cost_rate     numeric(12,2),                       -- custo/hora de quem apontou (rentabilidade)
  bill_rate     numeric(12,2),                       -- valor/hora cobrado
  approved_by   uuid,
  approved_at   timestamptz,
  invoiced_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE SET NULL (ticket_id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES contracts (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (approved_by)
);
CREATE INDEX time_entries_contract ON time_entries (tenant_id, contract_id, work_date);
CREATE INDEX time_entries_person ON time_entries (tenant_id, identity_id, work_date);
CREATE INDEX time_entries_ticket ON time_entries (tenant_id, ticket_id) WHERE ticket_id IS NOT NULL;
CREATE INDEX time_entries_client ON time_entries (tenant_id, client_org_id, work_date);
CREATE TRIGGER time_entries_updated_at BEFORE UPDATE ON time_entries FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---- Base de conhecimento + RAG --------------------------------------------
CREATE TABLE kb_articles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title         text NOT NULL,
  body          text NOT NULL,
  locale        locale_code NOT NULL DEFAULT 'pt-BR',
  status        kb_status NOT NULL DEFAULT 'draft',
  visibility    message_visibility NOT NULL DEFAULT 'internal',
  category_id   uuid,
  client_org_id uuid,                                -- null = vale para todos os clientes
  author_id     uuid,
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  search        tsvector GENERATED ALWAYS AS (
                  setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
                  setweight(to_tsvector('simple', coalesce(body, '')), 'B')) STORED,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES service_categories (tenant_id, id) ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX kb_articles_status ON kb_articles (tenant_id, status, locale);
CREATE INDEX kb_articles_search ON kb_articles USING gin (search);
CREATE TRIGGER kb_articles_updated_at BEFORE UPDATE ON kb_articles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Trechos indexados para busca semântica. 1024 dimensões = voyage-3 / voyage-3.5.
-- Trocar de modelo = nova coluna + reindexação (o modelo usado fica gravado em embedding_model).
CREATE TABLE kb_chunks (
  id              uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  article_id      uuid NOT NULL,
  chunk_index     int NOT NULL,
  content         text NOT NULL,
  token_count     int,
  embedding       vector(1024),
  embedding_model text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, article_id, chunk_index),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_articles (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX kb_chunks_embedding ON kb_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX kb_chunks_tenant ON kb_chunks (tenant_id, article_id);

-- ---------------------------------------------------------------------------
-- RLS + permissões
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'client_contacts', 'teams', 'team_members', 'business_calendars', 'calendar_holidays',
    'sla_policies', 'sla_targets', 'contracts', 'service_categories', 'ticket_counters', 'tickets',
    'ticket_messages', 'ticket_attachments', 'time_entries', 'kb_articles', 'kb_chunks'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())',
                   t || '_tenant', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  client_contacts, teams, team_members, business_calendars, calendar_holidays, sla_policies,
  sla_targets, contracts, service_categories, tickets, ticket_messages, ticket_attachments,
  time_entries, kb_articles, kb_chunks
TO axion_app;
-- Limites do papel de runtime: valem para toda conexão da API, com ou sem PgBouncer.
-- Uma consulta descontrolada ou uma transação esquecida aberta não derrubam o banco.
ALTER ROLE axion_app SET statement_timeout = '30s';
ALTER ROLE axion_app SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE axion_app SET lock_timeout = '10s';

-- Contador só avança; nunca apaga (evita reaproveitar número de chamado).
GRANT SELECT, INSERT, UPDATE ON ticket_counters TO axion_app;
