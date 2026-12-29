// Keeps the planner up to date by itself. New versions are downloaded while the app is open, and the next start runs
// them. An update is usually one data file with the pages, which the app loads instead of its own. No installer and no
// new program runs, so Windows has nothing to block or ask about.
// Only a change of the app itself needs a new program: the installer on Windows, which then runs without any
// questions, or the new AppImage on Linux, which takes the place of the old one. That also happens at the next start.
use crate::{pages::Pages, players, window, Folder};
use base64::Engine;
use bytes::Bytes;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use std::{cmp::Ordering, env, fs, path::{Path, PathBuf}, process::Command, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};

const RELEASES: &str = "https://github.com/verplent/skyblock-planner/releases/";
const SETTINGS: &str = "update-settings.json";
/// A planner that stays open for days should still have the newest version at its next start.
const CHECK_AGAIN: Duration = Duration::from_secs(15 * 60);
/// The file extension of a downloaded installer or AppImage.
const PROGRAM: &str = if cfg!(windows) { "exe" } else { "AppImage" };
/// "native" in package.json. The pages of an update only fit an app with the same number.
const NATIVE: &str = env!("PLANNER_NATIVE");

// GitHub only hands out the files of an Actions run to people who are signed in, so build.yml also
// puts the newest build in a pre-release that anyone can download.
fn channel_path(channel: &str) -> &'static str {
    match channel {
        "actions" => "download/actions-build/",
        _ => "latest/download/",
    }
}

type Version = [u64; 3];

fn parse(text: &str) -> Option<Version> {
    let parts: Vec<u64> = text.split('.').map(|part| part.parse().ok()).collect::<Option<_>>()?;
    parts.try_into().ok()
}

fn compare(a: &str, b: &str) -> Ordering {
    parse(a).cmp(&parse(b))
}

/// What the settings menu shows. src/js/updates.js has a text for every status.
#[derive(Clone, Serialize)]
pub struct Status {
    status: &'static str, // off, idle, checking, latest, downloading, ready, installer or error
    current: String,
    channel: String,
    version: Option<String>,
    progress: u64,
}

#[derive(Deserialize)]
struct Latest {
    version: String,
    #[serde(default)]
    native: u64,
    #[serde(flatten)]
    pages: Package,
    installer: Option<Package>,
    appimage: Option<Package>, // Added once Linux is built too, which is a few minutes later.
}

#[derive(Clone, Deserialize)]
struct Package {
    file: String,
    size: u64,
    sha512: String,
}

pub struct Updater {
    installed: String,
    status: Mutex<Status>,
    pages: Pages,
    running: tokio::sync::Mutex<()>,
}

impl Updater {
    pub fn pages(&self) -> Pages {
        self.pages.clone()
    }
    pub fn version(&self) -> String {
        self.status.lock().unwrap().current.clone()
    }
    fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }
}

/// Running from source never updates, unless a test names an update server.
fn enabled() -> bool {
    !cfg!(debug_assertions) || env::var_os("PLANNER_UPDATE_URL").is_some()
}

fn pack(folder: &Folder, version: &str) -> PathBuf {
    folder.file("updates").join(format!("{version}.pages"))
}

fn program(folder: &Folder, version: &str) -> PathBuf {
    folder.file("updates").join(format!("{version}.{PROGRAM}"))
}

/// The downloaded versions with this file extension, the newest first.
fn downloaded(folder: &Folder, extension: &str) -> Vec<String> {
    let files = fs::read_dir(folder.file("updates")).into_iter().flatten().flatten();
    let mut versions: Vec<String> = files
        .filter_map(|file| Some(file.file_name().to_str()?.strip_suffix(extension)?.strip_suffix('.')?.to_string()))
        .filter(|version| parse(version).is_some())
        .collect();
    versions.sort_by(|a, b| compare(b, a));
    versions
}

fn load(folder: &Folder, installed: &str, version: &str) -> Result<Pages, String> {
    if version == installed {
        return Ok(Pages::built_in());
    }
    let file = pack(folder, version);
    let pages = Pages::open_file(&file);
    if pages.is_err() {
        let _ = fs::remove_file(file);
    }
    pages
}

/// Loads the newest version on this PC: the installed one, or a newer one that was downloaded.
pub fn start(folder: &Folder, installed: String) -> Updater {
    let settings = folder.read_json(SETTINGS).unwrap_or_default();
    let mut current = installed.clone();
    let mut pages = Pages::built_in();
    if enabled() {
        let mut versions = downloaded(folder, "pages");
        versions.retain(|version| compare(version, &installed).is_gt());
        // A version that the user went back from does not start again.
        let back = &settings["back"];
        if let (Some(from), Some(to)) = (back["from"].as_str(), back["to"].as_str()) {
            if versions.first().is_some_and(|first| first == from) && (to == installed || pack(folder, to).exists()) {
                versions.retain(|version| compare(version, to).is_le());
            }
        }
        for version in versions {
            match load(folder, &installed, &version) {
                Ok(found) => {
                    (current, pages) = (version, found);
                    break;
                }
                Err(error) => eprintln!("Version {version} does not start: {error}"),
            }
        }
        remove_others(folder, &current);
    }
    let channel = if settings["channel"] == "actions" { "actions" } else { "releases" };
    let status = Status {
        status: if enabled() { "idle" } else { "off" },
        current,
        channel: channel.into(),
        version: None,
        progress: 0,
    };
    Updater { installed, status: Mutex::new(status), pages, running: Default::default() }
}

/// Everything but the version in use. Windows keeps a file that is still being read; the next start removes it.
fn remove_others(folder: &Folder, keep: &str) {
    for file in fs::read_dir(folder.file("updates")).into_iter().flatten().flatten() {
        if file.path() != pack(folder, keep) {
            let _ = fs::remove_file(file.path());
        }
    }
}

fn set(app: &AppHandle, change: impl FnOnce(&mut Status)) {
    let status = {
        let updater = app.state::<Updater>();
        let mut status = updater.status.lock().unwrap();
        change(&mut status);
        status.clone()
    };
    let _ = app.emit_to(window::LABEL, "update-state", status);
}

fn write_settings(app: &AppHandle, change: Value) {
    let folder = app.state::<Folder>();
    let mut settings = folder.read_json(SETTINGS).filter(Value::is_object).unwrap_or_else(|| json!({}));
    for (name, value) in change.as_object().unwrap() {
        settings[name] = value.clone();
    }
    folder.write_json(SETTINGS, &settings);
}

async fn fetch(app: &AppHandle, file: &str) -> Result<reqwest::Response, String> {
    let feeds = env::var("PLANNER_UPDATE_URL").unwrap_or_else(|_| RELEASES.into());
    let feed = channel_path(&app.state::<Updater>().status().channel);
    let answer = players::client().get(format!("{feeds}{feed}{file}")).send().await;
    answer.and_then(|answer| answer.error_for_status()).map_err(|error| error.to_string())
}

async fn download(app: &AppHandle, package: &Package, version: &str) -> Result<Bytes, String> {
    set(app, |status| (status.status, status.version, status.progress) = ("downloading", Some(version.into()), 0));
    let mut parts = fetch(app, &package.file).await?.bytes_stream();
    let mut data = Vec::with_capacity(package.size.min(100_000_000) as usize);
    while let Some(part) = parts.next().await {
        data.extend_from_slice(&part.map_err(|error| error.to_string())?);
        let progress = (data.len() as u64 * 100 / package.size.max(1)).min(100);
        if progress != app.state::<Updater>().status().progress {
            set(app, |status| status.progress = progress);
        }
    }
    let hash = base64::engine::general_purpose::STANDARD.encode(Sha512::digest(&data));
    if hash != package.sha512 {
        return Err("The download is damaged".into());
    }
    Ok(data.into())
}

/// Renamed only once complete, so that the next start never sees half a file.
fn save(file: &Path, data: &[u8]) -> Result<(), String> {
    let part = file.with_extension("part");
    let write = || {
        fs::create_dir_all(file.parent().unwrap())?;
        fs::write(&part, data)?;
        fs::rename(&part, file)
    };
    write().map_err(|error: std::io::Error| error.to_string())
}

async fn check(app: &AppHandle) -> Result<(), String> {
    set(app, |status| status.status = "checking");
    let latest: Latest = fetch(app, "update.json").await?.json().await.map_err(|error| error.to_string())?;
    let files = [Some(&latest.pages), latest.installer.as_ref(), latest.appimage.as_ref()];
    if parse(&latest.version).is_none() || files.iter().flatten().any(|package| package.file.contains(['/', '\\'])) {
        return Err("update.json is not valid".into());
    }
    let updater = app.state::<Updater>();
    let folder = app.state::<Folder>();
    let Status { current, channel, .. } = updater.status();
    // Someone who leaves the Actions builds goes back to the latest release, which can be older.
    let back = channel == "releases" && compare(&current, &latest.version).is_gt();
    // Builds the user no longer wants, downloaded but never started. The next start would run them.
    for version in downloaded(&folder, "pages") {
        if version != current && compare(&version, &latest.version).is_gt() {
            let _ = fs::remove_file(pack(&folder, &version));
        }
    }
    // The same goes for a program, and only the newest one is needed.
    for version in downloaded(&folder, PROGRAM) {
        if version != latest.version {
            let _ = fs::remove_file(program(&folder, &version));
        }
    }
    if !back && !compare(&latest.version, &current).is_gt() {
        set(app, |status| (status.status, status.version) = ("latest", None));
        return Ok(());
    }
    // After going back, start() skips the newer version that is still there.
    let settings = json!({ "back": if back { json!({ "from": current, "to": latest.version }) } else { Value::Null } });
    // A change of the app itself is part of the .exe, so that rare update does need the installer. So does
    // going back to before the installed version.
    if latest.native.to_string() != NATIVE || compare(&updater.installed, &latest.version).is_gt() {
        let appimage = env::var_os("APPIMAGE").is_some();
        if appimage && latest.appimage.is_none() {
            set(app, |status| (status.status, status.version) = ("latest", None)); // It is not out for Linux yet.
            return Ok(());
        }
        // If it was installed before and this is still the old version, something on this PC stops it. The user can
        // then download it from the browser.
        let tried = folder.read_json(SETTINGS).is_some_and(|settings| settings["tried"] == latest.version.as_str());
        let package = if cfg!(windows) { latest.installer } else { latest.appimage.filter(|_| appimage) };
        let Some(package) = package.filter(|_| !tried) else {
            set(app, |status| (status.status, status.version) = ("installer", Some(latest.version)));
            return Ok(());
        };
        let file = program(&folder, &latest.version);
        if !file.exists() {
            let data = download(app, &package, &latest.version).await?;
            save(&file, &data)?;
        }
        write_settings(app, settings);
        set(app, |status| (status.status, status.version) = ("ready", Some(latest.version)));
        return Ok(());
    }
    let file = pack(&folder, &latest.version);
    if latest.version != updater.installed && !file.exists() {
        let data = download(app, &latest.pages, &latest.version).await?;
        Pages::open(data.clone())?;
        save(&file, &data)?;
    }
    write_settings(app, settings);
    set(app, |status| (status.status, status.version) = ("ready", Some(latest.version)));
    Ok(())
}

async fn run(app: &AppHandle) {
    let updater = app.state::<Updater>();
    let Ok(_guard) = updater.running.try_lock() else {
        drop(updater.running.lock().await); // The check that is running already will do.
        return;
    };
    if let Err(error) = check(app).await {
        eprintln!("Update failed: {error}");
        set(app, |status| status.status = "error");
    }
}

/// Looks for a new version now and again and again, for as long as the app is open.
pub fn check_in_background(app: &AppHandle) {
    if enabled() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                run(&app).await;
                tokio::time::sleep(CHECK_AGAIN).await;
            }
        });
    }
}

/// Puts a downloaded program in the place of this one. Returns if it does: this one then has to end right away, and the
/// new one starts by itself.
pub fn replace(folder: &Folder, installed: &str) -> bool {
    if !enabled() {
        return false;
    }
    let mut settings = folder.read_json(SETTINGS).filter(Value::is_object).unwrap_or_else(|| json!({}));
    if settings["tried"] == installed {
        settings["tried"] = Value::Null; // It worked, so it also works after going back and forth between the channels.
        folder.write_json(SETTINGS, &settings);
    }
    let Some(version) = downloaded(folder, PROGRAM).into_iter().find(|version| version != installed) else { return false };
    if settings["tried"] == version.as_str() {
        return false; // It did not work last time.
    }
    settings["tried"] = version.as_str().into();
    folder.write_json(SETTINGS, &settings);
    // Without this note, a program that can't be replaced would be tried at every start, and the app never open.
    if folder.read_json(SETTINGS).is_none_or(|saved| saved["tried"] != version.as_str()) {
        return false;
    }
    let result = replace_program(&program(folder, &version));
    if let Err(error) = &result {
        eprintln!("Version {version} is not installed: {error}");
    }
    result.is_ok()
}

#[tauri::command]
pub fn update_state(updater: State<Updater>) -> Status {
    updater.status()
}

/// Runs the installer, which waits for the app to close and then starts the new version.
#[cfg(windows)]
fn replace_program(new: &Path) -> std::io::Result<()> {
    let mut installer = Command::new(new);
    installer.args(["/S", "/UPDATE", "/R"]);
    if env::args().len() > 1 {
        installer.arg("/ARGS").args(env::args().skip(1)); // Start it again in the same way. Has to be the last one.
    }
    installer.spawn().map(drop)
}

/// Puts the new AppImage in the place of this one, and starts it once the app is closed.
#[cfg(not(windows))]
fn replace_program(new: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let file = PathBuf::from(env::var_os("APPIMAGE").ok_or(std::io::ErrorKind::NotFound)?);
    let part = file.with_extension("part");
    fs::copy(new, &part)?; // It can be on another disk, where it can't be moved to.
    fs::set_permissions(&part, fs::Permissions::from_mode(0o755))?;
    fs::rename(&part, &file)?;
    // Only one planner can run at a time, so the new one has to wait for the end of this one.
    // install-linux.sh can start the app through a file of its own, which then runs it on the system's WebKit.
    let again = env::var_os("PLANNER_LAUNCHER").map_or(file, PathBuf::from);
    let mut start = Command::new("sh");
    start.args(["-c", r#"while kill -0 "$0" 2>/dev/null; do sleep 0.1; done; exec "$@""#, &std::process::id().to_string()]);
    start.arg(again).args(env::args().skip(1));
    for name in ["APPIMAGE", "APPDIR", "ARGV0", "OWD", "PLANNER_LAUNCHER"] {
        start.env_remove(name); // These describe the old AppImage.
    }
    start.spawn().map(drop)
}

#[tauri::command]
pub async fn update_channel(app: AppHandle, channel: String) {
    if !enabled() || !["releases", "actions"].contains(&channel.as_str()) {
        return;
    }
    write_settings(&app, json!({ "channel": channel, "back": null }));
    // A check that is still running belongs to the old choice.
    drop(app.state::<Updater>().running.lock().await);
    set(&app, |status| status.channel = channel);
    run(&app).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_compared_by_number() {
        assert!(compare("9.0.10", "9.0.9").is_gt());
        assert!(compare("9.1.0", "9.0.99").is_gt());
        assert!(parse("9.0").is_none() && parse("9.0.x").is_none());
    }
}
