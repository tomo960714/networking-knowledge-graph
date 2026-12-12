"use client";

import { useActionState, useEffect, useId, useRef, type FormEvent } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { changePassword, type ChangePasswordState } from "@/app/actions/account";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MESSAGES, PASSWORD_REQUIREMENTS, type PasswordField } from "@/lib/auth/password";

/**
 * A Server Action call that fails in transit (connection lost, server
 * unreachable) has an unknown outcome: report it as uncertain instead of
 * showing the error page, and never repeat it automatically.
 */
async function submitChange(prev: ChangePasswordState, formData: FormData): Promise<ChangePasswordState> {
  try {
    return await changePassword(prev, formData);
  } catch {
    return { status: "uncertain", message: MESSAGES.uncertain };
  }
}

const FIELDS: { name: PasswordField; label: string; autoComplete: string }[] = [
  { name: "current_password", label: "Current password", autoComplete: "current-password" },
  { name: "new_password", label: "New password", autoComplete: "new-password" },
  { name: "confirm_password", label: "Confirm new password", autoComplete: "new-password" },
];

/**
 * Changes the signed-in user's password. The inputs are uncontrolled: the
 * values live only in the form (React resets it after every submission) and
 * are sent once with the Server Action. They are never kept in React state,
 * storage, the URL or the unsaved-changes registry.
 */
export function ChangePasswordForm({ email }: { email: string | null }) {
  const id = useId();
  const [state, action, pending] = useActionState<ChangePasswordState, FormData>(submitChange, { status: "idle" });
  const submitting = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const fieldErrors = state.status === "invalid" || state.status === "rejected" ? (state.fieldErrors ?? {}) : {};

  useEffect(() => {
    submitting.current = false;
    if (state.status === "idle") return;
    // Focus the first invalid field, otherwise the outcome message.
    const first = FIELDS.find((f) => fieldErrors[f.name]);
    const target = first ? formRef.current?.elements.namedItem(first.name) : summaryRef.current;
    if (target instanceof HTMLElement) target.focus();
    // fieldErrors is derived from state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    // One request at a time (also against Enter pressed twice).
    if (pending || submitting.current) {
      event.preventDefault();
      return;
    }
    submitting.current = true;
  };

  const tone =
    state.status === "changed"
      ? state.othersSignedOut
        ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
        : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
      : state.status === "uncertain"
        ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
        : "border-destructive/30 bg-destructive/10 text-destructive";

  return (
    <form ref={formRef} action={action} onSubmit={onSubmit} noValidate aria-labelledby={`${id}-title`} className="grid gap-4">
      <h2 id={`${id}-title`} className="text-base font-semibold">Change password</h2>
      {/* Lets password managers attach the new password to the right account; not sent as the target. */}
      {email && <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />}

      <div
        ref={summaryRef}
        tabIndex={-1}
        role={state.status === "changed" ? "status" : "alert"}
        aria-live={state.status === "changed" ? "polite" : "assertive"}
        className="outline-none focus-visible:ring-3 focus-visible:ring-ring/50 rounded-md"
      >
        {state.status !== "idle" && (
          <p className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${tone}`}>
            {state.status === "changed" && <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />}
            <span>{state.message}</span>
          </p>
        )}
      </div>

      <fieldset disabled={pending} className="grid gap-4">
        <legend className="sr-only">Passwords</legend>
        {FIELDS.map((f) => {
          const error = fieldErrors[f.name];
          const describedBy = [f.name === "new_password" ? `${id}-rules` : null, error ? `${id}-${f.name}-error` : null]
            .filter(Boolean)
            .join(" ");
          return (
            <div key={f.name} className="grid gap-1.5">
              <Label htmlFor={`${id}-${f.name}`}>{f.label}</Label>
              <Input
                id={`${id}-${f.name}`}
                name={f.name}
                type="password"
                autoComplete={f.autoComplete}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy || undefined}
              />
              {f.name === "new_password" && (
                <p id={`${id}-rules`} className="text-xs text-muted-foreground">{PASSWORD_REQUIREMENTS}</p>
              )}
              {error && <p id={`${id}-${f.name}-error`} className="text-xs text-destructive">{error}</p>}
            </div>
          );
        })}
      </fieldset>

      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
        {pending ? "Changing password…" : "Change password"}
      </Button>
    </form>
  );
}
