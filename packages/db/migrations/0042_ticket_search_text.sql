-- Busca de chamados sem acento e por pedaço de palavra (ADR-034).
-- O texto já dobrado fica gravado: dobrar na hora custava segundos com 50 mil chamados.
-- As letras são as mesmas de apps/api/src/common/search.ts. Reescreve a tabela: alguns segundos em base grande.
ALTER TABLE tickets ADD COLUMN search_text text GENERATED ALWAYS AS (
  translate(lower(coalesce(subject, '') || E'\n' || coalesce(description, '')),
    'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ', 'aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn')) STORED;
