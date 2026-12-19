// Shared shapes for the whole app. Services and pages only exchange these,
// so a real backend can later replace localStorage without touching the UI.

export type Region = "Asia" | "Europe" | "Africa" | "North America" | "South America" | "Oceania";
export type Season = "Spring" | "Summer" | "Autumn" | "Winter";
export type TravelType = "Solo" | "Couples" | "Families" | "Friends";
export type BudgetTier = "Budget" | "Mid-range" | "Luxury";
export type DestinationCategory =
  | "Beaches" | "Mountains" | "Adventure" | "Nature" | "Cities"
  | "Culture" | "Wildlife" | "Romantic escapes" | "Budget travel" | "Hidden gems";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Attraction extends LatLng {
  name: string;
  category: ActivityCategory;
  /** Typical cost per person, in US dollars */
  cost: number;
  /** Typical visit length, in minutes */
  duration: number;
  description: string;
}

export interface Destination extends LatLng {
  id: string;
  name: string;
  country: string;
  region: Region;
  tagline: string;
  description: string;
  overview: string;
  categories: DestinationCategory[];
  travelTypes: TravelType[];
  seasons: Season[];
  bestTime: string;
  /** Estimated mid-range spend per person per day, US dollars */
  dailyBudget: number;
  budgetTier: BudgetTier;
  duration: string;
  highlights: string[];
  attractions: Attraction[];
}

export interface Photo {
  src: string;
  width: number;
  height: number;
  credit: string;
  page: string;
}

export type ActivityCategory =
  | "Sightseeing" | "Food" | "Accommodation" | "Transport" | "Adventure" | "Shopping" | "Relaxation";

export interface Activity {
  id: string;
  name: string;
  description: string;
  location: string;
  /** "HH:MM", 24-hour */
  startTime: string;
  /** minutes */
  duration: number;
  /** For the whole group, in the trip's currency */
  cost: number;
  category: ActivityCategory;
  notes: string;
  /** Only set when the place is really known; never guessed */
  coords?: LatLng;
}

export interface TripDay {
  id: string;
  title: string;
  notes: string;
  activities: Activity[];
}

export type ExpenseCategory = "Accommodation" | "Transportation" | "Food" | "Activities" | "Shopping" | "Other";

export interface Expense {
  id: string;
  label: string;
  category: ExpenseCategory;
  amount: number;
}

export interface Trip {
  id: string;
  name: string;
  destination: string;
  country: string;
  /** Set when the trip started from a sample destination */
  destinationId?: string;
  center?: LatLng;
  startDate: string; // YYYY-MM-DD
  endDate: string;
  travellers: number;
  budget: number;
  currency: string;
  preferences: string[];
  days: TripDay[];
  /** Costs outside the itinerary, like flights and hotels */
  expenses: Expense[];
  /** Where the group sleeps; nightly cost is for the whole group */
  stay?: Stay;
  createdAt: string;
  updatedAt: string;
  /** Which save this copy came from (set when it's sent to the account) */
  saveId?: string;
  /** Set on a second copy made so that nothing is lost: the id of the trip it was split from */
  copyOf?: string;
  /** Why: it changed on another device too, or it was deleted there */
  copyWhy?: "conflict" | "deleted";
  /** How this copy relates to the account (services/sync.ts). Only kept in this browser. */
  sync?: TripSync;
}

export interface TripSync {
  /** Whose account it belongs to */
  owner: string;
  /** The account's version it came from; 0 = never confirmed there; null = an account without versions */
  v: number | null;
  /** The id of the save that made that version ("" if it had none) */
  base?: string;
  /** `updatedAt` of the copy the account has */
  at: string | null;
  /** Saves sent without an answer yet */
  sent: { id: string; at: string }[];
}

export interface BudgetBreakdown {
  total: number;
  spent: number;
  remaining: number;
  byCategory: Record<ExpenseCategory, number>;
}

export interface Stay {
  name: string;
  area: string;
  checkIn: string;
  nightly: number;
  notes: string;
}
