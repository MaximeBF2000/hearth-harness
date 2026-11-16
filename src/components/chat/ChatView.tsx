import { useEffect, useRef, useState } from "react";
import type { ChatPatch } from "../../lib/types";
import { selectChat, useApp } from "../../store/app";
import { useChats } from "../../store/chat";
import { SystemPromptModal } from "../modals/SystemPromptModal";
import { ChatHeader } from "./ChatHeader";
import { Composer, type ComposerHandle, type ComposerOptions } from "./Composer";
import { EmptyChat } from "./EmptyChat";
import { MessageList } from "./MessageList";

interface ChatViewProps {
  /** null for a new chat that is created on the first message. */
  chatId: string | null;
  projectId: string | null;
}

export function ChatView({ chatId, projectId }: ChatViewProps) {
  const chat = useApp(selectChat(chatId));
  const draft = useApp((s) => s.draft);
  const models = useApp((s) => s.models);
  const project = useApp((s) => s.projects.find((p) => p.id === (chat?.projectId ?? projectId)));
  const running = useChats((s) => (chatId ? !!s.running[chatId] : false));
  const hasMessages = useChats((s) => (chatId ? (s.messages[chatId]?.length ?? 0) > 0 : false));
  const [promptOpen, setPromptOpen] = useState(false);
  const composerRef = useRef<ComposerHandle>(null);

  useEffect(() => {
    if (chatId) void useChats.getState().load(chatId);
  }, [chatId]);

  // Escape stops the agent.
  useEffect(() => {
    if (!chatId || !running) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void useChats.getState().stop(chatId);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [chatId, running]);

  const options: ComposerOptions = chat
    ? { model: chat.model, permissionMode: chat.permissionMode, webSearch: chat.webSearch }
    : draft;
  const systemPrompt = chat ? chat.systemPrompt : draft.systemPrompt;
  const supportsVision = models.find((m) => m.name === options.model)?.capabilities.includes("vision") ?? false;

  const update = (patch: ChatPatch) => {
    if (chat) void useApp.getState().updateChat(chat.id, patch);
    else useApp.getState().setDraft(patch);
  };

  const send = async (content: string, images: string[]) => {
    const target = chat ?? (await useApp.getState().createChatFromDraft(projectId));
    if (!chat) useChats.setState((s) => ({ messages: { ...s.messages, [target.id]: [] } }));
    await useChats.getState().send(target.id, content, images);
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <ChatHeader
        chat={chat}
        project={project}
        hasCustomPrompt={!!systemPrompt.trim()}
        onEditPrompt={() => setPromptOpen(true)}
      />
      {chatId && (hasMessages || running) ? (
        <MessageList chatId={chatId} />
      ) : (
        <EmptyChat hasProject={!!project} onPick={(prompt) => composerRef.current?.setText(prompt)} />
      )}
      <Composer
        key={chatId ?? `new-${projectId}`}
        ref={composerRef}
        options={options}
        onOptionsChange={update}
        onSend={send}
        onStop={() => chatId && void useChats.getState().stop(chatId)}
        running={running}
        supportsVision={supportsVision}
      />
      <SystemPromptModal
        open={promptOpen}
        value={systemPrompt}
        onClose={() => setPromptOpen(false)}
        onSave={(value) => update({ systemPrompt: value })}
      />
    </div>
  );
}
