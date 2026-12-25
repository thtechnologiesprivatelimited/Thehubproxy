"use client";

import { useState, useEffect } from "react";
import { subscribeToasts, getToasts, type Toast } from "@/lib/toast";

export function ToastContainer() {
  const [toasts, setToasts] = useState<Toast[]>(getToasts);

  useEffect(() => {
    return subscribeToasts(setToasts);
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`flex items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium text-white shadow-lg transition-all ${
            t.type === "success"
              ? "bg-emerald-600"
              : t.type === "error"
                ? "bg-red-600"
                : "bg-[#4f46e5]"
          }`}
        >
          {t.type === "success" && <span>&#10003;</span>}
          {t.type === "error" && <span>&#10007;</span>}
          {t.message}
        </div>
      ))}
    </div>
  );
}
