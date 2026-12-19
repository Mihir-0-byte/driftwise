import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ArrowUpRight, CheckCircle2, Cloud, Loader2, LogOut, MapPinned, TriangleAlert, Wallet } from "lucide-react";
import AuthForm from "../components/AuthForm";
import { DeleteAccount, Profile } from "../components/AccountSettings";
import Photo from "../components/Photo";
import TravelSky from "../planner/TravelSky";
import { signOut, usePerson } from "../services/account";

const PERKS = [
  { icon: MapPinned, text: "Day-by-day plans for any city on Earth" },
  { icon: Wallet, text: "A running budget in any currency" },
  { icon: Cloud, text: "Your trips on every device" },
];

/** ?problem=... from the server, when signing in with Google didn't work out */
const PROBLEMS: Record<string, string> = {
  cancelled: "Signing in with Google was cancelled. Nothing has changed.",
  expired: "That took too long, or was already finished. Please try again.",
  failed: "Signing in with Google didn't work. Please try again.",
  confirm_email: "Please confirm your email address first: open the link we sent you.",
  busy: "Too many tries. Please wait a few minutes and try again.",
  unavailable: "Signing in isn't available right now. Please try again later.",
};
/** ?notice=... from the pages our emails open */
const NOTICES: Record<string, string> = {
  confirmed: "Your email is confirmed. Sign in to start planning.",
  password: "Your password is changed. Sign in with the new one.",
};

/** /login: sign in or create an account. ?next=/plan sends you back afterwards. */
export default function Login() {
  const person = usePerson();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const next = (params.get("next") ?? "/plan").startsWith("/") && !(params.get("next") ?? "").startsWith("//") ? params.get("next") ?? "/plan" : "/plan";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  // show the message once, then take it out of the address (so reloading doesn't repeat it)
  useEffect(() => {
    const problem = params.get("problem"), notice = params.get("notice");
    if (!problem && !notice) return;
    const text = problem ? PROBLEMS[problem] ?? PROBLEMS.failed : NOTICES[notice!];
    if (text) setSaid({ ok: !problem, text });
    setParams((p) => { p.delete("problem"); p.delete("notice"); return p; }, { replace: true });
  }, [params, setParams]);
  const leave = async () => {
    setError("");
    setBusy(true);
    try { await signOut(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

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
          {said && (
            <p className={`mb-6 flex items-start gap-2.5 rounded-2xl border p-3.5 text-sm ${said.ok ? "border-line" : "border-sun-deep/40"}`} role={said.ok ? "status" : "alert"}>
              {said.ok ? <CheckCircle2 size={17} className="mt-0.5 shrink-0" aria-hidden="true" /> : <TriangleAlert size={17} className="mt-0.5 shrink-0 text-sun-deep" aria-hidden="true" />}
              <span>{said.text}</span>
            </p>
          )}
          {person === undefined ? (
            <p className="flex min-h-64 items-center justify-center gap-2.5 text-ink-2" role="status"><Loader2 size={18} className="animate-spin" aria-hidden="true" /> One moment…</p>
          ) : person ? (
            <div>
              <span className="grid h-14 w-14 place-items-center rounded-full bg-ink text-xl font-semibold text-paper">{person.name.slice(0, 1).toUpperCase()}</span>
              <h2 className="mt-5 text-3xl">Hi, {person.name.split(" ")[0]}.</h2>
              <p className="mt-2 break-words text-ink-2">You're signed in as {person.email}.</p>
              {error && <p className="mt-3 text-sm text-sun-deep" role="alert">{error}</p>}
              <div className="mt-7 flex flex-wrap gap-2">
                <button className="btn btn-sun" onClick={() => navigate(next)}><span>Go to my trips</span><ArrowUpRight size={18} aria-hidden="true" /></button>
                <button className="btn btn-line" disabled={busy} onClick={leave}>{busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <LogOut size={16} aria-hidden="true" />}<span>{busy ? "Signing out…" : "Sign out"}</span></button>
              </div>
              <Profile key={person.id} person={person} />
              <DeleteAccount person={person} />
            </div>
          ) : (
            <>
              <h2 className="mb-1 text-3xl">Welcome to Driftwise</h2>
              <p className="mb-7 text-ink-2">Create a free account, or sign in to see your trips.</p>
              <AuthForm key={params.get("mode")} start={params.get("mode") === "signin" ? "in" : params.get("mode") === "forgot" ? "forgot" : "up"} onDone={() => navigate(next)} next={next} />
            </>
          )}
        </motion.div>
      </section>
    </>
  );
}
