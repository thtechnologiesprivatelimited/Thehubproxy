// MSG91 hosted OTP widget, browser edition.
//
// The Android app uses sendotp_flutter_sdk against the same widget. The code
// itself never touches our API: MSG91 sends the SMS, verifies the code, and
// hands back an access token, which we post to /v1/auth/msg91/verify where the
// server confirms it with its own authkey and reads the verified phone from
// MSG91's response. That is why the same endpoint serves a browser unchanged.
//
// UNVERIFIED at the time of writing: whether this widget id has the web channel
// enabled in the MSG91 console. If it does not, sendOtp fails and the UI says
// so rather than pretending the code is on its way.

const WIDGET_ID = import.meta.env.VITE_MSG91_WIDGET_ID as string | undefined;
const TOKEN_AUTH = import.meta.env.VITE_MSG91_TOKEN_AUTH as string | undefined;
const SCRIPT_SRC = "https://verify.msg91.com/otp-provider.js";

type Cb = (data: unknown) => void;

declare global {
  interface Window {
    initSendOTP?: (config: Record<string, unknown>) => void;
    sendOtp?: (identifier: string, success: Cb, failure: Cb) => void;
    verifyOtp?: (otp: string, success: Cb, failure: Cb) => void;
    retryOtp?: (channel: string | null, success: Cb, failure: Cb) => void;
  }
}

export const msg91Configured = !!WIDGET_ID && !!TOKEN_AUTH;

let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.initSendOTP) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = SCRIPT_SRC;
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => {
      loading = null;
      reject(new Error("Could not reach the SMS provider"));
    };
    document.head.appendChild(el);
  });
  return loading;
}

let initialised = false;

export async function initMsg91(): Promise<void> {
  if (!msg91Configured) throw new Error("Phone sign-in is not configured");
  await loadScript();
  if (initialised) return;
  window.initSendOTP?.({
    widgetId: WIDGET_ID,
    tokenAuth: TOKEN_AUTH,
    exposeMethods: true,
    success: () => {},
    failure: () => {},
  });
  initialised = true;
}

/** Reads whatever error shape MSG91 returns into something a human can read. */
function describe(err: unknown, fallback: string): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const o = err as Record<string, unknown>;
    const m = o.message ?? o.msg ?? o.error;
    if (typeof m === "string" && m.trim()) return m;
  }
  return fallback;
}

/** [phone] must be digits with the country code, no plus, e.g. 919876543210. */
export function sendOtp(phone: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!window.sendOtp) return reject(new Error("Phone sign-in is unavailable right now"));
    window.sendOtp(
      phone,
      () => resolve(),
      (err) => reject(new Error(describe(err, "Could not send the code"))),
    );
  });
}

/** Resolves to the MSG91 access token, which the API exchanges for a session. */
export function verifyOtp(code: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!window.verifyOtp) return reject(new Error("Phone sign-in is unavailable right now"));
    window.verifyOtp(
      code,
      (data) => {
        // The access token arrives as `message` on the success payload. The
        // server reads the phone from MSG91's own verification response, so a
        // tampered token simply fails there.
        const token = (data as { message?: string } | undefined)?.message;
        if (typeof token === "string" && token) resolve(token);
        else reject(new Error("The provider did not return a valid token"));
      },
      (err) => reject(new Error(describe(err, "That code is not right"))),
    );
  });
}

export function retryOtp(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!window.retryOtp) return reject(new Error("Phone sign-in is unavailable right now"));
    window.retryOtp(
      null,
      () => resolve(),
      (err) => reject(new Error(describe(err, "Could not resend the code"))),
    );
  });
}
