import { Folder, Layers, Play, Plus } from "lucide-react";
import { Fragment } from "react";
import { useApp } from "../../store/app";
import { OpenFolder } from "./Illustrations";

const STEPS = [
  { icon: Folder, title: "1. Choose a folder", text: "Link a folder on your computer to a project." },
  { icon: Layers, title: "2. Pick your model", text: "Choose the right local model for your work." },
  { icon: Play, title: "3. Start building", text: "Chat, analyze files, run tests, and get things done." },
];

/** First-run screen shown when there are no projects. */
export function Welcome() {
  const { openProjectModal, newChat } = useApp.getState();
  return (
    <div className="flex h-full flex-col items-center justify-center overflow-y-auto px-8 py-12 text-center">
      <OpenFolder />
      <h1 className="mt-6 text-[34px] font-bold tracking-tight">Give your agent a place to work</h1>
      <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted">
        Projects connect your chats to a folder on your computer, so Hearth can understand and work with your files.
      </p>
      <button
        type="button"
        onClick={() => openProjectModal()}
        className="mt-8 flex h-12 items-center gap-2.5 rounded-xl bg-accent px-10 text-[16px] font-bold text-accent-fg shadow-sm transition-colors hover:bg-accent-hover"
      >
        <Plus size={19} strokeWidth={2.4} />
        Create your first project
      </button>
      <button
        type="button"
        onClick={() => newChat(null)}
        className="mt-4 text-[13.5px] text-muted underline underline-offset-4 hover:text-fg"
      >
        Or start a chat without a project
      </button>

      <div className="mt-14 flex items-start">
        {STEPS.map(({ icon: Icon, title, text }, i) => (
          <Fragment key={title}>
            {i > 0 && <div className="mx-4 mt-7 h-px w-14 bg-accent/40" />}
            <div className="flex w-44 flex-col items-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-border bg-surface text-accent">
                <Icon size={24} />
              </div>
              <div className="mt-3 text-[14px] font-semibold">{title}</div>
              <div className="mt-1 text-[12.5px] leading-relaxed text-muted">{text}</div>
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
}
