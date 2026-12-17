import { motion, useInView } from "motion/react";
import { useRef, type ElementType } from "react";

/**
 * Headline lines that rise out of masks, one after another.
 * Use "\n" for line breaks. Screen readers get the plain text.
 */
export default function Lines({ text, as: Tag = "h2", className = "", delay = 0, stagger = 0.09, immediate = false }: { text: string; as?: ElementType; className?: string; delay?: number; stagger?: number; immediate?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const seen = useInView(ref, { once: true, margin: "0px 0px -12% 0px" });
  const show = immediate || seen;
  return (
    <Tag ref={ref} className={className} aria-label={text.replace(/\n/g, " ")}>
      {text.split("\n").map((line, i) => (
        <span key={i} className="line-mask" aria-hidden="true">
          <motion.span
            className="block"
            initial={{ y: "108%", skewY: 6 }}
            animate={show ? { y: "0%", skewY: 0 } : undefined}
            transition={{ duration: 1.05, ease: [0.16, 1, 0.3, 1], delay: delay + i * stagger }}
          >
            {line}
          </motion.span>
        </span>
      ))}
    </Tag>
  );
}
