import Link from "next/link";
import { requireUser } from "@/auth";
import { signOutAction } from "../actions";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return (
    <div className="min-h-screen">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center gap-6 px-6 py-3">
          <Link href="/" className="font-semibold tracking-tight">Astrex Monitor</Link>
          <nav className="flex gap-4 text-sm text-zinc-600">
            <Link href="/" className="hover:text-zinc-900">Sites</Link>
            <Link href="/incidents" className="hover:text-zinc-900">Incidents</Link>
            <Link href="/channels" className="hover:text-zinc-900">Alert channels</Link>
          </nav>
          <form action={signOutAction} className="ml-auto flex items-center gap-3 text-sm text-zinc-500">
            <span className="hidden sm:inline">{user.email}</span>
            <button className="text-zinc-700 underline-offset-2 hover:underline">Sign out</button>
          </form>
        </div>
      </header>
      <main className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-8">{children}</main>
    </div>
  );
}
