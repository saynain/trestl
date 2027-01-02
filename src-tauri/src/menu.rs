//! The macOS menu bar. Windows and Linux have no menu bar: the same commands are in the
//! page's account menu and its keyboard shortcuts. What is about the workspace is done by
//! the page, which receives the item's name (src/lib/desktop-window.ts).
use tauri::{
    menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    AppHandle, Manager, Wry,
};

const PAGE: &str = "page:";

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, title: &str, key: &str| {
        let item = MenuItemBuilder::with_id(id, title);
        if key.is_empty() {
            item.build(app)
        } else {
            item.accelerator(key).build(app)
        }
    };
    let trestl = SubmenuBuilder::new(app, "Trestl")
        .about_with_text("About Trestl", None)
        .item(&item("updates", "Check for Updates…", "")?)
        .separator()
        .item(&item("page:settings", "Settings…", "CmdOrCtrl+Comma")?)
        .item(&item("data", "Open Data Folder", "")?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit_with_text("Quit Trestl")
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&item("page:create", "New Item…", "CmdOrCtrl+N")?)
        .separator()
        .close_window()
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("page:sidebar", "Show or Hide Sidebar", "")?)
        .item(&item("reload", "Reload", "CmdOrCtrl+R")?)
        .separator()
        .fullscreen()
        .build()?;
    let go = SubmenuBuilder::new(app, "Go")
        .item(&item("page:search", "Search…", "CmdOrCtrl+K")?)
        .separator()
        .item(&item("page:home", "Home", "CmdOrCtrl+1")?)
        .item(&item("page:inbox", "Inbox", "CmdOrCtrl+2")?)
        .item(&item("page:myWork", "My Work", "CmdOrCtrl+3")?)
        .item(&item("page:projects", "All Projects", "CmdOrCtrl+4")?)
        .build()?;
    let window = SubmenuBuilder::with_id(app, tauri::menu::WINDOW_SUBMENU_ID, "Window")
        .minimize()
        .maximize()
        .separator()
        .bring_all_to_front()
        .build()?;
    let help = SubmenuBuilder::with_id(app, tauri::menu::HELP_SUBMENU_ID, "Help")
        .item(&item("guide", "Trestl Documentation", "")?)
        .item(&item("page:help", "Keyboard Shortcuts", "CmdOrCtrl+Slash")?)
        .build()?;
    MenuBuilder::new(app)
        .items(&[&trestl, &file, &edit, &view, &go, &window, &help])
        .build()
}

pub fn chosen(app: &AppHandle, id: &str) {
    match id {
        "updates" => crate::updates::show(app),
        "data" => crate::open_data_folder(app),
        "guide" => {
            let _ = open::that_detached("https://trestl.dev/docs/");
        }
        _ => {
            let Some(window) = app.get_webview_window("main") else {
                return;
            };
            if id == "reload" {
                let _ = window.eval("window.location.reload()");
            } else if let Some(action) = id.strip_prefix(PAGE) {
                let _ = window.set_focus();
                let _ = window.eval(format!(
                    "window.dispatchEvent(new CustomEvent('trestl:menu', {{ detail: {} }}))",
                    serde_json::Value::from(action)
                ));
            }
        }
    }
}
