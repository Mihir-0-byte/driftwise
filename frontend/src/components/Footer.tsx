import { Link } from "react-router";
import Logo from "./Logo";

export default function Footer() {
  return (
    <footer className="relative bg-charcoal text-ivory/80">
      <div className="mx-auto grid max-w-[1400px] gap-12 px-6 pb-10 pt-20 md:grid-cols-[1.4fr_1fr_1fr_1fr] md:px-10">
        <div className="max-w-sm">
          <Logo light />
          <p className="mt-5 text-sm leading-relaxed text-ivory/60">
            A free travel planner for anywhere on Earth. Real places from Wikivoyage, Wikipedia and OpenStreetMap; your trips stay in your browser.
          </p>
        </div>
        <FooterCol title="Plan" links={[["/plan", "Trip planner"], ["/explore", "Explore destinations"], ["/#how", "How it works"]]} />
        <FooterCol title="Driftwise" links={[["/#about", "About"], ["/reviews", "Reviews", true], ["/privacy", "Privacy", true]]} />
        <FooterCol title="Elsewhere" links={[["https://github.com/Mihir-0-byte/driftwise", "Source on GitHub", true]]} />
      </div>
      <div className="mx-auto flex max-w-[1400px] flex-wrap justify-between gap-3 border-t border-white/10 px-6 py-6 text-xs text-ivory/45 md:px-10">
        <span>© {new Date().getFullYear()} Driftwise. Visits are counted anonymously.</span>
        <span>Destination photos via Wikipedia and Wikimedia Commons. Map data © OpenStreetMap contributors.</span>
      </div>
    </footer>
  );
}

function FooterCol({ title, links }: { title: string; links: [string, string, boolean?][] }) {
  return (
    <div>
      <h3 className="mb-4 font-sans text-sm font-medium tracking-normal text-ivory">{title}</h3>
      <ul className="space-y-2.5 text-sm">
        {links.map(([to, label, external]) => (
          <li key={to}>
            {external ? (
              <a href={to} className="transition-colors hover:text-sand" {...(to.startsWith("http") ? { target: "_blank", rel: "noopener" } : {})}>
                {label}
              </a>
            ) : (
              <Link to={to} className="transition-colors hover:text-sand">
                {label}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
