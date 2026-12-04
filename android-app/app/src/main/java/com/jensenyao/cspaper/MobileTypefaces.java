package com.jensenyao.cspaper;

import android.content.res.AssetManager;
import android.graphics.Typeface;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.TextPaint;
import android.text.style.MetricAffectingSpan;

/** Font roles shared with the mobile web. Static faces work with the Android 7 font API. */
final class MobileTypefaces {
    private static final String ASSETS = "www/typefaces/";
    final Typeface ui;
    final Typeface uiStrong;
    private final Typeface song;
    private final Typeface kai;
    private final Typeface times;
    private final Typeface timesStrong;

    MobileTypefaces(AssetManager assets) {
        ui = load(assets, "mobile-sans.otf", Typeface.SANS_SERIF);
        uiStrong = load(assets, "mobile-sans-strong.otf", Typeface.DEFAULT_BOLD);
        song = load(assets, "mobile-song.otf", Typeface.SERIF);
        kai = load(assets, "mobile-kai.ttf", song);
        times = load(assets, "mobile-times.ttf", Typeface.SERIF);
        timesStrong = load(assets, "mobile-times-strong.ttf", Typeface.create(Typeface.SERIF, Typeface.BOLD));
    }

    private static Typeface load(AssetManager assets, String file, Typeface fallback) {
        try { return Typeface.createFromAsset(assets, ASSETS + file); }
        catch (RuntimeException error) {
            android.util.Log.w("CSPaperTypefaces", "Font asset unavailable: " + file, error);
            return fallback;
        }
    }

    CharSequence title(String text) { return apply(text, song, timesStrong); }
    CharSequence quote(String text) { return apply(text, kai, times); }

    private static boolean western(int codePoint) {
        Character.UnicodeScript script = Character.UnicodeScript.of(codePoint);
        return codePoint < 128 || script == Character.UnicodeScript.LATIN
                || script == Character.UnicodeScript.GREEK || script == Character.UnicodeScript.CYRILLIC;
    }

    private static CharSequence apply(String text, Typeface han, Typeface western) {
        SpannableString result = new SpannableString(text);
        for (int start = 0; start < text.length();) {
            int codePoint = text.codePointAt(start);
            boolean latin = western(codePoint);
            int end = start + Character.charCount(codePoint);
            while (end < text.length() && western(text.codePointAt(end)) == latin) {
                end += Character.charCount(text.codePointAt(end));
            }
            result.setSpan(new FaceSpan(latin ? western : han), start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            start = end;
        }
        return result;
    }

    private static final class FaceSpan extends MetricAffectingSpan {
        private final Typeface face;

        FaceSpan(Typeface face) { this.face = face; }

        @Override public void updateDrawState(TextPaint paint) { paint.setTypeface(face); }
        @Override public void updateMeasureState(TextPaint paint) { paint.setTypeface(face); }
    }
}
