package app.worksystem.mobile;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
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
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** This WebView only renders signed local assets. Network access is native. */
public final class MainActivity extends Activity {
    private static final int PICK = 21, SAVE = 22;
    private static final String SITE = "https://appassets.androidplatform.net";
    private static final String START = SITE + "/assets/index.html";
    private final ExecutorService workers = Executors.newFixedThreadPool(5);
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private WebView web;
    private WorkspaceClient workspace;
    private JavaScriptReplyProxy bridge;
    private ValueCallback<Uri[]> fileInput;
    private String exportId;
    private File exportFile;
    private File pendingFile;
    private volatile boolean foreground = true;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            showFailure("Update Android System WebView, then reopen Work System.");
            return;
        }
        try {
            workspace = new WorkspaceClient(this, this::send);
        } catch (Exception invalid) {
            showFailure("Couldn't open secure storage. Unlock the phone and reopen Work System.");
            return;
        }
        FrameLayout container = new FrameLayout(this);
        web = new WebView(this);
        container.addView(web);
        setContentView(container);
        // Android 15 and later always draw behind system bars.
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            container.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets edge = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(edge.left,edge.top,edge.right,edge.bottom);
                return WindowInsets.CONSUMED;
            });
            container.requestApplyInsets();
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebSettings settings = web.getSettings();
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
        web.setWebViewClient(new WebViewClient() {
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
                if (fileInput != null) { cb.onReceiveValue(null); return true; }
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                                params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                fileInput = cb;
                try { startActivityForResult(intent,PICK); }
                catch (RuntimeException missing) { fileInput = null; cb.onReceiveValue(null); }
                return true;
            }
        });
        WebViewCompat.addWebMessageListener(web, "WorkSystemMobile", Collections.singleton(SITE),
                (view, message, origin, main, reply) -> {
                    if (!main || !SITE.equals(origin.toString()) || message.getData()==null) return;
                    bridge = reply;
                    try { receive(new JSONObject(message.getData())); }
                    catch (JSONException ignored) {}
                });
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::navigateBack);
        }
        web.loadUrl(START);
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
            if (bridge != null && !isDestroyed()) bridge.postMessage(object.toString());
        });
    }
    private void resolve(String id, Object value) { send(WorkspaceClient.object("id",id,"value",value)); }
    private void reject(String id, String reason) { send(WorkspaceClient.object("id",id,"error",reason)); }

    private void receive(JSONObject request) throws JSONException {
        String id = request.getString("id");
        String op = request.getString("op");
        switch (op) {
            case "cancel": workspace.cancel(id); return;
            case "minimize": moveTaskToBack(true); resolve(id,true); return;
            case "appearance":
                boolean dark = request.optBoolean("dark",false);
                getWindow().getDecorView().setSystemUiVisibility(dark ? 0 :
                        View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                getWindow().getDecorView().setBackgroundColor(dark ? Color.BLACK : Color.WHITE);
                resolve(id,true); return;
            case "copy":
                ((ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(
                        ClipData.newPlainText("Work System",request.getString("text")));
                resolve(id,true); return;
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
        if (code==PICK && fileInput!=null) {
            ValueCallback<Uri[]> cb=fileInput;
            fileInput=null;
            List<Uri> chosen = new ArrayList<>();
            if (result==RESULT_OK && data!=null) {
                ClipData group=data.getClipData();
                if (group==null) chosen.add(data.getData());
                else for (int i=0;i<group.getItemCount();i++) chosen.add(group.getItemAt(i).getUri());
            }
            chosen.removeIf(uri -> uri==null || !"content".equals(uri.getScheme()));
            cb.onReceiveValue(chosen.isEmpty()?null:chosen.toArray(new Uri[0]));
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
        if (bridge==null) super.onBackPressed();
        else send(WorkspaceClient.object("event","back"));
    }
    @Override public void onBackPressed() { navigateBack(); }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        send(WorkspaceClient.object("event","resume"));
    }
    @Override protected void onPause() {
        foreground=false;
        if (workspace!=null) workspace.pause();
        send(WorkspaceClient.object("event","pause"));
        super.onPause();
    }
    @Override protected void onDestroy() {
        bridge=null;
        if (workspace!=null) workspace.close();
        workers.shutdownNow();
        if (web!=null) web.destroy();
        if (exportFile!=null) exportFile.delete();
        files.execute(() -> { if(pendingFile!=null) pendingFile.delete(); });
        files.shutdown();
        super.onDestroy();
    }
}
