package com.jensenyao.cspaper;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;

/**
 * CSPAPER Android：加载内置移动端 Web 应用。
 * 相比旧版新增：.cspack 文件关联（ACTION_VIEW）、数据包原生持久化（重启自动恢复）、
 * 阅读数据一键导出并分享、JS 桥（toast / 分块读取 / 清除）、沉浸式状态栏。
 */
public class MainActivity extends Activity {

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private static final int FILE_CHOOSER = 100;
    private static final String PACK_FILE = "library.cspack";
    private static final String EXPORT_DIR = "exports";

    @Override
    @SuppressWarnings("SetJavaScriptEnabled")
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 沉浸式状态栏：与页面主题色一致
        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#5b4a3a"));
        if (Build.VERSION.SDK_INT >= 28) {
            window.getAttributes().layoutInDisplayCutoutMode =
                android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setBackgroundColor(Color.parseColor("#faf9f7"));

        web.addJavascriptInterface(new AndroidBridge(), "CSPaperAndroid");
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    Intent intent = params != null ? params.createIntent() : new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(Intent.createChooser(intent, "选择 .cspack 数据包"), FILE_CHOOSER);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        setContentView(web);
        // 首次启动或从文件管理器打开时：把外部 .cspack 复制到应用私有目录
        handleIntent(getIntent());
        web.loadUrl("file:///android_asset/www/index.html");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
        // 已打开时收到新数据包：重新加载首页（JS 会自动从私有目录恢复）
        if (web != null && intent.getData() != null) {
            web.loadUrl("file:///android_asset/www/index.html");
        }
    }

    /** 从 ACTION_VIEW / ACTION_SEND 的 Uri 复制数据包到私有目录，供 JS 下次启动读取。 */
    private void handleIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        try {
            Uri uri = intent.getData();
            File target = new File(getFilesDir(), PACK_FILE);
            try (InputStream in = getContentResolver().openInputStream(uri);
                 OutputStream out = new FileOutputStream(target)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            Toast.makeText(this, "数据包已导入，正在打开…", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Toast.makeText(this, "导入失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            // 选择器选中的数据包也持久化到私有目录，重启后自动恢复
            if (results != null && results.length > 0 && results[0] != null) {
                try (InputStream in = getContentResolver().openInputStream(results[0])) {
                    File target = new File(getFilesDir(), PACK_FILE);
                    try (OutputStream out = new FileOutputStream(target)) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    }
                } catch (Exception ignored) {
                    // JS 仍可通过 file input 直接读取本次会话
                }
            }
            if (fileCallback != null) fileCallback.onReceiveValue(results);
            fileCallback = null;
        } else {
            super.onActivityResult(requestCode, resultCode, data);
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (web.canGoBack()) { web.goBack(); return true; }
            // 阅读器内部的返回由 Web 层处理；这里避免误退
            if (web.getUrl() != null && web.getUrl().contains("#reader")) return false;
        }
        return super.onKeyDown(keyCode, event);
    }

    /** JS ↔ 原生桥：数据包持久化、分块读取、导出与轻量 UI 反馈。 */
    private class AndroidBridge {

        @JavascriptInterface
        public boolean hasPack() {
            File f = new File(getFilesDir(), PACK_FILE);
            return f.exists() && f.length() > 0;
        }

        @JavascriptInterface
        public long packSize() {
            File f = new File(getFilesDir(), PACK_FILE);
            return f.exists() ? f.length() : 0;
        }

        /** 分块读取（每块 ≤ 2MB），返回 base64；offset/length 由 JS 计算。 */
        @JavascriptInterface
        public String readChunk(long offset, int length) {
            try {
                File f = new File(getFilesDir(), PACK_FILE);
                byte[] buf = new byte[length];
                try (InputStream in = getContentResolver() != null
                        ? Files.newInputStream(f.toPath()) : Files.newInputStream(f.toPath())) {
                    long skipped = 0;
                    while (skipped < offset) {
                        long s = in.skip(offset - skipped);
                        if (s <= 0) break;
                        skipped += s;
                    }
                    int read = 0;
                    while (read < length) {
                        int n = in.read(buf, read, length - read);
                        if (n < 0) break;
                        read += n;
                    }
                    if (read < length) {
                        byte[] exact = new byte[read];
                        System.arraycopy(buf, 0, exact, 0, read);
                        return Base64.encodeToString(exact, Base64.NO_WRAP);
                    }
                }
                return Base64.encodeToString(buf, Base64.NO_WRAP);
            } catch (Exception e) {
                return "";
            }
        }

        /** JS 传入完整数据包 base64（浏览器路径或小包），写入私有目录。 */
        @JavascriptInterface
        public void savePack(String base64) {
            try {
                byte[] data = Base64.decode(base64, Base64.NO_WRAP);
                File f = new File(getFilesDir(), PACK_FILE);
                try (OutputStream out = new FileOutputStream(f)) { out.write(data); }
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void clearPack() {
            File f = new File(getFilesDir(), PACK_FILE);
            if (f.exists()) //noinspection ResultOfMethodCallIgnored
                f.delete();
        }

        /** 导出阅读数据 JSON：写入应用导出目录并发起分享。 */
        @JavascriptInterface
        public void saveExport(String name, String json) {
            try {
                File dir = new File(getFilesDir(), EXPORT_DIR);
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                File out = new File(dir, name == null || name.isEmpty() ? "CSPAPER-阅读数据.json" : name);
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    fos.write(json.getBytes("UTF-8"));
                }
                runOnUiThread(() -> {
                    try {
                        Uri uri = androidx.core.content.FileProvider.getUriForFile(
                                MainActivity.this, getPackageName() + ".fileprovider", out);
                        Intent share = new Intent(Intent.ACTION_SEND);
                        share.setType("application/json");
                        share.putExtra(Intent.EXTRA_STREAM, uri);
                        share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        startActivity(Intent.createChooser(share, "分享阅读数据"));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "已导出到：" + out.getAbsolutePath(), Toast.LENGTH_LONG).show();
                    }
                });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "导出失败：" + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }

        @JavascriptInterface
        public void toast(String message) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
        }
    }
}

