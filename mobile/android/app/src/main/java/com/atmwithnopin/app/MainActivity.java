package com.atmwithnopin.app;

import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // Android back, handled natively so no JavaScript plugin (@capacitor/app)
        // has to be exposed to remote pages: go back in the WebView, otherwise
        // leave the app like any other Android app (the bundled launcher uses
        // location.replace, so it is never in the history).
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }

    @Override
    public void onPause() {
        super.onPause();
        // WebView writes cookies to disk lazily. Flush when the app goes to the
        // background so a fresh sign-in (atm_session) survives the process being
        // killed.
        CookieManager.getInstance().flush();
    }
}
