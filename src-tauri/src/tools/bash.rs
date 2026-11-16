use super::{ToolContext, ToolOutput, arg_str, arg_u64};
use serde_json::{Value, json};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

/// Upper bound on any command's runtime, even if the model asks for more.
const MAX_TIMEOUT_SECS: u64 = 600;

/// Resolves the user's login shell so commands see their usual PATH (nvm, cargo, brew…).
fn shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
}

pub async fn run(args: &Value, ctx: &ToolContext) -> ToolOutput {
    let command = try_arg!(arg_str(args, "command")).to_string();
    let timeout_secs = arg_u64(args, "timeout_secs").unwrap_or(ctx.bash_timeout_secs).clamp(1, MAX_TIMEOUT_SECS);

    if !ctx.root.is_dir() {
        return ToolOutput::error(format!("Working directory {} does not exist", ctx.root.display()));
    }

    let child = Command::new(shell())
        .arg("-lc")
        .arg(&command)
        .current_dir(&ctx.root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let child = match child {
        Ok(c) => c,
        Err(e) => return ToolOutput::error(format!("Failed to start shell: {e}")),
    };

    let result = tokio::select! {
        _ = ctx.cancel.cancelled() => return ToolOutput::error("Command cancelled by user"),
        r = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output()) => r,
    };
    let output = match result {
        Ok(Ok(o)) => o,
        Ok(Err(e)) => return ToolOutput::error(format!("Command failed: {e}")),
        Err(_) => return ToolOutput::error(format!("Command timed out after {timeout_secs}s")),
    };

    let mut text = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&stderr);
    }
    let exit_code = output.status.code().unwrap_or(-1);
    let for_model = if text.trim().is_empty() {
        format!("(no output, exit code {exit_code})")
    } else {
        format!("{text}\n[exit code {exit_code}]")
    };
    let mut out = ToolOutput::ok(for_model, json!({ "command": command, "exitCode": exit_code }));
    out.meta["output"] = json!(super::truncate(text));
    if exit_code != 0 {
        out.meta["status"] = json!("failed");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_util::sync::CancellationToken;

    fn ctx() -> ToolContext {
        ToolContext {
            root: std::env::temp_dir(),
            bash_timeout_secs: 5,
            search_provider: String::new(),
            searxng_url: String::new(),
            cancel: CancellationToken::new(),
        }
    }

    #[tokio::test]
    async fn captures_output_and_exit_code() {
        let out = run(&json!({ "command": "echo hi && echo err 1>&2 && exit 3" }), &ctx()).await;
        assert_eq!(out.meta["exitCode"], 3);
        assert_eq!(out.meta["status"], "failed");
        assert!(out.content.contains("hi") && out.content.contains("err"));
    }

    #[tokio::test]
    async fn enforces_timeout() {
        let out = run(&json!({ "command": "sleep 5", "timeout_secs": 1 }), &ctx()).await;
        assert!(out.content.contains("timed out"));
    }
}
