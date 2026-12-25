"use client";

import { useState } from "react";
import { ApiPrewarm } from "@/components/api-prewarm";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { signIn } from "@/lib/auth-client";

/**
 * Where to land after signing in, when something sent the user here mid-flow
 * (connecting an Amazon account, for one). Only this app and our own API are
 * allowed targets — anything else is an open redirect waiting to be abused.
 */
function safeRedirect(raw: string | null): string | null {
  if (!raw) return null;
  if (raw.startsWith("/") && !raw.startsWith("//")) return raw;
  try {
    const target = new URL(raw);
    if (target.origin === window.location.origin) return target.toString();
    const api = process.env.NEXT_PUBLIC_API_URL;
    if (api && target.origin === new URL(api).origin) return target.toString();
  } catch {
    // fall through
  }
  return null;
}

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [slowConnection, setSlowConnection] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    setSlowConnection(false);

    // Show "connecting" message if login takes > 3 seconds (Render cold start)
    const slowTimer = setTimeout(() => setSlowConnection(true), 3000);

    const { error } = await signIn.email({
      email,
      password,
    });

    clearTimeout(slowTimer);
    setSlowConnection(false);

    if (error) {
      setError(error.message || "Something went wrong. Please try again.");
      setLoading(false);
    } else {
      // An explicit destination wins over the usual landing pages
      const target = safeRedirect(
        new URLSearchParams(window.location.search).get("redirect")
      );
      if (target) {
        window.location.href = target;
        return;
      }

      // Check if super admin → redirect to admin panel
      try {
        const params = new URLSearchParams();
        params.set("input", JSON.stringify({}));
        const res = await fetch("/api/trpc/auth.me?" + params, { credentials: "include" });
        const d = await res.json();
        const user = d.result?.data?.json?.user || d.result?.data?.user;
        if (user?.isSuperAdmin) {
          window.location.href = "/admin";
          return;
        }
      } catch {}
      window.location.href = "/dashboard";
    }
  };

  return (
    <>
      <ApiPrewarm />
      {/* Logo */}
      <div className="mb-6 flex flex-col items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-foreground text-base font-bold">
          S
        </div>
        <span className="text-lg font-semibold tracking-tight text-foreground">
          Sellvio
        </span>
      </div>

      {/* Card */}
      <div className="rounded-xl border border-border bg-card p-6">
        <h1 className="text-base font-semibold text-card-foreground">
          Welcome back
        </h1>
        <p className="mt-1 text-xs text-muted-foreground">
          Sign in to your account to continue
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="email"
              className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground"
            >
              Email
            </label>
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
            />
          </div>

          <div>
            <label
              htmlFor="password"
              className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground"
            >
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
            />
          </div>

          {error && (
            <p className="text-xs text-destructive">{error}</p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex h-11 w-full flex-col items-center justify-center rounded-md bg-primary text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {slowConnection && (
                  <span className="mt-1 text-[10px] font-normal opacity-80">
                    Connecting to server...
                  </span>
                )}
              </>
            ) : (
              "Sign in"
            )}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-muted-foreground">
          Don&apos;t have an account?{" "}
          <Link href="/register" className="text-primary hover:underline">
            Sign up
          </Link>
        </p>
      </div>
    </>
  );
}
