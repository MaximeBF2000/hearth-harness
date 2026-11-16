import { cn } from "../../lib/cn";
import { useEffect, useRef, useState, type ReactNode } from "react";

interface PopoverProps {
  /** Renders the trigger; call `toggle` to open or close. */
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  placement?: "top" | "bottom";
  align?: "start" | "end";
  className?: string;
}

/** A small anchored panel that closes on outside click or Escape. */
export function Popover({ trigger, children, placement = "bottom", align = "start", className }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div
          className={cn(
            "absolute z-40 min-w-56 rounded-xl border border-border bg-surface p-1 shadow-pop animate-fade-in",
            placement === "top" ? "bottom-full mb-2" : "top-full mt-2",
            align === "end" ? "right-0" : "left-0",
            className,
          )}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

interface MenuItemProps {
  onSelect: () => void;
  icon?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  description?: string;
  children: ReactNode;
  trailing?: ReactNode;
}

export function MenuItem({ onSelect, icon, selected, danger, description, children, trailing }: MenuItemProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
        selected ? "bg-surface-2" : "hover:bg-surface-2",
        danger ? "text-danger" : "text-fg",
      )}
    >
      {icon && <span className="mt-0.5 shrink-0 text-muted">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{children}</span>
        {description && <span className="mt-0.5 block text-[11.5px] leading-snug text-faint">{description}</span>}
      </span>
      {trailing && <span className="shrink-0 self-center">{trailing}</span>}
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-faint">{children}</div>;
}

export function MenuDivider() {
  return <div className="my-1 h-px bg-border" />;
}
