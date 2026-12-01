"use client";

/**
 * Form fields bound to an AutosaveController. Text saves after a pause and on
 * blur; selects and checkboxes save immediately. Values shown are always the
 * local draft when there is one, so typing is never overwritten.
 */

import { useId, useSyncExternalStore, type ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { AutosaveController } from "@/lib/autosave/controller";
import { cn } from "@/lib/utils";

/** The parts of a controller a field needs; independent of the row type. */
export type FieldController = Pick<AutosaveController, "subscribe" | "getSnapshot" | "set" | "flush" | "flushOnBlur">;

function useField(controller: FieldController, field: string) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { value: snapshot.values[field], error: snapshot.fieldErrors[field] };
}

export function FieldShell({
  id, label, error, hint, children, className,
}: { id: string; label: string; error?: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">{error}</p>
      ) : hint ? (
        <div className="text-xs text-muted-foreground">{hint}</div>
      ) : null}
    </div>
  );
}

type TextProps = {
  controller: FieldController;
  field: string;
  label: string;
  placeholder?: string;
  type?: "text" | "url" | "date";
  hint?: ReactNode;
  className?: string;
};

export function AutosaveInput({ controller, field, label, placeholder, type = "text", hint, className }: TextProps) {
  const id = useId();
  const { value, error } = useField(controller, field);
  return (
    <FieldShell id={id} label={label} error={error} hint={hint} className={className}>
      <Input
        id={id}
        type={type}
        value={(value as string | null) ?? ""}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => controller.set(field, e.target.value, { immediate: type === "date" })}
        onBlur={() => void controller.flushOnBlur()}
      />
    </FieldShell>
  );
}

export function AutosaveTextarea({ controller, field, label, placeholder, className, rows = 3 }: TextProps & { rows?: number }) {
  const id = useId();
  const { value, error } = useField(controller, field);
  return (
    <FieldShell id={id} label={label} error={error} className={className}>
      <Textarea
        id={id}
        rows={rows}
        value={(value as string | null) ?? ""}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => controller.set(field, e.target.value)}
        onBlur={() => void controller.flushOnBlur()}
      />
    </FieldShell>
  );
}

const NONE = "__none__";

export function AutosaveSelect({
  controller, field, label, options, allowNone = false, noneLabel = "Not set", className,
}: {
  controller: FieldController;
  field: string;
  label: string;
  options: readonly { value: string; label: string }[];
  allowNone?: boolean;
  noneLabel?: string;
  className?: string;
}) {
  const id = useId();
  const { value, error } = useField(controller, field);
  return (
    <FieldShell id={id} label={label} error={error} className={className}>
      <Select
        value={(value as string | null) ?? NONE}
        onValueChange={(v) => controller.set(field, v === NONE ? null : v, { immediate: true })}
      >
        <SelectTrigger id={id} className="w-full" aria-invalid={error ? true : undefined}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {allowNone && <SelectItem value={NONE}>{noneLabel}</SelectItem>}
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldShell>
  );
}

export function AutosaveCheckbox({ controller, field, label }: { controller: FieldController; field: string; label: string }) {
  const id = useId();
  const { value } = useField(controller, field);
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={value === true}
        onCheckedChange={(checked) => controller.set(field, checked === true, { immediate: true })}
      />
      <Label htmlFor={id} className="text-sm font-normal">{label}</Label>
    </div>
  );
}
