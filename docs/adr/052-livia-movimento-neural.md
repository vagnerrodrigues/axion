# ADR-052: movimento natural da Lívia (campos neurais + comportamento sorteado)

**Contexto.** O retrato do ADR-051 piscava e falava, mas parecia uma foto. Precisava de cabeça, cabelo e
respiração independentes, sem trocar o rosto.

**Alternativas.** (A) camadas 2D recortadas à mão: não dá volume, a cabeça parece um adesivo. (B) modelo 3D
com rig: perde a identidade aprovada. (C) avatar neural em tempo real: exige GPU dedicada (a do servidor
está com o modelo de linguagem); serviço externo manda o áudio para fora e cobra por minuto.

**Decisão.** Usar o modelo neural **uma vez, fora de linha**: o LivePortrait (pesos MIT, sem os detectores
InsightFace, que não permitem uso comercial) gera a Lívia com giro de 8°, aceno de 7° e inclinação de 6° para
cada lado. Guardamos só o **campo de movimento** de cada pose (`public/livia/motion.png`, 27 KB). O navegador
combina os campos ao vivo sobre a foto original: nitidez e identidade iguais, sem vídeo e sem GPU no servidor.
Olhos, boca, sorriso, sobrancelhas e respiração continuam no shader. `lib/livia-portrait/motion.ts` sorteia
gestos, olhadas e piscadas por estado; nada é ciclo.

**Limites.** Ângulos pequenos por escolha. Sem mãos nem giro grande. O cabelo longo abaixo dos ombros quase não
se mexe. Boca continua estimada pelo texto.

**Para refazer os campos** (se a imagem mudar): compor o retrato sobre fundo liso, recortar o quadrado
(136, -12, 672), gerar as poses com o LivePortrait, medir o fluxo óptico (DIS) entre a pose e a neutra,
suavizar, zerar abaixo do queixo (y 505 a 655) e gravar 6 campos de 96×96 empilhados, R e G = 128 + d/40·127.
