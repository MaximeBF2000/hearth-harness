//! Events streamed from the agent runtime to the UI on the `agent-event` channel.

use crate::db::chats::Chat;
use crate::db::messages::{Message, ToolCall};
use serde::Serialize;
use std::sync::Arc;

pub const AGENT_EVENT: &str = "agent-event";

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum AgentEvent {
    RunStarted { chat_id: String },
    RunFinished { chat_id: String, error: Option<String> },
    /// A new assistant message started streaming.
    AssistantStart { chat_id: String, message_id: String },
    Delta { chat_id: String, message_id: String, content: String, thinking: String },
    /// The assistant message is complete and persisted.
    AssistantDone { chat_id: String, message: Message },
    /// A steering message was injected into the running loop.
    UserMessage { chat_id: String, message: Message },
    ToolStart { chat_id: String, tool_call_id: String },
    ToolResult { chat_id: String, message: Message },
    ApprovalRequest { chat_id: String, request_id: String, tool_call: ToolCall, review_reason: Option<String> },
    ApprovalResolved { chat_id: String, request_id: String },
    ChatCreated { chat: Chat },
    ChatUpdated { chat: Chat },
}

/// Where agent events go: the window in the app, a recorder in tests.
pub type EventSink = Arc<dyn Fn(AgentEvent) + Send + Sync>;

impl AgentEvent {
    pub fn send(self, rt: &super::Runtime) {
        (rt.events)(self);
    }
}
