-- Busca semântica (RAG) na base de conhecimento. Ver docs/adr/013-busca-semantica.md.
-- Um registro por artigo publicado: diz se os trechos (kb_chunks) estão prontos. O gatilho cobre qualquer
-- caminho de escrita (tela, rascunho da IA, seed), então artigo publicado nunca fica de fora da fila.

CREATE TABLE kb_index (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  article_id  uuid NOT NULL,
  -- Muda a cada edição: indexação que começou com o texto antigo não grava por cima do novo.
  revision    uuid NOT NULL DEFAULT gen_random_uuid(),
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'indexed')),
  model       text,
  attempts    integer NOT NULL DEFAULT 0,
  -- queued: quando pode rodar. running: até quando a reserva vale (processo que caiu devolve o trabalho).
  run_after   timestamptz NOT NULL DEFAULT now(),
  error       text CHECK (length(error) <= 200),
  indexed_at  timestamptz,
  PRIMARY KEY (tenant_id, article_id),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_articles (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'indexed') = (indexed_at IS NOT NULL))
);
CREATE INDEX kb_index_due ON kb_index (run_after) WHERE status <> 'indexed';

ALTER TABLE kb_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE kb_index FORCE ROW LEVEL SECURITY;
CREATE POLICY kb_index_tenant ON kb_index USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON kb_index TO axion_app;

-- Texto ou situação mudou: os trechos antigos saem na mesma transação. Trecho apagado do artigo não continua
-- respondendo enquanto a indexação nova não termina (nesse intervalo vale a busca por palavras).
CREATE FUNCTION kb_articles_enqueue() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.title = OLD.title AND NEW.body = OLD.body AND NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  DELETE FROM kb_chunks WHERE tenant_id = NEW.tenant_id AND article_id = NEW.id;
  IF NEW.status = 'published' THEN
    INSERT INTO kb_index (tenant_id, article_id) VALUES (NEW.tenant_id, NEW.id)
    ON CONFLICT (tenant_id, article_id) DO UPDATE SET revision = gen_random_uuid(), status = 'queued', model = NULL,
      attempts = 0, run_after = now(), error = NULL, indexed_at = NULL;
  ELSE
    DELETE FROM kb_index WHERE tenant_id = NEW.tenant_id AND article_id = NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER kb_articles_enqueue AFTER INSERT OR UPDATE ON kb_articles FOR EACH ROW EXECUTE FUNCTION kb_articles_enqueue();

-- Artigos que já estavam publicados.
INSERT INTO kb_index (tenant_id, article_id) SELECT tenant_id, id FROM kb_articles WHERE status = 'published';

-- Únicas passagens entre organizações: devolvem só ids. O texto é lido depois, no contexto da organização, com RLS.
CREATE FUNCTION kb_index_claim(p_limit integer)
RETURNS TABLE (tenant_id uuid, article_id uuid, revision uuid, attempts integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE kb_index i SET status = 'running', attempts = i.attempts + 1, run_after = now() + interval '5 minutes'
   WHERE (i.tenant_id, i.article_id) IN (
     SELECT q.tenant_id, q.article_id FROM kb_index q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
      WHERE q.status <> 'indexed' AND q.run_after <= now()
      ORDER BY q.run_after LIMIT least(greatest(p_limit, 1), 20)
      FOR UPDATE OF q SKIP LOCKED)
  RETURNING i.tenant_id, i.article_id, i.revision, i.attempts
$$;

-- Modelo trocado na configuração: reindexa o que foi feito com outro.
CREATE FUNCTION kb_index_requeue(p_model text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  UPDATE kb_index SET status = 'queued', model = NULL, attempts = 0, run_after = now(), indexed_at = NULL
   WHERE status = 'indexed' AND model IS DISTINCT FROM p_model;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION kb_index_claim(integer), kb_index_requeue(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kb_index_claim(integer), kb_index_requeue(text) TO axion_app;
