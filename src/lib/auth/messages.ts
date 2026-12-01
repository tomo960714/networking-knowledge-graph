/** User-facing sign-in error messages (no account details are revealed). */
export function signInErrorMessage(code: string | undefined, status: number | undefined, message: string): string {
  if (code === "invalid_credentials") return "Incorrect email or password.";
  if (code === "email_not_confirmed") return "This account's email address is not confirmed yet.";
  if (status === 429 || /rate limit/i.test(message)) return "Too many sign-in attempts. Please wait a minute and try again.";
  if (status === undefined || status === 0 || status >= 500) {
    return "The sign-in service is unavailable. Please try again shortly.";
  }
  return "Sign-in failed. Please check your details and try again.";
}
