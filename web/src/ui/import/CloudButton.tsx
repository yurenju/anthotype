import { Cloud, CloudAlert, CloudCheck, CloudUpload, Pause } from 'lucide-react';
import { useEffect, useState } from 'react';
import { describeButton } from '../../import/label.ts';
import { imports, isPanelOpen, useImports } from '../../import/status.ts';
import { useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import { laterPart } from '../later-part.ts';
import { Later } from '../Later.tsx';
import { useLibraryStatus } from './use-library-status.ts';
import barStyles from '../TopBar.module.css';

const CloudPanel = laterPart(async () => (await import('./CloudPanel.tsx')).CloudPanel);

const ICONS = {
  cloud: Cloud,
  alert: CloudAlert,
  check: CloudCheck,
  upload: CloudUpload,
  pause: Pause,
};

function Label() {
  const { icon, text } = describeButton(
    useImports((status) => status),
    useLibraryStatus(),
  );
  const Icon = ICONS[icon];
  return (
    <>
      <Icon {...ICON} />
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{text}</span>
    </>
  );
}

/** How the backup goes, and what is wrong with it. */
export function CloudButton() {
  const [wanted, setWanted] = useState(false);
  const hasPhotos = useLibrary(({ list }) => Boolean(list?.length));
  const isActive = useImports(({ copying, uploading, missed, problem, lightroom }) =>
    Boolean(copying?.running || missed.length || problem || uploading?.photos || lightroom),
  );
  const isConfirming = useImports(
    ({ confirming, choosingLightroom }) => confirming || choosingLightroom,
  );
  const isNeededSoon = isActive || isConfirming;
  // It stays after the panel has closed, so that the button keeps the focus.
  if (useImports(isPanelOpen) && !wanted) setWanted(true);
  useEffect(() => {
    // It explains what happens without a network, and then it is too late to load it.
    if (isNeededSoon) void CloudPanel.load();
  }, [isNeededSoon]);
  if (!hasPhotos && !isActive) return null;
  const button = (
    <button
      type="button"
      className={barStyles.button}
      aria-haspopup="dialog"
      onClick={() => imports.set({ showsPanel: true })}
    >
      <Label />
    </button>
  );
  if (!wanted) return button;
  return (
    <Later
      part={CloudPanel}
      props={{ trigger: <Label /> }}
      fallback={button}
      onClose={() => {
        imports.set({ showsPanel: false });
        setWanted(false);
      }}
    />
  );
}
