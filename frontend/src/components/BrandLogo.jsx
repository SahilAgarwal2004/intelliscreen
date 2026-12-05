/**
 * Reusable IntelliScreen brand mark and wordmark components.
 * Geometric scanning-frame corners + abstract vision lens & focal node.
 */

export const BrandMark = ({ size = 34, variant = "tile" }) => {
  const isTile = variant === "tile";
  const strokeColor = isTile ? "#FFFFFF" : "#6D28D9";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ display: "block", flexShrink: 0 }}
    >
      {isTile && <rect width="32" height="32" rx="8" fill="#6D28D9" />}

      {/* Subtle scanning-frame viewfinder corners */}
      <path
        d="M6.5 11.25V8.5C6.5 7.39543 7.39543 6.5 8.5 6.5H11.25"
        stroke={strokeColor}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M20.75 6.5H23.5C24.6046 6.5 25.5 7.39543 25.5 8.5V11.25"
        stroke={strokeColor}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M25.5 20.75V23.5C25.5 24.6046 24.6046 25.5 23.5 25.5H20.75"
        stroke={strokeColor}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11.25 25.5H8.5C7.39543 25.5 6.5 24.6046 6.5 23.5V20.75"
        stroke={strokeColor}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Abstract vision aperture & focal intelligence core */}
      <path
        d="M9.5 16C11.4 12.7 13.55 11.25 16 11.25C18.45 11.25 20.6 12.7 22.5 16C20.6 19.3 18.45 20.75 16 20.75C13.55 20.75 11.4 19.3 9.5 16Z"
        stroke={strokeColor}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="16" r="2.4" fill={strokeColor} />
    </svg>
  );
};

export const BrandLogo = ({ size = "md", showWordmark = true, variant = "tile" }) => {
  const markSize = size === "sm" ? 26 : size === "lg" ? 44 : 34;
  const fontSize = size === "sm" ? "0.975rem" : size === "lg" ? "1.35rem" : "1.125rem";

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: size === "sm" ? "8px" : "10px",
      }}
    >
      <BrandMark size={markSize} variant={variant} />
      {showWordmark && (
        <span
          style={{
            fontFamily: "var(--font-sans)",
            fontWeight: 800,
            fontSize,
            letterSpacing: "-0.025em",
            lineHeight: 1.1,
            color: "#0F172A",
          }}
        >
          Intelli<span style={{ color: "#6D28D9" }}>Screen</span>
        </span>
      )}
    </span>
  );
};
