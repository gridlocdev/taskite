//! Workspaces and attached files on disk (PRD §4.8, §14.1), laid out as `packages/node-files` lays them out. Every path
//! is built from an id checked here first, so nothing the page sends can name a file outside the data folder.

use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::data_file;

/// The largest file that can be attached.
const MAX_ATTACHMENT: usize = 25 * 1024 * 1024;
/// How old a file no task names must be before it is deleted.
const UNUSED: Duration = Duration::from_secs(24 * 60 * 60);
/// The newest `tasks.json` this Taskite reads. A newer file may name attachments some other way.
const FORMAT_VERSION: f64 = 1.0;
/// The largest whole number a page can count to.
const MAX_STAMP: u64 = (1 << 53) - 1;

/// Whether `id` is a lower-case UUID: the only names attachments and other workspaces have.
fn is_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => matches!(b, b'0'..=b'9' | b'a'..=b'f'),
        })
}

fn invalid(message: String) -> io::Error {
    io::Error::new(ErrorKind::InvalidInput, message)
}

/// The data folder: `tasks.json` for the workspace `main`, `workspaces/<id>/tasks.json` for the others.
pub struct Workspaces(pub PathBuf);

impl Workspaces {
    pub fn list_file(&self) -> PathBuf {
        self.0.join("workspaces.json")
    }

    fn folder(&self, id: &str) -> io::Result<PathBuf> {
        match id {
            "main" => Ok(self.0.clone()),
            id if is_uuid(id) => Ok(self.0.join("workspaces").join(id)),
            _ => Err(invalid(format!("Not a workspace id: {id}"))),
        }
    }

    pub fn data_file(&self, id: &str) -> io::Result<PathBuf> {
        Ok(self.folder(id)?.join("tasks.json"))
    }

    fn attachments(&self, workspace: &str) -> io::Result<PathBuf> {
        Ok(self.folder(workspace)?.join("attachments"))
    }

    fn attachment(&self, workspace: &str, id: &str) -> io::Result<PathBuf> {
        if !is_uuid(id) {
            return Err(invalid(format!("Not an attachment id: {id}")));
        }
        Ok(self.attachments(workspace)?.join(id))
    }

    /// Writes an attachment once: false when its id already has a file.
    pub fn put_attachment(&self, workspace: &str, id: &str, bytes: &[u8]) -> io::Result<bool> {
        let file = self.attachment(workspace, id)?;
        if bytes.len() > MAX_ATTACHMENT {
            return Err(invalid("The file is too large to attach.".into()));
        }
        data_file::write_once(&file, bytes)
    }

    /// An attachment's bytes, or None when there is no such file.
    pub fn attachment_bytes(&self, workspace: &str, id: &str) -> io::Result<Option<Vec<u8>>> {
        match fs::read(self.attachment(workspace, id)?) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            read => read.map(Some),
        }
    }

    /// Deletes the attachments over a day old that no task names, the Trash included, and says how many. When the
    /// tasks file is missing or can't be read, it deletes nothing.
    pub fn remove_unused_attachments(&self, workspace: &str, now: SystemTime) -> io::Result<usize> {
        let folder = self.attachments(workspace)?;
        let entries = match fs::read_dir(&folder) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(0),
            entries => entries?,
        };
        let old = entries.flatten().filter(|entry| {
            let changed = entry.metadata().ok().filter(|m| m.is_file()).and_then(|m| m.modified().ok());
            changed.and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age > UNUSED)
        });
        let names: Vec<String> =
            old.filter_map(|e| e.file_name().into_string().ok()).filter(|n| is_uuid(n)).collect();
        // Read after the folder, so a file attached meanwhile is either too new or already named.
        let text = data_file::read(&self.data_file(workspace)?)?.text;
        let Some(used) = text.as_deref().and_then(named_attachments) else { return Ok(0) };
        let mut removed = 0;
        for name in names.iter().filter(|name| !used.contains(*name)) {
            fs::remove_file(folder.join(name))?;
            removed += 1;
        }
        Ok(removed)
    }

    /// Where a workspace lives, and where it goes when it is deleted (PRD §14.3). `main` can't be.
    fn places(&self, id: &str, stamp: u64) -> io::Result<(PathBuf, PathBuf)> {
        if !is_uuid(id) || stamp > MAX_STAMP {
            return Err(invalid(format!("Not a workspace that can be deleted: {id}")));
        }
        let deleted = self.0.join("workspaces").join(".deleted").join(format!("{id}-{stamp}"));
        Ok((self.folder(id)?, deleted))
    }

    /// Moves a workspace's folder out of the way. One that was never made is fine.
    pub fn delete(&self, id: &str, stamp: u64) -> io::Result<()> {
        let (live, deleted) = self.places(id, stamp)?;
        data_file::move_folder(&live, &deleted)
    }

    /// Puts back the folder `delete` moved with the same `stamp` (Undo).
    pub fn restore(&self, id: &str, stamp: u64) -> io::Result<()> {
        let (live, deleted) = self.places(id, stamp)?;
        data_file::move_folder(&deleted, &live)
    }
}

/// Every attachment id the tasks in this file name, or None when the file isn't one this Taskite can read.
fn named_attachments(text: &str) -> Option<HashSet<String>> {
    let data: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    if !data.is_object() || data["version"].as_f64().is_some_and(|v| v > FORMAT_VERSION) {
        return None;
    }
    let tasks = data["tasks"].as_array().map(Vec::as_slice).unwrap_or_default();
    let attachments = tasks.iter().filter_map(|task| task["attachments"].as_array()).flatten();
    Some(attachments.filter_map(|a| a["id"].as_str()).map(Into::into).collect())
}

/// The name of a copy kept beside the data file, from the page: what it is for and when, such as
/// `copy-2026-11-15-090507`.
pub fn is_copy_name(name: &str) -> bool {
    let stamp = name.strip_prefix("copy-").or_else(|| name.strip_prefix("corrupt-"));
    stamp
        .is_some_and(|s| !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit() || b == b'-'))
}

/// The old "Tasks" app's file, when this app has none of its own yet (PRD §3.2).
pub fn legacy_text(file: Option<&Path>) -> Option<String> {
    data_file::read(file?).ok()?.text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;
    use serde_json::json;

    const A: &str = "0b5e2a54-7f5c-4bb1-9f0e-0a4f3d1c2b3a";
    const B: &str = "1b5e2a54-7f5c-4bb1-9f0e-0a4f3d1c2b3a";

    #[test]
    fn only_ids_become_paths() {
        let files = Workspaces("/data".into());
        assert_eq!(files.data_file("main").unwrap(), Path::new("/data/tasks.json"));
        assert_eq!(files.data_file(A).unwrap(), Path::new("/data/workspaces").join(A).join("tasks.json"));
        for bad in ["", "..", "Main", "../x", "/etc", &A.to_uppercase(), &format!("{A}/..")] {
            assert!(files.data_file(bad).is_err(), "{bad}");
            assert!(files.attachment_bytes("main", bad).is_err(), "{bad}");
            assert!(files.delete(bad, 1).is_err(), "{bad}");
        }
        assert!(files.delete("main", 1).is_err());
        assert!(files.delete(A, MAX_STAMP + 1).is_err());
    }

    #[test]
    fn an_attachment_is_written_once() {
        let temp = temp_dir();
        let files = Workspaces(temp.path().into());
        assert_eq!(files.attachment_bytes(A, B).unwrap(), None);
        assert!(files.put_attachment(A, B, b"first").unwrap());
        assert!(!files.put_attachment(A, B, b"second").unwrap());
        assert_eq!(files.attachment_bytes(A, B).unwrap().unwrap(), b"first");
        assert!(files.put_attachment(A, A, &vec![0; MAX_ATTACHMENT + 1]).is_err());
        let folder = temp.path().join("workspaces").join(A).join("attachments");
        assert_eq!(fs::read_dir(folder).unwrap().count(), 1, "no temporary file is left");
    }

    #[test]
    fn only_old_files_no_task_names_are_deleted() {
        let temp = temp_dir();
        let files = Workspaces(temp.path().into());
        files.put_attachment("main", A, b"used").unwrap();
        files.put_attachment("main", B, b"unused").unwrap();
        fs::write(temp.path().join("attachments/notes.txt"), "not ours").unwrap();
        let now = SystemTime::now();
        let later = now + UNUSED * 2;
        let clean = |now| files.remove_unused_attachments("main", now).unwrap();
        let save = |text: &str| fs::write(temp.path().join("tasks.json"), text).unwrap();
        assert_eq!(clean(later), 0, "no tasks file");
        for unreadable in ["{", "[]", r#"{"version":2,"tasks":[]}"#] {
            save(unreadable);
            assert_eq!(clean(later), 0, "{unreadable}");
        }
        let trashed = json!({ "version": 1, "tasks": [{ "deletedAt": 5, "attachments": [{ "id": A }] }] });
        save(&format!("\u{feff}{trashed}"));
        assert_eq!(clean(now), 0, "too new");
        assert_eq!(clean(later), 1);
        assert_eq!(files.attachment_bytes("main", A).unwrap().unwrap(), b"used");
        assert_eq!(files.attachment_bytes("main", B).unwrap(), None);
        assert!(temp.path().join("attachments/notes.txt").exists());
    }

    #[test]
    fn a_deleted_workspace_comes_back() {
        let temp = temp_dir();
        let files = Workspaces(temp.path().into());
        files.delete(A, 7).unwrap();
        data_file::write(&files.data_file(A).unwrap(), "tasks", None).unwrap();
        files.delete(A, 7).unwrap();
        assert!(!files.data_file(A).unwrap().exists());
        assert!(temp.path().join(format!("workspaces/.deleted/{A}-7/tasks.json")).exists());
        files.restore(A, 8).unwrap();
        assert!(!files.data_file(A).unwrap().exists(), "another deletion's stamp");
        files.restore(A, 7).unwrap();
        assert_eq!(fs::read_to_string(files.data_file(A).unwrap()).unwrap(), "tasks");
    }

    #[test]
    fn copy_names_hold_only_a_date() {
        assert!(is_copy_name("copy-2026-11-15-090507"));
        assert!(is_copy_name("corrupt-1800000000000"));
        for bad in ["copy-", "copy-../x", "other-1", "copy-1/2", ""] {
            assert!(!is_copy_name(bad), "{bad}");
        }
    }
}
