//! Where the desktop app keeps its own files (PRD §12).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// The start of the name of each headless run's profile folder in the system's temporary folder.
pub const HEADLESS_PREFIX: &str = "taskite-headless-";
/// A profile younger than this may belong to a run that is still going.
const STALE: Duration = Duration::from_secs(60 * 60);

/// The environment variables the app reads, gathered once so tests can pass their own.
pub type Env = HashMap<String, String>;

/// `--headless` or TASKITE_HEADLESS=1, for automated checks: nothing is ever shown on the owner's screen.
pub fn is_headless(args: &[String], env: &Env) -> bool {
    args.iter().any(|a| a == "--headless") || env.get("TASKITE_HEADLESS").is_some_and(|v| v == "1")
}

#[derive(Debug, PartialEq)]
pub struct DataPaths {
    /// `tasks.json`, the workspaces, the attachments and the window's place.
    pub folder: PathBuf,
    /// True for a check's own folder: the owner's tasks are never used.
    pub overridden: bool,
    /// The old "Tasks" app's file, read while Taskite has none of its own; None to skip it.
    pub legacy_file: Option<PathBuf>,
}

/// The path in an environment variable, if it holds one.
pub fn named(env: &Env, name: &str) -> Option<PathBuf> {
    let path = env.get(name).filter(|path| !path.is_empty())?;
    Some(std::path::absolute(path).unwrap_or_else(|_| PathBuf::from(path)))
}

/// Where everything is. TASKITE_USER_DATA moves it all to another folder, and a headless run without that gets a
/// fresh one from `make_temp`. The old app's file is only looked for in the real setup, or where TASKITE_LEGACY_FILE
/// points, so a check never reads someone's real tasks. `config` is the system's folder for app settings: `Taskite`
/// inside it is where the Electron versions kept theirs, and where the CLI looks.
pub fn data_paths(
    env: &Env,
    headless: bool,
    config: &Path,
    make_temp: impl FnOnce() -> PathBuf,
) -> DataPaths {
    let own = named(env, "TASKITE_USER_DATA").or_else(|| headless.then(make_temp));
    let overridden = own.is_some();
    let old = || (!overridden).then(|| config.join("Tasks").join("tasks.json"));
    DataPaths {
        folder: own.unwrap_or_else(|| config.join("Taskite")),
        overridden,
        legacy_file: named(env, "TASKITE_LEGACY_FILE").or_else(old),
    }
}

/// Removes earlier headless runs' profiles from `temp`: folders named for them that are over an hour old.
pub fn remove_stale_profiles(temp: &Path, now: SystemTime) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(temp) else { return Vec::new() };
    entries
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(HEADLESS_PREFIX))
        .filter(|e| {
            e.metadata().is_ok_and(|m| {
                m.is_dir() && m.modified().is_ok_and(|t| now.duration_since(t).is_ok_and(|age| age > STALE))
            })
        })
        .map(|e| e.path())
        .filter(|folder| std::fs::remove_dir_all(folder).is_ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> Env {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn headless_comes_from_the_flag_or_the_variable() {
        assert!(is_headless(&["taskite".into(), "--headless".into()], &env(&[])));
        assert!(is_headless(&[], &env(&[("TASKITE_HEADLESS", "1")])));
        assert!(!is_headless(&["taskite".into()], &env(&[("TASKITE_HEADLESS", "0")])));
    }

    #[test]
    fn a_check_never_uses_the_owners_files() {
        let paths = |vars, headless| {
            data_paths(&env(vars), headless, Path::new("/config"), || PathBuf::from("/temp/run"))
        };
        let own = paths(&[], false);
        assert_eq!(own.folder, Path::new("/config/Taskite"));
        assert_eq!(own.legacy_file.as_deref(), Some(Path::new("/config/Tasks/tasks.json")));
        assert!(!own.overridden);

        let check = paths(&[], true);
        assert_eq!(check, DataPaths { folder: "/temp/run".into(), overridden: true, legacy_file: None });
        // Absolute on every system: on Windows "/profile" has no drive and would gain the current one.
        let profile = std::env::temp_dir().join("profile");
        let given = paths(&[("TASKITE_USER_DATA", profile.to_str().unwrap())], false);
        assert_eq!(given, DataPaths { folder: profile, overridden: true, legacy_file: None });
    }

    #[test]
    fn a_check_may_name_an_old_file_on_purpose() {
        let temp = std::env::temp_dir();
        let (profile, old) = (temp.join("profile"), temp.join("old").join("tasks.json"));
        let vars = env(&[
            ("TASKITE_USER_DATA", profile.to_str().unwrap()),
            ("TASKITE_LEGACY_FILE", old.to_str().unwrap()),
        ]);
        let paths = data_paths(&vars, true, Path::new("/config"), || unreachable!());
        assert_eq!(paths.legacy_file, Some(old));
    }

    #[test]
    fn only_old_headless_profiles_are_removed() {
        let temp = crate::testing::temp_dir();
        let old = temp.path().join("taskite-headless-1");
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir(temp.path().join("other")).unwrap();
        assert!(remove_stale_profiles(temp.path(), SystemTime::now()).is_empty());
        let later = SystemTime::now() + STALE * 2;
        assert_eq!(remove_stale_profiles(temp.path(), later), [old]);
        assert!(temp.path().join("other").exists());
    }
}
