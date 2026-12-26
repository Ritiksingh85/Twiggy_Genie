export function BrandMark({
  size = 34,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      style={{ display: "block", flexShrink: 0, borderRadius: Math.round(size * 0.28) }}
    >
      <defs>
        <linearGradient id="tgLogoGrad" x1="4" y1="2" x2="44" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FB923C" />
          <stop offset="55%" stopColor="#EA580C" />
          <stop offset="100%" stopColor="#C2410C" />
        </linearGradient>
        <linearGradient id="tgShineGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Rounded brand badge */}
      <rect width="48" height="48" rx="13" fill="url(#tgLogoGrad)" />
      <rect width="48" height="24" rx="13" fill="url(#tgShineGrad)" />

      {/* Serving cloche lid knob */}
      <circle cx="24" cy="18.2" r="2.2" fill="#FFFFFF" />

      {/* Graceful genie steam / magic wish swirl rising above the cloche */}
      <path
        d="M24 15.2C24 11.8 27.6 11.5 27.6 8.6C27.6 7 26.4 6 24.8 6"
        stroke="#FEF3C7"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="31.5" cy="9.2" r="1.6" fill="#FEF3C7" />
      <circle cx="17.2" cy="11.6" r="1.2" fill="#FFFFFF" fillOpacity="0.9" />

      {/* Food cloche dome */}
      <path
        d="M11 32C11 24.8 16.8 19.6 24 19.6C31.2 19.6 37 24.8 37 32H11Z"
        fill="#FFFFFF"
      />
      {/* Subtle warm inner highlight curve */}
      <path
        d="M16.2 28.4C17.2 24.8 20.1 22.7 23.6 22.3"
        stroke="#FDBA74"
        strokeWidth="2"
        strokeLinecap="round"
        strokeOpacity="0.65"
      />

      {/* Sleek platter tray base */}
      <rect x="8.5" y="34" width="31" height="3.2" rx="1.6" fill="#FFFFFF" />
      <rect x="13" y="38.2" width="22" height="1.9" rx="0.95" fill="#FFEDD5" fillOpacity="0.9" />
    </svg>
  );
}
