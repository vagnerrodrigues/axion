-- Documentos de conhecimento (arquivo ou endereço) e exemplos de atendimento. Ver docs/adr/042.
-- O documento é extraído para texto em segundo plano; publicar cria um artigo da base, e a busca que já existe
-- (palavras e sentido) passa a alcançá-lo. Nada vai para a IA sem uma pessoa publicar.

-- Validade: artigo vencido sai da busca da IA e do portal, sem ser apagado.
ALTER TABLE kb_articles ADD COLUMN valid_until date;

CREATE TABLE kb_documents (
  id             uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  title          text NOT NULL,
  source         text NOT NULL CHECK (source IN ('file', 'url')),
  file_name      text,
  url            text,
  storage_key    text,
  sha256         text,
  size_bytes     integer NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  error          text CHECK (length(error) <= 200),
  attempts       integer NOT NULL DEFAULT 0,
  run_after      timestamptz NOT NULL DEFAULT now(),
  -- Muda a cada envio: extração que começou com o arquivo antigo não grava por cima do novo.
  revision       uuid NOT NULL DEFAULT gen_random_uuid(),
  content        text,
  content_sha256 text,
  truncated      boolean NOT NULL DEFAULT false,
  version        integer NOT NULL DEFAULT 0,
  -- Versão que está no artigo publicado; menor que version = há texto novo esperando publicação.
  published_version integer,
  collection     text,
  category_id    uuid,
  client_org_id  uuid,
  visibility     message_visibility NOT NULL DEFAULT 'internal',
  locale         locale_code NOT NULL DEFAULT 'pt-BR',
  valid_until    date,
  article_id     uuid,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((source = 'url') = (url IS NOT NULL)),
  FOREIGN KEY (tenant_id, category_id) REFERENCES service_categories (tenant_id, id) ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_articles (tenant_id, id) ON DELETE SET NULL (article_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);
CREATE INDEX kb_documents_recent ON kb_documents (tenant_id, created_at DESC);
CREATE INDEX kb_documents_due ON kb_documents (run_after) WHERE status IN ('queued', 'processing');
CREATE INDEX kb_documents_article ON kb_documents (tenant_id, article_id) WHERE article_id IS NOT NULL;
CREATE TRIGGER kb_documents_updated_at BEFORE UPDATE ON kb_documents FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Cada extração que mudou o texto é uma versão (só se acrescenta).
CREATE TABLE kb_document_versions (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  document_id  uuid NOT NULL,
  version      integer NOT NULL,
  file_name    text,
  content      text NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_id, version),
  FOREIGN KEY (tenant_id, document_id) REFERENCES kb_documents (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);

-- Exemplos de atendimento: a IA recebe os mais parecidos com a pergunta.
CREATE TABLE ai_examples (
  id              uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name            text NOT NULL,
  context         text NOT NULL DEFAULT '',
  question        text NOT NULL,
  expected_answer text NOT NULL,
  procedure       text NOT NULL DEFAULT '',
  avoid_answer    text NOT NULL DEFAULT '',
  notes           text NOT NULL DEFAULT '',
  skill           text,
  category_id     uuid,
  audience        text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'staff', 'portal')),
  active          boolean NOT NULL DEFAULT true,
  version         integer NOT NULL DEFAULT 1,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES service_categories (tenant_id, id) ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);

CREATE TABLE ai_example_versions (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  example_id  uuid NOT NULL,
  version     integer NOT NULL,
  data        jsonb NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, example_id, version),
  FOREIGN KEY (tenant_id, example_id) REFERENCES ai_examples (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kb_documents', 'kb_document_versions', 'ai_examples', 'ai_example_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON kb_documents, ai_examples TO axion_app;
GRANT SELECT, INSERT ON kb_document_versions, ai_example_versions TO axion_app;

-- Única passagem entre organizações: devolve só ids. Um documento por vez (extração usa memória).
CREATE FUNCTION kb_document_claim()
RETURNS TABLE (tenant_id uuid, id uuid, revision uuid, attempts integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE kb_documents d SET status = 'processing', attempts = d.attempts + 1, run_after = now() + interval '5 minutes'
   WHERE d.id = (
     SELECT q.id FROM kb_documents q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
      WHERE q.status IN ('queued', 'processing') AND q.run_after <= now()
      ORDER BY q.run_after LIMIT 1
      FOR UPDATE OF q SKIP LOCKED)
  RETURNING d.tenant_id, d.id, d.revision, d.attempts
$$;
REVOKE ALL ON FUNCTION kb_document_claim() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kb_document_claim() TO axion_app;
