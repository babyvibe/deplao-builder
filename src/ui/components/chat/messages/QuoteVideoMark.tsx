/** Small play mark over a quoted video's thumbnail (quote frame in a reply, composer reply bar). The parent is `relative`. */
export function QuoteVideoMark() {
  return (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20">
      <svg viewBox="0 0 24 24" className="h-4 w-4 drop-shadow" fill="white" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
    </span>
  );
}
