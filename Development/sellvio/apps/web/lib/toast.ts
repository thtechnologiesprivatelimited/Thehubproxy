// Lightweight global toast state — no external dependencies
// Usage: showToast("Order updated", "success") or showToast("Failed to update", "error")

type ToastType = "success" | "error" | "info";
type Toast = { id: number; message: string; type: ToastType };
type Listener = (toasts: Toast[]) => void;

let nextId = 0;
let toasts: Toast[] = [];
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((fn) => fn([...toasts]));
}

export function showToast(message: string, type: ToastType = "info") {
  const id = nextId++;
  toasts = [...toasts, { id, message, type }];
  notify();

  // Auto-dismiss after 4 seconds
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    notify();
  }, 4000);
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getToasts(): Toast[] {
  return toasts;
}

export type { Toast, ToastType };
