# ADR-038 · Perfil, preferências e avisos do solicitante

## Decisão
- Foto, tema e preferências de aviso são da **pessoa** (`identities`); telefone, cargo e empresa continuam na ficha de contato
  (`client_contacts`). Nenhum campo duplicado. Departamento não existe no modelo, então não aparece.
- O solicitante altera nome e telefone. E-mail (login), cargo e empresa são da equipe de atendimento; a API recusa (schema estrito).
- Foto: recorte quadrado e redução para 512 px no navegador; o servidor confere tipo, dimensões e tamanho pelos bytes
  (PNG/JPEG, até 1 MB) e guarda no mesmo armazenamento dos anexos. Cada pessoa só lê a própria.
- Avisos novos para quem pediu: chamado aberto em seu nome, resposta da equipe, mudança de status. Nota interna nunca gera aviso.
  Portal ligado por padrão; **e-mail desligado por padrão**, e marcado como indisponível sem SMTP.
- Sessões ativas: `sessions` passa a guardar navegador, IP e último uso (atualizado no máximo a cada 5 minutos).

## Fora desta etapa
Foto visível para a equipe nas conversas, SSO, e as mesmas telas para a equipe (que segue em Configurações).
