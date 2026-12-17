import { Bed, Bus, Camera, Mountain, ShoppingBag, Sun, Utensils, type LucideIcon } from "lucide-react";
import type { ActivityCategory, ExpenseCategory } from "../types";

// One colour and icon per activity type: distinct, but all from the same earthy family
export const CATEGORY_STYLE: Record<ActivityCategory, { color: string; icon: LucideIcon }> = {
  Sightseeing: { color: "#6f97b0", icon: Camera },
  Food: { color: "#c98d4f", icon: Utensils },
  Accommodation: { color: "#8e7fb3", icon: Bed },
  Transport: { color: "#6d87a3", icon: Bus },
  Adventure: { color: "#6f9a6a", icon: Mountain },
  Shopping: { color: "#b08a4f", icon: ShoppingBag },
  Relaxation: { color: "#5f9a92", icon: Sun },
};

export const ACTIVITY_CATEGORIES = Object.keys(CATEGORY_STYLE) as ActivityCategory[];

export const EXPENSE_COLORS: Record<ExpenseCategory, string> = {
  Accommodation: "#8e7fb3",
  Transportation: "#6d87a3",
  Food: "#c98d4f",
  Activities: "#6f97b0",
  Shopping: "#b08a4f",
  Other: "#767a96",
};
