"use client";

import { useEffect } from "react";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[Dashboard Error]", error);
  }, [error]);

  return (
    <div className="flex h-full min-h-[400px] items-center justify-center">
      <div className="max-w-md text-center">
        <h2 className="text-lg font-semibold text-[#111827]">Something went wrong</h2>
        <p className="mt-2 text-sm text-[#6b7280]">
          {error.message || "An unexpected error occurred."}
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
