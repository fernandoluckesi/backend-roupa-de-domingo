# Artes de impressão

Gera os PNGs de impressão das estampas, a partir das frases do catálogo.

Os arquivos gerados vão para `frontend/public/designs`. São esses que a equipe usa na produção: DTF, sublimação ou DTG. Os mockups do site ficam em `frontend/public/products`.

## Como rodar

Rode a partir de uma pasta temporária que tenha:
- o pacote `@resvg/resvg-js` instalado;
- as fontes de `fonts.js` copiadas para `fonts/`. Os arquivos e as licenças ficam em
  `frontend/scripts/brand/fonts`.

## Tipografia das estampas

A mesma em todas as artes, como marca registrada da loja (`fonts.js`). Todas são Google Fonts com
licença SIL OFL, que libera o uso comercial (a Permanent Marker é Apache 2.0, também liberada).

| Uso | Fonte | Onde |
| --- | ----- | ---- |
| Frase principal | Londrina Solid, em maiúsculas | `lines` |
| Frase de baixo, que fecha a piada | Lobster Two, em minúsculas (convertidas no script) | `small` |
| Texto corrido da estampa-lista | Space Grotesk Medium | `items` |
| Legenda de meme com personagem | Bangers | `caption` |

A frase de baixo tem 105% da altura da frase principal e as duas mudam de tamanho juntas. O
`text-block.js` testa várias quebras de linha (da frase de baixo e, se deixar a letra pelo menos 12%
maior, também da frase principal) e fica com a que deixa a estampa maior na proporção `textAspect` do
tipo no `catalog.json`. A arte impressa e as fotos usam a mesma proporção, então a quebra é igual nas duas.

## Estilos das frases e assinatura da marca

Cada frase escolhe um estilo tipográfico no campo `style` do `catalog.json` (`styles.js`), para a
coleção não ter cara de modelo único. Sem `style`, vale o `classic`.

| Estilo | Visual |
| ------ | ------ |
| `classic` | Londrina Solid + linha de apoio em Lobster Two (`text-block.js`) |
| `poster` | Anton condensada; cada linha cresce até a largura das outras, como cartaz; apoio pequeno em Space Grotesk espaçada |
| `stack` | Kanit Black em minúsculas; a linha de apoio fecha a piada em itálico, na cor de destaque |
| `marker` | Permanent Marker (pincel), levemente inclinada |

Cor de destaque: verde-limão da logo em peça escura; em peça clara, a própria tinta.

Toda estampa leva embaixo, pequena, a assinatura da marca (`signature.js`): "Roupa de Domingo" em
Archivo Black e "ESTAMPAS SEM ANESTESIA" em Space Grotesk espaçada na mesma largura, como na logo.
Em peça escura sai nas cores da logo (off-white e limão); em peça clara, na cor da tinta.

A Kanit é declarada pela família tipográfica ("Kanit" com `font-weight="900"`): pelo nome
"Kanit Black" o resvg não encontra a fonte e cai em outra sem avisar.

O Space Grotesk é um arquivo estático (`SpaceGrotesk-Medium.ttf`, do pacote `@fontsource`): com a
fonte variável o resvg ignora o peso e desenha a versão fina. A família gravada no arquivo é
"Space Grotesk Light Medium", e é esse o nome usado em `fonts.js`.

| Arquivo | Função |
| ------- | ------ |
| `catalog.json` | Frases de cada produto e tamanho do arquivo por tipo |
| `render.js <saída>` | Gera os PNGs das artes usados no site (`frontend/public/designs`) |
| `print-arts.js <saída>` | Exporta as artes de impressão em 300 DPI, por tipo de peça |

## Artes para impressão (produção)

`print-arts.js <pasta de saída>` exporta as artes prontas para mandar ao fornecedor: PNG com fundo
transparente, 300 DPI gravado no arquivo e no tamanho real da estampa. A composição é a mesma do
`render.js` (e das fotos do site); muda só a resolução, porque a arte é vetorial.

| Pasta | Peças | Tamanho real | Pixels |
| ----- | ----- | ------------ | ------ |
| `camisetas-e-oversized` | camiseta de algodão e oversized | 21 × 28 cm (dentro do A4) | 2480 × 3307 |
| `moletons` | gola careca | 21 × 28 cm (dentro do A4) | 2480 × 3307 |
| `canecas` | todos os modelos (a frase sai dos dois lados) | 22,9 × 8,9 cm | 2700 × 1050 |

Cada frase tem duas versões: `<frase>--para-peca-clara.png` (tinta escura: camiseta branca,
oversized, moletom cinza ou branco, caneca branca, de coração e mágica) e
`<frase>--para-peca-escura.png` (tinta clara, com o verde-limão da marca: camiseta e moletom
pretos, caneca preta e térmica). A caneca mágica fica preta
fria e mostra a estampa sobre o branco quando esquenta, por isso usa a versão para peça clara.

As artes ficam no repositório de docs, em `catalog/print-arts`. Gere de novo sempre que mudar uma
frase ou o visual das estampas.

## Mockups do site

`mockup.js <pasta de saída> [slug...]` gera as fotos de produto das peças do fornecedor a partir das
fotos-base em `bases/` (1000×1000, fundo branco, sem estampa; vieram do catálogo do fornecedor, com as
cores extras recoloridas). Cada entrada do `catalog.json` gera todas as versões vendidas da estampa:

| Entrada | Arquivos gerados |
| ------- | ---------------- |
| `camiseta-<frase>` | `oversized-<frase>` |
| `caneca-<frase>` | `caneca-<frase>-<branca\|preta\|magica\|termica\|coracao>` |

Sem slugs, gera tudo. Precisa também do pacote `pngjs`. Os produtos, as cores e os preços dessas
versões são montados no fim de `prisma/catalog.ts` (linha do fornecedor).

Depois de gerar as fotos de novo, atualize `IMAGE_VERSION` em `prisma/catalog.ts` (data da
geração). As fotos ficam em cache no Cloudflare e no navegador com o mesmo nome de arquivo; a versão
muda a URL (`?v=...`) e força o download da foto nova.

A saída é PNG. Converta para JPG (qualidade ~85) antes do commit, por exemplo com
`sips -s format jpeg` no macOS, e apague os PNGs.

## Fotos das camisetas com modelo

`model-mockup.js <pasta models> <saída> [slug...]` gera as fotos das camisetas a partir de
`frontend/src/assets/models` (`male.jpeg` e `female.jpeg`: o mesmo modelo de camiseta branca e
preta, lado a lado, com a estampa "ESTOU BEM" de exemplo). Ele apaga a estampa de exemplo,
aplica a frase no mesmo tamanho e separa cada cor numa foto quadrada:
`<slug>-<m|f>-<preta|branca>.png`.

`prisma/catalog.ts` escolhe as fotos pelo gênero: masculina usa `m`, feminina usa `f` e
unissex usa as duas. Se trocar as fotos-base, ajuste as coordenadas em `MODELS`.

## Fotos dos moletons com modelo

`sweatshirt-model-mockup.js <pasta models> <saída> [slug...]` gera as fotos dos moletons gola
careca a partir de `frontend/src/assets/models/moletom-male.png` (modelo com moletom cinza e uma
estampa de exemplo). Para cada `moletom-<frase>` do `catalog.json` ele:

- apaga a estampa de exemplo (interpola as bordas da área e devolve a trama do tecido, copiada de
  uma faixa limpa da barriga);
- acha o moletom na foto e troca o cinza por preto e branco, mantendo luz, sombra e dobras;
- aplica a frase como nas outras fotos (`fabric-blend.js`);
- completa as laterais com a cor do fundo, para a foto ficar quadrada (2000×2000).

Saída: `moletom-gola-careca-<frase>-m-<cinza|preta|branca>.png`. O centro 4:5 do quadrado é a foto
original inteira; é o recorte que os posts do Instagram usam. As coordenadas (área apagada, área da
estampa, relógio que fica fora da troca de cor) ficam em `MODELS`. Para incluir uma modelo feminina,
adicione `moletom-female.png` com as coordenadas dela em `MODELS` (chave `f`) e acrescente `"f"` em
`SWEATSHIRT_MODELS` no `prisma/catalog.ts`.

## Estampa-lista (várias frases)

Uma entrada com `"layout": "list"` e `items` (ex.: "As 13 melhores frases já ditas") usa o
`list-layout.js`. O título vem de `lines` e o subtítulo de `small`; as frases são numeradas e
alinhadas à esquerda. O script testa várias larguras de quebra de linha e fica com a que deixa a
letra maior na área. A área é a `listArea` do tipo (arte de impressão) e `listArt`/`listErase`
nas fotos (`mockup.js` e `model-mockup.js`).

## Estampa desenhada (imagem)

Uma entrada com `"layout": "image"` e `image` (ex.: "Eu prefiro morrer do que perder a vida!") usa o
`image-layout.js`. O desenho fica em `images/`, em PNG com fundo branco. Ele é tratado como arte de uma
cor só: o branco vira transparente e o traço recebe a cor da tinta (escura em peça clara, clara em
peça escura). Usa a mesma área alta da estampa-lista (`listArea` / `listArt`) e precisa do pacote `pngjs`.

A legenda dos memes usa sempre a fonte padrão de meme (Bangers). Se o desenho já vem com texto,
`erase` apaga esses retângulos (em pixels do desenho) e `caption` escreve a legenda de novo:
`{ "lines": [...], "box": [x, y, largura, altura] }`, com a caixa também em pixels do desenho.

## Depois de mudar o catálogo

1. Atualize `prisma/catalog.ts` (produtos, variantes e imagens) e faça o commit.
2. O deploy roda `npm run catalog:sync`.
