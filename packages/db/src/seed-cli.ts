/**
 * Dados de demonstração do AXION: uma consultoria SAP Business One fictícia com clientes,
 * contratos, equipes, SLA, catálogo, chamados, conversas, horas e base de conhecimento.
 *
 * Uso:
 *   pnpm db:seed                         # 300 chamados nos últimos 120 dias
 *   SEED_TICKETS=100000 pnpm db:seed     # volume para teste de carga
 *
 * Variáveis:
 *   DATABASE_APP_URL     conexão com o papel da aplicação (a seed respeita a RLS como a API)
 *   SEED_ADMIN_EMAIL     login do admin da demo (padrão admin@demo.axion.local)
 *   SEED_PASSWORD        senha de todos os usuários da demo (padrão: gerada e mostrada no fim)
 *   SEED_TENANT_SLUG     slug da organização (padrão axion-demo); se já existir, não faz nada
 *   SEED_TICKETS         quantidade de chamados (padrão 300)
 *
 * Os dados são determinísticos (mesmo gerador pseudoaleatório): rodar de novo em outro banco
 * produz a mesma demo.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { hash } from "@node-rs/argon2";
import postgres from "postgres";

const url = process.env.DATABASE_APP_URL;
if (!url) throw new Error("DATABASE_APP_URL não definido");
const slug = process.env.SEED_TENANT_SLUG ?? "axion-demo";
const adminEmail = process.env.SEED_ADMIN_EMAIL ?? "admin@demo.axion.local";
const password = process.env.SEED_PASSWORD || randomBytes(9).toString("base64url");
const ticketCount = Number(process.env.SEED_TICKETS ?? 300);
const DAY = 86_400_000;
const NOW = Date.now();

// ---- gerador determinístico (mulberry32) ----------------------------------
let state = 0xa710;
function rand(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
function weighted<T>(pairs: readonly (readonly [T, number])[]): T {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
  return pairs[pairs.length - 1]![0];
}

// ---- catálogo de dados -----------------------------------------------------
const people = [
  { name: "Ana Ribeiro", email: adminEmail, role: "admin", cost: "95.00" },
  { name: "Bruno Martins", email: "bruno@demo.axion.local", role: "manager", cost: "110.00" },
  { name: "Carla Souza", email: "carla@demo.axion.local", role: "coordinator", cost: "85.00" },
  { name: "Diego Almeida", email: "diego@demo.axion.local", role: "technician", cost: "55.00" },
  { name: "Elisa Ferreira", email: "elisa@demo.axion.local", role: "technician", cost: "60.00" },
  { name: "Felipe Costa", email: "felipe@demo.axion.local", role: "technician", cost: "70.00" },
  { name: "Gabriela Lima", email: "gabriela@demo.axion.local", role: "technician", cost: "75.00" },
  { name: "Henrique Rocha", email: "henrique@demo.axion.local", role: "technician", cost: "90.00" },
] as const;

const teamDefs = [
  { name: "N1 · Atendimento", members: [3, 4], email: "suporte@demo.axion.local" },
  { name: "N2 · Funcional SAP B1", members: [2, 5, 6], email: null },
  { name: "Infra e Banco de Dados", members: [7], email: null },
  { name: "Desenvolvimento e Add-ons", members: [6, 7], email: null },
] as const;

// [nome, equipe padrão, prioridade padrão, assuntos]
const categoryDefs: [string, number, string, string[]][] = [
  ["Financeiro", 1, "high", [
    "Erro ao gerar remessa CNAB do banco", "Conciliação bancária não importa extrato OFX",
    "Lançamento contábil manual com saldo divergente", "Boleto sai sem nosso número",
    "Contas a receber: baixa em lote não conclui"]],
  ["Vendas", 1, "medium", [
    "Pedido de venda não copia para entrega", "Lista de preços não aplica desconto por quantidade",
    "Cotação travada aguardando aprovação", "Comissão de vendedor calculada errado"]],
  ["Compras", 1, "medium", [
    "Pedido de compra não gera recebimento de mercadoria", "Esboço de documento sumiu",
    "Aprovação de compra não envia alerta"]],
  ["Estoque", 1, "medium", [
    "Saldo de estoque negativo no depósito 02", "Inventário: contagem não fecha",
    "Transferência entre filiais com custo zerado", "Lote vencido aparecendo na separação"]],
  ["Fiscal (NF-e, SPED)", 1, "critical", [
    "NF-e rejeitada: 539 duplicidade de NF-e", "SPED Fiscal com bloco C170 inconsistente",
    "Cálculo de ICMS-ST divergente da planilha", "Contingência da NF-e não volta ao normal",
    "Certificado digital A1 vencendo"]],
  ["Produção (MRP)", 1, "medium", [
    "Ordem de produção não baixa componentes", "MRP sugerindo compra duplicada"]],
  ["Infraestrutura e SAP HANA", 2, "high", [
    "Servidor de licenças fora do ar", "Backup do HANA falhou esta noite",
    "Lentidão geral no SAP B1 após atualização", "Service Layer retornando 502",
    "Espaço em disco crítico no servidor de banco"]],
  ["Integrações", 3, "high", [
    "Integração com e-commerce parou de enviar pedidos", "API de frete devolve timeout",
    "Integração bancária não retorna arquivo de retorno"]],
  ["Add-ons e customizações", 3, "medium", [
    "Add-on de etiquetas não carrega após upgrade", "Ajuste em layout de impressão (Crystal Reports)",
    "Nova UDF no pedido de venda", "Relatório gerencial customizado com erro"]],
  ["Acessos e licenças", 0, "low", [
    "Criar usuário para novo colaborador", "Resetar senha do SAP B1", "Liberar autorização no módulo de compras",
    "Transferir licença entre usuários"]],
];

const clientDefs = [
  { name: "Metalúrgica Vale Verde", domain: "valeverde.example", tier: "gold", tax: "11.222.333/0001-81", contacts: ["Rogério Prado", "Luciana Mota", "Tiago Nunes"], contract: "hours_bank" },
  { name: "Distribuidora Sol Nascente", domain: "solnascente.example", tier: "gold", tax: "22.333.444/0001-92", contacts: ["Patrícia Gomes", "Marcos Teixeira"], contract: "support_plan" },
  { name: "Agro Campos Gerais", domain: "camposgerais.example", tier: "silver", tax: "33.444.555/0001-03", contacts: ["Vanessa Duarte", "Otávio Pires"], contract: "hours_bank" },
  { name: "Farmácias Bem Viver", domain: "bemviver.example", tier: "silver", tax: "44.555.666/0001-14", contacts: ["Juliana Freitas", "Renato Barros", "Sônia Castro"], contract: "fixed_fee" },
  { name: "TransLog Express", domain: "translog.example", tier: "bronze", tax: "55.666.777/0001-25", contacts: ["Eduardo Lopes"], contract: "time_and_materials" },
  { name: "Construtora Horizonte", domain: "horizonte.example", tier: "bronze", tax: "66.777.888/0001-36", contacts: ["Fernanda Reis", "Gustavo Moreira"], contract: "hours_bank" },
] as const;

const holidays: [string, string][] = [
  ["2026-12-25", "Natal"], ["2027-01-01", "Confraternização Universal"], ["2027-02-08", "Carnaval"],
  ["2027-02-09", "Carnaval"], ["2027-03-26", "Sexta-feira Santa"], ["2027-04-21", "Tiradentes"],
  ["2027-05-01", "Dia do Trabalho"], ["2027-05-27", "Corpus Christi"], ["2027-09-07", "Independência"],
  ["2027-10-12", "Nossa Senhora Aparecida"], ["2027-11-02", "Finados"], ["2027-11-15", "Proclamação da República"],
  ["2027-11-20", "Consciência Negra"], ["2027-12-25", "Natal"],
];

// minutos: [primeira resposta, solução]
const slaStandard = { critical: [30, 240], high: [60, 480], medium: [240, 1440], low: [480, 2880] } as const;
const slaPremium = { critical: [15, 120], high: [30, 240], medium: [120, 720], low: [240, 1440] } as const;

const replies = [
  "Recebemos seu chamado e já estamos analisando.",
  "Consegue enviar um print da mensagem de erro e o número do documento?",
  "Segue o print solicitado.",
  "Identificamos a causa: parametrização do período contábil. Ajustamos e testamos aqui.",
  "Pode validar, por favor? Se estiver ok, encerramos o chamado.",
  "Validado, funcionou. Obrigado!",
];
const internalNotes = [
  "Reproduzi no ambiente de homologação do cliente.",
  "Pode ser o mesmo problema do chamado da semana passada, verificar nota SAP.",
  "Escalado para o N2 funcional.",
];

const kbDefs = [
  ["Como corrigir a rejeição 539 (duplicidade de NF-e)", "1. Consulte a chave na SEFAZ.\n2. Se autorizada, vincule o protocolo ao documento no SAP B1.\n3. Nunca reenvie com nova numeração sem cancelar a anterior.", 4],
  ["Remessa CNAB: checklist de configuração bancária", "Verifique carteira, convênio, layout (240/400) e o caminho de exportação em Bancos > Configuração.", 0],
  ["Lentidão no SAP B1 após atualização", "Recompile os procedimentos, atualize estatísticas do banco e limpe o cache do cliente em %LOCALAPPDATA%.", 6],
  ["Criar usuário e atribuir licença", "Administração > Definição > Geral > Usuários. Depois, Administração de licenças.", 9],
  ["Inventário: como fechar a contagem", "Estoque > Transações de inventário > Contagem. Conferir itens com diferença antes de lançar.", 3],
  ["Service Layer retornando 502", "Verifique o serviço no servidor, o balanceador e o certificado. Reinicie o serviço B1s.", 6],
] as const;

// ---- execução --------------------------------------------------------------
const sql = postgres(url, { max: 4, onnotice: () => {} });

async function inTenant<T>(tenantId: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

try {
  const existing = await sql.begin(async (tx) => {
    // Sem contexto não se vê tenant nenhum: procura pela identidade admin.
    const [admin] = await tx<{ id: string }[]>`SELECT id FROM identities WHERE email = ${adminEmail}`;
    if (!admin) return false;
    await tx`SELECT set_config('app.identity_id', ${admin.id}, true)`;
    const rows = await tx`SELECT 1 FROM tenants WHERE slug = ${slug}`;
    return rows.length > 0;
  });
  if (existing) {
    console.log(`Organização "${slug}" já existe. Nada a fazer.`);
    process.exit(0);
  }

  const tenantId = randomUUID();
  const passwordHash = await hash(password);
  const identityIds: string[] = [];
  for (const p of people) {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO identities (email, name, password_hash, locale)
      VALUES (${p.email}, ${p.name}, ${passwordHash}, 'pt-BR')
      ON CONFLICT (email) DO UPDATE SET name = excluded.name
      RETURNING id`;
    identityIds.push(row!.id);
  }

  const ids = await inTenant(tenantId, async (tx) => {
    await tx`INSERT INTO tenants (id, name, slug, default_locale) VALUES (${tenantId}, 'AXION Demo · Consultoria SAP B1', ${slug}, 'pt-BR')`;
    await tx`INSERT INTO memberships ${tx(people.map((p, i) => ({ tenant_id: tenantId, identity_id: identityIds[i]!, role: p.role })))}`;

    const teamIds: string[] = [];
    for (const t of teamDefs) {
      const [row] = await tx<{ id: string }[]>`INSERT INTO teams (tenant_id, name, email) VALUES (${tenantId}, ${t.name}, ${t.email}) RETURNING id`;
      teamIds.push(row!.id);
      await tx`INSERT INTO team_members ${tx(t.members.map((m, i) => ({ tenant_id: tenantId, team_id: row!.id, identity_id: identityIds[m]!, is_lead: i === 0 })))}`;
    }

    const day = [["08:00", "12:00"], ["13:00", "18:00"]];
    const [cal] = await tx<{ id: string }[]>`
      INSERT INTO business_calendars (tenant_id, name, timezone, hours)
      VALUES (${tenantId}, 'Comercial Brasil', 'America/Sao_Paulo',
              ${tx.json({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: [], sun: [] })}) RETURNING id`;
    await tx`INSERT INTO calendar_holidays ${tx(holidays.map(([d, n]) => ({ tenant_id: tenantId, calendar_id: cal!.id, day: d, name: n })))}`;
    const [cal247] = await tx<{ id: string }[]>`
      INSERT INTO business_calendars (tenant_id, name, timezone, hours)
      VALUES (${tenantId}, '24x7', 'America/Sao_Paulo', ${tx.json(Object.fromEntries(
        ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["00:00", "24:00"]]])))}) RETURNING id`;

    const policies: Record<string, { id: string; targets: Record<string, readonly [number, number]> }> = {};
    for (const [name, calId, targets, isDefault] of [
      ["Padrão (horário comercial)", cal!.id, slaStandard, true],
      ["Premium 24x7", cal247!.id, slaPremium, false],
    ] as const) {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO sla_policies (tenant_id, name, calendar_id, is_default) VALUES (${tenantId}, ${name}, ${calId}, ${isDefault}) RETURNING id`;
      await tx`INSERT INTO sla_targets ${tx(Object.entries(targets).map(([priority, [fr, res]]) => ({
        tenant_id: tenantId, sla_policy_id: row!.id, priority, first_response_minutes: fr, resolution_minutes: res,
      })))}`;
      policies[isDefault ? "standard" : "premium"] = { id: row!.id, targets };
    }

    const categories: { id: string; team: string; priority: string; subjects: string[] }[] = [];
    for (const [i, [name, team, priority, subjects]] of categoryDefs.entries()) {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO service_categories (tenant_id, name, default_team_id, default_priority, sort_order)
        VALUES (${tenantId}, ${name}, ${teamIds[team]!}, ${priority}, ${i}) RETURNING id`;
      categories.push({ id: row!.id, team: teamIds[team]!, priority, subjects });
    }

    const clients: { id: string; contacts: string[]; contractId: string; rate: string; policy: string }[] = [];
    for (const [i, c] of clientDefs.entries()) {
      const [org] = await tx<{ id: string }[]>`
        INSERT INTO client_orgs (tenant_id, name, legal_name, domain, tax_id, tier, external_ref, account_manager_id)
        VALUES (${tenantId}, ${c.name}, ${c.name + " Ltda."}, ${c.domain}, ${c.tax}, ${c.tier}, ${"C" + String(i + 1).padStart(5, "0")}, ${identityIds[1]!})
        RETURNING id`;
      const contactRows = await tx<{ id: string }[]>`INSERT INTO client_contacts ${tx(c.contacts.map((n, j) => ({
        tenant_id: tenantId, client_org_id: org!.id, name: n, is_vip: j === 0,
        email: `${n.split(" ")[0]!.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()}@${c.domain}`,
        job_title: j === 0 ? "Gerente de TI" : "Analista",
      })))} RETURNING id`;
      const premium = c.tier === "gold";
      const rate = c.contract === "time_and_materials" ? "220.00" : "180.00";
      const [ct] = await tx<{ id: string }[]>`
        INSERT INTO contracts (tenant_id, client_org_id, code, name, type, status, starts_on, sla_policy_id,
                               billing_period, hours_included, rollover_hours, recurring_fee, hourly_rate, overage_rate)
        VALUES (${tenantId}, ${org!.id}, ${"CT-2026-" + String(i + 1).padStart(3, "0")},
                ${c.contract === "support_plan" ? "Plano de suporte" : c.contract === "fixed_fee" ? "Sustentação mensal" : c.contract === "time_and_materials" ? "Horas avulsas" : "Banco de horas"},
                ${c.contract}, 'active', '2026-01-01', ${premium ? policies.premium!.id : policies.standard!.id},
                'monthly', ${c.contract === "time_and_materials" ? null : premium ? "40" : "20"}, ${c.contract === "hours_bank"},
                ${c.contract === "time_and_materials" ? null : premium ? "7200.00" : "3600.00"}, ${rate}, ${"240.00"})
        RETURNING id`;
      clients.push({ id: org!.id, contacts: contactRows.map((r) => r.id), contractId: ct!.id, rate, policy: premium ? "premium" : "standard" });
    }

    for (const [title, body, cat] of kbDefs) {
      await tx`INSERT INTO kb_articles (tenant_id, title, body, notes, status, visibility, category_id, author_id, published_at)
               VALUES (${tenantId}, ${title}, ${body}, ${body}, 'published', 'internal', ${categories[cat]!.id}, ${identityIds[2]!}, now())`;
    }
    return { teamIds, policies, categories, clients };
  });

  // Chamados em lotes: transações curtas, bom para volume grande.
  const technicians = [3, 4, 5, 6, 7].map((i) => identityIds[i]!);
  const BATCH = 500;
  let created = 0;
  for (let start = 0; start < ticketCount; start += BATCH) {
    const size = Math.min(BATCH, ticketCount - start);
    await inTenant(tenantId, async (tx) => {
      const ticketRows = [];
      const meta: { createdAt: number; resolvedAt: number | null; client: (typeof ids.clients)[number]; contact: string; assignee: string | null; status: string; priority: string }[] = [];
      for (let k = 0; k < size; k++) {
        // Distribuição: mais chamados recentes que antigos.
        const ageDays = Math.pow(rand(), 1.6) * 120;
        const createdAt = NOW - ageDays * DAY - int(0, 600) * 60_000;
        const cat = weighted(ids.categories.map((c, i) => [c, [6, 4, 3, 3, 5, 1, 3, 2, 2, 4][i] ?? 1] as const));
        const client = weighted(ids.clients.map((c, i) => [c, [5, 4, 3, 3, 1, 2][i] ?? 1] as const));
        const contact = pick(client.contacts);
        const priority = rand() < 0.6 ? cat.priority : pick(["critical", "high", "medium", "low"] as const);
        const ageH = (NOW - createdAt) / 3_600_000;
        const status = ageH < 24 ? weighted([["new", 4], ["open", 5], ["pending_customer", 1]] as const)
          : ageH < 24 * 7 ? weighted([["open", 4], ["pending_customer", 2], ["pending_vendor", 1], ["on_hold", 1], ["resolved", 4], ["cancelled", 0.3]] as const)
          : weighted([["closed", 12], ["resolved", 2], ["open", 0.6], ["cancelled", 0.5]] as const);
        const done = ["resolved", "closed"].includes(status);
        const [frMin, resMin] = ids.policies[client.policy]!.targets[priority]!;
        // SLA aproximado em tempo corrido para a demo; o motor de SLA da API usa o calendário.
        const firstDue = createdAt + frMin * 60_000 * 2;
        const resDue = createdAt + resMin * 60_000 * 2;
        const responded = status === "new" ? null : createdAt + int(5, frMin * 3) * 60_000;
        const resolvedAt = done ? createdAt + int(Math.floor(resMin / 4), resMin * 3) * 60_000 : null;
        const assignee = status === "new" ? null : pick(technicians);
        const iso = (t: number | null) => (t === null ? null : new Date(Math.min(t, NOW)).toISOString());
        ticketRows.push({
          tenant_id: tenantId, type: cat.subjects[0]!.startsWith("Criar") ? "service_request" : weighted([["incident", 7], ["service_request", 2], ["question", 1]] as const),
          status, priority, channel: weighted([["email", 5], ["portal", 4], ["phone", 2], ["whatsapp", 1]] as const),
          subject: pick(cat.subjects), description: "Cliente relata o problema abaixo. Ambiente de produção.",
          client_org_id: client.id, contact_id: contact, assignee_id: assignee,
          team_id: cat.team, category_id: cat.id, contract_id: client.contractId, sla_policy_id: ids.policies[client.policy]!.id,
          first_response_due_at: iso(firstDue), resolution_due_at: iso(resDue),
          first_responded_at: iso(responded), resolved_at: iso(resolvedAt),
          closed_at: status === "closed" ? iso((resolvedAt ?? createdAt) + 2 * DAY) : null,
          first_response_breached: responded !== null ? responded > firstDue : NOW > firstDue,
          resolution_breached: resolvedAt !== null ? resolvedAt > resDue : NOW > resDue && !["cancelled"].includes(status),
          csat_score: status === "closed" && rand() < 0.5 ? weighted([[5, 6], [4, 3], [3, 1], [2, 0.4], [1, 0.2]] as const) : null,
          tags: rand() < 0.3 ? [pick(["sap-b1", "urgente-cliente", "recorrente", "pos-upgrade", "fechamento-mes"])] : [],
          created_by_type: "contact", created_by_id: contact,
          created_at: new Date(createdAt).toISOString(), updated_at: iso(resolvedAt ?? responded ?? createdAt),
        });
        meta.push({ createdAt, resolvedAt, client, contact, assignee, status, priority });
      }
      // ORDER BY created_at: números sobem junto com a data, como seria na vida real.
      ticketRows.sort((a, b) => a.created_at.localeCompare(b.created_at));
      meta.sort((a, b) => a.createdAt - b.createdAt);
      const inserted = await tx<{ id: string }[]>`INSERT INTO tickets ${tx(ticketRows)} RETURNING id`;
      // Chamados nascem prontos aqui: o tempo por status vem das datas de resposta, resolução e fechamento.
      await tx`SELECT ticket_spans_rebuild(id) FROM tickets WHERE id = ANY(${inserted.map((x) => x.id)}::uuid[])`;

      const messages = [];
      const times = [];
      const audits = [];
      for (const [k, t] of inserted.entries()) {
        const m = meta[k]!;
        audits.push({ tenant_id: tenantId, actor_type: "contact", actor_id: m.contact, action: "ticket.created", target_type: "ticket", target_id: t.id, created_at: new Date(m.createdAt).toISOString() });
        if (m.status === "new") continue;
        const steps = m.resolvedAt ? replies.length : int(1, 3);
        for (let s = 0; s < steps; s++) {
          const at = Math.min(NOW, m.createdAt + (s + 1) * int(20, 240) * 60_000);
          const fromContact = s === 2 || s === 5;
          messages.push({ tenant_id: tenantId, ticket_id: t.id, visibility: "public", author_type: fromContact ? "contact" : "user",
            author_id: fromContact ? m.contact : m.assignee, body: replies[s]!, created_at: new Date(at).toISOString() });
        }
        if (rand() < 0.4) {
          messages.push({ tenant_id: tenantId, ticket_id: t.id, visibility: "internal", author_type: "user", author_id: m.assignee,
            body: pick(internalNotes), created_at: new Date(Math.min(NOW, m.createdAt + 30 * 60_000)).toISOString() });
        }
        const person = people[technicians.indexOf(m.assignee!) + 3]!;
        for (let e = 0; e < (m.resolvedAt ? int(1, 3) : int(0, 1)); e++) {
          times.push({ tenant_id: tenantId, identity_id: m.assignee, ticket_id: t.id, client_org_id: m.client.id, contract_id: m.client.contractId,
            work_date: new Date(m.createdAt + e * DAY).toISOString().slice(0, 10), minutes: pick([15, 30, 45, 60, 90, 120]),
            billable: rand() < 0.85, description: "Análise e atendimento", cost_rate: person.cost, bill_rate: m.client.rate });
        }
      }
      for (let i = 0; i < messages.length; i += 2000) await tx`INSERT INTO ticket_messages ${tx(messages.slice(i, i + 2000))}`;
      for (let i = 0; i < times.length; i += 2000) await tx`INSERT INTO time_entries ${tx(times.slice(i, i + 2000))}`;
      for (let i = 0; i < audits.length; i += 2000) await tx`INSERT INTO audit_events ${tx(audits.slice(i, i + 2000))}`;
    });
    created += size;
    if (ticketCount > BATCH) process.stdout.write(`\r  chamados: ${created}/${ticketCount}`);
  }
  if (ticketCount > BATCH) process.stdout.write("\n");

  await inTenant(tenantId, (tx) => tx`
    INSERT INTO audit_events (tenant_id, actor_type, action, target_type, target_id, metadata)
    VALUES (${tenantId}, 'system', 'tenant.seeded', 'tenant', ${tenantId}, ${tx.json({ tickets: ticketCount })})`);

  console.log(`Demo criada: organização "${slug}" com ${ticketCount} chamados, ${clientDefs.length} clientes e ${people.length} usuários.`);
  console.log(`Login: ${adminEmail}  (demais usuários: ${people.slice(1).map((p) => p.email.split("@")[0]).join(", ")}@demo.axion.local)`);
  if (!process.env.SEED_PASSWORD) console.log(`Senha (todos os usuários da demo): ${password}`);
} finally {
  await sql.end();
}
