import { motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Coins, RefreshCw } from "lucide-react";
import type { Trip } from "../types";
import { money } from "../lib/format";
import { convertTrip } from "../services/trips";
import { convert, currencyList, currencyName, currencyOfCountry, loadRates, rateText, roundFor, useRates } from "../services/money";
import { COUNTRIES } from "../data/countries";

/**
 * Today's exchange rates for the trip: the trip's currency against the
 * destination's own money and a few common ones, a converter, and a button
 * to move the whole trip into another currency.
 */
export default function MoneyPanel({ trip }: { trip: Trip }) {
  const rates = useRates();
  useEffect(() => { loadRates(); }, []);
  const local = useMemo(() => currencyOfCountry(COUNTRIES.find((c) => c.name.toLowerCase() === trip.country.toLowerCase())?.code), [trip.country]);
  const [amount, setAmount] = useState(1000);
  const [from, setFrom] = useState(trip.currency);
  const [to, setTo] = useState(local && local !== trip.currency ? local : trip.currency === "USD" ? "EUR" : "USD");
  useEffect(() => { setFrom(trip.currency); }, [trip.currency]);
  const list = useMemo(() => currencyList(rates.rates), [rates]);
  const result = convert(amount || 0, from, to);
  const others = [...new Set([local, "USD", "EUR", "GBP", "INR"].filter((c): c is string => !!c && c !== trip.currency))].slice(0, 4);
  const updated = rates.updated ? new Date(rates.updated) : null;

  return (
    <section className="panel p-6 md:p-8" aria-labelledby="money-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="money-title" className="flex items-center gap-2 text-3xl"><Coins size={24} className="text-sun" aria-hidden="true" />Money</h2>
          <p className="mt-1 text-sm text-mute">
            {rates.live
              ? <>Today's rates{updated && !Number.isNaN(updated.getTime()) ? `, updated ${updated.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}. Banks and card fees add a little on top.</>
              : "Rough rates until today's load. Check your connection."}
          </p>
        </div>
        <button className="icon-btn" onClick={() => loadRates()} aria-label="Refresh rates"><RefreshCw size={16} /></button>
      </div>

      {/* the trip's money against the others that matter */}
      <ul className="mt-6 grid gap-2 sm:grid-cols-2">
        {others.map((c, i) => (
          <motion.li
            key={c}
            initial={{ opacity: 0, y: 14, rotateX: -30 }}
            animate={{ opacity: 1, y: 0, rotateX: 0 }}
            transition={{ duration: 0.7, delay: i * 0.08, ease: [0.16, 1, 0.3, 1] }}
            className="rounded-2xl border border-line px-4 py-3"
          >
            <p className="text-xs text-mute">{c === local ? `Local money: ${currencyName(c)}` : currencyName(c)}</p>
            <p className="mt-0.5 font-medium tabular-nums">{rateText(trip.currency, c)}</p>
            <p className="text-xs text-mute tabular-nums">Budget ≈ {money(roundFor(convert(trip.budget, trip.currency, c), c), c)}</p>
          </motion.li>
        ))}
      </ul>

      {/* converter */}
      <div className="mt-6 grid grid-cols-[1fr_auto_1fr] items-end gap-2">
        <label className="min-w-0">
          <span className="label">Amount</span>
          <div className="flex gap-1.5">
            <input type="number" min={0} step="any" className="field min-w-0" value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
            <select className="field w-24 shrink-0" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From currency">
              {list.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </label>
        <button className="icon-btn mb-1" onClick={() => { setFrom(to); setTo(from); }} aria-label="Swap currencies"><ArrowLeftRight size={16} /></button>
        <label className="min-w-0">
          <span className="label">Is about</span>
          <div className="flex gap-1.5">
            <output className="field min-w-0 truncate tabular-nums">{money(roundFor(result, to), to)}</output>
            <select className="field w-24 shrink-0" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To currency">
              {list.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </label>
      </div>

      {to !== trip.currency && (
        <button className="mt-4 text-sm font-medium text-sky underline-offset-4 hover:underline" onClick={() => convertTrip(trip.id, to)}>
          Use {currencyName(to)} for this whole trip (converts the budget and every cost)
        </button>
      )}
      <p className="mt-4 text-[11px] text-mute">Rates: <a className="underline" href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">ExchangeRate-API</a></p>
    </section>
  );
}
