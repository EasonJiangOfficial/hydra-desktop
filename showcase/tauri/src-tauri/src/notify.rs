//! Silent macOS banners. Notification Center supplies all of the chrome and Focus behavior.
use block2::{DynBlock, RcBlock};
use objc2::{
    class, define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, Bool, NSObjectProtocol, ProtocolObject},
    AnyThread, DefinedClass,
};
use objc2_foundation::{
    ns_string, NSBundle, NSDictionary, NSError, NSNotification, NSNotificationCenter, NSObject,
    NSString,
};
use objc2_user_notifications::{
    UNAlertStyle, UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent,
    UNNotification, UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions,
    UNNotificationRequest, UNNotificationResponse, UNNotificationSetting, UNNotificationSettings,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    ptr::NonNull,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Url};

use crate::hydra::{self, HYDRA_ORIGIN};

const MAX_BATCH: usize = 20;
const AUTH_WAIT: Duration = Duration::from_secs(60);
static PAIRING_GENERATION: AtomicU64 = AtomicU64::new(0);
static AUTH_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

thread_local! {
    // UNUserNotificationCenter holds its delegate weakly.
    static DELEGATE: RefCell<Option<Retained<NotificationDelegate>>> = const { RefCell::new(None) };
    static WAKE: RefCell<Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>> = const { RefCell::new(None) };
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "HydraNotificationDelegate"]
    #[ivars = AppHandle]
    struct NotificationDelegate;

    unsafe impl NSObjectProtocol for NotificationDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            // The explicit test must show even while the Hydra Settings window is frontmost.
            done.call((
                UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,
            ));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn respond(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            if response
                .actionIdentifier()
                .isEqualToString(unsafe { UNNotificationDefaultActionIdentifier })
            {
                let request = response.notification().request();
                let info = request.content().userInfo();
                let href = info
                    .objectForKey(ns_string!("hydraRoute"))
                    .and_then(|v| v.downcast::<NSString>().ok());
                let key = request.identifier().to_string();
                if let Some(url) =
                    click_target(&key, href.as_deref().map(ToString::to_string).as_deref())
                {
                    let app = self.ivars().clone();
                    let generation = PAIRING_GENERATION.load(Ordering::Relaxed);
                    let _ = self.ivars().run_on_main_thread(move || {
                        if PAIRING_GENERATION.load(Ordering::Relaxed) != generation {
                            return;
                        }
                        hydra::open_main(&app);
                        crate::activate_window(&app, hydra::MAIN_LABEL);
                        hydra::navigate(&app, url.as_str());
                    });
                }
            }
            done.call(());
        }
    }
);

pub fn install(app: &AppHandle) {
    // Calling currentNotificationCenter from an unbundled debug executable can fail in macOS.
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let delegate: Retained<NotificationDelegate> = unsafe {
        msg_send![
            super(NotificationDelegate::alloc().set_ivars(app.clone())),
            init
        ]
    };
    UNUserNotificationCenter::currentNotificationCenter()
        .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    DELEGATE.with_borrow_mut(|slot| *slot = Some(delegate));

    // A resumed OS should not wait for the Node timer's next tick. The separate Hydra wake
    // transition also requests a pull, and the sidecar serializes overlapping opportunities.
    let app = app.clone();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| {
        crate::to_sidecar(&app, &json!({ "type": "notification_system_wake" }));
    });
    unsafe {
        let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
        let center: Retained<NSNotificationCenter> = msg_send![workspace, notificationCenter];
        let observer = center.addObserverForName_object_queue_usingBlock(
            Some(ns_string!("NSWorkspaceDidWakeNotification")),
            None,
            None,
            &block,
        );
        WAKE.with_borrow_mut(|slot| *slot = Some(observer));
    }
}

pub fn clear() {
    PAIRING_GENERATION.fetch_add(1, Ordering::Relaxed);
    if DELEGATE.with_borrow(Option::is_some) {
        let center = UNUserNotificationCenter::currentNotificationCenter();
        center.removeAllPendingNotificationRequests();
        center.removeAllDeliveredNotifications();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BannerPermission {
    Ready,
    Pending,
    Disabled,
}

impl BannerPermission {
    fn from_settings(
        status: UNAuthorizationStatus,
        setting: UNNotificationSetting,
        style: UNAlertStyle,
    ) -> Self {
        match status {
            UNAuthorizationStatus::NotDetermined => Self::Pending,
            UNAuthorizationStatus::Authorized
            | UNAuthorizationStatus::Provisional
            | UNAuthorizationStatus::Ephemeral
                if setting == UNNotificationSetting::Enabled && style != UNAlertStyle::None =>
            {
                Self::Ready
            }
            _ => Self::Disabled,
        }
    }

    fn status(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Pending => "permission_pending",
            Self::Disabled => "permission_denied",
        }
    }
}

fn read_permission(reply: impl Fn(BannerPermission) + 'static) {
    let callback = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        // The completion handler receives a live, non-null settings object for this call.
        let settings = unsafe { settings.as_ref() };
        reply(BannerPermission::from_settings(
            settings.authorizationStatus(),
            settings.alertSetting(),
            settings.alertStyle(),
        ));
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .getNotificationSettingsWithCompletionHandler(&callback);
}

fn permission_status(
    permission: BannerPermission,
    requested_generation: u64,
    current_generation: u64,
) -> &'static str {
    if requested_generation == current_generation {
        permission.status()
    } else {
        "unpaired"
    }
}

pub fn report_permission(app: &AppHandle, msg: &Value) {
    let Some(id) = msg
        .get("id")
        .and_then(Value::as_u64)
        .and_then(|id| u32::try_from(id).ok())
    else {
        return;
    };
    if !DELEGATE.with_borrow(Option::is_some) {
        hydra::answer(app, id, json!({ "status": "unavailable" }));
        return;
    }
    let generation = PAIRING_GENERATION.load(Ordering::Relaxed);
    let app = app.clone();
    read_permission(move |permission| {
        let result_app = app.clone();
        let _ = app.run_on_main_thread(move || {
            let status = permission_status(
                permission,
                generation,
                PAIRING_GENERATION.load(Ordering::Relaxed),
            );
            hydra::answer(&result_app, id, json!({ "status": status }));
        });
    });
}

pub fn show(app: &AppHandle, msg: &Value) {
    if !DELEGATE.with_borrow(Option::is_some) {
        return;
    }
    let Some(entries) = msg.get("banners").and_then(Value::as_array) else {
        return;
    };
    let banners = entries
        .iter()
        .take(MAX_BATCH)
        .filter_map(Banner::parse)
        .collect::<Vec<_>>();
    if banners.is_empty() {
        return;
    }

    let generation = PAIRING_GENERATION.load(Ordering::Relaxed);
    let submitted = SystemTime::now();
    let app = app.clone();
    read_permission(move |permission| {
        let main = app.clone();
        let banners = banners.clone();
        let _ = app.run_on_main_thread(move || {
            if !batch_is_current(generation, submitted) {
                return;
            }
            match permission {
                BannerPermission::Ready => deliver_banners(banners),
                BannerPermission::Pending => {
                    request_permission(main, banners, generation, submitted)
                }
                BannerPermission::Disabled => {}
            }
        });
    });
}

fn batch_is_current(generation: u64, submitted: SystemTime) -> bool {
    PAIRING_GENERATION.load(Ordering::Relaxed) == generation
        && submitted.elapsed().is_ok_and(|age| age <= AUTH_WAIT)
}

fn request_permission(
    app: AppHandle,
    banners: Vec<Banner>,
    generation: u64,
    submitted: SystemTime,
) {
    // The consent UI is shared by the app. While the initial request is unanswered,
    // later batches remain in the inbox without opening additional permission requests.
    if AUTH_IN_FLIGHT.swap(true, Ordering::AcqRel) {
        return;
    }
    let callback = RcBlock::new(move |allowed: Bool, error: *mut NSError| {
        AUTH_IN_FLIGHT.store(false, Ordering::Release);
        if !error.is_null() {
            eprintln!("native notifications: authorization request failed");
        }
        if !allowed.as_bool() {
            return;
        }
        let banners = banners.clone();
        let _ = app.run_on_main_thread(move || {
            if batch_is_current(generation, submitted) {
                deliver_banners(banners);
            }
        });
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert,
            &callback,
        );
}

fn deliver_banners(banners: Vec<Banner>) {
    let center = UNUserNotificationCenter::currentNotificationCenter();
    for banner in banners {
        add_banner(&center, banner);
    }
}

fn add_banner(center: &UNUserNotificationCenter, banner: Banner) {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&banner.title));
    if let Some(href) = &banner.href {
        let href = NSString::from_str(href);
        let info = NSDictionary::from_slices(&[ns_string!("hydraRoute")], &[&*href]);
        // The property's untyped dictionary contains a plist key and a plist string.
        unsafe {
            content.setUserInfo(&Retained::cast_unchecked::<NSDictionary>(info));
        }
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&banner.key),
        &content,
        None,
    );
    let done = RcBlock::new(|error: *mut NSError| {
        if !error.is_null() {
            eprintln!("native notifications: banner could not be scheduled");
        }
    });
    center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
}

#[derive(Clone)]
struct Banner {
    key: String,
    title: String,
    href: Option<String>,
}

impl Banner {
    fn parse(value: &Value) -> Option<Self> {
        let id = value.get("id")?.as_str().filter(|s| uuid(s))?;
        if let Some(count) = value
            .get("count")
            .and_then(Value::as_u64)
            .filter(|n| (4..=MAX_BATCH as u64).contains(n))
        {
            return Some(Self {
                key: format!("summary:{id}"),
                title: format!("{count} new notifications"),
                href: None,
            });
        }
        let title: String = value
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .filter(|c| !c.is_control())
            .take(200)
            .collect();
        Some(Self {
            key: format!("row:{id}"),
            title: if title.trim().is_empty() {
                "Notification".to_owned()
            } else {
                title
            },
            href: value
                .get("href")
                .and_then(Value::as_str)
                .filter(|href| internal(href))
                .map(str::to_owned),
        })
    }
}

fn uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn internal(href: &str) -> bool {
    // Reuse the app's shared navigation fence; additionally reject decoded slashes/control path ambiguity.
    if !hydra::is_internal_href(href) {
        return false;
    }
    let path = href.split(['?', '#']).next().unwrap_or("");
    percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .is_ok_and(|path| !path.contains('\\') && !path.chars().any(char::is_control))
}

fn click_target(key: &str, href: Option<&str>) -> Option<Url> {
    let (kind, id) = key.split_once(':')?;
    if !uuid(id) {
        return None;
    }
    let origin = Url::parse(HYDRA_ORIGIN).ok()?;
    if kind == "summary" {
        return origin.join("/?inbox=1").ok();
    }
    if kind != "row" {
        return None;
    }
    let mut url = origin
        .join(href.filter(|path| internal(path)).unwrap_or("/"))
        .ok()?;
    if url.origin() != origin.origin() {
        return None;
    }
    let query = url
        .query_pairs()
        .into_owned()
        .filter(|(k, _)| k != "n")
        .collect::<Vec<_>>();
    url.query_pairs_mut()
        .clear()
        .extend_pairs(query)
        .append_pair("n", id);
    Some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROW: &str = "f54034d7-83fb-494b-a04f-6004c53139e4";

    #[test]
    fn click_stays_inside_hydra_with_the_right_read_id() {
        let key = format!("row:{ROW}");
        let url = click_target(&key, Some("/planning?task=42&n=wrong#focus")).unwrap();
        assert_eq!(
            url.as_str(),
            format!("{HYDRA_ORIGIN}/planning?task=42&n={ROW}#focus")
        );
        for unsafe_path in [
            "//evil.example/",
            "/\\evil.example/",
            "/%5Cevil.example/",
            "/%2fexample/",
            "/%0a",
            "/api/secrets",
            "/%6cogin",
            "/auth/callback",
            "/entertainment/play/x",
            "https://evil.example/",
        ] {
            assert!(!internal(unsafe_path), "{unsafe_path}");
            assert_eq!(
                click_target(&key, Some(unsafe_path)).unwrap().as_str(),
                format!("{HYDRA_ORIGIN}/?n={ROW}")
            );
        }
        assert!(click_target("row:fake", Some("/planning")).is_none());
        assert_eq!(
            click_target(&format!("summary:{ROW}"), Some("/planning"))
                .unwrap()
                .as_str(),
            format!("{HYDRA_ORIGIN}/?inbox=1")
        );
    }

    #[test]
    fn a_revoked_request_cannot_report_previous_native_permission() {
        use UNAuthorizationStatus as Auth;
        use UNNotificationSetting as Setting;
        let permissions = [
            (
                Auth::NotDetermined,
                Setting::Disabled,
                UNAlertStyle::None,
                "permission_pending",
            ),
            (
                Auth::Denied,
                Setting::Disabled,
                UNAlertStyle::None,
                "permission_denied",
            ),
            (
                Auth::Authorized,
                Setting::Disabled,
                UNAlertStyle::Banner,
                "permission_denied",
            ),
            (
                Auth::Authorized,
                Setting::Enabled,
                UNAlertStyle::None,
                "permission_denied",
            ),
            (
                Auth::Authorized,
                Setting::Enabled,
                UNAlertStyle::Banner,
                "ready",
            ),
        ];
        for (auth, setting, style, expected) in permissions {
            let permission = BannerPermission::from_settings(auth, setting, style);
            assert_eq!(permission_status(permission, 7, 7), expected);
            assert_eq!(permission_status(permission, 7, 8), "unpaired");
        }
    }

    #[test]
    fn only_title_and_inventory_count_enter_the_banner() {
        let row = Banner::parse(&json!({ "id": ROW, "title": "Task\n due", "href": "/planning", "body": "private notes" })).unwrap();
        assert_eq!(row.title, "Task due");
        assert_eq!(row.href.as_deref(), Some("/planning"));
        assert_eq!(
            Banner::parse(&json!({ "id": ROW, "count": 4 }))
                .unwrap()
                .title,
            "4 new notifications"
        );
    }
}
