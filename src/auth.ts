import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { redirect } from "next/navigation";
import NextAuth from "next-auth";
import Resend from "next-auth/providers/resend";
import { getDb } from "@/db";
import { accounts, sessions, users, verificationTokens } from "@/db/schema";

/**
 * Who may sign in: ALLOWED_EMAILS is a comma-separated list of addresses or
 * whole domains ("@example.com"). In production an empty list lets nobody in.
 */
export function isAllowedEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const list = (process.env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) return process.env.NODE_ENV !== "production";
  const e = email.toLowerCase();
  return list.some((entry) => (entry.startsWith("@") ? e.endsWith(entry) : e === entry));
}

export const { handlers, auth, signIn, signOut } = NextAuth(async () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  adapter: DrizzleAdapter((await getDb()) as any, {
    usersTable: users,
    accountsTable: accounts,
    sessionsTable: sessions,
    verificationTokensTable: verificationTokens,
  }),
  session: { strategy: "jwt" },
  trustHost: true,
  pages: { signIn: "/login", verifyRequest: "/login?sent=1", error: "/login" },
  providers: [
    Resend({
      apiKey: process.env.RESEND_API_KEY,
      from: process.env.EMAIL_FROM,
      // Without an email key (local development) the sign-in link is printed to the server log.
      ...(process.env.RESEND_API_KEY
        ? {}
        : {
            async sendVerificationRequest({ identifier, url }) {
              if (process.env.NODE_ENV === "production") throw new Error("RESEND_API_KEY is not set");
              console.log(`\n[auth] Sign-in link for ${identifier}:\n${url}\n`);
            },
          }),
    }),
  ],
  callbacks: {
    signIn: ({ user }) => isAllowedEmail(user.email),
  },
}));

/** Use at the top of every dashboard page and server action. */
export async function requireUser() {
  const session = await auth();
  if (!session?.user?.email || !isAllowedEmail(session.user.email)) redirect("/login");
  return session.user;
}
