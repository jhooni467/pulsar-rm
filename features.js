/* PULSAR RM 1.04 — features.js
   Módulos nuevos de la v1.04 (se cargan después de script.js, que contiene el núcleo):
   MediaBridge · SleepTimer · LyricsScreen · QueueScreen · SongInfo · LibraryScan · LibraryBrowse · Performance · SettingsNav · Features
   Todo lo que depende de Android pasa por Native (native.js) y se comprueba con Native.has(): en el navegador
   la app sigue funcionando sin esas funciones. */

"use strict";


/* Iconos que solo usan las pantallas nuevas (se suman a los de script.js) */
const _svg = (body) => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + body + '</g></svg>';
Object.assign(Icons, {
  close: Icons.x,
  grip: _svg('<path d="M8 7h8M8 12h8M8 17h8"/>'),
  info: _svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 8h.01" stroke-width="2.6"/>'),
  queue: _svg('<path d="M4 7h11M4 12h11M4 17h6"/><path d="M18 14.5v5l3.5-2.5z" fill="currentColor"/>'),
  album: _svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/>'),
  user: _svg('<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c.8-3.4 3.6-5.2 7-5.2s6.2 1.8 7 5.2"/>'),
  tag: _svg('<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.4 1.4 0 0 1 0 2l-6.2 6.2a1.4 1.4 0 0 1-2 0z"/><path d="M8 8h.01" stroke-width="2.6"/>'),
  folder: _svg('<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2.3H19a1.5 1.5 0 0 1 1.5 1.5v7.7A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>'),
  refresh: _svg('<path d="M19.5 12a7.5 7.5 0 0 1-13 5.1"/><path d="M4.5 12a7.5 7.5 0 0 1 13-5.1"/><path d="M17.5 3.5v4h-4"/><path d="M6.5 20.5v-4h4"/>'),
  trash: _svg('<path d="M5 7h14"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l.8 12a1 1 0 0 0 1 .9h7.4a1 1 0 0 0 1-.9l.8-12"/>'),
  warn: _svg('<path d="M12 4.2l8.5 15H3.5z"/><path d="M12 10v4"/><path d="M12 17h.01" stroke-width="2.6"/>')
});

/* =========================================================
   MEDIA BRIDGE — avisa a Android de qué suena
   Android crea la notificación, los controles de la pantalla de bloqueo y atiende los botones de
   los auriculares con esta información (MediaSession nativa + servicio en primer plano).
   El audio lo sigue reproduciendo el <audio> de la web; Android solo lo "anuncia" y lo mantiene vivo.
   ========================================================= */
const MediaBridge = {
  coverSent: "",
  timer: 0,
  asked: false,
  lastSend: 0,

  // v1.06: la posición se corrige sola cada 15 s mientras suena (si hubo un salto, un buffer o un cambio de canción, Android no se desfasa)
  tick() {
    if (Date.now() - this.lastSend > 15000) this.update(true);
  },

  // Ventana de la cola que ve el sistema (Android 13+, Android Auto): unas pocas anteriores y las siguientes
  queueWindow() {
    const ids = Queue.ids;
    if (!ids.length) return [];
    const from = Math.max(0, Queue.pos - 3);
    return ids.slice(from, from + 40).filter((id) => Queue.playable(id));
  },

  update(now) {
    if (!Native.has("mediaUpdate")) return;
    if (now) { clearTimeout(this.timer); this.send(); return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.send(), 120);
  },

  send() {
    const song = Library.byId(Player.currentId);
    if (!song) { Native.call("mediaStop"); return; }
    this.askNotifications();
    const audio = Player.audio;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : song.duration || 0;
    this.lastSend = Date.now();
    const payload = {
      id: song.id,
      title: song.name || "Sin título",
      artist: song.artist || "",
      album: song.album || "",
      albumArtist: song.albumArtist || "",
      genre: song.genre || "",
      year: Number(song.year) || 0,
      track: Number(song.track) || 0,
      shuffle: Boolean(Settings.values.shuffle),
      repeat: Settings.values.repeat || "all",
      queue: this.queueWindow(),
      coverFile: song.coverFile || "",
      durationMs: Math.round(duration * 1000),
      positionMs: Math.round((audio.currentTime || 0) * 1000),
      playing: !audio.paused,
      canPrev: Queue.ids.length > 0,
      canNext: Queue.ids.length > 0
    };
    // Portada elegida a mano (se guarda dentro de la canción): se envía una sola vez por canción
    const coverKey = song.id + ":" + (song.cover ? song.cover.size : 0);
    if (!song.coverFile && song.cover && this.coverSent !== coverKey) {
      this.coverSent = coverKey;
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || "");
        payload.coverB64 = text.slice(text.indexOf(",") + 1);
        Native.call("mediaUpdate", JSON.stringify(payload));
      };
      reader.onerror = () => Native.call("mediaUpdate", JSON.stringify(payload));
      reader.readAsDataURL(song.cover);
      return;
    }
    Native.call("mediaUpdate", JSON.stringify(payload));
  },

  // Android 13+: la notificación necesita permiso. Se pide una sola vez, al empezar a reproducir.
  askNotifications() {
    if (this.asked || Settings.values.notifAsked) return;
    const info = Native.info();
    if (!info || info.notifications !== false) return;
    this.asked = true;
    Settings.set("notifAsked", true);
    UI.toast("Permite las notificaciones para controlar la música desde la pantalla de bloqueo.");
    setTimeout(() => Native.call("requestNotificationPermission"), 900);
  }
};

/* =========================================================
   TEMPORIZADOR — detiene la música solo
   Dos modos: tiempo (1–480 min) y "al terminar la canción". Usa la hora real del sistema, así que no se
   desajusta con la pantalla apagada. Al llegar la hora, el volumen baja suavemente y la música se pausa.
   Android recibe la hora de fin como respaldo (setSleepTimer) por si el WebView se retrasa.
   ========================================================= */
const SleepTimer = {
  mode: null,    // "time" | "track" | null
  endAt: 0,
  total: 0,
  fading: false,
  tickTimer: 0,
  FADE_MS: 8000,
  PRESETS: [5, 10, 15, 30, 45, 60, 90],

  init() {
    $("timer-presets").innerHTML = this.PRESETS.map((m) =>
      `<button type="button" class="eq-chip" data-timer-min="${m}">${m < 60 ? m + " min" : (m / 60) + (m === 60 ? " hora" : " h 30 min")}</button>`
    ).join("");
    document.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-timer-min]");
      if (chip) { event.preventDefault(); this.start(Number(chip.dataset.timerMin)); }
    });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) this.check(); });
    this.refresh();
  },

  active() { return this.mode !== null; },
  remainingMs() { return this.mode === "time" ? Math.max(0, this.endAt - Date.now()) : 0; },

  start(minutes) {
    const mins = Math.max(1, Math.min(480, Math.round(Number(minutes))));
    if (!Number.isFinite(mins)) return;
    this.cancel(true);
    this.mode = "time";
    this.total = mins * 60000;
    this.endAt = Date.now() + this.total;
    Native.call("setSleepTimer", String(this.endAt));
    this.arm();
    this.refresh();
    UI.toast(`La música se detendrá en ${this.format(this.total, true)}.`);
  },

  startEndOfTrack() {
    this.cancel(true);
    this.mode = "track";
    this.endAt = 0;
    Player.applyLoopMode(); // «Repetir una canción» no deja que la canción termine: durante el temporizador se desactiva
    this.arm();
    this.refresh();
    UI.toast("La música se detendrá al terminar esta canción.");
  },

  add(minutes) {
    if (this.mode !== "time") { this.start(minutes); return; }
    this.endAt += minutes * 60000;
    this.total += minutes * 60000;
    if (this.fading) this.stopFade();
    Native.call("setSleepTimer", String(this.endAt));
    this.refresh();
    UI.toast(`Se añadieron ${minutes} minutos.`);
  },

  cancel(silent) {
    const had = this.mode !== null;
    this.mode = null;
    this.endAt = 0;
    this.total = 0;
    clearInterval(this.tickTimer);
    this.tickTimer = 0;
    this.stopFade();
    Native.call("cancelSleepTimer");
    Player.applyLoopMode();
    this.refresh();
    if (had && !silent) UI.toast("Temporizador cancelado.");
  },

  // Revisa la hora cada segundo (y en cada timeupdate del audio, por si el temporizador de la página se retrasa)
  arm() {
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => { this.check(); this.refresh(true); }, 1000);
  },

  check() {
    if (this.mode !== "time") return;
    const left = this.endAt - Date.now();
    if (left <= 0) { this.finish(); return; }
    if (left <= this.FADE_MS && !this.fading && !Player.audio.paused) this.startFade(left);
  },

  startFade(ms) {
    this.fading = true;
    const secs = Math.max(0.3, ms / 1000);
    if (AudioGraph.ready) { Player.fadeLevel = 0; Player.applyLevel(secs); }
    else Player.softVolume(Player.audio, Player.audio.volume, 0, secs); // sin Web Audio: baja el volumen del propio <audio>
  },

  stopFade() {
    if (!this.fading) return;
    this.fading = false;
    this.restoreVolume();
  },

  restoreVolume() {
    Player.fadeLevel = 1;
    Player.decks.forEach((deck) => { clearInterval(deck.el._ramp); });
    if (AudioGraph.ready) Player.applyLevel(0.05);
    else Player.decks.forEach((deck) => { deck.el.volume = Player.duckLevel; });
  },

  // Android avisa que llegó la hora (por si la página estaba dormida)
  fire(immediate) {
    if (this.mode === "time" || immediate) this.finish();
  },

  finish() {
    if (this.mode === null) return;
    this.mode = null;
    this.endAt = 0;
    clearInterval(this.tickTimer);
    this.tickTimer = 0;
    Player.pause();
    this.fading = false;
    setTimeout(() => this.restoreVolume(), 150); // la próxima vez que suene, vuelve con todo el volumen
    Native.call("cancelSleepTimer");
    Player.applyLoopMode();
    this.refresh();
    UI.toast("Temporizador terminado: música detenida.");
  },

  // Lo llama Player.handleEnded: true = la canción terminó y aquí se detiene todo
  consumeTrackEnd() {
    if (this.mode !== "track") return false;
    this.mode = null;
    clearInterval(this.tickTimer);
    this.tickTimer = 0;
    Player.applyLoopMode();
    Player.endOfQueue();
    this.refresh();
    UI.toast("Temporizador terminado: música detenida.");
    return true;
  },

  format(ms, words) {
    const total = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    if (words) {
      const mins = Math.max(1, Math.round(ms / 60000));
      if (mins >= 60) return `${Math.floor(mins / 60)} h${mins % 60 ? " " + (mins % 60) + " min" : ""}`;
      return `${mins} ${mins === 1 ? "minuto" : "minutos"}`;
    }
    const pad = (n) => String(n).padStart(2, "0");
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  },

  label() {
    if (this.mode === "time") return this.format(this.remainingMs());
    if (this.mode === "track") return "Fin de canción";
    return "";
  },

  refresh(light) {
    const on = this.active();
    const label = this.label();
    const queueLabel = $("q-timer-label");
    if (queueLabel) queueLabel.textContent = on ? "Temporizador · " + label : "Temporizador";
    const chip = $("q-timer");
    if (chip) chip.classList.toggle("on", on);
    const note = $("set-timer-text");
    if (note) note.textContent = on
      ? (this.mode === "time" ? `Activo: la música se detendrá en ${this.format(this.remainingMs())}.` : "Activo: la música se detendrá al terminar la canción.")
      : "Detén la música automáticamente después de un tiempo.";
    if (light && Router.current !== "timer") return;

    const clock = $("timer-clock"), caption = $("timer-caption"), arc = $("timer-arc");
    if (!clock) return;
    clock.textContent = on ? (this.mode === "time" ? this.format(this.remainingMs()) : "♪") : "—";
    caption.textContent = !on ? "Sin temporizador" : this.mode === "time" ? (this.fading ? "Bajando el volumen…" : "Tiempo restante") : "Al terminar la canción";
    const C = 339.3;
    const fraction = this.mode === "time" && this.total ? Math.max(0, Math.min(1, this.remainingMs() / this.total)) : (this.mode === "track" ? 1 : 0);
    arc.style.strokeDasharray = String(C);
    arc.style.strokeDashoffset = String(C * (1 - fraction));
    $("view-timer").classList.toggle("is-on", on);
    $("timer-active").classList.toggle("hidden", !on);
    const nativeNote = $("timer-native-note");
    if (nativeNote) nativeNote.textContent = Native.has("setSleepTimer")
      ? "Android también guarda la hora de fin como respaldo."
      : "En el navegador el temporizador solo funciona con la página abierta.";
  }
};

/* =========================================================
   FOTO DEL ARTISTA Y EDICIÓN DE ÁLBUM (v1.07)
   · Foto del artista en el reproductor: varias fotos por artista, una seleccionada. Es independiente de la portada del álbum (nunca la
     sustituye). Se guarda en Ajustes (IndexedDB) ligada al nombre del artista, así que sirve para todas sus canciones y sobrevive a
     reiniciar la app. Se muestra como un pequeño círculo junto al nombre del artista en el reproductor.
   · Editar el álbum: nombre, artista, artista del álbum, año, género y portada de TODAS las canciones del álbum. Los cambios se guardan
     como información propia de la app (song.custom + la portada de la canción); los archivos de audio NO se modifican, y las
     actualizaciones de la biblioteca (analizar carpetas) los respetan.
   ========================================================= */
const MusicEdit = {
  photos: {},               // nombre del artista → { items: [{ id, blob }], selected: id | null }
  urls: new Map(),          // id de foto → URL del Blob
  artistName: "",
  photoMode: "add",         // «add» agrega una foto nueva; «change» sustituye la seleccionada
  album: null,              // { targets: [canciones], key, single, cover, coverChanged }
  pickKind: "",
  ready: false,

  $: (id) => document.getElementById(id),

  init() {
    document.addEventListener("click", (event) => {
      const photo = event.target.closest && event.target.closest("[data-artist-photo]");
      if (photo) { this.selectPhoto(photo.dataset.artistPhoto); return; }
      const pick = event.target.closest && event.target.closest("[data-pick]");
      if (pick) { this.picked(pick.dataset.pick, decodeURIComponent(pick.dataset.key || "")); }
    });
    const photoFile = this.$("artist-photo-file");
    if (photoFile) photoFile.addEventListener("change", () => { const f = photoFile.files && photoFile.files[0]; photoFile.value = ""; if (f) this.photoChosen(f); });
    const albumFile = this.$("album-cover-file");
    if (albumFile) albumFile.addEventListener("change", () => { const f = albumFile.files && albumFile.files[0]; albumFile.value = ""; if (f) this.albumCoverChosen(f); });
    const filter = this.$("pick-filter");
    if (filter) filter.addEventListener("input", () => this.renderPick());
  },

  async load() {
    try {
      const saved = await Store.getSetting("artistPhotos");
      if (saved && typeof saved === "object") this.photos = saved;
    } catch (error) { console.warn("No se pudieron leer las fotos de artistas:", error); }
    this.ready = true;
    this.applyAvatar(Player.currentId !== null ? Library.byId(Player.currentId) : null);
  },

  async persist() {
    try { await Store.setSetting("artistPhotos", this.photos); return true; }
    catch (error) {
      console.error("No se pudieron guardar las fotos de artistas:", error);
      UI.toast(error && error.name === "QuotaExceededError" ? "No hay espacio suficiente para guardar la foto." : "No se pudo guardar la foto.");
      return false;
    }
  },

  /* ---------- Foto del artista ---------- */

  keyOf(song) { return LibraryBrowse.artistKey(song); },
  entry(name) { return this.photos[name] || null; },

  urlFor(id, blob) {
    let url = this.urls.get(id);
    if (!url && blob) { url = URL.createObjectURL(blob); this.urls.set(id, url); }
    return url || "";
  },

  selectedUrl(song) {
    if (!song) return "";
    const entry = this.entry(this.keyOf(song));
    if (!entry || !entry.selected) return "";
    const item = entry.items.find((p) => p.id === entry.selected);
    return item ? this.urlFor(item.id, item.blob) : "";
  },

  // Círculo con la foto junto al nombre del artista (reproductor Pulsar RM e Inmersive). Sin foto no se ve nada.
  applyAvatar(song) {
    const url = this.selectedUrl(song);
    ["player-artist", "im-artist"].forEach((id) => {
      const el = this.$(id);
      if (!el) return;
      el.classList.toggle("has-photo", Boolean(url));
      if (url) el.style.setProperty("--artist-photo", 'url("' + url + '")'); else el.style.removeProperty("--artist-photo");
    });
  },

  openArtist(songOrName) {
    const name = typeof songOrName === "string" ? songOrName : (songOrName ? this.keyOf(songOrName) : "");
    if (!name) { UI.toast("Reproduce una canción o elige un artista."); return; }
    this.artistName = name;
    this.photoMode = "add";
    this.renderArtist();
    this.$("artist-sheet").classList.remove("hidden");
    document.body.classList.add("no-scroll");
  },

  renderArtist() {
    const name = this.artistName, entry = this.entry(name) || { items: [], selected: null };
    this.$("artist-name").textContent = name;
    const selected = entry.items.find((p) => p.id === entry.selected);
    const big = this.$("artist-preview");
    const url = selected ? this.urlFor(selected.id, selected.blob) : "";
    big.style.backgroundImage = url ? 'url("' + url + '")' : "";
    big.classList.toggle("empty", !url);
    big.setAttribute("aria-label", url ? "Foto seleccionada" : "Sin foto seleccionada");
    const none = `<button type="button" class="artist-thumb none${!selected ? " on" : ""}" role="radio" aria-checked="${!selected}" aria-label="Sin foto" data-artist-photo=""><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="9" r="3.4"/><path d="M5.5 19c.8-3.2 3.3-5 6.5-5s5.7 1.8 6.5 5M4 4l16 16"/></g></svg></button>`;
    this.$("artist-photos").innerHTML = none + entry.items.map((p, i) => {
      const on = p.id === entry.selected;
      return `<button type="button" class="artist-thumb${on ? " on" : ""}" role="radio" aria-checked="${on}" aria-label="Foto ${i + 1}" data-artist-photo="${p.id}" style="background-image:url('${this.urlFor(p.id, p.blob)}')"></button>`;
    }).join("");
    this.$("artist-change").disabled = !selected;
    this.$("artist-delete").disabled = !selected;
  },

  async selectPhoto(id) {
    const entry = this.entry(this.artistName);
    if (!entry && id) return;
    if (!entry) { this.renderArtist(); return; }
    entry.selected = id || null;
    await this.persist();
    this.renderArtist();
    this.refreshPlayer();
  },

  choosePhotoFile(mode) { this.photoMode = mode; this.$("artist-photo-file").click(); },

  async photoChosen(file) {
    try {
      const blob = await Editor.makeCoverBlob(file);          // mismo recorte cuadrado y reducción que las portadas
      const name = this.artistName;
      const entry = this.photos[name] || (this.photos[name] = { items: [], selected: null });
      const selectedIndex = entry.items.findIndex((p) => p.id === entry.selected);
      if (this.photoMode === "change" && selectedIndex >= 0) {
        const old = entry.items[selectedIndex];
        const url = this.urls.get(old.id); if (url) { URL.revokeObjectURL(url); this.urls.delete(old.id); }
        entry.items[selectedIndex] = { id: "p" + Date.now().toString(36), blob };
        entry.selected = entry.items[selectedIndex].id;
      } else {
        const item = { id: "p" + Date.now().toString(36) + entry.items.length, blob };
        entry.items.push(item);
        entry.selected = item.id;                              // la foto nueva queda en uso
      }
      await this.persist();
      this.renderArtist();
      this.refreshPlayer();
      UI.toast(this.photoMode === "change" ? "Foto cambiada." : "Foto agregada.");
    } catch (error) {
      console.error("No se pudo usar la foto:", error);
      UI.toast("No se pudo usar esa imagen. Prueba con una JPG o PNG.");
    }
  },

  async deletePhoto() {
    const entry = this.entry(this.artistName);
    if (!entry || !entry.selected) return;
    const index = entry.items.findIndex((p) => p.id === entry.selected);
    if (index < 0) return;
    const url = this.urls.get(entry.items[index].id); if (url) { URL.revokeObjectURL(url); this.urls.delete(entry.items[index].id); }
    entry.items.splice(index, 1);
    entry.selected = entry.items.length ? entry.items[Math.min(index, entry.items.length - 1)].id : null;
    if (!entry.items.length) delete this.photos[this.artistName];
    await this.persist();
    this.renderArtist();
    this.refreshPlayer();
    UI.toast("Foto eliminada.");
  },

  refreshPlayer() { this.applyAvatar(Player.currentId !== null ? Library.byId(Player.currentId) : null); },
  closeArtist() { this.$("artist-sheet").classList.add("hidden"); this.unlock(); },

  /* ---------- Editar el álbum ---------- */

  openAlbum(song, key) {
    let targets, single = false;
    if (key && key !== "||") targets = LibraryBrowse.songsOf("album", key);
    else if (song && song.album) targets = LibraryBrowse.songsOf("album", LibraryBrowse.albumKey(song));
    else if (song) { targets = [song]; single = true; }           // sin álbum: solo cambia esta canción (no se toca el resto «sin álbum»)
    else { UI.toast("Reproduce una canción o elige un álbum."); return; }
    if (!targets.length) { UI.toast("No hay canciones en este álbum."); return; }
    const same = (get) => { const v = new Set(targets.map((s) => String(get(s) || ""))); return v.size === 1 ? [...v][0] : ""; };
    const first = targets[0];
    this.album = {
      targets, single, coverChanged: false,
      cover: first.cover || null,
      initial: { album: same((s) => s.album), artist: same((s) => s.artist), albumArtist: same((s) => s.albumArtist), year: same((s) => s.year || ""), genre: same((s) => s.genre) },
      mixed: { artist: new Set(targets.map((s) => s.artist || "")).size > 1, year: new Set(targets.map((s) => s.year || 0)).size > 1, genre: new Set(targets.map((s) => s.genre || "")).size > 1, albumArtist: new Set(targets.map((s) => s.albumArtist || "")).size > 1 }
    };
    const a = this.album, v = a.initial;
    this.$("album-name").value = v.album;
    this.$("album-artist").value = v.artist;
    this.$("album-albumartist").value = v.albumArtist;
    this.$("album-year").value = v.year;
    this.$("album-genre").value = v.genre;
    const hint = "Varios valores: déjalo vacío para no cambiarlo";
    this.$("album-artist").placeholder = a.mixed.artist ? hint : "Artista";
    this.$("album-albumartist").placeholder = a.mixed.albumArtist ? hint : "Artista del álbum";
    this.$("album-year").placeholder = a.mixed.year ? "Varios" : "Año";
    this.$("album-genre").placeholder = a.mixed.genre ? hint : "Género";
    this.$("album-scope").textContent = single ? "Esta canción no tiene álbum: los cambios se aplican solo a ella." : `Se aplicará a las ${targets.length} ${targets.length === 1 ? "canción" : "canciones"} del álbum.`;
    this.renderAlbumCover();
    this.$("album-sheet").classList.remove("hidden");
    document.body.classList.add("no-scroll");
  },

  renderAlbumCover() {
    const a = this.album; if (!a) return;
    if (this.albumOwnUrl) { URL.revokeObjectURL(this.albumOwnUrl); this.albumOwnUrl = null; }
    let url = null;
    if (a.cover) { url = this.albumOwnUrl = URL.createObjectURL(a.cover); }              // portada elegida o guardada en la app
    else if (!a.coverChanged) url = Covers.get(a.targets[0]) || null;                     // carátula incrustada en el archivo (URL ajena: no se libera aquí)
    UI.setCover(this.$("album-cover"), url);
  },

  async albumCoverChosen(file) {
    try {
      this.album.cover = await Editor.makeCoverBlob(file);
      this.album.coverChanged = true;
      this.renderAlbumCover();
      UI.toast("Portada lista. Toca Guardar para aplicarla.");
    } catch (error) {
      console.error("No se pudo usar la portada:", error);
      UI.toast("No se pudo usar esa imagen. Prueba con una JPG o PNG.");
    }
  },

  albumRemoveCover() {
    if (!this.album) return;
    this.album.cover = null;
    this.album.coverChanged = true;
    this.renderAlbumCover();
  },

  async saveAlbum() {
    const a = this.album;
    if (!a || this.saving) return;
    this.saving = true;
    const val = (id) => this.$(id).value.trim();
    const next = { album: val("album-name"), artist: val("album-artist"), albumArtist: val("album-albumartist"), year: val("album-year"), genre: val("album-genre") };
    const year = next.year === "" ? null : Math.max(0, Math.min(9999, parseInt(next.year, 10) || 0));
    const changed = {};
    // Solo cambia lo que se tocó: un campo vacío con «varios valores» no pisa nada; si tenía un valor único, vaciarlo SÍ lo borra
    if (next.album !== a.initial.album) changed.album = next.album;
    if (next.artist !== a.initial.artist && !(a.mixed.artist && next.artist === "")) changed.artist = next.artist;
    if (next.albumArtist !== a.initial.albumArtist && !(a.mixed.albumArtist && next.albumArtist === "")) changed.albumArtist = next.albumArtist;
    if (String(next.year) !== String(a.initial.year) && !(a.mixed.year && next.year === "")) changed.year = year || 0;
    if (next.genre !== a.initial.genre && !(a.mixed.genre && next.genre === "")) changed.genre = next.genre;
    const snapshot = a.targets.map((s) => ({ s, custom: s.custom ? Object.assign({}, s.custom) : null, album: s.album, artist: s.artist, albumArtist: s.albumArtist, year: s.year, genre: s.genre, cover: s.cover, edited: s.edited }));
    const currentKey = LibraryBrowse.col && LibraryBrowse.col.kind === "album" ? LibraryBrowse.col.key : null;
    try {
      for (const song of a.targets) {
        Object.keys(changed).forEach((k) => {
          song[k] = changed[k];
          song.custom = Object.assign(song.custom || {}, { [k]: changed[k] });     // se conserva aunque se vuelvan a leer las carpetas
          if (k === "artist" && song.uri) song.edited = true;
        });
        if (a.coverChanged) { song.cover = a.cover; Covers.release(song.id); }
        await Store.updateSong(song);
      }
      LibraryBrowse.invalidate();
      // si se está viendo este álbum y cambió su nombre o artista, la colección sigue apuntando al álbum (con su clave nueva)
      if (currentKey && (changed.album !== undefined || changed.albumArtist !== undefined || changed.artist !== undefined)) {
        LibraryBrowse.col = { kind: "album", key: LibraryBrowse.albumKey(a.targets[0]) };
      }
      UI.renderAll();
      if (typeof LibraryBrowse.renderCollection === "function" && Router.current === "collection") LibraryBrowse.renderCollection();
      const current = Player.currentId !== null ? Library.byId(Player.currentId) : null;
      if (current && a.targets.some((s) => s.id === current.id)) {
        UI.refreshNowPlayingInfo(current);
        Player.updateMediaMetadata(current);
        if (typeof MediaBridge !== "undefined") MediaBridge.update(true);
        if (typeof PlayerStyle !== "undefined" && PlayerStyle.ready) PlayerStyle.syncTrack(current);
      }
      if (typeof SongInfo !== "undefined") a.targets.forEach((s) => SongInfo.refreshIfShowing(s.id));
      this.closeAlbum();
      UI.toast("Álbum actualizado. (Solo en Pulsar RM: los archivos no se modifican.)");
    } catch (error) {
      console.error("No se pudo guardar el álbum:", error);
      snapshot.forEach((x) => Object.assign(x.s, { custom: x.custom, album: x.album, artist: x.artist, albumArtist: x.albumArtist, year: x.year, genre: x.genre, cover: x.cover, edited: x.edited }));
      UI.toast(error && error.name === "QuotaExceededError" ? "No hay espacio suficiente para guardar." : "No se pudieron guardar los cambios.");
    } finally { this.saving = false; }
  },

  closeAlbum() {
    this.$("album-sheet").classList.add("hidden");
    if (this.albumOwnUrl) { URL.revokeObjectURL(this.albumOwnUrl); this.albumOwnUrl = null; }
    this.album = null;
    this.unlock();
  },

  /* ---------- Elegir artista o álbum (desde Ajustes) ---------- */

  openPick(kind) {
    this.pickKind = kind;
    this.$("pick-heading").textContent = kind === "artist" ? "Foto del artista en el reproductor" : "Editar el álbum";
    this.$("pick-filter").value = "";
    this.renderPick();
    this.$("pick-sheet").classList.remove("hidden");
    document.body.classList.add("no-scroll");
  },

  renderPick() {
    const q = (this.$("pick-filter").value || "").trim().toLowerCase();
    const counts = new Map();
    Library.songs.forEach((s) => {
      if (this.pickKind === "artist") { const k = this.keyOf(s); counts.set(k, (counts.get(k) || 0) + 1); }
      else if (s.album) { const k = LibraryBrowse.albumKey(s); counts.set(k, (counts.get(k) || 0) + 1); }
    });
    let rows = [...counts.entries()].map(([key, n]) => ({ key, n, name: this.pickKind === "artist" ? key : LibraryBrowse.albumName(key), sub: this.pickKind === "artist" ? "" : LibraryBrowse.albumArtist(key) }));
    if (q) rows = rows.filter((r) => (r.name + " " + r.sub).toLowerCase().includes(q));
    rows.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
    const e = UI.escapeHTML;
    this.$("pick-list").innerHTML = rows.length ? rows.slice(0, 300).map((r) => `<button type="button" class="pick-item" data-pick="${this.pickKind}" data-key="${encodeURIComponent(r.key)}"><span>${e(r.name)}${r.sub ? `<small>${e(r.sub)}</small>` : ""}</span><em>${r.n}</em></button>`).join("") : `<p class="pick-empty">${Library.songs.length ? "Sin resultados." : "Aún no hay canciones en la biblioteca."}</p>`;
  },

  picked(kind, key) {
    this.closePick();
    if (kind === "artist") this.openArtist(key);
    else this.openAlbum(null, key);
  },

  closePick() { this.$("pick-sheet").classList.add("hidden"); this.unlock(); },

  /* ---------- Atrás / pantallas ---------- */

  anyOpen() { return ["album-sheet", "artist-sheet", "pick-sheet"].some((id) => { const el = this.$(id); return el && !el.classList.contains("hidden"); }); },
  unlock() { if (!this.anyOpen() && !(typeof Editor !== "undefined" && Editor.isOpen()) && !(typeof LyricsEditor !== "undefined" && LyricsEditor.isOpen())) document.body.classList.remove("no-scroll"); },
  closeTop() {
    for (const [id, close] of [["album-sheet", () => this.closeAlbum()], ["artist-sheet", () => this.closeArtist()], ["pick-sheet", () => this.closePick()]]) {
      const el = this.$(id);
      if (el && !el.classList.contains("hidden")) { close(); return true; }
    }
    return false;
  },
  discard() { while (this.closeTop()) { /* cierra todas */ } },

  /* Botón de la colección: «Editar el álbum» (álbum) o «Foto del artista» (artista) */
  syncCollectionButton() {
    const button = this.$("col-edit"), col = LibraryBrowse.col;
    if (!button) return;
    const kind = col && col.kind;
    button.hidden = kind !== "album" && kind !== "artist";
    const label = button.querySelector("span");
    if (label) label.textContent = kind === "artist" ? "Foto del artista" : "Editar el álbum";
    button.dataset.kind = kind || "";
  },

  collectionEdit() {
    const col = LibraryBrowse.col;
    if (!col) return;
    if (col.kind === "album") this.openAlbum(null, col.key);
    else if (col.kind === "artist") this.openArtist(col.key);
  },

  fromPlayer(kind) {
    if (typeof UI !== "undefined" && UI.closeMenu) UI.closeMenu();
    if (typeof PlayerStyle !== "undefined" && PlayerStyle.ready && PlayerStyle.closeMenu) PlayerStyle.closeMenu();
    const song = Player.currentId !== null ? Library.byId(Player.currentId) : null;
    if (kind === "album") this.openAlbum(song, null);
    else this.openArtist(song);
  }
};

/* =========================================================
   CALIDAD DE AUDIO REAL (v1.07)
   Lee las cabeceras del propio archivo (no la extensión ni el AudioContext) y clasifica su calidad de ORIGEN:
     · FLAC (STREAMINFO), WAV (fmt), AIFF/AIFC (COMM)        → sin pérdida, con frecuencia de muestreo y profundidad de bits
     · M4A/MP4: ALAC (sin pérdida, bits y frecuencia) o AAC (con pérdida, bitrate del esds)
     · MP3 (cabecera del primer cuadro; Xing/Info para VBR), AAC ADTS, OGG Vorbis/Opus
   Clasificación:  Hi-Res Lossless = sin pérdida con más de 16 bits o más de 48 kHz · Lossless = sin pérdida de calidad CD o equivalente
                   High Quality = con pérdida de bitrate alto (MP3/AAC desde 256 kbps; Vorbis/Opus desde 128) · Standard = con pérdida, menor bitrate
                   Unknown = sin datos suficientes. Nunca se inventan bits ni kHz: lo que no está en el archivo no se muestra.
   Es la calidad del ARCHIVO. La salida del dispositivo (remuestreo de Android, Bluetooth, altavoz) no se puede comprobar desde la web,
   por eso la etiqueta no afirma que se reproduzca en Hi-Res real.
   Lectura: en la web, el archivo guardado (Blob); en Android, readChunk (el mismo puente que ya usa la reproducción). Solo se leen
   unos cientos de KB y el resultado se guarda en memoria. Sin cambios en el código nativo.
   ========================================================= */
const AudioQuality = {
  cache: new Map(),     // id de canción → info | null
  pending: new Map(),   // id → Promise
  HEAD: 262144,         // bytes que se leen al principio (cabeceras)

  /* ---------- API ---------- */

  async get(song) {
    if (!song) return null;
    if (this.cache.has(song.id)) return this.cache.get(song.id);
    if (this.pending.has(song.id)) return this.pending.get(song.id);
    const job = this.analyse(song).catch((error) => { console.warn("Calidad de audio:", error); return null; }).then((info) => {
      this.cache.set(song.id, info);
      this.pending.delete(song.id);
      return info;
    });
    this.pending.set(song.id, job);
    return job;
  },

  forget(id) { this.cache.delete(id); this.pending.delete(id); },

  /* ---------- Lectura de bytes ---------- */

  async reader(song) {
    if (song.uri && typeof Native !== "undefined" && Native.has("readChunk")) {
      return {
        size: Number(song.size) || 0,
        read: async (offset, length) => {
          const b64 = Native.call("readChunk", song.uri, String(offset), String(Math.max(1, Math.min(length, 4 * 1024 * 1024))));
          if (typeof b64 !== "string" || !b64) return new Uint8Array(0);
          return Player.decodeBase64(b64);
        }
      };
    }
    const blob = await Store.getBlob(song.id);
    if (!blob) return null;
    return { size: blob.size, read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()) };
  },

  /* ---------- Análisis ---------- */

  async analyse(song) {
    const r = await this.reader(song);
    if (!r) return null;
    const head = await r.read(0, this.HEAD);
    if (!head || head.length < 12) return null;
    const dur = Number(song.duration) || 0;
    const tag = (o, n) => String.fromCharCode(...head.subarray(o, o + n));
    let start = 0;
    if (tag(0, 3) === "ID3" && head.length > 10) start = 10 + (((head[6] & 127) << 21) | ((head[7] & 127) << 14) | ((head[8] & 127) << 7) | (head[9] & 127));
    let info = null;
    if (start === 0 && tag(0, 4) === "RIFF" && tag(8, 4) === "WAVE") info = this.wav(head);
    else if (start === 0 && tag(0, 4) === "FORM" && /^AIF[FC]$/.test(tag(8, 4))) info = this.aiff(head);
    else if (start === 0 && tag(0, 4) === "OggS") info = this.ogg(head, r.size, dur);
    else if (start === 0 && tag(4, 4) === "ftyp") info = await this.mp4(r, dur);
    else {
      let h = head;
      if (start > 0) h = start + 64 < head.length ? head : await r.read(start, 65536); // la etiqueta ID3 puede ser más grande que la lectura inicial
      const base = start > 0 && h !== head ? 0 : start;
      if (String.fromCharCode(...h.subarray(base, base + 4)) === "fLaC") info = this.flac(h, base + 4);
      else info = this.mpeg(h, base, r.size - start, dur);
    }
    return info;
  },

  /* ---------- FLAC ---------- */
  flac(b, o) {                 // o = inicio de los bloques de metadatos (justo tras «fLaC»)
    const c = o + 4;           // contenido del bloque STREAMINFO (el primero)
    if (c + 18 > b.length) return null;
    const rate = (b[c + 10] << 12) | (b[c + 11] << 4) | (b[c + 12] >> 4);
    const channels = ((b[c + 12] >> 1) & 7) + 1;
    const bits = (((b[c + 12] & 1) << 4) | (b[c + 13] >> 4)) + 1;
    if (!rate) return null;
    return { codec: "FLAC", lossless: true, sampleRate: rate, bitDepth: bits, channels };
  },

  /* ---------- WAV ---------- */
  wav(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let o = 12;
    while (o + 8 <= b.length) {
      const id = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
      const size = dv.getUint32(o + 4, true);
      if (id === "fmt " && o + 8 + 16 <= b.length) {
        let format = dv.getUint16(o + 8, true);
        const channels = dv.getUint16(o + 10, true), rate = dv.getUint32(o + 12, true);
        let bits = dv.getUint16(o + 22, true);
        if (format === 0xfffe && size >= 40 && o + 8 + 26 <= b.length) {            // WAVE_FORMAT_EXTENSIBLE: bits válidos y subformato reales
          const valid = dv.getUint16(o + 8 + 18, true);
          if (valid > 0 && valid <= bits) bits = valid;
          format = dv.getUint16(o + 8 + 24, true);
        }
        const pcm = format === 1 || format === 3;                                   // PCM entero o coma flotante
        if (!rate) return null;
        return pcm ? { codec: "WAV", lossless: true, sampleRate: rate, bitDepth: bits || null, channels } : { codec: "WAV", lossless: null, sampleRate: rate, channels };
      }
      o += 8 + size + (size & 1);
    }
    return null;
  },

  /* ---------- AIFF / AIFC ---------- */
  aiff(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const isC = String.fromCharCode(b[8], b[9], b[10], b[11]) === "AIFC";
    let o = 12;
    while (o + 8 <= b.length) {
      const id = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
      const size = dv.getUint32(o + 4, false);
      if (id === "COMM" && o + 8 + 18 <= b.length) {
        const channels = dv.getUint16(o + 8, false), bits = dv.getUint16(o + 14, false);
        const exp = dv.getUint16(o + 16, false) & 0x7fff, hi = dv.getUint32(o + 18, false), lo = dv.getUint32(o + 22, false);
        const rate = Math.round((hi * 4294967296 + lo) * Math.pow(2, exp - 16383 - 63));   // coma flotante extendida de 80 bits
        let lossless = true;
        if (isC && o + 8 + 22 <= b.length) {
          const type = String.fromCharCode(b[o + 26], b[o + 27], b[o + 28], b[o + 29]);
          lossless = ["NONE", "sowt", "twos", "in24", "in32", "fl32", "fl64", "raw "].includes(type) ? true : null;
        }
        if (!rate || !isFinite(rate)) return null;
        return { codec: "AIFF", lossless, sampleRate: rate, bitDepth: lossless ? bits : null, channels };
      }
      o += 8 + size + (size & 1);
    }
    return null;
  },

  /* ---------- OGG (Vorbis, Opus, FLAC en Ogg) ---------- */
  ogg(b, size, dur) {
    const segs = b[26];
    const p = 27 + segs;                 // primer paquete de la primera página
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const tag = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
    if (b[p] === 1 && tag(p + 1, 6) === "vorbis") {
      const channels = b[p + 11], rate = dv.getUint32(p + 12, true);
      const nominal = dv.getInt32(p + 20, true);
      let bitrate = nominal > 0 ? nominal : 0, estimated = false;
      if (!bitrate && size && dur) { bitrate = Math.round(size * 8 / dur); estimated = true; }
      return { codec: "Vorbis", lossless: false, sampleRate: rate || null, channels, bitrate: bitrate || null, estimated };
    }
    if (tag(p, 8) === "OpusHead") {
      const channels = b[p + 9];
      const bitrate = size && dur ? Math.round(size * 8 / dur) : 0;   // Opus siempre se decodifica a 48 kHz: no se da una frecuencia «del archivo»
      return { codec: "Opus", lossless: false, sampleRate: null, channels, bitrate: bitrate || null, estimated: true };
    }
    if (b[p] === 0x7f && tag(p + 1, 4) === "FLAC") {
      const info = this.flac(b, p + 13);                              // paquete: 0x7F «FLAC» (5) + versión (2) + cabeceras (2) + «fLaC» (4) = 13
      return info ? Object.assign(info, { codec: "FLAC" }) : null;
    }
    return null;
  },

  /* ---------- MP3 / AAC ADTS ---------- */
  mpeg(b, o, size, dur) {
    const lim = Math.min(b.length - 4, o + 65536);
    for (let i = o; i < lim; i++) {
      if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) continue;
      const v = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3;
      if (v === 1) continue;                                          // versión reservada
      if (layer === 0) {                                              // ADTS (AAC): layer 00
        if ((b[i + 1] & 0xf6) !== 0xf0) continue;
        const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
        const rate = rates[(b[i + 2] >> 2) & 15];
        if (!rate) continue;
        const channels = ((b[i + 2] & 1) << 2) | (b[i + 3] >> 6);
        const bitrate = size && dur ? Math.round(size * 8 / dur) : 0;
        return { codec: "AAC", lossless: false, sampleRate: rate, channels: channels || null, bitrate: bitrate || null, estimated: true };
      }
      const brIdx = b[i + 2] >> 4, srIdx = (b[i + 2] >> 2) & 3;
      if (brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
      const mpeg1 = v === 3;
      const L = 4 - layer;                                            // 3 = Layer III
      const tables = {
        "1-1": [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], "1-2": [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
        "1-3": [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], "2-1": [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
        "2-2": [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], "2-3": [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
      };
      const table = tables[(mpeg1 ? 1 : 2) + "-" + L];
      const baseRates = [44100, 48000, 32000];
      const rate = baseRates[srIdx] / (v === 3 ? 1 : v === 2 ? 2 : 4);
      const bitrate = table[brIdx - 1] * 1000;
      const channels = (b[i + 3] >> 6) === 3 ? 1 : 2;
      // Xing/Info (VBR/CBR) o VBRI: con totales se calcula el bitrate medio; sin ellos, el tamaño entre la duración
      const sideInfo = mpeg1 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
      const x = i + 4 + sideInfo;
      const marker = x + 4 <= b.length ? String.fromCharCode(b[x], b[x + 1], b[x + 2], b[x + 3]) : "";
      const codec = L === 3 ? "MP3" : L === 2 ? "MP2" : "MP1";
      let avg = bitrate, estimated = false;
      if (marker === "Xing" || marker === "Info") {
        const flags = b[x + 7];
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
        if (marker === "Xing" && (flags & 3) === 3 && x + 16 <= b.length) {
          const frames = dv.getUint32(x + 8, false), bytes = dv.getUint32(x + 12, false);
          const spf = L === 1 ? 384 : (L === 2 || mpeg1) ? 1152 : 576;
          if (frames > 0 && bytes > 0) avg = Math.round(bytes * 8 / (frames * spf / rate));
          estimated = true;
        } else if (marker === "Xing" && size && dur) { avg = Math.round(size * 8 / dur); estimated = true; }
      } else if (marker === "VBRI" || (b[i + 36] === 0x56 && b[i + 37] === 0x42 && b[i + 38] === 0x52 && b[i + 39] === 0x49)) {
        if (size && dur) { avg = Math.round(size * 8 / dur); estimated = true; }
      }
      return { codec, lossless: false, sampleRate: rate, channels, bitrate: avg, estimated };
    }
    return null;
  },

  /* ---------- MP4 / M4A (ALAC o AAC) ---------- */
  async mp4(r, dur) {
    let off = 0, moov = null;
    for (let guard = 0; guard < 64 && !moov; guard++) {
      const h = await r.read(off, 16);
      if (h.length < 8) break;
      const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
      let size = dv.getUint32(0, false), head = 8;
      const type = String.fromCharCode(h[4], h[5], h[6], h[7]);
      if (size === 1 && h.length >= 16) { size = dv.getUint32(8, false) * 4294967296 + dv.getUint32(12, false); head = 16; }
      if (size < 8) break;
      if (type === "moov") {
        if (size > 12 * 1024 * 1024) return null;                       // índice demasiado grande: no se analiza
        const body = await this.readAll(r, off + head, size - head);
        moov = body;
      } else off += size;
    }
    if (!moov) return null;
    const stsd = this.findBox(moov, ["trak", "mdia", "minf", "stbl", "stsd"], true);
    if (!stsd || stsd.length < 16 + 36) return null;
    const dv = new DataView(stsd.buffer, stsd.byteOffset, stsd.byteLength);
    const e = 8;                                                         // tras versión+banderas (4) y número de entradas (4)
    const fmt = String.fromCharCode(stsd[e + 4], stsd[e + 5], stsd[e + 6], stsd[e + 7]);
    const entrySize = dv.getUint32(e, false);
    const ver = dv.getUint16(e + 16, false);
    const channels = dv.getUint16(e + 24, false), sampleSize = dv.getUint16(e + 26, false);
    let rate = dv.getUint32(e + 32, false) >>> 16;                       // 16.16
    const kids = e + 36 + (ver === 1 ? 16 : ver === 2 ? 36 : 0);
    const end = Math.min(stsd.length, e + entrySize);
    if (fmt === "alac") {
      const cookie = this.childBox(stsd, kids, end, "alac");
      if (cookie && cookie.length >= 28) {                              // 4 (versión) + cookie ALAC
        const cdv = new DataView(cookie.buffer, cookie.byteOffset, cookie.byteLength);
        const bits = cookie[4 + 5], cRate = cdv.getUint32(4 + 20, false);
        return { codec: "ALAC", lossless: true, sampleRate: cRate || rate || null, bitDepth: bits || sampleSize || null, channels: cookie[4 + 9] || channels || null };
      }
      return { codec: "ALAC", lossless: true, sampleRate: rate || null, bitDepth: sampleSize || null, channels: channels || null };
    }
    if (fmt === "mp4a") {
      const esds = this.childBox(stsd, kids, end, "esds");
      let bitrate = 0, estimated = false, codec = "AAC";
      if (esds) {
        // esds: versión/banderas (4) + ES_Descriptor (0x03) que contiene el DecoderConfigDescriptor (0x04): tipo de objeto, bufferSize, bitrate máx. y medio
        const readLen = (from) => { let n = 0, p = from, k = 0; while (p < esds.length && k < 4) { const c = esds[p++]; n = (n << 7) | (c & 127); k++; if (!(c & 128)) break; } return { n, p }; };
        let p = 4;
        if (esds[p] === 0x03) {
          p = readLen(p + 1).p;
          const flags = esds[p + 2];
          p += 3;
          if (flags & 0x80) p += 2;
          if (flags & 0x40) p += 1 + esds[p];
          if (flags & 0x20) p += 2;
        }
        if (esds[p] === 0x04) {
          p = readLen(p + 1).p;
          const edv = new DataView(esds.buffer, esds.byteOffset, esds.byteLength);
          if (p + 13 <= esds.length) {
            if (esds[p] === 0x6b) codec = "MP3";                         // objectTypeIndication 0x6B = audio MPEG-1 dentro de MP4
            const max = edv.getUint32(p + 5, false), avg = edv.getUint32(p + 9, false);
            bitrate = avg > 0 ? avg : 0;
            if (!bitrate && max > 0) { bitrate = max; estimated = true; }
          }
        }
      }
      if (!bitrate && r.size && dur) { bitrate = Math.round(r.size * 8 / dur); estimated = true; }
      return { codec, lossless: false, sampleRate: rate || null, channels: channels || null, bitrate: bitrate || null, estimated };
    }
    return { codec: fmt.trim().toUpperCase(), lossless: null };
  },

  async readAll(r, offset, length) {
    const parts = []; let got = 0;
    while (got < length) {
      const chunk = await r.read(offset + got, Math.min(length - got, 2 * 1024 * 1024));
      if (!chunk.length) break;
      parts.push(chunk); got += chunk.length;
    }
    const out = new Uint8Array(got); let p = 0;
    parts.forEach((c) => { out.set(c, p); p += c.length; });
    return out;
  },

  // Entra por los cuadros (cajas) de MP4 siguiendo una ruta; con «first» elige el primero de audio (hdlr = soun) entre varias pistas
  findBox(buf, path, audioOnly) {
    let cur = buf;
    for (let i = 0; i < path.length; i++) {
      const want = path[i];
      let o = 0, found = null;
      while (o + 8 <= cur.length) {
        const dv = new DataView(cur.buffer, cur.byteOffset, cur.byteLength);
        const size = dv.getUint32(o, false);
        const type = String.fromCharCode(cur[o + 4], cur[o + 5], cur[o + 6], cur[o + 7]);
        if (size < 8 || o + size > cur.length) break;
        if (type === want) {
          const body = cur.subarray(o + 8, o + size);
          if (want === "trak" && audioOnly) {
            const mdia = this.findBox(body, ["mdia", "hdlr"], false);
            if (!(mdia && mdia.length >= 12 && String.fromCharCode(mdia[8], mdia[9], mdia[10], mdia[11]) === "soun")) { o += size; continue; }
          }
          found = body; break;
        }
        o += size;
      }
      if (!found) return null;
      cur = found;
    }
    return cur;
  },

  // Caja hija dentro de una entrada de muestra (desde «from» hasta «end»)
  childBox(buf, from, end, type) {
    let o = from;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    while (o + 8 <= end) {
      const size = dv.getUint32(o, false);
      const t = String.fromCharCode(buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]);
      if (size < 8 || o + size > end) break;
      if (t === type) return buf.subarray(o + 8, o + size);
      o += size;
    }
    return null;
  },

  /* ---------- Clasificación y texto ---------- */

  khz(rate) { return (rate / 1000).toFixed(rate % 1000 ? 1 : 0).replace(/(\.\d)0$/, "$1"); },

  classify(info) {
    if (!info || (info.lossless === null && !info.bitrate) || (!info.codec)) return { tier: "unknown", text: "Calidad desconocida", detail: "No hay datos suficientes para identificar la calidad de este archivo." };
    const note = " Calidad del archivo de origen; la salida real depende del dispositivo (remuestreo de Android, Bluetooth, altavoz).";
    if (info.lossless === true) {
      const hires = (info.bitDepth || 0) > 16 || (info.sampleRate || 0) > 48000;
      const spec = [info.bitDepth ? info.bitDepth + "-bit" : "", info.sampleRate ? this.khz(info.sampleRate) + " kHz" : ""].filter(Boolean).join(" / ");
      const name = hires ? "Hi-Res Lossless" : "Lossless";
      return { tier: hires ? "hires" : "lossless", text: name + (spec ? " · " + spec : ""), detail: name + " (" + info.codec + (spec ? ", " + spec : "") + ")." + note };
    }
    if (info.lossless === false) {
      const kbps = info.bitrate ? Math.round(info.bitrate / 1000) : 0;
      if (!kbps) return { tier: "unknown", text: "Calidad desconocida · " + info.codec, detail: info.codec + ": no se pudo leer la tasa de bits." };
      const high = (info.codec === "Vorbis" || info.codec === "Opus") ? kbps >= 128 : kbps >= 256;
      const name = high ? "High Quality" : "Standard";
      return { tier: high ? "high" : "standard", text: name + " · " + info.codec + " · " + (info.estimated ? "~" : "") + kbps + " kbps", detail: name + " (con pérdida: " + info.codec + (info.estimated ? ", tasa de bits media estimada" : "") + ")." + note };
    }
    return { tier: "unknown", text: "Calidad desconocida", detail: "No hay datos suficientes para identificar la calidad de este archivo." };
  }
};

/* =========================================================
   GESTO: DESLIZAR HACIA ABAJO PARA CERRAR EL REPRODUCTOR (v1.07)
   Funciona en los dos diseños (Pulsar RM e Inmersive). El reproductor acompaña al dedo (desplazamiento + un poco menos de tamaño y
   opacidad); al pasar el umbral se cierra con una animación y vuelve a la pantalla anterior (la misma acción que el botón ⌄: Router.go
   a la última pantalla base, donde aparece el mini reproductor); si no, regresa suave a su sitio. No toca el motor de audio: la
   reproducción no se interrumpe ni se duplica. No arranca sobre botones, barras, menús ni ventanas, y solo se activa si el movimiento
   es claramente vertical (los gestos horizontales y el desplazamiento interno no se ven afectados).
   ========================================================= */
const PlayerSwipe = {
  THRESHOLD: 130,      // px arrastrados para cerrar
  FLICK: 0.55,         // px/ms: un deslizamiento rápido también cierra (si pasó de 50 px)
  view: null,
  start: null,
  mode: "",            // "" sin decidir · "v" arrastre vertical · "h" otro gesto (se ignora)
  closing: false,      // mientras se cierra: immersive.js no crea el «fantasma» de la pantalla (ya la animamos aquí)
  timer: 0,

  // Todo lo que se pueda tocar o arrastrar dentro del reproductor queda fuera del gesto
  BLOCK: 'button, a, input, select, textarea, [role="slider"], [data-progress], .progress-container, .popover, .im-menu, .sheet, .confirm, .vs-menu-items, .eq-bars, [contenteditable]',

  init() {
    this.view = document.getElementById("view-player");
    if (!this.view) return;
    this.view.addEventListener("touchstart", (event) => this.onStart(event), { passive: true });
    this.view.addEventListener("touchmove", (event) => this.onMove(event), { passive: false });
    this.view.addEventListener("touchend", (event) => this.onEnd(event), { passive: true });
    this.view.addEventListener("touchcancel", () => this.cancel(true), { passive: true });
  },

  reduced() { return typeof UI.prefersReducedMotion === "function" && UI.prefersReducedMotion(); },

  blocked(target) {
    if (Router.current !== "player" || this.closing) return true;
    if (target && target.closest && target.closest(this.BLOCK)) return true;
    if (typeof PlayerStyle !== "undefined" && PlayerStyle.ready && (PlayerStyle.menuOpen() || PlayerStyle.canvasExpanded)) return true;
    if (UI.el && UI.el.playerMenu && !UI.el.playerMenu.classList.contains("hidden")) return true;
    if (document.body.classList.contains("no-scroll")) return true;      // hay una ventana abierta
    if (this.view.scrollTop > 2) return true;                            // el reproductor se está desplazando por dentro
    return false;
  },

  onStart(event) {
    this.start = null;
    this.mode = "";
    if (event.touches.length !== 1 || this.blocked(event.target)) return;
    const touch = event.touches[0];
    this.start = { x: touch.clientX, y: touch.clientY, t: performance.now(), dy: 0 };
  },

  onMove(event) {
    if (!this.start || event.touches.length !== 1) { if (this.mode === "v") this.cancel(true); return; }
    const touch = event.touches[0];
    const dx = touch.clientX - this.start.x, dy = touch.clientY - this.start.y;
    if (!this.mode) {
      if (Math.abs(dx) < 9 && Math.abs(dy) < 9) return;
      this.mode = dy > 0 && dy > Math.abs(dx) * 1.6 ? "v" : "h";          // hacia abajo y claramente vertical; lo demás no es de este gesto
      if (this.mode === "v") { this.view.style.transition = "none"; this.view.style.willChange = "transform, opacity"; }
    }
    if (this.mode !== "v") return;
    if (event.cancelable) event.preventDefault();
    const drag = Math.max(0, dy);
    this.start.dy = drag;
    const height = this.view.clientHeight || window.innerHeight;
    const progress = Math.min(1, drag / (height * 0.7));
    this.view.style.transform = "translate3d(0," + Math.round(drag * 0.92) + "px,0) scale(" + (1 - progress * 0.07).toFixed(4) + ")";
    this.view.style.opacity = String(Math.max(0.2, 1 - progress * 1.05).toFixed(3));
  },

  onEnd() {
    if (!this.start || this.mode !== "v") { this.start = null; this.mode = ""; return; }
    const elapsed = Math.max(1, performance.now() - this.start.t);
    const drag = this.start.dy, speed = drag / elapsed;
    this.start = null;
    this.mode = "";
    if (drag >= this.THRESHOLD || (speed >= this.FLICK && drag > 50)) this.finish();
    else this.cancel(false);
  },

  // No llegó al umbral: vuelve suavemente a su posición original
  cancel(instant) {
    clearTimeout(this.timer);
    this.start = null;
    this.mode = "";
    const view = this.view;
    if (!view) return;
    if (instant || this.reduced()) { this.clear(); return; }
    view.style.transition = "transform 0.32s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.25s ease";
    view.style.transform = "translate3d(0,0,0) scale(1)";
    view.style.opacity = "1";
    this.timer = setTimeout(() => this.clear(), 360);
  },

  clear() {
    const view = this.view;
    if (!view) return;
    view.style.transition = "";
    view.style.transform = "";
    view.style.opacity = "";
    view.style.willChange = "";
  },

  // Superó el umbral: termina de salir hacia abajo y vuelve a la pantalla anterior
  finish() {
    const view = this.view;
    this.closing = true;
    clearTimeout(this.timer);
    const done = () => {
      clearTimeout(this.timer);
      const root = document.documentElement;
      root.classList.add("ps-swipe-back");
      try { Router.go(Router.lastBase); } catch (error) { console.warn("No se pudo cerrar el reproductor:", error); }
      // el reproductor (ya oculto por el router) recupera sus estilos para la próxima vez; la pantalla anterior entra con su propio fundido
      requestAnimationFrame(() => requestAnimationFrame(() => { this.clear(); this.closing = false; }));
      setTimeout(() => root.classList.remove("ps-swipe-back"), 520);
    };
    if (this.reduced()) { done(); return; }
    const height = view.clientHeight || window.innerHeight;
    view.style.transition = "transform 0.26s cubic-bezier(0.4, 0, 0.9, 0.6), opacity 0.24s ease-in";
    view.style.transform = "translate3d(0," + Math.round(height * 0.55) + "px,0) scale(0.92)";
    view.style.opacity = "0";
    this.timer = setTimeout(done, 270);
  }
};

/* =========================================================
   PANTALLA DE LETRAS (v1.04)
   La letra tiene su pantalla propia: título, vista sincronizada o texto, personalización rápida, fondo con
   la portada difuminada y pantalla encendida mientras se lee. El dibujo de las líneas es el de la v1.03.
   ========================================================= */
const LyricsScreen = {
  wake: null,       // WakeLockSentinel del navegador
  lastCover: "",

  init() {
    Settings.watch(["keepScreenOn"], () => this.applyWake());
    document.addEventListener("visibilitychange", () => { if (!document.hidden) this.applyWake(); });
  },

  onTrack(song) {
    const title = $("lyrics-song"), artist = $("lyrics-song-artist");
    if (title) UI.swapText(title, song ? song.name || "Sin título" : "Sin reproducción");
    if (artist) UI.swapText(artist, song ? song.artist || "" : "Pulsar RM");
    const url = song ? Covers.get(song) : null;
    const backdrop = $("lyrics-backdrop");
    if (backdrop && url !== this.lastCover) {
      this.lastCover = url || "";
      backdrop.style.backgroundImage = url ? `url("${url}")` : "";
      backdrop.classList.toggle("has-cover", Boolean(url));
    }
  },

  optionsOpen() {
    const box = $("lyrics-options");
    return Boolean(box) && !box.classList.contains("hidden");
  },

  toggleOptions(force) {
    const box = $("lyrics-options"), button = $("lyrics-options-btn");
    if (!box) return;
    const open = typeof force === "boolean" ? force : box.classList.contains("hidden");
    box.classList.toggle("hidden", !open);
    // v1.07: al abrir o cerrar se limpia cualquier arrastre a medias, y html.im-ly-opts activa/desactiva la capa que cierra al tocar fuera (Inmersive)
    box.classList.remove("dragging");
    box.style.transform = "";
    box.style.opacity = "";
    document.documentElement.classList.toggle("im-ly-opts", open);
    if (button) {
      button.setAttribute("aria-expanded", String(open));
      button.classList.toggle("selected", open);
    }
    const menuButton = $("im-ly-more");
    if (menuButton && open) menuButton.setAttribute("aria-expanded", "false");
  },

  // v1.07 (modo Pulsar RM): Centrar, adelantar, retrasar y Editar viven en un panel que se despliega desde la cabecera (no ocupan espacio al leer)
  toggleTools(force) {
    const root = document.documentElement, button = $("lyrics-tools-btn");
    const open = typeof force === "boolean" ? force : !root.classList.contains("ly-tools");
    root.classList.toggle("ly-tools", open);
    if (button) { button.setAttribute("aria-expanded", String(open)); button.classList.toggle("selected", open); }
    if (typeof Lyrics !== "undefined" && Lyrics.live && Lyrics.live()) setTimeout(() => Lyrics.center(false, true), 520); // la letra se recentra cuando el panel termina de moverse
  },

  onRoute(name) {
    if (name !== "lyrics") { this.toggleOptions(false); this.toggleTools(false); }
    this.applyWake();
  },

  // Pantalla encendida solo mientras se ve la letra y el ajuste está activo
  applyWake() {
    const want = Router.current === "lyrics" && Settings.values.keepScreenOn && !document.hidden;
    if (Native.has("setKeepScreenOn")) { Native.call("setKeepScreenOn", Boolean(want)); return; }
    try {
      if (want && "wakeLock" in navigator && !this.wake) {
        navigator.wakeLock.request("screen").then((sentinel) => {
          this.wake = sentinel;
          sentinel.addEventListener("release", () => { if (this.wake === sentinel) this.wake = null; });
        }).catch(() => {});
      } else if (!want && this.wake) {
        this.wake.release().catch(() => {});
        this.wake = null;
      }
    } catch (error) { /* no crítico */ }
  },

  // Canciones de carpetas: la letra puede estar en un archivo .lrc/.vtt/.srt/.txt junto a la canción o dentro del archivo.
  // Android la lee solo cuando se necesita (no al actualizar la biblioteca).
  async fetchNative(song) {
    if (!song || song.lyrics || !song.lyricsHint || !Native.has("readLyrics")) return;
    if (song._lyricsTried) return;
    song._lyricsTried = true;
    try {
      const answer = Native.json("readLyrics", JSON.stringify({ uri: song.uri, lrcUri: song.lrcUri || "", lyrics: song.lyricsHint, mime: song.mime || "" }));
      if (!answer || !answer.ok || !answer.b64) return;
      const bin = atob(answer.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const text = LyricsParser.decode(bytes.buffer).replace(/\r\n?/g, "\n").trim();
      if (!text) return;
      song.lyrics = { raw: text, delay: 0, updatedAt: Date.now(), source: "auto" };
      await Store.updateSong(song);
      if (Lyrics.song && Lyrics.song.id === song.id) Lyrics.load(song);
      if (typeof SongInfo !== "undefined") SongInfo.refreshIfShowing(song.id);
    } catch (error) { console.warn("No se pudo leer la letra del archivo", error); }
  }
};

/* =========================================================
   PANTALLA COLA (v1.04)
   Dibuja la cola real (Queue, en script.js): canción actual, pendientes y ya reproducidas.
   Arrastra el asa ⠿ para reordenar (o usa las flechas del teclado), ✕ para quitar, toca una fila
   para saltar a ella, «i» para ver su información. Solo dibuja: los cambios los hace Queue.
   ========================================================= */
const QueueScreen = {
  MAX_UPCOMING: 200,
  dirty: true,
  dragging: null,
  showPlayed: false,

  init() {
    const list = $("queue-list");
    list.addEventListener("click", (event) => {
      const t = event.target;
      const row = t.closest("[data-qi]");
      if (t.closest("[data-q-toggle-played]")) { this.showPlayed = !this.showPlayed; this.render(); return; }
      if (t.closest("[data-q-add]")) { this.openPicker(); return; }
      if (!row) return;
      const index = Number(row.dataset.qi);
      if (t.closest("[data-q-info]")) { SongInfo.open(Queue.ids[index], "queue"); return; }
      if (t.closest("[data-q-remove]")) { this.removeAt(index, row); return; }
      if (t.closest(".q-grip")) return;
      Player.skipTo(index);
    });
    this.initDrag(list);
    list.addEventListener("keydown", (event) => {
      const grip = event.target.closest(".q-grip");
      if (!grip) return;
      const row = grip.closest("[data-qi]");
      const index = Number(row.dataset.qi);
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const to = index + (event.key === "ArrowUp" ? -1 : 1);
        if (Queue.move(index, to)) {
          this.announce(`Movida a la posición ${to - Queue.pos} de las pendientes`);
          requestAnimationFrame(() => { const g = list.querySelector(`[data-qi="${to}"] .q-grip`); if (g) g.focus(); });
        }
      }
    });
    Settings.watch(["crossfade", "crossfadeSecs", "gapless", "shuffle", "repeat"], () => this.refreshMix());
    // La fila actual late mientras suena
    Player.onActive("play", () => this.markPlaying());
    Player.onActive("pause", () => this.markPlaying());
  },

  announce(text) { UI.toast(text); },

  // Cualquier cambio de la cola pasa por aquí
  refresh() {
    this.dirty = true;
    if (Router.current === "queue" && !this.dragging) this.render();
    this.updateSummary();
  },

  onRoute() {
    if (this.dirty) this.render();
    this.refreshMix();
  },

  markPlaying() {
    const row = document.querySelector("#queue-list .q-now");
    if (row) row.classList.toggle("is-playing", !Player.audio.paused);
  },

  updateSummary() {
    const el = $("queue-summary");
    if (!el) return;
    const total = Queue.ids.length;
    if (!total) { el.textContent = "Sin canciones"; return; }
    const secs = Queue.remainingSeconds();
    const left = Queue.upcoming().length;
    let text = `${total} ${total === 1 ? "canción" : "canciones"}`;
    if (secs > 0) text += ` · ${this.formatLong(secs)} restantes`;
    else if (left === 0) text += " · al final";
    el.textContent = text;
  },

  formatLong(seconds) {
    const mins = Math.round(seconds / 60);
    if (mins < 1) return "menos de 1 min";
    if (mins < 60) return `${mins} min`;
    return `${Math.floor(mins / 60)} h ${mins % 60} min`;
  },

  rowHTML(id, index, kind) {
    const song = Library.byId(id);
    if (!song) return "";
    const art = Covers.get(song);
    const cover = art ? `<span class="song-cover" style="background-image:url('${art}')"></span>` : `<span class="song-cover default">${Icons.note}</span>`;
    const dur = song.duration ? UI.formatTime(song.duration) : "";
    const missing = song.missing ? " missing" : "";
    const info = `<button type="button" class="icon-btn" data-q-info aria-label="Información de ${UI.escapeHTML(song.name)}">${Icons.info}</button>`;
    const title = `<strong>${UI.escapeHTML(song.name)}</strong><small>${UI.escapeHTML(song.artist || "")}${song.missing ? " · no disponible" : ""}</small>`;
    if (kind === "now") {
      return `<div class="q-row q-now${Player.audio.paused ? "" : " is-playing"}" data-qi="${index}">
        ${cover}<span class="song-details">${title}</span><span class="eq-bars" aria-hidden="true"><i></i><i></i><i></i></span>${info}</div>`;
    }
    if (kind === "played") {
      return `<div class="q-row played${missing}" data-qi="${index}">${cover}<span class="song-details">${title}</span><span class="q-dur">${dur}</span>${info}</div>`;
    }
    return `<div class="q-row${missing}" data-qi="${index}" data-q-id="${id}">
      <button type="button" class="q-grip" aria-label="Mover ${UI.escapeHTML(song.name)}. Usa las flechas arriba y abajo" title="Arrastra para reordenar">${Icons.grip}</button>
      ${cover}<span class="song-details">${title}</span><span class="q-dur">${dur}</span>${info}
      <button type="button" class="icon-btn" data-q-remove aria-label="Quitar ${UI.escapeHTML(song.name)} de la cola">${Icons.close}</button></div>`;
  },

  render() {
    this.dirty = false;
    const list = $("queue-list");
    if (!list) return;
    this.updateSummary();
    list.classList.remove("loading");
    if (!Queue.ids.length) {
      list.innerHTML = `<div class="empty-state">
        <span class="empty-ico">${Icons.queue}</span>
        <h3>Tu cola está vacía</h3>
        <p>${Library.songs.length ? "Toca una canción de la biblioteca o añade canciones a la cola." : "Importa música para empezar."}</p>
        ${Library.songs.length ? `<button type="button" class="add-music small" data-q-add>Añadir canciones</button>` : ""}</div>`;
      return;
    }
    let html = "";
    const now = Queue.pos >= 0 ? Queue.ids[Queue.pos] : null;
    if (now !== null) html += `<h3 class="q-head">Reproduciendo ahora</h3>` + this.rowHTML(now, Queue.pos, "now");
    const upcoming = Queue.upcoming();
    html += `<h3 class="q-head">A continuación<span>${upcoming.length}</span></h3>`;
    if (!upcoming.length) {
      html += `<p class="q-empty">No hay más canciones pendientes.${Settings.values.repeat === "all" ? " Al terminar, la cola vuelve a empezar." : ""}</p>`;
    } else {
      const shown = upcoming.slice(0, this.MAX_UPCOMING);
      html += `<div class="q-upcoming">` + shown.map((id, i) => this.rowHTML(id, Queue.pos + 1 + i, "up")).join("") + `</div>`;
      if (upcoming.length > shown.length) html += `<p class="q-empty">…y ${upcoming.length - shown.length} más</p>`;
    }
    const played = Queue.played();
    if (played.length) {
      html += `<button type="button" class="q-head q-toggle" data-q-toggle-played aria-expanded="${this.showPlayed}">Ya sonaron<span>${played.length}</span><i class="chev"></i></button>`;
      if (this.showPlayed) html += played.map((id, i) => this.rowHTML(id, i, "played")).join("");
    }
    list.innerHTML = html;
    this.measure();
  },

  measure() { /* las filas tienen altura fija por CSS */ },

  removeAt(index, row) {
    const done = () => { Queue.remove(index); };
    if (row && !UI.prefersReducedMotion()) {
      row.classList.add("leaving");
      setTimeout(done, 180);
    } else done();
  },

  /* ---------- Reordenar arrastrando ---------- */
  initDrag(list) {
    let drag = null;
    const rows = () => Array.from(list.querySelectorAll(".q-upcoming .q-row"));

    list.addEventListener("pointerdown", (event) => {
      const grip = event.target.closest(".q-grip");
      if (!grip || (event.pointerType === "mouse" && event.button !== 0)) return;
      const row = grip.closest(".q-row");
      const all = rows();
      const from = all.indexOf(row);
      if (from < 0) return;
      event.preventDefault();
      try { grip.setPointerCapture(event.pointerId); } catch (error) { /* no crítico */ }
      const rects = all.map((r) => r.getBoundingClientRect());
      drag = { row, grip, all, from, to: from, startY: event.clientY, h: rects[0].height, rects, scrollY: window.scrollY, pointerId: event.pointerId };
      this.dragging = drag;
      row.classList.add("dragging");
      list.classList.add("is-dragging");
      this.autoScroll();
    });

    list.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag.lastY = event.clientY;
      this.moveDrag(drag);
    });

    const end = (event) => {
      if (!drag || (event && event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
      const d = drag;
      drag = null;
      this.dragging = null;
      cancelAnimationFrame(this.scrollRaf);
      d.all.forEach((r) => { r.style.transform = ""; r.classList.remove("shift"); });
      d.row.classList.remove("dragging");
      list.classList.remove("is-dragging");
      if (d.to !== d.from) Queue.move(Queue.pos + 1 + d.from, Queue.pos + 1 + d.to);
      else if (this.dirty) this.render();
    };
    list.addEventListener("pointerup", end);
    list.addEventListener("pointercancel", end);
    list.addEventListener("lostpointercapture", end);
  },

  moveDrag(d) {
    const y = (d.lastY === undefined ? d.startY : d.lastY);
    const dy = y - d.startY + (window.scrollY - d.scrollY);
    d.row.style.transform = `translateY(${dy}px)`;
    // Fila hacia la que cae la que se arrastra: se compara el centro con el de las demás
    const center = d.rects[d.from].top + d.h / 2 + dy;
    let to = d.from;
    d.rects.forEach((rect, i) => {
      const mid = rect.top + rect.height / 2;
      if (i < d.from && center < mid) to = Math.min(to, i);
      if (i > d.from && center > mid) to = Math.max(to, i);
    });
    d.to = to;
    d.all.forEach((row, i) => {
      if (i === d.from) return;
      let shift = 0;
      if (d.from < to && i > d.from && i <= to) shift = -d.h;
      if (d.from > to && i < d.from && i >= to) shift = d.h;
      row.classList.add("shift");
      row.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  },

  // Al acercarse al borde de la pantalla, la lista se desplaza sola
  autoScroll() {
    const step = () => {
      const d = this.dragging;
      if (!d) return;
      const y = d.lastY === undefined ? d.startY : d.lastY;
      const edge = 90, speed = 14;
      if (y < edge + 60) window.scrollBy(0, -speed * Math.min(1, (edge + 60 - y) / edge));
      else if (y > window.innerHeight - edge - 70) window.scrollBy(0, speed * Math.min(1, (y - (window.innerHeight - edge - 70)) / edge));
      this.moveDrag(d);
      this.scrollRaf = requestAnimationFrame(step);
    };
    this.scrollRaf = requestAnimationFrame(step);
  },

  /* ---------- Añadir canciones a la cola ---------- */
  openPicker() {
    if (!Library.songs.length) { UI.toast("Importa música primero."); return; }
    const sheet = UI.openSheet(`
      <div class="sheet-head"><h3>Añadir a la cola</h3><button type="button" class="icon-btn" data-sheet-close aria-label="Cerrar">${Icons.close}</button></div>
      <input type="search" class="sheet-search" placeholder="Buscar canciones o artistas…" autocomplete="off" aria-label="Buscar canciones">
      <div class="sheet-list" role="list"></div>`);
    const listEl = sheet.el.querySelector(".sheet-list");
    const input = sheet.el.querySelector(".sheet-search");
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const found = Library.songs.filter((s) => !s.missing && (!q || (s.name + " " + (s.artist || "") + " " + (s.album || "")).toLowerCase().includes(q)));
      const shown = found.slice(0, 80);
      listEl.innerHTML = shown.length ? shown.map((s) => {
        const art = Covers.get(s);
        const cover = art ? `<span class="song-cover" style="background-image:url('${art}')"></span>` : `<span class="song-cover default">${Icons.note}</span>`;
        return `<div class="q-row pick" role="listitem" data-pick="${s.id}">${cover}<span class="song-details"><strong>${UI.escapeHTML(s.name)}</strong><small>${UI.escapeHTML(s.artist || "")}</small></span>
          <button type="button" class="chip-btn tiny" data-pick-next>Siguiente</button><button type="button" class="chip-btn tiny" data-pick-end>Al final</button></div>`;
      }).join("") + (found.length > shown.length ? `<p class="q-empty">Escribe para ver más (${found.length - shown.length} más)</p>` : "")
        : `<p class="q-empty">No hay resultados.</p>`;
    };
    input.addEventListener("input", draw);
    sheet.el.addEventListener("click", (event) => {
      if (event.target.closest("[data-sheet-close]")) { sheet.close(); return; }
      const row = event.target.closest("[data-pick]");
      if (!row) return;
      const id = Number(row.dataset.pick);
      if (event.target.closest("[data-pick-next]")) { Queue.add(id, "next"); UI.toast("Se reproducirá a continuación."); }
      else if (event.target.closest("[data-pick-end]")) { Queue.add(id, "end"); UI.toast("Añadida al final de la cola."); }
    });
    draw();
    setTimeout(() => input.focus({ preventScroll: true }), 120);
  },

  // Resumen del cuadro «Mezcla y transición»
  refreshMix() {
    const v = Settings.values;
    const label = $("mix-state");
    if (label) label.textContent = v.crossfade ? `Fundido ${v.crossfadeSecs || 4} s` : (v.gapless !== false ? "Continua" : "Normal");
    const secs = $("mix-secs");
    if (secs) secs.textContent = `${v.crossfadeSecs || 4} s`;
    const block = $("mix-duration");
    if (block) block.classList.toggle("disabled", !v.crossfade);
  }
};

/* =========================================================
   INFORMACIÓN DE LA CANCIÓN (v1.04)
   Muestra todo lo que se sabe de una canción: etiquetas, formato, archivo, origen, letra…
   Con la app Android también pide el detalle técnico (frecuencia de muestreo, canales, bitrate) al archivo.
   ========================================================= */
const SongInfo = {
  songId: null,
  follow: false,   // true = abierta desde el reproductor: sigue a la canción que suena
  nativeCache: new Map(),

  init() {},

  // Abre la pantalla. Sin id: la canción actual. from = pantalla de la que se viene (Atrás vuelve ahí).
  open(id, from) {
    const target = id !== undefined && id !== null ? id : Player.currentId;
    if (target === null || !Library.byId(target)) { UI.toast("Reproduce una canción para ver su información."); return; }
    this.songId = target;
    this.follow = id === undefined || id === null;
    Router.go("info", from);
  },

  onRoute() {
    if (!Library.byId(this.songId) && Player.currentId !== null) { this.songId = Player.currentId; this.follow = true; }
    this.render();
  },

  onTrackChange() { if (this.follow && Router.current === "info" && Player.currentId !== null) { this.songId = Player.currentId; this.render(); } },

  refreshIfShowing(id) { if (Router.current === "info" && this.songId === id) this.render(); },

  fmtDate(ms) {
    if (!ms) return "—";
    try { return new Date(ms).toLocaleDateString("es", { day: "numeric", month: "long", year: "numeric" }); } catch (error) { return "—"; }
  },

  fmtSize(bytes) {
    if (!bytes) return "—";
    return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
  },

  format(song) {
    const ext = ((song.fileName || "").split(".").pop() || "").toUpperCase();
    const mime = song.mime || (song.type || "");
    const names = { "audio/mpeg": "MP3", "audio/mp4": "AAC / M4A", "audio/aac": "AAC", "audio/flac": "FLAC", "audio/x-flac": "FLAC", "audio/ogg": "Ogg Vorbis", "audio/opus": "Opus", "audio/wav": "WAV", "audio/x-wav": "WAV", "audio/webm": "WebM", "audio/x-m4a": "M4A" };
    return names[mime] || (ext && ext.length <= 5 ? ext : "") || mime || "—";
  },

  lyricsStatus(song) {
    if (song.lyrics && song.lyrics.raw) {
      const raw = song.lyrics.raw;
      const synced = /\[\d{1,3}:\d{2}/.test(raw) || /-->/.test(raw);
      const words = /<\d{1,3}:\d{2}/.test(raw);
      const origin = song.lyrics.source === "auto" ? " (del archivo)" : "";
      return (words ? "Sincronizada palabra por palabra" : synced ? "Sincronizada" : "Texto sin sincronizar") + origin;
    }
    if (song.lyricsHint) return song.lyricsHint === "embedded" ? "Incluida dentro del archivo" : `Archivo .${song.lyricsHint} junto a la canción`;
    return "No tiene";
  },

  rows(song) {
    const folder = song.uri ? ((Settings.values.folders || []).find((f) => f.uri === song.folderUri) || {}).name : "";
    const e = UI.escapeHTML;
    const dash = (value) => (value ? e(String(value)) : "—");
    const track = song.track ? (song.disc ? `${song.disc}-${song.track}` : String(song.track)) : "";
    const list = [
      ["Título", dash(song.name)], ["Artista", dash(song.artist)], ["Álbum", dash(song.album)],
      ["Artista del álbum", dash(song.albumArtist && song.albumArtist !== song.artist ? song.albumArtist : "")],
      ["Género", dash(song.genre)], ["Año", dash(song.year)], ["Pista", dash(track)],
      ["Duración", song.duration ? UI.formatTime(song.duration) : "—"],
      ["Formato", dash(this.format(song))],
      ["Calidad", `<span data-info-extra="quality">${dash(song.bitrate ? Math.round(song.bitrate / 1000) + " kbps" : "")}</span>`],
      ["Frecuencia de muestreo", `<span data-info-extra="sampleRate">—</span>`],
      ["Canales", `<span data-info-extra="channels">—</span>`],
      ["Tamaño", this.fmtSize(song.size)],
      ["Archivo", dash(song.fileName)],
      ["Origen", song.uri ? `Carpeta${folder ? " «" + e(folder) + "»" : ""}${song.missing ? " · <b class=\"warn\">no disponible</b>" : ""}` : "Importada a la app"],
      ["Letra", this.lyricsStatus(song)],
      ["Añadida", this.fmtDate(song.addedAt)],
      ["Modificada", this.fmtDate(song.lastModified)]
    ];
    return list.map(([k, v]) => `<div class="info-row"><span>${k}</span><b>${v}</b></div>`).join("");
  },

  render() {
    const song = Library.byId(this.songId);
    const list = $("info-list");
    if (!song) {
      $("info-title").textContent = "Canción no encontrada";
      $("info-artist").textContent = "";
      list.innerHTML = `<p class="q-empty">Esta canción ya no está en la biblioteca.</p>`;
      $("info-links").innerHTML = "";
      return;
    }
    $("info-title").textContent = song.name || "Sin título";
    $("info-artist").textContent = song.artist || "";
    const art = Covers.get(song);
    const cover = $("info-cover");
    cover.style.backgroundImage = art ? `url("${art}")` : "";
    cover.classList.toggle("default", !art);
    cover.innerHTML = art ? "" : Icons.note;
    list.innerHTML = this.rows(song);
    const links = [];
    if (song.album) links.push(`<button type="button" class="chip-btn" data-col="album" data-key="${encodeURIComponent(LibraryBrowse.albumKey(song))}" data-parent="info">${Icons.album}<span>${UI.escapeHTML(song.album)}</span></button>`);
    if (song.artist) links.push(`<button type="button" class="chip-btn" data-col="artist" data-key="${encodeURIComponent(LibraryBrowse.artistKey(song))}" data-parent="info">${Icons.user}<span>${UI.escapeHTML(LibraryBrowse.artistKey(song))}</span></button>`);
    if (song.genre) links.push(`<button type="button" class="chip-btn" data-col="genre" data-key="${encodeURIComponent(song.genre)}" data-parent="info">${Icons.tag}<span>${UI.escapeHTML(song.genre)}</span></button>`);
    $("info-links").innerHTML = links.join("");
    this.loadNative(song);
    if (typeof AudioQuality !== "undefined") {     // v1.07: calidad real del archivo (origen)
      AudioQuality.get(song).then((info) => {
        if (this.songId !== song.id) return;
        const el = document.querySelector('[data-info-extra="quality"]');
        if (el && info) el.textContent = AudioQuality.classify(info).text;
      });
    }
  },

  // Detalle técnico desde Android (frecuencia de muestreo, canales)
  loadNative(song) {
    if (!song.uri || !Native.has("getTrackInfo")) return;
    const apply = (data) => {
      if (this.songId !== song.id) return;
      const set = (name, text) => { const el = document.querySelector(`[data-info-extra="${name}"]`); if (el) el.textContent = text; };
      if (data.sampleRate) set("sampleRate", (data.sampleRate / 1000).toFixed(data.sampleRate % 1000 ? 1 : 0) + " kHz");
      if (data.channels) set("channels", data.channels === 1 ? "Mono" : data.channels === 2 ? "Estéreo" : data.channels + " canales");
      if (data.bitrate && !song.bitrate) song.bitrate = data.bitrate;
    };
    if (this.nativeCache.has(song.id)) { apply(this.nativeCache.get(song.id)); return; }
    setTimeout(() => {
      const data = Native.json("getTrackInfo", song.uri);
      if (data) { this.nativeCache.set(song.id, data); apply(data); }
    }, 0);
  },

  play() {
    const id = this.songId;
    if (id === null || !Library.byId(id)) return;
    if (id === Player.currentId) { Player.toggle(); return; }
    Player.play(id, { context: Library.playableIds() });
  },

  playNext() {
    const id = this.songId;
    if (id === null || !Library.byId(id)) return;
    if (id === Player.currentId) { UI.toast("Esta canción ya está sonando."); return; }
    if (Player.currentId === null) { this.play(); return; }
    Queue.add(id, "next");
    UI.toast("Se reproducirá a continuación.");
  },

  edit() {
    if (this.songId === null) return;
    Editor.open(this.songId);
  }
};

/* =========================================================
   BIBLIOTECA POR CARPETAS (v1.04) — LibraryScan
   Solo en la app Android: la persona elige carpetas (selector del sistema, permiso persistente) y Android
   lee los archivos. La app NO vigila las carpetas: solo se revisan al pulsar «Actualizar biblioteca»
   (o al añadir una carpeta, que se lee una vez).
   Android entrega los archivos por lotes; aquí se concilian con lo que ya hay:
     nueva · actualizada (cambió el archivo) · sin cambios · restaurada (volvió a estar disponible)
     no disponible (ya no está o la carpeta es inaccesible) · duplicada · ignorada (la persona la quitó)
   Lo que la persona editó a mano (título, artista, carátula, letra) nunca se sobrescribe.
   ========================================================= */
const LibraryScan = {
  running: false,
  session: null,
  watchdog: 0,
  lastResult: null,

  init() {
    Native.on("folderPicked", (data) => this.onPicked(data));
    Native.on("folderCancelled", () => { this.picking = false; });
    Native.on("scanProgress", (data) => this.onProgress(data));
    Native.on("scanBatch", (data) => this.onBatch(data));
    Native.on("scanDone", (data) => this.onDone(data));

    const list = $("folder-list");
    if (list) list.addEventListener("click", (event) => {
      const row = event.target.closest("[data-fi]");
      if (!row) return;
      const folder = (Settings.values.folders || [])[Number(row.dataset.fi)];
      if (!folder) return;
      if (event.target.closest("[data-folder-scan]")) this.start({ folders: [folder.uri] });
      else if (event.target.closest("[data-folder-remove]")) this.removeFolder(folder.uri);
    });
  },

  supported() {
    const info = Native.info();
    return Boolean(info && info.folders && Native.has("pickFolder") && Native.has("scanLibrary"));
  },

  /* ---------- Carpetas ---------- */

  addFolder() {
    if (!this.supported()) {
      UI.toast(Native.available ? "Este Android no permite elegir carpetas (hace falta Android 8 o superior)." : Native.oldShell ? "Esta versión de la app es antigua y no puede acceder a tus carpetas. Instala la última versión." : "Elegir carpetas solo está disponible en la app de Android.");
      return;
    }
    if (this.running) { UI.toast("Espera a que termine la actualización."); return; }
    this.picking = true;
    Native.call("pickFolder");
  },

  async onPicked(data) {
    this.picking = false;
    if (!data || !data.uri) return;
    const folders = (Settings.values.folders || []).slice();
    if (folders.some((f) => f.uri === data.uri)) { UI.toast("Esa carpeta ya está añadida."); return; }
    // Una subcarpeta de una carpeta ya añadida no aporta nada nuevo (los archivos se reconocen por su identificador)
    const parent = folders.find((f) => data.uri.startsWith(f.uri + "%2F"));
    if (parent) {
      Native.call("releaseFolder", data.uri);
      UI.toast(`Ya está incluida dentro de «${parent.name}».`);
      return;
    }
    folders.push({ uri: data.uri, name: data.name || "Carpeta", addedAt: Date.now(), lastScan: 0, count: 0 });
    await Settings.set("folders", folders);
    this.renderFolders();
    UI.toast(`Carpeta «${data.name || "Carpeta"}» añadida. Leyendo canciones…`);
    this.start({ folders: [data.uri], reason: "add" });
  },

  async removeFolder(uri) {
    const folder = (Settings.values.folders || []).find((f) => f.uri === uri);
    if (!folder) return;
    if (this.running) { UI.toast("Espera a que termine la actualización."); return; }
    const songs = Library.songs.filter((s) => s.folderUri === uri);
    const text = songs.length
      ? `¿Quitar la carpeta «${folder.name}»? Sus ${songs.length} canciones saldrán de la biblioteca. Tus archivos no se borran.`
      : `¿Quitar la carpeta «${folder.name}»?`;
    if (!(await UI.confirm(text, "Quitar", true))) return;
    await this.removeSongs(songs);
    Native.call("releaseFolder", uri);
    await Settings.set("folders", (Settings.values.folders || []).filter((f) => f.uri !== uri));
    this.renderFolders();
    UI.renderAll();
    UI.toast("Carpeta quitada.");
  },

  // Quita canciones de la biblioteca (sin tocar sus archivos)
  async removeSongs(songs) {
    if (!songs.length) return;
    const ids = new Set(songs.map((s) => s.id));
    if (ids.has(Player.currentId)) Player.stop();
    try { await Store.removeSongs(songs.map((s) => s.id)); } catch (error) { console.error(error); }
    Library.songs = Library.songs.filter((s) => !ids.has(s.id));
    songs.forEach((s) => { Covers.release(s.id); Queue.removeId(s.id); });
    LibraryBrowse.invalidate();
  },

  renderFolders() {
    const box = $("folder-list");
    if (!box) return;
    const supported = this.supported();
    const addBtn = $("folder-add"), scanBtn = $("scan-btn");
    [addBtn, scanBtn].forEach((btn) => { if (btn) { btn.classList.toggle("disabled", !supported); btn.setAttribute("aria-disabled", String(!supported)); } });
    const text = $("folders-text");
    const folders = Settings.values.folders || [];
    if (!supported) {
      if (text) text.textContent = Native.available
        ? "Este Android no permite elegir carpetas. Puedes importar archivos sueltos."
        : Native.oldShell
          ? "Esta versión de la app es antigua y no puede acceder a tus carpetas. Instala la última versión para elegirlas."
          : "Elegir carpetas está disponible en la app de Android. En el navegador puedes importar archivos sueltos.";
      box.innerHTML = "";
      return;
    }
    if (text) text.textContent = "Elige las carpetas que Pulsar RM puede leer. El permiso se conserva entre sesiones y puedes quitarlo cuando quieras.";
    if (!folders.length) {
      box.innerHTML = `<div class="folder-empty">${Icons.folder}<span>Aún no hay carpetas. Añade la carpeta donde guardas tu música.</span></div>`;
      return;
    }
    box.innerHTML = folders.map((f, i) => {
      const count = Library.songs.reduce((n, s) => n + (s.folderUri === f.uri ? 1 : 0), 0);
      const missing = Library.songs.reduce((n, s) => n + (s.folderUri === f.uri && s.missing ? 1 : 0), 0);
      const last = f.lastScan ? "Revisada " + this.when(f.lastScan) : "Sin revisar";
      return `<div class="folder-row" data-fi="${i}">
        <span class="folder-ico">${Icons.folder}</span>
        <span class="folder-info"><strong>${UI.escapeHTML(f.name)}</strong>
          <small>${count} ${count === 1 ? "canción" : "canciones"}${missing ? ` · ${missing} no disponibles` : ""} · ${last}</small></span>
        <button type="button" class="icon-btn" data-folder-scan aria-label="Actualizar ${UI.escapeHTML(f.name)}" title="Actualizar esta carpeta">${Icons.refresh}</button>
        <button type="button" class="icon-btn" data-folder-remove aria-label="Quitar ${UI.escapeHTML(f.name)}" title="Quitar carpeta">${Icons.trash}</button>
      </div>`;
    }).join("");
  },

  when(ms) {
    const diff = Date.now() - ms;
    if (diff < 60000) return "hace un momento";
    if (diff < 3600000) return `hace ${Math.round(diff / 60000)} min`;
    if (diff < 86400000) return `hace ${Math.round(diff / 3600000)} h`;
    try { return new Date(ms).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" }); } catch (error) { return ""; }
  },

  renderLast() {
    const el = $("scan-last");
    const last = Settings.values.lastScan;
    if (el) el.textContent = last && last.at ? `Última actualización: ${this.when(last.at)}${last.cancelled ? " (cancelada)" : ""}.` : "Todavía no se ha actualizado la biblioteca.";
    const result = $("scan-result");
    if (!result) return;
    if (this.lastResult) { result.innerHTML = this.lastResult; result.classList.remove("hidden"); }
  },

  /* ---------- Actualizar ---------- */

  async start(opts = {}) {
    if (this.running) { UI.toast("Ya se está actualizando la biblioteca."); return; }
    if (!this.supported()) {
      UI.toast(Native.available ? "Este Android no permite leer carpetas." : Native.oldShell ? "Esta versión de la app es antigua y no puede acceder a tus carpetas. Instala la última versión." : "Actualizar carpetas solo está disponible en la app de Android.");
      return;
    }
    if (Library.importing) { UI.toast("Espera a que termine la importación."); return; }
    const all = (Settings.values.folders || []).map((f) => f.uri);
    const targets = (opts.folders || all).filter((uri) => all.includes(uri));
    if (!targets.length) {
      UI.toast("Primero añade una carpeta de música.");
      return;
    }
    // Carpetas cuyo permiso ya no existe (se quitó desde los ajustes de Android)
    const persisted = Native.has("getPersistedFolders") ? Native.json("getPersistedFolders") : null;
    const lost = persisted && Array.isArray(persisted.folders) ? targets.filter((uri) => !persisted.folders.includes(uri)) : [];

    const byKey = new Map(), sig = new Map(), known = {};
    const importedSig = new Set();
    Library.songs.forEach((s) => {
      if (s.uri && s.docKey) { byKey.set(s.docKey, s); known[s.docKey] = (s.lastModified || 0) + ":" + (s.size || 0); }
      if (s.fileName && s.size) sig.set(s.fileName + "|" + s.size, s);
    });
    this.session = {
      targets: new Set(targets), byKey, sig, seen: new Set(), lost,
      ignored: new Set(Settings.values.ignoredKeys || []),
      added: [], touched: new Map(), counts: { added: 0, updated: 0, unchanged: 0, restored: 0, duplicates: 0, ignored: 0, missing: 0, found: 0 },
      startedAt: Date.now(), reason: opts.reason || "manual", persistChain: Promise.resolve(), flushed: 0
    };
    this.running = true;
    this.lastResult = "";
    this.setProgress({ phase: "start" });
    this.touchWatchdog();
    const options = { folders: targets.filter((uri) => !lost.includes(uri)), known };
    if (!options.folders.length) { this.onDone({ ok: true, errors: [] }); return; }
    const answer = Native.call("scanLibrary", JSON.stringify(options));
    if (answer === false || answer === "false") this.fail("Android no pudo empezar la lectura.");
  },

  cancel() {
    if (!this.running) return;
    Native.call("cancelScan");
    this.session.cancelled = true;
    this.setProgressText("Cancelando…");
  },

  touchWatchdog() {
    clearInterval(this.watchdog);
    this.last = Date.now();
    this.watchdog = setInterval(() => {
      if (Date.now() - this.last > 90000) { Native.call("cancelScan"); this.fail("Android dejó de responder durante la lectura."); }
    }, 5000);
  },

  fail(message) {
    if (!this.running) return;
    clearInterval(this.watchdog);
    this.running = false;
    this.session = null;
    this.setProgress({ phase: "end" });
    this.lastResult = `<p class="warn-text">${UI.escapeHTML(message)}</p>`;
    this.renderLast();
    UI.toast(message);
  },

  // ----- progreso -----
  setProgress(data) {
    const box = $("scan-progress"), fill = $("scan-fill"), btn = $("scan-btn");
    if (!box) return;
    const on = this.running;
    box.classList.toggle("hidden", !on);
    if (btn) { btn.disabled = on; btn.classList.toggle("busy", on); }
    document.querySelectorAll("[data-folder-scan]").forEach((b) => { b.disabled = on; });
    if (!on) { if (fill) fill.style.width = "0%"; box.classList.remove("indeterminate"); return; }
    const total = Number(data.total) || 0, done = Number(data.done) || 0;
    box.classList.toggle("indeterminate", !total);
    if (fill) fill.style.width = total ? Math.min(100, Math.round((done / total) * 100)) + "%" : "";
    let text = "Preparando…";
    if (data.phase === "listing") text = `Buscando archivos de audio… ${data.found || 0}`;
    else if (data.phase === "reading") text = `Leyendo información: ${done} de ${total}`;
    else if (data.phase === "finishing") text = "Guardando…";
    this.setProgressText(text);
  },

  setProgressText(text) { const el = $("scan-text"); if (el) el.textContent = text; },

  onProgress(data) {
    if (!this.running || !data) return;
    this.touchWatchdog();
    if (!this.session.cancelled) this.setProgress(data);
  },

  /* ---------- Conciliación ---------- */

  songFromItem(it) {
    const m = it.meta || {};
    const parsed = Library.parseFileName(it.fileName);
    const song = {
      name: m.title || parsed.title,
      artist: m.artist || parsed.artist,
      fileName: it.fileName,
      uri: it.uri, docKey: it.docKey, folderUri: it.folderUri,
      mime: it.mime || "", size: it.size || 0, lastModified: it.lastModified || 0,
      duration: Number(m.duration) || 0,
      addedAt: Date.now(),
      lyrics: null, cover: null
    };
    this.applyMeta(song, it);
    return song;
  },

  // Copia la información leída del archivo sin pisar lo que la persona editó
  applyMeta(song, it) {
    const m = it.meta || {};
    const parsed = Library.parseFileName(it.fileName);
    if (!song.edited) {
      song.name = m.title || parsed.title;
      song.artist = m.artist || parsed.artist;
    }
    song.album = m.album || "";
    song.albumArtist = m.albumArtist || "";
    song.genre = m.genre || "";
    song.year = Number(m.year) || 0;
    song.track = Number(m.track) || 0;
    song.disc = Number(m.disc) || 0;
    if (Number(m.duration)) song.duration = Number(m.duration);
    song.bitrate = Number(m.bitrate) || song.bitrate || 0;
    if (song.custom) ["album", "albumArtist", "genre", "year", "artist"].forEach((k) => { if (k in song.custom) song[k] = song.custom[k]; }); // v1.07: lo editado en «Editar el álbum» no se pisa
    song.coverFile = m.coverFile || "";
    song.lyricsHint = m.lyricsHint || "";
    song.lrcUri = m.lrcUri || "";
    if (it.mime) song.mime = it.mime;
    song.size = it.size || song.size;
    song.lastModified = it.lastModified || song.lastModified;
    song.uri = it.uri || song.uri;
    song.folderUri = it.folderUri || song.folderUri;
    delete song._lyricsTried;
  },

  onBatch(data) {
    if (!this.running || !data || !Array.isArray(data.items)) return;
    this.touchWatchdog();
    const s = this.session;
    const c = s.counts;
    data.items.forEach((it) => {
      if (!it || !it.docKey || !it.uri) return;
      if (s.seen.has(it.docKey)) return; // la misma canción llegó por dos carpetas solapadas
      s.seen.add(it.docKey);
      c.found++;
      if (s.ignored.has(it.docKey)) { c.ignored++; return; }
      const existing = s.byKey.get(it.docKey);
      if (existing) {
        const wasMissing = existing.missing;
        if (wasMissing) { existing.missing = false; c.restored++; }
        if (it.unchanged || !it.meta) {
          c.unchanged++;
          if (it.uri !== existing.uri || (it.folderUri && it.folderUri !== existing.folderUri) || wasMissing) {
            existing.uri = it.uri; existing.folderUri = it.folderUri || existing.folderUri;
            s.touched.set(existing.id, existing);
          }
        } else {
          this.applyMeta(existing, it);
          if (!wasMissing) c.updated++;
          s.touched.set(existing.id, existing);
          if (Lyrics.song && Lyrics.song.id === existing.id) { /* la letra sigue siendo la guardada */ }
        }
        return;
      }
      const key = it.fileName + "|" + (it.size || 0);
      if (it.size && s.sig.has(key)) { c.duplicates++; return; } // el mismo archivo ya está (importado a mano o en otra carpeta)
      const song = this.songFromItem(it);
      s.sig.set(key, song);
      s.added.push(song);
      c.added++;
    });
    if (s.added.length >= 150) this.flush();
  },

  // Guarda lo nuevo por tandas, así se ve aparecer la biblioteca durante una lectura larga
  flush() {
    const s = this.session;
    if (!s || !s.added.length) return;
    const batch = s.added.splice(0, s.added.length);
    s.persistChain = s.persistChain.then(async () => {
      try {
        await Store.addSongs(batch);
        batch.forEach((song) => { Library.songs.push(song); s.byKey.set(song.docKey, song); });
        s.flushed += batch.length;
        LibraryBrowse.invalidate();
        this.softRender();
      } catch (error) {
        console.error("No se pudieron guardar las canciones leídas", error);
        s.saveError = error;
      }
    });
  },

  softRender() {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => { UI.updateCount(); UI.renderLibrary(); UI.renderHome(); this.renderFolders(); LibraryBrowse.stats(); }, 350);
  },

  async onDone(data) {
    if (!this.running) return;
    const s = this.session;
    clearInterval(this.watchdog);
    this.setProgress({ phase: "finishing", total: 0 });
    data = data || {};
    const cancelled = Boolean(s.cancelled || data.cancelled);
    this.flush();
    await s.persistChain;

    const errors = Array.isArray(data.errors) ? data.errors.slice() : [];
    s.lost.forEach((uri) => errors.push({ folderUri: uri, reason: "permission" }));
    const badFolders = new Set(errors.map((e) => e.folderUri));

    // Lo que ya no está (o está en una carpeta inaccesible) se marca como no disponible, no se borra
    if (!cancelled) {
      Library.songs.forEach((song) => {
        if (!song.uri || !s.targets.has(song.folderUri) || song.missing) return;
        if (!s.seen.has(song.docKey) && !s.ignored.has(song.docKey)) { song.missing = true; s.counts.missing++; s.touched.set(song.id, song); }
      });
    }
    try {
      if (s.touched.size) await Store.updateSongs(Array.from(s.touched.values()));
    } catch (error) { console.error(error); s.saveError = error; }

    const now = Date.now();
    const folders = (Settings.values.folders || []).map((f) => s.targets.has(f.uri) && !badFolders.has(f.uri) && !cancelled ? { ...f, lastScan: now } : f);
    const summary = { at: now, cancelled, ms: now - s.startedAt, ...s.counts, errors: errors.length };
    this.running = false;
    this.session = null;
    this.setProgress({ phase: "end" });
    await Settings.set("folders", folders);
    await Settings.set("lastScan", summary);
    Queue.prune();
    Library.songs.sort((a, b) => (a.addedAt - b.addedAt) || (a.id - b.id));
    LibraryBrowse.invalidate();
    UI.renderAll();
    this.renderFolders();
    this.showResult(summary, errors, s.saveError);
    if (Library.songs.length) Library.requestPersistence();
  },

  showResult(r, errors, saveError) {
    const chips = [];
    const chip = (n, label, cls) => { if (n) chips.push(`<span class="res-chip ${cls || ""}"><b>${n}</b> ${label}</span>`); };
    chip(r.added, r.added === 1 ? "nueva" : "nuevas", "good");
    chip(r.updated, r.updated === 1 ? "actualizada" : "actualizadas");
    chip(r.restored, r.restored === 1 ? "recuperada" : "recuperadas", "good");
    chip(r.missing, "no disponibles", "warn");
    chip(r.duplicates, r.duplicates === 1 ? "duplicada omitida" : "duplicadas omitidas");
    chip(r.ignored, r.ignored === 1 ? "ignorada" : "ignoradas");
    chip(r.unchanged, "sin cambios");
    const noChanges = !r.added && !r.updated && !r.restored && !r.missing;
    let title = r.cancelled ? "Actualización cancelada" : noChanges ? "Todo está al día" : "Biblioteca actualizada";
    let html = `<div class="res-head">${r.cancelled ? Icons.warn : Icons.check}<strong>${title}</strong><small>${(r.ms / 1000).toFixed(r.ms < 10000 ? 1 : 0)} s · ${r.found} archivos de audio</small></div>`;
    if (chips.length) html += `<div class="res-chips">${chips.join("")}</div>`;
    if (errors.length) {
      const names = errors.map((e) => {
        const folder = (Settings.values.folders || []).find((f) => f.uri === e.folderUri);
        const why = e.reason === "permission" ? "sin permiso: vuelve a añadirla" : "no se pudo leer";
        return `${UI.escapeHTML(folder ? folder.name : "Carpeta")} (${why})`;
      });
      html += `<p class="warn-text">Carpetas con problemas: ${names.join(", ")}.</p>`;
    }
    if (saveError) html += `<p class="warn-text">Algunas canciones no se pudieron guardar${saveError.name === "QuotaExceededError" ? " (sin espacio)" : ""}.</p>`;
    if (r.missing) html += `<p class="res-note">Las no disponibles se conservan por si vuelve la carpeta. Puedes quitarlas con «Quitar no disponibles».</p>`;
    this.lastResult = html;
    this.renderLast();
    UI.toast(r.cancelled ? "Actualización cancelada." : noChanges ? "La biblioteca ya estaba al día." : `Biblioteca actualizada: ${r.added} nuevas.`);
  },

  /* ---------- Acciones de Ajustes ---------- */

  async restoreIgnored() {
    const n = (Settings.values.ignoredKeys || []).length;
    if (!n) return;
    await Settings.set("ignoredKeys", []);
    LibraryScan.refreshManage();
    UI.toast(`${n} ${n === 1 ? "archivo vuelve" : "archivos vuelven"} a estar permitidos. Pulsa «Actualizar biblioteca» para traerlos.`);
  },

  async pruneMissing() {
    const gone = Library.songs.filter((s) => s.missing);
    if (!gone.length) return;
    if (!(await UI.confirm(`¿Quitar ${gone.length} ${gone.length === 1 ? "canción no disponible" : "canciones no disponibles"} de la biblioteca?`, "Quitar", true))) return;
    await this.removeSongs(gone);
    UI.renderAll();
    this.renderFolders();
    this.refreshManage();
    UI.toast("Listo.");
  },

  refreshManage() {
    const restore = $("restore-ignored"), prune = $("prune-missing");
    const ignored = (Settings.values.ignoredKeys || []).length;
    const missing = Library.songs.reduce((n, s) => n + (s.missing ? 1 : 0), 0);
    if (restore) { restore.classList.toggle("hidden", !ignored); restore.textContent = `Restaurar quitadas (${ignored})`; }
    if (prune) { prune.classList.toggle("hidden", !missing); prune.textContent = `Quitar no disponibles (${missing})`; }
  }
};

/* =========================================================
   EXPLORAR LA BIBLIOTECA (v1.04) — Canciones · Álbumes · Artistas · Géneros
   Agrupa lo que ya hay en Library.songs (no guarda nada propio). Cada grupo se abre en la pantalla
   «Álbum / Artista / Género», que lista sus canciones y permite reproducirlas o mezclarlas.
   ========================================================= */
const LibraryBrowse = {
  tab: "songs",
  col: null,        // { kind, key } de la colección abierta
  cache: null,

  init() {
    this.tab = ["songs", "albums", "artists", "genres"].includes(Settings.values.libTab) ? Settings.values.libTab : "songs";
    const open = (event) => {
      const el = event.target.closest("[data-col]");
      if (!el) return;
      event.preventDefault();
      this.open(el.dataset.col, decodeURIComponent(el.dataset.key || ""), el.dataset.parent);
    };
    document.addEventListener("click", open);
    this.syncTabs();
  },

  invalidate() { this.cache = null; },

  // Claves de agrupación
  unknownArtist(name) { return !name || /^(archivo local|desconocido|<unknown>|unknown)$/i.test(String(name).trim()); },
  artistKey(song) { return this.unknownArtist(song.artist) ? "Artista desconocido" : String(song.artist).trim(); },
  albumKey(song) {
    if (!song.album) return "||";
    return String(song.album).trim() + "||" + String(song.albumArtist || song.artist || "").trim();
  },
  albumName(key) { const i = key.indexOf("||"); return i <= 0 ? "Sin álbum" : key.slice(0, i); },
  albumArtist(key) { const i = key.indexOf("||"); return i < 0 ? "" : key.slice(i + 2); },
  genreKey(song) { return song.genre ? String(song.genre).trim() : ""; },

  groups() {
    if (this.cache && this.cache.n === Library.songs.length) return this.cache;
    const albums = new Map(), artists = new Map(), genres = new Map();
    const add = (map, key, song) => {
      let g = map.get(key);
      if (!g) { g = { key, songs: [], seconds: 0, art: null, albums: new Set() }; map.set(key, g); }
      g.songs.push(song);
      g.seconds += song.duration || 0;
      if (!g.art && (song.cover || song.coverFile)) g.art = song;
      if (song.album) g.albums.add(song.album);
    };
    Library.songs.forEach((song) => {
      add(albums, this.albumKey(song), song);
      add(artists, this.artistKey(song), song);
      const genre = this.genreKey(song);
      if (genre) add(genres, genre, song);
    });
    const byName = (a, b) => a.key.localeCompare(b.key, "es", { sensitivity: "base", numeric: true });
    this.cache = {
      n: Library.songs.length,
      albums: Array.from(albums.values()).sort((a, b) => (a.key === "||") - (b.key === "||") || byName(a, b)),
      artists: Array.from(artists.values()).sort((a, b) => (a.key === "Artista desconocido") - (b.key === "Artista desconocido") || byName(a, b)),
      genres: Array.from(genres.values()).sort(byName)
    };
    return this.cache;
  },

  /* ---------- Pestañas ---------- */

  setTab(tab) {
    if (!["songs", "albums", "artists", "genres"].includes(tab) || tab === this.tab) return;
    this.tab = tab;
    Settings.set("libTab", tab);
    this.syncTabs();
    UI.el.songList.classList.remove("animate");
    UI.renderLibrary();
  },

  syncTabs() {
    document.querySelectorAll("[data-lib-tab]").forEach((btn) => {
      const on = btn.dataset.libTab === this.tab;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", String(on));
    });
  },

  // Dibuja las pestañas Álbumes/Artistas/Géneros. Devuelve false en «Canciones» (la lista normal la dibuja UI.renderLibrary).
  render(query) {
    const songs = $("song-list"), grid = $("album-grid"), list = $("group-list");
    if (!songs || !grid || !list) return false;
    this.renderBanner();
    const tab = this.tab;
    songs.classList.toggle("hidden", tab !== "songs");
    grid.classList.toggle("hidden", tab !== "albums");
    list.classList.toggle("hidden", tab === "songs" || tab === "albums");
    if (tab === "songs") return false;
    if (!Library.songs.length) {
      const target = tab === "albums" ? grid : list;
      target.innerHTML = UI.emptyState(false);
      return true;
    }
    const g = this.groups();
    const match = (group, text) => !query || text.toLowerCase().includes(query);
    if (tab === "albums") {
      const items = g.albums.filter((x) => match(x, this.albumName(x.key) + " " + this.albumArtist(x.key)));
      grid.innerHTML = items.length ? items.map((x, i) => this.albumCard(x, i)).join("") : this.noResults(query);
    } else if (tab === "artists") {
      const items = g.artists.filter((x) => match(x, x.key));
      list.innerHTML = items.length ? items.map((x, i) => this.groupRow("artist", x, i)).join("") : this.noResults(query);
    } else {
      const items = g.genres.filter((x) => match(x, x.key));
      list.innerHTML = items.length ? items.map((x, i) => this.groupRow("genre", x, i)).join("")
        : (g.genres.length ? this.noResults(query) : `<div class="empty"><div class="empty-icon">${Icons.tag}</div><h3>Sin géneros</h3><p>Los géneros se leen de las etiquetas de los archivos de tus carpetas.</p></div>`);
    }
    return true;
  },

  noResults(query) {
    return `<div class="empty"><div class="empty-icon">${Icons.note}</div><h3>${query ? "Sin resultados" : "Nada por aquí"}</h3><p>${query ? "Prueba con otro nombre." : ""}</p></div>`;
  },

  coverStyle(group) {
    const url = group.art ? Covers.get(group.art) : null;
    return url ? `style="background-image:url('${url}')"` : "";
  },

  albumCard(group, i) {
    const name = this.albumName(group.key), artist = this.albumArtist(group.key);
    const has = Boolean(group.art);
    return `<button type="button" class="album-card" data-col="album" data-key="${encodeURIComponent(group.key)}" style="--i:${Math.min(i, 10)}">
      <span class="album-art${has ? "" : " default"}" ${this.coverStyle(group)}>${has ? "" : Icons.note}</span>
      <strong>${UI.escapeHTML(name)}</strong>
      <small>${UI.escapeHTML(this.unknownArtist(artist) ? "Artista desconocido" : artist)} · ${group.songs.length}</small></button>`;
  },

  groupRow(kind, group, i) {
    const n = group.songs.length;
    const sub = kind === "artist"
      ? `${n} ${n === 1 ? "canción" : "canciones"}${group.albums.size ? ` · ${group.albums.size} ${group.albums.size === 1 ? "álbum" : "álbumes"}` : ""}`
      : `${n} ${n === 1 ? "canción" : "canciones"}`;
    const has = Boolean(group.art);
    const initial = UI.escapeHTML((group.key.trim()[0] || "?").toUpperCase());
    return `<button type="button" class="song-item group-row" data-col="${kind}" data-key="${encodeURIComponent(group.key)}" style="--i:${Math.min(i, 10)}">
      <span class="song-cover${kind === "artist" ? " round" : ""}${has ? "" : " default"}" ${this.coverStyle(group)}>${has ? "" : `<b>${initial}</b>`}</span>
      <span class="song-details"><strong>${UI.escapeHTML(group.key)}</strong><small>${sub}</small></span>
      <span class="chev-right" aria-hidden="true"></span></button>`;
  },

  /* ---------- Aviso encima de la lista ---------- */

  renderBanner() {
    const box = $("lib-banner");
    if (!box) return;
    const missing = Library.songs.reduce((n, s) => n + (s.missing ? 1 : 0), 0);
    let html = "";
    if (missing) {
      html = `<span>${Icons.warn}</span><p>${missing} ${missing === 1 ? "canción no está disponible" : "canciones no están disponibles"}. Revisa tus carpetas.</p><button type="button" class="chip-btn" data-jump="library">Revisar</button>`;
    } else if (!Library.songs.length && LibraryScan.supported() && !(Settings.values.folders || []).length) {
      html = `<span>${Icons.folder}</span><p>Elige la carpeta donde guardas tu música.</p><button type="button" class="chip-btn" data-action="folder-add">Elegir carpeta</button>`;
    }
    box.innerHTML = html;
    box.classList.toggle("hidden", !html);
  },

  /* ---------- Colección (álbum, artista o género) ---------- */

  songsOf(kind, key) {
    const list = Library.songs.filter((song) =>
      kind === "album" ? this.albumKey(song) === key
        : kind === "artist" ? this.artistKey(song) === key
          : this.genreKey(song) === key);
    const byName = (a, b) => String(a.name).localeCompare(String(b.name), "es", { sensitivity: "base", numeric: true });
    if (kind === "album") list.sort((a, b) => ((a.disc || 1) - (b.disc || 1)) || ((a.track || 9999) - (b.track || 9999)) || byName(a, b));
    else if (kind === "artist") list.sort((a, b) => String(a.album || "~").localeCompare(String(b.album || "~"), "es") || ((a.track || 9999) - (b.track || 9999)) || byName(a, b));
    else list.sort(byName);
    return list;
  },

  open(kind, key, parent) {
    if (!["album", "artist", "genre"].includes(kind)) return;
    this.col = { kind, key };
    if (Router.current === "collection") { this.renderCollection(); window.scrollTo(0, 0); return; }
    Router.go("collection", parent || (Router.current === "library" ? undefined : Router.current));
  },

  onRoute() { this.renderCollection(); },

  currentIds() {
    if (!this.col) return [];
    return this.songsOf(this.col.kind, this.col.key).filter((s) => !s.missing).map((s) => s.id);
  },

  renderCollection() {
    const list = $("col-list");
    if (!list || !this.col) return;
    const { kind, key } = this.col;
    const songs = this.songsOf(kind, key);
    const title = kind === "album" ? this.albumName(key) : key;
    const secs = songs.reduce((n, s) => n + (s.duration || 0), 0);
    const extra = kind === "album" ? this.albumArtist(key) : "";
    const kindLabel = { album: "Álbum", artist: "Artista", genre: "Género" }[kind];
    $("col-title").textContent = title || kindLabel;
    $("col-sub").textContent = [kindLabel, extra && !this.unknownArtist(extra) ? extra : "", `${songs.length} ${songs.length === 1 ? "canción" : "canciones"}`, secs ? LibraryBrowse.long(secs) : ""].filter(Boolean).join(" · ");
    if (typeof MusicEdit !== "undefined") MusicEdit.syncCollectionButton();
    list.classList.add("animate");
    list.innerHTML = songs.length ? songs.map((s, i) => UI.songRow(s, i)).join("")
      : `<div class="empty"><div class="empty-icon">${Icons.note}</div><h3>Ya no hay canciones aquí</h3><p>Se quitaron de la biblioteca.</p></div>`;
    UI.markPlaying();
  },

  long(seconds) {
    const mins = Math.round(seconds / 60);
    return mins < 60 ? `${Math.max(1, mins)} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
  },

  play(shuffle) {
    const ids = this.currentIds();
    if (!ids.length) { UI.toast("No hay canciones disponibles aquí."); return; }
    const first = shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0];
    const start = () => Player.play(first, { context: ids });
    if (shuffle && !Settings.values.shuffle) Settings.set("shuffle", true).then(start);
    else start();
  },

  /* ---------- Estadísticas (Ajustes → Biblioteca musical) ---------- */

  stats() {
    const box = $("lib-stats");
    if (!box) return;
    const songs = Library.songs;
    if (!songs.length) { box.innerHTML = `<p class="set-hint">Cuando tengas canciones verás aquí un resumen.</p>`; return; }
    const g = this.groups();
    const secs = songs.reduce((n, s) => n + (s.duration || 0), 0);
    const withLyrics = songs.filter((s) => (s.lyrics && s.lyrics.raw) || s.lyricsHint).length;
    const withCover = songs.filter((s) => s.cover || s.coverFile).length;
    const missing = songs.filter((s) => s.missing).length;
    const fromFolders = songs.filter((s) => s.uri).length;
    const cell = (n, label) => `<div class="stat"><b>${n}</b><span>${label}</span></div>`;
    box.innerHTML = [
      cell(songs.length, "canciones"),
      cell(g.albums.filter((x) => x.key !== "||").length, "álbumes"),
      cell(g.artists.filter((x) => x.key !== "Artista desconocido").length, "artistas"),
      cell(g.genres.length, "géneros"),
      cell(this.long(secs), "de música"),
      cell(withLyrics, "con letra"),
      cell(withCover, "con portada"),
      cell(fromFolders, "de carpetas"),
      missing ? cell(missing, "no disponibles") : ""
    ].join("");
  }
};

/* =========================================================
   RENDIMIENTO Y PANTALLA (v1.04)
   Hz ≠ FPS:
     · Hz  = veces por segundo que la PANTALLA se actualiza (60, 90, 120). Solo Android puede cambiarlo
             (elige un modo de pantalla); una página web no puede.
     · FPS = cuadros por segundo que la APP dibuja en sus propias animaciones (letras, vista previa).
   Perfil de Hz:
     · Con la app Android: se pide a Android el modo de pantalla con esa tasa (setRefreshRate). Solo se
       ofrecen las tasas que el dispositivo declara compatibles.
     · Sin app (navegador) o si Android no puede cambiarlo: no se puede cambiar la pantalla. La mejor alternativa
       real es limitar a esa tasa los cuadros que dibuja la app (así un perfil de 60 Hz ahorra batería en una
       pantalla de 120 Hz). Se explica en la propia pantalla de Ajustes.
   ========================================================= */
const Performance = {
  display: { currentHz: 60, maxHz: 60, rates: [60], native: false, switchable: false, measured: 0 },
  measuring: false,
  lastMeasure: 0,
  applied: null,     // resultado de la última petición a Android { ok, hz }
  RATES: [60, 90, 120, 144],

  init() {
    this.readNative();
    Settings.watch(["refreshHz"], (value, key, initial) => this.applyHz(initial));
    Settings.watch(["animations", "visualFx"], () => this.applyFx());
    Settings.watch(["fpsCap"], () => this.renderHz());
    Native.on("display", (data) => { this.readNative(data); this.renderHz(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && Router.current === "settings") this.measure(); });
    this.applyFx();
  },

  afterLoad() {
    this.recommend();
    this.measure();
  },

  snap(hz) {
    const list = [24, 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 240];
    return list.reduce((best, rate) => (Math.abs(rate - hz) < Math.abs(best - hz) ? rate : best), 60);
  },

  readNative(extra) {
    const info = extra || (Native.info() && Native.info().display);
    if (!info) return;
    const d = this.display;
    d.native = true;
    d.currentHz = Math.round(Number(info.currentHz) || d.currentHz);
    d.maxHz = Math.round(Number(info.maxHz) || Number(info.currentHz) || d.maxHz);
    const rates = Array.isArray(info.rates) ? info.rates.map((r) => Math.round(Number(r))).filter((r) => r >= 30) : [];
    d.rates = Array.from(new Set(rates.length ? rates : [d.maxHz])).sort((a, b) => a - b);
    d.switchable = Boolean(info.switchable) && d.rates.length > 1;
  },

  // Sin app: mide los cuadros reales del navegador (un valor de referencia, no una garantía de lo que admite la pantalla)
  measure(force) {
    if (this.measuring || document.hidden) return;
    if (!force && Date.now() - this.lastMeasure < 30000) return;
    this.measuring = true;
    const stamps = [];
    const step = (t) => {
      stamps.push(t);
      if (stamps.length < 45) { requestAnimationFrame(step); return; }
      this.measuring = false;
      this.lastMeasure = Date.now();
      const gaps = stamps.slice(1).map((v, i) => v - stamps[i]).sort((a, b) => a - b);
      const median = gaps[Math.floor(gaps.length / 2)] || 16.7;
      const hz = this.snap(1000 / median);
      this.display.measured = hz;
      if (!this.display.native) {
        this.display.currentHz = hz;
        this.display.maxHz = Math.max(hz, 60);
        this.display.rates = [60, 90, 120, 144].filter((r) => r <= hz + 5);
        if (!this.display.rates.length) this.display.rates = [60];
      }
      this.renderHz();
    };
    requestAnimationFrame(step);
  },

  // Tasa pedida que el dispositivo no admite (por ejemplo un perfil guardado de 120 en una pantalla de 60) = automático
  effective() {
    const wanted = Number(Settings.values.refreshHz) || 0;
    return wanted && this.display.rates.includes(wanted) ? wanted : 0;
  },

  select(hz) {
    hz = Number(hz) || 0;
    if (hz && !this.display.rates.includes(hz)) { UI.toast(`Tu pantalla no admite ${hz} Hz.`); return; }
    if (hz === (Number(Settings.values.refreshHz) || 0)) return;
    Settings.set("refreshHz", hz);
  },

  applyHz(initial) {
    const hz = this.effective();
    if (Native.has("setRefreshRate")) {
      const answer = Native.json("setRefreshRate", hz);
      this.applied = answer || null;
      if (answer && answer.display) this.readNative(answer.display);
      if (!initial && answer && answer.ok === false && hz) UI.toast("Tu teléfono no permitió ese cambio. Pulsar RM ajustó sus animaciones a esa tasa.");
    }
    this.renderHz();
  },

  // ¿Cambió Android de verdad la tasa de la pantalla?
  nativeControls() { return this.display.native && this.display.switchable && (!this.applied || this.applied.ok !== false); },

  // Milisegundos mínimos entre dos dibujos de las animaciones propias de la app (0 = sin límite)
  frameGap() {
    const v = Settings.values;
    let fps = v.fpsCap === "30" ? 30 : v.fpsCap === "60" ? 60 : 0;
    const hz = this.effective();
    if (hz && !this.nativeControls()) fps = fps ? Math.min(fps, hz) : hz;   // alternativa cuando no se puede cambiar la pantalla
    if (v.animations === "reduced") fps = fps ? Math.min(fps, 30) : 30;
    return fps ? 1000 / fps - 1.5 : 0;
  },

  applyFx() {
    const root = document.documentElement;
    root.setAttribute("data-anim", Settings.values.animations || "full");
    root.setAttribute("data-fx", Settings.values.visualFx === false ? "off" : "on");
    if (this.rendered) this.renderHz();
  },

  // Primera vez: un dispositivo con muy pocos recursos arranca en modo ligero (se avisa y se puede cambiar)
  recommend() {
    if (Settings.values.perfInit) return;
    Settings.set("perfInit", true);
    const mem = Number(navigator.deviceMemory) || 0;
    const cores = Number(navigator.hardwareConcurrency) || 0;
    if ((mem && mem <= 2) || (cores && cores <= 2)) {
      Settings.set("visualFx", false);
      Settings.set("fpsCap", "30");
      setTimeout(() => UI.toast("Tu dispositivo va justo de recursos, así que activamos el modo ligero para que la app funcione con fluidez. Puedes cambiarlo en Ajustes → Rendimiento."), 1500);
    }
  },

  renderHz() {
    const grid = $("hz-grid"), info = $("hz-info");
    if (!grid) return;
    this.rendered = true;
    const d = this.display;
    const current = Number(Settings.values.refreshHz) || 0;
    const effective = this.effective();
    const items = [`<button type="button" role="radio" aria-checked="${effective === 0}" data-hz="0"><strong>Automático</strong><small>Lo decide el dispositivo</small></button>`]
      .concat(d.rates.map((r) => `<button type="button" role="radio" aria-checked="${effective === r}" data-hz="${r}"><strong>${r} Hz</strong><small>${r >= 120 ? "Muy fluido" : r >= 90 ? "Fluido" : "Ahorra batería"}</small></button>`));
    grid.innerHTML = items.join("");
    if (!info) return;
    const lines = [];
    if (d.native) {
      lines.push(`Pantalla: ${d.currentHz} Hz ahora · admite ${d.rates.join(", ")} Hz.`);
      if (d.rates.length === 1) lines.push("Este dispositivo solo admite una tasa, por eso no hay más opciones.");
      else if (!d.switchable) lines.push("Android no permite que las apps cambien la tasa de esta pantalla.");
      if (effective && this.nativeControls()) lines.push(`Pantalla ajustada a ${effective} Hz. Android puede bajarla solo cuando no hay movimiento para ahorrar batería.`);
      else if (effective) lines.push(`Tu teléfono no permitió fijar ${effective} Hz, así que Pulsar RM limita sus animaciones a ${effective} cuadros por segundo.`);
    } else {
      lines.push(`Desde el navegador no se puede cambiar la tasa de refresco (se detectan unos ${d.measured || d.currentHz} Hz). Eso solo es posible en la app de Android.`);
      if (effective) lines.push(`Como alternativa, las animaciones de la app se limitan a ${effective} cuadros por segundo.`);
    }
    const gap = this.frameGap();
    lines.push(gap ? `Animaciones de la app: máximo ${Math.round(1000 / (gap + 1.5))} FPS.` : "Animaciones de la app: a la velocidad de la pantalla.");
    info.textContent = lines.join(" ");
    void current;
  }
};

/* =========================================================
   AJUSTES POR CATEGORÍAS (v1.09)
   Antes: una página larga con una barra de pastillas. Ahora la navegación es como la de los ajustes de iOS y Android: la pantalla principal
   lista categorías con icono y una descripción breve; cada categoría abre su propia pantalla (y, si tiene varias, una lista de subpantallas).
   Atrás (el botón ‹ o el de Android) sube un nivel.
   Las TARJETAS con sus controles son exactamente las de siempre (index.html): ninguna se movió, se duplicó ni se eliminó. Cada una lleva
   data-sp con el nombre de su pantalla y aquí solo se muestra la que toca. Los ajustes siguen funcionando igual (data-seg, data-toggle…).
   Algo que se propuso y NO se ha creado porque no existe en la app: «Notificaciones» y «Organización» (no hay ajustes reales de eso).
   Se añadieron las pantallas que sí existen y no estaban en la propuesta: Rendimiento y pantalla, Temporizador, Reproducción (general).
   ========================================================= */
const SettingsPages = {
  /* Árbol de navegación. «page»: pantalla con tarjetas (data-sp). «subs»: lista de subpantallas. */
  tree: [
    { id: "personalizacion", title: "Personalización", desc: "Estilo del reproductor, letras, temas y colores", icon: "palette", group: 1, subs: [
      { id: "p-style", title: "Estilo del reproductor", desc: "Pulsar RM o Inmersive", icon: "player" },
      { id: "p-lyrics", title: "Letras", desc: "Animación, fuente, estilo y visualización", icon: "lyrics" },
      { id: "p-themes", title: "Temas", desc: "El color de la app", icon: "swatch" },
      { id: "p-dynamic", title: "Colores dinámicos", desc: "Colores tomados de la portada que suena", icon: "drop" },
      { id: "p-appearance", title: "Apariencia", desc: "Light, Dark, Modo puro y Borde Dinámico", icon: "contrast" },
      { id: "p-border", title: "Borde Dinámico", desc: "Un borde que reacciona a la música", icon: "border", hidden: true }   // se abre desde Apariencia (y desde Ajustes → Personalización)
    ] },
    { id: "reproduccion", title: "Reproducción", desc: "Audio, ecualizador, transiciones y segundo plano", icon: "play", group: 1, subs: [
      { id: "p-play", title: "General", desc: "Aleatorio, repetición y botón Anterior", icon: "play" },
      { id: "p-audio", title: "Configuración de audio", desc: "Evitar distorsión y audio mono", icon: "wave" },
      { id: "p-eq", title: "Ecualizador", desc: "10 bandas con modos predefinidos", icon: "sliders" },
      { id: "p-mix", title: "Transiciones", desc: "Reproducción continua y fundido entre canciones", icon: "blend" },
      { id: "p-timer", title: "Temporizador", desc: "Detén la música después de un tiempo", icon: "timer" },
      { id: "p-bg", title: "Reproducción en segundo plano", desc: "Pantalla apagada, interrupciones y auriculares", icon: "moon" }
    ] },
    { id: "biblioteca", title: "Biblioteca", desc: "Carpetas, actualización y metadatos", icon: "library", group: 1, subs: [
      { id: "p-scan", title: "Escaneo musical", desc: "Carpetas autorizadas y actualización", icon: "scan" },
      { id: "p-meta", title: "Metadatos", desc: "Artistas, álbumes e información musical", icon: "tag" }
    ] },
    { id: "almacenamiento", title: "Almacenamiento", desc: "Espacio, importación y borrado de la biblioteca", icon: "drive", group: 1, page: "p-storage" },
    { id: "rendimiento", title: "Rendimiento y pantalla", desc: "Tasa de refresco, efectos visuales y barra de estado", icon: "gauge", group: 1, page: "p-perf" },
    { id: "nova", title: "Nova ✨", desc: "Ajustes de Nova Intelligence", icon: "spark", group: 2, page: "p-nova", dynamic: true },
    { id: "acerca", title: "Acerca de Pulsar RM", desc: "Versión, actualizaciones y diagnóstico", icon: "info", group: 2, page: "p-about" }
  ],

  /* Antiguos nombres de grupo (SettingsNav.jump, enlaces desde Letras y Ecualizador) → pantalla de destino */
  legacy: {
    appearance: ["personalizacion"], lyrics: ["personalizacion", "p-lyrics"], playback: ["reproduccion"], audio: ["reproduccion", "p-audio"],
    library: ["biblioteca"], performance: ["rendimiento"], nova: ["nova"], about: ["acerca"]
  },

  path: [],            // [] raíz · [categoría] · [categoría, subpantalla]
  backTo: "",          // subpantalla a la que se vuelve desde una pantalla abierta con data-sp-jump (Apariencia → Borde Dinámico)
  keep: false,         // la próxima vez que se abra Ajustes se conserva la pantalla en la que se estaba
  returnKeep: false,   // se salió a una pantalla hija (Ecualizador): al volver se conserva
  prev: "",
  timer: 0,

  ICONS: {
    palette: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.3 0 1.9-.9 1.5-2-.4-1.1.3-2 1.5-2H17a3.5 3.5 0 0 0 3.5-3.5C20.5 7 16.8 3.5 12 3.5z"/><circle cx="7.8" cy="11.2" r=".9"/><circle cx="10.4" cy="7.6" r=".9"/><circle cx="15" cy="7.8" r=".9"/>',
    player: '<rect x="6.5" y="3.5" width="11" height="17" rx="2.6"/><path d="M9.5 17h5"/><circle cx="12" cy="9.5" r="2.6"/>',
    lyrics: '<path d="M5 6.5h14M5 11h10M5 15.5h14M5 20h8"/>',
    swatch: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><path d="M16.5 13.5v6M13.5 16.5h6"/>',
    drop: '<path d="M12 3.8c3.6 4 5.6 6.8 5.6 9.7a5.6 5.6 0 0 1-11.2 0c0-2.9 2-5.7 5.6-9.7z"/>',
    contrast: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
    play: '<circle cx="12" cy="12" r="8.5"/><path d="M10.2 8.6l5.2 3.4-5.2 3.4z" fill="currentColor" stroke="none"/>',
    wave: '<path d="M4 12h1.6M8 8v8M12 5v14M16 8.5v7M20 11v2"/>',
    sliders: '<path d="M5 6v12M12 6v12M19 6v12"/><circle cx="5" cy="14" r="1.9" fill="currentColor"/><circle cx="12" cy="9" r="1.9" fill="currentColor"/><circle cx="19" cy="15" r="1.9" fill="currentColor"/>',
    blend: '<circle cx="9.2" cy="12" r="5.2"/><circle cx="14.8" cy="12" r="5.2"/>',
    timer: '<circle cx="12" cy="13.2" r="7"/><path d="M12 9.5v4l2.6 1.6M9.5 3.8h5"/>',
    moon: '<path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7z"/>',
    library: '<path d="M9 17.5V6.5l9-2v11"/><circle cx="6.8" cy="17.5" r="2.2"/><circle cx="15.8" cy="15.5" r="2.2"/>',
    scan: '<path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5M4 12h16"/>',
    tag: '<path d="M4 12.2V5.5A1.5 1.5 0 0 1 5.5 4h6.7a1.5 1.5 0 0 1 1.1.4l6.3 6.3a1.5 1.5 0 0 1 0 2.1l-6.7 6.7a1.5 1.5 0 0 1-2.1 0l-6.3-6.3a1.5 1.5 0 0 1-.5-1z"/><circle cx="8.6" cy="8.6" r="1.2"/>',
    drive: '<rect x="4" y="7" width="16" height="10" rx="3"/><path d="M7.5 12h.01M11 12h5.5"/>',
    gauge: '<path d="M4.6 16.5a8.2 8.2 0 1 1 14.8 0"/><path d="M12 13l3.6-4.2"/><circle cx="12" cy="13.4" r="1.2" fill="currentColor"/>',
    spark: '<path d="M12 3.5l1.9 5.2 5.2 1.9-5.2 1.9L12 17.7l-1.9-5.2-5.2-1.9 5.2-1.9z"/><path d="M18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2M12 7.8h.01"/>',
    border: '<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><path d="M8 16v-3M12 16V8M16 16v-5"/>',
    chev: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>'
  },

  $: (id) => document.getElementById(id),
  svg(name) { return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + this.ICONS[name] + "</g></svg>"; },

  init() {
    const list = this.$("sp-list");
    if (!list) return;
    list.addEventListener("click", (event) => {
      const row = event.target.closest("[data-sp-go]");
      if (row) this.open(row.dataset.spGo);
    });
    // «Borde Dinámico» se abre desde la pantalla Apariencia y al volver se regresa a ella
    const view = this.$("view-settings");
    if (view) view.addEventListener("click", (event) => {
      const go = event.target.closest("[data-sp-jump]");
      if (!go || this.path.length !== 2) return;
      this.backTo = this.path[1];
      this.path = [this.path[0], go.dataset.spJump];
      this.render(true, "fwd");
    });
    // Nova dibuja su sección cuando está lista: la categoría aparece entonces
    const nova = this.$("set-nova");
    if (nova && typeof MutationObserver === "function") new MutationObserver(() => this.render(false)).observe(nova, { attributes: true, attributeFilter: ["hidden"] });
    this.render(false);
  },

  cat(id) { return this.tree.find((c) => c.id === id) || null; },
  novaReady() { const n = this.$("set-nova"); return Boolean(n) && !n.hidden && n.childElementCount > 0; },
  canGoUp() { return this.path.length > 0; },

  /* ---------- Navegación ---------- */

  open(id) {
    const cat = this.path.length === 0 ? this.cat(id) : this.cat(this.path[0]);
    if (this.path.length === 0) { if (cat) { this.path = [cat.id]; this.render(true, "fwd"); } return; }
    if (cat && cat.subs && cat.subs.some((s) => s.id === id)) { this.path = [cat.id, id]; this.render(true, "fwd"); }
  },

  // Sube un nivel. Devuelve true si había adónde subir (así Atrás de Android sabe si lo gestionó Ajustes).
  up() {
    if (!this.path.length) return false;
    if (this.backTo && this.path.length === 2 && this.path[1] === "p-border") {   // Borde Dinámico → vuelve a Apariencia
      this.path = [this.path[0], this.backTo];
      this.backTo = "";
      this.render(true, "back");
      return true;
    }
    this.backTo = "";
    this.path.pop();
    this.render(true, "back");
    return true;
  },

  // Va directamente a una pantalla (enlaces desde otras partes de la app; usa los nombres antiguos de grupo)
  openGroup(group) {
    const target = this.legacy[group];
    if (!target) return;
    this.path = target.slice();
    this.keep = true;
    if (Router.current !== "settings") Router.go("settings"); else this.render(true, "fwd");
  },

  onRoute(name) {
    if (name === "settings") {
      if (!(this.keep || this.returnKeep)) this.path = [];
      this.keep = false;
      this.returnKeep = false;
      this.render(false);
    } else if (name === "eq" && this.prev === "settings") this.returnKeep = true;     // el Ecualizador es hijo de Ajustes: al volver se está donde se estaba
    else this.returnKeep = false;
    this.prev = name;
  },

  /* ---------- Dibujo ---------- */

  pageId() {
    if (this.path.length === 0) return "";
    const cat = this.cat(this.path[0]);
    if (!cat) return "";
    if (this.path.length === 2) return this.path[1];
    return cat.page || "";
  },

  rows(items) {
    const e = UI.escapeHTML;
    return items.map((it) => `<button type="button" class="sp-row" role="listitem" data-sp-go="${it.id}"><span class="sp-ico">${this.svg(it.icon)}</span><span class="sp-txt"><b>${e(it.title)}</b><small>${e(it.desc)}</small></span><span class="sp-chev">${this.svg("chev")}</span></button>`).join("");
  },

  render(animate, dir) {
    const view = this.$("view-settings"), list = this.$("sp-list");
    if (!view || !list) return;
    const page = this.pageId();
    const cat = this.path.length ? this.cat(this.path[0]) : null;
    const sub = cat && this.path.length === 2 ? cat.subs.find((s) => s.id === this.path[1]) : null;

    // título y botón de volver
    const title = sub ? sub.title : cat ? cat.title : "Ajustes";
    this.$("sp-title").textContent = title;
    const subtitle = this.$("sp-sub");
    const text = sub ? "" : cat && !page ? cat.desc : "";
    subtitle.textContent = text; subtitle.hidden = !text;
    this.$("sp-back").hidden = this.path.length === 0;
    view.dataset.spLevel = String(this.path.length);

    // lista: raíz (categorías) o lista de subpantallas de una categoría con varias
    if (this.path.length === 0) {
      const visible = this.tree.filter((c) => !c.dynamic || this.novaReady());
      list.innerHTML = [1, 2].map((g) => { const items = visible.filter((c) => c.group === g); return items.length ? `<div class="sp-group">${this.rows(items)}</div>` : ""; }).join("");
      list.hidden = false;
    } else if (cat && cat.subs && !sub) {
      list.innerHTML = `<div class="sp-group">${this.rows(cat.subs.filter((s) => !s.hidden))}</div>`;
      list.hidden = false;
    } else { list.innerHTML = ""; list.hidden = true; }

    // tarjetas: solo las de la pantalla actual
    view.querySelectorAll("[data-sp]").forEach((el) => el.classList.toggle("sp-on", Boolean(page) && el.dataset.sp === page));

    if (typeof DynamicBorder !== "undefined" && DynamicBorder.started) DynamicBorder.refresh();   // la vista previa de Borde Dinámico solo dibuja mientras se ve
    window.scrollTo(0, 0);
    if (animate && typeof UI.prefersReducedMotion === "function" && !UI.prefersReducedMotion()) {
      view.classList.remove("sp-anim-fwd", "sp-anim-back");
      void view.offsetWidth;                                  // reinicia la animación
      view.classList.add(dir === "back" ? "sp-anim-back" : "sp-anim-fwd");
      clearTimeout(this.timer);
      this.timer = setTimeout(() => view.classList.remove("sp-anim-fwd", "sp-anim-back"), 360);
    }
  }
};

/* =========================================================
   NAVEGACIÓN DE AJUSTES (v1.04)
   La barra de arriba lleva a cada categoría y marca en cuál estás mientras te desplazas.
   ========================================================= */
const SettingsNav = {
  // v1.09: la barra de pastillas con desplazamiento fue sustituida por la navegación por categorías (SettingsPages). Se conservan los nombres
  // jump / jumpSoon para los enlaces que ya existían (Letras → «Fuente, duetos y más en Ajustes», Ecualizador → Ajustes de sonido…).
  init() {},

  jump(id) { SettingsPages.openGroup(id); },

  jumpSoon(id) { SettingsPages.openGroup(id); },

  mark() {}
};

/* =========================================================
   FEATURES — coordinador de la v1.04
   Une los módulos nuevos con el núcleo (script.js): arranque, acciones de los botones, eventos de Android
   y el estado de los controles. Aquí no hay lógica propia de reproducción ni de biblioteca.
   ========================================================= */
/* =========================================================
   ABRIR CON PULSAR RM (v1.04, revisión)
   Cuando otra app (administrador de archivos, WhatsApp, descargas…) abre un audio con Pulsar RM, Android lo deja
   pendiente (takePendingOpen). Aquí se lee con la ruta propia /_pulsar_media, se añade a la biblioteca como
   cualquier importación (así sigue ahí al cerrar la app) y se reproduce.
   ========================================================= */
const ExternalOpen = {
  busy: false,

  // v1.06: acepta uno o varios audios (Abrir con · Compartir · varios archivos a la vez)
  async check() {
    if (this.busy || !Native.has("takePendingOpen")) return;
    const info = Native.json("takePendingOpen");
    if (!info || !info.uri) return;
    const items = Array.isArray(info.items) && info.items.length ? info.items : [info];
    this.busy = true;
    try {
      const files = [];
      for (const item of items) {
        const name = String(item.name || "audio");
        if (items.length === 1) UI.toast("Abriendo " + name + "…", true);
        else UI.toast("Abriendo " + (files.length + 1) + " de " + items.length + "…", true);
        const response = await fetch(Native.audioUrl(item.uri));
        if (!response.ok) { Diagnostics.log("abrir con", "No se pudo leer " + name + " (" + response.status + ")"); continue; }
        const blob = await response.blob();
        // lastModified fijo: abrir dos veces el mismo archivo no lo duplica en la biblioteca
        const file = new File([blob], name, { type: item.mime || blob.type || "audio/mpeg", lastModified: 0 });
        if (Library.isAudioFile(file)) files.push(file);
      }
      if (!files.length) { UI.toast(items.length === 1 ? "Ese archivo no parece ser de audio." : "Ninguno de los archivos parece ser de audio."); return; }
      const find = (file) => Library.songs.find((item) => item.fileName === file.name && item.size === file.size && item.lastModified === 0);
      const fresh = files.filter((file) => !find(file));
      if (fresh.length) {
        if (Library.importing) { UI.toast("Ya hay una importación en curso."); return; }
        await Library.importFiles(fresh);
      }
      const songs = files.map(find).filter(Boolean);
      UI.hideToast(); // el aviso «Abriendo…» era fijo: se quita al terminar
      // Un solo archivo: sigue la biblioteca desde él. Varios: suenan esos, en el orden recibido.
      if (songs.length === 1) Player.play(songs[0].id, { context: Library.playableIds() });
      else if (songs.length > 1) Player.play(songs[0].id, { context: songs.map((song) => song.id) });
    } catch (error) {
      console.error("Abrir con Pulsar RM:", error);
      Diagnostics.log("abrir con", error && error.message ? error.message : error);
      UI.toast("No se pudo abrir el audio.");
    } finally {
      this.busy = false;
      setTimeout(() => this.check(), 400); // si llegó otro audio mientras se procesaba este
    }
  }
};

/* =========================================================
   REPRODUCIR DESDE FUERA — Android Auto · Asistente · búsqueda por voz (v1.06)
   Android (o el coche) manda una orden con las canciones a reproducir: el servicio la deja pendiente y esta pantalla
   la recoge. Si la app se está abriendo todavía, se atiende al terminar de cargar la biblioteca.
   ========================================================= */
const ExternalPlay = {
  ready: false,

  check() {
    if (!this.ready || !Native.has("takePendingPlay")) return;
    const request = Native.json("takePendingPlay");
    if (!request) return;
    if (request.none) { UI.toast("No encontré «" + (request.query || "eso") + "» en tu biblioteca."); return; }
    const ids = (request.ids || []).filter((id) => Queue.playable(id));
    if (!ids.length) return;
    const start = ids.includes(request.id) ? request.id : ids[0];
    diag("android", "reproducir desde fuera: " + ids.length + " canciones");
    Player.play(start, { context: ids });
  }
};

/* =========================================================
   COPIA DE LA BIBLIOTECA PARA ANDROID (v1.06)
   Android Auto, el Asistente y la búsqueda por voz necesitan EXPLORAR y BUSCAR la biblioteca sin abrir la app: la web
   le manda una copia compacta (títulos, artistas, álbumes, duración, portada) cada vez que cambia. No incluye audio.
   ========================================================= */
const LibrarySync = {
  timer: 0,
  last: "",

  init() {
    if (!Native.has("setLibrary")) return;
    // Cualquier cambio en la biblioteca guardada (importar, escanear, editar, quitar) vuelve a enviar la copia
    ["addSong", "addSongs", "updateSong", "updateSongs", "removeSong", "removeSongs", "clearAll"].forEach((name) => {
      const original = Store[name];
      if (typeof original !== "function") return;
      Store[name] = (...args) => {
        const result = original.apply(Store, args);
        Promise.resolve(result).then(() => this.schedule(), () => {});
        return result;
      };
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.flush(); });
    this.schedule();
  },

  schedule() {
    if (!Native.has("setLibrary")) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 2500);
  },

  flush() {
    clearTimeout(this.timer);
    if (!Native.has("setLibrary") || !Library.songs) return;
    try {
      const songs = Library.songs.filter((song) => !song.missing).map((song) => ({
        i: song.id,
        t: song.name || "",
        a: song.artist || "",
        al: song.album || "",
        aa: song.albumArtist || "",
        g: song.genre || "",
        d: Math.round((Number(song.duration) || 0) * 1000),
        c: song.coverFile || "",
        n: Number(song.track) || 0,
        dc: Number(song.disc) || 0,
        y: Number(song.year) || 0,
        ad: Number(song.addedAt) || 0
      }));
      // Android arma «Recién agregadas» y los géneros; las favoritas (estrella del reproductor Inmersive) llegan como lista propia
      const favorites = Library.songs.filter((song) => song.favorite && !song.missing).map((song) => song.id);
      const playlists = favorites.length ? [{ i: "fav", n: "Favoritas", s: favorites }] : [];
      const json = JSON.stringify({ songs, playlists });
      if (json === this.last) return;
      this.last = json;
      Native.call("setLibrary", json);
    } catch (error) {
      Diagnostics.log("biblioteca android", error && error.message ? error.message : error);
    }
  }
};

const Features = {
  // Un módulo que falle no debe dejar sin botones al resto de la app: cada uno arranca por separado y el error se registra.
  safe(name, fn) {
    try { return fn(); } catch (error) {
      console.error("Pulsar RM:", name, error);
      if (typeof Diagnostics !== "undefined") Diagnostics.log("módulo " + name, error && error.message ? error.message : error, error && error.stack ? String(error.stack).split("\n")[1] : "");
    }
    return undefined;
  },

  init() {
    this.safe("letras", () => LyricsScreen.init());
    this.safe("gesto de cierre del reproductor", () => PlayerSwipe.init());
    this.safe("foto del artista y álbum", () => MusicEdit.init());
    this.safe("temporizador", () => SleepTimer.init());
    this.safe("cola", () => QueueScreen.init());
    this.safe("información", () => SongInfo.init());
    this.safe("explorar", () => LibraryBrowse.init());
    this.safe("orden e indicador", () => { if (typeof LibraryTools !== "undefined") LibraryTools.init(); });   // library-tools.js
    this.safe("avisos de versión", () => { if (typeof UpdateCheck !== "undefined") UpdateCheck.init(); });     // updates.js
    this.safe("carpetas", () => LibraryScan.init());
    this.safe("rendimiento", () => Performance.init());
    this.safe("ajustes", () => SettingsNav.init());
    this.safe("ajustes por categorías", () => SettingsPages.init());
    this.safe("android", () => this.wireNative());
    this.safe("opciones", () => this.initWatchers());
    this.safe("nova", () => { if (typeof Nova !== "undefined") Nova.init(); });   // Nova Intelligence (etapa 1): solo prepara, no usa la red
  },

  initWatchers() {
    // Reproducción aleatoria: avisa a la cola (al cargar los ajustes la cola aún está vacía, no hace falta)
    Settings.watch(["shuffle"], (value, key, initial) => { if (!initial) Queue.setShuffle(Boolean(value)); this.refreshControls(); });
    // Opciones que Android necesita conocer (servicio, foco de audio, auriculares)
    Settings.watch(["pauseOnNoisy", "focusMode", "bgPlayback"], () => this.sendAudioOptions());

    // Escape cierra la hoja emergente abierta (teclado físico)
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && UI.overlays.length && !UI.dismissConfirm) UI.closeTopOverlay();
    });
  },

  afterLoad() {
    this.safe("rendimiento", () => Performance.afterLoad());
    this.safe("fotos de artistas", () => MusicEdit.load());
    this.safe("pestañas", () => LibraryBrowse.syncTabs());
    this.safe("carpetas", () => { LibraryScan.renderFolders(); LibraryScan.renderLast(); });
    this.safe("temporizador", () => SleepTimer.refresh());
    this.safe("audio nativo", () => this.sendAudioOptions());
    this.safe("controles", () => this.refreshControls());
    this.safe("diagnóstico", () => Diagnostics.render());
    this.safe("abrir con", () => ExternalOpen.check());   // audio con el que Android abrió la app
    this.safe("biblioteca android", () => LibrarySync.init());   // copia de la biblioteca para Android Auto y el Asistente
    this.safe("reproducir desde fuera", () => { ExternalPlay.ready = true; ExternalPlay.check(); });
    this.safe("estilo del reproductor", () => { if (typeof PlayerStyle !== "undefined") PlayerStyle.init(); });   // v1.06: Pulsar RM · Inmersive
    this.safe("animated covers y canvas", () => { if (typeof Visuals !== "undefined") return Visuals.init(); });   // v1.06: contenido visual compartido
    this.safe("borde dinámico", () => { if (typeof DynamicBorder !== "undefined") DynamicBorder.init(); });   // v1.06: borde que reacciona a la música (dynamic-border.js)
    this.safe("nova", () => { if (typeof Nova !== "undefined") Nova.afterLoad(); });
    this.safe("buscar versión", () => { if (typeof UpdateCheck !== "undefined") UpdateCheck.start(); });   // en segundo plano, a los 4 s
    // Un APK nuevo puede haber perdido permisos de carpeta: se comprueba en silencio (no se lee ningún archivo)
    this.safe("permisos", () => {
      if (LibraryScan.supported() && Native.has("getPersistedFolders")) {
        const persisted = Native.json("getPersistedFolders");
        if (persisted && Array.isArray(persisted.folders)) {
          const lost = (Settings.values.folders || []).filter((f) => !persisted.folders.includes(f.uri));
          if (lost.length) UI.toast(`Falta el permiso de ${lost.length === 1 ? "la carpeta «" + lost[0].name + "»" : lost.length + " carpetas"}. Revísalo en Ajustes → Biblioteca musical.`);
        }
      }
    });
  },

  sendAudioOptions() {
    if (!Native.has("setAudioOptions")) return;
    const v = Settings.values;
    Native.call("setAudioOptions", Boolean(v.pauseOnNoisy), String(v.focusMode || "duck"), v.bgPlayback !== false);
  },

  wireNative() {
    Native.on("action", (data) => { if (data && data.name) Player.nativeAction(data.name, data.value); });
    Native.on("focus", (data) => { if (data && data.action) Player.focus(data.action); });
    Native.on("sleep", () => SleepTimer.fire(true));
    Native.on("permission", () => { Native.info(true); this.renderSettings(); });
    Native.on("openAudio", () => ExternalOpen.check());
    Native.on("playRequest", () => ExternalPlay.check());
    // Al volver de los ajustes de Android (p. ej. tras permitir el uso sin restricciones de batería) se refresca la pantalla
    document.addEventListener("visibilitychange", () => { if (!document.hidden && Router.current === "settings") this.renderSettings(); });
  },

  // Cada vez que se abre una pantalla
  onRoute(name) {
    this.safe("pantalla " + name, () => {
      LyricsScreen.onRoute(name);
      if (typeof LibraryTools !== "undefined") LibraryTools.onRoute(name);
      if (typeof UpdateCheck !== "undefined") UpdateCheck.onRoute(name);
      if (typeof PlayerStyle !== "undefined") PlayerStyle.onRoute(name); // v1.06: fondo y volumen del estilo Inmersive
      if (typeof Visuals !== "undefined") Visuals.onRoute(name);          // v1.06: Animated Covers y Canvas
      if (typeof SettingsPages !== "undefined") SettingsPages.onRoute(name);   // v1.09: Ajustes por categorías
      if (name === "queue") QueueScreen.onRoute();
      else if (name === "timer") SleepTimer.refresh();
      else if (name === "info") SongInfo.onRoute();
      else if (name === "collection") LibraryBrowse.onRoute();
      else if (name === "library") { LibraryBrowse.syncTabs(); UI.renderLibrary(); }
      else if (name === "settings") { Performance.measure(); this.renderSettings(); }
      this.refreshControls();
    });
  },

  // Acciones de los botones con data-action que el núcleo no conoce
  handle(action) {
    switch (action) {
      // Letras
      case "battery-optimization": Native.call("requestIgnoreBatteryOptimizations"); break;
      case "lyrics-options": LyricsScreen.toggleOptions(); break;
      case "lyrics-tools": LyricsScreen.toggleTools(); break;
      case "settings-back": SettingsPages.up(); break;
      // v1.07: foto del artista y edición de álbum
      case "album-edit": MusicEdit.fromPlayer("album"); break;
      case "artist-photo": MusicEdit.fromPlayer("artist"); break;
      case "album-edit-save": MusicEdit.saveAlbum(); break;
      case "album-edit-cancel": MusicEdit.closeAlbum(); break;
      case "album-pick-image": document.getElementById("album-cover-file").click(); break;
      case "album-remove-image": MusicEdit.albumRemoveCover(); break;
      case "artist-photo-add": MusicEdit.choosePhotoFile("add"); break;
      case "artist-photo-change": MusicEdit.choosePhotoFile("change"); break;
      case "artist-photo-delete": MusicEdit.deletePhoto(); break;
      case "artist-close": MusicEdit.closeArtist(); break;
      case "music-pick-artist": MusicEdit.openPick("artist"); break;
      case "music-pick-album": MusicEdit.openPick("album"); break;
      case "pick-close": MusicEdit.closePick(); break;
      case "col-edit": MusicEdit.collectionEdit(); break;
      case "lyrics-center": Lyrics.recenter(); break;
      // Cola
      case "queue-add": QueueScreen.openPicker(); break;
      case "queue-mix": { const box = $("queue-mixbox"); if (box) { box.open = !box.open; if (box.open) box.scrollIntoView({ block: "nearest", behavior: UI.prefersReducedMotion() ? "auto" : "smooth" }); } break; }
      case "queue-clear": this.clearQueue(); break;
      // Temporizador
      case "timer-track": SleepTimer.startEndOfTrack(); break;
      case "timer-cancel": SleepTimer.cancel(); break;
      case "timer-add": SleepTimer.add(5); break;
      case "timer-custom": {
        const input = $("timer-custom");
        const minutes = Number(input && input.value);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 480) { UI.toast("Escribe un tiempo de 1 a 480 minutos."); if (input) input.focus(); break; }
        SleepTimer.start(minutes);
        input.value = "";
        break;
      }
      // Información de la canción
      case "info-play": SongInfo.play(); break;
      case "info-next": SongInfo.playNext(); break;
      case "info-edit": SongInfo.edit(); break;
      // Álbum / artista / género
      case "col-play": LibraryBrowse.play(false); break;
      case "col-shuffle": LibraryBrowse.play(true); break;
      // Biblioteca de carpetas
      case "folder-add": LibraryScan.addFolder(); break;
      case "scan": LibraryScan.start(); break;
      case "scan-cancel": LibraryScan.cancel(); break;
      case "restore-ignored": LibraryScan.restoreIgnored(); break;
      case "prune-missing": LibraryScan.pruneMissing(); break;
      // Diagnóstico
      case "diag-copy": Diagnostics.copy().then((ok) => UI.toast(ok ? "Errores copiados." : "No se pudo copiar. Mantén pulsado el texto para seleccionarlo.")); break;
      case "diag-clear": Diagnostics.clear(); UI.toast("Registro borrado."); break;
    }
  },

  async clearQueue() {
    if (!Queue.upcoming().length) { UI.toast("No hay canciones pendientes."); return; }
    if (!(await UI.confirm("¿Quitar de la cola todas las canciones que faltan por sonar? La canción actual sigue.", "Quitar", true))) return;
    Queue.clearUpcoming();
    UI.toast("Cola vaciada.");
  },

  // Pone al día botones y textos que dependen de los ajustes
  refreshControls() {
    const v = Settings.values;
    const shuffle = Boolean(v.shuffle);
    ["btn-shuffle", "q-shuffle"].forEach((id) => {
      const el = $(id);
      if (el) { el.classList.toggle("on", shuffle); el.setAttribute("aria-pressed", String(shuffle)); }
    });
    const repeat = v.repeat || "all";
    const names = { off: "No repetir", all: "Repetir toda la cola", one: "Repetir esta canción" };
    ["btn-repeat", "q-repeat"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.dataset.mode = repeat;
      el.classList.toggle("on", repeat !== "off");
      el.setAttribute("aria-pressed", String(repeat !== "off"));
      el.setAttribute("aria-label", names[repeat]);
      el.title = names[repeat];
    });
    // Salidas de las barras deslizantes
    document.querySelectorAll("[data-range-out]").forEach((out) => {
      const key = out.dataset.rangeOut, value = Number(v[key]) || 0;
      out.textContent = key === "balance" ? (Math.abs(value) < 0.03 ? "Centro" : `${value < 0 ? "Izq." : "Der."} ${Math.round(Math.abs(value) * 100)}%`) : `${value} s`;
    });
    const fade = Boolean(v.crossfade);
    ["set-mix-duration", "mix-duration"].forEach((id) => { const el = $(id); if (el) el.classList.toggle("disabled", !fade); });
    QueueScreen.refreshMix();
    const eqText = $("set-eq-text");
    if (eqText) eqText.textContent = v.eq && v.eq.enabled ? `Activado · ${Equalizer.presetName ? Equalizer.presetName() : "10 bandas"}. Ajusta las bandas o elige un modo.` : "10 bandas reales con modos predefinidos y ajuste manual. Ahora está desactivado.";
    const balance = document.querySelector('[data-range="balance"]');
    if (balance) balance.classList.toggle("is-center", Math.abs(Number(v.balance) || 0) < 0.03);
  },

  // Textos de Ajustes que dependen de Android o del estado de la biblioteca
  renderSettings() {
    const info = Native.info();
    const bg = $("bg-hint");
    if (bg) {
      bg.textContent = !info ? "En el navegador la música se detiene cuando el sistema suspende la página. En la app Android sigue sonando con la pantalla apagada."
        : info.notifications === false ? "Para ver los controles en la notificación y la pantalla de bloqueo, permite las notificaciones de Pulsar RM en los ajustes de Android."
          : "Android muestra los controles de Pulsar RM en la notificación y la pantalla de bloqueo.";
    }
    const battery = $("battery-block");
    if (battery) battery.classList.toggle("hidden", !(Native.has("isIgnoringBatteryOptimizations") && Native.call("isIgnoringBatteryOptimizations") === false));
    const audio = $("audio-hint");
    if (audio) audio.textContent = AudioGraph.ready || AudioGraph.needed()
      ? "El procesamiento de sonido está activo: ecualizador, protección contra distorsión, audio mono y balance."
      : "El procesamiento de sonido se activa solo cuando lo necesitas (ecualizador, fundido entre canciones, audio mono o balance).";
    const about = $("about-device");
    if (about) {
      const d = Performance.display;
      about.textContent = info ? `App para Android · pantalla de ${d.currentHz} Hz` : (Native.oldShell ? "Versión antigua de la app (sin acceso a las carpetas) · instala la última versión" : "Versión web");
    }
    LibraryScan.renderFolders();
    LibraryScan.renderLast();
    LibraryScan.refreshManage();
    LibraryBrowse.stats();
    Performance.renderHz();
    SleepTimer.refresh();
  }
};
