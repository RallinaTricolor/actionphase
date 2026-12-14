import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { Slider } from './Slider';

describe('Slider Component', () => {
  it('associates the label with a range input carrying the bounds', () => {
    render(<Slider label="Volume" min={2} max={10} value={4} onChange={() => {}} />);

    const slider = screen.getByLabelText('Volume');
    expect(slider).toHaveAttribute('type', 'range');
    expect(slider).toHaveAttribute('min', '2');
    expect(slider).toHaveAttribute('max', '10');
    expect(slider).toHaveValue('4');
  });

  it('shows the current value and the range ends, formatted', () => {
    render(
      <Slider
        label="Size"
        min={2}
        max={10}
        value={4}
        onChange={() => {}}
        formatValue={(n) => `${n} people`}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent('4 people');
    expect(screen.getByText('2 people')).toBeInTheDocument();
    expect(screen.getByText('10 people')).toBeInTheDocument();
  });

  it('exposes a string readout as aria-valuetext', () => {
    render(
      <Slider label="Size" min={2} max={10} value={4} onChange={() => {}} formatValue={(n) => `${n} people`} />
    );
    expect(screen.getByLabelText('Size')).toHaveAttribute('aria-valuetext', '4 people');
  });

  it('hides the range ends when showRange is false', () => {
    render(<Slider label="Size" min={2} max={10} value={4} onChange={() => {}} showRange={false} />);
    expect(screen.queryByText('10')).not.toBeInTheDocument();
  });

  it('calls onChange with a number when the value changes', () => {
    const onChange = vi.fn();
    render(<Slider label="Size" min={2} max={10} value={4} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Size'), { target: { value: '7' } });
    expect(onChange).toHaveBeenCalledWith(7);
  });

  it('can be disabled', () => {
    render(<Slider label="Size" min={2} max={10} value={4} onChange={() => {}} disabled />);
    expect(screen.getByLabelText('Size')).toBeDisabled();
  });
});
