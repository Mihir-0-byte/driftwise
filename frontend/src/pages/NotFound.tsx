import Lines from "../components/Lines";
import { TLink } from "../components/Transition";

export default function NotFound() {
  return (
    <section className="flex min-h-screen flex-col items-start justify-center bg-sky px-5 text-cloud md:px-10" data-tone="sky">
      <p className="text-sm text-sky-soft">Error 404</p>
      <Lines as="h1" immediate text={"Off the\nflight path."} className="display mt-4 text-[clamp(5rem,14vw,13rem)]" />
      <TLink to="/" className="btn btn-sun mt-10"><span className="relative">Back home</span></TLink>
    </section>
  );
}
