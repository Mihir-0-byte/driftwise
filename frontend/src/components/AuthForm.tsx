import { AnimatePresence, motion } from "motion/react";
import { useId, useState } from "react";
import { ArrowUpRight, Eye, EyeOff, Loader2, Lock, Mail, User } from "lucide-react";
import { signIn, signUp } from "../services/account";

type Mode = "in" | "up";

/** Sign in / create account. Used by the /login page and the "sign in to continue" dialog. */
export default function AuthForm({ start = "up", onDone }: { start?: Mode; onDone?: () => void }) {
  const [mode, setMode] = useState<Mode>(start);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (mode === "up" && !name.trim()) return setError("Please tell us your name.");
    if (!/^\S+@\S+\.\S{2,}$/.test(email.trim())) return setError("Please enter a valid email address.");
    if (mode === "up" && password.length < 8) return setError("Use a password of at least 8 characters.");
    if (!password) return setError("Please enter your password.");
    setBusy(true);
    try {
      if (mode === "up") await signUp(name.trim(), email.trim(), password);
      else await signIn(email.trim(), password);
      onDone?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const switchTo = (m: Mode) => { setMode(m); setError(""); };
  const strength = password.length === 0 ? 0 : password.length < 8 ? 1 : password.length < 12 ? 2 : 3;

  return (
    <div>
      <div className="mb-7 grid grid-cols-2 rounded-full bg-sky-soft p-1 text-sm font-semibold" role="tablist" aria-label="Sign in or create an account">
        {(["up", "in"] as Mode[]).map((m) => (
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

        {error && <p className="text-sm text-sun-deep" role="alert">{error}</p>}

        <button type="submit" className="btn btn-sun mt-2 justify-center" disabled={busy}>
          {busy && <Loader2 size={18} className="animate-spin" aria-hidden="true" />}
          <span>{busy ? (mode === "up" ? "Creating your account…" : "Signing in…") : mode === "up" ? "Create account" : "Sign in"}</span>
          {!busy && <ArrowUpRight size={18} aria-hidden="true" />}
        </button>
        <p className="text-center text-sm text-mute">
          {mode === "up" ? "Already have an account? " : "New to Driftwise? "}
          <button type="button" className="font-semibold text-ink underline-offset-4 hover:underline" onClick={() => switchTo(mode === "up" ? "in" : "up")}>
            {mode === "up" ? "Sign in" : "Create one"}
          </button>
        </p>
      </form>
    </div>
  );
}
