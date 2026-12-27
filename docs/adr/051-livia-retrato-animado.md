# ADR-051: Lívia como retrato animado (substitui o humanoide 3D)

**Contexto.** A identidade da assistente passa a ser a da imagem de referência: mulher, cabelo azul, uniforme
BLUE OCEAN, de frente para a câmera. O modelo 3D anterior não reproduzia esse rosto.

**Decisão.** Recorte da própria imagem (`public/livia/portrait.webp`, fundo removido) animado num único shader
(`lib/livia-portrait`): piscada, olhar, sobrancelhas, sorriso, boca pelo áudio real, cabeça e respiração.
Fundo e anel são DOM/CSS. O tema `livia` é o padrão; `humanoid` gravado vale como `livia`.

**Limites.** É deformação 2D: movimentos de cabeça são pequenos de propósito. Os formatos da boca são
estimados pelo texto falado. A nitidez é a da imagem de 960 × 941: um original maior melhora.
O logotipo está na imagem e aparece para todas as organizações; antes de vender a mais de uma empresa,
separar o logotipo numa camada por organização.
