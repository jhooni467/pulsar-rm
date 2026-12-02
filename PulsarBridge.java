package com.pulsarrm.app;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.media.AudioManager;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Puente web ↔ Android (v1.04): window.PulsarNative.
 * Mantiene los métodos de la v1.03 (icono, barras, versión) y suma los de reproducción, carpetas, pantalla y temporizador.
 * Todo método devuelve texto (JSON) o nada; los avisos hacia la web salen por PulsarEvents.
 * Contrato completo en docs/NATIVE_API.md.
 */
final class PulsarBridge {
    static final int REQ_FOLDER = 7101;
    static final int REQ_NOTIF = 7102;

    private static PulsarBridge current;
    /** Audio que otra app pidió abrir con Pulsar RM (JSON {uri,name,mime}); la web lo recoge con takePendingOpen(). */
    private static volatile String pendingOpen = null;
    /** Orden de reproducción de Android Auto / Asistente / búsqueda (JSON {id,ids,t}); la web la recoge con takePendingPlay(). */
    private static volatile String pendingPlay = null;
    private static final long PLAY_REQUEST_TTL_MS = 90_000L;
    private final MainActivity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    /** Guardar la biblioteca no debe esperar a un escaneo largo: tiene su propio hilo. */
    private final ExecutorService libWorker = Executors.newSingleThreadExecutor();
    private AtomicBoolean scanCancel = new AtomicBoolean(false);
    private volatile boolean scanning = false;

    PulsarBridge(MainActivity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        current = this;
    }

    /* ---------- Avisos que salen de los servicios ---------- */

    static void event(String type) { PulsarEvents.emit(type, "{}"); }
    static void event(String type, String json) { PulsarEvents.emit(type, json); }

    static void action(String name, String value) {
        PulsarEvents.wake(); // v1.06: el WebView pudo quedarse dormido tras una pausa larga con la pantalla apagada
        try {
            JSONObject o = new JSONObject().put("name", name);
            if (value != null) o.put("value", Long.parseLong(value));
            PulsarEvents.emit("action", o.toString());
        } catch (Exception ignored) { /* no crítico */ }
    }

    static void focus(String action) {
        try { PulsarEvents.emit("focus", new JSONObject().put("action", action).toString()); } catch (Exception ignored) { /* no crítico */ }
    }

    static void setPendingOpen(String json) { pendingOpen = json; }

    /* ---------- Órdenes de reproducción desde fuera de la app (v1.06) ---------- */

    /**
     * Android Auto, el Asistente o una búsqueda piden reproducir estas canciones.
     * Si la web está abierta la recoge al instante; si no, se intenta abrir la app (Android puede impedirlo con la pantalla
     * apagada: en ese caso la orden espera 90 s y se atiende en cuanto la app se abra).
     */
    static void requestPlay(Context ctx, String json) {
        pendingPlay = json;
        if (PulsarEvents.hasWeb()) {
            PulsarEvents.wake();
            PulsarEvents.emit("playRequest");
        } else if (!(ctx instanceof Activity)) {
            launchApp(ctx); // viene del servicio (coche, Asistente) y la pantalla no existe: se intenta abrir
        }
    }

    /** Orden de «reproducir estas ids» (la primera es la que empieza). */
    static void requestPlayIds(Context ctx, List<Long> ids, Long startId) {
        try {
            JSONArray list = new JSONArray();
            for (Long id : ids) list.put(id.longValue());
            JSONObject o = new JSONObject().put("ids", list).put("t", System.currentTimeMillis());
            if (startId != null) o.put("id", startId.longValue());
            requestPlay(ctx, o.toString());
        } catch (Exception ignored) { /* no crítico */ }
    }

    /** Búsqueda por voz o desde el coche: busca en la copia de la biblioteca y ordena reproducir el resultado. */
    static void playFromSearch(Context ctx, String query, String artist, String album, String title, String genre) {
        try {
            PulsarLibrary.Snapshot snap = PulsarLibrary.get(ctx);
            List<Long> ids = PulsarLibrary.searchIds(snap, query, artist, album, title, genre);
            if (ids.isEmpty()) {
                String what = (query != null && !query.trim().isEmpty()) ? query : (title != null && !title.isEmpty() ? title : (artist != null && !artist.isEmpty() ? artist : (album != null ? album : "")));
                requestPlay(ctx, new JSONObject().put("none", true).put("query", what).put("t", System.currentTimeMillis()).toString());
                return;
            }
            boolean any = (query == null || query.trim().isEmpty()) && isBlank(artist) && isBlank(album) && isBlank(title) && isBlank(genre);
            Long start = any ? ids.get((int) (Math.random() * ids.size())) : ids.get(0); // «pon música»: empieza en una al azar
            requestPlayIds(ctx, ids, start);
        } catch (Exception ignored) { /* no crítico */ }
    }

    private static boolean isBlank(String s) { return s == null || s.trim().isEmpty(); }

    private static void launchApp(Context ctx) {
        try {
            Intent i = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (i == null) return;
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            ctx.startActivity(i);
        } catch (Exception ignored) { /* Android no permite abrir pantallas desde segundo plano aquí: la orden queda en espera */ }
    }

    /* ---------- Resultados de pantallas del sistema ---------- */

    void onActivityResult(int request, int result, Intent data) {
        if (request != REQ_FOLDER) return;
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) { event("folderCancelled"); return; }
        Uri uri = data.getData();
        try {
            activity.getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception e) {
            event("folderCancelled");
            return;
        }
        try {
            event("folderPicked", new JSONObject().put("uri", uri.toString()).put("name", folderName(uri)).toString());
        } catch (Exception ignored) { event("folderCancelled"); }
    }

    void onPermissionResult(int request) {
        if (request == REQ_NOTIF) event("permission");
    }

    private String folderName(Uri tree) {
        try {
            Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
            Cursor c = activity.getContentResolver().query(doc, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null);
            if (c != null) {
                try { if (c.moveToFirst() && c.getString(0) != null) return c.getString(0); } finally { c.close(); }
            }
        } catch (Exception ignored) { /* se usa el nombre de respaldo */ }
        String id = tree.getLastPathSegment();
        if (id != null) { int i = id.lastIndexOf('/'); int j = id.lastIndexOf(':'); return id.substring(Math.max(i, j) + 1); }
        return "Carpeta";
    }

    /* ---------- Métodos que ve la web ---------- */

    @JavascriptInterface public String getVersion() {
        try { return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
    }

    @JavascriptInterface public void setPendingIcon(String variant) { activity.savePendingIcon("light".equals(variant)); }
    /** v1.06 — Pantalla completa del estilo Inmersive: el WebView ocupa toda la pantalla y las barras del sistema son transparentes. */
    @JavascriptInterface public void setEdgeToEdge(boolean on, boolean darkIcons) { activity.setEdgeToEdge(on, darkIcons); }
    /** v1.06 — {"top":px,"bottom":px} con la altura real de las barras del sistema (para reservarles espacio). */
    @JavascriptInterface public String getBarInsets() { return activity.barInsetsJson(); }
    /** v1.08 — Estado real de la pantalla completa: {edge, barTop, barBottom, webTop, webHeight, marginTop, screenHeight, sdk} (Diagnóstico). */
    @JavascriptInterface public String getEdgeState() { return activity.edgeStateJson(); }
    @JavascriptInterface public void setBars(final String statusHex, final String navHex, final boolean darkIcons) { activity.setBars(statusHex, navHex, darkIcons); }
    @JavascriptInterface public void setStatusBarHidden(final boolean hidden) { activity.setStatusHidden(hidden); }
    /** v1.05: áreas seguras aplicadas al WebView, en píxeles: {top,bottom,left,right} (se muestran en Diagnóstico). */
    @JavascriptInterface public String getInsets() { return activity.insetsJson(); }

    /** Qué sabe hacer esta app y este dispositivo. La web la llama una vez al iniciar. */
    @JavascriptInterface public String getInfo() {
        try {
            JSONObject o = new JSONObject();
            o.put("api", 2);
            o.put("sdk", Build.VERSION.SDK_INT);
            o.put("notifications", notificationsAllowed());
            // Las carpetas necesitan WebView.getWebViewClient() (Android 8+)
            o.put("folders", Build.VERSION.SDK_INT >= 26);
            o.put("library", true); // v1.06: setLibrary / Android Auto
            o.put("display", displayInfo());
            return o.toString();
        } catch (Exception e) {
            return "{\"api\":2}";
        }
    }

    private boolean notificationsAllowed() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return activity.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
    }

    @JavascriptInterface public void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33 || notificationsAllowed()) return;
        main.post(new Runnable() { @Override public void run() { activity.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIF); } });
    }

    /** Devuelve (una sola vez) el audio que se abrió desde el administrador de archivos u otra app, o "" si no hay. */
    @JavascriptInterface public String takePendingOpen() {
        String value = pendingOpen;
        pendingOpen = null;
        return value == null ? "" : value;
    }

    /** v1.06 — Orden pendiente de Android Auto / Asistente / búsqueda, o "" (se entrega una sola vez y caduca a los 90 s). */
    @JavascriptInterface public String takePendingPlay() {
        String value = pendingPlay;
        pendingPlay = null;
        if (value == null) return "";
        try {
            long t = new JSONObject(value).optLong("t", 0);
            if (t > 0 && System.currentTimeMillis() - t > PLAY_REQUEST_TTL_MS) return "";
        } catch (Exception e) { return ""; }
        return value;
    }

    /**
     * v1.06 — La web manda una copia compacta de la biblioteca (ver PulsarLibrary) para que Android Auto, el Asistente y
     * los controles del sistema puedan explorarla y buscar sin abrir la app. No bloquea: se guarda en otro hilo.
     */
    @JavascriptInterface public void setLibrary(final String json) {
        if (json == null || json.isEmpty()) return;
        libWorker.execute(new Runnable() {
            @Override public void run() {
                try {
                    PulsarLibrary.save(activity.getApplicationContext(), json);
                    PulsarMediaService.libraryChanged();
                } catch (Exception ignored) { /* copia inválida: se conserva la anterior */ }
            }
        });
    }

    /** v1.06 — true si Android ya no limita la batería de Pulsar RM (la música en segundo plano es más fiable). */
    @JavascriptInterface public boolean isIgnoringBatteryOptimizations() {
        if (Build.VERSION.SDK_INT < 23) return true;
        try {
            PowerManager pm = (PowerManager) activity.getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isIgnoringBatteryOptimizations(activity.getPackageName());
        } catch (Exception e) { return true; }
    }

    /** v1.06 — Abre el aviso de Android para que Pulsar RM quede sin restricciones de batería (la persona decide). */
    @JavascriptInterface public void requestIgnoreBatteryOptimizations() {
        if (Build.VERSION.SDK_INT < 23) return;
        main.post(new Runnable() {
            @Override public void run() {
                try {
                    Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + activity.getPackageName()));
                    activity.startActivity(i);
                } catch (Exception e) {
                    try { activity.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) { /* este dispositivo no tiene esa pantalla */ }
                }
            }
        });
    }

    /**
     * v1.06 — Volumen de MÚSICA del teléfono (0.0 a 1.0), el mismo que mueven las teclas físicas y Bluetooth.
     * Lo usa la barra de volumen del reproductor Inmersive. -1 si no se pudo leer.
     */
    @JavascriptInterface public double getVolume() {
        try {
            AudioManager am = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            return max <= 0 ? -1 : am.getStreamVolume(AudioManager.STREAM_MUSIC) / (double) max;
        } catch (Exception e) { return -1; }
    }

    /** v1.06 — Cambia el volumen de música (0.0 a 1.0) sin abrir el panel del sistema: la barra de la app es el panel. */
    @JavascriptInterface public void setVolume(double level) {
        try {
            AudioManager am = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            double clamped = Math.max(0.0, Math.min(1.0, level));
            am.setStreamVolume(AudioManager.STREAM_MUSIC, (int) Math.round(clamped * max), 0);
        } catch (Exception ignored) { /* el sistema no permitió el cambio */ }
    }

    /**
     * v1.06 — Abre el selector de salida de audio de Android (altavoz, Bluetooth, auriculares).
     * Android 14+: selector del sistema; Android 10–13: panel de volumen; antes: ajustes de Bluetooth.
     * Se llama por reflexión para no depender de la versión del SDK con la que se compile.
     */
    @JavascriptInterface public void openAudioOutput() {
        main.post(new Runnable() {
            @Override public void run() {
                boolean opened = false;
                if (Build.VERSION.SDK_INT >= 34) {
                    try {
                        Class<?> router2 = Class.forName("android.media.MediaRouter2");
                        Object router = router2.getMethod("getInstance", Context.class).invoke(null, activity);
                        Object result = router2.getMethod("showSystemOutputSwitcher").invoke(router);
                        opened = Boolean.TRUE.equals(result);
                    } catch (Throwable ignored) { /* se prueba el siguiente */ }
                }
                if (!opened && Build.VERSION.SDK_INT >= 29) {
                    try { activity.startActivity(new Intent("android.settings.panel.action.VOLUME")); opened = true; } catch (Exception ignored) { /* siguiente */ }
                }
                if (!opened) {
                    try { activity.startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS)); } catch (Exception ignored) { /* este dispositivo no tiene esa pantalla */ }
                }
            }
        });
    }

    /* ----- Reproducción ----- */

    @JavascriptInterface public void mediaUpdate(String json) {
        // Con el servicio ya en marcha (lo normal durante la reproducción) la actualización se le entrega directo:
        // no hay llamada a startForegroundService (Android 12+ la rechaza desde segundo plano, p. ej. con la pantalla
        // apagada al cambiar de canción) ni espera del hilo de JavaScript por una llamada al sistema.
        if (PulsarMediaService.deliver(json)) return;
        Context ctx = activity.getApplicationContext();
        Intent i = PulsarMediaService.internal(ctx, PulsarMediaService.ACTION_UPDATE).putExtra("json", json);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
        } catch (Exception e) {
            // Android no dejó iniciar el servicio (restricciones en segundo plano): la música sigue sonando en la app
        }
    }

    @JavascriptInterface public void mediaStop() {
        PulsarMediaService.keepAlive = false;
        Context ctx = activity.getApplicationContext();
        try { ctx.startService(PulsarMediaService.internal(ctx, PulsarMediaService.ACTION_STOP_ALL)); } catch (Exception ignored) { /* ya estaba detenido */ }
    }

    @JavascriptInterface public void setAudioOptions(boolean pauseOnNoisy, String focusMode, boolean bgPlayback) {
        PulsarMediaService.pauseOnNoisy = pauseOnNoisy;
        PulsarMediaService.focusMode = focusMode == null ? "duck" : focusMode;
        PulsarMediaService.bgPlayback = bgPlayback;
    }

    @JavascriptInterface public void setSleepTimer(String endAtMs) {
        try { PulsarMediaService.scheduleSleep(activity.getApplicationContext(), Long.parseLong(endAtMs)); } catch (Exception ignored) { /* hora inválida */ }
    }

    @JavascriptInterface public void cancelSleepTimer() { PulsarMediaService.cancelSleep(activity.getApplicationContext()); }

    @JavascriptInterface public void setKeepScreenOn(final boolean on) {
        main.post(new Runnable() { @Override public void run() { web.setKeepScreenOn(on); } });
    }

    /* ----- Pantalla (Hz) ----- */

    private Display display() {
        return Build.VERSION.SDK_INT >= 30 ? activity.getDisplay() : activity.getWindowManager().getDefaultDisplay();
    }

    private JSONObject displayInfo() throws Exception {
        Display d = display();
        JSONObject o = new JSONObject();
        int current = d == null ? 60 : Math.round(d.getRefreshRate());
        TreeSet<Integer> rates = new TreeSet<>();
        if (d != null && Build.VERSION.SDK_INT >= 23) {
            Display.Mode now = d.getMode();
            for (Display.Mode m : d.getSupportedModes()) {
                if (m.getPhysicalWidth() == now.getPhysicalWidth() && m.getPhysicalHeight() == now.getPhysicalHeight()) rates.add(Math.round(m.getRefreshRate()));
            }
        }
        if (rates.isEmpty()) rates.add(current);
        JSONArray list = new JSONArray();
        for (int r : rates) list.put(r);
        o.put("currentHz", current).put("maxHz", rates.last()).put("rates", list).put("switchable", Build.VERSION.SDK_INT >= 23 && rates.size() > 1);
        return o;
    }

    /** hz = 0 → automático (lo decide el sistema). Devuelve { ok, hz, display }. */
    @JavascriptInterface public String setRefreshRate(final int hz) {
        try {
            JSONObject info = displayInfo();
            JSONObject out = new JSONObject().put("display", info).put("hz", hz);
            if (Build.VERSION.SDK_INT < 23 || !info.getBoolean("switchable")) return out.put("ok", hz == 0).toString();
            final int rounded = hz;
            boolean supported = hz == 0;
            JSONArray rates = info.getJSONArray("rates");
            for (int i = 0; i < rates.length(); i++) if (rates.getInt(i) == hz) supported = true;
            if (!supported) return out.put("ok", false).toString();
            main.post(new Runnable() {
                @Override public void run() { applyRefresh(rounded); }
            });
            // Android tarda un instante en cambiar el modo: se avisa a la web con la tasa real
            main.postDelayed(new Runnable() {
                @Override public void run() { try { PulsarEvents.emit("display", displayInfo().toString()); } catch (Exception ignored) { /* no crítico */ } }
            }, 900);
            return out.put("ok", true).toString();
        } catch (Exception e) {
            return "{\"ok\":false}";
        }
    }

    private void applyRefresh(int hz) {
        if (Build.VERSION.SDK_INT < 23) return;
        Window w = activity.getWindow();
        WindowManager.LayoutParams lp = w.getAttributes();
        if (hz == 0) {
            lp.preferredDisplayModeId = 0;
            lp.preferredRefreshRate = 0f;
        } else {
            Display d = display();
            Display.Mode now = d.getMode();
            int best = 0;
            for (Display.Mode m : d.getSupportedModes()) {
                if (m.getPhysicalWidth() == now.getPhysicalWidth() && m.getPhysicalHeight() == now.getPhysicalHeight() && Math.round(m.getRefreshRate()) == hz) { best = m.getModeId(); break; }
            }
            lp.preferredDisplayModeId = best;
            lp.preferredRefreshRate = best == 0 ? (float) hz : 0f;
        }
        w.setAttributes(lp);
    }

    /** v1.06 — Últimos pedidos de audio que atendió Android (para el diagnóstico). */
    @JavascriptInterface public String mediaLog() { return MediaWebClient.logText(); }

    /** Respaldo de reproducción: lee un trozo (máx. 4 MB) de una canción de carpeta y lo devuelve en base64. "" = fin o error. */
    @JavascriptInterface public String readChunk(String uri, String offset, String length) {
        InputStream in = null;
        try {
            long off = Long.parseLong(offset);
            int len = Math.max(1, Math.min(Integer.parseInt(length), 4 * 1024 * 1024));
            in = activity.getContentResolver().openInputStream(Uri.parse(uri));
            if (in == null) return "";
            long skipped = 0;
            while (skipped < off) {
                long n = in.skip(off - skipped);
                if (n <= 0) break;
                skipped += n;
            }
            if (skipped < off) return "";
            byte[] buf = new byte[len];
            int total = 0, r;
            while (total < len && (r = in.read(buf, total, len - total)) > 0) total += r;
            return total <= 0 ? "" : Base64.encodeToString(buf, 0, total, Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        } finally {
            if (in != null) { try { in.close(); } catch (Exception ignored) { /* ya cerrado */ } }
        }
    }

    /* ----- Carpetas y biblioteca ----- */

    @JavascriptInterface public void pickFolder() {
        main.post(new Runnable() {
            @Override public void run() {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                    activity.startActivityForResult(i, REQ_FOLDER);
                } catch (Exception e) {
                    event("folderCancelled"); // este dispositivo no tiene selector de carpetas
                }
            }
        });
    }

    @JavascriptInterface public String getPersistedFolders() {
        JSONArray list = new JSONArray();
        try {
            List<UriPermission> perms = activity.getContentResolver().getPersistedUriPermissions();
            for (UriPermission p : perms) if (p.isReadPermission()) list.put(p.getUri().toString());
            return new JSONObject().put("folders", list).toString();
        } catch (Exception e) {
            return "{\"folders\":[]}";
        }
    }

    @JavascriptInterface public void releaseFolder(String uri) {
        try { activity.getContentResolver().releasePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) { /* ya no estaba */ }
    }

    @JavascriptInterface public boolean scanLibrary(final String optionsJson) {
        if (scanning) return false;
        final JSONObject options;
        try { options = new JSONObject(optionsJson); } catch (Exception e) { return false; }
        scanning = true;
        scanCancel = new AtomicBoolean(false);
        final AtomicBoolean cancel = scanCancel;
        worker.execute(new Runnable() {
            @Override public void run() {
                try { new LibraryScanner(activity, cancel).run(options); } finally { scanning = false; }
            }
        });
        return true;
    }

    @JavascriptInterface public void cancelScan() { scanCancel.set(true); }

    @JavascriptInterface public String readLyrics(String requestJson) {
        try { return LibraryScanner.readLyrics(activity, new JSONObject(requestJson)); } catch (Exception e) { return "{\"ok\":false}"; }
    }

    @JavascriptInterface public String getTrackInfo(String uri) { return LibraryScanner.trackInfo(activity, uri); }
}
