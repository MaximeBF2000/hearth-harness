mod agent;
mod agents_md;
mod browser;
mod commands;
mod db;
mod ollama;
mod search;
mod skills;
mod terminal;
mod tools;

use std::sync::Arc;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db = db::Db::open(&data_dir.join("hearth.db"))?;
            let handle = app.handle().clone();
            // Emitting only fails when the window is gone; nothing useful to do then.
            let events = Arc::new(move |event| {
                let _ = handle.emit(agent::events::AGENT_EVENT, event);
            });
            let runtime = agent::Runtime::new(events, db.clone(), data_dir.join("workspace"));

            // Browser control: install the extension's files for "Load unpacked",
            // and listen for it. The user pressing Stop in Chrome stops the run.
            if let Err(e) = browser::extension::install(&runtime.extension_dir()) {
                eprintln!("Could not install the browser extension files: {e}");
            }
            let handle = app.handle().clone();
            let rt = runtime.clone();
            runtime.browser.set_sink(Arc::new(move |event| {
                if let browser::BrowserEvent::Stopped { chat_id, .. } = &event {
                    rt.stop_run(chat_id);
                }
                let _ = handle.emit(browser::BROWSER_EVENT, event);
            }));
            let settings = db.get_settings().unwrap_or_default();
            let bridge = runtime.browser.clone();
            tauri::async_runtime::spawn(async move { bridge.configure(settings.browser_enabled, settings.browser_port).await });
            app.manage(runtime);
            app.manage(terminal::Terminals::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::ollama_status,
            commands::list_models,
            commands::list_projects,
            commands::create_project,
            commands::update_project,
            commands::delete_project,
            commands::set_project_hidden,
            commands::search_chats,
            commands::list_chats,
            commands::create_chat,
            commands::update_chat,
            commands::delete_chat,
            commands::list_messages,
            commands::send_message,
            commands::steer_message,
            commands::regenerate,
            commands::stop_run,
            commands::respond_approval,
            commands::runtime_state,
            commands::export_chat,
            commands::read_attachment,
            commands::workspace_dir,
            commands::preview_prompt,
            commands::list_skills,
            commands::list_project_files,
            commands::terminal_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            commands::browser_status,
            commands::browser_preview,
            commands::browser_session_tabs,
            commands::browser_focus_tab,
            commands::browser_take_over,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hearth");
}
