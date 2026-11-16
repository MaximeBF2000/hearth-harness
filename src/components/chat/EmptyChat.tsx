import { Bug, Code2, FlaskConical, Globe, Lightbulb, PenLine } from "lucide-react";
import { Flame } from "../ui/Flame";

interface Suggestion {
  icon: typeof Code2;
  title: string;
  text: string;
  prompt: string;
}

const PROJECT_SUGGESTIONS: Suggestion[] = [
  {
    icon: Code2,
    title: "Explore this codebase",
    text: "Get a high-level overview of the project, structure, and key parts.",
    prompt: "Explore this codebase and give me a high-level overview: what it does, how it is structured, and the key parts I should know about.",
  },
  {
    icon: Bug,
    title: "Find and fix a bug",
    text: "Investigate an issue, identify the root cause, and propose a fix.",
    prompt: "Help me find and fix a bug: ",
  },
  {
    icon: FlaskConical,
    title: "Write tests for a feature",
    text: "Create a focused test suite for a specific feature or change.",
    prompt: "Write a focused test suite for ",
  },
];

const GENERAL_SUGGESTIONS: Suggestion[] = [
  {
    icon: Lightbulb,
    title: "Brainstorm ideas",
    text: "Explore options and trade-offs for something you're planning.",
    prompt: "Help me brainstorm ideas for ",
  },
  {
    icon: PenLine,
    title: "Draft or rewrite text",
    text: "Write an email, a doc, or polish something you already have.",
    prompt: "Help me write ",
  },
  {
    icon: Globe,
    title: "Research a topic",
    text: "Turn on Web to search and read pages, then get a summary.",
    prompt: "Research and summarize the latest on ",
  },
];

export function EmptyChat({ hasProject, onPick }: { hasProject: boolean; onPick: (prompt: string) => void }) {
  const suggestions = hasProject ? PROJECT_SUGGESTIONS : GENERAL_SUGGESTIONS;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-8 py-10 text-center">
      <Flame size={112} strokeWidth={1.4} className="glow text-accent" />
      <h2 className="mt-6 text-[34px] font-bold tracking-tight">What are we working on?</h2>
      <p className="mt-2 text-[15px] text-muted">
        {hasProject
          ? "Your local agent is ready to explore, write, and run code in this project."
          : "Your local assistant runs entirely on your machine. Nothing leaves it unless you turn on Web."}
      </p>
      <div className="mt-10 grid w-full max-w-[840px] grid-cols-3 gap-4">
        {suggestions.map(({ icon: Icon, title, text, prompt }) => (
          <button
            key={title}
            type="button"
            onClick={() => onPick(prompt)}
            className="rounded-2xl border border-border bg-surface p-5 text-left transition-colors hover:border-accent/50 hover:bg-surface-2"
          >
            <Icon size={24} className="text-accent" />
            <div className="mt-3 text-[15px] font-semibold">{title}</div>
            <div className="mt-1.5 text-[13px] leading-relaxed text-muted">{text}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
