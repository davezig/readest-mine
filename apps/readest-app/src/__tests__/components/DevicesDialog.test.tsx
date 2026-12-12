// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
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

const { default: DevicesDialog } = await import('@/app/reader/components/DevicesDialog');

afterEach(cleanup);

const record = (
  deviceId: string,
  deviceName: string | undefined,
  fraction: number,
  at: number,
) => ({
  schemaVersion: 1 as const,
  deviceId,
  ...(deviceName ? { deviceName } : {}),
  fraction,
  positionAt: at,
});

describe('DevicesDialog', () => {
  it('renders nothing while it is closed', () => {
    const { container } = render(<DevicesDialog list={null} onClose={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('lists each device with its percentage and when it last read', () => {
    const at = new Date(2026, 11, 9, 20, 14).getTime();
    render(
      <DevicesDialog
        list={{
          loading: false,
          thisDeviceId: 'me',
          devices: [record('k', 'Kindle', 0.724, at), record('me', 'Galaxy', 0.3, at - 86_400_000)],
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Kindle')).toBeTruthy();
    expect(screen.getByText('72%')).toBeTruthy();
    expect(screen.getByText('Galaxy')).toBeTruthy();
    expect(screen.getByText('30%')).toBeTruthy();
    expect(screen.getByText('This device')).toBeTruthy();
    expect(screen.getAllByText(/2026/).length).toBe(2);
  });

  it('names a device that never sent a name', () => {
    render(
      <DevicesDialog
        list={{ loading: false, thisDeviceId: 'me', devices: [record('x', undefined, 0.1, 5)] }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Unnamed device')).toBeTruthy();
  });

  it('says it is loading', () => {
    render(
      <DevicesDialog list={{ loading: true, thisDeviceId: 'me', devices: [] }} onClose={vi.fn()} />,
    );
    expect(screen.getByText('Loading…')).toBeTruthy();
  });

  it('says when the list could not be read', () => {
    render(
      <DevicesDialog
        list={{ loading: false, failed: true, thisDeviceId: 'me', devices: [] }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Could not load the devices')).toBeTruthy();
  });

  it('says when no device has reported yet', () => {
    render(
      <DevicesDialog
        list={{ loading: false, thisDeviceId: 'me', devices: [] }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('No devices have reported yet')).toBeTruthy();
  });

  it('closes from the dialog close control', () => {
    const onClose = vi.fn();
    render(
      <DevicesDialog list={{ loading: true, thisDeviceId: 'me', devices: [] }} onClose={onClose} />,
    );
    fireEvent.click(screen.getByLabelText('close'));
    expect(onClose).toHaveBeenCalled();
  });
});
