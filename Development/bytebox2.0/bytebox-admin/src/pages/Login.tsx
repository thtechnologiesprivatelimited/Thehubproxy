import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { api, auth, ApiError } from "../lib/api";
import { Button, inputClass } from "../lib/ui";

export default function Login() {
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    auth.set(token.trim());
    try {
      await api.ping();
      navigate("/notifications", { replace: true });
    } catch (err) {
      auth.clear();
      setError(err instanceof ApiError ? err.message : "Could not reach the API");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-8 shadow-sm"
      >
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
            <ShieldCheck size={24} />
          </div>
          <h1 className="text-lg font-semibold">ByteBox Admin</h1>
          <p className="mt-1 text-sm text-[var(--color-text-muted)]">
            Paste the internal access token to continue.
          </p>
        </div>

        <input
          type="password"
          autoFocus
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="X-Internal-Token"
          className={inputClass}
        />

        {error && <p className="mt-3 text-sm text-[var(--color-danger)]">{error}</p>}

        <Button type="submit" disabled={busy || !token.trim()} className="mt-5 w-full justify-center">
          {busy ? "Verifying…" : "Sign in"}
        </Button>
      </form>
    </div>
  );
}
