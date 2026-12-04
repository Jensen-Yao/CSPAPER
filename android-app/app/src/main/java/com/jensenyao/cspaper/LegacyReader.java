package com.jensenyao.cspaper;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.ParcelFileDescriptor;
import android.text.Editable;
import android.text.SpannableStringBuilder;
import android.text.TextWatcher;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Offline fallback for Android hosts whose WebView cannot run the bundled JS reader. */
final class LegacyReader {
    interface Storage {
        File pack(boolean pending);
        boolean commit();
        void discard();
        boolean clear();
        void choose();
        boolean share(String name, String json);
        String read(String key);
        boolean write(String key, String json);
        String device();
        String theme();
        boolean appearance(String mode);
    }

    private static final long MAX_PACK = 96L * 1024 * 1024;
    private static final int MAX_MANIFEST = 8 * 1024 * 1024;
    private static final String LEGACY_STATE = "cspaper.mobile.v2";

    private static final class Paper {
        final JSONObject metadata;
        final String slug;
        final String key;
        final String title;
        final String path;

        Paper(JSONObject metadata, int format) throws JSONException {
            this.metadata = metadata;
            slug = metadata.getString("slug");
            key = format == 2 ? metadata.getString("id") : slug;
            title = metadata.getString("title");
            path = metadata.optString("pdf", "pdfs/" + slug + ".pdf");
            if (key.isEmpty() || slug.isEmpty() || title.trim().isEmpty() || (format == 2 && !key.matches("[0-9]+")))
                throw new JSONException("数据包缺少有效的文献标识");
        }
    }

    private static final class Archive {
        final int format;
        final String workspace;
        final List<Paper> papers;
        final JSONArray highlights;

        Archive(int format,String workspace,List<Paper> papers,JSONArray highlights) {
            this.format = format;
            this.workspace = workspace;
            this.papers = papers;
            this.highlights = highlights;
        }

        String stateKey() { return format == 2 ? "cspaper.mobile.library." + workspace : LEGACY_STATE; }
    }

    private final Activity activity;
    private final MobileTypefaces fonts;
    private final Storage storage;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final LinearLayout root;
    private int foreground,muted,canvas,surface,pressed,outline,accent,onAccent;
    private Archive archive;
    private JSONObject state = new JSONObject();
    private Paper active;
    private int page = 1;
    private int pages;
    private long readerGeneration;
    private long frameGeneration;
    private boolean loadingPack;
    private boolean closing;
    private ScrollView bookScroll;
    private HorizontalScrollView pageScroll;
    private ImageView image;
    private TextView pageLabel;
    private Button previous;
    private Button next;
    private Bitmap currentBitmap;
    private float zoom=1f;

    // Owned exclusively by the executor.
    private File pdfFile;
    private PdfRenderer renderer;

    LegacyReader(Activity activity, Storage storage) {
        this.activity = activity;
        this.storage = storage;
        fonts = new MobileTypefaces(activity.getAssets());
        root = vertical();
        resolvePalette();
    }

    View view() { return root; }

    private void resolvePalette() {
        String mode=storage.theme();
        boolean dark="dark".equals(mode)||"system".equals(mode)&&
                (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                    == Configuration.UI_MODE_NIGHT_YES;
        canvas=dark?0xff101a29:0xfff2f6fc;
        surface=dark?0xff152235:0xffffffff;
        pressed=dark?0xff1d2d44:0xffe8eff9;
        outline=dark?0xff2f4260:0xffd5e2f3;
        foreground=dark?0xffe8f0ff:0xff13233b;
        muted=dark?0xffa8b8d1:0xff54647b;
        accent=dark?0xff77acff:0xff1461d4;
        onAccent=dark?0xff0b1a2f:0xffffffff;
        root.setBackgroundColor(canvas);
    }

    void applySystemTheme() {
        resolvePalette();
        if (active == null) showLibrary();
        else {
            showReader();
            if (currentBitmap != null) {
                image.setImageBitmap(currentBitmap);
                applyZoom();
                image.setContentDescription("PDF 第 " + page + " 页");
                pageLabel.setText(page + " / " + pages);
                previous.setEnabled(page > 1);
                next.setEnabled(page < pages);
            }
        }
    }

    void start() {
        showLibrary();
        if (storage.pack(true).isFile()) openPending();
        else if (storage.pack(false).isFile()) readArchive(false);
    }

    void openPending() {
        if (!closing && !loadingPack && storage.pack(true).isFile()) readArchive(true);
    }

    private void readArchive(boolean pending) {
        loadingPack = true;
        if (archive == null) showLibrary();
        worker.execute(() -> {
            Archive loaded = null;
            String reason = null;
            try {
                loaded = verifyArchive(storage.pack(pending));
                if (pending && !storage.commit()) throw new IOException("保存数据包失败");
            } catch (Exception error) {
                loaded = null;
                reason = error.getMessage();
                if (pending) storage.discard();
            }
            Archive result = loaded;
            String problem = reason;
            activity.runOnUiThread(() -> {
                if (closing) return;
                loadingPack = false;
                if (result == null) {
                    if (archive == null && pending && storage.pack(false).isFile()) { readArchive(false); return; }
                    message("读取数据包失败：" + (problem == null ? "文件无效" : problem));
                    if (active == null) showLibrary();
                    return;
                }
                closeDocument();
                archive = result;
                try { state = new JSONObject(storage.read(archive.stateKey())); }
                catch (JSONException error) { state = new JSONObject(); }
                showLibrary();
                if (pending) message("已载入 " + archive.papers.size() + " 篇文献");
            });
        });
    }

    private static Archive verifyArchive(File file) throws IOException, JSONException {
        if (file.length() <= 0 || file.length() > MAX_PACK) throw new IOException("数据包为空或超过 96 MB");
        try (ZipFile zip = new ZipFile(file)) {
            if (zip.size() > 4000) throw new IOException("数据包内文件过多");
            Set<String> names = new HashSet<>();
            Set<String> validPdfs = new HashSet<>();
            byte[] buffer = new byte[65536];
            long total = 0;
            String manifest = null;
            Enumeration<? extends ZipEntry> entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (!names.add(entry.getName()) || entry.getMethod() != ZipEntry.STORED || entry.getSize() < 0)
                    throw new IOException("数据包目录损坏");
                if (entry.getSize() > MAX_PACK - total) throw new IOException("数据包目录超出上限");
                total += entry.getSize();
                boolean isManifest = entry.getName().equals("library.json");
                if (isManifest && entry.getSize() > MAX_MANIFEST) throw new IOException("文献清单超过 8 MB");
                ByteArrayOutputStream json = isManifest ? new ByteArrayOutputStream() : null;
                CRC32 crc = new CRC32();
                boolean beginsPdf = false;
                long length = 0;
                try (InputStream input = zip.getInputStream(entry)) {
                    for (int n; (n = input.read(buffer)) != -1;) {
                        if (n == 0) continue;
                        if (length == 0 && n >= 5) {
                            String beginning = new String(buffer,0,Math.min(n,1024),StandardCharsets.US_ASCII);
                            beginsPdf = beginning.contains("%PDF-");
                        }
                        length += n;
                        if (length > entry.getSize()) throw new IOException("数据包条目超出长度");
                        crc.update(buffer,0,n);
                        if (isManifest) json.write(buffer,0,n);
                    }
                }
                if (crc.getValue() != entry.getCrc() || length != entry.getSize()) throw new IOException("数据包校验失败");
                if (isManifest) manifest = new String(json.toByteArray(),StandardCharsets.UTF_8);
                if (beginsPdf) validPdfs.add(entry.getName());
            }
            if (manifest == null) throw new IOException("数据包缺少文献清单");
            JSONObject data = new JSONObject(manifest);
            int format = data.getInt("format");
            String workspace = data.optString("workspaceId");
            if (!"CSPAPER".equals(data.optString("app")) || (format != 1 && format != 2)
                    || (format == 2 && !workspace.matches("ws_[a-zA-Z0-9-]{1,96}")))
                throw new IOException("数据包格式无效");
            JSONArray items = data.getJSONArray("papers");
            if (items.length() == 0) throw new IOException("数据包没有文献");
            Set<String> keys = new HashSet<>();
            List<Paper> papers = new ArrayList<>();
            for (int i = 0; i < items.length(); i++) {
                Paper paper = new Paper(items.getJSONObject(i),format);
                if (!validPdfs.contains(paper.path) || !keys.add(paper.key))
                    throw new IOException("附件缺失或文献标识重复：" + paper.title);
                papers.add(paper);
            }
            JSONArray highlights = data.optJSONArray("highlights");
            return new Archive(format,workspace,papers,highlights == null ? new JSONArray() : highlights);
        }
    }

    private void showLibrary() {
        root.removeAllViews();
        LinearLayout toolbar = row();
        TextView brand=title("CSPAPER");
        brand.setTextColor(accent);
        toolbar.addView(brand,fill());
        if (archive != null) {
            toolbar.addView(button("导出",this::shareNotes));
        }
        toolbar.addView(button("设置",this::showSettings));
        toolbar.addView(button("打开包",storage::choose,true));
        root.addView(toolbar);
        if (archive == null) {
            LinearLayout welcome = vertical();
            welcome.setPadding(dp(16),dp(30),dp(16),0);
            welcome.addView(title(loadingPack ? "正在读取文献库…" : "把文献库装进手机"));
            welcome.addView(label("在电脑版 CSPAPER 导出 .cspack 文件，再导入到此设备。",14));
            if (!loadingPack) welcome.addView(button("选择 .cspack 文件",storage::choose,true));
            root.addView(welcome);
            return;
        }
        ScrollView scroll = new ScrollView(activity);
        LinearLayout list = vertical();
        list.setPadding(dp(10),0,dp(10),dp(10));
        scroll.addView(list);
        Paper last = null;
        for (Paper item : archive.papers) if (item.key.equals(state.optString("lastSlug"))) last = item;
        if (last != null) {
            Paper continuing = last;
            Button resume = button("继续阅读", () -> openPaper(continuing));
            resume.setText(new SpannableStringBuilder("继续阅读 · ").append(fonts.title(last.title)).append(" · 第 " + position(last) + " 页"));
            list.addView(resume);
        }
        EditText search = new EditText(activity);
        search.setTypeface(fonts.ui);
        search.setSingleLine(true);
        search.setTextColor(foreground);
        search.setHintTextColor(muted);
        search.setBackground(shape(surface,outline));
        search.setPadding(dp(12),0,dp(12),0);
        search.setMinHeight(dp(48));
        search.setHint("搜索标题或作者");
        search.setContentDescription("搜索文献");
        LinearLayout.LayoutParams searchLayout=new LinearLayout.LayoutParams(-1,-2);
        searchLayout.setMargins(dp(10),dp(4),dp(10),dp(8));
        root.addView(search,searchLayout);
        LinearLayout results = vertical();
        list.addView(results);
        fillList(results,"");
        search.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            @Override public void onTextChanged(CharSequence s,int start,int before,int count) { fillList(results,s.toString()); }
            @Override public void afterTextChanged(Editable editable) {}
        });
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
    }

    private void fillList(LinearLayout list,String query) {
        list.removeAllViews();
        String needle = query.trim().toLowerCase(Locale.ROOT);
        for (Paper paper : archive.papers) {
            String authors = paper.metadata.optString("authors");
            if (!(paper.title + " " + authors).toLowerCase(Locale.ROOT).contains(needle)) continue;
            SpannableStringBuilder annotation = new SpannableStringBuilder(fonts.title(paper.title));
            if (!authors.isEmpty()) annotation.append("\n").append(authors);
            int saved = group("progress").optInt(paper.key,0);
            if (saved > 0) annotation.append("\n第 " + saved + " 页");
            Button item = button("",()->openPaper(paper));
            item.setText(annotation);
            item.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
            item.setMaxLines(3);
            item.setEllipsize(TextUtils.TruncateAt.END);
            LinearLayout.LayoutParams itemLayout=new LinearLayout.LayoutParams(-1,-2);
            itemLayout.setMargins(0,0,0,dp(6));
            item.setLayoutParams(itemLayout);
            list.addView(item);
        }
        if (list.getChildCount() == 0) list.addView(label("没有匹配的文献",14));
    }

    private void openPaper(Paper paper) {
        if (loadingPack || archive == null) return;
        closeDocument();
        active = paper;
        long generation = ++readerGeneration;
        File source = storage.pack(false);
        int position = position(paper);
        page = Math.max(1,position);
        pages = 0;
        zoom = 1f;
        showReader();
        worker.execute(() -> {
            try (ZipFile zip = new ZipFile(source)) {
                ZipEntry entry = zip.getEntry(paper.path);
                if (entry == null) throw new IOException("数据包里的 PDF 已不可用");
                pdfFile = File.createTempFile("offline-paper-", ".pdf", activity.getCacheDir());
                try (InputStream input = zip.getInputStream(entry); FileOutputStream out = new FileOutputStream(pdfFile)) {
                    byte[] chunk = new byte[65536];
                    for (int count; (count = input.read(chunk)) != -1;) if (count > 0) out.write(chunk,0,count);
                }
                ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(pdfFile,ParcelFileDescriptor.MODE_READ_ONLY);
                try { renderer = new PdfRenderer(descriptor); }
                catch (Exception exception) { descriptor.close(); throw exception; }
                int total = renderer.getPageCount();
                if (total < 1) throw new IOException("PDF 没有可阅读的页面");
                activity.runOnUiThread(() -> {
                    if (closing || generation != readerGeneration) return;
                    pages = total;
                    drawPage(page);
                });
            } catch (Exception failure) {
                cleanRenderer();
                String problem = failure.getMessage();
                activity.runOnUiThread(() -> {
                    if (!closing && generation == readerGeneration)
                        pageLabel.setText("无法打开 PDF：" + (problem == null ? "请检查附件" : problem));
                });
            }
        });
    }

    private void showReader() {
        root.removeAllViews();
        LinearLayout bar = row();
        bar.addView(button("返回",this::back));
        bar.addView(title(active.title),fill());
        bar.addView(button("笔记",this::editNote));
        root.addView(bar);
        bookScroll = new ScrollView(activity);
        pageScroll = new HorizontalScrollView(activity);
        pageScroll.setFillViewport(true);
        image = new ImageView(activity);
        image.setAdjustViewBounds(true);
        image.setContentDescription("PDF 页面");
        pageScroll.addView(image,new HorizontalScrollView.LayoutParams(-1,-2));
        bookScroll.addView(pageScroll,new ScrollView.LayoutParams(-1,-2));
        root.addView(bookScroll,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout controls = row();
        previous = button("上一页",()->drawPage(page-1));
        next = button("下一页",()->drawPage(page+1));
        pageLabel = button("正在打开 PDF…",this::pageOptions);
        pageLabel.setGravity(Gravity.CENTER);
        controls.addView(previous);
        controls.addView(pageLabel,fill());
        controls.addView(next);
        previous.setEnabled(false);
        next.setEnabled(false);
        root.addView(controls);
    }

    private void drawPage(int index) {
        if (pages < 1 || active == null) return;
        int target = Math.max(1,Math.min(pages,index));
        int width = root.getWidth() > 0 ? root.getWidth() : activity.getResources().getDisplayMetrics().widthPixels;
        int maxWidth = Math.max(200,Math.min(1800,width * 2));
        long generation = readerGeneration;
        long frame = ++frameGeneration;
        worker.execute(() -> {
            if (renderer == null) return;
            try (PdfRenderer.Page drawing = renderer.openPage(target-1)) {
                float scale = Math.min(maxWidth / (float) drawing.getWidth(),2300f / drawing.getHeight());
                Bitmap bitmap = Bitmap.createBitmap(Math.max(1,Math.round(drawing.getWidth()*scale)),
                        Math.max(1,Math.round(drawing.getHeight()*scale)), Bitmap.Config.ARGB_8888);
                bitmap.eraseColor(Color.WHITE);
                try { drawing.render(bitmap,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY); }
                catch (RuntimeException error) { bitmap.recycle(); throw error; }
                activity.runOnUiThread(() -> {
                    if (closing || generation != readerGeneration || frame != frameGeneration) { bitmap.recycle(); return; }
                    ImageView shown = image;
                    Bitmap old = currentBitmap;
                    currentBitmap = bitmap;
                    shown.setImageBitmap(bitmap);
                    shown.setContentDescription("PDF 第 " + target + " 页");
                    if (old != null) old.recycle();
                    page = target;
                    applyZoom();
                    bookScroll.scrollTo(0,0);
                    pageScroll.scrollTo(0,0);
                    pageLabel.setText(page + " / " + pages);
                    previous.setEnabled(page > 1);
                    next.setEnabled(page < pages);
                    try {
                        group("progress").put(active.key,page);
                        state.put("lastSlug",active.key);
                        state.put("lastAt",System.currentTimeMillis());
                        if (!saveState()) message("阅读位置无法保存");
                    } catch (JSONException error) { message("阅读位置无法保存"); }
                });
            } catch (Exception failure) {
                activity.runOnUiThread(() -> {
                    if (!closing && generation == readerGeneration && frame == frameGeneration)
                        pageLabel.setText("第 " + target + " 页显示失败");
                });
            }
        });
    }

    private void pageOptions() {
        if(pages < 1 || currentBitmap == null)return;
        dialogBuilder().setTitle("PDF 显示").setItems(new String[]{"适合宽度","放大","缩小"},(dialog,index)->{
            zoom=index==0?1f:index==1?Math.min(2.4f,zoom+.25f):Math.max(.75f,zoom-.25f);
            applyZoom();
        }).setNegativeButton("关闭",null).show();
    }

    private void applyZoom() {
        if(image==null)return;
        int width=root.getWidth()>0?root.getWidth():activity.getResources().getDisplayMetrics().widthPixels;
        ViewGroup.LayoutParams size=image.getLayoutParams();
        // In fit mode match the viewport; zoomed pages keep their real scrollable width.
        size.width=zoom==1f?-1:Math.round(width*zoom);
        image.setLayoutParams(size);
    }

    private int position(Paper paper) {
        return Math.max(1,group("progress").optInt(paper.key,paper.metadata.optInt("last_page",1)));
    }

    private List<JSONObject> excerpts(Paper paper) {
        Map<String,JSONObject> matches = new LinkedHashMap<>();
        collectExcerpts(matches,archive.highlights,paper,true);
        collectExcerpts(matches,state.optJSONArray("highlights"),paper,false);
        JSONArray removed = state.optJSONArray("removedHighlights");
        if (removed != null) for (int index = 0; index < removed.length(); index++) {
            JSONObject item = removed.optJSONObject(index);
            if (item != null && paper.key.equals(item.optString("key"))) matches.remove(item.optString("id"));
        }
        return new ArrayList<>(matches.values());
    }

    private void collectExcerpts(Map<String,JSONObject> matches,JSONArray items,Paper paper,boolean fromPack) {
        if (items == null) return;
        for (int index = 0; index < items.length(); index++) {
            JSONObject item = items.optJSONObject(index);
            if (item == null || item.optString("text").trim().isEmpty() || item.optInt("page") < 1) continue;
            String key = fromPack ? item.optString(archive.format == 2 ? "paperId" : "slug") : item.optString("key",item.optString("slug"));
            if (!paper.key.equals(key)) continue;
            String id = item.optString("id");
            matches.put(id.isEmpty() ? item.optInt("page") + ":" + item.optString("text") : id,item);
        }
    }

    private void showExcerpts(List<JSONObject> excerpts) {
        AlertDialog.Builder builder = dialogBuilder();
        ArrayAdapter<JSONObject> items = new ArrayAdapter<JSONObject>(builder.getContext(),android.R.layout.simple_list_item_1,excerpts) {
            @Override public View getView(int position,View recycled,ViewGroup parent) {
                TextView row = recycled instanceof TextView ? (TextView) recycled : label("",16);
                JSONObject item = excerpts.get(position);
                row.setText(new SpannableStringBuilder("第 " + item.optInt("page") + " 页\n").append(fonts.quote(item.optString("text"))));
                row.setPadding(dp(22),dp(12),dp(22),dp(12));
                return row;
            }
        };
        builder.setTitle("文献摘句").setAdapter(items, (dialog, index) -> drawPage(excerpts.get(index).optInt("page")))
                .setNegativeButton("关闭", null).show();
    }

    private void editNote() {
        Paper paper = active;
        if (paper == null) return;
        JSONObject notes = group("notes");
        JSONObject drafts = group("drafts");
        String base = paper.metadata.optString("note","");
        String saved = notes.optString(paper.key,base);
        AlertDialog.Builder builder=dialogBuilder();
        EditText input = new EditText(builder.getContext());
        input.setContentDescription("笔记内容");
        input.setGravity(Gravity.TOP | Gravity.START);
        input.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        input.setTypeface(fonts.ui);
        input.setMinLines(6);
        input.setMaxLines(12);
        input.setFilters(new android.text.InputFilter[]{ new android.text.InputFilter.LengthFilter(200000) });
        input.setText(drafts.optString(paper.key,saved));
        List<JSONObject> excerpts = excerpts(paper);
        if (!excerpts.isEmpty()) builder.setNeutralButton("摘句", (dialog, button) -> showExcerpts(excerpts));
        AlertDialog dialog = builder.setTitle("本篇笔记")
                .setView(input).setNegativeButton("关闭",null).setPositiveButton("保存",null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> {
            try {
                String content = input.getText().toString().trim();
                notes.put(paper.key,content);
                drafts.remove(paper.key);
                if (saveState()) {
                    dialog.setOnDismissListener(null);
                    dialog.dismiss();
                    message("笔记已保存");
                } else message("笔记无法保存，请检查设备存储");
            } catch (JSONException error) { message("笔记无法保存"); }
        }));
        dialog.setOnDismissListener(ignored -> {
            try {
                String value = input.getText().toString();
                if (value.equals(saved)) drafts.remove(paper.key);
                else drafts.put(paper.key,value);
                if (!saveState()) message("草稿无法保存");
            } catch (JSONException error) { message("草稿无法保存"); }
        });
        dialog.show();
    }

    private void clearPack() {
        dialogBuilder().setTitle("清除本地数据包")
                .setMessage("阅读记录会保留，可重新导入同一工作区的数据包后取回。")
                .setNegativeButton("取消",null)
                .setPositiveButton("清除",(dialog,button)->{
                    if (loadingPack || !storage.clear()) { message("无法清除数据包"); return; }
                    archive = null;
                    state = new JSONObject();
                    showLibrary();
                }).show();
    }

    private void showSettings() {
        String[] options=archive==null?new String[]{"外观"}:new String[]{"外观","清除本地数据包"};
        dialogBuilder().setTitle("设置").setItems(options,(dialog,which)->{
            if (which==1) { clearPack(); return; }
            String[] modes={"light","dark","system"};
            String[] labels={"蓝白","深色","跟随系统"};
            int selected="dark".equals(storage.theme())?1:"system".equals(storage.theme())?2:0;
            dialogBuilder().setTitle("外观").setSingleChoiceItems(labels,selected,(themeDialog,index)->{
                if(!storage.appearance(modes[index])){message("无法保存外观"); return;}
                themeDialog.dismiss();
                applySystemTheme();
            }).setNegativeButton("关闭",null).show();
        }).setNegativeButton("关闭",null).show();
    }

    private AlertDialog.Builder dialogBuilder() {
        return new AlertDialog.Builder(activity,canvas==0xff101a29?R.style.ReaderDialogDark:R.style.ReaderDialogLight);
    }

    private void shareNotes() {
        Archive current = archive;
        if (current == null) return;
        try {
            JSONObject envelope = new JSONObject();
            long sequence = state.optLong("sequence") + 1;
            state.put("sequence",sequence);
            if (!saveState()) throw new IOException("无法保存导出批次");
            envelope.put("app","CSPAPER-Mobile");
            envelope.put("format",current.format);
            envelope.put("deviceId",storage.device());
            envelope.put("sequence",sequence);
            if (current.format == 2) envelope.put("workspaceId",current.workspace);
            envelope.put("notes",exportField("notes","text","note",""));
            envelope.put("progress",exportField("progress","page","last_page",0));
            envelope.put("statuses",exportField("statuses","status","status","unread"));
            envelope.put("summaries",exportField("summaries","summary","summary",""));
            envelope.put("readSeconds",exportField("readSeconds","seconds",null,null));
            envelope.put("highlights",exportHighlights("highlights"));
            if (current.format==2) envelope.put("removedHighlights",exportHighlights("removedHighlights"));
            String stamp = new SimpleDateFormat("yyyy-MM-dd",Locale.ROOT).format(new Date());
            if (!storage.share("CSPAPER-阅读数据-" + stamp + ".csnotes.json",envelope.toString()))
                throw new IOException("无法生成分享文件");
        } catch (Exception failure) { message("导出失败：" + failure.getMessage()); }
    }

    private JSONObject identity(Paper paper) throws JSONException {
        JSONObject ref = new JSONObject().put("slug",paper.slug);
        if (archive.format == 2) ref.put("paperId",paper.key);
        return ref;
    }

    private JSONArray exportField(String group,String field,String base,Object fallback) throws JSONException {
        JSONArray values = new JSONArray();
        JSONObject entries = group(group);
        for (Paper paper : archive.papers) {
            if (!entries.has(paper.key)) continue;
            JSONObject value = identity(paper).put(field,entries.get(paper.key));
            if (base != null) {
                Object old = paper.metadata.opt(base);
                value.put("base",old == null || old == JSONObject.NULL ? fallback : old);
            }
            values.put(value);
        }
        return values;
    }

    private JSONArray exportHighlights(String name) throws JSONException {
        JSONArray values = new JSONArray();
        JSONArray entries = state.optJSONArray(name);
        if (entries == null) return values;
        for (int i = 0; i < entries.length(); i++) {
            JSONObject item = entries.optJSONObject(i);
            if (item == null) continue;
            String key = item.optString("key",item.optString("slug"));
            for (Paper paper : archive.papers) {
                if (!key.equals(paper.key)) continue;
                JSONObject copy = new JSONObject(item.toString());
                copy.put("slug",paper.slug);
                if (archive.format == 2) copy.put("paperId",paper.key);
                values.put(copy);
                break;
            }
        }
        return values;
    }

    private JSONObject group(String name) {
        JSONObject values = state.optJSONObject(name);
        if (values != null) return values;
        values = new JSONObject();
        try { state.put(name,values); } catch (JSONException ignored) {}
        return values;
    }

    private boolean saveState() { return archive != null && storage.write(archive.stateKey(),state.toString()); }

    boolean back() {
        if (active == null) return false;
        closeDocument();
        showLibrary();
        return true;
    }

    private void closeDocument() {
        ++readerGeneration;
        ++frameGeneration;
        active = null;
        if (image != null) image.setImageDrawable(null);
        image = null;
        if (currentBitmap != null) currentBitmap.recycle();
        currentBitmap = null;
        worker.execute(this::cleanRenderer);
    }

    private void cleanRenderer() {
        if (renderer != null) renderer.close();
        renderer = null;
        if (pdfFile != null) pdfFile.delete();
        pdfFile = null;
    }

    void shutdown() {
        closing = true;
        closeDocument();
        worker.shutdown();
    }

    private int dp(int pixels) { return Math.round(activity.getResources().getDisplayMetrics().density * pixels); }

    private LinearLayout vertical() {
        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    private LinearLayout row() {
        LinearLayout layout = new LinearLayout(activity);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        layout.setPadding(dp(6),dp(4),dp(6),dp(4));
        layout.setBackgroundColor(surface);
        return layout;
    }

    private LinearLayout.LayoutParams fill() { return new LinearLayout.LayoutParams(0,-2,1); }

    private TextView label(String text,int size) {
        TextView label = new TextView(activity);
        label.setText(text);
        label.setTypeface(fonts.ui);
        label.setTextSize(size);
        label.setTextColor(foreground);
        label.setPadding(dp(8),dp(6),dp(8),dp(6));
        return label;
    }

    private TextView title(String text) {
        TextView label = label(text,18);
        label.setText(fonts.title(text));
        label.setMaxLines(2);
        label.setEllipsize(TextUtils.TruncateAt.END);
        return label;
    }

    private Button button(String text,Runnable action) {
        return button(text,action,false);
    }

    private GradientDrawable shape(int fill,int stroke) {
        GradientDrawable shape=new GradientDrawable();
        shape.setColor(fill);
        shape.setStroke(dp(1),stroke);
        shape.setCornerRadius(dp(10));
        return shape;
    }

    private Button button(String text,Runnable action,boolean primary) {
        Button button = new Button(activity);
        button.setText(text);
        button.setTypeface(primary ? fonts.uiStrong : fonts.ui);
        button.setTextColor(new android.content.res.ColorStateList(
                new int[][] {new int[] {-android.R.attr.state_enabled},new int[0]},
                new int[] {muted,primary?onAccent:foreground}));
        button.setAllCaps(false);
        button.setMinWidth(dp(44));
        button.setPadding(dp(10),dp(6),dp(10),dp(6));
        button.setMinHeight(dp(48));
        int activeAccent=accent==0xff77acff?0xffa0c6ff:0xff104da9;
        StateListDrawable background=new StateListDrawable();
        background.addState(new int[] {-android.R.attr.state_enabled},shape(canvas,outline));
        background.addState(new int[] {android.R.attr.state_pressed},shape(primary?activeAccent:pressed,accent));
        background.addState(new int[] {android.R.attr.state_focused},shape(primary?activeAccent:pressed,accent));
        background.addState(new int[0],shape(primary?accent:surface,primary?accent:outline));
        button.setBackground(background);
        button.setBackgroundTintList(null);
        button.setStateListAnimator(null);
        LinearLayout.LayoutParams padding=new LinearLayout.LayoutParams(-2,-2);
        padding.setMargins(dp(2),dp(2),dp(2),dp(2));
        button.setLayoutParams(padding);
        button.setOnClickListener(view->action.run());
        return button;
    }

    private void message(String title) {
        if (!closing) Toast.makeText(activity,title,Toast.LENGTH_LONG).show();
    }
}
