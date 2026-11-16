import { useEffect, useState } from "react";
import { Button } from "../ui/Button";
import { TextArea } from "../ui/fields";
import { Modal } from "../ui/Modal";

interface SystemPromptModalProps {
  open: boolean;
  value: string;
  onClose: () => void;
  onSave: (value: string) => void;
}

/** Edits the chat-specific system prompt (layered on top of the global one). */
export function SystemPromptModal({ open, value, onClose, onSave }: SystemPromptModalProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (open) setDraft(value);
  }, [open, value]);

  const save = () => {
    onSave(draft);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="System prompt"
      description="Instructions for this chat only. They are added after the global and project instructions."
      width="max-w-2xl"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <TextArea
        autoFocus
        rows={12}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
        }}
        placeholder="e.g. You are a senior Rust reviewer. Answer in French. Prefer minimal diffs."
        className="font-mono text-[13px]"
      />
      <p className="mt-2 text-[12px] text-faint">⌘↵ to save</p>
    </Modal>
  );
}
