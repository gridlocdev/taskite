//! What only macOS needs, where Tauri has no call for it.

use objc2::ffi::class_replaceMethod;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{MainThreadMarker, msg_send, sel};
use objc2_app_kit::NSApplication;
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSUserDefaults, ns_string};
use std::sync::OnceLock;
use tauri::AppHandle;

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Quit from the Dock, logging out and shutting down all send `terminate:`, which would end the app before the page
/// has saved. It goes through the app's own Quit instead.
pub fn save_before_terminating(app: &AppHandle) {
    extern "C-unwind" fn terminate(_app: &AnyObject, _command: Sel, _sender: *mut AnyObject) {
        if let Some(app) = APP.get() {
            crate::quit(app);
        }
    }
    let Some(main_thread) = MainThreadMarker::new() else { return };
    if APP.set(app.clone()).is_err() {
        return;
    }
    let shared = NSApplication::sharedApplication(main_thread);
    let class: &AnyClass = AsRef::<AnyObject>::as_ref(&*shared).class();
    // SAFETY: `terminate:` takes the sender and returns nothing (`v@:@`), as the function above does. The class is
    // the one the window library made for this app.
    unsafe {
        let imp: Imp =
            std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject), Imp>(terminate);
        class_replaceMethod(std::ptr::from_ref(class).cast_mut(), sel!(terminate:), imp, c"v@:@".as_ptr());
    }
}

/// Quits as the Dock does, for the checks.
#[cfg(debug_assertions)]
pub fn terminate() {
    if let Some(main_thread) = MainThreadMarker::new() {
        NSApplication::sharedApplication(main_thread).terminate(None);
    }
}

/// Text fields underline misspelled words and change nothing by themselves, as in a browser. The web view would
/// otherwise follow the system's keyboard settings: no underlines, but straight quotes and words changed while typing.
/// These are defaults for this run, so a choice made in the Edit or right-click menu still wins.
pub fn spell_as_a_browser_does() {
    let on = [ns_string!("WebContinuousSpellCheckingEnabled")];
    let off = [
        ns_string!("WebAutomaticSpellingCorrectionEnabled"),
        ns_string!("WebAutomaticQuoteSubstitutionEnabled"),
        ns_string!("WebAutomaticDashSubstitutionEnabled"),
        ns_string!("WebAutomaticTextReplacementEnabled"),
    ];
    let names: Vec<&NSString> = on.iter().chain(&off).copied().collect();
    let values: Vec<_> = names.iter().map(|name| NSNumber::new_bool(on.contains(name))).collect();
    let defaults = NSDictionary::from_retained_objects(&names, &values);
    // SAFETY: every value is a number, which a defaults domain may hold.
    unsafe {
        let _: () = msg_send![&*NSUserDefaults::standardUserDefaults(), registerDefaults: &*defaults];
    }
}

/// What a double-click on a title bar does on this Mac (System Settings > Desktop & Dock).
#[derive(Debug, PartialEq)]
pub enum TitleBarAction {
    Zoom,
    Minimize,
    Nothing,
}

pub fn title_bar_action() -> TitleBarAction {
    let action = NSUserDefaults::standardUserDefaults().stringForKey(ns_string!("AppleActionOnDoubleClick"));
    match action.map(|a| a.to_string()).as_deref() {
        Some("Minimize") => TitleBarAction::Minimize,
        Some("None") => TitleBarAction::Nothing,
        _ => TitleBarAction::Zoom,
    }
}
