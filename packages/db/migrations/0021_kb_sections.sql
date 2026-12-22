-- Artigo da base de conhecimento em campos próprios. Ver docs/adr/013-busca-semantica.md.
-- `body` continua sendo o texto que a busca indexa e a IA lê: a API o monta a partir dos campos a cada gravação.
ALTER TABLE kb_articles
  ADD COLUMN symptom  text,
  ADD COLUMN cause    text,
  ADD COLUMN solution text,
  ADD COLUMN steps    text,
  ADD COLUMN notes    text;

-- Artigo escrito antes, em texto corrido: vai inteiro para as informações adicionais, sem perder nada. Sem
-- gatilhos: o texto não mudou, então não é edição (data) nem motivo para reindexar.
ALTER TABLE kb_articles DISABLE TRIGGER USER;
UPDATE kb_articles SET notes = body;
ALTER TABLE kb_articles ENABLE TRIGGER USER;
