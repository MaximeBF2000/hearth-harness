import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Info } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "../../lib/api";
import { basename } from "../../lib/format";
import { useApp } from "../../store/app";
import { Button } from "../ui/Button";
import { Field, TextArea, TextInput } from "../ui/fields";
import { Modal } from "../ui/Modal";

export function ProjectModal() {
  const { open: isOpen, project } = useApp((s) => s.projectModal);
  const { closeProjectModal, saveProject } = useApp.getState();
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [instructions, setInstructions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(project?.name ?? "");
    setRootPath(project?.rootPath ?? "");
    setInstructions(project?.instructions ?? "");
    setError(null);
  }, [isOpen, project]);

  const browse = async () => {
    const selected = await open({ directory: true, multiple: false, defaultPath: rootPath || undefined });
    if (typeof selected !== "string") return;
    setRootPath(selected);
    if (!name.trim()) setName(basename(selected));
  };

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      await saveProject({ name, rootPath, instructions }, project?.id);
      closeProjectModal();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const canSubmit = name.trim() && rootPath.trim() && !saving;
  return (
    <Modal
      open={isOpen}
      onClose={closeProjectModal}
      title={project ? "Edit project" : "Create project"}
      description="Choose a workspace folder and give your project a name."
      footer={
        <>
          <Button onClick={closeProjectModal}>Cancel</Button>
          <Button variant="primary" disabled={!canSubmit} onClick={submit}>
            {project ? "Save changes" : "Create project"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void submit();
        }}
      >
        <Field label="Project name">
          <TextInput autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="My project" />
        </Field>
        <Field label="Root folder" hint="Hearth can access files inside this directory based on your permission settings.">
          <div className="flex gap-2">
            <TextInput value={rootPath} onChange={(e) => setRootPath(e.target.value)} placeholder="/Users/you/Projects/app" />
            <Button onClick={browse} className="shrink-0">
              <FolderOpen size={16} /> Browse…
            </Button>
          </div>
        </Field>
        <Field label={<>Project instructions <span className="font-normal text-faint">(optional)</span></>}>
          <TextArea
            rows={4}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="Add project-specific context or coding conventions…"
          />
        </Field>
        <p className="flex items-center gap-2 text-[12.5px] text-faint">
          <Info size={14} /> AGENTS.md files (and AGENTS.override.md) in the folder are also picked up automatically. You can change this later.
        </p>
        {error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
