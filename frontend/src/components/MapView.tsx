import { useEffect, useRef } from "react";
import L from "leaflet";

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  label: string;
  /** Short text inside the pin, e.g. the activity number */
  badge?: string;
  color?: string;
  detail?: string;
}

interface Props {
  center: { lat: number; lng: number };
  markers: MapMarker[];
  activeId?: string | null;
  onSelect?: (id: string) => void;
  /** Click on empty map: used to place an activity that has no location yet */
  onMapClick?: (lat: number, lng: number) => void;
  /** Change this to re-fit the view to the markers */
  fitKey?: string;
  className?: string;
  zoom?: number;
}

/** Leaflet + OpenStreetMap, restyled to the paper palette. No API key needed. */
export default function MapView({ center, markers, activeId, onSelect, onMapClick, fitKey, className = "", zoom = 12 }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const home = useRef<L.Marker | null>(null);
  const pins = useRef(new Map<string, L.Marker>());
  const clickRef = useRef(onMapClick);
  const selectRef = useRef(onSelect);
  clickRef.current = onMapClick;
  selectRef.current = onSelect;

  // Create the map once
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true, scrollWheelZoom: false, attributionControl: true }).setView([center.lat, center.lng], zoom);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      className: "map-tiles",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(m);
    m.on("click", (e: L.LeafletMouseEvent) => clickRef.current?.(e.latlng.lat, e.latlng.lng));
    // Wheel zoom only after the map is clicked, so page scrolling isn't hijacked
    m.on("focus", () => m.scrollWheelZoom.enable());
    m.on("blur", () => m.scrollWheelZoom.disable());
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Destination marker
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    home.current?.remove();
    home.current = L.marker([center.lat, center.lng], {
      icon: L.divIcon({ className: "", html: '<div class="pin-home"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
      keyboard: false,
      interactive: false,
    }).addTo(m);
  }, [center.lat, center.lng]);

  // Activity markers
  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    g.clearLayers();
    pins.current.clear();
    markers.forEach((mk, i) => {
      const icon = L.divIcon({
        className: "pin-wrap",
        html: `<div class="pin-drop" style="animation-delay:${i * 60}ms"><div class="pin" style="--pin:${mk.color ?? "#1f3a2e"}"><span>${mk.badge ?? ""}</span></div></div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 34],
        popupAnchor: [0, -30],
      });
      const marker = L.marker([mk.lat, mk.lng], { icon, title: mk.label, riseOnHover: true })
        .bindPopup(`<strong>${escapeHtml(mk.label)}</strong>${mk.detail ? `<br>${escapeHtml(mk.detail)}` : ""}`)
        .on("click", () => selectRef.current?.(mk.id));
      marker.addTo(g);
      pins.current.set(mk.id, marker);
    });
  }, [markers]);

  // Fit to everything when asked
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const pts = markers.map((p) => L.latLng(p.lat, p.lng));
    if (pts.length >= 2) m.flyToBounds(L.latLngBounds(pts).pad(0.25), { duration: 1.1, maxZoom: 14 });
    else if (pts.length === 1) m.flyTo(pts[0], 14, { duration: 1.1 });
    else m.flyTo([center.lat, center.lng], zoom, { duration: 1.1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  // Highlight the selected activity
  useEffect(() => {
    pins.current.forEach((marker, id) => {
      const node = marker.getElement();
      node?.classList.toggle("is-active", id === activeId);
      if (id === activeId) {
        marker.openPopup();
        map.current?.panTo(marker.getLatLng(), { animate: true, duration: 0.6 });
      }
    });
  }, [activeId, markers]);

  return <div ref={el} className={`z-0 overflow-hidden ${className}`} role="region" aria-label="Map" />;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
