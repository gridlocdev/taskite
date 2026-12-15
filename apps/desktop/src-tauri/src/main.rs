//! Taskite desktop (PRD §12): one window running the web build, with `tasks.json` in the app's data folder. The page
//! reaches the disk only through `taskiteNative` (bridge.js), which calls the commands below.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(debug_assertions)]
mod checks;
mod data_file;
mod downloads;
mod electron_import;
#[cfg(target_os = "macos")]
mod mac;
mod menu;
mod paths;
#[cfg(test)]
mod testing;
mod window;
mod window_state;
mod workspace;

use serde::Serialize;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewWindow, WindowEvent};
use tauri_plugin_opener::OpenerExt;

use data_file::{DataFile, Saved};
use paths::DataPaths;
use workspace::Workspaces;

/// How long a closing window waits for the page to finish saving.
const CLOSE_WAIT: Duration = Duration::from_secs(3);
/// How long WebKit may take to put the page's last `localStorage` writes on disk (it gathers them for half a second).
/// They are lost if the app ends first: a setting changed just before, or the copy of unsaved work.
const STORAGE_WAIT: Duration = Duration::from_millis(1000);

/// Native UI a headless run would have shown, for the checks to read instead.
#[derive(Default, Serialize)]
pub struct HeadlessLog {
    /// Links that would have opened in the browser.
    pub opened_links: Vec<String>,
    /// Dialogs that would have been shown.
    pub dialogs: Vec<String>,
    /// What the mouse did on the title bar.
    pub title_bar: Vec<String>,
}

pub struct Desktop {
    pub headless: bool,
    paths: DataPaths,
    workspaces: Workspaces,
    pub log: Mutex<HeadlessLog>,
    pub window: window::WindowMemory,
    /// Whether the app goes on without its window, as Mac apps do. A headless run ends with it, unless a check asks.
    pub outlives_window: AtomicBool,
    /// The window is on its way out: the page has been asked to save.
    closing: AtomicBool,
    quitting: AtomicBool,
}

/// A lock that another thread's panic doesn't poison for good.
pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn text<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

/// The file the page gets, with the path it shows in Settings.
#[derive(Serialize)]
struct Loaded {
    #[serde(flatten)]
    file: DataFile,
    path: String,
    /// True for the old "Tasks" app's file: the first save writes Taskite's own and leaves that one where it is.
    legacy: bool,
}

#[tauri::command(async)]
fn load(desktop: State<Desktop>, workspace: &str) -> Result<Loaded, String> {
    let file = desktop.workspaces.data_file(workspace).map_err(text)?;
    let path = file.to_string_lossy().into_owned();
    let own = data_file::read(&file).map_err(text)?;
    if own.text.is_none()
        && workspace == "main"
        && let Some(old) = workspace::legacy_text(desktop.paths.legacy_file.as_deref())
    {
        return Ok(Loaded { file: DataFile { text: Some(old), version: None }, path, legacy: true });
    }
    Ok(Loaded { file: own, path, legacy: false })
}

fn save_to(file: &Path, text_: &str, expected: Option<&str>) -> Result<Value, String> {
    Ok(match data_file::write(file, text_, expected).map_err(text)? {
        Saved::Version(version) => json!({ "ok": true, "version": version }),
        Saved::Conflict => json!({ "ok": false, "reason": "conflict" }),
    })
}

#[tauri::command(async)]
fn save(
    desktop: State<Desktop>,
    workspace: &str,
    text: &str,
    expected: Option<&str>,
) -> Result<Value, String> {
    let file = desktop.workspaces.data_file(workspace).map_err(|e| e.to_string())?;
    save_to(&file, text, expected)
}

/// Keeps `text` in a file of its own beside the workspace's, and returns that file's name.
#[tauri::command(async)]
fn save_copy(desktop: State<Desktop>, workspace: &str, text: &str, name: &str) -> Result<String, String> {
    if !workspace::is_copy_name(name) {
        return Err(format!("Not a name for a copy: {name}"));
    }
    let file = desktop.workspaces.data_file(workspace).map_err(|e| e.to_string())?;
    data_file::write_copy(&file, text, name).map_err(|e| e.to_string())
}

/// Writes an attached file once (PRD §4.8). Its bytes are the request; the ids are in the headers.
#[tauri::command(async)]
fn put_file(request: Request<'_>, desktop: State<'_, Desktop>) -> Result<&'static str, String> {
    let header = |name| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let InvokeBody::Raw(bytes) = request.body() else { return Err("The file has no bytes.".into()) };
    let written = desktop.workspaces.put_attachment(header("workspace"), header("id"), bytes);
    Ok(if written.map_err(text)? { "written" } else { "exists" })
}

/// An attached file's bytes. A missing file is the error null.
#[tauri::command(async)]
fn get_file(desktop: State<Desktop>, workspace: &str, id: &str) -> Result<Response, Option<String>> {
    let bytes = desktop.workspaces.attachment_bytes(workspace, id).map_err(text)?;
    bytes.map(Response::new).ok_or(None)
}

#[tauri::command(async)]
fn clean_files(desktop: State<Desktop>, workspace: &str) -> Result<usize, String> {
    desktop.workspaces.remove_unused_attachments(workspace, SystemTime::now()).map_err(text)
}

#[tauri::command(async)]
fn load_workspaces(desktop: State<Desktop>) -> Result<DataFile, String> {
    data_file::read(&desktop.workspaces.list_file()).map_err(text)
}

#[tauri::command(async)]
fn save_workspaces(desktop: State<Desktop>, text: &str, expected: Option<&str>) -> Result<Value, String> {
    save_to(&desktop.workspaces.list_file(), text, expected)
}

#[tauri::command(async)]
fn delete_workspace(desktop: State<Desktop>, workspace: &str, stamp: u64) -> Result<(), String> {
    desktop.workspaces.delete(workspace, stamp).map_err(text)
}

#[tauri::command(async)]
fn restore_workspace(desktop: State<Desktop>, workspace: &str, stamp: u64) -> Result<(), String> {
    desktop.workspaces.restore(workspace, stamp).map_err(text)
}

#[tauri::command]
fn set_menu(app: AppHandle, items: Vec<Value>) -> Result<(), String> {
    show_menu(&app, menu::page_items(&items)).map_err(text)
}

fn show_menu(app: &AppHandle, page: Vec<menu::Item>) -> tauri::Result<()> {
    let menus = menu::with_standard_menus(page, cfg!(target_os = "macos"), cfg!(debug_assertions));
    // A bad accelerator, say, leaves the menu bar there is.
    app.set_menu(menu::build(app, &menus)?)?;
    Ok(())
}

/// The page has saved, so the window that asked it to may go.
#[tauri::command]
fn close_ready(window: WebviewWindow, desktop: State<Desktop>) {
    if desktop.closing.load(Ordering::SeqCst) {
        destroy(&window);
    }
}

#[tauri::command]
fn drag_window(window: WebviewWindow, desktop: State<Desktop>) -> Result<(), String> {
    if desktop.headless {
        lock(&desktop.log).title_bar.push("drag".into());
        return Ok(());
    }
    window.start_dragging().map_err(text)
}

#[tauri::command]
fn title_bar_double_click(window: WebviewWindow, desktop: State<Desktop>) -> Result<(), String> {
    if desktop.headless {
        lock(&desktop.log).title_bar.push("double-click".into());
        return Ok(());
    }
    window::title_bar_double_click(&window).map_err(text)
}

/// A menu item was chosen: the app's own, or a command for the page.
pub fn run_menu_item(app: &AppHandle, id: &str) {
    if id == menu::QUIT {
        return quit(app);
    }
    let Some(window) = window::main(app) else { return };
    let desktop = app.state::<Desktop>();
    let done = match id {
        menu::ZOOM_RESET => window::zoom(&window, &desktop.window, |_| 1.0),
        menu::ZOOM_IN => window::zoom(&window, &desktop.window, |z| z * window::zoom_step()),
        menu::ZOOM_OUT => window::zoom(&window, &desktop.window, |z| z / window::zoom_step()),
        menu::FULL_SCREEN => window.is_fullscreen().and_then(|on| window.set_fullscreen(!on)),
        menu::MINIMIZE => window.minimize(),
        menu::MAXIMIZE => window::toggle_maximized(&window),
        #[cfg(debug_assertions)]
        menu::DEV_TOOLS => {
            if window.is_devtools_open() {
                window.close_devtools();
            } else {
                window.open_devtools();
            }
            Ok(())
        }
        id => {
            // The system flips the tick of the item chosen. Only the page knows whether it should be there.
            if let Some(item) = menu::checkbox(app, id) {
                let _ = item.is_checked().and_then(|on| item.set_checked(!on));
            }
            tell_page(&window, "command", json!(id))
        }
    };
    if let Err(e) = done {
        eprintln!("{id} failed: {e}");
    }
}

/// Runs the page's listeners for `event` (bridge.js).
fn tell_page(window: &WebviewWindow, event: &str, value: Value) -> tauri::Result<()> {
    window.eval(format!("__taskiteHost.send({}, {value})", json!(event)))
}

/// Opens a link from the page in the browser or the mail app; anything else is refused.
fn open_link(app: &AppHandle, url: &tauri::Url) {
    if !matches!(url.scheme(), "http" | "https" | "mailto") {
        return;
    }
    let desktop = app.state::<Desktop>();
    if desktop.headless {
        lock(&desktop.log).opened_links.push(url.to_string());
    } else if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
        eprintln!("Could not open {url}: {e}");
    }
}

/// Quits once the window, if there is one, has saved and closed.
pub fn quit(app: &AppHandle) {
    app.state::<Desktop>().quitting.store(true, Ordering::SeqCst);
    match window::main(app) {
        Some(window) => close(&window),
        None => app.exit(0),
    }
}

/// Asks the page to finish saving; it answers with `close_ready`, and then the window goes. A page that doesn't answer
/// in time is closed anyway: edits it could not save are in its recovery snapshot.
fn close(window: &WebviewWindow) {
    let desktop = window.state::<Desktop>();
    if desktop.closing.swap(true, Ordering::SeqCst) {
        return;
    }
    window::remember(window, &desktop.window);
    let late = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_WAIT);
        destroy(&late);
    });
    if let Err(e) = tell_page(window, "closeRequested", Value::Null) {
        eprintln!("The page could not be asked to save: {e}");
    }
}

/// Closes the window for good. One that is gone already stays gone. When the app ends with it, the page's storage gets
/// time to reach the disk first, out of sight; a Mac app that runs on needs no wait.
fn destroy(window: &WebviewWindow) {
    if cfg!(target_os = "macos") && !window.state::<Desktop>().quitting.load(Ordering::SeqCst) {
        let _ = window.destroy();
        return;
    }
    let _ = window.hide();
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(STORAGE_WAIT);
        let _ = window.destroy();
    });
}

/// Makes the window, unless there is one.
fn open_window(app: &AppHandle) -> tauri::Result<()> {
    if window::main(app).is_some() {
        return Ok(());
    }
    app.state::<Desktop>().closing.store(false, Ordering::SeqCst);
    let window = window::create(app)?;
    let for_events = window.clone();
    window.on_window_event(move |event| on_window_event(&for_events, event));
    Ok(())
}

/// Brings the window to the front, or a new one: the app was started again, or chosen in the Dock.
pub fn come_back(app: &AppHandle) {
    let shown = match window::main(app) {
        Some(_) if app.state::<Desktop>().headless => Ok(()),
        Some(window) => window.unminimize().and_then(|()| window.set_focus()),
        None => open_window(app),
    };
    if let Err(e) = shown {
        eprintln!("Could not show the window: {e}");
    }
}

fn on_window_event(window: &WebviewWindow, event: &WindowEvent) {
    let desktop = window.state::<Desktop>();
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close(window);
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            // Full screen hides the traffic lights, so the page drops the room it keeps for them.
            if let Some(on) = window::full_screen_changed(window, &desktop.window)
                && let Err(e) = tell_page(window, "fullScreen", json!(on))
            {
                eprintln!("The page could not be told about full screen: {e}");
            }
            window::note(&desktop.window);
        }
        _ => {}
    }
}

fn setup(app: &AppHandle, env: &paths::Env, headless: bool) -> Result<(), Box<dyn std::error::Error>> {
    let paths = paths::data_paths(env, headless, &app.path().config_dir()?, || {
        let temp = std::env::temp_dir();
        paths::remove_stale_profiles(&temp, SystemTime::now());
        temp.join(format!("{}{}", paths::HEADLESS_PREFIX, std::process::id()))
    });
    std::fs::create_dir_all(&paths.folder)?;
    app.manage(Desktop {
        headless,
        window: window::WindowMemory::load(&paths.folder, !headless),
        workspaces: Workspaces(paths.folder.clone()),
        paths,
        log: Mutex::default(),
        outlives_window: AtomicBool::new(cfg!(target_os = "macos") && !headless),
        closing: AtomicBool::new(false),
        quitting: AtomicBool::new(false),
    });
    #[cfg(target_os = "macos")]
    {
        mac::spell_as_a_browser_does();
        mac::save_before_terminating(app);
    }
    show_menu(app, Vec::new())?;
    open_window(app)?;
    Ok(())
}

fn on_run_event(app: &AppHandle, event: RunEvent) {
    let desktop = app.state::<Desktop>();
    match event {
        // `code` is None when the last window closed.
        RunEvent::ExitRequested { code: None, api, .. } => {
            if desktop.outlives_window.load(Ordering::SeqCst) && !desktop.quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => come_back(app),
        _ => {}
    }
}

fn main() {
    let env = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .collect::<paths::Env>();
    let args = std::env::args_os().filter_map(|a| a.into_string().ok()).collect::<Vec<_>>();
    let headless = paths::is_headless(&args, &env);

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Its own click handler would take every link and call a command the page may not: `open_link` opens them.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        // The app builds its own menu bar; until the page sends its part, it has only the standard one.
        .enable_macos_default_menu(false);
    // A check never meets the owner's running copy.
    if !headless && paths::named(&env, "TASKITE_USER_DATA").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| come_back(app)));
    }
    // A page whose process died can't save any more, so a window that is closing needn't wait for it.
    #[cfg(target_os = "macos")]
    {
        builder = builder.on_web_content_process_terminate(|webview| {
            let app = webview.app_handle();
            if app.state::<Desktop>().closing.load(Ordering::SeqCst)
                && let Some(window) = window::main(app)
            {
                destroy(&window);
            } else {
                window::load_again(webview);
            }
        });
    }
    builder
        .invoke_handler(tauri::generate_handler![
            load,
            save,
            save_copy,
            put_file,
            get_file,
            clean_files,
            load_workspaces,
            save_workspaces,
            delete_workspace,
            restore_workspace,
            set_menu,
            close_ready,
            drag_window,
            title_bar_double_click,
        ])
        .on_menu_event(|app, event| run_menu_item(app, event.id().as_ref()))
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            if headless {
                app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
            }
            setup(app.handle(), &env, headless)
        })
        .build(tauri::generate_context!())
        .expect("Taskite could not start")
        .run(on_run_event);
}
