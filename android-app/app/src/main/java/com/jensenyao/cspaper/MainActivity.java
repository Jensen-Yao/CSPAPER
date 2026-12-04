package com.jensenyao.cspaper;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.system.Os;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import android.widget.FrameLayout;

import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.FileInputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.UUID;

public class MainActivity extends Activity {
    private static final String ENTRY = "file:///android_asset/www/index.html";
    private static final String PACK = "library.cspack";
    private static final String PENDING = "library.pending";
    private static final long MAX_BYTES = 96L * 1024 * 1024;
    private static final int CHUNK_BYTES = 1024 * 1024;
    private static final int FILE_CHOOSER = 100;
    private static final int EXPORT_CHOOSER = 101;
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private final Object packLock = new Object();
    private WebView web;
    private FrameLayout root;
    private LegacyReader legacy;
    private boolean runtimeReady;
    private boolean pageReady;
    private File pendingExport;

    @Override
    @SuppressWarnings("SetJavaScriptEnabled")
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String stagedExport=savedInstanceState==null?null:savedInstanceState.getString("pendingExport");
        if(stagedExport!=null && stagedExport.endsWith(".csnotes.json") && new File(stagedExport).getName().equals(stagedExport))
            pendingExport=new File(new File(getFilesDir(),"exports"),stagedExport);
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // Keep the file origin used by existing installs, including their saved reading data.
        // Online translation and the user-selected model are called by the bundled page only.
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        web.addJavascriptInterface(new AndroidBridge(), "CSPaperAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return !allowedEntry(uri);
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (!allowedEntry(Uri.parse(url))) return;
                if (runtimeReady) return;
                view.evaluateJavascript("typeof Promise==='function' && typeof Promise.withResolvers==='function' && typeof ResizeObserver==='function' && typeof window.cspaperBack==='function'", available -> {
                    if (runtimeReady || web != view || isFinishing()) return;
                    runtimeReady = true;
                    if ("true".equals(available)) {
                        pageReady = true;
                        openPendingOnPage();
                    } else launchCompatibilityReader();
                });
            }
        });
        root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets bounds = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() |
                    WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(bounds.left, bounds.top, bounds.right, bounds.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        setContentView(root);
        ViewCompat.requestApplyInsets(root);
        updateSystemBars();
        web.loadUrl(ENTRY);
        handleIntent(getIntent());
    }

    private boolean allowedEntry(Uri uri) {
        return ENTRY.equals(uri.buildUpon().fragment(null).build().toString());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        updateSystemBars();
        if (legacy != null && "system".equals(readerTheme())) {
            legacy.applySystemTheme();
        }
    }

    private String readerTheme() {
        return getSharedPreferences("reader-state", MODE_PRIVATE).getString("appearance", "light");
    }

    private boolean darkAppearance() {
        String mode=readerTheme();
        return "dark".equals(mode) || "system".equals(mode) &&
                (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                    == Configuration.UI_MODE_NIGHT_YES;
    }

    private void updateSystemBars() {
        boolean dark = darkAppearance();
        getWindow().getDecorView().setBackgroundColor(dark ? 0xff101a29 : 0xfff2f6fc);
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(dark ? 0xff101a29 : 0xfff2f6fc);
            getWindow().setNavigationBarColor(dark ? 0xff101a29 : Build.VERSION.SDK_INT < 26 ? 0xff13233b : 0xfff2f6fc);
        }
        if (web != null) web.setBackgroundColor(dark ? 0xff101a29 : 0xfff2f6fc);
        androidx.core.view.WindowInsetsControllerCompat appearance = WindowCompat.getInsetsController(getWindow(), root);
        appearance.setAppearanceLightStatusBars(!dark);
        appearance.setAppearanceLightNavigationBars(!dark);
    }

    private void handleIntent(Intent intent) {
        if (intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null)
            stagePack(intent.getData());
    }

    private void openPendingOnPage() {
        if (legacy != null) legacy.openPending();
        else if (pageReady && web != null)
            web.evaluateJavascript("window.cspaperOpenPendingPack && window.cspaperOpenPendingPack()", null);
    }

    private void launchCompatibilityReader() {
        AndroidBridge bridge = new AndroidBridge();
        legacy = new LegacyReader(this, new LegacyReader.Storage() {
            @Override public File pack(boolean pending) { return privateFile(pending); }
            @Override public boolean commit() { return bridge.commitPendingPack(); }
            @Override public void discard() { bridge.discardPendingPack(); }
            @Override public boolean clear() { return bridge.clearPack(); }
            @Override public void choose() { choosePack(); }
            @Override public boolean share(String name, String json) { return bridge.saveExport(name, json); }
            @Override public String read(String key) { return bridge.readReaderState(key); }
            @Override public boolean write(String key, String data) { return bridge.saveReaderState(key, data); }
            @Override public String device() { return bridge.readerDeviceId(""); }
            @Override public String theme() { return readerTheme(); }
            @Override public boolean appearance(String value) { return bridge.saveReaderTheme(value); }
        });
        root.removeView(web);
        web.removeJavascriptInterface("CSPaperAndroid");
        web.destroy();
        web = null;
        root.addView(legacy.view(), new FrameLayout.LayoutParams(-1, -1));
        legacy.start();
    }

    private File privateFile(boolean pending) {
        return new File(getFilesDir(), pending ? PENDING : PACK);
    }

    private void stagePack(Uri uri) {
        files.execute(() -> {
            File temporary = null;
            try {
                synchronized (packLock) {
                    if (privateFile(true).exists()) throw new IllegalStateException("已有数据包正在验证");
                    temporary = File.createTempFile("incoming-", ".cspack", getCacheDir());
                    try (InputStream in = getContentResolver().openInputStream(uri);
                         FileOutputStream output = new FileOutputStream(temporary)) {
                        if (in == null) throw new IllegalArgumentException("无法读取选择的文件");
                        byte[] buffer = new byte[65536];
                        long size = 0;
                        for (int n; (n = in.read(buffer)) != -1;) {
                            if (n == 0) continue;
                            size += n;
                            if (size > MAX_BYTES) throw new IllegalArgumentException("数据包超过 96 MB，请在电脑分批导出");
                            output.write(buffer, 0, n);
                        }
                        if (size == 0) throw new IllegalArgumentException("数据包为空");
                        output.getFD().sync();
                    }
                    Os.rename(temporary.getAbsolutePath(), privateFile(true).getAbsolutePath());
                }
                runOnUiThread(this::openPendingOnPage);
            } catch (Exception error) {
                message("导入失败：" + error.getMessage());
            } finally {
                if (temporary != null && temporary.exists()) temporary.delete();
            }
        });
    }

    private void choosePack() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try { startActivityForResult(intent, FILE_CHOOSER); }
        catch (Exception error) { message("无法打开系统文件选择器"); }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER && resultCode == RESULT_OK && data != null && data.getData() != null)
            stagePack(data.getData());
        if (requestCode == EXPORT_CHOOSER) {
            File source=pendingExport;
            pendingExport=null;
            if (source!=null && resultCode==RESULT_OK && data!=null && data.getData()!=null)
                copyExport(source,data.getData());
        }
    }

    private void chooseExport(File source) {
        Intent save=new Intent(Intent.ACTION_CREATE_DOCUMENT);
        save.addCategory(Intent.CATEGORY_OPENABLE);
        save.setType("application/json");
        save.putExtra(Intent.EXTRA_TITLE,source.getName());
        try {
            pendingExport=source;
            startActivityForResult(save,EXPORT_CHOOSER);
        } catch (Exception failure) {
            pendingExport=null;
            message("无法打开保存文件的位置");
        }
    }

    private void copyExport(File source,Uri destination) {
        files.execute(() -> {
            try(InputStream input=new FileInputStream(source); OutputStream output=getContentResolver().openOutputStream(destination,"w")){
                if(output==null)throw new IllegalStateException("无法写入所选位置");
                byte[] chunk=new byte[65536];
                for(int count;(count=input.read(chunk))!=-1;)if(count>0)output.write(chunk,0,count);
                message("阅读数据已保存");
            }catch(Exception failure){message("保存失败：" + failure.getMessage());}
        });
    }

    private void shareExport(File source) {
        try {
            Uri uri=FileProvider.getUriForFile(this,getPackageName()+".fileprovider",source);
            Intent share=new Intent(Intent.ACTION_SEND);
            share.setType("application/json");
            share.putExtra(Intent.EXTRA_STREAM,uri);
            share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(share,"分享阅读数据"));
        } catch (Exception failure) { message("无法打开分享面板，可以改为保存到文件"); }
    }

    @Override public void onBackPressed() {
        if (legacy != null) {
            if (!legacy.back()) super.onBackPressed();
            return;
        }
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("Boolean(window.cspaperBack && window.cspaperBack())", handled -> {
            if (!"true".equals(handled)) finish();
        });
    }

    @Override protected void onDestroy() {
        if (legacy != null) legacy.shutdown();
        files.shutdownNow();
        if (web != null) {
            web.removeJavascriptInterface("CSPaperAndroid");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if(pendingExport!=null)state.putString("pendingExport",pendingExport.getName());
    }

    private void message(String text) {
        runOnUiThread(() -> {
            if (!isFinishing()) Toast.makeText(this, text, Toast.LENGTH_LONG).show();
        });
    }

    private class AndroidBridge {
        private SharedPreferences readerStorage() {
            return getSharedPreferences("reader-state", MODE_PRIVATE);
        }
        private boolean validStateKey(String key) {
            return key != null && (key.equals("cspaper.mobile.v2") || key.matches("cspaper[.]mobile[.]library[.]ws_[a-zA-Z0-9-]{1,96}"));
        }
        @JavascriptInterface public String readerTheme() { return MainActivity.this.readerTheme(); }
        @JavascriptInterface public boolean saveReaderTheme(String mode) {
            if (!"light".equals(mode) && !"dark".equals(mode) && !"system".equals(mode)) return false;
            boolean saved=readerStorage().edit().putString("appearance",mode).commit();
            if (saved) runOnUiThread(MainActivity.this::updateSystemBars);
            return saved;
        }
        @JavascriptInterface public String readReaderState(String key) {
            return validStateKey(key) ? readerStorage().getString(key, "") : "";
        }
        @JavascriptInterface public boolean saveReaderState(String key, String data) {
            if (!validStateKey(key) || data == null || data.length() > 12 * 1024 * 1024) return false;
            return readerStorage().edit().putString(key, data).commit();
        }
        @JavascriptInterface public String readerDeviceId(String existing) {
            SharedPreferences storage=readerStorage();
            String device=storage.getString("device", null);
            if (device != null) return device;
            device=existing != null && existing.matches("[a-zA-Z0-9-]{1,80}") ? existing : UUID.randomUUID().toString();
            return storage.edit().putString("device", device).commit() ? device : "";
        }
        @JavascriptInterface public void selectPack() { runOnUiThread(MainActivity.this::choosePack); }
        @JavascriptInterface public boolean hasPack() { return privateFile(false).length() > 0; }
        @JavascriptInterface public boolean hasPendingPack() { return privateFile(true).length() > 0; }
        @JavascriptInterface public long packSize(boolean pending) { return privateFile(pending).length(); }

        @JavascriptInterface public String readChunk(boolean pending, long offset, int length) {
            if (offset < 0 || length <= 0 || length > CHUNK_BYTES) return "";
            File file = privateFile(pending);
            try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
                if (offset + length > input.length()) return "";
                input.seek(offset);
                byte[] buffer = new byte[length];
                input.readFully(buffer);
                return Base64.encodeToString(buffer, Base64.NO_WRAP);
            } catch (Exception error) { return ""; }
        }

        @JavascriptInterface public boolean commitPendingPack() {
            synchronized (packLock) {
                try {
                    Os.rename(privateFile(true).getAbsolutePath(), privateFile(false).getAbsolutePath());
                    return true;
                } catch (Exception error) { return false; }
            }
        }

        @JavascriptInterface public void discardPendingPack() {
            synchronized (packLock) { privateFile(true).delete(); }
        }

        @JavascriptInterface public boolean clearPack() {
            synchronized (packLock) {
                File file = privateFile(false);
                return !file.exists() || file.delete();
            }
        }

        @JavascriptInterface public boolean saveExport(String name, String json) {
            if (name == null || !name.matches("[^/\\\\]{1,120}\\.csnotes\\.json") || json == null ||
                json.length() > 16 * 1024 * 1024) return false;
            File directory = new File(getFilesDir(), "exports");
            if (!directory.exists() && !directory.mkdirs()) return false;
            File target = new File(directory, name);
            try (FileOutputStream output = new FileOutputStream(target)) {
                output.write(json.getBytes(StandardCharsets.UTF_8));
            } catch (Exception error) { return false; }
            runOnUiThread(() -> {
                if(isFinishing())return;
                new AlertDialog.Builder(MainActivity.this,darkAppearance()?R.style.ReaderDialogDark:R.style.ReaderDialogLight)
                        .setTitle("导出阅读数据")
                        .setItems(new String[]{"保存到文件","分享文件"},(dialog,action)->{
                            if(action==0)chooseExport(target);
                            else shareExport(target);
                        })
                        .setNegativeButton("取消",null).show();
            });
            return true;
        }
    }
}
