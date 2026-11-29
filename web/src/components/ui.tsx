"use client";

// Small hand-rolled UI primitives (shadcn-style API, no dependency).

import { type ReactNode } from "react";

export function Button({
  children,
  onClick,
  variant = "default",
  disabled,
  className = "",
  type = "button",
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "default" | "primary" | "ghost" | "danger";
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
  title?: string;
}) {
  const styles = {
    primary:
      "bg-accent text-white hover:bg-accent-hover disabled:opacity-55 shadow-[0_0_0_1px_rgba(109,124,255,0.4),0_4px_16px_rgba(109,124,255,0.25)]",
    default:
      "bg-surface2 text-text border border-border hover:border-border-strong disabled:opacity-55",
    ghost: "text-muted hover:bg-surface2 hover:text-text disabled:opacity-55",
    danger: "text-err hover:bg-err/10 disabled:opacity-55",
  }[variant];
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-medium transition-all active:scale-[0.98] disabled:cursor-not-allowed ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export function Label({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between">
      <label className="text-[12px] font-medium text-muted">{children}</label>
      {hint && <span className="text-[11px] text-faint">{hint}</span>}
    </div>
  );
}

const inputCls =
  "w-full rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-text placeholder:text-faint outline-none transition-colors focus:border-accent/60 focus:ring-2 focus:ring-accent/20";

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputCls} ${props.className ?? ""}`} />;
}

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`${inputCls} resize-y ${props.className ?? ""}`} />;
}

export function Select({
  value,
  onChange,
  options,
  className = "",
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
  disabled?: boolean;
}) {
  return (
    <div className={`relative ${className}`}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className={`${inputCls} appearance-none pr-8 disabled:cursor-not-allowed disabled:opacity-55`}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} className="bg-surface">
            {o.label}
          </option>
        ))}
      </select>
      <svg
        className="pointer-events-none absolute right-2.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-muted"
        viewBox="0 0 10 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d="M1 1l4 4 4-4" />
      </svg>
    </div>
  );
}

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "ok" | "warn" | "err" | "accent";
  children: ReactNode;
}) {
  const styles = {
    neutral: "border-border text-muted",
    ok: "border-ok/30 bg-ok/10 text-ok",
    warn: "border-warn/30 bg-warn/10 text-warn",
    err: "border-err/30 bg-err/10 text-err",
    accent: "border-accent/30 bg-accent/10 text-accent",
  }[tone];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${styles}`}
    >
      {children}
    </span>
  );
}

/** Controlled step accordion for the create page: exactly one step is open
 *  at a time (the parent owns `openStep`), and each header shows a completion
 *  badge — ✓ (green), a muted dot (incomplete) or nothing (neutral steps like
 *  Advanced that have no completion contract).
 *
 *  The panel body animates via the CSS grid-rows trick (0fr ⇄ 1fr — smooth
 *  height transition with no JS measurement), so advancing one step plays
 *  "collapse current + expand next" as one motion. The body stays mounted:
 *  form state lives in the parent anyway, and `aria-hidden` + `inert` keep
 *  collapsed content out of the a11y tree and off the tab order. */
export function StepAccordion({
  title,
  step,
  complete,
  open,
  onToggle,
  children,
}: {
  title: string;
  /** Stable step id (aria + tests). */
  step: string;
  /** true = ✓, false = "to do" dot, undefined = neutral (no badge). */
  complete?: boolean;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface" data-step={step}>
      <button
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-surface2"
      >
        <span className="flex items-center gap-2">
          <span className="text-[13px] font-medium">{title}</span>
          {complete === true && (
            <span className="text-[12px] text-ok" aria-label="step complete">✓</span>
          )}
          {complete === false && (
            <span className="text-[12px] text-faint" aria-label="step incomplete">○</span>
          )}
        </span>
        <span
          className={`text-muted transition-transform duration-200 ${open ? "rotate-90" : ""}`}
        >
          ›
        </span>
      </button>
      <div
        aria-hidden={!open}
        {...(open ? {} : { inert: true })}
        className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-4 border-t border-border px-4 py-4">{children}</div>
        </div>
      </div>
    </div>
  );
}

/** Per-step confirm button: the explicit "this step is done" commit that
 *  validates, snapshots provenance (caller) and opens the next step.
 *  Deliberately secondary-styled — the global "Generate video" button stays
 *  the only primary money commit on the page. */
export function StepContinue({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="default"
      className="w-full border-accent/40 text-accent hover:border-accent"
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      onClick={() => onChange(!checked)}
      className="flex items-center justify-between gap-3 py-1"
    >
      <span className="text-[13px]">{label}</span>
      <span
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? "bg-accent" : "bg-border-strong"}`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`}
        />
      </span>
    </button>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-block h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent ${className}`}
    />
  );
}

/** Inline alert with tone semantics. `action` renders a link-style fix hint. */
export function Alert({
  tone = "info",
  children,
  action,
  className = "",
}: {
  tone?: "error" | "warn" | "info" | "ok";
  children: ReactNode;
  action?: { label: string; href: string };
  className?: string;
}) {
  const styles = {
    error: "border-err/30 bg-err/10 text-err",
    warn: "border-warn/30 bg-warn/10 text-warn",
    info: "border-accent/30 bg-accent/10 text-accent",
    ok: "border-ok/30 bg-ok/10 text-ok",
  }[tone];
  const icon = { error: "✕", warn: "⚠", info: "ℹ", ok: "✓" }[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px] leading-relaxed ${styles} ${className}`}
    >
      <span className="mt-px shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        {children}
        {action && (
          <>
            {" "}
            <a href={action.href} className="whitespace-nowrap underline">
              {action.label} →
            </a>
          </>
        )}
      </div>
    </div>
  );
}

/** Human message + fix action for known helper errors. */
export function describeHelperError(error: string): {
  message: string;
  action?: { label: string; href: string };
} {
  if (error.includes("Serper API key not configured"))
    return {
      message: "Topic discovery needs a Serper API key (free at serper.dev).",
      action: { label: "Fix in Settings", href: "/settings" },
    };
  if (error.includes("LLM is not configured"))
    return {
      message: "This step needs an LLM: add a provider key + model id.",
      action: { label: "Fix in Settings", href: "/settings" },
    };
  if (error.includes("fetch failed") || error.toLowerCase().includes("network"))
    return {
      message: "Network error — is the engine running? Run ./dev.sh in the repo root.",
    };
  return { message: error };
}