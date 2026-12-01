"use server";

import { redirect } from "next/navigation";
import { LOGIN_PATH, safeNextPath } from "@/lib/auth/routing";
import { signInErrorMessage } from "@/lib/auth/messages";
import { createClient } from "@/lib/supabase/server";

export type SignInState = { error: string | null; email: string };

/** Email + password sign-in. There is no sign-up action by design. */
export async function signIn(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = safeNextPath(formData.get("next"));

  if (!email || !password) return { error: "Enter your email and password.", email };

  let message: string | null = null;
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) message = signInErrorMessage(error.code, error.status, error.message);
  } catch {
    message = "Could not reach the sign-in service. Check your connection and try again.";
  }
  if (message) return { error: message, email };

  redirect(next); // outside try: redirect() works by throwing
}

export async function signOut(): Promise<void> {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut({ scope: "local" });
  } finally {
    redirect(LOGIN_PATH);
  }
}
