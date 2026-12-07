export function Logo({ className = 'size-8' }) {
  return (
    <svg viewBox="0 0 512 512" className={className} aria-hidden="true">
      <rect width="512" height="512" rx="112" fill="#151d38" />
      <circle cx="256" cy="272" r="40" fill="#fbbf24" />
      <path d="M176 352a113 113 0 0 1 0-160M336 192a113 113 0 0 1 0 160" fill="none" stroke="#fbbf24" strokeWidth="28" strokeLinecap="round" />
      <path d="M120 408a192 192 0 0 1 0-272M392 136a192 192 0 0 1 0 272" fill="none" stroke="#f472b6" strokeWidth="28" strokeLinecap="round" opacity=".85" />
    </svg>
  );
}
