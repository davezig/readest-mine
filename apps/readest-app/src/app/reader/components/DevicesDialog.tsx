import clsx from 'clsx';
import React from 'react';
import Dialog from '@/components/Dialog';
import ModalPortal from '@/components/ModalPortal';
import { useTranslation } from '@/hooks/useTranslation';
import type { DeviceList } from '../hooks/useFileSync';

interface DevicesDialogProps {
  list: DeviceList | null;
  onClose: () => void;
}

const formatWhen = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Fork: the devices that read this book and how far along each one is, read
 * only. Each device publishes its own record, so a device appears once it has
 * synced this book with this version.
 */
const DevicesDialog: React.FC<DevicesDialogProps> = ({ list, onClose }) => {
  const _ = useTranslation();
  if (!list) return null;

  const note = list.loading
    ? _('Loading…')
    : list.failed
      ? _('Could not load the devices')
      : list.devices.length === 0
        ? _('No devices have reported yet')
        : null;

  return (
    <ModalPortal showOverlay={false}>
      <Dialog isOpen={true} onClose={onClose} title={_('Devices')}>
        {note ? (
          <p className='text-base-content/70 my-6 px-1 text-center text-sm'>{note}</p>
        ) : (
          <ul className='flex flex-col gap-2.5'>
            {list.devices.map((device) => (
              <li
                key={device.deviceId}
                className={clsx(
                  'eink-bordered flex items-center justify-between gap-3 rounded-xl',
                  'border-base-200 bg-base-100 border px-4 py-3',
                )}
              >
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className='truncate text-sm font-medium'>
                    {device.deviceName || _('Unnamed device')}
                  </span>
                  <span className='text-base-content/60 text-xs'>
                    {formatWhen(device.positionAt)}
                  </span>
                  {device.deviceId === list.thisDeviceId && (
                    <span className='text-base-content/60 text-xs'>{_('This device')}</span>
                  )}
                </div>
                <span className='text-sm font-medium tabular-nums'>
                  {Math.round(device.fraction * 100)}%
                </span>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </ModalPortal>
  );
};

export default DevicesDialog;
