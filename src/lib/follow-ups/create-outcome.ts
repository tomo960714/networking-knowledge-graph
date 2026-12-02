/**
 * What a failed follow-up creation means for the caller's next step.
 * Pure; used by the follow-up interface (later phases) to decide between
 * "Retry", "Sign in again", "Fix the input" and "Reload". The full caller
 * contract is documented in src/lib/db/follow-ups.ts.
 */

import type { ActionResult } from "@/lib/actions/result";

/**
 * Ids are never replaced, whatever the outcome: a failure says nothing about
 * earlier attempts with the same ids (see src/lib/db/follow-ups.ts).
 */
export type FollowUpCreateFailure = {
  /**
   * Whether THIS request may have created the follow-ups. "no" is definitive
   * for this request only; an earlier attempt may still have created them.
   */
  created: "no" | "unknown";
  /** Whether sending the same items again (same ids, same values) is the right next step. */
  retrySame: boolean;
  /** Whether the user must sign in again (in another tab) before retrying. */
  signIn: boolean;
  /** Whether the input must change (keep the same ids when sending it again). */
  fixInput: boolean;
  /** Whether the workspace should be reloaded before anything else (id conflict). */
  reload: boolean;
};

const outcome = (o: Partial<FollowUpCreateFailure> & Pick<FollowUpCreateFailure, "created">): FollowUpCreateFailure => ({
  retrySame: false, signIn: false, fixInput: false, reload: false, ...o,
});

/**
 * Classifies a failed createFollowUp / createFollowUps Server Action. Pass
 * the failure result, or `"network"` when the action call itself rejected
 * (the request may still have reached the server and been applied).
 */
export function followUpCreateFailure(
  failure: Extract<ActionResult<unknown>, { ok: false }> | "network",
): FollowUpCreateFailure {
  const kind = failure === "network" ? "unavailable" : failure.kind;
  switch (kind) {
    case "unavailable": // no answer: may have been applied; retrying unchanged is safe
      return outcome({ created: "unknown", retrySame: true });
    case "retryable": // rolled back
      return outcome({ created: "no", retrySame: true });
    case "unauthorized":
      return outcome({ created: "no", retrySame: true, signIn: true });
    case "validation": // rejected before the database
    case "invalid": // rejected by a constraint; the call rolled back
      return outcome({ created: "no", fixInput: true });
    case "id_conflict":
      // This call created nothing, but the conflicting record may be this
      // very item, created by an earlier attempt and edited since. Reload and
      // let the user decide; never resend with new ids automatically.
      return outcome({ created: "no", reload: true });
    default:
      // "unknown", "not_found" and anything else creation should not produce:
      // whether the call ran is not certain. It is atomic and idempotent, so
      // re-sending the same items is safe and reveals the outcome.
      return outcome({ created: "unknown", retrySame: true });
  }
}
