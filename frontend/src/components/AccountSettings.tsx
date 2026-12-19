import { useMemo, useState } from "react";
import { Check, Loader2, Trash2 } from "lucide-react";
import { deleteAccount, googleSignIn, updateProfile, useFeatures, type Person } from "../services/account";
import { currencyList, currencyName, useRates } from "../services/money";
import { readSession, writeSession } from "../services/storage";
import { GoogleMark } from "./AuthForm";

/** Name, home currency and how the person signs in. */
export function Profile({ person }: { person: Person }) {
  const { profile } = useFeatures();
  const rates = useRates();
  const currencies = useMemo(() => [...new Set([person.currency ?? "USD", ...currencyList(rates.rates)])], [rates, person.currency]);
  const [name, setName] = useState(person.name);
  const [currency, setCurrency] = useState(person.currency ?? "USD");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  if (!profile) return null;
  const changed = name.trim() !== person.name || currency !== (person.currency ?? "USD");

  return (
    <form
      className="mt-8 grid gap-4 border-t border-line pt-6"
      aria-label="Your profile"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaid(null);
        if (!name.trim()) return setSaid({ ok: false, text: "Please tell us your name." });
        setBusy(true);
        try {
          await updateProfile({ name: name.trim(), currency });
          setSaid({ ok: true, text: "Saved." });
        } catch (err) {
          setSaid({ ok: false, text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="block">
        <span className="label">Your name</span>
        <input className="field" value={name} onChange={(e) => { setName(e.target.value); setSaid(null); }} maxLength={60} autoComplete="name" />
      </label>
      <label className="block">
        <span className="label">Home currency, used for new trips</span>
        <select className="field" value={currency} onChange={(e) => { setCurrency(e.target.value); setSaid(null); }}>
          {currencies.map((c) => <option key={c} value={c}>{c}: {currencyName(c)}</option>)}
        </select>
      </label>
      <p className="text-sm text-mute">You sign in with {[person.google && "Google", person.password && "your email and password"].filter(Boolean).join(" or ") || "your email"}.</p>
      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-line btn-sm" disabled={busy || !changed}>
          {busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}<span>{busy ? "Saving…" : "Save changes"}</span>
        </button>
        {said && <p className={`text-sm ${said.ok ? "text-ink-2" : "text-sun-deep"}`} role={said.ok ? "status" : "alert"}>{said.text}</p>}
      </div>
    </form>
  );
}

/**
 * Delete the account: hidden behind a link. People with a password type it again.
 * People who only use Google sign in with Google again first, then type their
 * email, so it can't happen by accident or to the wrong account.
 */
export function DeleteAccount({ person }: { person: Person }) {
  const byGoogle = !!person.google && !person.password;
  // (coming back from signing in with Google again: carry on where we were)
  const [open, setOpen] = useState(() => byGoogle && readSession("deleting") === person.email);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [again, setAgain] = useState(false);
  if (!open) {
    return (
      <button className="mt-8 flex items-center gap-1.5 text-sm text-mute underline-offset-4 hover:text-sun-deep hover:underline" onClick={() => setOpen(true)}>
        <Trash2 size={14} aria-hidden="true" /> Delete my account
      </button>
    );
  }
  const close = () => { writeSession("deleting", null); setOpen(false); setTyped(""); setError(""); setAgain(false); };
  const ready = byGoogle ? typed.trim().toLowerCase() === person.email.toLowerCase() : !!typed;
  return (
    <form
      className="mt-8 rounded-2xl border border-sun-deep/40 p-4"
      aria-label="Delete your account"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        setError("");
        setBusy(true);
        try {
          await deleteAccount(byGoogle ? "" : typed);
          writeSession("deleting", null);
        } catch (err) {
          setAgain((err as { code?: string }).code === "google_again");
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <p className="font-semibold">Delete your account?</p>
      <p className="mt-1 text-sm text-ink-2">Your account, every trip in it and your favourites are deleted for good. This can't be undone.</p>
      <label className="mt-4 block">
        <span className="label">{byGoogle ? `Type ${person.email} to confirm` : "Type your password to confirm"}</span>
        {byGoogle
          ? <input className="field" type="email" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" maxLength={254} />
          : <input className="field" type="password" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="current-password" maxLength={128} />}
      </label>
      {error && <p className="mt-2 text-sm text-sun-deep" role="alert">{error}</p>}
      {again && (
        <button type="button" className="btn btn-line btn-sm mt-3" onClick={() => { writeSession("deleting", person.email); googleSignIn("/login"); }}>
          <GoogleMark size={15} /><span>Sign in with Google again</span>
        </button>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="submit" className="btn btn-sm justify-center bg-sun-deep text-white" disabled={busy || !ready}>
          {busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}<span>{busy ? "Deleting…" : "Delete everything"}</span>
        </button>
        <button type="button" className="btn btn-line btn-sm" disabled={busy} onClick={close}><span>Keep my account</span></button>
      </div>
    </form>
  );
}
