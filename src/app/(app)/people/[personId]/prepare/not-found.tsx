import Link from "next/link";
import { Button } from "@/components/ui/button";

/** The same message for a missing, deleted, invalid or inaccessible person: nothing is revealed. */
export default function PrepareNotFound() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid max-w-3xl gap-3 p-4">
        <h1 className="text-lg font-semibold">Person not found</h1>
        <p className="text-sm text-muted-foreground">
          This person could not be found. They may have been deleted, or the link may be incorrect.
        </p>
        <Button asChild variant="outline" size="sm" className="justify-self-start">
          <Link href="/people">Go to People</Link>
        </Button>
      </div>
    </div>
  );
}
