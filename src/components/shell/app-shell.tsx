"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, CloudOff, LayoutDashboard, ListTree, Loader2, Network, UserRound, Users } from "lucide-react";
import type { ReactNode } from "react";
import { SignInAgainLink } from "@/components/auth/sign-in-again-link";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { AutosaveProvider, useAutosaveRegistry, useRegistrySummary } from "@/components/autosave/autosave-provider";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/network", label: "Network", icon: Network },
  { href: "/tasks", label: "Tasks", icon: ListTree },
  { href: "/companies", label: "Companies", icon: Building2 },
  { href: "/people", label: "People", icon: Users },
] as const;

export function AppShell({ email, children }: { email: string | null; children: ReactNode }) {
  return (
    <AutosaveProvider>
      <TooltipProvider>
        {/* data-app-* hooks: the meeting preparation print stylesheet (globals.css) unclips these. */}
        <div data-app-frame className="flex h-dvh flex-col lg:flex-row">
          <Sidebar email={email} />
          <main data-app-main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
        </div>
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </AutosaveProvider>
  );
}

function Sidebar({ email }: { email: string | null }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Main"
      data-app-nav
      className="flex shrink-0 items-center gap-1 border-b bg-sidebar px-2 py-1.5 lg:w-56 lg:flex-col lg:items-stretch lg:border-r lg:border-b-0 lg:px-3 lg:py-4"
    >
      <div className="hidden px-2 pb-4 text-sm font-semibold tracking-tight lg:block">Networking Graph</div>
      <ul className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto sm:gap-1 lg:flex-col">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href} className="shrink-0">
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm whitespace-nowrap sm:px-2.5 text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground",
                  active && "bg-sidebar-accent font-medium text-sidebar-foreground",
                )}
              >
                <Icon className="hidden size-4 sm:block" aria-hidden />
                <span>{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      <GlobalSaveState />
      <div className="flex shrink-0 items-center gap-0.5 lg:mt-2 lg:grid lg:border-t lg:pt-3">
        {email && <p className="hidden truncate px-2 pb-2 text-xs text-muted-foreground lg:block" title={email}>{email}</p>}
        <AccountLink active={pathname === "/account"} />
        <SignOutButton />
      </div>
    </nav>
  );
}

/** The signed-in user's account page (password change). Icon only on the narrowest screens, like Sign out. */
function AccountLink({ active }: { active: boolean }) {
  return (
    <Button
      asChild
      variant="ghost"
      size="sm"
      className={cn("justify-start gap-2 lg:w-full", active && "bg-sidebar-accent font-medium")}
    >
      <Link href="/account" aria-current={active ? "page" : undefined}>
        <UserRound className="size-4" aria-hidden />
        <span className="sr-only sm:not-sr-only">Account</span>
      </Link>
    </Button>
  );
}

/** App-wide reminder of unsaved or failed changes, with one-click retry. */
function GlobalSaveState() {
  const registry = useAutosaveRegistry();
  const summary = useRegistrySummary();
  if (summary.failed > 0) {
    return (
      <div role="alert" className="grid gap-0.5 px-2 py-1 text-xs text-destructive">
        <button
          type="button"
          onClick={() => void registry.flushAll()}
          className="flex items-center gap-1.5 rounded-md text-left hover:underline"
        >
          <CloudOff className="size-3.5 shrink-0" aria-hidden />
          {summary.failed} unsaved – retry
        </button>
        {summary.signedOut > 0 && <SignInAgainLink className="pl-5" />}
      </div>
    );
  }
  if (summary.saving > 0 || summary.unsaved > 0) {
    return (
      <span className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Saving…
      </span>
    );
  }
  return null;
}
