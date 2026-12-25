-- Nome da assistente de IA de cada organização (Configurações). Vazio = "Assistente AXION".
ALTER TABLE tenants ADD COLUMN assistant_name text CHECK (assistant_name IS NULL OR char_length(assistant_name) BETWEEN 1 AND 40);
GRANT UPDATE (assistant_name) ON tenants TO axion_app;
