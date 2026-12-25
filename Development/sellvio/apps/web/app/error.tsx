"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[App Error]", error);
    Sentry.captureException(error);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f9fafb]">
      <div className="max-w-md text-center">
        <h2 className="text-xl font-semibold text-[#111827]">Something went wrong</h2>
        <p className="mt-2 text-sm text-[#6b7280]">
          An unexpected error occurred. Please try again.
        </p>
        <button
          onClick={reset}
          className="mt-4 rounded-lg bg-[#4f46e5] px-4 py-2 text-sm font-medium text-white hover:bg-[#4338ca]"
        >
          Try again
        </button>
      </div>
    </div>
  );
}
