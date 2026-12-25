import type { ReactNode } from 'react'

/**
 * Hand-drawn 16px stroke icons. No icon package — each is a minimal
 * inline SVG using `currentColor`, so nav state (active/inactive)
 * colors them for free.
 */
function I({ children }: { children: ReactNode }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const icons: Record<string, ReactNode> = {
  // A price tag: the landed-price screen.
  pricing: (
    <I>
      <path d="M8.5 1.5H14v5.5L7 14 1.5 8.5 8.5 1.5Z" />
      <circle cx="11" cy="5" r="1" />
    </I>
  ),
  dashboard: (
    <I>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </I>
  ),
  items: (
    <I>
      <path d="M8.6 2H14v5.4l-6.3 6.3a1 1 0 0 1-1.4 0L2.3 9.7a1 1 0 0 1 0-1.4L8.6 2Z" />
      <circle cx="11" cy="5" r="0.9" />
    </I>
  ),
  channels: (
    <I>
      <circle cx="8" cy="3.2" r="1.7" />
      <circle cx="3.5" cy="12" r="1.7" />
      <circle cx="12.5" cy="12" r="1.7" />
      <path d="M7.1 4.6 4.3 10.5M8.9 4.6l2.8 5.9M5.2 12h5.6" />
    </I>
  ),
  orders: (
    <I>
      <path d="M8 2v5.5" />
      <path d="M5.7 5.4 8 7.7l2.3-2.3" />
      <path d="M2 13.5V10h3.4l1 1.5h3.2l1-1.5H14v3.5H2Z" />
    </I>
  ),
  purchase: (
    <I>
      <path d="M2.8 6h10.4l-1.1 7.3H3.9L2.8 6Z" />
      <path d="M5.8 6 8 2.4 10.2 6" />
    </I>
  ),
  stock: (
    <I>
      <path d="M8 2 14 4.8 8 7.6 2 4.8 8 2Z" />
      <path d="m2 8 6 2.8L14 8" />
      <path d="m2 11.2 6 2.8 6-2.8" />
    </I>
  ),
  grading: (
    <I>
      <path d="M2 4.5h6.6M13 4.5h1" />
      <circle cx="10.8" cy="4.5" r="1.7" />
      <path d="M2 11.5h1M7.4 11.5H14" />
      <circle cx="5.2" cy="11.5" r="1.7" />
    </I>
  ),
  packing: (
    <I>
      <path d="M2 5.3 8 2.8l6 2.5v5.4L8 13.2l-6-2.5V5.3Z" />
      <path d="M2 5.3 8 7.8l6-2.5" />
      <path d="M8 7.8v5.4" />
    </I>
  ),
  segregation: (
    <I>
      <path d="M2 2.5h12L9.6 7.9v5.6l-3.2-1.9V7.9L2 2.5Z" />
      <path d="M12 10.5h2.2M12 13h2.2" />
    </I>
  ),
  dispatch: (
    <I>
      <path d="M1.5 4.2h8v6.3h-8z" />
      <path d="M9.5 6.2H12l2.5 2.3v2h-5" />
      <circle cx="4.6" cy="12.2" r="1.4" />
      <circle cx="11.4" cy="12.2" r="1.4" />
    </I>
  ),
  returns: (
    <I>
      <path d="M2.5 6h7a3.5 3.5 0 0 1 0 7H6" />
      <path d="M5 3.5 2.5 6 5 8.5" />
    </I>
  ),
  khata: (
    <I>
      <path d="M3 2.5h8.5A1.5 1.5 0 0 1 13 4v9.5H4.5A1.5 1.5 0 0 1 3 12V2.5Z" />
      <path d="M3 11.5A1.5 1.5 0 0 1 4.5 10H13" />
      <path d="M6 5.5h4" />
    </I>
  ),
  invoices: (
    <I>
      <path d="M4 1.5h5.5l3 3v10H4v-13Z" />
      <path d="M9.5 1.5v3h3" />
      <path d="M6.2 8h3.6M6.2 10.5h3.6" />
    </I>
  ),
  crates: (
    <I>
      <rect x="2.5" y="2.5" width="11" height="4.8" rx="1" />
      <rect x="2.5" y="8.7" width="11" height="4.8" rx="1" />
      <path d="M8 2.5v4.8M8 8.7v4.8" />
    </I>
  ),
  crm: (
    <I>
      <circle cx="5.6" cy="5" r="2.2" />
      <path d="M1.7 13.4a3.9 3.9 0 0 1 7.8 0" />
      <circle cx="11.6" cy="5.6" r="1.7" />
      <path d="M11.2 9.6a3.6 3.6 0 0 1 3.1 3.6" />
    </I>
  ),
  reports: (
    <I>
      <path d="M2 14h12" />
      <path d="M4.2 14V9M8 14V3.8M11.8 14V6.6" />
    </I>
  ),
  users: (
    <I>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <circle cx="6" cy="6.9" r="1.5" />
      <path d="M4 11.2a2.2 2.2 0 0 1 4 0" />
      <path d="M9.8 6.4h2.7M9.8 9.4h2.7" />
    </I>
  ),
  settings: (
    <I>
      <circle cx="8" cy="8" r="2.3" />
      <path d="M8 1.6v2.1M8 12.3v2.1M1.6 8h2.1M12.3 8h2.1" />
      <path d="m3.5 3.5 1.5 1.5M11 11l1.5 1.5M12.5 3.5 11 5M5 11l-1.5 1.5" />
    </I>
  ),
}
