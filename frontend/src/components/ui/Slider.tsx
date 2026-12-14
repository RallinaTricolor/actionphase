import type { InputHTMLAttributes, ReactNode } from 'react';
import { forwardRef, useId } from 'react';
import { cn } from '../../lib/theme/utils';
import { HelpTooltip } from './HelpTooltip';

export interface SliderProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'min' | 'max' | 'step'> {
  /** Current value. */
  value: number;
  /** Called with the new numeric value as the user drags or uses the keyboard. */
  onChange: (value: number) => void;
  min: number;
  max: number;
  /** Step between values (default 1). */
  step?: number;
  /** Label rendered above the track, associated with the input. */
  label?: string;
  /** Tooltip text shown on hover of a help icon next to the label. */
  helpText?: string;
  /** Secondary text rendered under the track. */
  helperText?: string;
  /**
   * Formats the value readout beside the label (and the end labels). Defaults
   * to the bare number. When it returns a string, that string is also given to
   * screen readers as aria-valuetext.
   */
  formatValue?: (value: number) => ReactNode;
  /** Show the min and max under the ends of the track (default true). */
  showRange?: boolean;
}

/**
 * Slider - Labelled range input using semantic theme tokens.
 *
 * A native `<input type="range">`, so keyboard support (arrows, Page Up/Down,
 * Home/End) and screen-reader semantics come from the browser. The fill and
 * thumb take the theme's interactive colour through `accent-color`, so it
 * follows light and dark mode without `dark:` classes.
 *
 * @example
 * ```tsx
 * <Slider
 *   label="Maximum participants"
 *   min={2}
 *   max={10}
 *   value={max}
 *   onChange={setMax}
 *   formatValue={(n) => `${n} participants`}
 * />
 * ```
 */
export const Slider = forwardRef<HTMLInputElement, SliderProps>(
  (
    {
      value,
      onChange,
      min,
      max,
      step = 1,
      label,
      helpText,
      helperText,
      formatValue,
      showRange = true,
      className,
      id,
      disabled,
      style,
      ...props
    },
    ref
  ) => {
    const autoId = useId();
    const sliderId = id || props.name || autoId;
    const format = formatValue ?? ((n: number) => n);
    const readout = format(value);

    return (
      <div className={cn('w-full', disabled && 'opacity-50')}>
        <div className="flex items-center justify-between gap-2 mb-1">
          {label ? (
            <label
              htmlFor={sliderId}
              className="text-sm font-medium text-content-primary inline-flex items-center gap-1"
            >
              {label}
              {helpText && <HelpTooltip text={helpText} />}
            </label>
          ) : (
            <span />
          )}
          <output htmlFor={sliderId} className="text-sm font-medium text-content-secondary tabular-nums">
            {readout}
          </output>
        </div>
        <input
          ref={ref}
          id={sliderId}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-valuetext={typeof readout === 'string' ? readout : undefined}
          onChange={(e) => onChange(Number(e.target.value))}
          className={cn(
            'w-full h-2 cursor-pointer rounded-full',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive-primary focus-visible:ring-offset-2',
            'disabled:cursor-not-allowed',
            className
          )}
          style={{ accentColor: 'rgb(var(--color-interactive-primary))', ...style }}
          {...props}
        />
        {showRange && (
          <div className="flex justify-between text-xs text-content-tertiary mt-1" aria-hidden="true">
            <span>{format(min)}</span>
            <span>{format(max)}</span>
          </div>
        )}
        {helperText && <p className="text-sm text-content-secondary mt-1">{helperText}</p>}
      </div>
    );
  }
);

Slider.displayName = 'Slider';
