"use client";

import Link from "next/link";

export default function Error({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="min-h-screen bg-sky-50 flex items-center justify-center">
      <div className="text-center max-w-md px-6">
        <h1 className="text-4xl font-[family-name:var(--font-sansita)] text-vanta-950 mb-4">
          Something went wrong
        </h1>
        <p className="text-sm text-vanta-500 font-[family-name:var(--font-inter)] mb-8">
          An unexpected error occurred. Please try again.
        </p>
        <div className="flex items-center justify-center gap-4">
          <button
            onClick={reset}
            className="px-6 py-3 rounded-full bg-vanta-950 text-white text-sm font-medium font-[family-name:var(--font-inter)] hover:bg-vanta-800 transition-colors"
          >
            Try again
          </button>
          <Link
            href="/"
            className="px-6 py-3 rounded-full border border-vanta-200 text-sm text-vanta-600 font-[family-name:var(--font-inter)] hover:border-vanta-400 transition-colors"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}
