import { AnimatePresence } from "motion/react";
import { Sparkles } from "lucide-react";
import Modal from "../planner/Modal";
import AuthForm from "./AuthForm";
import { resolvePrompt, useSignInPrompt } from "../services/account";

/** The "sign in to continue" dialog. Opened from anywhere with requireSignIn(reason). */
export default function SignInPrompt() {
  const reason = useSignInPrompt();
  return (
    <AnimatePresence>
      {reason && (
        <Modal title="Sign in to continue" onClose={() => resolvePrompt(false)} bare>
          <div className="mb-6 pr-10">
            <span className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-sky-soft text-sun-deep"><Sparkles size={22} aria-hidden="true" /></span>
            <h2 className="text-3xl">{reason}</h2>
            <p className="mt-2 text-ink-2">It's free. Your trips are saved to your account, so you can open them on any device.</p>
          </div>
          <AuthForm />
        </Modal>
      )}
    </AnimatePresence>
  );
}
