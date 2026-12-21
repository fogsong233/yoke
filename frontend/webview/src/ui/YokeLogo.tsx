import "./YokeLogo.css";

type YokeLogoProps = {
  variant?: "auto" | "dark" | "light";
  framed?: boolean;
  className?: string;
  label?: string;
};

/** Variant describes the surrounding surface. Framed icons supply their own. */
export function YokeLogo({ variant = "auto", framed = false, className, label }: YokeLogoProps) {
  return (
    <span
      className={className}
      data-yoke-logo={framed ? "icon" : variant}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
