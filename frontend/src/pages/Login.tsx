import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ArrowUpRight, Cloud, Loader2, LogOut, MapPinned, Trash2, Wallet } from "lucide-react";
import AuthForm from "../components/AuthForm";
import Photo from "../components/Photo";
import TravelSky from "../planner/TravelSky";
import { deleteAccount, signOut, usePerson } from "../services/account";

const PERKS = [
  { icon: MapPinned, text: "Day-by-day plans for any city on Earth" },
  { icon: Wallet, text: "A running budget in any currency" },
  { icon: Cloud, text: "Your trips on every device" },
];

/** /login: sign in or create an account. ?next=/plan sends you back afterwards. */
export default function Login() {
  const person = usePerson();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = (params.get("next") ?? "/plan").startsWith("/") && !(params.get("next") ?? "").startsWith("//") ? params.get("next") ?? "/plan" : "/plan";
  const [error, setError] = useState("");

  useEffect(() => {
    document.title = "Sign in: Driftwise";
    document.documentElement.classList.add("night");
    return () => document.documentElement.classList.remove("night");
  }, []);

  return (
    <>
      <TravelSky />
      <section data-tone="sky" className="relative mx-auto grid min-h-[100dvh] max-w-[1300px] items-center gap-12 px-6 pb-16 pt-28 md:px-10 lg:grid-cols-[1.05fr_1fr] lg:gap-20">
        <div className="hidden lg:block">
          <motion.p className="eyebrow" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.15 }}>Your Driftwise account</motion.p>
          <motion.h1
            className="display mt-4 text-[clamp(3.2rem,6.5vw,6.2rem)] leading-[0.92] text-ink"
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 1, ease: [0.16, 1, 0.3, 1] }}
          >
            Every trip,<br />kept in one place.
          </motion.h1>
          <ul className="mt-10 grid gap-4">
            {PERKS.map(({ icon: Icon, text }, i) => (
              <motion.li
                key={text}
                className="flex items-center gap-4 text-lg text-ink-2"
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.4 + i * 0.12, duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
              >
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-line bg-cloud/60"><Icon size={19} aria-hidden="true" /></span>
                {text}
              </motion.li>
            ))}
          </ul>
          <motion.div
            className="relative mt-12 aspect-[16/8] overflow-hidden rounded-[1.75rem] ring-1 ring-white/10"
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.6, duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
          >
            <Photo id="amalfi" alt="" eager sizes="40vw" className="h-full w-full" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
            <p className="absolute bottom-4 left-5 text-sm text-white/80">Amalfi Coast, Italy</p>
          </motion.div>
        </div>

        <motion.div
          className="panel mx-auto w-full max-w-md p-7 md:p-9"
          initial={{ opacity: 0, y: 40 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2, duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
        >
          {person ? (
            <div>
              <span className="grid h-14 w-14 place-items-center rounded-full bg-ink text-xl font-semibold text-paper">{person.name.slice(0, 1).toUpperCase()}</span>
              <h2 className="mt-5 text-3xl">Hi, {person.name.split(" ")[0]}.</h2>
              <p className="mt-2 text-ink-2">You're signed in as {person.email}.</p>
              {error && <p className="mt-3 text-sm text-sun-deep" role="alert">{error}</p>}
              <div className="mt-7 flex flex-wrap gap-2">
                <button className="btn btn-sun" onClick={() => navigate(next)}><span>Go to my trips</span><ArrowUpRight size={18} aria-hidden="true" /></button>
                <button className="btn btn-line" onClick={() => signOut().catch((e) => setError((e as Error).message))}><LogOut size={16} aria-hidden="true" /><span>Sign out</span></button>
              </div>
              <DeleteAccount />
            </div>
          ) : (
            <>
              <h2 className="mb-1 text-3xl">Welcome to Driftwise</h2>
              <p className="mb-7 text-ink-2">Create a free account, or sign in to see your trips.</p>
              <AuthForm start={params.get("mode") === "signin" ? "in" : "up"} onDone={() => navigate(next)} />
            </>
          )}
        </motion.div>
      </section>
    </>
  );
}

/** Delete the account: hidden behind a link, and the password is asked again. */
function DeleteAccount() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!open) {
    return (
      <button className="mt-8 flex items-center gap-1.5 text-sm text-mute underline-offset-4 hover:text-sun-deep hover:underline" onClick={() => setOpen(true)}>
        <Trash2 size={14} aria-hidden="true" /> Delete my account
      </button>
    );
  }
  return (
    <form
      className="mt-8 rounded-2xl border border-sun-deep/40 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        setBusy(true);
        try { await deleteAccount(password); } catch (err) { setError((err as Error).message); setBusy(false); }
      }}
    >
      <p className="font-semibold">Delete your account?</p>
      <p className="mt-1 text-sm text-ink-2">Your account and every trip in it are deleted for good. This can't be undone.</p>
      <label className="mt-4 block">
        <span className="label">Type your password to confirm</span>
        <input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" maxLength={128} />
      </label>
      {error && <p className="mt-2 text-sm text-sun-deep" role="alert">{error}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="submit" className="btn btn-sm justify-center bg-sun-deep text-white" disabled={busy || !password}>
          {busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}<span>Delete everything</span>
        </button>
        <button type="button" className="btn btn-line btn-sm" onClick={() => { setOpen(false); setPassword(""); setError(""); }}><span>Keep my account</span></button>
      </div>
    </form>
  );
}
