import { lazy, Suspense } from "react";
import type { SkyControl } from "./Sky";

// three.js only downloads once a sky is actually on the page
const Sky = lazy(() => import("./Sky"));

export type { SkyControl };
export default function LazySky(props: { control: SkyControl; className?: string; resolution?: number }) {
  return (
    <Suspense fallback={<div className={`pointer-events-none ${props.className ?? ""}`} aria-hidden="true" />}>
      <Sky {...props} />
    </Suspense>
  );
}
