# ADR-001: Monólito modular

- Status: aceito (2026-12-17)

## Decisão

Um deploy, transações simples e fronteiras testáveis por domínio (apps/api/src/<domínio>). Módulos não acessam tabelas uns dos outros diretamente.

## Alternativa descartada

Microsserviços desde o início.

## Revisar quando

Um módulo precisar de escala ou disponibilidade próprias.
