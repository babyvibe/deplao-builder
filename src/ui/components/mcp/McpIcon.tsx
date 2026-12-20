import React from 'react';

/** Plug: the icon of Tools → Kết nối AI Agent (MCP) in the menu, the feature list and the empty states. Sized by `className` (size-4, h-full w-full...). */
export function McpIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M9 2v6" />
      <path d="M15 2v6" />
      <path d="M6 8h12v4a6 6 0 0 1-12 0z" />
      <path d="M12 18v4" />
    </svg>
  );
}

export default McpIcon;
