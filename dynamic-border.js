/* =========================================================
   BORDE DINÁMICO (Pulsar RM 1.06 · refinamiento visual)
   Un borde que reacciona a la música. Tres diseños: Espectro (barras), Degradado y Línea giratoria.

   Cómo está hecho (resumen para quien mantenga el código):
   · BorderAudio  — analizador de frecuencias PROPIO e independiente. Lee el sonido con captureStream() de cada <audio>
                    y lo manda a un AnalyserNode que no está conectado a ninguna salida. No toca el volumen, la ecualización,
                    el limitador, el gapless ni el crossfade: el audio que oyes no pasa por aquí. Solo se crea si Borde
                    Dinámico está activo y visible, y se libera al apagarlo.
                    Entrega: 64 bandas (40 Hz–14 kHz, escala logarítmica), bajos, medios, agudos, energía y «golpe» (percusión).
   · BorderRenderer — dibuja en un <canvas>: el principal (#db-canvas, encima del contenido y debajo de la barra inferior,
                    sin capturar toques) y el de la vista previa de Ajustes. Mismo código para los dos.
   · Geometría    — el efecto se coloca alrededor de la portada o de las letras («Alrededor del contenido») o alrededor
                    de toda la pantalla. Las barras/rayos se recortan para no salirse de la pantalla (Margen) ni cubrir botones,
                    títulos o textos (Separación). Los colores salen de ColorIntel (color-intel.js).
   · Rendimiento  — se detiene con la app en segundo plano, con el efecto apagado en esa pantalla o con «Sin animaciones»;
                    sin música: Espectro queda quieto y Degradado / Línea giratoria se mueven muy despacio a pocos cuadros por segundo.
   Percusión: es una APROXIMACIÓN. Detecta subidas bruscas de energía en graves y medios-graves (flujo espectral) frente a su
   promedio reciente; un bajo que sube poco a poco no cuenta como golpe, pero un golpe de otro instrumento en esa zona sí puede contar.
   ========================================================= */

const DB_BANDS = 64;
const DB_KEYS = [
  "dbOn", "dbStyle", "dbPlayer", "dbLyrics", "dbBg", "dbColors", "dbRadius", "dbSize", "dbMargin", "dbGap", "dbArea", "dbPresence",
  "dbIntensity", "dbThickness", "dbGlow", "dbBass", "dbPerc", "dbMid", "dbTreble", "dbEnergy", "dbSens", "dbReact", "dbSmooth", "dbSpeed", "dbMotion"
];

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, k) => a + (b - a) * k;

/* ---------------------------------------------------------
   Analizador de audio independiente
   --------------------------------------------------------- */
const BorderAudio = {
  ctx: null,
  analyser: null,
  freq: null,
  prevFreq: null,
  sources: new Map(),        // <audio> → { node, track }
  hooked: false,
  supported: null,           // null = aún no se sabe · true · false
  binLo: null,
  binHi: null,
  idx: { bassEnd: 0, midLo: 0, midHi: 0, trLo: 0, trHi: 0 },
  levels: new Float32Array(DB_BANDS),   // bandas normalizadas 0..1
  feat: { bass: 0, mid: 0, treble: 0, energy: 0, kick: 0, live: false },
  agc: 0.35,
  fluxAvg: 0.01,
  lastKick: 0,
  wanted: false,

  canCapture() {
    const a = document.createElement("audio");
    return typeof a.captureStream === "function" || typeof a.mozCaptureStream === "function";
  },

  // Enciende o apaga el análisis (lo decide DynamicBorder según lo que se ve)
  want(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    if (on) this.start(); else this.stop(false);
  },

  start() {
    if (this.supported === false) return;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !this.canCapture()) { this.supported = false; return; }
      try {
        this.ctx = new AC({ latencyHint: "playback" });
      } catch (error) { this.supported = false; return; }
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.5;
      this.analyser.minDecibels = -88;
      this.analyser.maxDecibels = -18;
      this.freq = new Uint8Array(this.analyser.frequencyBinCount);
      this.prevFreq = new Uint8Array(this.analyser.frequencyBinCount);
      this.buildBins();
    }
    this.hook();
    this.attach();
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
  },

  // Se libera todo: el analizador no consume nada con el efecto apagado
  stop(full) {
    this.feat = { bass: 0, mid: 0, treble: 0, energy: 0, kick: 0, live: false };
    this.levels.fill(0);
    if (!this.ctx) return;
    if (!full) { try { this.ctx.suspend(); } catch (error) { /* nada */ } return; }
    this.sources.forEach((s) => { try { s.node.disconnect(); } catch (error) { /* nada */ } });
    this.sources.clear();
    try { this.ctx.close(); } catch (error) { /* nada */ }
    this.ctx = null; this.analyser = null;
  },

  buildBins() {
    const rate = this.ctx.sampleRate, n = this.analyser.fftSize;
    this.binLo = new Uint16Array(DB_BANDS);
    this.binHi = new Uint16Array(DB_BANDS);
    const edge = (k) => 40 * Math.pow(14000 / 40, k / DB_BANDS);
    for (let k = 0; k < DB_BANDS; k++) {
      this.binLo[k] = Math.max(1, Math.round(edge(k) * n / rate));
      this.binHi[k] = Math.max(this.binLo[k] + 1, Math.round(edge(k + 1) * n / rate));
    }
    const at = (hz) => { for (let k = 0; k < DB_BANDS; k++) if (edge(k + 1) >= hz) return k; return DB_BANDS - 1; };
    this.idx = { bassEnd: at(160), midLo: at(250), midHi: at(2500), trLo: at(4000), trHi: DB_BANDS - 1 };
    this.kickLo = Math.max(1, Math.round(40 * n / rate));
    this.kickHi = Math.round(220 * n / rate);
    this.snareHi = Math.round(1200 * n / rate);
  },

  // Cada <audio> (hay dos por el gapless) se escucha en paralelo: captureStream() NO desvía el sonido
  hook() {
    if (this.hooked || typeof Player === "undefined") return;
    this.hooked = true;
    const again = () => { if (this.wanted) this.attach(); if (this.ctx && this.ctx.state === "suspended" && this.wanted) this.ctx.resume().catch(() => {}); };
    Player.decks.forEach((deck) => ["playing", "loadeddata", "canplay"].forEach((name) => deck.el.addEventListener(name, again)));
  },

  attach() {
    if (!this.ctx || typeof Player === "undefined") return;
    Player.decks.forEach((deck) => {
      const el = deck.el;
      let stream = null;
      try { stream = el.captureStream ? el.captureStream() : el.mozCaptureStream ? el.mozCaptureStream() : null; } catch (error) { stream = null; }
      const track = stream && stream.getAudioTracks()[0];
      if (!track) return; // todavía no hay audio cargado: se vuelve a intentar con "playing"
      const known = this.sources.get(el);
      if (known && known.track === track.id && track.readyState === "live") return;
      if (known) { try { known.node.disconnect(); } catch (error) { /* nada */ } }
      try {
        const node = this.ctx.createMediaStreamSource(new MediaStream([track]));
        node.connect(this.analyser);       // el analizador no tiene salida: no se oye nada de aquí
        this.sources.set(el, { node, track: track.id });
        this.supported = true;
      } catch (error) { /* se reintenta en el siguiente evento */ }
    });
  },

  // Lee un cuadro de análisis. s = ajustes (sensibilidad). dt en segundos.
  read(dt, sens, now) {
    const f = this.feat;
    if (!this.analyser || !this.ctx || this.ctx.state !== "running" || !this.sources.size) { f.live = false; return f; }
    this.analyser.getByteFrequencyData(this.freq);
    const gain = 0.55 + sens * 1.5;
    let mean = 0, peak = 0;
    const raw = this._raw || (this._raw = new Float32Array(DB_BANDS));
    for (let k = 0; k < DB_BANDS; k++) {
      let m = 0;
      for (let b = this.binLo[k]; b < this.binHi[k]; b++) if (this.freq[b] > m) m = this.freq[b];
      raw[k] = m / 255;
      mean += raw[k];
      if (raw[k] > peak) peak = raw[k];
    }
    mean /= DB_BANDS;
    f.live = mean > 0.012;
    if (!f.live) { this.levels.fill(0); f.bass = f.mid = f.treble = f.energy = 0; f.kick *= Math.exp(-dt / 0.1); return f; }
    // control de ganancia lento: las pistas bajas también reaccionan y las muy fuertes no se saturan
    this.agc = Math.max(0.3, Math.max(this.agc * Math.exp(-dt / 5), peak));
    let bs = 0, ms = 0, ts = 0, bn = 0, mn = 0, tn = 0, all = 0, bm = 0, mm = 0, tm = 0;
    for (let k = 0; k < DB_BANDS; k++) {
      const v = clamp01(Math.pow(raw[k] / this.agc, 1.2) * gain);
      this.levels[k] = v; all += v;
      if (k <= this.idx.bassEnd) { bs += v; bn++; if (v > bm) bm = v; }
      else if (k >= this.idx.midLo && k <= this.idx.midHi) { ms += v; mn++; if (v > mm) mm = v; }
      else if (k >= this.idx.trLo) { ts += v; tn++; if (v > tm) tm = v; }
    }
    // cada zona = mezcla de su nivel medio y su pico (una voz o un platillo ocupan pocas bandas y no deben perderse)
    f.bass = bn ? 0.55 * bs / bn + 0.45 * bm : 0; f.mid = mn ? 0.55 * ms / mn + 0.45 * mm : 0; f.treble = tn ? 0.55 * ts / tn + 0.45 * tm : 0;
    f.energy = clamp01(all / DB_BANDS * 1.7);

    // Percusión: flujo espectral (cuánto SUBE la energía de golpe en graves y medios-graves) frente a su promedio reciente.
    let flux = 0;
    for (let b = this.kickLo; b < this.kickHi; b++) flux += Math.max(0, this.freq[b] - this.prevFreq[b]);
    flux /= Math.max(1, this.kickHi - this.kickLo) * 255;
    let flux2 = 0;
    for (let b = this.kickHi; b < this.snareHi; b++) flux2 += Math.max(0, this.freq[b] - this.prevFreq[b]);
    flux2 /= Math.max(1, this.snareHi - this.kickHi) * 255;
    this.prevFreq.set(this.freq);
    const total = flux + flux2 * 0.35;
    const refractory = now - this.lastKick > 0.11;
    if (refractory && total > Math.max(0.018, this.fluxAvg * 1.9) && f.bass > 0.12) {
      f.kick = Math.max(f.kick, clamp01(0.45 + (total - this.fluxAvg) * 7));
      this.lastKick = now;
    }
    this.fluxAvg = lerp(this.fluxAvg, total, 1 - Math.exp(-dt / 0.45));
    f.kick *= Math.exp(-dt / 0.14);
    return f;
  }
};

/* ---------------------------------------------------------
   Señal de ejemplo para la vista previa cuando NO suena música (se avisa en pantalla)
   --------------------------------------------------------- */
const BorderDemo = {
  levels: new Float32Array(DB_BANDS),
  feat: { bass: 0, mid: 0, treble: 0, energy: 0, kick: 0, live: true },
  read(t) {
    const beat = (t % 0.52) / 0.52;
    const kick = Math.exp(-beat * 5.5);
    for (let k = 0; k < DB_BANDS; k++) {
      const f = k / DB_BANDS;
      const wob = 0.5 + 0.5 * Math.sin(t * (1.3 + f * 4) + k * 0.7);
      this.levels[k] = clamp01((0.55 - f * 0.4) * (0.45 + 0.55 * wob) + kick * (f < 0.3 ? 0.4 : 0.05));
    }
    this.feat = { bass: clamp01(0.5 + kick * 0.5), mid: 0.45 + 0.2 * Math.sin(t * 2.1), treble: 0.3 + 0.2 * Math.sin(t * 5.3), energy: 0.55 + 0.2 * Math.sin(t * 0.9), kick, live: true };
    return this.feat;
  }
};

/* ---------------------------------------------------------
   Geometría: rectángulo redondeado recorrido en sentido horario desde el centro de arriba
   --------------------------------------------------------- */
const BorderPath = {
  segs(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    const s = [];
    const line = (x0, y0, dx, dy, len, nx, ny) => { if (len > 0.01) s.push({ k: 0, x0, y0, dx, dy, len, nx, ny }); };
    const arc = (cx, cy, a0) => { if (r > 0.01) s.push({ k: 1, cx, cy, r, a0, len: Math.PI * r / 2 }); };
    line(x + w / 2, y, 1, 0, w / 2 - r, 0, -1);
    arc(x + w - r, y + r, -Math.PI / 2);
    line(x + w, y + r, 0, 1, h - 2 * r, 1, 0);
    arc(x + w - r, y + h - r, 0);
    line(x + w - r, y + h, -1, 0, w - 2 * r, 0, 1);
    arc(x + r, y + h - r, Math.PI / 2);
    line(x, y + h - r, 0, -1, h - 2 * r, -1, 0);
    arc(x + r, y + r, Math.PI);
    line(x + r, y, 1, 0, w / 2 - r, 0, -1);
    let total = 0;
    s.forEach((seg) => { seg.s0 = total; total += seg.len; });
    return { segs: s, length: total };
  },

  // punto y normal exterior a la distancia d del inicio
  at(path, d, out) {
    d = ((d % path.length) + path.length) % path.length;
    let seg = path.segs[0];
    for (let i = 0; i < path.segs.length; i++) { if (d >= path.segs[i].s0) seg = path.segs[i]; else break; }
    const t = d - seg.s0;
    if (seg.k === 0) { out[0] = seg.x0 + seg.dx * t; out[1] = seg.y0 + seg.dy * t; out[2] = seg.nx; out[3] = seg.ny; }
    else { const a = seg.a0 + t / seg.r; out[2] = Math.cos(a); out[3] = Math.sin(a); out[0] = seg.cx + out[2] * seg.r; out[1] = seg.cy + out[3] * seg.r; }
    return out;
  },

  trace(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y);
    ctx.lineTo(x + w - r, y);
    if (r) ctx.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    ctx.lineTo(x + w, y + h - r);
    if (r) ctx.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    ctx.lineTo(x + r, y + h);
    if (r) ctx.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    ctx.lineTo(x, y + r);
    if (r) ctx.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    ctx.closePath();
  }
};

/* ---------------------------------------------------------
   Dibujante (sirve para el canvas principal y para la vista previa)
   --------------------------------------------------------- */
class BorderRenderer {
  constructor(canvas) {
    this.cv = canvas;
    this.cx = canvas.getContext("2d");
    this.w = 0; this.h = 0; this.dpr = 1;
    this.lv = new Float32Array(DB_BANDS);   // bandas ya suavizadas (con sus tiempos de subida y bajada)
    this.R = 0;                              // reacción general 0..1
    this.pulse = 0;
    this.phase = Math.random() * Math.PI * 2;
    this.head = 0;                           // posición de la línea giratoria (continúa al cambiar de canción)
    this.cache = { key: "", pts: null, max: null, path: null };
  }

  resize(w, h, dpr) {
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.width = Math.max(1, Math.round(w * dpr));
    this.cv.height = Math.max(1, Math.round(h * dpr));
    this.cache.key = "";
  }

  // Suavizado: subida y bajada rápidas o lentas según «Velocidad» y «Suavidad»
  advance(dt, feat, levels, o) {
    const attack = 1 - Math.exp(-dt / (0.035 / o.speed));
    const release = 1 - Math.exp(-dt / ((0.07 + 0.55 * o.smooth) / o.speed));
    const wB = o.bass ? 1 : 0.1, wM = o.mid ? 1 : 0.1, wT = o.treble ? 1 : 0.1;
    const gE = o.energy ? 0.55 + 0.9 * feat.energy : 0.95;
    for (let k = 0; k < DB_BANDS; k++) {
      const f = k / (DB_BANDS - 1);
      const w = f < 0.3 ? wB : f < 0.66 ? wM : wT;
      const target = clamp01(levels[k] * w * gE);
      this.lv[k] += (target - this.lv[k]) * (target > this.lv[k] ? attack : release);
    }
    const kick = o.perc ? feat.kick : 0;
    const driven = Math.max(o.bass ? feat.bass : 0, o.mid ? feat.mid : 0, o.treble ? feat.treble : 0, o.energy ? feat.energy : 0);
    const targetR = clamp01(driven * 0.85 + kick * 0.6);
    this.R += (targetR - this.R) * (targetR > this.R ? attack : release);
    this.pulse += (kick - this.pulse) * (kick > this.pulse ? Math.min(1, attack * 2) : release);
  }

  settled() {
    let m = 0;
    for (let k = 0; k < DB_BANDS; k++) if (this.lv[k] > m) m = this.lv[k];
    return this.R < 0.01 && this.pulse < 0.01 && m < 0.02;
  }

  clear() { this.cx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); this.cx.clearRect(0, 0, this.w, this.h); }

  color(c, a) { return "rgba(" + (c[0] | 0) + "," + (c[1] | 0) + "," + (c[2] | 0) + "," + (a < 0 ? 0 : a > 1 ? 1 : a).toFixed(3) + ")"; }

  gradient(geom, cols, angle) {
    const cx = this.cx;
    const [c0, c1, c2] = cols;
    const mid = [geom.x + geom.w / 2, geom.y + geom.h / 2];
    let g;
    if (typeof cx.createConicGradient === "function") {
      g = cx.createConicGradient(angle, mid[0], mid[1]);
      g.addColorStop(0, this.color(c0, 1)); g.addColorStop(0.33, this.color(c1, 1)); g.addColorStop(0.66, this.color(c2, 1)); g.addColorStop(1, this.color(c0, 1));
    } else {
      const d = Math.max(geom.w, geom.h) / 2, a = angle;
      g = cx.createLinearGradient(mid[0] - Math.cos(a) * d, mid[1] - Math.sin(a) * d, mid[0] + Math.cos(a) * d, mid[1] + Math.sin(a) * d);
      g.addColorStop(0, this.color(c0, 1)); g.addColorStop(0.5, this.color(c1, 1)); g.addColorStop(1, this.color(c2, 1));
    }
    return g;
  }

  // Dibuja un cuadro. geom: { x, y, w, h, r, dir, depth, obstacles, W, H, margin } · o: opciones · cols: 3 colores [r,g,b]
  draw(geom, o, cols, dt, moving) {
    const cx = this.cx;
    this.clear();
    if (!geom || geom.w < 10 || geom.h < 10) return;
    const sc = o.scale || 1;
    const t = Math.max(1.5, o.thickness * o.presenceThick * sc);
    const baseA = clamp01(o.presenceAlpha * o.intensity * (o.bgMode ? 0.55 : 1));
    const dark = o.dark;
    const glow = o.glow * (o.fx ? 1 : 0);
    const R = this.R, pulse = this.pulse;
    const motion = o.motion;
    if (moving) this.phase += dt * (0.35 + R * motion * 1.4) * (o.still ? 0 : 1);

    cx.lineCap = "round"; cx.lineJoin = "round";
    if (o.style === "spectrum") this.spectrum(geom, o, cols, t, baseA, glow, dark, sc);
    else if (o.style === "gradient") this.gradientStyle(geom, o, cols, t, baseA, glow, dark, R, pulse, motion);
    else this.line(geom, o, cols, t, baseA, glow, dark, R, pulse, motion, dt, moving);
  }

  // ---- A. Espectro: barras gruesas repartidas por el contorno ----
  spectrum(geom, o, cols, t, baseA, glow, dark, sc) {
    const cx = this.cx;
    const path = this.pathFor(geom);
    const gap = Math.max(2, t * 0.55);
    const step = t + gap;
    const n = Math.max(12, Math.min(240, Math.floor(path.length / step)));
    const key = [geom.x | 0, geom.y | 0, geom.w | 0, geom.h | 0, geom.r | 0, n, geom.dir, geom.sig].join(",");
    if (this.cache.key !== key) {
      const pts = new Float32Array(n * 4), max = new Float32Array(n), tmp = [0, 0, 0, 0];
      for (let i = 0; i < n; i++) {
        BorderPath.at(path, (i + 0.5) * path.length / n, tmp);
        pts[i * 4] = tmp[0]; pts[i * 4 + 1] = tmp[1]; pts[i * 4 + 2] = tmp[2]; pts[i * 4 + 3] = tmp[3];
        max[i] = BorderGeom.room(tmp[0], tmp[1], tmp[2] * geom.dir, tmp[3] * geom.dir, geom);
      }
      this.cache = { key, pts, max, path };
    }
    const { pts, max } = this.cache;
    const depth = geom.depth;
    const minLen = t * 0.9;
    const idle = this.R < 0.01 && this.pulse < 0.01 && !o.live;
    cx.globalCompositeOperation = "source-over";
    const g = this.gradient(geom, cols, this.phase * 0.35);
    const passes = glow > 0.02 ? [[1.9, 0.16 * glow], [1, 1]] : [[1, 1]];
    for (const [wMul, aMul] of passes) {
      cx.beginPath();
      for (let i = 0; i < n; i++) {
        const f = Math.abs(2 * ((i + 0.5) / n) - 1);                   // 0 = abajo (graves) · 1 = arriba (agudos)
        const fb = f * (DB_BANDS - 1), k0 = Math.floor(fb), k1 = Math.min(DB_BANDS - 1, k0 + 1), fr = fb - k0;
        let lvl = this.lv[k0] * (1 - fr) + this.lv[k1] * fr;
        lvl = Math.min(1, lvl * (0.6 + 0.8 * o.react) + this.pulse * 0.35 * o.react * (f < 0.4 ? 1 : 0.4));
        let len = minLen + (depth - minLen) * lvl * o.motion * (idle ? 0.1 : 1);
        len = Math.max(minLen * 0.6, Math.min(len, max[i]));
        const px = pts[i * 4], py = pts[i * 4 + 1], nx = pts[i * 4 + 2] * geom.dir, ny = pts[i * 4 + 3] * geom.dir;
        cx.moveTo(px, py);
        cx.lineTo(px + nx * len, py + ny * len);
      }
      cx.strokeStyle = g;
      cx.globalAlpha = clamp01(baseA * aMul * (0.55 + 0.45 * Math.max(0.3, this.R + 0.4)));
      cx.lineWidth = t * wMul;
      if (aMul < 1 && dark) cx.globalCompositeOperation = "lighter";
      cx.stroke();
      cx.globalCompositeOperation = "source-over";
    }
    cx.globalAlpha = 1;
  }

  // ---- B. Degradado: contorno fino con colores que fluyen ----
  gradientStyle(geom, o, cols, t, baseA, glow, dark, R, pulse, motion) {
    const cx = this.cx;
    const g = this.gradient(geom, cols, this.phase);
    const breathe = 0.55 + 0.45 * (R * o.react + pulse * 0.5 * o.react);
    const inset = geom.dir > 0 ? 0 : 0;
    const x = geom.x + inset, y = geom.y + inset, w = geom.w - inset * 2, h = geom.h - inset * 2;
    const layers = glow > 0.02 ? [[3.4, 0.07 * glow], [2, 0.13 * glow], [1, 1]] : [[1, 1]];
    for (const [wMul, aMul] of layers) {
      cx.strokeStyle = g;
      cx.lineWidth = t * wMul * (1 + (wMul === 1 ? R * 0.35 * motion : 0));
      cx.globalAlpha = clamp01(baseA * aMul * breathe);
      if (aMul < 1 && dark) cx.globalCompositeOperation = "lighter";
      BorderPath.trace(cx, x, y, w, h, geom.r);
      cx.stroke();
      cx.globalCompositeOperation = "source-over";
    }
    cx.globalAlpha = 1;
  }

  // ---- C. Línea giratoria: un rayo de luz que recorre el contorno ----
  line(geom, o, cols, t, baseA, glow, dark, R, pulse, motion, dt, moving) {
    const cx = this.cx;
    const path = this.pathFor(geom);
    const L = path.length;
    if (moving && !o.still) this.head += dt * (L / 5.5) * (1 + (R * o.react * motion * 1.1 + pulse * o.react * 0.8)); // continuo: no se reinicia al cambiar de canción
    if (this.head > L * 1000) this.head %= L;
    const segLen = L * (0.16 + 0.12 * R * o.react * motion);
    const g = this.gradient(geom, cols, this.phase * 0.5);
    const steps = 7;
    cx.strokeStyle = g;
    // la cola se desvanece: 7 trazos, de más largo y tenue a más corto y brillante
    for (let s = 0; s < steps; s++) {
      const frac = 1 - s / steps;
      const len = Math.max(t, segLen * frac);
      const a = baseA * (0.12 + 0.88 * Math.pow((s + 1) / steps, 1.6)) * (0.6 + 0.4 * (R * o.react + pulse * 0.5));
      cx.setLineDash([len, L - len]);
      cx.lineDashOffset = -(this.head - len);
      if (glow > 0.02) {
        cx.lineWidth = t * 2.4; cx.globalAlpha = clamp01(a * 0.18 * glow);
        if (dark) cx.globalCompositeOperation = "lighter";
        BorderPath.trace(cx, geom.x, geom.y, geom.w, geom.h, geom.r); cx.stroke();
        cx.globalCompositeOperation = "source-over";
      }
      cx.lineWidth = t * (1 + 0.35 * R * motion); cx.globalAlpha = clamp01(a);
      BorderPath.trace(cx, geom.x, geom.y, geom.w, geom.h, geom.r); cx.stroke();
    }
    cx.setLineDash([]); cx.globalAlpha = 1;
  }

  pathFor(geom) {
    const key = [geom.x, geom.y, geom.w, geom.h, geom.r].join(",");
    if (this._pk !== key) { this._pk = key; this._path = BorderPath.segs(geom.x, geom.y, geom.w, geom.h, geom.r); }
    return this._path;
  }
}

/* ---------------------------------------------------------
   Espacio disponible: cuánto puede crecer una barra desde un punto sin salirse de la pantalla ni tapar nada
   --------------------------------------------------------- */
const BorderGeom = {
  // distancia máxima desde (px,py) en la dirección (dx,dy) hasta el borde permitido o el primer obstáculo
  room(px, py, dx, dy, g) {
    let best = 1e4;
    const lo = g.margin, hiX = g.W - g.margin, loY = g.top, hiY = g.H - g.bottom;
    if (dx > 0.001) best = Math.min(best, (hiX - px) / dx); else if (dx < -0.001) best = Math.min(best, (lo - px) / dx);
    if (dy > 0.001) best = Math.min(best, (hiY - py) / dy); else if (dy < -0.001) best = Math.min(best, (loY - py) / dy);
    const obs = g.obstacles;
    for (let i = 0; i < obs.length; i++) {
      const r = obs[i];
      let t0 = 0, t1 = best;
      // intersección rayo–rectángulo (método de losas)
      let ok = true;
      for (let axis = 0; axis < 2 && ok; axis++) {
        const p = axis ? py : px, d = axis ? dy : dx, a = axis ? r.t : r.l, b = axis ? r.b : r.r;
        if (Math.abs(d) < 1e-6) { if (p < a || p > b) ok = false; }
        else {
          let ta = (a - p) / d, tb = (b - p) / d;
          if (ta > tb) { const s = ta; ta = tb; tb = s; }
          t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
          if (t0 > t1) ok = false;
        }
      }
      if (ok && t0 >= 0 && t0 < best) best = t0;
    }
    return Math.max(0, best - g.gapPx);
  }
};

/* ---------------------------------------------------------
   Controlador
   --------------------------------------------------------- */
const DynamicBorder = {
  cv: null,
  renderer: null,
  preview: null,
  previewR: null,
  raf: 0,
  last: 0,
  lastDraw: 0,
  started: false,
  palette: { cur: [[160, 140, 255], [120, 190, 255], [200, 140, 255]], target: null, moving: false },
  geom: null,
  geomAt: 0,
  geomKey: "",
  screenCache: "",
  o: null,
  probe: null,

  /* ---------- Arranque ---------- */
  init() {
    if (this.started) return;
    this.started = true;
    this.cv = document.getElementById("db-canvas");
    if (!this.cv) {
      this.cv = document.createElement("canvas");
      this.cv.id = "db-canvas";
      this.cv.setAttribute("aria-hidden", "true");
      document.body.appendChild(this.cv);
    }
    this.renderer = new BorderRenderer(this.cv);
    const pv = document.getElementById("db-preview-cv");
    if (pv) this.previewR = new BorderRenderer(pv);

    Settings.watch(DB_KEYS.concat(["theme", "mode", "pure", "coverColor", "visualFx", "animations", "fpsCap"]), () => this.refresh());
    document.addEventListener("pulsar:palette", () => this.updatePalette());
    document.addEventListener("visibilitychange", () => this.refresh());
    window.addEventListener("resize", () => { this.geomKey = ""; this.refresh(); });
    window.addEventListener("orientationchange", () => setTimeout(() => { this.geomKey = ""; this.refresh(); }, 250));
    if (typeof Player !== "undefined") Player.decks.forEach((d) => ["play", "pause", "ended", "playing"].forEach((n) => d.el.addEventListener(n, () => this.refresh())));
    if (typeof MutationObserver === "function") {
      new MutationObserver(() => { this.geomKey = ""; this.refresh(); }).observe(document.documentElement, {
        attributes: true, attributeFilter: ["data-screen", "data-player-style", "data-mode", "data-pure", "data-theme", "data-sp-level"]
      });
    }
    this.initUI();
    this.updatePalette(true);
    this.refresh();
  },

  /* ---------- Opciones leídas de los ajustes ---------- */
  options() {
    const v = Settings.values;
    const presence = Math.max(1, Math.min(5, parseInt(v.dbPresence, 10) || 3));
    const root = document.documentElement;
    const dark = root.getAttribute("data-mode") !== "light";
    const animations = v.animations || "full";
    const reduceSys = typeof UI !== "undefined" && UI.prefersReducedMotion && UI.prefersReducedMotion();
    return {
      style: ["spectrum", "gradient", "line"].includes(v.dbStyle) ? v.dbStyle : "spectrum",
      radius: Number(v.dbRadius), size: Number(v.dbSize), margin: Number(v.dbMargin), gap: Number(v.dbGap), area: v.dbArea === "screen" ? "screen" : "content",
      presenceAlpha: [0.42, 0.58, 0.74, 0.88, 1][presence - 1],
      presenceThick: [0.7, 0.85, 1, 1.2, 1.45][presence - 1],
      presenceDepth: [0.55, 0.8, 1, 1.25, 1.55][presence - 1],
      intensity: Number(v.dbIntensity), thickness: Number(v.dbThickness), glow: Number(v.dbGlow),
      bass: Boolean(v.dbBass), perc: Boolean(v.dbPerc), mid: Boolean(v.dbMid), treble: Boolean(v.dbTreble), energy: Boolean(v.dbEnergy),
      sens: Number(v.dbSens), react: Number(v.dbReact), smooth: Number(v.dbSmooth), speed: Math.max(0.3, Number(v.dbSpeed)), motion: Number(v.dbMotion),
      dark, fx: v.visualFx !== false,
      still: animations === "off" || reduceSys,
      lowRate: animations === "reduced",
      fpsCap: v.fpsCap === "30" || v.fpsCap === 30 ? 30 : v.fpsCap === "60" || v.fpsCap === 60 ? 60 : 0
    };
  },

  /* ---------- Qué pantalla se ve y si el efecto va ahí ---------- */
  screen() {
    const name = (typeof Router !== "undefined" && Router.current) || "home";
    const v = Settings.values;
    if (name === "player") return { kind: "player", on: v.dbPlayer !== false };
    if (name === "lyrics") return { kind: "lyrics", on: v.dbLyrics !== false };
    return { kind: "bg", on: v.dbBg !== false };
  },

  playing() {
    if (typeof Player === "undefined") return false;
    return Player.decks.some((d) => !d.el.paused && !d.el.ended);
  },

  /* ---------- Colores: de la portada (ColorIntel) o del tema; Sin Color = grises ---------- */
  updatePalette(instant) {
    const root = document.documentElement;
    const light = root.getAttribute("data-mode") === "light";
    const mode = light ? "light" : "dark";
    const v = Settings.values;
    const mono = root.getAttribute("data-theme") === "mono" && !v.coverColor;
    const analysis = typeof CoverColor !== "undefined" ? CoverColor.analysis : null;
    let cols = [];
    if (v.dbColors !== "theme" && analysis && analysis.colors && analysis.colors.length) {
      cols = ColorIntel.harmonize(analysis.colors, mode, { mono });
    }
    if (!cols.length) {
      // sin portada (o «Del tema»): se parte del acento de la app
      let hex = "";
      try { hex = typeof cssToHex === "function" ? cssToHex(getComputedStyle(root).getPropertyValue("--accent")) : ""; } catch (error) { hex = ""; }
      const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
      const base = m ? [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)] : (light ? [90, 70, 200] : [160, 140, 255]);
      if (mono) {
        const g = light ? [40, 95, 140] : [235, 175, 120];
        cols = g.map((x) => [x, x, x]);
      } else {
        const [h, s, l] = ColorIntel.rgbToHsl(base[0], base[1], base[2]);
        cols = [base, ColorIntel.hslToRgb((h + 0.07) % 1, s, Math.min(0.8, l + 0.06)), ColorIntel.hslToRgb((h + 0.93) % 1, s, Math.max(0.3, l - 0.06))];
      }
    }
    this.palette.target = cols.slice(0, 3);
    if (instant || !this.palette.cur) this.palette.cur = this.palette.target.map((c) => c.slice());
    this.palette.moving = true;
    this.refresh();
  },

  stepPalette(dt) {
    const p = this.palette;
    if (!p.target) return;
    const k = 1 - Math.exp(-dt / 0.45);       // transición suave entre canciones, sin saltos
    let moving = false;
    for (let i = 0; i < 3; i++) for (let c = 0; c < 3; c++) {
      const d = p.target[i][c] - p.cur[i][c];
      if (Math.abs(d) > 0.4) { p.cur[i][c] += d * k; moving = true; } else p.cur[i][c] = p.target[i][c];
    }
    p.moving = moving;
  },

  /* ---------- Geometría ---------- */
  rectOf(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4 ? { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } : null;
  },

  px(name, fallback) {
    const probe = this.probe || (this.probe = document.createElement("i"));
    if (!probe.isConnected) { probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;width:0;height:0"; document.body.appendChild(probe); }
    probe.style.paddingTop = "var(" + name + ")";
    const v = parseFloat(getComputedStyle(probe).paddingTop);
    return Number.isFinite(v) ? v : fallback;
  },

  // Lo que el efecto no debe tapar: botones, títulos, textos y controles visibles de la pantalla actual
  obstacles(skip) {
    const out = [];
    const root = document.querySelector(".view.active");
    if (!root) return out;
    const nodes = root.querySelectorAll("button, input, h1, h2, h3, strong, #player-title, #player-artist, .progress-container, .controls, .player-tabs, .sub-top, #lyrics-bar, .tabs, .song-item, .search, .card, .sp-row");
    for (let i = 0; i < nodes.length && out.length < 90; i++) {
      const el = nodes[i];
      if (skip && (el === skip || skip.contains(el) || el.contains(skip))) continue;
      const r = this.rectOf(el);
      if (r && r.w < window.innerWidth * 0.98) out.push(r);
      else if (r && r.h < 160) out.push(r);
    }
    const nav = document.querySelector(".bottom-nav");
    if (nav && getComputedStyle(nav).display !== "none") { const r = this.rectOf(nav); if (r) out.push(r); }
    const mini = document.querySelector(".mini-player");
    if (mini && getComputedStyle(mini).display !== "none") { const r = this.rectOf(mini); if (r) out.push(r); }
    return out;
  },

  buildGeom(o, kind, W, H, sc) {
    const sat = this.px("--sat", 0), sab = this.px("--sab", 0);
    const margin = Math.max(0, o.margin) * sc;
    const gapPx = Math.max(0, o.gap) * sc;
    const radius = Math.max(0, o.radius) * sc;
    const bg = kind === "bg";
    const depth = (bg ? 15 : 34) * o.size * o.presenceDepth * sc;
    const g = { W, H, margin, top: margin + sat, bottom: margin + sab, gapPx, dir: -1, depth, r: radius, obstacles: [], sig: 0 };
    const immersive = document.documentElement.getAttribute("data-player-style") === "inmersive";
    let content = null;
    if (!bg && o.area === "content") {
      if (kind === "lyrics") content = document.getElementById("lyrics");
      else if (!immersive) content = document.getElementById("big-cover");
    }
    const rect = this.rectOf(content);
    if (content && rect) {
      // alrededor de la portada o de las letras: las barras crecen hacia fuera
      const pad = gapPx;
      g.x = rect.l - pad; g.y = rect.t - pad; g.w = rect.w + pad * 2; g.h = rect.h + pad * 2;
      g.r = radius + pad;
      g.dir = 1;
      g.obstacles = this.obstacles(content).map((r) => ({ l: r.l, t: r.t, r: r.r, b: r.b }));
      // el trazo (Degradado y Línea) no puede salirse de la pantalla
      const half = o.thickness * o.presenceThick * sc * 0.7;
      const l = Math.max(g.x, g.margin + half), t = Math.max(g.y, g.top + half);
      const r = Math.min(g.x + g.w, W - g.margin - half), b = Math.min(g.y + g.h, H - g.bottom - half);
      g.x = l; g.y = t; g.w = Math.max(10, r - l); g.h = Math.max(10, b - t);
      g.sig = 1;
    } else {
      // alrededor de toda la pantalla: las barras crecen hacia dentro
      const half = o.thickness * o.presenceThick * sc * 0.5;
      g.x = g.margin + half; g.y = g.top + half; g.w = W - (g.margin + half) * 2; g.h = H - g.top - g.bottom - half * 2;
      g.dir = -1;
      g.obstacles = this.obstacles(null).map((r) => ({ l: r.l, t: r.t, r: r.r, b: r.b }));
      g.sig = 2;
    }
    return g;
  },

  /* ---------- Bucle ---------- */
  refresh() {
    if (!this.started) return;
    const v = Settings.values;
    const sc = this.screen();
    const enabled = Boolean(v.dbOn) && sc.on && !document.hidden;
    this.cv.style.display = enabled ? "block" : "none";
    document.documentElement.toggleAttribute("data-db", Boolean(v.dbOn) && sc.on);
    const previewVisible = this.previewVisible();
    // El analizador solo trabaja mientras suena algo (o con la vista previa de Ajustes abierta); en pausa se suspende
    BorderAudio.want((enabled && this.playing()) || previewVisible);
    if (!v.dbOn && !previewVisible) BorderAudio.stop(true);
    this.o = this.options();
    this.updateUI();
    if (enabled || previewVisible) this.kick(); else this.halt();
  },

  previewVisible() {
    if (!this.previewR || document.hidden) return false;
    const page = document.querySelector('[data-sp="p-border"].sp-on');
    return Boolean(page) && Router.current === "settings";
  },

  kick() { if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame((t) => this.tick(t)); } },
  halt() { if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; } },

  tick(now) {
    this.raf = 0;
    const o = this.o || this.options();
    const v = Settings.values;
    const sc = this.screen();
    const enabled = Boolean(v.dbOn) && sc.on && !document.hidden;
    const previewOn = this.previewVisible();
    if (!enabled && !previewOn) return;
    const playing = this.playing();
    const ambient = o.style !== "spectrum";
    const live = BorderAudio.feat.live && playing;
    // Cuántos cuadros por segundo: pocos sin música, más con música en el reproductor y las letras
    let fps = playing ? (sc.kind === "bg" ? 30 : 60) : ambient ? 12 : 30;
    if (o.lowRate) fps = Math.min(fps, 24);
    if (o.fpsCap) fps = Math.min(fps, o.fpsCap);
    if (previewOn && !enabled) fps = Math.min(fps, 45);
    const minGap = 1000 / fps;
    const elapsed = now - this.last;
    if (elapsed < minGap - 2) { this.raf = requestAnimationFrame((t) => this.tick(t)); return; }
    const dt = Math.min(0.1, Math.max(0.001, elapsed / 1000));
    this.last = now;
    const seconds = now / 1000;

    // análisis (solo si suena algo)
    let feat = BorderAudio.feat, levels = BorderAudio.levels;
    if (playing) feat = BorderAudio.read(dt, o.sens, seconds);
    else { feat = { bass: 0, mid: 0, treble: 0, energy: 0, kick: 0, live: false }; levels = new Float32Array(DB_BANDS); }
    this.stepPalette(dt);
    const cols = this.palette.cur;

    // vista principal
    let settled = true;
    if (enabled) {
      const W = window.innerWidth, H = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.cv.style.width = W + "px"; this.cv.style.height = H + "px";
      this.renderer.resize(W, H, dpr);
      const key = [sc.kind, W, H, o.area, o.radius, o.margin, o.gap, o.size, o.presenceDepth, o.thickness, document.documentElement.getAttribute("data-player-style")].join("|");
      if (key !== this.geomKey || now - this.geomAt > 450) {
        this.geom = this.buildGeom(o, sc.kind, W, H, 1);
        this.geomKey = key; this.geomAt = now;
      }
      const oo = Object.assign({}, o, { bgMode: sc.kind === "bg", live, scale: 1 });
      this.renderer.advance(dt, feat, levels, o);
      this.renderer.draw(this.geom, oo, cols, dt, !o.still);
      settled = this.renderer.settled();
    }
    // vista previa de Ajustes (con música real o, si no suena nada, una señal de ejemplo que se avisa en pantalla)
    if (previewOn) this.drawPreview(dt, seconds, o, cols, playing ? feat : null, levels);

    // ¿hace falta seguir dibujando?
    const keepGoing = (playing && !o.still) || (ambient && !o.still) || this.palette.moving || !settled || previewOn;
    if (keepGoing) this.raf = requestAnimationFrame((t) => this.tick(t));   // si no, el último cuadro se queda y el bucle se detiene
  },

  /* ---------- Vista previa ---------- */
  drawPreview(dt, seconds, o, cols, feat, levels) {
    const pv = this.previewR, box = pv.cv.parentElement;
    const rect = box.getBoundingClientRect();
    const W = Math.max(120, rect.width), H = Math.max(160, rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    pv.cv.style.width = W + "px"; pv.cv.style.height = H + "px";
    pv.resize(W, H, dpr);
    const demo = !feat;
    const f = demo ? BorderDemo.read(seconds) : feat;
    const lv = demo ? BorderDemo.levels : levels;
    const sc = W / 411;                                  // la maqueta es una pantalla de teléfono reducida
    const cover = box.querySelector(".db-mock-cover");
    const g = { W, H, margin: o.margin * sc, top: o.margin * sc, bottom: o.margin * sc, gapPx: o.gap * sc, dir: -1, depth: 34 * o.size * o.presenceDepth * sc, r: o.radius * sc, obstacles: [], sig: 9 };
    const origin = rect;
    const toLocal = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - origin.left, t: r.top - origin.top, r: r.right - origin.left, b: r.bottom - origin.top }; };
    box.querySelectorAll(".db-mock-text, .db-mock-ctl").forEach((el) => g.obstacles.push(toLocal(el)));
    const half = o.thickness * o.presenceThick * sc * 0.5;
    if (o.area === "content" && cover) {
      const c = toLocal(cover), pad = o.gap * sc;
      g.dir = 1; g.x = c.l - pad; g.y = c.t - pad; g.w = c.r - c.l + pad * 2; g.h = c.b - c.t + pad * 2; g.r = o.radius * sc + pad;
    } else {
      g.x = g.margin + half; g.y = g.top + half; g.w = W - (g.margin + half) * 2; g.h = H - (g.top + half) * 2;
    }
    pv.advance(dt, f, lv, o);
    const oo = Object.assign({}, o, { bgMode: false, live: true, scale: sc, thickness: o.thickness });
    pv.draw(g, oo, cols, dt, !o.still);
    const note = document.getElementById("db-preview-note");
    if (note) note.textContent = demo ? "Ejemplo sin música: pon una canción para verlo reaccionar a tu audio." : "Reaccionando a la canción que suena.";
  },

  /* ---------- Pantalla de Ajustes ---------- */
  initUI() {
    // Redondez: cinco puntos de partida + barra libre
    document.addEventListener("click", (event) => {
      const chip = event.target.closest && event.target.closest("[data-db-radius]");
      if (chip) { event.preventDefault(); Settings.set("dbRadius", Number(chip.dataset.dbRadius)); }
    });
  },

  fmt: {
    dbRadius: (v) => (v <= 0 ? "Cuadrado" : v + " px"),
    dbSize: (v) => Math.round(v * 100) + " %",
    dbMargin: (v) => v + " px",
    dbGap: (v) => v + " px",
    dbThickness: (v) => v + " px",
    dbIntensity: (v) => Math.round(v * 100) + " %",
    dbGlow: (v) => (v <= 0.01 ? "Sin resplandor" : Math.round(v * 100) + " %"),
    dbSens: (v) => Math.round(v * 100) + " %",
    dbReact: (v) => Math.round(v * 100) + " %",
    dbSmooth: (v) => Math.round(v * 100) + " %",
    dbSpeed: (v) => "× " + v.toFixed(1),
    dbMotion: (v) => Math.round(v * 100) + " %"
  },

  updateUI() {
    const v = Settings.values;
    document.querySelectorAll("[data-db-out]").forEach((out) => {
      const key = out.dataset.dbOut, f = this.fmt[key];
      if (f) out.textContent = f(Number(v[key]));
    });
    document.querySelectorAll("[data-db-radius]").forEach((chip) => {
      const on = Math.abs(Number(v.dbRadius) - Number(chip.dataset.dbRadius)) < 4;
      chip.setAttribute("aria-checked", String(on));
    });
    const status = document.getElementById("db-audio-status");
    if (status) {
      if (BorderAudio.supported === false) status.textContent = "Este dispositivo no permite analizar el audio: el borde se mueve con una animación suave que NO sigue a la música.";
      else if (!v.dbOn) status.textContent = "Desactivado: el análisis de audio está apagado y no consume nada.";
      else status.textContent = "Analizador de audio independiente: solo escucha el sonido, nunca lo modifica.";
    }
    const body = document.getElementById("db-options");
    if (body) body.classList.toggle("disabled", !v.dbOn);
    const spec = document.getElementById("db-glow-row");
    if (spec) spec.classList.toggle("disabled", v.visualFx === false);
  }
};
