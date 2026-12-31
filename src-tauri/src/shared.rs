// The progress shared with the planner mod in Minecraft. src/js/shared-progress.js keeps what the pages save
// (localStorage) in this file, and the mod reads and writes the same file when it finds the app's folder
// (SharedProgress.java of the mod). The pages merge what both have changed.
use crate::Folder;
use serde_json::{json, Map, Value};
use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;

pub const FILE: &str = "shared-progress.json";

/// { changed, by, data }, or { changed: 0, data: null } while nothing has been saved.
pub fn read(folder: &Folder) -> Value {
    folder
        .read_json(FILE)
        .filter(|saved| saved["changed"].is_u64() && saved["data"].is_object())
        .unwrap_or_else(|| json!({ "changed": 0, "data": null }))
}

/// Returns the number of the new save. It is always higher than the last one, even if a clock is behind.
pub fn write(folder: &Folder, data: Map<String, Value>, by: &str) -> Result<u64, String> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64);
    let changed = now.max(read(folder)["changed"].as_u64().unwrap_or(0) + 1);
    // A file of its own first, so that the mod never reads half of it. The game writes to one of its own as well.
    let next = folder.file(&format!("{FILE}.{}", std::process::id()));
    fs::write(&next, json!({ "changed": changed, "by": by, "data": data }).to_string()).map_err(|error| error.to_string())?;
    fs::rename(&next, folder.file(FILE)).map_err(|error| {
        let _ = fs::remove_file(&next);
        error.to_string()
    })?;
    Ok(changed)
}

/// The number of the save in the file. The page asks every few seconds, and the file can hold a whole background picture,
/// so it is only read again when it is another one.
fn last_change(folder: &Folder) -> u64 {
    static LAST: Mutex<Option<(PathBuf, SystemTime, u64, u64)>> = Mutex::new(None);
    let file = folder.file(FILE);
    let Ok((time, size)) = fs::metadata(&file).and_then(|about| Ok((about.modified()?, about.len()))) else { return 0 };
    let mut last = LAST.lock().unwrap();
    if let Some((_, _, _, changed)) = last.as_ref().filter(|(path, at, length, _)| (path, at, length) == (&file, &time, &size)) {
        return *changed;
    }
    let changed = read(folder)["changed"].as_u64().unwrap_or(0);
    *last = Some((file, time, size, changed));
    changed
}

/// Fails with "newer" if the file is not the save anymore that the page has merged its own changes with.
fn write_after(folder: &Folder, data: Map<String, Value>, after: Option<u64>) -> Result<u64, String> {
    if after.is_some_and(|after| read(folder)["changed"] != json!(after)) {
        return Err("newer".into());
    }
    write(folder, data, "app")
}

#[tauri::command]
pub fn shared_changed(folder: State<Folder>) -> u64 {
    last_change(&folder)
}

#[tauri::command]
pub fn shared_read(folder: State<Folder>) -> Value {
    read(&folder)
}

#[tauri::command]
pub fn shared_write(folder: State<Folder>, data: Map<String, Value>, after: Option<u64>) -> Result<u64, String> {
    write_after(&folder, data, after)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_save_is_newer_and_replaces_the_last() {
        let folder = Folder(std::env::temp_dir().join(format!("planner-shared-{}", std::process::id())));
        fs::create_dir_all(&folder.0).unwrap();
        assert_eq!(read(&folder), json!({ "changed": 0, "data": null }));
        assert_eq!(last_change(&folder), 0);
        let first = write(&folder, json!({ "verplent-item-sales": "{}" }).as_object().unwrap().clone(), "app").unwrap();
        assert_eq!(last_change(&folder), first);
        let second = write(&folder, json!({ "verplent-mining-planner-v2": "{\"pins\":[]}" }).as_object().unwrap().clone(), "app").unwrap();
        assert_eq!(last_change(&folder), second);
        assert!(second > first);
        let saved = read(&folder);
        assert_eq!(saved["changed"], json!(second));
        assert_eq!(saved["data"], json!({ "verplent-mining-planner-v2": "{\"pins\":[]}" }));
        assert_eq!(write_after(&folder, Map::new(), Some(first)), Err("newer".into()));
        assert_eq!(read(&folder), saved);
        assert!(write_after(&folder, Map::new(), Some(second)).unwrap() > second);
        assert_eq!(fs::read_dir(&folder.0).unwrap().count(), 1); // No file was left over.
        fs::remove_dir_all(&folder.0).unwrap();
    }
}
