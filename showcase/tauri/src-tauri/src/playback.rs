use objc2::rc::{Retained, Weak};
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_web_kit::{
    WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKUIDelegate, WKWebView,
    WKWebViewConfiguration, WKWindowFeatures,
};
use tauri::{Url, WebviewWindow};

type NavigationDelegate = ProtocolObject<dyn WKNavigationDelegate>;
type UiDelegate = ProtocolObject<dyn WKUIDelegate>;

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Weak<NavigationDelegate>]
    struct PlaybackNavigationDelegate;

    unsafe impl NSObjectProtocol for PlaybackNavigationDelegate {
        #[unsafe(method(respondsToSelector:))]
        fn responds_to_selector(&self, selector: Sel) -> bool {
            let responds: objc2::runtime::Bool =
                unsafe { msg_send![super(self), respondsToSelector: selector] };
            responds.as_bool()
                || self.ivars().load().is_some_and(|original| original.respondsToSelector(selector))
        }
    }

    impl PlaybackNavigationDelegate {
        // WebKit detects optional delegate callbacks through respondsToSelector. Forward unhandled
        // callbacks to Wry, including its response policy, load lifecycle, and process recovery.
        #[unsafe(method_id(forwardingTargetForSelector:))]
        fn forwarding_target_for_selector(&self, selector: Sel) -> Option<Retained<NavigationDelegate>> {
            self.ivars().load().filter(|original| original.respondsToSelector(selector))
        }
    }

    unsafe impl WKNavigationDelegate for PlaybackNavigationDelegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_policy(
            &self,
            webview: &WKWebView,
            action: &WKNavigationAction,
            handler: &block2::Block<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            let Some(original) = self.ivars().load() else {
                handler.call((WKNavigationActionPolicy::Cancel,));
                return;
            };
            if allows_action(webview, action) {
                handler.call((WKNavigationActionPolicy::Allow,));
            } else {
                unsafe { original.webView_decidePolicyForNavigationAction_decisionHandler(webview, action, handler) };
            }
        }
    }
);

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Weak<UiDelegate>]
    struct PlaybackUiDelegate;

    unsafe impl NSObjectProtocol for PlaybackUiDelegate {
        #[unsafe(method(respondsToSelector:))]
        fn responds_to_selector(&self, selector: Sel) -> bool {
            let responds: objc2::runtime::Bool =
                unsafe { msg_send![super(self), respondsToSelector: selector] };
            responds.as_bool()
                || self.ivars().load().is_some_and(|original| original.respondsToSelector(selector))
        }
    }

    impl PlaybackUiDelegate {
        #[unsafe(method_id(forwardingTargetForSelector:))]
        fn forwarding_target_for_selector(&self, selector: Sel) -> Option<Retained<UiDelegate>> {
            self.ivars().load().filter(|original| original.respondsToSelector(selector))
        }
    }

    unsafe impl WKUIDelegate for PlaybackUiDelegate {
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn create_webview(
            &self,
            webview: &WKWebView,
            configuration: &WKWebViewConfiguration,
            action: &WKNavigationAction,
            features: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            self.ivars().load().and_then(|original| {
                let source = unsafe { action.sourceFrame() };
                let source_is_main = source.as_ref().is_some_and(|frame| unsafe { frame.isMainFrame() });
                let top_url = unsafe { webview.URL().and_then(|url| url.absoluteString()) };
                let source_url = unsafe {
                    source.and_then(|frame| frame.request().URL()?.absoluteString())
                };
                let top = top_url.and_then(|url| Url::parse(&url.to_string()).ok());
                let source = source_url.and_then(|url| Url::parse(&url.to_string()).ok());
                // Wry's new-window handler sees the destination only and opens it in the
                // default browser. Cancel here while WebKit still exposes the source frame.
                if denies_popup(top.as_ref(), source_is_main, source.as_ref()) {
                    None
                } else {
                    unsafe {
                        original.webView_createWebViewWithConfiguration_forNavigationAction_windowFeatures(
                            webview, configuration, action, features,
                        )
                    }
                }
            })
        }
    }
);

pub(super) fn install(window: &WebviewWindow) {
    if let Err(error) = window.with_webview(|platform_webview| {
        // with_webview runs on the main thread. On macOS its inner handle is a WKWebView subclass.
        let Some(main_thread) = MainThreadMarker::new() else {
            return;
        };
        let webview = unsafe { &*platform_webview.inner().cast::<WKWebView>() };
        install_delegate(webview, main_thread);
        install_popup_delegate(webview, main_thread);
    }) {
        eprintln!("playback navigation policy could not be installed: {error}");
    }
}

fn install_delegate(webview: &WKWebView, main_thread: MainThreadMarker) {
    let Some(original) = (unsafe { webview.navigationDelegate() }) else {
        return;
    };
    // The pinned Wry delegate uses the callback without preferences. If its policy changes,
    // leave Wry in place rather than installing a proxy over a different policy entry point.
    if !original.respondsToSelector(sel!(webView:decidePolicyForNavigationAction:decisionHandler:))
        || original.respondsToSelector(
            sel!(webView:decidePolicyForNavigationAction:preferences:decisionHandler:),
        )
    {
        return;
    }
    let proxy = main_thread
        .alloc::<PlaybackNavigationDelegate>()
        .set_ivars(Weak::new(&original));
    let proxy: Retained<PlaybackNavigationDelegate> = unsafe { msg_send![super(proxy), init] };
    // WKWebView's delegate property is weak. Tie the proxy to this WebView, while Wry owns
    // the original delegate. The proxy holds only a zeroing weak reference back to Wry.
    static PLAYBACK_DELEGATE_KEY: u8 = 0;
    unsafe {
        objc2::ffi::objc_setAssociatedObject(
            (webview as *const WKWebView).cast_mut().cast::<AnyObject>(),
            (&PLAYBACK_DELEGATE_KEY as *const u8).cast(),
            Retained::as_ptr(&proxy).cast_mut().cast::<AnyObject>(),
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        webview.setNavigationDelegate(Some(ProtocolObject::from_ref(&*proxy)));
    }
}

fn install_popup_delegate(webview: &WKWebView, main_thread: MainThreadMarker) {
    let Some(original) = (unsafe { webview.UIDelegate() }) else {
        return;
    };
    if !original.respondsToSelector(
        sel!(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:),
    ) {
        return;
    }
    let proxy = main_thread
        .alloc::<PlaybackUiDelegate>()
        .set_ivars(Weak::new(&original));
    let proxy: Retained<PlaybackUiDelegate> = unsafe { msg_send![super(proxy), init] };
    // Keep the weak delegate property alive for this web view. Wry still owns its delegate
    // and continues to handle other UI callbacks such as media permissions and dialogs.
    static PLAYBACK_UI_DELEGATE_KEY: u8 = 0;
    unsafe {
        objc2::ffi::objc_setAssociatedObject(
            (webview as *const WKWebView).cast_mut().cast::<AnyObject>(),
            (&PLAYBACK_UI_DELEGATE_KEY as *const u8).cast(),
            Retained::as_ptr(&proxy).cast_mut().cast::<AnyObject>(),
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        webview.setUIDelegate(Some(ProtocolObject::from_ref(&*proxy)));
    }
}

fn denies_popup(top: Option<&Url>, source_is_main: bool, source: Option<&Url>) -> bool {
    !source_is_main
        && (top.and_then(playback_title).is_some() || source.is_some_and(is_player_origin))
}

fn allows_action(webview: &WKWebView, action: &WKNavigationAction) -> bool {
    unsafe {
        if action.shouldPerformDownload()
            || !action
                .targetFrame()
                .is_some_and(|frame| !frame.isMainFrame())
        {
            return false;
        }
        let top_url = webview.URL().and_then(|url| url.absoluteString());
        let embed_url = action.request().URL().and_then(|url| url.absoluteString());
        top_url
            .zip(embed_url)
            .is_some_and(|(top, embed)| allows_playback_urls(&top.to_string(), &embed.to_string()))
    }
}

fn allows_playback_urls(top: &str, embed: &str) -> bool {
    let (Ok(top), Ok(embed)) = (Url::parse(top), Url::parse(embed)) else {
        return false;
    };
    if allows_page_embed(&top, &embed) {
        return true;
    }
    let Some((media, top_id)) = playback_title(&top) else {
        return false;
    };
    if !is_player_origin(&embed) {
        return false;
    }

    // Compare positive numeric IDs, and accept episode changes only for the active TV title.
    let embed_segments: Vec<_> = embed.path().split('/').collect();
    match (media, embed_segments.as_slice()) {
        ("movie", ["", "embed", "movie", id]) => number(id) == Some(top_id),
        ("tv", ["", "embed", "tv", id, season, episode]) => {
            number(id) == Some(top_id)
                && number(season).is_some()
                && number(episode).is_some_and(|episode| episode > 0)
        }
        _ => false,
    }
}

/// Which sites may sit in a Hydra page is decided once, by the web app's `frame-src`, which WebKit enforces.
/// Entertainment stays closed here: the player's ad frames are not direct children, so `frame-src` does not reach them.
fn allows_page_embed(top: &Url, embed: &Url) -> bool {
    super::is_hydra(top)
        && top.username().is_empty()
        && top.password().is_none()
        && !super::is_hydra_player_url(top)
        && !top.path().split('/').any(|part| part.eq_ignore_ascii_case("entertainment"))
        && embed.scheme() == "https"
        && embed.port().is_none()
        && embed.username().is_empty()
        && embed.password().is_none()
        && !super::is_hydra_player_url(embed)
        && !is_player_origin(embed)
}

fn playback_title(top: &Url) -> Option<(&str, u64)> {
    if !super::is_hydra(top) || !top.username().is_empty() || top.password().is_some() {
        return None;
    }
    let segments: Vec<_> = top.path().split('/').collect();
    let ["", "entertainment", "play", media @ ("movie" | "tv"), id] = segments.as_slice() else {
        return None;
    };
    Some((*media, number(id).filter(|id| *id > 0)?))
}

fn is_player_origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("embed.vidrift.net")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn number(segment: &str) -> Option<u64> {
    if !segment.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    segment.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::super::HYDRA_ORIGIN;
    use super::*;

    #[test]
    fn denies_player_frame_popups_and_forwards_other_sources() {
        let play = Url::parse(&format!("{HYDRA_ORIGIN}/entertainment/play/movie/42")).unwrap();
        let details = Url::parse(&format!("{HYDRA_ORIGIN}/entertainment/movie/42")).unwrap();
        let chat = Url::parse(&format!("{HYDRA_ORIGIN}/")).unwrap();
        let player = Url::parse("https://embed.vidrift.net/embed/movie/42").unwrap();
        let nested = Url::parse("about:blank").unwrap();
        let plaid = Url::parse("https://cdn.plaid.com/link/").unwrap();
        let lookalike = Url::parse("https://embed.vidrift.net.example.test/").unwrap();

        assert!(denies_popup(Some(&play), false, Some(&player)));
        assert!(denies_popup(Some(&play), false, Some(&nested)));
        assert!(denies_popup(Some(&play), false, None));
        assert!(denies_popup(Some(&details), false, Some(&player)));
        assert!(denies_popup(None, false, Some(&player)));
        assert!(!denies_popup(Some(&play), true, Some(&play)));
        assert!(!denies_popup(Some(&chat), true, Some(&chat)));
        assert!(!denies_popup(Some(&chat), false, Some(&plaid)));
        assert!(!denies_popup(Some(&details), false, Some(&lookalike)));
    }

    #[test]
    fn pages_show_embeds_and_entertainment_does_not() {
        let note = format!("{HYDRA_ORIGIN}/notes/3f0c");
        for embed in [
            "https://www.instagram.com/p/DgFi_XrSsB6/embed",
            "https://www.instagram.com/reel/DhHT8qvBQMJ/embed",
            "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ",
            "https://www.tiktok.com/player/v1/6718335390845095173",
        ] {
            assert!(allows_playback_urls(&note, embed), "{embed}");
            assert!(allows_playback_urls(&format!("{HYDRA_ORIGIN}/"), embed), "{embed}");
            for top in [
                format!("{HYDRA_ORIGIN}/entertainment"),
                format!("{HYDRA_ORIGIN}/entertainment/play/movie/42"),
                "https://evil.test/notes/3f0c".into(),
                "tauri://localhost/launch/index.html".into(),
            ] {
                assert!(!allows_playback_urls(&top, embed), "{top} {embed}");
            }
        }
        for embed in [
            "http://www.instagram.com/p/DgFi_XrSsB6/embed",
            "https://www.instagram.com:8443/p/DgFi_XrSsB6/embed",
            "https://name@www.instagram.com/p/DgFi_XrSsB6/embed",
            "https://embed.vidrift.net/embed/movie/42",
            "hydra-desktop://open",
            "file:///etc/hosts",
        ] {
            assert!(!allows_playback_urls(&note, embed), "{embed}");
        }
    }

    #[test]
    fn permits_only_the_active_title_on_the_player_origin() {
        let movie = format!("{HYDRA_ORIGIN}/entertainment/play/movie/42");
        let tv = format!("{HYDRA_ORIGIN}/entertainment/play/tv/42?season=1&episode=1");
        assert!(allows_playback_urls(
            &movie,
            "https://embed.vidrift.net:443/embed/movie/42"
        ));
        assert!(allows_playback_urls(
            &tv,
            "https://embed.vidrift.net/embed/tv/42/2/3"
        ));
        assert!(allows_playback_urls(
            &tv,
            "https://embed.vidrift.net/embed/tv/42/0/1"
        ));
        for url in [
            "http://embed.vidrift.net/embed/movie/42",
            "https://embed.vidrift.net:8443/embed/movie/42",
            "https://player@embed.vidrift.net/embed/movie/42",
            "https://embed.vidrift.net.evil.test/embed/movie/42",
            "https://embed.vidrift.net/embed/tv/42/1/1",
            "https://embed.vidrift.net/embed/movie/41",
            "https://embed.vidrift.net/embed/movie/+42",
            "https://embed.vidrift.net/embed/movie/42/",
            "https://embed.vidrift.net/embed/movie/42/extra",
        ] {
            assert!(!allows_playback_urls(&movie, url), "{url}");
        }
        for url in [
            "https://embed.vidrift.net/embed/tv/41/1/1",
            "https://embed.vidrift.net/embed/tv/42/1/0",
            "https://embed.vidrift.net/embed/tv/42/1/-1",
            "https://embed.vidrift.net/embed/tv/42/1",
        ] {
            assert!(!allows_playback_urls(&tv, url), "{url}");
        }
        for top in [
            format!("{HYDRA_ORIGIN}/entertainment"),
            format!("{HYDRA_ORIGIN}/entertainment/play/movie/0"),
            format!("{HYDRA_ORIGIN}/entertainment/play/movie/42/extra"),
            "https://evil.test/entertainment/play/movie/42".into(),
        ] {
            assert!(
                !allows_playback_urls(&top, "https://embed.vidrift.net/embed/movie/42"),
                "{top}"
            );
        }
        assert!(matches!(
            super::super::route(&"https://embed.vidrift.net/embed/movie/42".parse().unwrap()),
            super::super::Nav::External(_)
        ));
    }
}
