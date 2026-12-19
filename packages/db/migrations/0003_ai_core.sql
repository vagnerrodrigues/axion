-- AI Core: toda chamada de IA vira um registro (ai_runs) e toda ação proposta pela IA
-- espera decisão humana (ai_approvals). Nada que a IA sugere muda dados sem aprovação.
-- Ver docs/adr/010-ai-core-governanca.md.

CREATE TYPE ai_run_status      AS ENUM ('succeeded', 'failed', 'refused');
CREATE TYPE ai_approval_status AS ENUM ('pending', 'approved', 'rejected', 'expired');

CREATE TABLE ai_runs (
  id                uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind              text NOT NULL,                 -- ex.: ticket_triage
  target_type       text NOT NULL,                 -- ex.: ticket
  target_id         uuid NOT NULL,
  provider          text NOT NULL,                 -- anthropic | mock
  model             text NOT NULL,
  prompt_version    text NOT NULL,
  status            ai_run_status NOT NULL,
  output            jsonb,
  error             text,
  input_tokens      integer NOT NULL DEFAULT 0,
  output_tokens     integer NOT NULL DEFAULT 0,
  latency_ms        integer NOT NULL DEFAULT 0,
  requested_by      uuid,                          -- pessoa que pediu (null = automação)
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (requested_by)
);
CREATE INDEX ai_runs_target ON ai_runs (tenant_id, target_type, target_id, created_at DESC);
CREATE INDEX ai_runs_month  ON ai_runs (tenant_id, created_at);

CREATE TABLE ai_approvals (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id       uuid NOT NULL,
  action       text NOT NULL,                      -- ex.: ticket.apply_triage
  target_type  text NOT NULL,
  target_id    uuid NOT NULL,
  payload      jsonb NOT NULL,                     -- mudança proposta, aplicada só se aprovada
  status       ai_approval_status NOT NULL DEFAULT 'pending',
  decided_by   uuid,
  decided_at   timestamptz,
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES ai_runs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (decided_by),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX ai_approvals_pending ON ai_approvals (tenant_id, status, created_at) WHERE status = 'pending';
CREATE INDEX ai_approvals_target  ON ai_approvals (tenant_id, target_type, target_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_runs', 'ai_approvals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())',
                   t || '_tenant', t);
  END LOOP;
END $$;

-- Execução de IA é registro: só insere e lê. Aprovação muda de status uma vez.
GRANT SELECT, INSERT ON ai_runs TO axion_app;
GRANT SELECT, INSERT, UPDATE ON ai_approvals TO axion_app;
