mod agent;
mod commands;
mod db;
mod ollama;
mod search;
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
            let runtime = agent::Runtime::new(events, db, data_dir.join("workspace"));
            app.manage(runtime);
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
            commands::regenerate,
            commands::stop_run,
            commands::respond_approval,
            commands::runtime_state,
            commands::export_chat,
            commands::read_attachment,
            commands::workspace_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hearth");
}
