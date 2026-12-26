// The marks of the rows under "More", drawn alike: 16 px, one line weight.
import type { ReactNode } from "react";

const mark = (children: ReactNode) =>
  function MenuIcon() {
    return (
      <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
    );
  };

export const IconLock = mark(
  <>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.4" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </>,
);

/** Out of here, to another page. */
export const IconLeave = mark(<path d="M6.5 3.5H3.8a.8.8 0 0 0-.8.8v7.9a.8.8 0 0 0 .8.8h7.9a.8.8 0 0 0 .8-.8V9.5M9.5 2.8h3.7v3.7M13 3 7.5 8.5" />);

/** A lamp on its cord. */
export const IconHang = mark(<path d="M3 2.5h10M8 2.5V7M4.5 11.5a3.5 3.5 0 0 1 7 0zM7 13.6h2" />);

/** Zones that stood apart, on one lamp. */
export const IconTogether = mark(<path d="M2 8h3.4M3.8 6.2 5.6 8 3.8 9.8M14 8h-3.4M12.2 6.2 10.4 8l1.8 1.8M8 3v10" />);

/** The tape round a piece. */
export const IconAround = mark(
  <>
    <rect x="5.2" y="5.2" width="5.6" height="5.6" rx="0.6" />
    <path d="M2.5 13.5v-11h11v11" strokeDasharray="1.6 2" />
  </>,
);

export const IconToWall = mark(<path d="M13.5 2.5v11M2.5 8h7.8M7.5 5.2 10.3 8l-2.8 2.8" />);

export const IconFit = mark(<path d="M2.5 4v8M13.5 4v8M4.8 8h6.4M6.6 6.2 4.8 8l1.8 1.8M9.4 6.2 11.2 8l-1.8 1.8" />);

export const IconWind = mark(<path d="M8 1.8v1.4M8 12.8v1.4M4 5.6c0-1.4 8-1.4 8 0S4 7 4 8.2s8 1.2 8 0M12 8.2c0 1.4-8 1.2-8 2.6s8 1.4 8 0" />);

export const IconUnwind = mark(<path d="M4 2.5v11M7 8h6.5M10.8 5.3 13.5 8l-2.7 2.7" />);

export const IconAddCorner = mark(<path d="M2.8 13.2V5.8a2 2 0 0 1 2-2h4M11 9v4.6M8.7 11.3h4.6" />);

export const IconRemoveCorner = mark(<path d="M2.8 13.2V5.8a2 2 0 0 1 2-2h4M8.7 11.3h4.6" />);

export const IconStraighten = mark(
  <>
    <path d="M4.2 8h7.6" />
    <circle cx="2.9" cy="8" r="1.3" />
    <circle cx="13.1" cy="8" r="1.3" />
  </>,
);

export const IconBehind = mark(
  <>
    <rect x="2.2" y="4" width="11.6" height="7.4" rx="1" />
    <path d="M5 13.6h6M4.8 6.4h6.4" />
  </>,
);

export const IconNotBehind = mark(
  <>
    <rect x="2.2" y="2.6" width="11.6" height="7" rx="1" />
    <path d="M3 13h1.6M7.2 13h1.6M11.4 13H13" />
  </>,
);

export const IconSetup = mark(
  <>
    <rect x="3.6" y="4.6" width="8.8" height="6.8" rx="0.8" />
    <path d="M2 2.5h.01M6 2.2h.01M10 2.2h.01M14 2.5h.01M14.2 6.2h.01M14.2 9.8h.01M14 13.5h.01M10 13.8h.01M6 13.8h.01M2 13.5h.01M1.8 9.8h.01M1.8 6.2h.01" />
  </>,
);

export const IconProportions = mark(<path d="M2.5 6V3.3a.8.8 0 0 1 .8-.8H6M10 13.5h2.7a.8.8 0 0 0 .8-.8V10M12.8 3.2 3.2 12.8" />);

export const IconReset = mark(<path d="M3 3v3.2h3.2M3.3 6.2A5.2 5.2 0 1 1 2.9 9" />);
