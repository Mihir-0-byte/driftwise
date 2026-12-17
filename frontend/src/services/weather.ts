// SAMPLE weather. There is no weather service: this makes plausible numbers
// from the destination's latitude and the month, and the UI labels it as sample data.

export interface SampleWeather {
  date: string;
  high: number;
  low: number;
  condition: "Sunny" | "Partly cloudy" | "Cloudy" | "Showers";
}

function seeded(n: number) {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

export function sampleWeather(lat: number, startISO: string, days: number): SampleWeather[] {
  const out: SampleWeather[] = [];
  for (let i = 0; i < Math.min(days, 7); i++) {
    const d = new Date(startISO + "T00:00:00");
    d.setDate(d.getDate() + i);
    const month = d.getMonth();
    // Warmest in July up north, in January down south
    const seasonal = Math.cos(((month - (lat >= 0 ? 6 : 0)) / 12) * Math.PI * 2);
    const base = 29 - Math.abs(lat) * 0.38 + seasonal * Math.min(14, Math.abs(lat) * 0.3);
    const r = seeded(lat * 100 + d.getTime() / 86_400_000);
    const high = Math.round(base + (r - 0.5) * 5);
    const conditions: SampleWeather["condition"][] = ["Sunny", "Partly cloudy", "Cloudy", "Showers"];
    out.push({ date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`, high, low: Math.round(high - 6 - r * 4), condition: conditions[Math.floor(r * 3.999)] });
  }
  return out;
}
