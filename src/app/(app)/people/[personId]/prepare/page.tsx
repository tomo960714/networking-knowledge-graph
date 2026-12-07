import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MeetingPrepView } from "@/components/meeting-prep/prep-view";
import { requireSession } from "@/lib/auth/session";
import { selectPreparation } from "@/lib/meeting-prep/prepare";
import { loadWorkspace } from "@/lib/workspace/load";

export const metadata: Metadata = { title: "Meeting preparation · Networking Graph" };

/**
 * Meeting preparation for one person (read-only). Uses the People page's
 * workspace load (RLS-filtered, complete, every person note) and passes only
 * the selected person's context to the browser. A person that is missing,
 * deleted, invalid or owned by someone else is not in the load, so each gets
 * the same generic not-found page. A failed load shows the error page.
 */
export default async function PreparePage({ params }: { params: Promise<{ personId: string }> }) {
  // Layouts do not re-run on every navigation, so each page checks too.
  const { db } = await requireSession();
  const { personId } = await params;
  const data = await loadWorkspace(db, "person");
  const records = selectPreparation(data, personId);
  if (!records) notFound();
  return <MeetingPrepView records={records} />;
}
