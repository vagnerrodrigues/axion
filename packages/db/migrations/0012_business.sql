-- Business: custo/hora por pessoa, banco de horas (créditos/débitos avulsos) e fechamento de período por contrato.

-- Custo/hora de cada pessoa (salário + encargos / horas). Confidencial: a API só mostra a gestores.
CREATE TABLE member_costs (
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  identity_id  uuid NOT NULL,
  hourly_cost  numeric(12,2) NOT NULL CHECK (hourly_cost >= 0),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, identity_id),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE
);
ALTER TABLE member_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_costs FORCE ROW LEVEL SECURITY;
CREATE POLICY member_costs_tenant ON member_costs USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON member_costs TO axion_app;

-- Créditos e débitos avulsos no banco de horas (pacote extra comprado, cortesia, correção).
CREATE TABLE contract_hour_adjustments (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id  uuid NOT NULL,
  effective_on date NOT NULL,
  hours        numeric(10,2) NOT NULL CHECK (hours <> 0),
  reason       text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES contracts (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX contract_hour_adjustments_contract ON contract_hour_adjustments (tenant_id, contract_id, effective_on);
ALTER TABLE contract_hour_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_hour_adjustments FORCE ROW LEVEL SECURITY;
CREATE POLICY contract_hour_adjustments_tenant ON contract_hour_adjustments USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON contract_hour_adjustments TO axion_app;

-- Período fechado: retrato do que foi faturado. Com ele, apontamentos daquele período ficam travados.
CREATE TABLE contract_periods (
  id               uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id      uuid NOT NULL,
  period_start     date NOT NULL,
  period_end       date NOT NULL CHECK (period_end >= period_start),
  included_hours   numeric(10,2),
  carried_in       numeric(10,2) NOT NULL DEFAULT 0,
  adjustment_hours numeric(10,2) NOT NULL DEFAULT 0,
  used_hours       numeric(10,2) NOT NULL,
  total_hours      numeric(10,2) NOT NULL,
  overage_hours    numeric(10,2) NOT NULL DEFAULT 0,
  carried_out      numeric(10,2) NOT NULL DEFAULT 0,
  revenue          numeric(14,2) NOT NULL,
  cost             numeric(14,2) NOT NULL,
  currency         char(3) NOT NULL,
  closed_by        uuid,
  closed_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, contract_id, period_start),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES contracts (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE contract_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_periods FORCE ROW LEVEL SECURITY;
CREATE POLICY contract_periods_tenant ON contract_periods USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, DELETE ON contract_periods TO axion_app;

-- Trava: nada de apontar, mover ou alterar horas dentro de um período fechado do contrato.
CREATE FUNCTION time_entries_period_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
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
CREATE TRIGGER time_entries_period_lock BEFORE INSERT OR UPDATE OR DELETE ON time_entries
  FOR EACH ROW EXECUTE FUNCTION time_entries_period_lock();
