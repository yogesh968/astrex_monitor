import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { Flash, buttonClass, inputClass } from "@/components/ui";
import { signInAction } from "../actions";

export const metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  AccessDenied: "That email address is not on the team list. Ask an admin to add it.",
  Verification: "That sign-in link has expired or was already used. Request a new one.",
  Configuration: "Sign-in is not configured correctly on the server.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ sent?: string; error?: string }> }) {
  const { sent, error } = await searchParams;
  if ((await auth())?.user) redirect("/");
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Astrex Monitor</h1>
        <p className="mt-1 text-sm text-zinc-600">Sign in with your team email. We send you a one-time link.</p>
      </div>
      <Flash
        error={error ? (ERRORS[error] ?? "Sign-in failed. Try again.") : undefined}
        notice={sent ? "Check your inbox for the sign-in link." : undefined}
      />
      <form action={signInAction} className="flex flex-col gap-3">
        <label className="text-sm font-medium" htmlFor="email">Email</label>
        <input id="email" name="email" type="email" required autoComplete="email" placeholder="you@company.com" className={inputClass} />
        <button className={buttonClass}>Email me a sign-in link</button>
      </form>
    </main>
  );
}
