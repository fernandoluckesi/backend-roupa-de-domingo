// Gera as fotos do moletom gola careca com modelo, uma por cor (cinza, preta e branca).
//
// A foto-base (frontend/src/assets/models/<male|female>-moletom.png) mostra o modelo com um moletom cinza
// e uma estampa de exemplo. Para cada moletom do catalog.json o script:
// - apaga a estampa de exemplo: a area e refeita interpolando as quatro bordas (sem a estampa) e
//   recebe de volta a trama do tecido, copiada de uma faixa limpa da propria foto;
// - acha o moletom na foto (preenchimento a partir de pontos dentro da peca, por cor) e troca o
//   cinza por preto ou branco mantendo luz, sombra e dobras;
// - aplica a frase com a mesma tipografia das artes (fabric-blend.js acompanha as dobras);
// - completa as laterais com a cor do fundo para a foto ficar quadrada (2000x2000), como no site.
//
// Uso: node sweatshirt-model-mockup.js <pasta models> <pasta de saida> [slug...]
// Saida: moletom-gola-careca-<frase>-<m|f>-<cinza|preta|branca>.png (converta para JPG, ver README).
// O recorte 4:5 do centro do quadrado e exatamente a foto original (usado nos posts do Instagram).
const fs = require("fs");
const path = require("path");
const { Resvg } = require("@resvg/resvg-js");
const { FONTS, FONT_FILES } = require("./fonts");
const { PNG } = require("pngjs");
const { fitList } = require("./list-layout");
const { textBlock: textBlockSvg, textAspect } = require("./text-block");
const { imageBlock } = require("./image-layout");
const { blendPrint } = require("./fabric-blend");

const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "catalog.json"), "utf8"));
const [modelsDir, outDir, ...slugs] = process.argv.slice(2);
const only = new Set(slugs);
fs.mkdirSync(outDir, { recursive: true });

const INK = { dark: "#141414", light: "#F5F5F0" };
const ACCENT = { dark: "#141414", light: "#D9FF3F" };
const OUT = 2000;

/**
 * Coordenadas na foto-base:
 * - erase: [x, y, w, h] que cobre a estampa de exemplo (com folga);
 * - texture: faixas limpas do tecido (sem estampa nem costura), de onde vem a trama;
 * - seeds: pontos dentro do moletom (inicio do preenchimento que acha a peca);
 * - exclude: poligonos que nao sao moletom mesmo com cor parecida (relogio);
 * - art / listArt / maxScale: area da frase e da estampa alta (lista, desenho), na mesma
 *   proporcao das fotos do mockup.js (moletom), ajustadas ao peito do modelo.
 */
const MODELS = {
  m: {
    // Foto com o rosto natural do modelo; corpo 4 px a direita (e 1 px acima no peito) da foto anterior
    file: "male-moletom.png",
    erase: [376, 551, 384, 504],
    texture: [[376, 1060, 384, 68], [404, 502, 340, 50]],
    seeds: [[304, 800], [854, 800], [564, 1100], [204, 900], [564, 470], [564, 800]],
    exclude: [[[799, 1203], [807, 1192], [864, 1194], [876, 1201], [888, 1213], [893, 1252], [876, 1275], [799, 1275]]],
    art: [405, 577, 320, 288],
    listArt: [384, 556, 362, 485],
    maxScale: 0.247,
  },
};

/**
 * Cores do moletom. tone(L, mean): luz do cinza original -> luz da nova cor (a diferenca para a
 * media vira sombra/brilho). ink: tinta escura em peca clara e clara em peca escura.
 */
const COLORS = {
  cinza: { ink: "dark" },
  preta: { ink: "light", tone: (L, mean) => [30 + (L - mean) * 0.3, 1, 1.03] },
  branca: { ink: "dark", tone: (L, mean) => [247 + (L - mean) * 0.55, 1, 0.995] },
};

const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const render = (svg) =>
  new Resvg(svg, { font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: FONTS.HEADLINE } });

function bbox(inner) {
  const W = 6000;
  const b = render(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}"><g transform="translate(${W / 2},500)">${inner}</g></svg>`).getBBox();
  return { x: b.x - W / 2, y: b.y - 500, width: b.width, height: b.height };
}

function placeBlock(inner, [ax, ay, aw, ah], maxScale) {
  const b = bbox(inner);
  const s = Math.min(aw / b.width, ah / b.height, maxScale);
  const tx = ax + aw / 2 - (b.x + b.width / 2) * s;
  const ty = ay + ah / 2 - (b.y + b.height / 2) * s;
  return `<g transform="translate(${tx},${ty}) scale(${s})">${inner}</g>`;
}

/** Media movel (caixa) de raio r ao longo de um vetor. */
function smooth1d(v, r) {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0, n = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      if (j >= 0 && j < v.length) { s += v[j]; n++; }
    }
    out[i] = s / n;
  }
  return out;
}

/** Gerador pseudo-aleatorio com semente (mulberry32): a mesma foto sai igual a cada execucao. */
function random(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Media movel (caixa) 2D de raio r sobre uma grade w x h (bordas repetidas). */
function boxBlur2d(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[y * w + clamp(x + k, 0, w - 1)];
    tmp[y * w + x] = s / (2 * r + 1);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[clamp(y + k, 0, h - 1) * w + x];
    out[y * w + x] = s / (2 * r + 1);
  }
  return out;
}

// Retalhos da trama: lado, passo da grade (a sobra entre vizinhos e misturada) e raio do que conta
// como "luz do tecido" (o que fica abaixo dele e a trama amassada do moletom)
const PATCH = 48, STEP = 28, DETAIL_R = 12;

/**
 * Apaga a estampa de exemplo (no lugar).
 * - Luz e sombra: superficie de Coons, interpolando as quatro bordas da area (medias largas, sem
 *   a trama, para nao virar risco).
 * - Trama: retalhos sorteados das faixas limpas (texture), misturados com borda suave. Sorteio em
 *   vez de repeticao: repetir a mesma faixa deixava listras horizontais no peito.
 */
function eraseSample(d, W, model) {
  const [x0, y0, w, h] = model.erase;
  const x1 = x0 + w, y1 = y0 + h;
  const get = (x, y, c) => d[(y * W + x) * 4 + c];
  const DEPTH = 8;
  const edge = (fn, n) =>
    [0, 1, 2].map((c) =>
      smooth1d(
        Float32Array.from({ length: n }, (_, i) => {
          let s = 0;
          for (let k = 1; k <= DEPTH; k++) s += fn(i, k, c);
          return s / DEPTH;
        }),
        16,
      ),
    );
  const top = edge((i, k, c) => get(x0 + i, y0 - k, c), w);
  const bottom = edge((i, k, c) => get(x0 + i, y1 - 1 + k, c), w);
  const left = edge((i, k, c) => get(x0 - k, y0 + i, c), h);
  const right = edge((i, k, c) => get(x1 - 1 + k, y0 + i, c), h);

  // Trama de cada faixa limpa: luz menos a media larga
  const sources = model.texture.map(([tx, ty, tw, th]) => {
    const L = new Float32Array(tw * th);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const i = ((ty + y) * W + tx + x) * 4;
      L[y * tw + x] = lum(d[i], d[i + 1], d[i + 2]);
    }
    const low = boxBlur2d(L, tw, th, DETAIL_R);
    return { tw, th, detail: L.map((v, i) => v - low[i]) };
  });

  // Retalhos sorteados numa grade, com janela cosseno; a soma e normalizada pela raiz da soma dos
  // pesos ao quadrado para a trama manter o contraste original onde os retalhos se sobrepoem
  const acc = new Float32Array(w * h), wsq = new Float32Array(w * h);
  const win = Float32Array.from({ length: PATCH }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / PATCH));
  const rnd = random(20261214);
  for (let gy = -PATCH / 2; gy < h; gy += STEP) for (let gx = -PATCH / 2; gx < w; gx += STEP) {
    const src = sources[Math.floor(rnd() * sources.length)];
    const sx = Math.floor(rnd() * (src.tw - PATCH)), sy = Math.floor(rnd() * (src.th - PATCH));
    for (let py = 0; py < PATCH; py++) {
      const y = gy + py;
      if (y < 0 || y >= h) continue;
      for (let px = 0; px < PATCH; px++) {
        const x = gx + px;
        if (x < 0 || x >= w) continue;
        const wt = win[px] * win[py];
        acc[y * w + x] += wt * src.detail[(sy + py) * src.tw + sx + px];
        wsq[y * w + x] += wt * wt;
      }
    }
  }

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const t = wsq[y * w + x] > 0 ? acc[y * w + x] / Math.sqrt(wsq[y * w + x]) : 0;
      const i = ((y0 + y) * W + x0 + x) * 4;
      for (let c = 0; c < 3; c++) {
        const corner =
          (1 - u) * (1 - v) * top[c][0] + u * (1 - v) * top[c][w - 1] + (1 - u) * v * bottom[c][0] + u * v * bottom[c][w - 1];
        const val = (1 - v) * top[c][x] + v * bottom[c][x] + (1 - u) * left[c][y] + u * right[c][y] - corner;
        d[i + c] = clamp(Math.round(val + t), 0, 255);
      }
    }
  }
}

/** Ponto dentro do poligono (par-impar). */
function inside(poly, x, y) {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) r = !r;
  }
  return r;
}

/** Mascara do moletom (0..1 por pixel): cinza sem saturacao a partir das sementes, sem buracos. */
function garmentMask(d, W, H, model) {
  const ok = (i) => {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    const L = lum(r, g, b);
    return L < 199 && L > 40 && Math.max(r, g, b) - Math.min(r, g, b) < 22;
  };
  const m = new Uint8Array(W * H);
  const fill = (mask, seeds, test) => {
    const q = [];
    for (const i of seeds) if (!mask[i] && test(i)) { mask[i] = 1; q.push(i); }
    while (q.length) {
      const i = q.pop();
      const x = i % W;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j < 0 || j >= W * H || mask[j] || !test(j)) continue;
        mask[j] = 1;
        q.push(j);
      }
    }
  };
  fill(m, model.seeds.map(([x, y]) => y * W + x), ok);
  // Fechamento (dilata e erode 5 px): pega os pontos de brilho na borda das mangas, que passam
  // do limite de luz e encostam no fundo. So entra pixel sem cor de pele.
  const grey = (i) => {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    return Math.max(r, g, b) - Math.min(r, g, b) < 22;
  };
  const near = (src, r, want) => {
    // want=1: algum vizinho marcado (dilatar); want=0: algum vizinho desmarcado (erodir)
    const tmp = new Uint8Array(W * H), out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let hit = 0;
      for (let k = -r; k <= r && !hit; k++) { const xx = x + k; if (xx >= 0 && xx < W && src[y * W + xx] === want) hit = 1; }
      tmp[y * W + x] = hit;
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let hit = 0;
      for (let k = -r; k <= r && !hit; k++) { const yy = y + k; if (yy >= 0 && yy < H && tmp[yy * W + x]) hit = 1; }
      out[y * W + x] = want ? hit : hit ? 0 : 1;
    }
    return out;
  };
  const closed = near(near(m, 5, 1), 5, 0);
  for (let i = 0; i < W * H; i++) if (closed[i] && !m[i] && grey(i)) m[i] = 1;
  // Buracos (sombras fundas, costuras escuras): tudo que nao alcanca a borda da foto sem
  // atravessar o moletom faz parte dele
  const outside = new Uint8Array(W * H);
  const border = [];
  for (let x = 0; x < W; x++) border.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) border.push(y * W, y * W + W - 1);
  fill(outside, border, (i) => !m[i]);
  for (let i = 0; i < W * H; i++) if (!outside[i]) m[i] = 1;
  for (const poly of model.exclude) {
    const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
    for (let y = Math.min(...ys); y <= Math.max(...ys); y++)
      for (let x = Math.min(...xs); x <= Math.max(...xs); x++) if (inside(poly, x + 0.5, y + 0.5)) m[y * W + x] = 0;
  }
  // Borda suave (1 px) para a troca de cor nao deixar serrilhado
  const a = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < H && xx >= 0 && xx < W) { s += m[yy * W + xx]; n++; }
    }
    a[y * W + x] = s / n;
  }
  return a;
}

/** Foto limpa (sem estampa) em cada cor, quadrada e ampliada para OUT x OUT (RGBA). */
const baseCache = new Map();
function coloredBase(model, color) {
  const key = `${model.file}|${color}`;
  if (baseCache.has(key)) return baseCache.get(key);
  if (!model.clean) {
    const png = PNG.sync.read(fs.readFileSync(path.join(modelsDir, model.file)));
    const { width: W, height: H } = png;
    const d = Buffer.from(png.data);
    eraseSample(d, W, model);
    const alpha = garmentMask(d, W, H, model);
    let sum = 0, n = 0;
    for (let i = 0; i < W * H; i++) if (alpha[i] === 1) { sum += lum(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); n++; }
    Object.assign(model, { clean: d, alpha, mean: sum / n, W, H });
  }
  const { clean, alpha, mean, W, H } = model;
  const d = Buffer.from(clean);
  const tone = COLORS[color].tone;
  if (tone) {
    for (let i = 0; i < W * H; i++) {
      const a = alpha[i];
      if (!a) continue;
      const k = i * 4;
      const [v, gk, bk] = tone(lum(d[k], d[k + 1], d[k + 2]), mean);
      const rgb = [v, v * gk, v * bk];
      for (let c = 0; c < 3; c++) d[k + c] = clamp(Math.round(d[k + c] * (1 - a) + rgb[c] * a), 0, 255);
    }
  }
  // Quadrado: as laterais repetem a cor do fundo de cada linha (media das 12 colunas da ponta)
  const S = H, off = Math.round((S - W) / 2);
  const sq = new PNG({ width: S, height: S });
  for (let y = 0; y < S; y++) {
    const side = (x0) => [0, 1, 2].map((c) => {
      let s = 0;
      for (let x = x0; x < x0 + 12; x++) s += d[(y * W + x) * 4 + c];
      return s / 12;
    });
    const L = side(0), R = side(W - 12);
    for (let x = 0; x < S; x++) {
      const k = (y * S + x) * 4;
      const sx = x - off;
      if (sx >= 0 && sx < W) d.copy(sq.data, k, (y * W + sx) * 4, (y * W + sx) * 4 + 4);
      else for (let c = 0; c < 3; c++) sq.data[k + c] = Math.round(sx < 0 ? L[c] : R[c]);
      sq.data[k + 3] = 255;
    }
  }
  const b64 = PNG.sync.write(sq).toString("base64");
  const px = Buffer.from(
    render(`<svg xmlns="http://www.w3.org/2000/svg" width="${OUT}" height="${OUT}"><image href="data:image/png;base64,${b64}" width="${OUT}" height="${OUT}"/></svg>`).render().pixels,
  );
  const out = { px, off, S };
  baseCache.set(key, out);
  return out;
}

const textBlock = (p, ink, aspect) => textBlockSvg(p, INK[ink], bbox, aspect);

function photo(p, model, color) {
  const { ink } = COLORS[color];
  const { px, off, S } = coloredBase(model, color);
  const f = OUT / S;
  const tall = p.layout === "list" || p.layout === "image";
  const area = (tall ? model.listArt : model.art).slice();
  area[0] += off;
  const art =
    p.layout === "list"
      ? placeBlock(fitList(p, { ink: INK[ink], accent: ACCENT[ink] }, area, bbox).inner, area, Infinity)
      : p.layout === "image"
        ? placeBlock(imageBlock(p, INK[ink], bbox), area, Infinity)
        : placeBlock(textBlock(p, ink, textAspect(catalog, p)), area, model.maxScale);
  const overlay = render(`<svg xmlns="http://www.w3.org/2000/svg" width="${OUT}" height="${OUT}"><g transform="scale(${f})">${art}</g></svg>`).render().pixels;
  const pixels = Buffer.from(px);
  blendPrint(pixels, overlay, OUT, OUT, area.map((v) => v * f), ink === "dark" ? "light" : "dark", { scale: f });
  const png = new PNG({ width: OUT, height: OUT });
  pixels.copy(png.data);
  return PNG.sync.write(png);
}

let count = 0;
for (const p of catalog.products) {
  if (p.type !== "moletom" || (only.size && !only.has(p.slug))) continue;
  const key = p.slug.slice("moletom-".length);
  for (const [g, model] of Object.entries(MODELS)) {
    if (!fs.existsSync(path.join(modelsDir, model.file))) continue;
    for (const color of Object.keys(COLORS)) {
      const name = `moletom-gola-careca-${key}-${g}-${color}`;
      fs.writeFileSync(path.join(outDir, `${name}.png`), photo(p, model, color));
      count++;
    }
  }
}
console.log(`${count} fotos geradas em ${outDir}`);
