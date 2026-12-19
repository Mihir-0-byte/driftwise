import { lazy, Suspense, useEffect } from "react";
import { Route, Routes, useLocation } from "react-router";
import Nav from "./components/Nav";
import Footer from "./components/Footer";
import SmoothScroll from "./components/SmoothScroll";
import { TransitionLayer } from "./components/Transition";
import Home from "./pages/Home";
import { warmExplore } from "./explore/globe/textures";
import SignInPrompt from "./components/SignInPrompt";
import Notices from "./components/Notices";
import { checkSession } from "./services/account";

const Explore = lazy(() => import("./pages/Explore"));
const Planner = lazy(() => import("./pages/Planner"));
const NotFound = lazy(() => import("./pages/NotFound"));
const Login = lazy(() => import("./pages/Login"));

export default function App() {
  const { pathname } = useLocation();
  // who's signed in (from the cookie), and their saved trips
  useEffect(() => { void checkSession(); }, []);
  // once the page has settled, quietly get Explore's globe ready so it opens at once
  useEffect(() => {
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const t = setTimeout(() => (ric ? ric(warmExplore, { timeout: 2000 }) : warmExplore()), 900);
    // any link to Explore starts it at once when the pointer comes near
    const near = (e: PointerEvent) => { if ((e.target as Element | null)?.closest?.('a[href="/explore"], a[href^="/explore?"]')) warmExplore(); };
    addEventListener("pointerover", near, { passive: true });
    return () => { clearTimeout(t); removeEventListener("pointerover", near); };
  }, []);
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[400] focus:rounded-full focus:bg-cloud focus:px-4 focus:py-2">Skip to content</a>
      <SmoothScroll />
      <Nav />
      <main id="main">
        <Suspense fallback={<div className="min-h-screen bg-paper" />}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/explore" element={<Explore />} />
            <Route path="/plan" element={<Planner />} />
            <Route path="/login" element={<Login />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>
      {pathname !== "/plan" && pathname !== "/login" && <Footer />}
      <SignInPrompt />
      <Notices />
      <TransitionLayer />
    </>
  );
}
