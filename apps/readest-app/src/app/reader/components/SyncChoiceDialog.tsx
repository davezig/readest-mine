import clsx from 'clsx';
import React from 'react';
import Dialog from '@/components/Dialog';
import ModalPortal from '@/components/ModalPortal';
import { useTranslation } from '@/hooks/useTranslation';
import { deviceLabel } from '@/services/sync/file/conflict';
import type { SyncChoice, SyncConflict } from '../hooks/useFileSync';

interface SyncChoiceDialogProps {
  conflict: SyncConflict | null;
  onChoose: (choice: SyncChoice) => void;
}

const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;

/**
 * Fork: asked when another device's position would move the reader backward,
 * a long way forward, or off the start of a book. Closing it (back button,
 * tap outside) means "Stay here", so a stray tap never moves the reader.
 */
const SyncChoiceDialog: React.FC<SyncChoiceDialogProps> = ({ conflict, onChoose }) => {
  const _ = useTranslation();
  if (!conflict) return null;

  const device = deviceLabel(conflict.deviceName, _('another device'));
  const choiceClass = clsx(
    'eink-bordered',
    'flex w-full items-center justify-between gap-3 rounded-xl text-left',
    'border-base-200 bg-base-100 border px-4 py-3.5 text-sm font-medium',
    'hover:border-base-300 hover:bg-base-200/60 active:bg-base-200/80',
    'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
  );

  return (
    <ModalPortal showOverlay={false}>
      <Dialog isOpen={true} onClose={() => onChoose('stay')} title={_('Sync Reading Position')}>
        <p className='text-base-content/70 mb-5 mt-1 px-1 text-center text-sm leading-relaxed'>
          {_("You're at {{local}}. Sync to {{remote}} from {{deviceName}}?", {
            local: percent(conflict.localFraction),
            remote: percent(conflict.remoteFraction),
            deviceName: device,
          })}
        </p>
        <div className='flex flex-col gap-2.5'>
          <button
            type='button'
            onClick={() => onChoose('remote')}
            className={clsx(
              'btn btn-primary',
              'h-auto min-h-0 w-full justify-between gap-3',
              'rounded-xl border-0 px-4 py-3.5 text-left font-normal normal-case',
            )}
          >
            <span className='text-sm font-medium'>
              {_('Sync to {{deviceName}} position', { deviceName: device })}
            </span>
            <span className='text-sm'>{percent(conflict.remoteFraction)}</span>
          </button>
          <button type='button' onClick={() => onChoose('stay')} className={choiceClass}>
            <span>{_('Stay here')}</span>
            <span>{percent(conflict.localFraction)}</span>
          </button>
          {conflict.furthestFraction !== undefined && (
            <button type='button' onClick={() => onChoose('furthest')} className={choiceClass}>
              <span>{_('Go to furthest page read')}</span>
              <span>{percent(conflict.furthestFraction)}</span>
            </button>
          )}
        </div>
      </Dialog>
    </ModalPortal>
  );
};

export default SyncChoiceDialog;
