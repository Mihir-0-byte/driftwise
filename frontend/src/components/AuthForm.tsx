import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useState } from "react";
import { ArrowUpRight, Eye, EyeOff, Loader2, Lock, Mail, MailCheck, User } from "lucide-react";
import { forgotPassword, googleSignIn, signIn, signUp, useFeatures } from "../services/account";

export type AuthMode = "in" | "up" | "forgot";

/**
 * Sign in / create account / forgot password. Used by the /login page and the
 * "sign in to continue" dialog. `next` is where Google sends people back to.
 */
export default function AuthForm({ start = "up", onDone, next = "/plan" }: { start?: AuthMode; onDone?: () => void; next?: string }) {
  const features = useFeatures();
  const [mode, setMode] = useState<AuthMode>(start);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  /** An email is on its way: show this instead of the form */
  const [sent, setSent] = useState<{ title: string; text: string } | null>(null);
  const id = useId();
  // coming back from Google with the Back button: the page wakes up as it was left
  useEffect(() => {
    const back = (e: PageTransitionEvent) => { if (e.persisted) setLeaving(false); };
    addEventListener("pageshow", back);
    return () => removeEventListener("pageshow", back);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (mode === "up" && !name.trim()) return setError("Please tell us your name.");
    if (!/^\S+@\S+\.\S{2,}$/.test(email.trim())) return setError("Please enter a valid email address.");
    if (mode === "up" && password.length < 8) return setError("Use a password of at least 8 characters.");
    if (mode !== "forgot" && !password) return setError("Please enter your password.");
    setBusy(true);
    try {
      if (mode === "forgot") {
        setSent({ title: "Check your email", text: await forgotPassword(email.trim()) });
      } else if (mode === "up") {
        const { confirm } = await signUp(name.trim(), email.trim(), password);
        if (confirm) {
          setPassword("");
          setSent({ title: "Check your email", text: `We've sent a link to ${email.trim()}. Open it, press "Confirm my email", then sign in here.` });
        } else onDone?.();
      } else {
        await signIn(email.trim(), password);
        onDone?.();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const switchTo = (m: AuthMode) => { setMode(m); setError(""); setSent(null); };
  const strength = password.length === 0 ? 0 : password.length < 8 ? 1 : password.length < 12 ? 2 : 3;

  if (sent) {
    return (
      <div role="status">
        <span className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-sky-soft text-sun-deep"><MailCheck size={22} aria-hidden="true" /></span>
        <h3 className="text-2xl">{sent.title}</h3>
        <p className="mt-2 text-ink-2">{sent.text}</p>
        <p className="mt-3 text-sm text-mute">Nothing there after a few minutes? Look in your spam folder, and check that the address is right.</p>
        <button type="button" className="btn btn-sun mt-6" onClick={() => switchTo("in")}><span>Go to sign in</span></button>
      </div>
    );
  }

  return (
    <div>
      {mode !== "forgot" ? (
        <div className="mb-7 grid grid-cols-2 rounded-full bg-sky-soft p-1 text-sm font-semibold" role="tablist" aria-label="Sign in or create an account">
          {(["up", "in"] as AuthMode[]).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => switchTo(m)}
              className={`relative rounded-full px-4 py-2.5 transition-colors ${mode === m ? "text-paper" : "text-ink-2 hover:text-ink"}`}
            >
              {mode === m && <motion.span layoutId={`${id}-tab`} className="absolute inset-0 rounded-full bg-ink" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <span className="relative">{m === "up" ? "Create account" : "Sign in"}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="mb-6">
          <h3 className="text-2xl">Forgot your password?</h3>
          <p className="mt-1 text-sm text-ink-2">Type your email and we'll send you a link for choosing a new one.</p>
        </div>
      )}

      {features.google && mode !== "forgot" && (
        <>
          <button type="button" className="btn btn-line w-full justify-center" disabled={leaving || busy} onClick={() => { setLeaving(true); googleSignIn(next); }}>
            {leaving ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <GoogleMark />}
            <span>{leaving ? "Opening Google…" : "Continue with Google"}</span>
          </button>
          <p className="my-5 flex items-center gap-3 text-xs text-mute before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">or with your email</p>
        </>
      )}

      <form onSubmit={submit} className="grid gap-4" noValidate>
        <AnimatePresence initial={false}>
          {mode === "up" && (
            <motion.label
              key="name"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              className="block overflow-hidden"
            >
              <span className="label">Your name</span>
              <span className="relative block">
                <User size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" aria-hidden="true" />
                <input className="field pl-10" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" placeholder="e.g. Asha" />
              </span>
            </motion.label>
          )}
        </AnimatePresence>
        <label className="block">
          <span className="label">Email</span>
          <span className="relative block">
            <Mail size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" aria-hidden="true" />
            <input className="field pl-10" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} autoComplete="email" inputMode="email" placeholder="you@example.com" />
          </span>
        </label>
        {mode !== "forgot" && (
          <label className="block">
            <span className="label">Password</span>
            <span className="relative block">
              <Lock size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-mute" aria-hidden="true" />
              <input
                className="field pl-10 pr-11"
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                maxLength={128}
                autoComplete={mode === "up" ? "new-password" : "current-password"}
                placeholder={mode === "up" ? "At least 8 characters" : "Your password"}
              />
              <button type="button" className="absolute right-1.5 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full text-mute hover:text-ink" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </span>
            {mode === "up" && (
              <span className="mt-2 flex items-center gap-2" aria-hidden="true">
                {[1, 2, 3].map((n) => (
                  <span key={n} className="h-1 flex-1 rounded-full transition-colors duration-300" style={{ background: strength >= n ? ["", "#ff6b5b", "#e0b44c", "#5fb37e"][strength] : "var(--color-line)" }} />
                ))}
                <span className="w-14 text-right text-xs text-mute">{["", "Too short", "Good", "Strong"][strength]}</span>
              </span>
            )}
          </label>
        )}
        {mode === "in" && features.reset && (
          <button type="button" className="-mt-1 justify-self-end text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline" onClick={() => switchTo("forgot")}>Forgot your password?</button>
        )}

        {error && <p className="text-sm text-sun-deep" role="alert">{error}</p>}

        <button type="submit" className="btn btn-sun mt-2 justify-center" disabled={busy || leaving}>
          {busy && <Loader2 size={18} className="animate-spin" aria-hidden="true" />}
          <span>{{ up: busy ? "Creating your account…" : "Create account", in: busy ? "Signing in…" : "Sign in", forgot: busy ? "Sending the link…" : "Send me a link" }[mode]}</span>
          {!busy && <ArrowUpRight size={18} aria-hidden="true" />}
        </button>
        <p className="text-center text-sm text-mute">
          {{ up: "Already have an account? ", in: "New to Driftwise? ", forgot: "Remembered it? " }[mode]}
          <button type="button" className="font-semibold text-ink underline-offset-4 hover:underline" onClick={() => switchTo(mode === "in" ? "up" : "in")}>
            {mode === "in" ? "Create one" : "Sign in"}
          </button>
        </p>
      </form>
    </div>
  );
}

/** Google's "G", in the colours its sign-in guidelines ask for. */
export function GoogleMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M47 24.6c0-1.6-.1-3.1-.4-4.6H24v9h12.9c-.6 3-2.2 5.5-4.8 7.2l7.7 6C44.4 38 47 31.8 47 24.6z" />
      <path fill="#FBBC05" d="M10.5 28.6a14.5 14.5 0 0 1 0-9.2l-8-6.2a24 24 0 0 0 0 21.6l8-6.2z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-8 6.2C6.5 42.6 14.6 48 24 48z" />
    </svg>
  );
}
