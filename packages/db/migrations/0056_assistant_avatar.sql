-- ---------- Tema do avatar da assistente (ADR-049) ----------
-- Pessoa: NULL = segue o padrão da organização. Organização: NULL = padrão do produto (globo).
-- O banco só valida o formato; a lista de temas existentes é da aplicação (tema novo não pede migração).
ALTER TABLE identities ADD COLUMN assistant_avatar text CHECK (assistant_avatar ~ '^[a-z][a-z-]{0,29}$');
ALTER TABLE tenants    ADD COLUMN assistant_avatar text CHECK (assistant_avatar ~ '^[a-z][a-z-]{0,29}$');
GRANT UPDATE (assistant_avatar) ON tenants TO axion_app;
