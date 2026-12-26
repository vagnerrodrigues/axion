-- Laboratório: cada teste guarda o que foi perguntado, com quais versões, o que a IA respondeu e a nota de quem testou.
-- Ver docs/adr/044-laboratorio.md.
CREATE TABLE ai_test_runs (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  audience    text NOT NULL CHECK (audience IN ('staff', 'portal', 'triage')),
  question    text NOT NULL,
  -- O que foi escolhido para o teste: rascunhos, documentos, base ligada, descrição do chamado simulado.
  setup       jsonb NOT NULL,
  answer      text NOT NULL,
  trace       jsonb NOT NULL,
  status      ai_run_status NOT NULL,
  provider    text NOT NULL,
  model       text NOT NULL,
  latency_ms  integer NOT NULL,
  tokens      integer NOT NULL,
  verdict     text CHECK (verdict IN ('correct', 'partial', 'incorrect', 'inappropriate', 'review')),
  comment     text NOT NULL DEFAULT '',
  published_at timestamptz,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);
CREATE INDEX ai_test_runs_recent ON ai_test_runs (tenant_id, created_at DESC);
ALTER TABLE ai_test_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_test_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_test_runs_tenant ON ai_test_runs USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON ai_test_runs TO axion_app;
