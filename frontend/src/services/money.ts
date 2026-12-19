// Live exchange rates (from Driftwise's server, which asks ExchangeRate-API
// at most every 6 hours) and each country's own currency. Rates are kept in
// localStorage so the planner still converts when offline; until the first
// load it falls back to rough built-in rates.
import { createStore, useStore } from "../lib/store";
import { readJSON, writeJSON } from "./storage";

export interface Rates {
  /** units of each currency per 1 US dollar */
  rates: Record<string, number>;
  /** when the source last updated them, as text */
  updated: string;
  /** when we fetched them (ms) */
  at: number;
  live: boolean;
}

const FALLBACK: Record<string, number> = { USD: 1, EUR: 0.92, GBP: 0.79, INR: 84, JPY: 150, AUD: 1.52, CAD: 1.37 };
const FRESH_FOR = 6 * 3600 * 1000;

const store = createStore<Rates>(
  readJSON("rates", { rates: FALLBACK, updated: "", at: 0, live: false }),
  (v) => writeJSON("rates", v)
);
export const useRates = () => useStore(store);

let home = "USD";
/** The signed-in person's own currency, used for new trips */
export const homeCurrency = () => (knows(home) ? home : "USD");
export const setHomeCurrency = (currency: string | null | undefined) => { home = currency || "USD"; };

let loading: Promise<Rates> | null = null;
/** Fetch today's rates if ours are older than 6 hours. Never throws. */
export function loadRates(): Promise<Rates> {
  const cur = store.get();
  if (cur.live && Date.now() - cur.at < FRESH_FOR) return Promise.resolve(cur);
  if (loading) return loading;
  loading = fetch("/api/rates")
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((d: { rates: Record<string, number>; updated: string }) => {
      const next = { rates: { ...d.rates, USD: 1 }, updated: d.updated, at: Date.now(), live: true };
      store.set(next);
      return next;
    })
    .catch(() => store.get())
    .finally(() => { loading = null; });
  return loading;
}

/** Units of `currency` per US dollar (1 when unknown). */
export const rateOf = (currency: string) => store.get().rates[currency] ?? FALLBACK[currency] ?? 1;
export const knows = (currency: string) => currency in store.get().rates || currency in FALLBACK;

/** How many decimals a currency is normally written with (yen: 0, dollar: 2). */
export function decimalsOf(currency: string) {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** Round to what makes sense for the currency: whole units for rupees, yen, dong... */
export function roundFor(amount: number, currency: string) {
  const big = rateOf(currency) >= 20 || decimalsOf(currency) === 0;
  return big ? Math.round(amount) : Math.round(amount * 100) / 100;
}

export function convert(amount: number, from: string, to: string) {
  if (from === to) return amount;
  return (amount / rateOf(from)) * rateOf(to);
}

let names: Intl.DisplayNames | null = null;
export function currencyName(code: string) {
  try {
    names ??= new Intl.DisplayNames(["en"], { type: "currency" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The currencies to offer: the common ones first, then every other one with a rate. */
const COMMON = ["USD", "EUR", "GBP", "INR", "JPY", "AUD", "CAD", "CHF", "CNY", "SGD", "AED", "THB", "NZD", "ZAR", "MXN", "BRL"];
export function currencyList(rates: Record<string, number>) {
  const rest = Object.keys(rates).filter((c) => !COMMON.includes(c) && c.length === 3).sort();
  return [...COMMON, ...rest];
}

// Each country's everyday currency (ISO 3166 code -> ISO 4217 code)
const BY_COUNTRY: Record<string, string> = Object.fromEntries(
  (
    "DZ DZD AO AOA BJ XOF BW BWP BF XOF BI BIF CV CVE CM XAF CF XAF TD XAF KM KMF CG XAF CD CDF CI XOF DJ DJF EG EGP " +
    "GQ XAF ER ERN SZ SZL ET ETB GA XAF GM GMD GH GHS GN GNF GW XOF KE KES LS LSL LR LRD LY LYD MG MGA MW MWK ML XOF " +
    "MR MRU MU MUR MA MAD MZ MZN NA NAD NE XOF NG NGN RW RWF ST STN SN XOF SC SCR SL SLE SO SOS ZA ZAR SS SSP SD SDG " +
    "TZ TZS TG XOF TN TND UG UGX ZM ZMW ZW USD " +
    "AF AFN AM AMD AZ AZN BH BHD BD BDT BT BTN BN BND KH KHR CN CNY GE GEL IN INR ID IDR IR IRR IQ IQD IL ILS JP JPY " +
    "JO JOD KZ KZT KW KWD KG KGS LA LAK LB LBP MY MYR MV MVR MN MNT MM MMK NP NPR KP KPW OM OMR PK PKR PS ILS PH PHP " +
    "QA QAR SA SAR SG SGD KR KRW LK LKR SY SYP TJ TJS TH THB TL USD TR TRY TM TMT AE AED UZ UZS VN VND YE YER " +
    "HK HKD MO MOP TW TWD " +
    "AL ALL AD EUR AT EUR BY BYN BE EUR BA BAM BG EUR HR EUR CY EUR CZ CZK DK DKK EE EUR FI EUR FR EUR DE EUR GR EUR " +
    "HU HUF IS ISK IE EUR IT EUR LV EUR LI CHF LT EUR LU EUR MT EUR MD MDL MC EUR ME EUR NL EUR MK MKD NO NOK PL PLN " +
    "PT EUR RO RON RU RUB SM EUR RS RSD SK EUR SI EUR ES EUR SE SEK CH CHF UA UAH GB GBP VA EUR " +
    "AG XCD BS BSD BB BBD BZ BZD CA CAD CR CRC CU CUP DM XCD DO DOP SV USD GD XCD GT GTQ HT HTG HN HNL JM JMD MX MXN " +
    "NI NIO PA USD KN XCD LC XCD VC XCD TT TTD US USD " +
    "AR ARS BO BOB BR BRL CL CLP CO COP EC USD GY GYD PY PYG PE PEN SR SRD UY UYU VE VES " +
    "AU AUD FJ FJD KI AUD MH USD FM USD NR AUD NZ NZD PW USD PG PGK WS WST SB SBD TO TOP TV AUD VU VUV"
  )
    .trim()
    .split(/\s+/)
    .reduce<[string, string][]>((acc, w, i, all) => (i % 2 ? acc : [...acc, [w, all[i + 1]]]), [])
);

export const currencyOfCountry = (code?: string) => (code ? BY_COUNTRY[code.toUpperCase()] : undefined);

/** "1 USD = 92.27 INR", written from the stronger currency so the number is readable. */
export function rateText(a: string, b: string) {
  const ab = convert(1, a, b);
  const [from, to, r] = ab >= 1 ? [a, b, ab] : [b, a, 1 / ab];
  const digits = r >= 100 ? 2 : r >= 10 ? 3 : 4;
  return `1 ${from} = ${Number(r.toPrecision(digits + 1)).toLocaleString(undefined, { maximumFractionDigits: 4 })} ${to}`;
}
