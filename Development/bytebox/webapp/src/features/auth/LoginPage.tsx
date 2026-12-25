import { useState } from "react";
import { ArrowLeft, Lock, Mail, Phone, ShieldCheck } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { useSession } from "../../lib/session";
import { Button, Field, inputClass } from "../../components/ui";
import { initMsg91, msg91Configured, sendOtp, verifyOtp } from "./msg91";

type Tab = "phone" | "email";
type EmailMode = "signin" | "register";

export function LoginPage() {
  const [tab, setTab] = useState<Tab>("email");

  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-7 text-center">
          <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-[13px] bg-accent text-xl font-bold text-white">
            B
          </span>
          <h1 className="text-[22px] font-semibold tracking-tight">Welcome to ByteBox</h1>
          <p className="mt-1 text-sm text-text-muted">Free encrypted cloud storage</p>
        </div>

        <div className="rounded-[14px] border border-border bg-surface p-5 shadow-sm">
          <div className="mb-5 flex rounded-[10px] bg-surface-2 p-1">
            {(["email", "phone"] as Tab[]).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`flex flex-1 items-center justify-center gap-2 rounded-[8px] py-2 text-sm font-medium transition-colors ${
                  tab === t ? "bg-surface text-text shadow-sm" : "text-text-muted hover:text-text"
                }`}
              >
                {t === "email" ? <Mail size={15} /> : <Phone size={15} />}
                {t === "email" ? "Email" : "Phone"}
              </button>
            ))}
          </div>

          {tab === "email" ? <EmailForm /> : <PhoneForm />}
        </div>

        <p className="mt-5 text-center text-[12px] leading-relaxed text-text-faint">
          By continuing you agree to the{" "}
          <a href="https://byteboxapp.com/terms" className="underline hover:text-text-muted">
            Terms
          </a>{" "}
          and{" "}
          <a href="https://byteboxapp.com/privacy" className="underline hover:text-text-muted">
            Privacy Policy
          </a>
          .
        </p>
      </div>
    </div>
  );
}

function EmailForm() {
  const { signIn } = useSession();
  const [mode, setMode] = useState<EmailMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [referral, setReferral] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === "register" && password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setBusy(true);
    try {
      const auth =
        mode === "signin"
          ? await api.login(email.trim(), password)
          : await api.register({
              email: email.trim(),
              password,
              display_name: name.trim() || undefined,
              referral_code: referral.trim() || undefined,
            });
      signIn(auth);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3.5">
      {mode === "register" && (
        <Field label="Name">
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your display name"
            autoComplete="name"
          />
        </Field>
      )}

      <Field label="Email">
        <input
          className={inputClass}
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
        />
      </Field>

      <Field label="Password" hint={mode === "register" ? "At least 8 characters" : undefined}>
        <input
          className={inputClass}
          type="password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Enter your password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
        />
      </Field>

      {mode === "register" && (
        <Field label="Referral code" hint="Optional. Both of you get 5 GB.">
          <input
            className={inputClass}
            value={referral}
            onChange={(e) => setReferral(e.target.value.toUpperCase())}
            placeholder="ABCD1234"
          />
        </Field>
      )}

      {error && <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}

      <Button type="submit" variant="primary" loading={busy} className="w-full">
        {mode === "signin" ? "Sign in" : "Create account"}
      </Button>

      <p className="pt-1 text-center text-[13px] text-text-muted">
        {mode === "signin" ? "New to ByteBox?" : "Already have an account?"}{" "}
        <button
          type="button"
          onClick={() => {
            setMode(mode === "signin" ? "register" : "signin");
            setError(null);
          }}
          className="font-medium text-accent hover:underline"
        >
          {mode === "signin" ? "Create an account" : "Sign in"}
        </button>
      </p>
    </form>
  );
}

function PhoneForm() {
  const { signIn } = useSession();
  const [stage, setStage] = useState<"number" | "code">("number");
  const [country, setCountry] = useState("91");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const digits = `${country}${phone}`.replace(/\D/g, "");

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await initMsg91();
      await sendOtp(digits);
      setStage("code");
      setNotice(`Code sent to +${country} ${phone}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the code");
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const accessToken = await verifyOtp(code.trim());
      // The token is proof of a verified phone. The server re-checks it with
      // MSG91 before it will issue a session.
      signIn(await api.msg91Verify(accessToken));
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code is not right");
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  if (!msg91Configured) {
    return (
      <p className="rounded-[10px] bg-warning-soft px-3 py-2.5 text-[13px] text-warning">
        Phone sign-in is not configured for the web app yet. Use email for now.
      </p>
    );
  }

  if (stage === "number") {
    return (
      <form onSubmit={send} className="space-y-3.5">
        <Field label="Phone number">
          <div className="flex gap-2">
            <div className="flex items-center gap-1 rounded-[10px] border border-border bg-surface px-3 text-sm">
              <span className="text-text-muted">+</span>
              <input
                value={country}
                onChange={(e) => setCountry(e.target.value.replace(/\D/g, "").slice(0, 3))}
                className="w-8 bg-transparent outline-none"
                aria-label="Country code"
              />
            </div>
            <input
              className={inputClass}
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
              placeholder="9876543210"
              inputMode="numeric"
              autoComplete="tel-national"
              required
            />
          </div>
        </Field>

        {error && <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</p>}

        <Button type="submit" variant="primary" loading={busy} className="w-full" disabled={phone.length < 6}>
          Send code
        </Button>
        <p className="flex items-center justify-center gap-1.5 text-center text-[12px] text-text-faint">
          <ShieldCheck size={13} />
          The code is verified by our SMS provider, never stored here
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={verify} className="space-y-3.5">
      <button
        type="button"
        onClick={() => {
          setStage("number");
          setCode("");
          setError(null);
        }}
        className="flex items-center gap-1.5 text-[13px] text-text-muted hover:text-text"
      >
        <ArrowLeft size={14} />
        Change number
      </button>

      {notice && <p className="text-[13px] text-text-muted">{notice}</p>}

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

      <Button type="submit" variant="primary" loading={busy} className="w-full" disabled={code.length < 4}>
        <Lock size={15} />
        Verify
      </Button>
    </form>
  );
}
