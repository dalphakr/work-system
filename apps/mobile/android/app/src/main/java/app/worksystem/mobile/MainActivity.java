package app.worksystem.mobile;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** This WebView only renders signed local assets. Network access is native. */
public final class MainActivity extends Activity {
    private static final int SAVE = 22;
    private static final String SITE = "https://appassets.androidplatform.net";
    private static final String START = SITE + "/assets/index.html";
    private final ExecutorService workers = Executors.newFixedThreadPool(5);
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private WebView web;
    private FrameLayout container;
    private String cover = "none";
    private String reader = "page";
    private WorkspaceClient workspace;
    private JavaScriptReplyProxy bridge;
    private AttachmentPicker picker;
    private RoomTranscription room;
    private boolean useDeviceTheme = true;
    private boolean dark;
    private int keyboard;
    private int reportedKeyboard = -1;
    private String exportId;
    private File exportFile;
    private File pendingFile;
    private volatile boolean foreground = true;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        RoomVault.shared(this).foreground();
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            showFailure("Update Android System WebView, then reopen Work System.");
            return;
        }
        try {
            workspace = new WorkspaceClient(this, this::send);
            workspace.push.tap(getIntent());
        } catch (Exception invalid) {
            showFailure("Couldn't open secure storage. Unlock the phone and reopen Work System.");
            return;
        }
        // The WebView ends at the physical system bars. Extend a modal's
        // scrim through the system insets without tinting the sheet itself.
        container = new FrameLayout(this) {
            @Override protected void onDraw(Canvas canvas) {
                canvas.drawColor(navigationBackground());
                if (getPaddingTop() == 0) return;
                int save = canvas.save();
                canvas.clipRect(0, 0, getWidth(), getPaddingTop());
                canvas.drawColor(statusBackground());
                canvas.restoreToCount(save);
            }
        };
        container.setWillNotDraw(false);
        picker = new AttachmentPicker(this);
        web = new WebView(this);
        container.addView(web);
        setContentView(container);
        // Android 15 and later always draw behind system bars.
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            // The app already supplies an opaque surface and matching system
            // icon tint. A second scrim washes out the three-button bar.
            getWindow().setNavigationBarContrastEnforced(false);
            new WorkspaceInsets(container, height -> {
                keyboard = height;
                reportInsets();
            });
        }
        applyAppearance(deviceDark());
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebSettings settings = web.getSettings();
        // Report the system scale to the document instead. WebView text
        // zoom also magnifies fixed type caps without their line boxes.
        settings.setTextZoom(100);
        settings.setJavaScriptEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setDomStorageEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        CookieManager.getInstance().setAcceptCookie(false);
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/",new WebViewAssetLoader.AssetsPathHandler(this)).build();
        room = new RoomTranscription(this, web, workspace);
        room.install(SITE, START);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                room.reset();
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (view == web && START.equals(url) && START.equals(view.getUrl())) room.documentReady();
            }
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                room.reset();
                bridge = null;
                container.removeView(view);
                view.destroy();
                web = null;
                recreate();
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                // Only the app's renderer can claim an outstanding read. A link,
                // subdocument or image has no per-request header or valid handle.
                if (!request.isForMainFrame() && request.getMethod().equals("GET")
                        && uri.toString().equals(SITE + "/reader")) {
                    for (var header : request.getRequestHeaders().entrySet()) {
                        if (!header.getKey().equalsIgnoreCase("X-Work-System-Transfer")) continue;
                        WebResourceResponse response = workspace.openTransfer(header.getValue());
                        if (response != null) return response;
                    }
                }
                if (request.getMethod().equals("GET") && !request.isForMainFrame()) {
                    String model = RoomAssets.path(SITE, uri.toString());
                    if (model != null) {
                        try {
                            return new WebResourceResponse("application/octet-stream", null, getAssets().open(model));
                        } catch (java.io.IOException unavailable) {
                            return new WebResourceResponse("text/plain", "UTF-8", 404, "Missing model",
                                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
                        }
                    }
                }
                if (request.getMethod().equals("GET") && uri.toString().startsWith(SITE + "/assets/")) {
                    WebResourceResponse resource = assets.shouldInterceptRequest(uri);
                    if (resource != null) {
                        String path = uri.getPath();
                        if (path != null && (path.endsWith(".js") || path.endsWith(".mjs"))) {
                            resource.setMimeType("text/javascript");
                        }
                        if (path != null && path.endsWith(".wasm")) resource.setMimeType("application/wasm");
                        return resource;
                    }
                }
                return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",
                        Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // A file link never replaces the local document or inherits this bridge.
                if (request.isForMainFrame() && request.hasGesture()) openExternal(request.getUrl());
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (view == web && START.equals(view.getUrl())) picker.show(cb, params);
                else cb.onReceiveValue(null);
                return true;
            }
        });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "WorkSystemMobile", Collections.singleton(SITE),
                    (view, message, origin, main, reply) -> {
                        if (!main || !SITE.equals(origin.toString()) || message.getData()==null) return;
                        boolean first = bridge == null;
                        bridge = reply;
                        if (first) reportInsets();
                        try { receive(new JSONObject(message.getData())); }
                        catch (JSONException ignored) {}
                    });
        }
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::navigateBack);
        }
        web.loadUrl(START);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (workspace != null) workspace.push.tap(intent);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == RoomTranscription.REQUEST && room != null) room.permissionResult(results);
        if (code == AndroidPush.REQUEST && workspace != null) workspace.push.permissionResult();
    }

    private boolean deviceDark() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
    }

    private int canvasColor() {
        return dark ? 0xff0a0a0a : Color.WHITE;
    }

    private int statusBackground() {
        // --m-scrim over --m-canvas (32% in light mode, 60% in dark mode).
        if ("none".equals(cover)) return fullVideo() ? Color.BLACK : canvasColor();
        return dark ? 0xff040404 : 0xffadadad;
    }

    private boolean fullVideo() {
        return "video".equals(reader) && "none".equals(cover);
    }

    private int navigationBackground() {
        // Keep the system inset continuous with the visible media, behind
        // the system controls only. A modal still owns its own backdrop.
        if ("media".equals(reader) && "none".equals(cover)) return dark ? 0xff1f1f1f : 0xfff5f5f5;
        if ("sheet".equals(cover)) return dark ? 0xff171717 : Color.WHITE;
        return statusBackground();
    }

    private void paintBars() {
        container.invalidate();
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(statusBackground());
            getWindow().setNavigationBarColor(navigationBackground());
        }
    }

    private void applyAppearance(boolean enabled) {
        dark = enabled;
        int background = canvasColor();
        getWindow().getDecorView().setBackgroundColor(background);
        web.setBackgroundColor(background);
        applySystemBars();
        if (useDeviceTheme) send(WorkspaceClient.object("event","appearance","dark",dark));
    }

    private void applySystemBars() {
        boolean dim = dark || fullVideo();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            int flags = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (controller != null) controller.setSystemBarsAppearance(dim ? 0 : flags, flags);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(dim ? 0 :
                    View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
        paintBars();
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        if (web == null) return;
        applyAppearance(useDeviceTheme ? deviceDark() : dark);
        web.getRootView().requestApplyInsets();
    }

    private void reportInsets() {
        if (bridge == null || keyboard == reportedKeyboard) return;
        reportedKeyboard = keyboard;
        float density = getResources().getDisplayMetrics().density;
        var captions = getSystemService(android.view.accessibility.CaptioningManager.class);
        send(WorkspaceClient.object("event","insets","top",0,"bottom",0,"left",0,"right",0,
                "keyboard", keyboard / density, "fontScale", getResources().getConfiguration().fontScale,
                "captionScale", captions == null ? 1f : captions.getFontScale()));
    }

    private void showFailure(String text) {
        TextView error = new TextView(this);
        error.setText(text);
        error.setTextSize(17);
        error.setPadding(60,150,60,60);
        setContentView(error);
    }

    private void send(JSONObject object) {
        runOnUiThread(() -> {
            if (bridge == null || isDestroyed()) return;
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                bridge.postMessage(object.toString());
            }
        });
    }
    private void resolve(String id, Object value) { send(WorkspaceClient.object("id",id,"value",value)); }
    private void reject(String id, String reason) { send(WorkspaceClient.object("id",id,"error",reason)); }

    private void receive(JSONObject request) throws JSONException {
        String id = request.getString("id");
        String op = request.getString("op");
        switch (op) {
            case "cancel": workspace.cancel(id); return;
            case "pushSync":
                workspace.syncPush(request).thenAccept(state -> runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    String result = workspace.verified(request) ? state : "unavailable";
                    if ("prompt".equals(result) && foreground && !isFinishing()
                            && workspace.push.controller.takePrompt()) result = workspace.push.prompt(this);
                    resolve(id, WorkspaceClient.object("state", result));
                }));
                return;
            case "pushSettings":
                try {
                    workspace.push.settings(this);
                    resolve(id, true);
                } catch (RuntimeException failed) {
                    reject(id, "Couldn't open notification settings.");
                }
                return;
            case "pushVisible":
            case "pushOpen":
            case "pushAck":
            case "pushDelivered":
            case "pushRemove":
                try { resolve(id, workspace.notices(request)); }
                catch (Exception failed) { reject(id, "Couldn't update notifications."); }
                return;
            case "minimize": moveTaskToBack(true); resolve(id,true); return;
            case "appearance":
                if (request.has("reader")) {
                    reader = request.optString("reader", "page");
                    applySystemBars();
                    resolve(id, true); return;
                }
                if (request.has("cover")) {
                    cover = request.optString("cover", "none");
                    applySystemBars();
                    resolve(id, true); return;
                }
                useDeviceTheme = request.optBoolean("system",false);
                applyAppearance(useDeviceTheme ? deviceDark() : request.optBoolean("dark",false));
                resolve(id,true); return;
            case "copy":
                ((ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(
                        ClipData.newPlainText("Work System",request.getString("text")));
                // Android 13 and later already show the system clipboard overlay.
                resolve(id, WorkspaceClient.object("systemFeedback", Build.VERSION.SDK_INT >= 33));
                return;
            case "share":
                try {
                    startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND)
                            .setType("text/plain").putExtra(Intent.EXTRA_TEXT,request.getString("text")),null));
                    resolve(id,true);
                } catch (RuntimeException failed) { reject(id,"Couldn't share the link."); }
                return;
            case "external":
                if (openExternal(Uri.parse(request.getString("url")))) resolve(id,true);
                else reject(id,"Couldn't open this address.");
                return;
            case "exportPart":
            case "export":
            case "abortExport":
                files.execute(() -> save(id,op,request));
                return;
            default:
                if (op.equals("restore")) applyAppearance(useDeviceTheme ? deviceDark() : dark);
                if (op.equals("clear")) picker.clear();
                workspace.enqueue(id,op);
                workers.execute(() -> {
                    try {
                        if (op.equals("stream") && !foreground) throw new IllegalStateException();
                        resolve(id,workspace.perform(request));
                    } catch (Exception failed) {
                        if (BuildConfig.DEBUG) {
                            android.util.Log.w("MobileTransport", op + " failed: " + failed.getClass().getSimpleName());
                        }
                        reject(id,"Couldn't reach this workspace. Check your connection and try again.");
                    }
                });
        }
    }

    private boolean openExternal(Uri link) {
        if (!("https".equals(link.getScheme()) || "http".equals(link.getScheme()))
                || link.getHost()==null || link.getUserInfo()!=null || link.getHost().equals("appassets.androidplatform.net")) return false;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW,link).addCategory(Intent.CATEGORY_BROWSABLE));
            return true;
        } catch (RuntimeException failed) { return false; }
    }

    private void save(String id, String op, JSONObject request) {
        try {
            if (op.equals("abortExport")) {
                if (pendingFile != null) pendingFile.delete();
                pendingFile=null;
                resolve(id,true);
                return;
            }
            if (op.equals("exportPart")) {
                long offset = request.getLong("offset");
                if (offset==0) {
                    if (pendingFile!=null) pendingFile.delete();
                    pendingFile = File.createTempFile("ws-share-", ".tmp",getCacheDir());
                }
                if (pendingFile==null || pendingFile.length()!=offset) throw new IllegalStateException();
                try (FileOutputStream out = new FileOutputStream(pendingFile,true)) {
                    out.write(Base64.decode(request.getString("data"),Base64.DEFAULT));
                }
                resolve(id,true);
                return;
            }
            String name = request.getString("name").replaceAll("[\\p{Cntrl}/\\\\]","_");
            if (pendingFile==null || pendingFile.length()!=request.getLong("size")) throw new IllegalStateException();
            File staged = pendingFile;
            pendingFile=null;
            runOnUiThread(() -> {
                if (exportId!=null || isDestroyed()) {
                    staged.delete();
                    reject(id,"Finish saving the previous file first.");
                    return;
                }
                exportId = id;
                exportFile = staged;
                try {
                    startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream")
                            .putExtra(Intent.EXTRA_TITLE,name),SAVE);
                } catch (RuntimeException failed) {
                    staged.delete(); exportId=null; exportFile=null; reject(id,"Couldn't save this file.");
                }
            });
        } catch (Exception failed) { reject(id,"Couldn't prepare this file."); }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code,result,data);
        if (code == AttachmentPicker.REQUEST && picker != null) {
            picker.complete(result, data);
            return;
        }
        if (code==SAVE && exportId!=null) {
            String id=exportId;
            File source=exportFile;
            exportFile=null; exportId=null;
            Uri target=result==RESULT_OK && data!=null ? data.getData():null;
            files.execute(() -> {
                try {
                    if (target==null) { resolve(id,false); return; }
                    if (!"content".equals(target.getScheme())) throw new IllegalArgumentException();
                    try (FileInputStream in=new FileInputStream(source);
                         OutputStream out=getContentResolver().openOutputStream(target,"w")) {
                        if (out==null) throw new IllegalStateException();
                        byte[] buf=new byte[65536];
                        int n;
                        while ((n=in.read(buf))!=-1) out.write(buf,0,n);
                    }
                    resolve(id,true);
                } catch(Exception failed) { reject(id,"Couldn't save this file."); }
                finally { source.delete(); }
            });
        }
    }

    private void navigateBack() {
        if (bridge == null) {
            moveTaskToBack(true);
            return;
        }
        if (Build.VERSION.SDK_INT >= 30 && web.getRootWindowInsets() != null
                && web.getRootWindowInsets().isVisible(WindowInsets.Type.ime())) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.ime());
                return;
            }
        }
        send(WorkspaceClient.object("event","back"));
    }

    // API 28–32 deliver a tracked key pair after the IME has had first refusal.
    @Override public boolean onKeyUp(int code, KeyEvent event) {
        if (Build.VERSION.SDK_INT < 33 && code == KeyEvent.KEYCODE_BACK
                && event.isTracking() && !event.isCanceled() && bridge != null) {
            navigateBack();
            return true;
        }
        return super.onKeyUp(code, event);
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        if (room != null) room.resumed();
        if (workspace != null) {
            workspace.push.resumed = true;
            workspace.push.controller.checkAccess();
        }
        reportedKeyboard = -1;
        reportInsets();
        send(WorkspaceClient.object("event","resume"));
    }
    @Override protected void onPause() {
        foreground=false;
        if (room != null) room.paused();
        if (workspace != null) {
            workspace.push.resumed = false;
            workspace.pause();
        }
        send(WorkspaceClient.object("event","pause"));
        super.onPause();
    }
    @Override protected void onStop() {
        if (room != null) room.background();
        super.onStop();
    }
    @Override protected void onDestroy() {
        if (room != null) room.reset();
        bridge=null;
        if (picker != null) picker.clear();
        if (workspace!=null) workspace.close();
        workers.shutdownNow();
        if (web!=null) web.destroy();
        if (exportFile!=null) exportFile.delete();
        files.execute(() -> { if(pendingFile!=null) pendingFile.delete(); });
        files.shutdown();
        super.onDestroy();
    }
}
