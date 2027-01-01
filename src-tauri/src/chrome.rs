//! What is around the workspace: who draws the window's frame, the colour behind the page
//! and the window buttons. The page runs to the top edge on every system. macOS lays its
//! real buttons over it, Windows and floating Linux desktops get buttons drawn by the page,
//! and tiling compositors keep managing the window themselves.
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};
use tauri::{window::Color, AppHandle, Manager, WebviewWindow, WebviewWindowBuilder, Wry};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Frame {
    /// The system's own buttons lie over the page (macOS).
    Overlay,
    /// The page draws the buttons and moves the window.
    Page,
    /// The compositor places and closes windows; nothing is drawn.
    Compositor,
}

/// Compositors and window managers that tile: no title bar there, as in their other apps.
const TILING: [&str; 16] = [
    "hyprland",
    "sway",
    "swayfx",
    "scroll",
    "niri",
    "river",
    "dwl",
    "mango",
    "i3",
    "bspwm",
    "dwm",
    "awesome",
    "qtile",
    "xmonad",
    "leftwm",
    "herbstluftwm",
];

impl Frame {
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            return Self::Overlay;
        }
        if cfg!(target_os = "linux") {
            return Self::on_linux(&std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default());
        }
        Self::Page
    }
    fn on_linux(desktop: &str) -> Self {
        let tiles = desktop
            .split(':')
            .any(|name| TILING.contains(&name.trim().to_ascii_lowercase().as_str()));
        if tiles {
            Self::Compositor
        } else {
            Self::Page
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Overlay => "overlay",
            Self::Page => "page",
            Self::Compositor => "compositor",
        }
    }
}

/// The frame colour of the theme the page shows.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Look {
    color: [u8; 3],
    dark: bool,
}
impl Look {
    const LIGHT: Self = Self {
        color: [0xf1, 0xf2, 0xf4],
        dark: false,
    };
    const DARK: Self = Self {
        color: [0x0e, 0x0f, 0x11],
        dark: true,
    };
    fn parse(color: &str, dark: bool) -> Option<Self> {
        let hex = color.strip_prefix('#')?;
        if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let part = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok();
        Some(Self {
            color: [part(0)?, part(2)?, part(4)?],
            dark,
        })
    }
    fn hex(self) -> String {
        let [red, green, blue] = self.color;
        format!("#{red:02x}{green:02x}{blue:02x}")
    }
    fn color(self) -> Color {
        let [red, green, blue] = self.color;
        Color(red, green, blue, 255)
    }
}

/// The look of the last time, so that a window never flashes another colour while it opens.
pub struct Appearance {
    path: PathBuf,
    look: Mutex<Option<Look>>,
}
impl Appearance {
    pub fn load(path: PathBuf) -> Self {
        let look = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        Self {
            path,
            look: Mutex::new(look),
        }
    }
    fn look(&self) -> Option<Look> {
        *self.look.lock().unwrap()
    }
    /// Whether the look is another one than before. It is only a preference: a full disk or a
    /// read-only folder must not get in the way of the workspace.
    fn remember(&self, look: Look) -> bool {
        let mut current = self.look.lock().unwrap();
        if *current == Some(look) {
            return false;
        }
        *current = Some(look);
        if let Ok(bytes) = serde_json::to_vec(&look) {
            let _ = std::fs::write(&self.path, bytes);
        }
        true
    }
}

/// The frame and colours every Trestl window starts with.
pub fn dress<'a>(
    app: &AppHandle,
    builder: WebviewWindowBuilder<'a, Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let frame = Frame::current();
    let look = app.state::<Appearance>().look();
    let known = serde_json::json!({
        "frame": frame.name(),
        "look": look.map(|look| serde_json::json!({"color": look.hex(), "dark": look.dark})),
    });
    let builder = builder.initialization_script(format!(
        "Object.defineProperty(window, '__TRESTL_WINDOW__', {{ value: {known} }});\n{}",
        include_str!("page.js")
    ));
    let builder = match look {
        Some(look) => builder.background_color(look.color()),
        None => builder,
    };
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(frame == Frame::Compositor);
    builder
}

/// On the first start nothing is remembered yet, so the window follows the system.
pub fn follow_system(window: &WebviewWindow) {
    if window.state::<Appearance>().look().is_none() {
        let look = match window.theme() {
            Ok(tauri::Theme::Dark) => Look::DARK,
            _ => Look::LIGHT,
        };
        let _ = window.set_background_color(Some(look.color()));
    }
}

/// The page's maximize button shows whether the window fills the screen. In full screen macOS
/// takes its buttons away, and the page needs no room for them.
pub fn tell_size(window: &WebviewWindow) {
    if Frame::current() != Frame::Compositor {
        let size = serde_json::json!({
            "maximized": window.is_maximized().unwrap_or(false),
            "fullscreen": window.is_fullscreen().unwrap_or(false),
        });
        let _ = window.eval(format!(
            "window.dispatchEvent(new CustomEvent('trestl:window', {{ detail: {size} }}))"
        ));
    }
}

/// The workspace shows another theme.
#[tauri::command]
pub fn window_look(window: WebviewWindow, color: String, dark: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the workspace chooses the window's colour".into());
    }
    let look = Look::parse(&color, dark).ok_or("Expected a colour such as #f1f2f4")?;
    if window.state::<Appearance>().remember(look) {
        window
            .set_background_color(Some(look.color()))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// The window buttons the page draws, and the two app commands that only macOS has a menu
/// bar for. Every action is fixed here; the page cannot name a path, address or program.
#[tauri::command]
pub async fn window_action(window: WebviewWindow, action: String) -> Result<(), String> {
    let done = match (window.label(), action.as_str()) {
        ("main", "minimize") => window.minimize(),
        ("main", "maximize") if window.is_maximized().unwrap_or(false) => window.unmaximize(),
        ("main", "maximize") => window.maximize(),
        ("main", "close") => window.close(),
        ("main", "updates") => {
            crate::updates::show(window.app_handle());
            Ok(())
        }
        ("main", "data") => {
            crate::open_data_folder(window.app_handle());
            Ok(())
        }
        _ => return Err("Unknown window action".into()),
    };
    done.map_err(|error| error.to_string())
}

/// The largest size up to the preferred one that fits beside the system's panels. Small
/// laptops would otherwise open a window that reaches below the screen.
pub fn fitting_size(app: &AppHandle, (width, height): (f64, f64)) -> (f64, f64) {
    let Ok(Some(screen)) = app.primary_monitor() else {
        return (width, height);
    };
    let area = screen
        .work_area()
        .size
        .to_logical::<f64>(screen.scale_factor());
    fit((width, height), (area.width, area.height))
}
fn fit((width, height): (f64, f64), (available, tall): (f64, f64)) -> (f64, f64) {
    // Some desktops know the size of a screen only after the first window.
    if available < 400.0 || tall < 300.0 {
        return (width, height);
    }
    (width.min(available * 0.94), height.min(tall * 0.92))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiling_compositors_keep_their_own_frame() {
        for desktop in ["Hyprland", "sway", "sway:wlroots", "i3", "niri"] {
            assert_eq!(Frame::on_linux(desktop), Frame::Compositor, "{desktop}");
        }
        for desktop in ["GNOME", "ubuntu:GNOME", "KDE", "XFCE", "X-Cinnamon", ""] {
            assert_eq!(Frame::on_linux(desktop), Frame::Page, "{desktop}");
        }
    }

    #[test]
    fn only_plain_hex_colours_are_accepted() {
        let look = Look::parse("#0E0f11", true).unwrap();
        assert_eq!(look, Look::DARK);
        assert_eq!(look.hex(), "#0e0f11");
        for wrong in [
            "",
            "#",
            "0e0f11",
            "#0e0f1",
            "#0e0f1100",
            "red",
            "#+1+1+1",
            "#ééé",
        ] {
            assert_eq!(Look::parse(wrong, true), None, "{wrong}");
        }
    }

    #[test]
    fn the_look_survives_a_restart_and_a_damaged_file() {
        let path = std::env::temp_dir().join(format!("trestl-look-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let first = Appearance::load(path.clone());
        assert_eq!(first.look(), None);
        assert!(first.remember(Look::DARK));
        assert!(!first.remember(Look::DARK));
        assert_eq!(Appearance::load(path.clone()).look(), Some(Look::DARK));
        std::fs::write(&path, "{").unwrap();
        assert_eq!(Appearance::load(path.clone()).look(), None);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn windows_fit_small_screens_and_keep_their_size_on_large_ones() {
        assert_eq!(fit((1320.0, 860.0), (2560.0, 1400.0)), (1320.0, 860.0));
        let (width, height) = fit((1320.0, 860.0), (1366.0, 728.0));
        assert!(width < 1300.0 && height < 680.0);
        assert_eq!(fit((1320.0, 860.0), (0.0, 0.0)), (1320.0, 860.0));
    }
}
