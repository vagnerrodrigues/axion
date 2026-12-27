# ADR-049: temas do avatar da assistente

## Decisão (2026-12-27)
A identidade visual da assistente passa a ser escolhida: **globo** (padrão, ADR-048), **humanoide** (personagem 3D
restaurada), **aurora** (esfera de plasma) e **pulso** (anel de espectro e ondas). A escolha é por pessoa; a organização
define o padrão de quem não escolheu (Central da IA > Personalidade, só admin).

## Contrato
`components/avatar/types.ts`: todo tema recebe estado (`idle`, `listening`, `processing`, `speaking`, `executing`,
`alert`), áudio real, boca (só temas com rosto), rótulo e as faixas cobertas por controles. A tela de chamada usa só
`AssistantAvatar` e `AvatarMark`.

Tema novo: id em `lib/avatar/themes.ts` e `api/src/common/avatar-themes.ts`, componente em `components/avatar`,
miniatura em `AvatarMark.tsx` e textos `avatarThemes`. Não precisa de migração.

## Dados
Migração 0056: `identities.assistant_avatar` e `tenants.assistant_avatar` (NULL = herda). O banco valida o formato.

## Desempenho
Só o tema escolhido é baixado. Aurora e pulso são um shader cada, sem three.js, com os mesmos cuidados do globo:
teto de quadros, pausa fora da tela, resolução menor em aparelho modesto, quadro parado com movimento reduzido e
miniatura vetorial sem WebGL 2.

## Observação
O humanoide usa como textura a imagem de referência enviada pelo dono do produto. Antes de vender o AXION a
terceiros, confirmar o direito de uso dessa imagem.
