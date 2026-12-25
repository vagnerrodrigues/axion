# ADR-037 — Citações com @ e e-mail de saída

## Decisão
- Citação é `@Nome completo` numa resposta ou nota do chamado, escrita por alguém da equipe. A API decide quem foi
  citado (só membro ativo da equipe do tenant; nunca cliente, nem o próprio autor). `mentionIds` só desempata homônimos.
- Na mesma transação da mensagem: aviso no app (`notifications`) e linha na fila `email_outbox` (RLS).
- O envio é um worker na própria API (como o Flow), via SMTP (`nodemailer`) configurado por variável de ambiente.
  Citações pendentes da mesma pessoa saem num e-mail só (janela `MAIL_GROUP_SECONDS`, padrão 60 s).
- Falha no envio: nova tentativa em 1, 4, 9, 16 e 25 minutos; depois `failed`.
- Sem SMTP configurado nada entra na fila (ligar depois não dispara avisos antigos).

## Consequências
- O e-mail leva um trecho (até 300 caracteres) da mensagem, inclusive de nota interna: sai do AXION para a caixa da
  pessoa. `MAIL_EXCERPT=off` manda só o link.
- A fila serve para os próximos e-mails (convite, redefinição de senha, resposta ao cliente): basta um novo `kind`.
- Ainda não há preferência por pessoa para desligar o e-mail, nem citação em problemas, mudanças ou tarefas do Flow.
