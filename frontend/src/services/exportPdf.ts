// "Export PDF": a clean, printable copy of the trip, handed to the browser's
// own print dialog, where "Save as PDF" makes the file. No extra libraries,
// and nothing leaves the visitor's computer.
import type { Trip } from "../types";
import { budgetOf, nightsOf } from "./trips";
import { addDays, addMinutes, minutesToLabel, money, prettyDate } from "../lib/format";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function tripHTML(trip: Trip) {
  const b = budgetOf(trip);
  const cur = trip.currency;
  const long = { weekday: "long", day: "numeric", month: "long" } as const;
  const days = trip.days.map((d, i) => {
    const total = d.activities.reduce((s, a) => s + (a.cost || 0), 0);
    const rows = d.activities.map((a) => `
      <tr>
        <td class="t">${esc(a.startTime)}<small>${esc(addMinutes(a.startTime, a.duration))}</small></td>
        <td><b>${esc(a.name)}</b>${a.description ? `<div class="d">${esc(a.description)}</div>` : ""}${a.location ? `<div class="l">${esc(a.location)}</div>` : ""}</td>
        <td class="c">${esc(a.category)}<small>${esc(minutesToLabel(a.duration))}</small></td>
        <td class="m">${a.cost ? esc(money(a.cost, cur)) : "Free"}</td>
      </tr>`).join("");
    return `
    <section class="day">
      <header><span class="n">Day ${i + 1}</span><span class="date">${esc(prettyDate(addDays(trip.startDate, i), long))}</span><span class="tot">${esc(money(total, cur))}</span></header>
      <h2>${esc(d.title)}</h2>
      ${d.notes ? `<p class="note">${esc(d.notes)}</p>` : ""}
      ${rows ? `<table>${rows}</table>` : `<p class="empty">A free day.</p>`}
    </section>`;
  }).join("");
  const stay = trip.stay
    ? `<div class="box"><span>Staying at</span><b>${esc(trip.stay.name)}</b>${trip.stay.area ? `<small>${esc(trip.stay.area)}</small>` : ""}${trip.stay.nightly ? `<small>${esc(money(trip.stay.nightly, cur))} a night × ${nightsOf(trip)}</small>` : ""}</div>`
    : "";

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(trip.name)} itinerary</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { font: 10.5pt/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #10272d; margin: 0; }
  .cover { border-radius: 14px; padding: 22px 24px; color: #fff; background: linear-gradient(120deg, #0b4f5c, #1aa0a8 55%, #f2c48a); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .cover small { opacity: .85; letter-spacing: .12em; text-transform: uppercase; font-size: 8pt; }
  .cover h1 { font: 600 28pt/1.05 Georgia, serif; margin: 6px 0 8px; }
  .cover p { margin: 0; opacity: .92; }
  .boxes { display: flex; gap: 10px; margin: 14px 0 6px; }
  .box { flex: 1; border: 1px solid #d6e6e6; border-radius: 10px; padding: 9px 12px; }
  .box span { display: block; font-size: 8pt; color: #5d7a7f; text-transform: uppercase; letter-spacing: .08em; }
  .box b { display: block; font-size: 13pt; }
  .box small { display: block; color: #5d7a7f; }
  .over { color: #c2410c; }
  .day { break-inside: avoid-page; margin-top: 18px; }
  .day header { display: flex; gap: 10px; align-items: baseline; border-bottom: 2px solid #1aa0a8; padding-bottom: 4px; }
  .day .n { font-weight: 700; color: #0b6f78; }
  .day .date { color: #5d7a7f; }
  .day .tot { margin-left: auto; font-weight: 600; }
  .day h2 { font: 600 15pt Georgia, serif; margin: 6px 0; }
  .note { background: #fff6e8; border-radius: 8px; padding: 6px 10px; margin: 4px 0 8px; font-size: 9.5pt; }
  table { width: 100%; border-collapse: collapse; }
  td { vertical-align: top; padding: 6px 6px; border-bottom: 1px solid #e6efef; }
  td small { display: block; color: #7b9499; font-size: 8pt; }
  .t { width: 52px; font-weight: 600; white-space: nowrap; }
  .c { width: 92px; color: #5d7a7f; font-size: 9pt; }
  .m { width: 80px; text-align: right; white-space: nowrap; font-weight: 600; }
  .d { color: #3d585d; font-size: 9pt; margin-top: 2px; }
  .l { color: #7b9499; font-size: 8.5pt; }
  .empty { color: #7b9499; }
  footer { margin-top: 20px; color: #7b9499; font-size: 8pt; text-align: center; }
</style></head><body>
  <div class="cover">
    <small>${esc(trip.destination)}${trip.country ? `, ${esc(trip.country)}` : ""}</small>
    <h1>${esc(trip.name)}</h1>
    <p>${esc(prettyDate(trip.startDate, { day: "numeric", month: "long", year: "numeric" }))} to ${esc(prettyDate(trip.endDate, { day: "numeric", month: "long", year: "numeric" }))} · ${trip.days.length} days · ${trip.travellers} ${trip.travellers === 1 ? "traveller" : "travellers"}</p>
  </div>
  <div class="boxes">
    <div class="box"><span>Budget</span><b>${esc(money(b.total, cur))}</b></div>
    <div class="box"><span>Planned</span><b>${esc(money(b.spent, cur))}</b></div>
    <div class="box"><span>${b.remaining < 0 ? "Over by" : "Left"}</span><b class="${b.remaining < 0 ? "over" : ""}">${esc(money(Math.abs(b.remaining), cur))}</b></div>
    ${stay}
  </div>
  ${days}
  <footer>Planned with Driftwise · prices are for the whole group and some are estimates</footer>
</body></html>`;
}

/** Open the print dialog for the trip; "Save as PDF" turns it into a file. */
export function exportTripPDF(trip: Trip) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(tripHTML(trip));
  doc.close();
  const go = () => {
    const prev = document.title;
    document.title = `${trip.name} itinerary`; // some browsers name the PDF after the page
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    document.title = prev;
    setTimeout(() => frame.remove(), 1000);
  };
  setTimeout(go, 250);
}
