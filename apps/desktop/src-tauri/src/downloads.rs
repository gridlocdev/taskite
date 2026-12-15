//! Opening an attachment saves it (PRD §4.8, §12): the page hands the web view a download, which lands in a temporary
//! file, and the system's Save dialog asks where it should go.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::{Desktop, lock, window};

/// A download under way: where it lands, and the name to offer.
struct Waiting {
    temp: PathBuf,
    name: String,
}

/// The downloads under way, by address. Every one has its own, which the page makes for it.
#[derive(Default)]
pub struct Downloads(Mutex<HashMap<String, Waiting>>);

impl Downloads {
    /// Follows one download; true lets it go on.
    pub fn handle(&self, app: &AppHandle, event: DownloadEvent<'_>) -> bool {
        match event {
            DownloadEvent::Requested { url, destination } => {
                static COUNT: AtomicU32 = AtomicU32::new(0);
                let n = COUNT.fetch_add(1, Ordering::Relaxed);
                let name = destination.file_name().unwrap_or_default().to_string_lossy().into_owned();
                let temp = std::env::temp_dir().join(format!("taskite-download-{}-{n}", std::process::id()));
                destination.clone_from(&temp);
                lock(&self.0).insert(url.into(), Waiting { temp, name });
            }
            DownloadEvent::Finished { url, success, .. } => {
                if let Some(download) = lock(&self.0).remove(url.as_str()) {
                    let app = app.clone();
                    // The dialog waits for an answer, which it can't on this thread.
                    std::thread::spawn(move || finish(&app, &download, success));
                }
            }
            _ => {}
        }
        true
    }
}

fn finish(app: &AppHandle, download: &Waiting, success: bool) {
    let kept = if success {
        ask_where(app, &download.name).map_or(Ok(()), |to| move_file(&download.temp, &to))
    } else {
        Err(io::Error::other("The file could not be read."))
    };
    // Gone already when it was moved.
    let _ = fs::remove_file(&download.temp);
    if let Err(e) = kept {
        complain(app, &format!("“{}” wasn’t saved.", download.name), &e.to_string());
    }
}

/// Where to save the file, or None to leave it. A headless run takes a folder of its own.
fn ask_where(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let desktop = app.state::<Desktop>();
    if desktop.headless {
        lock(&desktop.log).dialogs.push(format!("Save {name}"));
        let folder = desktop.paths.folder.join("Downloads");
        fs::create_dir_all(&folder).ok()?;
        return Some(folder.join(name));
    }
    let mut dialog = app.dialog().file().set_file_name(name);
    if let Some(window) = window::main(app) {
        dialog = dialog.set_parent(&window);
    }
    if let Ok(folder) = app.path().download_dir() {
        dialog = dialog.set_directory(folder);
    }
    dialog.blocking_save_file()?.into_path().ok()
}

/// Moves a file, also to another drive.
fn move_file(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to).or_else(|_| fs::copy(from, to).map(|_| ()))
}

fn complain(app: &AppHandle, title: &str, message: &str) {
    let desktop = app.state::<Desktop>();
    if desktop.headless {
        lock(&desktop.log).dialogs.push(title.into());
    } else {
        app.dialog().message(message).title(title).kind(MessageDialogKind::Error).show(|_| {});
    }
}
