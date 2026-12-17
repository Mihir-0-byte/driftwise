import { photoFor } from "../services/photos";

interface Props {
  id: string;
  alt: string;
  className?: string;
  sizes?: string;
  eager?: boolean;
}

/** A responsive destination photo with a soft sand placeholder. */
export default function Photo({ id, alt, className = "", sizes = "(max-width: 768px) 100vw, 50vw", eager = false }: Props) {
  const p = photoFor(id);
  if (!p) return <div className={`bg-sky-soft ${className}`} role="img" aria-label={alt} />;
  return (
    <img
      src={p.src}
      srcSet={p.srcSet}
      sizes={sizes}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      className={`bg-sky-soft object-cover ${className}`}
    />
  );
}
