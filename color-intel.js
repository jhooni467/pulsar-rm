/* =========================================================
   COLOR INTELLIGENCE (Pulsar RM 1.06 · refinamiento visual)
   Analiza una portada y devuelve hasta tres colores representativos, no solo el dominante.
   Se usa para el color de portada de la app y para Borde Dinámico (un solo análisis por portada, guardado en caché).

   Cómo funciona:
   · Trabaja en OKLab (más parecido a como ve el ojo que RGB o HSL), sobre una miniatura de 64 × 64.
   · Cada píxel se ordena en «con color» o «neutro» (negro, blanco, gris): los neutros NO cuentan para el color
     principal, así un fondo negro o un marco blanco no distorsionan la elección.
   · Los píxeles con color se agrupan por tono. Cada grupo puntúa por su área, por lo vivo que es y por cuántas zonas
     de la portada (rejilla de 3 × 3) lo contienen: un color presente en varias zonas pesa más que una mancha aislada.
   · Los tonos poco saturados (pasteles, colores apagados) sí se detectan; un color apagado solo pierde frente a otro
     más representativo si este último ocupa una parte relevante de la portada.
   · Los colores 2 y 3 deben ser visualmente distintos del anterior (distancia en OKLab), aunque sean del mismo tono
     general: un azul oscuro y un azul claro cuentan como dos colores.
   · Si la portada es en blanco y negro o grises, se devuelve una paleta de grises (mono = true).
   No toca el DOM ni la reproducción: son funciones puras (ColorIntel.analyze) y de ayuda (ColorIntel.tune).
   ========================================================= */
const ColorIntel = (() => {
  const SIZE = 64;
  const CHROMA_MIN = 0.022;       // por debajo, el píxel se considera neutro (gris); así los tonos apagados (verdes grisáceos, beiges) sí cuentan
  const HUE_BINS = 36;            // 10° por casilla

  const toLinear = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const fromLinear = (v) => { v = Math.max(0, Math.min(1, v)); return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); };

  function rgbToOklab(r, g, b) {
    const lr = toLinear(r), lg = toLinear(g), lb = toLinear(b);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  function oklabToRgb(L, a, b) {
    const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
    const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
    const s = Math.pow(L - 0.0894841775 * a - 1.2914855480 * b, 3);
    return [
      fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
    ];
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    const l = (max + min) / 2;
    if (!d) return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    let h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [((h / 6) + 1) % 1, s, l];
  }

  function hslToRgb(h, s, l) {
    const k = (n) => (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
  }

  const hex = (rgb) => "#" + rgb.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("").toUpperCase();
  const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
  const labDist = (p, q) => Math.hypot(p[0] - q[0], (p[1] - q[1]), (p[2] - q[2]));

  // Convierte un color medio en OKLab a la ficha que usa la app
  function makeColor(lab, share) {
    const rgb = oklabToRgb(lab[0], lab[1], lab[2]);
    const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    const C = Math.hypot(lab[1], lab[2]);
    return { r: rgb[0], g: rgb[1], b: rgb[2], h, s, l, C, L: lab[0], lab, share, hex: hex(rgb) };
  }

  // data = ImageData.data de una miniatura SIZE × SIZE (RGBA)
  function analyze(data, size) {
    size = size || SIZE;
    const n = size * size;
    const px = [];                    // píxeles con color
    const nL = [];                    // brillo de los neutros
    const zoneSums = Array.from({ length: 9 }, () => ({ L: 0, a: 0, b: 0, w: 0, n: 0 }));
    const zoneCount = new Array(9).fill(0);
    let opaque = 0, ar = 0, ag = 0, ab = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        if (data[i + 3] < 128) continue;
        opaque++;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        ar += r; ag += g; ab += b;
        const zone = Math.min(2, Math.floor(y * 3 / size)) * 3 + Math.min(2, Math.floor(x * 3 / size));
        zoneCount[zone]++;
        const lab = rgbToOklab(r, g, b);
        const C = Math.hypot(lab[1], lab[2]);
        if (C < CHROMA_MIN || lab[0] < 0.1 || lab[0] > 0.97) { nL.push(lab[0]); continue; }
        // el centro pesa un poco más que los bordes (los bordes suelen ser marcos o fondos)
        const cx = (x + 0.5) / size - 0.5, cy = (y + 0.5) / size - 0.5;
        const centre = 1 - Math.min(0.35, Math.hypot(cx, cy) * 0.55);
        const lightFit = Math.max(0.3, 1 - 0.6 * Math.abs(lab[0] - 0.62) / 0.5);
        const w = centre * (0.25 + 0.75 * Math.min(1, C / 0.14)) * lightFit;
        const h = (Math.atan2(lab[2], lab[1]) * 180 / Math.PI + 360) % 360;
        px.push({ L: lab[0], a: lab[1], b: lab[2], C, h, w, zone, used: false });
        const z = zoneSums[zone];
        z.L += lab[0] * w; z.a += lab[1] * w; z.b += lab[2] * w; z.w += w; z.n++;
      }
    }
    const result = { colors: [], mono: false, neutral: { share: 0, L: 0.5 }, zones: [], avg: null, size: n };
    if (!opaque) return result;
    result.avg = { r: ar / opaque, g: ag / opaque, b: ab / opaque };
    result.neutral.share = nL.length / opaque;
    if (nL.length) result.neutral.L = nL.reduce((s, v) => s + v, 0) / nL.length;
    result.zones = zoneSums.map((z) => (z.w && z.n >= zoneCount[0] * 0.02 ? makeColor([z.L / z.w, z.a / z.w, z.b / z.w], z.n / Math.max(1, zoneCount[0])).hex : null));

    const chromaticShare = px.length / opaque;
    const totalW = px.reduce((s, p) => s + p.w, 0);
    // Solo hay color de verdad si ocupa una parte mínima de la portada
    if (px.length < opaque * 0.02 || !totalW) {
      result.mono = true;
      result.colors = monoColors(data, size);
      return result;
    }

    const picks = [];
    let guard = 0;
    while (picks.length < 3 && guard++ < 8) {
      const hist = new Array(HUE_BINS).fill(0);
      const zonesIn = Array.from({ length: HUE_BINS }, () => new Set());
      px.forEach((p) => {
        if (p.used) return;
        const bin = Math.floor(p.h / (360 / HUE_BINS)) % HUE_BINS;
        hist[bin] += p.w;
        zonesIn[bin].add(p.zone);
      });
      // suavizado entre casillas vecinas y bonus por presencia en varias zonas
      let best = -1, bestScore = 0;
      for (let b = 0; b < HUE_BINS; b++) {
        const s = hist[b] + 0.5 * (hist[(b + 1) % HUE_BINS] + hist[(b + HUE_BINS - 1) % HUE_BINS]);
        const zones = new Set([...zonesIn[b], ...zonesIn[(b + 1) % HUE_BINS], ...zonesIn[(b + HUE_BINS - 1) % HUE_BINS]]).size;
        const score = s * (0.85 + 0.15 * zones / 9);
        if (score > bestScore) { bestScore = score; best = b; }
      }
      if (best < 0) break;
      if (picks.length > 0 && bestScore < totalW * 0.06) break;          // los colores 2 y 3 deben tener presencia real
      const centre = (best + 0.5) * (360 / HUE_BINS);
      // píxeles del grupo: mismo tono (± 22°) y brillo cercano al del propio grupo
      const group = px.filter((p) => !p.used && hueDist(p.h, centre) <= 22);
      if (!group.length) break;
      let gl = 0, gc = 0, gw = 0;
      group.forEach((p) => { gl += p.L * p.w; gc += p.C * p.w; gw += p.w; });
      const meanL = gl / gw, meanC = gc / gw;
      // mismo tono, brillo parecido Y viveza parecida: un naranja intenso no se funde con un marrón apagado
      const members = group.filter((p) => Math.abs(p.L - meanL) <= 0.24 && Math.abs(p.C - meanC) <= 0.07);
      const use = members.length >= group.length * 0.4 ? members : group;
      let sw = 0, sL = 0, sa = 0, sb = 0;
      use.forEach((p) => { sw += p.w; sL += p.L * p.w; sa += p.a * p.w; sb += p.b * p.w; p.used = true; });
      const lab = [sL / sw, sa / sw, sb / sw];
      const share = use.length / opaque;
      // ¿es visualmente distinto de los ya elegidos? si no, se funde con ellos
      const similar = picks.find((c) => labDist(c.lab, lab) < 0.085);
      if (similar) { similar.share += share; continue; }
      picks.push(makeColor(lab, share));
    }

    // Orden: más representativo primero. Un color apagado solo cede ante uno vivo si el vivo tiene presencia.
    const rank = (c) => c.share * (0.45 + Math.min(1, c.C / 0.16));
    picks.sort((a, b) => rank(b) - rank(a));
    // Si el primero es muy apagado y otro vivo ocupa al menos el 40 % de lo que ocupa él, el vivo pasa a primero.
    if (picks.length > 1 && picks[0].C < 0.07) {
      const vivid = picks.findIndex((c, i) => i > 0 && c.C >= 0.11 && c.share >= picks[0].share * 0.4);
      if (vivid > 0) picks.unshift(picks.splice(vivid, 1)[0]);
    }
    result.colors = picks;
    result.chromaticShare = chromaticShare;
    return result;
  }

  // Portada en grises: tres tonos (oscuro, medio, claro) tomados de la distribución real de brillos
  function monoColors(data, size) {
    const ls = [];
    for (let i = 0; i < size * size; i++) {
      if (data[i * 4 + 3] < 128) continue;
      ls.push(rgbToOklab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])[0]);
    }
    ls.sort((a, b) => a - b);
    const at = (q) => ls.length ? ls[Math.min(ls.length - 1, Math.floor(ls.length * q))] : 0.5;
    // tres tonos separados al menos 0.12 de brillo entre sí (si la portada es casi de un solo gris, se reparten alrededor de él)
    const mid = at(0.5);
    const hi = Math.max(at(0.85), Math.min(0.97, mid + 0.12));
    const lo = Math.min(at(0.15), Math.max(0.08, mid - 0.12));
    return [mid, hi, lo].map((L, i) => makeColor([L, 0, 0], i === 0 ? 0.6 : 0.2));
  }

  /* Ajusta un color para mostrarlo sobre la interfaz.
     opts: { mode: "light" | "dark", mono: bool (Sin Color), vivid: bool (evita tonos apagados, para el borde) } */
  function tune(color, opts) {
    opts = opts || {};
    const light = opts.mode === "light";
    if (!color) return null;
    if (opts.mono) {
      // escala de grises: el brillo del color decide el tono, siempre sin saturación
      const g = light ? 0.14 + color.L * 0.34 : 0.56 + color.L * 0.4;
      const v = Math.round(Math.max(0, Math.min(1, g)) * 255);
      return [v, v, v];
    }
    let [h, s, l] = [color.h, color.s, color.l];
    if (color.C < 0.03) { s = Math.min(s, 0.08); }
    else if (opts.vivid) s = Math.max(s, color.C < 0.08 ? 0.5 : 0.58);
    s = Math.min(0.95, s);
    l = light ? Math.min(0.5, Math.max(0.3, l * 0.85)) : Math.min(0.76, Math.max(0.56, l));
    return hslToRgb(h, s, l);
  }

  // Del color principal saca una paleta de n colores armónica (si la portada solo tiene uno o dos)
  function harmonize(colors, mode, opts) {
    opts = opts || {};
    const tuned = (colors || []).map((c) => tune(c, Object.assign({ mode, vivid: true }, opts)));
    if (!tuned.length) return [];
    if (opts.mono) {
      const L = (rgb) => rgb[0];
      const base = tuned[0][0];
      const lo = Math.max(30, base - 70), hi = Math.min(250, base + 70);
      return [tuned[0], [hi, hi, hi], [lo, lo, lo]].slice(0, 3);
    }
    const out = tuned.slice(0, 3);
    const first = colors[0];
    while (out.length < 3) {
      const k = out.length;
      const [h, s, l] = rgbToHsl(out[0][0], out[0][1], out[0][2]);
      const shift = (k === 1 ? 0.07 : -0.07);
      out.push(hslToRgb(((h + shift) + 1) % 1, Math.min(0.95, s), Math.min(0.82, Math.max(0.3, l + (k === 1 ? 0.08 : -0.08)))));
    }
    void first;
    return out;
  }

  // Analiza una imagen ya cargada (HTMLImageElement / canvas / bitmap) recortando al centro cuadrado
  function fromImage(image) {
    const w = image.naturalWidth || image.videoWidth || image.width, h = image.naturalHeight || image.videoHeight || image.height;
    if (!w || !h) return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const side = Math.min(w, h);
    ctx.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SIZE, SIZE);
    return analyze(ctx.getImageData(0, 0, SIZE, SIZE).data, SIZE);
  }

  return { analyze, tune, harmonize, fromImage, rgbToHsl, hslToRgb, rgbToOklab, oklabToRgb, hex, SIZE };
})();
