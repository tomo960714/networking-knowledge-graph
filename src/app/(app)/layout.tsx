import { AppShell } from "@/components/shell/app-shell";
import { requireSession } from "@/lib/auth/session";

/** Protected area: every page below requires a verified session. */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const session = await requireSession();
  return <AppShell email={session.email}>{children}</AppShell>;
}
