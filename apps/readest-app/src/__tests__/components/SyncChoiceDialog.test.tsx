// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, o?: Record<string, string>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => o?.[k] ?? ''),
}));
vi.mock('@/components/ModalPortal', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/Dialog', () => ({
  default: ({
    children,
    title,
    onClose,
  }: {
    children: React.ReactNode;
    title: string;
    onClose: () => void;
  }) => (
    <div role='dialog'>
      <h1>{title}</h1>
      <button aria-label='close' onClick={onClose} />
      {children}
    </div>
  ),
}));

const { default: SyncChoiceDialog } = await import('@/app/reader/components/SyncChoiceDialog');

afterEach(cleanup);

const conflict = {
  deviceName: 'Kindle',
  localFraction: 0.1,
  remoteFraction: 0.8,
  furthestFraction: 0.95,
};

describe('SyncChoiceDialog', () => {
  it('renders nothing without a conflict', () => {
    const { container } = render(<SyncChoiceDialog conflict={null} onChoose={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('says where the reader is and where the other device is', () => {
    render(<SyncChoiceDialog conflict={conflict} onChoose={vi.fn()} />);
    expect(screen.getByText(/You're at 10%/)).toBeTruthy();
    expect(screen.getByText(/Kindle/, { selector: 'p' })).toBeTruthy();
    expect(screen.getByText(/80%/, { selector: 'p' })).toBeTruthy();
  });

  it('offers the three choices, each reporting its own answer', () => {
    const onChoose = vi.fn();
    render(<SyncChoiceDialog conflict={conflict} onChoose={onChoose} />);
    fireEvent.click(screen.getByRole('button', { name: /Sync to Kindle position/ }));
    fireEvent.click(screen.getByRole('button', { name: /Stay here/ }));
    fireEvent.click(screen.getByRole('button', { name: /Go to furthest page read/ }));
    expect(onChoose.mock.calls.map((c) => c[0])).toEqual(['remote', 'stay', 'furthest']);
  });

  it('leaves out the furthest choice when none is recorded', () => {
    render(
      <SyncChoiceDialog
        conflict={{ ...conflict, furthestFraction: undefined }}
        onChoose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /furthest/ })).toBeNull();
  });

  it('names an unnamed device generically', () => {
    render(
      <SyncChoiceDialog conflict={{ ...conflict, deviceName: undefined }} onChoose={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: /Sync to another device position/ })).toBeTruthy();
  });

  it('closing the dialog (back button, outside tap) counts as staying here', () => {
    const onChoose = vi.fn();
    render(<SyncChoiceDialog conflict={conflict} onChoose={onChoose} />);
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(onChoose).toHaveBeenCalledWith('stay');
  });
});
