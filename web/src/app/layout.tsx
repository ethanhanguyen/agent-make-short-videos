import type { Metadata } from "next";
import Link from "next/link";
import { ThemeToggle } from "@/components/ThemeToggle";
import "./globals.css";

export const metadata: Metadata = {
  title: "Short Video Studio",
  description: "Type a topic, get a finished short video. Powered by MoneyPrinterTurbo.",
};

// Resolve the theme before first paint to avoid a flash of the wrong theme.
const themeBootstrap = `(function(){try{var t=localStorage.getItem("theme");if(!t){t=window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="dark";}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning data-theme="dark">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body className="relative min-h-screen">
        <div className="relative z-10 flex min-h-screen flex-col">
          <header className="sticky top-0 z-40 border-b border-border bg-bg/80 backdrop-blur">
            <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-6">
              <Link href="/" className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-[15px] font-bold text-white">
                  ▶
                </span>
                <span className="text-[15px] font-semibold tracking-tight">
                  Short Video Studio
                </span>
              </Link>
              <nav className="flex items-center gap-1 text-[13px]">
                <Link
                  href="/"
                  className="rounded-md px-3 py-1.5 text-muted transition-colors hover:bg-surface2 hover:text-text"
                >
                  Create
                </Link>
                <Link
                  href="/settings"
                  className="rounded-md px-3 py-1.5 text-muted transition-colors hover:bg-surface2 hover:text-text"
                >
                  Settings
                </Link>
                <ThemeToggle />
              </nav>
            </div>
          </header>
          <main className="flex-1">{children}</main>
          <footer className="border-t border-border py-5">
            <div className="mx-auto flex max-w-7xl items-center justify-center gap-1.5 px-6 text-[12px] text-faint">
              <span>Built by</span>
              <a
                href="https://speedaitech.com"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-muted transition-colors hover:text-text"
              >
                Speed AI, LLC
              </a>
              <span>·</span>
              <a
                href="https://speedaitech.com"
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-text"
              >
                speedaitech.com
              </a>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
