import { useId } from 'react';

interface SparkleIconProps {
  size?: number;
  className?: string;
  /** Градиентная заливка (по умолчанию) или currentColor. */
  gradient?: boolean;
}

/** Четырёхлучевая «искра» в духе Gemini. */
export function SparkleIcon({ size = 18, className, gradient = true }: SparkleIconProps) {
  const rawId = useId();
  const id = `sparkle-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {gradient && (
        <defs>
          <linearGradient id={id} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#4285f4" />
            <stop offset="0.55" stopColor="#9b72cb" />
            <stop offset="1" stopColor="#d96570" />
          </linearGradient>
        </defs>
      )}
      <path
        d="M12 2c.6 5.4 4.6 9.4 10 10-5.4.6-9.4 4.6-10 10-.6-5.4-4.6-9.4-10-10 5.4-.6 9.4-4.6 10-10Z"
        fill={gradient ? `url(#${id})` : 'currentColor'}
      />
    </svg>
  );
}
