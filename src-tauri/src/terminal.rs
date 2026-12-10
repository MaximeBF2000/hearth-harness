//! Integrated terminal: interactive shells in pseudo-terminals, rendered by
//! xterm.js in the UI. Output is streamed on `terminal-output` (base64 bytes, so
//! multi-byte characters split across reads survive), exits on `terminal-exit`.

use anyhow::{Context, Result};
use base64::Engine;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

const OUTPUT_EVENT: &str = "terminal-output";
const EXIT_EVENT: &str = "terminal-exit";
const READ_BUFFER_BYTES: usize = 16 * 1024;

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default, Clone)]
pub struct Terminals(Arc<Mutex<HashMap<String, Session>>>);

#[derive(Clone, Serialize)]
struct Output {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct Exit {
    id: String,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 }
}

fn default_shell() -> String {
    std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| {
        if cfg!(windows) { "powershell.exe".into() } else { "/bin/zsh".into() }
    })
}

impl Terminals {
    fn sessions(&self) -> std::sync::MutexGuard<'_, HashMap<String, Session>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts the user's shell in `cwd` and returns the session id.
    pub fn open(&self, app: AppHandle, cwd: &Path, cols: u16, rows: u16) -> Result<String> {
        let pair = native_pty_system().openpty(size(cols, rows)).context("Could not open a terminal")?;
        let mut cmd = CommandBuilder::new(default_shell());
        if !cfg!(windows) {
            // A login shell loads the user's PATH, which apps started from the Dock don't get.
            cmd.arg("-l");
        }
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Hearth");
        let child = pair.slave.spawn_command(cmd).context("Could not start the shell")?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        let id = crate::db::new_id();
        self.sessions().insert(id.clone(), Session { master: pair.master, writer, child });

        let (sessions, session_id) = (self.clone(), id.clone());
        std::thread::spawn(move || {
            let mut buf = vec![0u8; READ_BUFFER_BYTES];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let data = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                        let _ = app.emit(OUTPUT_EVENT, Output { id: session_id.clone(), data });
                    }
                }
            }
            sessions.sessions().remove(&session_id);
            let _ = app.emit(EXIT_EVENT, Exit { id: session_id });
        });
        Ok(id)
    }

    pub fn write(&self, id: &str, data: &str) -> Result<()> {
        let mut sessions = self.sessions();
        let session = sessions.get_mut(id).context("This terminal has exited")?;
        session.writer.write_all(data.as_bytes())?;
        session.writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<()> {
        if let Some(session) = self.sessions().get(id) {
            session.master.resize(size(cols, rows))?;
        }
        Ok(())
    }

    pub fn close(&self, id: &str) {
        if let Some(mut session) = self.sessions().remove(id) {
            let _ = session.child.kill();
        }
    }
}
