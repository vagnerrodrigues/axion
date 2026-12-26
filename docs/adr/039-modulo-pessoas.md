# ADR-039 — Módulo Pessoas: solicitantes e equipe

**Situação:** aceita.

A lista de Configurações > Pessoas misturava equipe e solicitantes. Agora tudo fica em **Pessoas**
(`/contacts`), com duas abas:

- **Solicitantes:** `client_contacts` (pessoa de uma empresa cliente), com o acesso ao portal.
- **Equipe** (admin e gestor): `memberships` com papel diferente de `requester`, com convite, papel, MFA e status.

Sem cadastro novo nem migração. Solicitante com conta e sem contato (convidado direto pelo convite de
equipe) aparece como "Sem empresa vinculada"; `POST /v1/contacts/link` liga a conta a uma empresa,
reaproveitando o contato de mesmo e-mail. A tela de equipe não oferece mais o papel solicitante no convite.

Fora do escopo: chamados abertos antes do vínculo continuam sem empresa.
