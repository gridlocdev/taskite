//! Reading and writing `tasks.json` and `workspaces.json` (PRD §3.3, §3.4), by the same rules as the server and the
//! CLI (`packages/node-files`): saves are atomic, take turns through a lock file, and refuse to overwrite a file
//! that changed since it was read.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

/// A lock older than this was left by a process that died mid-save; a save takes milliseconds.
const STALE_LOCK: Duration = Duration::from_secs(10);
const LOCK_WAIT: Duration = Duration::from_millis(15);

/// The text and its version, or nulls when there is no file yet.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct DataFile {
    pub text: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum Saved {
    Version(String),
    /// Somebody else changed the file; nothing was written.
    Conflict,
}

/// The version of some file text: the SHA-256 of its UTF-8 bytes, in hex (PRD §3.4).
pub fn version_of(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn read(file: &Path) -> io::Result<DataFile> {
    match fs::read(file) {
        Ok(bytes) => {
            let text = String::from_utf8_lossy(&bytes).into_owned();
            Ok(DataFile { version: Some(version_of(&text)), text: Some(text) })
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(DataFile::default()),
        Err(e) => Err(e),
    }
}

/// A name no other write in this or another process is using.
fn unique() -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    format!("{}-{}-{nanos:x}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed))
}

/// The file a path really names: a symlink's target, so saving replaces the target and keeps the link.
fn real_file(file: &Path) -> io::Result<PathBuf> {
    match fs::canonicalize(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(file.to_path_buf()),
        found => found,
    }
}

fn folder_of(file: &Path) -> io::Result<&Path> {
    file.parent().ok_or_else(|| ErrorKind::InvalidInput.into())
}

/// `.<name of file>.<rest>`, beside the file.
fn beside(file: &Path, rest: &str) -> io::Result<PathBuf> {
    let name = file.file_name().ok_or(ErrorKind::InvalidInput)?.to_string_lossy();
    Ok(folder_of(file)?.join(format!(".{name}.{rest}")))
}

/// Opens a file that must not be there yet.
fn create_new(file: &Path) -> io::Result<File> {
    OpenOptions::new().write(true).create_new(true).open(file)
}

fn write_flushed(mut handle: File, bytes: &[u8]) -> io::Result<()> {
    handle.write_all(bytes)?;
    match handle.sync_all() {
        // Some network drives can't flush.
        Err(e) if e.kind() != ErrorKind::Unsupported => Err(e),
        _ => Ok(()),
    }
}

/// Flushes a folder so a rename in it survives a crash. Windows can't open folders, and some file systems can't
/// flush one; the rename itself has already happened.
fn sync_folder(folder: &Path) {
    if cfg!(unix)
        && let Ok(handle) = File::open(folder)
    {
        let _ = handle.sync_all();
    }
}

/// Windows refuses a rename while another program (a virus scanner, a sync client) has the file open.
fn rename_retrying(from: &Path, to: &Path) -> io::Result<()> {
    for attempt in 0.. {
        match fs::rename(from, to) {
            Err(e) if cfg!(windows) && e.kind() == ErrorKind::PermissionDenied && attempt < 6 => {
                std::thread::sleep(Duration::from_millis(20 << attempt));
            }
            done => return done,
        }
    }
    unreachable!()
}

/// Writes a temporary file beside `file`, flushed, hands it to `place` to put in position, and leaves none behind.
fn through_temp<T>(file: &Path, bytes: &[u8], place: impl FnOnce(&Path) -> io::Result<T>) -> io::Result<T> {
    let folder = folder_of(file)?;
    fs::create_dir_all(folder)?;
    let temp = beside(file, &format!("{}.tmp", unique()))?;
    let placed = create_new(&temp).and_then(|h| write_flushed(h, bytes)).and_then(|()| place(&temp));
    // Gone already after a rename.
    let _ = fs::remove_file(&temp);
    sync_folder(folder);
    placed
}

/// Writes the file whole, creating its folder if needed. A symlinked file keeps its link.
pub fn write_atomic(file: &Path, bytes: &[u8]) -> io::Result<()> {
    let target = real_file(file)?;
    through_temp(&target, bytes, |temp| rename_retrying(temp, &target))
}

/// Writes a file that is never replaced: false when it is already there.
pub fn write_once(file: &Path, bytes: &[u8]) -> io::Result<bool> {
    through_temp(file, bytes, |temp| match fs::hard_link(temp, file) {
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(false),
        linked => linked.map(|()| true),
    })
}

struct Lock(PathBuf);

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Holds `.<name>.lock` beside the file, so this app, the server and the CLI never check the version and write at the
/// same time. Waits for another holder, and takes over a lock left by a crash.
fn lock(file: &Path) -> io::Result<Lock> {
    let target = real_file(file)?;
    fs::create_dir_all(folder_of(&target)?)?;
    let lock = beside(&target, "lock")?;
    loop {
        match create_new(&lock) {
            Ok(_) => return Ok(Lock(lock)),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                let changed = fs::metadata(&lock).and_then(|m| m.modified()).ok();
                let age = changed.and_then(|t| SystemTime::now().duration_since(t).ok());
                if age.is_some_and(|age| age > STALE_LOCK) {
                    let _ = fs::remove_file(&lock);
                } else {
                    std::thread::sleep(LOCK_WAIT);
                }
            }
            Err(e) => return Err(e),
        }
    }
}

/// Saves `text` if the file still has version `expected` (None: there must be no file yet).
pub fn write(file: &Path, text: &str, expected: Option<&str>) -> io::Result<Saved> {
    let _lock = lock(file)?;
    if read(file)?.version.as_deref() != expected {
        return Ok(Saved::Conflict);
    }
    write_atomic(file, text.as_bytes())?;
    Ok(Saved::Version(version_of(text)))
}

/// Writes `text` beside `file` as `tasks.<name>.json`, or `tasks.<name>-2.json` and so on: a copy never replaces
/// another file. Returns the copy's file name.
pub fn write_copy(file: &Path, text: &str, name: &str) -> io::Result<String> {
    let folder = folder_of(file)?;
    fs::create_dir_all(folder)?;
    let mut n = 1;
    loop {
        let again = if n > 1 { format!("-{n}") } else { String::new() };
        let copy = format!("tasks.{name}{again}.json");
        match create_new(&folder.join(&copy)) {
            Ok(handle) => return write_flushed(handle, text.as_bytes()).map(|()| copy),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => n += 1,
            Err(e) => return Err(e),
        }
    }
}

/// Moves a folder if it is there and nothing is in its new place; otherwise leaves both alone.
pub fn move_folder(from: &Path, to: &Path) -> io::Result<()> {
    if !from.exists() || to.exists() {
        return Ok(());
    }
    let folder = folder_of(to)?;
    fs::create_dir_all(folder)?;
    fs::rename(from, to)?;
    sync_folder(folder);
    Ok(())
}

/// Reads a JSON file of the app's own; None when it is missing or damaged, so the app starts with its defaults.
pub fn read_json(file: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

pub fn write_json(file: &Path, value: &impl Serialize) -> io::Result<()> {
    let mut text = serde_json::to_string(value)?;
    text.push('\n');
    write_atomic(file, text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<_> =
            fs::read_dir(folder).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn saves_only_from_the_version_it_read_and_leaves_nothing_behind() {
        let temp = temp_dir();
        let file = temp.path().join("sub/tasks.json");
        assert_eq!(read(&file).unwrap(), DataFile::default());
        assert_eq!(write(&file, "one", None).unwrap(), Saved::Version(version_of("one")));
        assert_eq!(write(&file, "two", None).unwrap(), Saved::Conflict);
        fs::write(&file, "edited elsewhere").unwrap();
        assert_eq!(write(&file, "mine", Some(&version_of("one"))).unwrap(), Saved::Conflict);
        assert_eq!(fs::read_to_string(&file).unwrap(), "edited elsewhere");
        assert_eq!(names(file.parent().unwrap()), ["tasks.json"]);
    }

    #[test]
    fn versions_are_the_ones_the_server_and_the_cli_use() {
        assert_eq!(version_of("one"), "7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed");
    }

    #[test]
    fn waits_for_another_programs_lock_then_checks_the_version_it_left() {
        let temp = temp_dir();
        let file = temp.path().join("tasks.json");
        write(&file, "one", None).unwrap();
        let held = temp.path().join(".tasks.json.lock");
        fs::write(&held, "").unwrap();
        let saving = std::thread::spawn({
            let file = file.clone();
            move || write(&file, "mine", Some(&version_of("one"))).unwrap()
        });
        std::thread::sleep(Duration::from_millis(60));
        assert_eq!(fs::read_to_string(&file).unwrap(), "one");
        fs::write(&file, "theirs").unwrap();
        fs::remove_file(&held).unwrap();
        assert_eq!(saving.join().unwrap(), Saved::Conflict);
        assert_eq!(fs::read_to_string(&file).unwrap(), "theirs");
        assert_eq!(names(temp.path()), ["tasks.json"]);
    }

    #[test]
    fn takes_over_a_lock_left_by_a_crash() {
        let temp = temp_dir();
        let file = temp.path().join("tasks.json");
        write(&file, "one", None).unwrap();
        // The crashed program's handle is closed: Windows can refuse to replace a file that is still open.
        let held = File::create(temp.path().join(".tasks.json.lock")).unwrap();
        held.set_modified(SystemTime::now() - Duration::from_secs(60)).unwrap();
        drop(held);
        assert!(matches!(write(&file, "two", Some(&version_of("one"))).unwrap(), Saved::Version(_)));
        assert_eq!(names(temp.path()), ["tasks.json"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_file_stays_a_symlink() {
        let temp = temp_dir();
        let (real, file) = (temp.path().join("real.json"), temp.path().join("tasks.json"));
        fs::write(&real, "one").unwrap();
        std::os::unix::fs::symlink(&real, &file).unwrap();
        assert!(matches!(write(&file, "two", Some(&version_of("one"))).unwrap(), Saved::Version(_)));
        assert!(fs::symlink_metadata(&file).unwrap().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "two");
    }

    #[test]
    fn a_copy_never_replaces_another() {
        let temp = temp_dir();
        let file = temp.path().join("tasks.json");
        assert_eq!(write_copy(&file, "A", "copy-1").unwrap(), "tasks.copy-1.json");
        assert_eq!(write_copy(&file, "B", "copy-1").unwrap(), "tasks.copy-1-2.json");
        assert_eq!(fs::read_to_string(temp.path().join("tasks.copy-1.json")).unwrap(), "A");
    }
}
