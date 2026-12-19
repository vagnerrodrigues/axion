-- O expurgo definitivo da organização (platform_purge_tenant) apaga em cascata os apontamentos.
-- A trava de período fechado (0012) barrava esse DELETE quando contract_periods ainda existia.
-- Exceção só durante o expurgo daquela organização E dentro da cascata (pg_trigger_depth > 1):
-- um DELETE direto com a variável forjada continua bloqueado.
CREATE OR REPLACE FUNCTION time_entries_period_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1
     AND OLD.tenant_id::text = current_setting('axion.purging_tenant', true) THEN
    RETURN OLD;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.contract_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM contract_periods p WHERE p.tenant_id = OLD.tenant_id AND p.contract_id = OLD.contract_id
         AND OLD.work_date BETWEEN p.period_start AND p.period_end)
     -- o próprio fechamento marca aprovação/faturamento: permitido se só esses campos mudam
     AND NOT (TG_OP = 'UPDATE' AND (to_jsonb(NEW) - '{approved_by,approved_at,invoiced_at,updated_at}'::text[])
                                = (to_jsonb(OLD) - '{approved_by,approved_at,invoiced_at,updated_at}'::text[])) THEN
    RAISE EXCEPTION 'period_closed' USING ERRCODE = 'AXP01';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.contract_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM contract_periods p WHERE p.tenant_id = NEW.tenant_id AND p.contract_id = NEW.contract_id
         AND NEW.work_date BETWEEN p.period_start AND p.period_end)
     AND NOT (TG_OP = 'UPDATE' AND (to_jsonb(NEW) - '{approved_by,approved_at,invoiced_at,updated_at}'::text[])
                                = (to_jsonb(OLD) - '{approved_by,approved_at,invoiced_at,updated_at}'::text[])) THEN
    RAISE EXCEPTION 'period_closed' USING ERRCODE = 'AXP01';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
