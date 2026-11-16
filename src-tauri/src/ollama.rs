//! Minimal Ollama HTTP client: model listing and streaming chat with tools.

use anyhow::{Result, anyhow, bail};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

const STATUS_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone)]
pub struct Ollama {
    http: reqwest::Client,
    base_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub name: String,
    pub size: u64,
    pub parameter_size: String,
    pub family: String,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OllamaToolCall {
    pub function: OllamaFunctionCall,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OllamaFunctionCall {
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OllamaMessage {
    pub role: String,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thinking: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<OllamaToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<OllamaMessage>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub think: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<Value>,
    pub options: Value,
    pub stream: bool,
}

#[derive(Deserialize)]
struct ChatChunk {
    #[serde(default)]
    message: Option<OllamaMessage>,
    #[serde(default)]
    done: bool,
    #[serde(default)]
    error: Option<String>,
}

/// The fully assembled assistant reply of one streamed chat request.
#[derive(Debug, Default)]
pub struct ChatResult {
    pub content: String,
    pub thinking: String,
    pub tool_calls: Vec<OllamaToolCall>,
    pub cancelled: bool,
}

impl Ollama {
    pub fn new(base_url: &str) -> Self {
        Self {
            http: reqwest::Client::new(),
            base_url: base_url.trim_end_matches('/').to_string(),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    pub async fn version(&self) -> Result<String> {
        let res: Value = self
            .http
            .get(self.url("/api/version"))
            .timeout(STATUS_TIMEOUT)
            .send()
            .await?
            .json()
            .await?;
        Ok(res["version"].as_str().unwrap_or_default().to_string())
    }

    pub async fn list_models(&self) -> Result<Vec<ModelInfo>> {
        let res: Value = self.http.get(self.url("/api/tags")).send().await?.json().await?;
        let entries = res["models"].as_array().cloned().unwrap_or_default();
        let lookups = entries.iter().map(|m| async move {
            let name = m["name"].as_str().unwrap_or_default().to_string();
            // Recent Ollama versions include capabilities in /api/tags; older ones need /api/show.
            let capabilities = match m.get("capabilities").and_then(Value::as_array) {
                Some(caps) => caps.iter().filter_map(|c| c.as_str().map(String::from)).collect(),
                None => self.capabilities(&name).await.unwrap_or_default(),
            };
            ModelInfo {
                size: m["size"].as_u64().unwrap_or(0),
                parameter_size: m["details"]["parameter_size"].as_str().unwrap_or_default().to_string(),
                family: m["details"]["family"].as_str().unwrap_or_default().to_string(),
                name,
                capabilities,
            }
        });
        let mut models = futures_util::future::join_all(lookups).await;
        models.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(models)
    }

    pub async fn capabilities(&self, model: &str) -> Result<Vec<String>> {
        let res: Value = self
            .http
            .post(self.url("/api/show"))
            .json(&json!({ "model": model }))
            .send()
            .await?
            .json()
            .await?;
        Ok(res["capabilities"]
            .as_array()
            .map(|caps| caps.iter().filter_map(|c| c.as_str().map(String::from)).collect())
            .unwrap_or_default())
    }

    /// Streams a chat completion. `on_delta(content, thinking)` is called for every chunk.
    pub async fn chat_stream(
        &self,
        request: &ChatRequest,
        cancel: &CancellationToken,
        mut on_delta: impl FnMut(&str, &str),
    ) -> Result<ChatResult> {
        let response = self.http.post(self.url("/api/chat")).json(request).send().await?;
        if !response.status().is_success() {
            let body: Value = response.json().await.unwrap_or_default();
            bail!("Ollama error: {}", body["error"].as_str().unwrap_or("unknown error"));
        }

        let mut result = ChatResult::default();
        let mut stream = response.bytes_stream();
        let mut buffer: Vec<u8> = Vec::new();

        loop {
            let next = tokio::select! {
                _ = cancel.cancelled() => {
                    result.cancelled = true;
                    return Ok(result);
                }
                next = stream.next() => next,
            };
            let Some(bytes) = next else { break };
            buffer.extend_from_slice(&bytes?);

            while let Some(newline) = buffer.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = buffer.drain(..=newline).collect();
                if line.iter().all(u8::is_ascii_whitespace) {
                    continue;
                }
                let chunk: ChatChunk = serde_json::from_slice(&line)
                    .map_err(|e| anyhow!("Invalid response from Ollama: {e}"))?;
                if let Some(error) = chunk.error {
                    bail!("Ollama error: {error}");
                }
                if let Some(msg) = chunk.message {
                    if !msg.content.is_empty() || !msg.thinking.is_empty() {
                        on_delta(&msg.content, &msg.thinking);
                    }
                    result.content.push_str(&msg.content);
                    result.thinking.push_str(&msg.thinking);
                    result.tool_calls.extend(msg.tool_calls);
                }
                if chunk.done {
                    return Ok(result);
                }
            }
        }
        Ok(result)
    }

    /// Non-streaming helper for short, internal requests (titles, auto-review).
    pub async fn complete(&self, request: ChatRequest) -> Result<String> {
        let request = ChatRequest { stream: false, ..request };
        let res: Value = self.http.post(self.url("/api/chat")).json(&request).send().await?.json().await?;
        if let Some(error) = res["error"].as_str() {
            bail!("Ollama error: {error}");
        }
        Ok(res["message"]["content"].as_str().unwrap_or_default().to_string())
    }
}

/// Live tests against a local Ollama: `cargo test -- --ignored`.
#[cfg(test)]
mod live_tests {
    use super::*;

    const TEST_MODEL: &str = "qwen3.5:4b";

    #[tokio::test]
    #[ignore]
    async fn streams_thinking_and_tool_calls() {
        let ollama = Ollama::new(crate::db::settings::DEFAULT_OLLAMA_URL);
        let tool = crate::tools::ollama_definition(crate::tools::spec("read_file").unwrap());
        let request = ChatRequest {
            model: TEST_MODEL.into(),
            messages: vec![OllamaMessage { role: "user".into(), content: "Read the file notes.txt".into(), ..Default::default() }],
            tools: vec![tool],
            think: Some(true),
            format: None,
            options: json!({ "num_ctx": 8192 }),
            stream: true,
        };
        let mut deltas = 0;
        let result = ollama.chat_stream(&request, &CancellationToken::new(), |_, _| deltas += 1).await.unwrap();
        println!("thinking: {} chars, tool calls: {:?}", result.thinking.len(), result.tool_calls);
        assert!(deltas > 0);
        assert_eq!(result.tool_calls[0].function.name, "read_file");
    }

    #[tokio::test]
    #[ignore]
    async fn duckduckgo_returns_results() {
        let results = crate::tools::web::duckduckgo("tauri framework").await.unwrap();
        println!("{results:#?}");
        assert!(!results.is_empty());
    }
}
