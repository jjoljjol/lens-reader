package com.aiorsi.lensreader;

import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

/**
 * Lens Reader Android 진입 액티비티 (Capacitor).
 *
 * 1) OS 공유 시트(ACTION_SEND · text/plain)로 받은 텍스트/URL을 기존 웹 공유 시트 흐름
 *    (public/app.js handleShareQuery → public/share-core.js parseShareQuery)과 같은
 *    쿼리(?url=&text=&title=)로 웹뷰에 전달한다.
 *    - 대상은 APK에 번들된 앱 오리진(bridge.getAppUrl(), https://localhost)뿐이며 외부 URL은 로드하지 않는다.
 *    - BridgeActivity.onCreate → load() → onNewIntent(getIntent()) 로 콜드 스타트 인텐트도 같은 경로로 들어온다.
 * 2) Android 15/16 edge-to-edge 강제(targetSdk 36)에서 상태 표시줄·내비게이션 바·디스플레이 컷아웃·
 *    소프트 키보드(IME) 영역만큼 루트 콘텐츠에 패딩을 둬서 상단바·입력창이 시스템 바에 겹치지 않게 한다.
 */
public class MainActivity extends BridgeActivity {

    /* public/share-core.js 의 text 상한(20000자)·title 상한(200자)과 맞춘다 */
    private static final int MAX_SHARE_TEXT_CHARS = 20000;
    private static final int MAX_SHARE_TITLE_CHARS = 200;
    /* public/styles.css --bg / 테마 meta theme-color 와 같은 값 (라이트·다크) */
    private static final int BG_LIGHT = Color.parseColor("#f4f6fb");
    private static final int BG_DARK = Color.parseColor("#0b1220");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applySystemBarInsets();
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) return;
        setIntent(intent);
        if (!Intent.ACTION_SEND.equals(intent.getAction())) return;
        String type = intent.getType();
        if (type != null && !type.startsWith("text/")) return;
        CharSequence textExtra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        CharSequence titleExtra = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        String text = textExtra == null ? "" : textExtra.toString().trim();
        String title = titleExtra == null ? "" : titleExtra.toString().trim();
        if (text.isEmpty() && title.isEmpty()) return;
        openShareQuery(text, title);
    }

    private void openShareQuery(String text, String title) {
        Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) return;
        String baseUrl = bridge.getAppUrl();
        if (baseUrl == null || baseUrl.isEmpty()) return;
        if (!baseUrl.endsWith("/")) baseUrl = baseUrl + "/";
        Uri.Builder builder = Uri.parse(baseUrl).buildUpon().query(null).fragment(null);
        if (!text.isEmpty()) builder.appendQueryParameter("text", clip(text, MAX_SHARE_TEXT_CHARS));
        if (!title.isEmpty()) builder.appendQueryParameter("title", clip(title, MAX_SHARE_TITLE_CHARS));
        String shareUrl = builder.build().toString();
        WebView webView = bridge.getWebView();
        webView.post(() -> webView.loadUrl(shareUrl));
    }

    private void applySystemBarInsets() {
        View root = findViewById(android.R.id.content);
        if (root == null) return;
        root.setBackgroundColor(systemBarBackground());
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout()
                    | WindowInsetsCompat.Type.ime());
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(root);
    }

    private int systemBarBackground() {
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        return night ? BG_DARK : BG_LIGHT;
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        View root = findViewById(android.R.id.content);
        if (root == null) return;
        root.setBackgroundColor(systemBarBackground());
        ViewCompat.requestApplyInsets(root);
    }

    private static String clip(String value, int max) {
        return value.length() <= max ? value : value.substring(0, max);
    }
}
