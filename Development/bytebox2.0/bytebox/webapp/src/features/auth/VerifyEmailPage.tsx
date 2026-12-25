import { useState } from "react";
import { MailCheck } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { useSession } from "../../lib/session";
import { Button, Field, inputClass, toast } from "../../components/ui";

export function VerifyEmailPage() {
  const { user, setUser, signOut } = useSession();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setUser(await api.verifyEmail(code.trim()));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not verify. Please try again.");
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true);
    try {
      await api.resendEmailCode();
      toast.show("A new code is on its way.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not resend the code.");
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-[400px] rounded-[14px] border border-border bg-surface p-6 shadow-sm">
        <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-[12px] bg-accent-soft">
          <MailCheck size={22} className="text-accent" />
        </span>
        <h1 className="text-[19px] font-semibold">Verify your email</h1>
        <p className="mt-1 text-sm text-text-muted">
          Enter the 6-digit code sent to <span className="font-medium text-text">{user?.email}</span>.
        </p>

        <form onSubmit={submit} className="mt-5 space-y-3.5">
          <Field label="Verification code">
            <input
              className={`${inputClass} tnum text-center text-lg tracking-[0.4em]`}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="······"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              required
            />
          </Field>

          {error && <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}

          <Button type="submit" variant="primary" loading={busy} className="w-full" disabled={code.length < 6}>
            Verify
          </Button>
        </form>

        <div className="mt-4 flex items-center justify-between text-[13px]">
          <button onClick={resend} disabled={resending} className="font-medium text-accent hover:underline disabled:opacity-50">
            {resending ? "Sending..." : "Resend code"}
          </button>
          <button onClick={signOut} className="text-text-muted hover:text-text">
            Use a different account
          </button>
        </div>
      </div>
    </div>
  );
}
