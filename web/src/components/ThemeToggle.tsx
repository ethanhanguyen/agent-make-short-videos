"use client";

import { useEffect, useState } from "react";

/** Sun/moon theme toggle. Persisted in localStorage; resolved pre-paint by
 *  the inline script in layout.tsx (no flash). */
export function ThemeToggle() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const current = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    setTheme(current);
  }, []);

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("theme", next);
    setTheme(next);
  };

  return (
    <button
      onClick={toggle}
      title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      aria-label="Toggle color theme"
      className="flex h-8 w-8 items-center justify-center rounded-lg border border-border text-[14px] transition-colors hover:border-border-strong hover:bg-surface2"
    >
      {theme === "dark" ? "☾" : "☀"}
    </button>
  );
}