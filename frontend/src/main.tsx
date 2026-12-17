import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import App from "./App";
import "./styles/index.css";
import { MotionConfig } from "motion/react";
import { isLowPower, prefersReducedMotion } from "./lib/env";

const reduced = prefersReducedMotion();
if (!reduced) document.documentElement.classList.add("motion-full");
if (isLowPower()) document.documentElement.classList.add("low-power");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MotionConfig reducedMotion={reduced ? "always" : "never"}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </MotionConfig>
  </StrictMode>
);

// Add ?fps to the address to show a frame-rate counter (for checking smoothness)
if (new URLSearchParams(location.search).has("fps")) {
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:9999;padding:6px 10px;border-radius:8px;background:#1b1c19;color:#f3efe6;font:600 13px system-ui;pointer-events:none";
  document.body.appendChild(box);
  let frames = 0, worst = 0, last = performance.now(), mark = last;
  const tick = (t: number) => {
    frames++;
    worst = Math.max(worst, t - last);
    last = t;
    if (t - mark >= 1000) {
      box.textContent = `${Math.round((frames * 1000) / (t - mark))} fps (slowest frame ${Math.round(worst)} ms)`;
      frames = 0; worst = 0; mark = t;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
