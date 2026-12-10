import { useId } from "react";

export function TiscordLogo({
  size = 28,
  badge = false,
  className,
}: {
  size?: number;
  /** When true, renders the full squircle gradient app badge; when false, renders the crisp monochrome glyph. */
  badge?: boolean;
  className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  if (badge) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 512 512"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`tg-bg-${uid}`} x1="48" y1="24" x2="464" y2="488" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6366F1" />
            <stop offset="52%" stopColor="#5865F2" />
            <stop offset="100%" stopColor="#7C3AED" />
          </linearGradient>
          <radialGradient id={`tg-gl-${uid}`} cx="28%" cy="18%" r="65%">
            <stop offset="0%" stopColor="#A5B4FC" stopOpacity="0.42" />
            <stop offset="100%" stopColor="#6366F1" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect x="20" y="20" width="472" height="472" rx="116" fill={`url(#tg-bg-${uid})`} />
        <rect x="20" y="20" width="472" height="472" rx="116" fill={`url(#tg-gl-${uid})`} />
        <rect x="24" y="24" width="464" height="464" rx="112" stroke="#FFFFFF" strokeOpacity="0.18" strokeWidth="4" />
        <path
          d="M 122 280 V 256 C 122 182 182 122 256 122 C 330 122 390 182 390 256 V 280"
          stroke="#FFFFFF"
          strokeWidth="34"
          strokeLinecap="round"
        />
        <rect x="94" y="248" width="58" height="114" rx="29" fill="#FFFFFF" />
        <rect x="360" y="248" width="58" height="114" rx="29" fill="#FFFFFF" />
        <rect x="184" y="220" width="144" height="40" rx="20" fill="#FFFFFF" />
        <rect x="234" y="228" width="44" height="154" rx="22" fill="#FFFFFF" />
        <circle cx="390" cy="368" r="24" fill="#23A55A" stroke="#5865F2" strokeWidth="10" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M 102 276 V 248 C 102 162 171 94 256 94 C 341 94 410 162 410 248 V 276"
        stroke="currentColor"
        strokeWidth="40"
        strokeLinecap="round"
      />
      <rect x="68" y="240" width="66" height="130" rx="33" fill="currentColor" />
      <rect x="378" y="240" width="66" height="130" rx="33" fill="currentColor" />
      <rect x="174" y="206" width="164" height="44" rx="22" fill="currentColor" />
      <rect x="231" y="216" width="50" height="176" rx="25" fill="currentColor" />
    </svg>
  );
}
