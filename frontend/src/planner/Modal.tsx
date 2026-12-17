import { motion } from "motion/react";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { getLenis } from "../components/SmoothScroll";

/**
 * A centred dialog that scales up from below. Escape or the backdrop closes it.
 * It is drawn straight into <body> (a portal): inside an animated section a
 * "fixed" dialog gets trapped in that section, and later sections paint over
 * it and swallow clicks on its buttons.
 */
export default function Modal({ title, onClose, children, wide = false, bare = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; bare?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    getLenis()?.stop();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    box.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    return () => {
      getLenis()?.start();
      window.removeEventListener("keydown", onKey);
      prevFocus?.focus?.();
    };
  }, [onClose]);

  return createPortal(
    <motion.div className="fixed inset-0 z-[190] grid place-items-end sm:place-items-center sm:p-6" role="dialog" aria-modal="true" aria-label={title}>
      <motion.button aria-label="Close" className="absolute inset-0 bg-[#11181c]/45 backdrop-blur-sm" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
      <motion.div
        ref={box}
        data-lenis-prevent
        className={`glass-dialog relative max-h-[92dvh] w-full overflow-y-auto rounded-t-[1.75rem] bg-paper p-6 shadow-2xl sm:rounded-[1.75rem] sm:p-8 ${wide ? "sm:max-w-3xl" : "sm:max-w-xl"}`}
        initial={{ y: 60, opacity: 0, scale: 0.96 }}
        animate={{ y: 0, opacity: 1, scale: 1 }}
        exit={{ y: 40, opacity: 0, scale: 0.97 }}
        transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
      >
        {bare ? (
          <button className="icon-btn absolute right-4 top-4 z-10" onClick={onClose} aria-label="Close"><X size={20} /></button>
        ) : (
          <div className="mb-6 flex items-start justify-between gap-4">
            <h2 className="text-3xl">{title}</h2>
            <button className="icon-btn -mr-2 -mt-1" onClick={onClose} aria-label="Close"><X size={20} /></button>
          </div>
        )}
        {children}
      </motion.div>
    </motion.div>,
    document.body,
  );
}
