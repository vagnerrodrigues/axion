-- Teto diário de perguntas à IA por cliente no portal, definido pela própria organização (Configurações).
-- Vazio = sem limite.
ALTER TABLE tenants ADD COLUMN ai_portal_daily_runs integer CHECK (ai_portal_daily_runs IS NULL OR ai_portal_daily_runs > 0);
GRANT UPDATE (ai_portal_daily_runs) ON tenants TO axion_app;
