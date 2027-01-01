#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod chrome;
mod menu;
mod updates;

use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_window_state::StateFlags;

struct Service(Mutex<Option<Child>>);
impl Service {
    fn stop_for_update(&self) -> Result<(), String> {
        let mut guard = self.0.lock().unwrap();
        let child = guard
            .as_mut()
            .ok_or("The database process is unavailable")?;
        writeln!(
            child
                .stdin
                .as_mut()
                .ok_or("The database control pipe is closed")?,
            "shutdown"
        )
        .map_err(|error| error.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
                guard.take();
                return if status.success() {
                    Ok(())
                } else {
                    Err("The database did not exit cleanly".into())
                };
            }
            if Instant::now() >= deadline {
                return Err("Database shutdown timed out".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn stop(&self) {
        let mut guard = self.0.lock().unwrap();
        if let Some(mut child) = guard.take() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = writeln!(stdin, "shutdown");
            }
            let deadline = Instant::now() + Duration::from_secs(15);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    _ if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }
    }
}
impl Drop for Service {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Where the database, its key and the log are.
struct DataFolder(PathBuf);
pub fn open_data_folder(app: &AppHandle) {
    let _ = open::that_detached(&app.state::<DataFolder>().0);
}

/// A page that ships inside the application, never one from the network.
pub fn bundled(url: &tauri::Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

fn external(url: &tauri::Url) {
    if matches!(url.scheme(), "https" | "http" | "mailto") {
        let _ = open::that_detached(url.as_str());
    }
}

/// A CLI on this computer asked to sign in. The line carries no code: the main window asks
/// the person to type the code their terminal shows, so a program cannot get a one-click
/// approval. The service already limits how often it asks.
fn is_cli_login(line: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(line)
        .ok()
        .and_then(|value| value.get("cliLogin").and_then(|flag| flag.as_bool()))
        == Some(true)
}

fn show_cli_login(app: &tauri::AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.eval("window.dispatchEvent(new CustomEvent('trestl:cli-login'))");
        }
    });
}

type Failure = Box<dyn std::error::Error + Send + Sync>;

/// The pages of the main window: the bundled start page, and the workspace once it is there.
#[derive(Default)]
struct Pages {
    start: OnceLock<tauri::Url>,
    workspace: OnceLock<String>,
    stopped: AtomicBool,
}
impl Pages {
    /// Only the start page shows until the workspace is there. Going back in the history never
    /// leads to it again, unless it has to say that Trestl has stopped.
    fn shows(&self, url: &tauri::Url) -> bool {
        if bundled(url) {
            return self.workspace.get().is_none() || self.stopped.load(Ordering::Relaxed);
        }
        self.is_workspace(url)
    }
    fn is_workspace(&self, url: &tauri::Url) -> bool {
        self.workspace
            .get()
            .is_some_and(|origin| url.origin().ascii_serialization() == *origin)
    }
}

/// The window comes first, in the colours of the last time, and says that the workspace is
/// opening. The database can need a few seconds, which used to look like nothing happened.
fn start(app: &mut tauri::App) -> Result<(), Failure> {
    let data = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data)?;
    app.manage(chrome::Appearance::load(data.join("appearance.json")));
    app.manage(DataFolder(data.clone()));
    let handle = app.handle().clone();
    // Windows and Linux keep these commands in the page; a menu bar would be a second header.
    if cfg!(target_os = "macos") {
        app.set_menu(menu::build(&handle)?)?;
        app.on_menu_event(|app, event| menu::chosen(app, event.id().as_ref()));
    }
    app.manage(Pages::default());
    open_window(&handle)?;
    let log = data.join("desktop.log");
    let launched = spawn_service(&handle, data)?;
    std::thread::spawn(move || {
        let opened = launch_address(&launched, || service_ended(&handle)).and_then(|url| {
            allow_workspace(&handle, &url)?;
            let _ = handle
                .state::<Pages>()
                .workspace
                .set(url.origin().ascii_serialization());
            let window = handle
                .get_webview_window("main")
                .ok_or("The window was closed")?;
            window.navigate(url)?;
            Ok(())
        });
        match opened {
            Ok(()) => watch_service(handle),
            // Somebody closed the window before the workspace was there: that is a normal end.
            Err(_) if handle.get_webview_window("main").is_none() => {}
            Err(error) => {
                let reason = last_line(&log).unwrap_or_else(|| error.to_string());
                show_stopped(&handle, "start", &reason);
            }
        }
    });
    Ok(())
}

/// What the service said last before it ended, such as that another copy of Trestl is open.
fn last_line(log: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(log).ok()?;
    let mut lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
    let last = lines.next_back()?;
    // After a crash Node ends with its own version. The error is above it: "TypeError: …".
    let line = if last.starts_with("Node.js v") {
        let error = |line: &&str| {
            line.split([':', ' '])
                .next()
                .is_some_and(|word| word.ends_with("Error"))
        };
        lines.rfind(error).unwrap_or(last)
    } else {
        last
    };
    Some(line.chars().take(300).collect())
}

/// Say on the start page that Trestl has stopped, and why. A system dialog would need a helper
/// program on Linux, and many desktops do not have it.
fn show_stopped(app: &AppHandle, when: &str, reason: &str) {
    let pages = app.state::<Pages>();
    let (Some(window), Some(start)) = (app.get_webview_window("main"), pages.start.get()) else {
        return app.exit(1);
    };
    pages.stopped.store(true, Ordering::Relaxed);
    let mut page = start.clone();
    page.query_pairs_mut()
        .append_pair("stopped", when)
        .append_pair("reason", reason);
    if window.navigate(page).is_err() {
        app.exit(1);
    }
}

/// Start the bundled server. Its first line of output is the address to open.
fn spawn_service(
    app: &AppHandle,
    data: PathBuf,
) -> Result<mpsc::Receiver<std::io::Result<String>>, Failure> {
    let resources = app.path().resource_dir()?.join("resources");
    // Windows gives this as \\?\C:\…, and Node cannot start a script from such a path.
    let resources = dunce::simplified(&resources).to_path_buf();
    // Tauri places externalBin beside the application executable on all desktop targets.
    let executable = std::env::current_exe()?
        .parent()
        .unwrap()
        .join(if cfg!(windows) {
            "trestl-node.exe"
        } else {
            "trestl-node"
        });
    let log = std::fs::File::create(data.join("desktop.log"))?;
    let mut command = Command::new(executable);
    command
        .arg(resources.join("server.cjs"))
        .current_dir(&data)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log);
    // Retain only OS runtime paths. No NODE_OPTIONS, hosted DB, or proxy-auth inheritance.
    for name in [
        "HOME",
        "USERPROFILE",
        "SYSTEMROOT",
        "WINDIR",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LOCALAPPDATA",
        "APPDATA",
        "LANG",
        "LC_ALL",
    ] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    let stdout = child.stdout.take().unwrap();
    let service = Service(Mutex::new(Some(child)));
    writeln!(
        service
            .0
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .stdin
            .as_mut()
            .unwrap(),
        "{}",
        serde_json::json!({"dataDir": data, "resources": resources})
    )?;
    app.manage(service);
    let (tx, rx) = mpsc::channel();
    let shell = app.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let result = reader.read_line(&mut line).map(|_| line);
        let _ = tx.send(result);
        // Later lines only ask to show a CLI sign-in. Never log stdout: the launch line
        // above carries a credential.
        loop {
            let mut next = Vec::new();
            match reader.read_until(b'\n', &mut next) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if is_cli_login(&next) {
                        show_cli_login(&shell);
                    }
                }
            }
        }
    });
    Ok(rx)
}

/// Whether the local service is gone. Its output does not tell: on Windows the webview can hold
/// the other end open.
fn service_ended(app: &AppHandle) -> bool {
    let state = app.state::<Service>();
    let mut guard = state.0.lock().unwrap();
    guard
        .as_mut()
        .is_none_or(|child| matches!(child.try_wait(), Ok(Some(_))))
}

fn launch_address(
    launched: &mpsc::Receiver<std::io::Result<String>>,
    ended: impl Fn() -> bool,
) -> Result<tauri::Url, Failure> {
    let deadline = Instant::now() + Duration::from_secs(90);
    let line = loop {
        match launched.recv_timeout(Duration::from_millis(200)) {
            Ok(line) => break line?,
            Err(mpsc::RecvTimeoutError::Timeout) if !ended() => {
                if Instant::now() >= deadline {
                    return Err("The local database did not start in time.".into());
                }
            }
            Err(_) => return Err("The local database stopped while starting.".into()),
        }
    };
    let ready: serde_json::Value =
        serde_json::from_str(&line).map_err(|_| "The local database stopped while starting.")?;
    let url: tauri::Url = ready["url"]
        .as_str()
        .ok_or("Missing desktop launch URL")?
        .parse()?;
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none() {
        return Err("Invalid desktop launch URL".into());
    }
    Ok(url)
}

/// What the workspace's page may ask of the window, and only from its exact local origin.
/// No filesystem, process, network, or shell commands are exposed to web content.
fn allow_workspace(app: &AppHandle, url: &tauri::Url) -> Result<(), Failure> {
    let origin = url.origin();
    app.add_capability(
        tauri::ipc::CapabilityBuilder::new("window-frame")
            .local(false)
            .window("main")
            .remote(format!("{}/*", origin.ascii_serialization()))
            .permission("core:window:allow-start-dragging")
            .permission("core:window:allow-internal-toggle-maximize")
            .permission("allow-window-look")
            .permission("allow-window-action"),
    )?;
    app.add_capability(
        tauri::ipc::CapabilityBuilder::new("workspace-update-preparation")
            .local(false)
            .window("main")
            .remote(format!("{}/*", origin.ascii_serialization()))
            .permission("allow-update-prepared"),
    )?;
    app.add_capability(
        tauri::ipc::CapabilityBuilder::new("update-controls")
            .window("updates")
            .permission("allow-update-status")
            .permission("allow-update-check")
            .permission("allow-update-download")
            .permission("allow-update-install")
            .permission("allow-update-close")
            .permission("allow-update-releases")
            .permission("core:window:allow-start-dragging"),
    )?;
    Ok(())
}

fn open_window(app: &AppHandle) -> Result<(), Failure> {
    // The start page has the same buttons: a window must close even when nothing else works.
    app.add_capability(
        tauri::ipc::CapabilityBuilder::new("start-page")
            .window("main")
            .permission("core:window:allow-start-dragging")
            .permission("core:window:allow-internal-toggle-maximize")
            .permission("allow-window-action"),
    )?;
    let (navigated, popped) = (app.clone(), app.clone());
    let (width, height) = chrome::fitting_size(app, (1320.0, 860.0));
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()));
    let window = chrome::dress(app, window);
    #[cfg(target_os = "macos")]
    let window = window.traffic_light_position(tauri::LogicalPosition::new(18.0, 20.0));
    let window = window
        .title("Trestl")
        .inner_size(width, height)
        .min_inner_size(900.0, 600.0)
        // Only the first time: afterwards the window comes back where it was.
        .center()
        .on_navigation(move |url| {
            let pages = navigated.state::<Pages>();
            let shows = pages.shows(url);
            if !shows && pages.workspace.get().is_some() && !bundled(url) {
                external(url);
            }
            shows
        })
        .on_new_window(move |url, _| {
            let pages = popped.state::<Pages>();
            if pages.workspace.get().is_some() && !pages.is_workspace(&url) {
                external(&url);
            }
            NewWindowResponse::Deny
        })
        .on_download(|webview, event| {
            let notify = |url: &tauri::Url, status: &str| {
                let detail = serde_json::json!({"url": url.as_str(), "status": status});
                let _ = webview.eval(format!("window.dispatchEvent(new CustomEvent('trestl:download', {{detail: {detail}}}))"));
            };
            match event {
                DownloadEvent::Requested { destination, url } => {
                    let name = destination.file_name().unwrap_or_default().to_string_lossy().into_owned();
                    if let Some(path) = rfd::FileDialog::new().set_file_name(name).save_file() {
                        *destination = path;
                    } else {
                        notify(&url, "cancelled");
                        return false;
                    }
                }
                DownloadEvent::Finished { url, success, .. } => notify(&url, if success { "saved" } else { "failed" }),
                _ => (),
            }
            true
        })
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Finished {
                chrome::tell_size(&window);
            }
        })
        .build()?;
    let _ = app.state::<Pages>().start.set(window.url()?);
    chrome::follow_system(&window);
    let resized = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Resized(_)) {
            chrome::tell_size(&resized);
        }
    });
    Ok(())
}

/// The workspace cannot go on without its database process.
fn watch_service(app: AppHandle) {
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let state = app.state::<Service>();
        let mut guard = state.0.lock().unwrap();
        let Some(child) = guard.as_mut() else {
            break;
        };
        if let Ok(Some(_)) = child.try_wait() {
            guard.take();
            drop(guard);
            show_stopped(&app, "running", "The local database process stopped.");
            break;
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![updates::update_status, updates::update_check,
            updates::update_download, updates::update_install, updates::update_prepared,
            updates::update_close, updates::update_releases,
            chrome::window_look, chrome::window_action])
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize(); let _ = window.show(); let _ = window.set_focus();
            }
        }))
        // Who draws the frame depends on the system and its desktop, not on the last time.
        .plugin(tauri_plugin_window_state::Builder::default()
            .with_state_flags(StateFlags::all() - StateFlags::DECORATIONS - StateFlags::VISIBLE)
            .build())
        .setup(|app| {
            app.manage(updates::Updates::new(app.package_info().version.to_string()));
            if let Err(error) = start(app) {
                rfd::MessageDialog::new().set_title("Trestl could not start")
                    .set_description(format!("{error}\n\nYour data has been kept. Check desktop.log in the Trestl data folder for details."))
                    .set_level(rfd::MessageLevel::Error).show();
                return Err(error as Box<dyn std::error::Error>);
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(30)).await;
                loop {
                    updates::check(handle.clone(), true).await;
                    tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Could not initialize Trestl desktop");
    app.run(|app, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            if let Some(service) = app.try_state::<Service>() {
                service.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_shows_only_trestl() {
        let url = |value: &str| tauri::Url::parse(value).unwrap();
        let start = url("tauri://localhost/index.html");
        let pages = Pages::default();
        assert!(pages.shows(&start));
        assert!(pages.shows(&url("http://tauri.localhost/index.html")));
        assert!(!pages.shows(&url("http://127.0.0.1:4000/")));
        pages.workspace.set("http://127.0.0.1:4000".into()).unwrap();
        assert!(pages.shows(&url("http://127.0.0.1:4000/#/home")));
        for other in [
            "http://127.0.0.1:4001/",
            "http://127.0.0.1.evil.test:4000/",
            "https://127.0.0.1:4000/",
            "https://example.com/",
        ] {
            assert!(!pages.shows(&url(other)), "{other}");
        }
        assert!(!pages.shows(&start), "the start page does not come back");
        pages.stopped.store(true, Ordering::Relaxed);
        assert!(pages.shows(&start));
    }

    #[test]
    fn a_service_that_ended_is_not_waited_for() {
        // The sender stays, as when another process holds the service's output open.
        let (sender, launched) = mpsc::channel();
        let before = Instant::now();
        assert!(launch_address(&launched, || true).is_err());
        assert!(before.elapsed() < Duration::from_secs(5));
        sender
            .send(Ok(r#"{"url":"http://127.0.0.1:4000/x"}"#.into()))
            .unwrap();
        let url = launch_address(&launched, || true).unwrap();
        assert_eq!(url.port(), Some(4000), "an address that did arrive counts");
    }

    #[test]
    fn a_failed_start_repeats_what_the_service_said_last() {
        let log = std::env::temp_dir().join(format!("trestl-log-{}.log", std::process::id()));
        assert_eq!(last_line(&log), None);
        std::fs::write(&log, "one\nThis database is in use.\n\n").unwrap();
        assert_eq!(last_line(&log).unwrap(), "This database is in use.");
        let crash = "node:fs:1\n  const out;\n\nError: EISDIR: lstat 'C:'\n    at Object.x\n  errno: 1\n}\n\nNode.js v22.1.0\n";
        std::fs::write(&log, crash).unwrap();
        assert_eq!(last_line(&log).unwrap(), "Error: EISDIR: lstat 'C:'");
        std::fs::write(&log, "é".repeat(400)).unwrap();
        assert_eq!(last_line(&log).unwrap().chars().count(), 300);
        std::fs::remove_file(&log).unwrap();
    }
}
