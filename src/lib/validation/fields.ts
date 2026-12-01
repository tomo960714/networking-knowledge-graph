/**
 * Small field validators shared by the entity validators.
 * Each returns either a normalized value or an error message.
 *
 * Normalization rules:
 * - strings are trimmed
 * - optional empty strings become null
 */

export type FieldCheck<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): FieldCheck<T> => ({ ok: true, value });
const fail = (error: string): FieldCheck<never> => ({ ok: false, error });

export function requiredText(max: number) {
  return (input: unknown): FieldCheck<string> => {
    if (typeof input !== "string") return fail("Required");
    const value = input.trim();
    if (value.length === 0) return fail("Required");
    if (value.length > max) return fail(`Must be at most ${max} characters`);
    return ok(value);
  };
}

export function optionalText(max: number) {
  return (input: unknown): FieldCheck<string | null> => {
    if (input === null || input === undefined) return ok(null);
    if (typeof input !== "string") return fail("Must be text");
    const value = input.trim();
    if (value.length === 0) return ok(null);
    if (value.length > max) return fail(`Must be at most ${max} characters`);
    return ok(value);
  };
}

export function optionalUrl(max: number) {
  const text = optionalText(max);
  return (input: unknown): FieldCheck<string | null> => {
    const result = text(input);
    if (!result.ok || result.value === null) return result;
    if (/\s/.test(result.value)) return fail("Must be a valid web address");
    try {
      const url = new URL(result.value);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return fail("Must start with http:// or https://");
      }
    } catch {
      return fail("Must be a valid web address starting with http:// or https://");
    }
    return result;
  };
}

export function oneOf<const T extends string>(values: readonly T[]) {
  return (input: unknown): FieldCheck<T> =>
    typeof input === "string" && (values as readonly string[]).includes(input)
      ? ok(input as T)
      : fail(`Must be one of: ${values.join(", ")}`);
}

export function optionalOneOf<const T extends string>(values: readonly T[]) {
  const check = oneOf(values);
  return (input: unknown): FieldCheck<T | null> =>
    input === null || input === undefined || input === "" ? ok(null) : check(input);
}

export function boolean(input: unknown): FieldCheck<boolean> {
  return typeof input === "boolean" ? ok(input) : fail("Must be true or false");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uuid(input: unknown): FieldCheck<string> {
  return typeof input === "string" && UUID_RE.test(input) ? ok(input.toLowerCase()) : fail("Invalid id");
}

export function optionalUuid(input: unknown): FieldCheck<string | null> {
  return input === null || input === undefined ? ok(null) : uuid(input);
}

/** Calendar date in YYYY-MM-DD form (no time zone shifting). */
export function isoDate(input: unknown): FieldCheck<string> {
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    return fail("Must be a date (YYYY-MM-DD)");
  }
  const [y, m, d] = input.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const valid =
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  return valid ? ok(input) : fail("Must be a valid calendar date");
}

export function coordinate(limit: number) {
  return (input: unknown): FieldCheck<number> =>
    typeof input === "number" && Number.isFinite(input) && Math.abs(input) < limit
      ? ok(input)
      : fail("Must be a finite number within range");
}

// -----------------------------------------------------------------------------
// Object validation
// -----------------------------------------------------------------------------

export type Schema = Record<string, (input: unknown) => FieldCheck<unknown>>;

export type Output<S extends Schema> = {
  [K in keyof S]: S[K] extends (input: unknown) => FieldCheck<infer T> ? T : never;
};

export type FieldErrors = Record<string, string>;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldErrors };

/**
 * mode "create": every field in the schema is validated (missing → as undefined).
 * mode "update": only fields present in the input are validated; unknown keys
 * are rejected in both modes.
 */
export function validateObject<S extends Schema>(
  schema: S,
  input: Record<string, unknown>,
  mode: "create",
): ValidationResult<Output<S>>;
export function validateObject<S extends Schema>(
  schema: S,
  input: Record<string, unknown>,
  mode: "update",
): ValidationResult<Partial<Output<S>>>;
export function validateObject<S extends Schema>(
  schema: S,
  input: Record<string, unknown>,
  mode: "create" | "update",
): ValidationResult<Partial<Output<S>>> {
  const errors: FieldErrors = {};
  const value: Record<string, unknown> = {};

  for (const key of Object.keys(input)) {
    if (!(key in schema)) errors[key] = "Unknown field";
  }

  const keys = mode === "create" ? Object.keys(schema) : Object.keys(input).filter((k) => k in schema);
  for (const key of keys) {
    const result = schema[key](input[key]);
    if (result.ok) value[key] = result.value;
    else errors[key] = result.error;
  }

  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : { ok: true, value: value as Partial<Output<S>> };
}
