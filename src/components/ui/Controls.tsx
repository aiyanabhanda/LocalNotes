import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

type TooltipSide = 'top' | 'bottom' | 'right' | 'left';

const SIDE_CLASS: Record<TooltipSide, string> = {
  top: 'bottom-full left-1/2 mb-2 -translate-x-1/2',
  bottom: 'top-full left-1/2 mt-2 -translate-x-1/2',
  right: 'left-full top-1/2 ml-3 -translate-y-1/2',
  left: 'right-full top-1/2 mr-3 -translate-y-1/2',
};

interface TooltipProps {
  label: string;
  side?: TooltipSide;
  children: ReactNode;
  className?: string;
}

/** Лёгкий CSS-тултип (без внешних зависимостей). */
export function Tooltip({ label, side = 'bottom', children, className = '' }: TooltipProps) {
  return (
    <span className={`group/tip relative inline-flex ${className}`}>
      {children}
      <span
        role="tooltip"
        className={`glass-popover pointer-events-none absolute z-50 whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-medium text-fg opacity-0 transition-opacity duration-150 group-hover/tip:opacity-100 group-hover/tip:delay-300 ${SIDE_CLASS[side]}`}
      >
        {label}
      </span>
    </span>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean;
  tooltipSide?: TooltipSide;
  size?: 'sm' | 'md';
  noTooltip?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, active = false, tooltipSide = 'bottom', size = 'md', noTooltip = false, className = '', children, ...rest },
  ref
) {
  const dims = size === 'sm' ? 'h-8 w-8' : 'h-10 w-10';
  const button = (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      className={`inline-flex ${dims} shrink-0 items-center justify-center rounded-full outline-none transition-[background-color,color,transform] duration-200 focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-90 ${
        active
          ? 'border border-[var(--glass-border-strong)] bg-white/[0.12] text-fg'
          : 'text-fg-2 hover:bg-white/[0.08] hover:text-fg'
      } ${className}`}
      {...rest}
    >
      {children}
    </button>
  );

  if (noTooltip) return button;
  return (
    <Tooltip label={label} side={tooltipSide}>
      {button}
    </Tooltip>
  );
});
