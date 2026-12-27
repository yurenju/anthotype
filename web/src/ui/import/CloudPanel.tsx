import { CircleAlert, CircleCheck, CloudAlert, CloudUpload, ImageOff, Import } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { type Action, ACTION_NAMES, describePanel, type Section } from '../../import/describe.ts';
import { restartImporter, withImporter } from '../../import/load.ts';
import { useImports } from '../../import/status.ts';
import { ICON } from '../icon.ts';
import { Popup } from '../Popup.tsx';
import { useLibraryStatus } from './use-library-status.ts';
import barStyles from '../TopBar.module.css';
import styles from './import.module.css';

const isPhone = matchMedia('(pointer: coarse)').matches;

const ICONS = {
  import: Import,
  upload: CloudUpload,
  done: CircleCheck,
  missed: CircleAlert,
  'cloud-problem': CloudAlert,
  'no-image': ImageOff,
};

// The program for imports may be what did not load, so nothing here may need it.
const RUN: Record<Action, () => unknown> = {
  restart: restartImporter,
  'retry-copying': () => withImporter((importer) => importer.retryCopying()),
  'dismiss-missed': () => withImporter((importer) => importer.dismissMissed()),
  'retry-uploads': () => withImporter((importer) => importer.retry()),
  pause: () => withImporter((importer) => importer.pause()),
  resume: () => withImporter((importer) => importer.resume()),
};

/** Starts open, because it only loads when someone presses the button. */
export function CloudPanel({ trigger }: { trigger: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <Popup
      trigger={trigger}
      className={barStyles.button}
      title="備份"
      align="end"
      open={open}
      onOpenChange={setOpen}
    >
      <Progress />
    </Popup>
  );
}

function Progress() {
  const status = useImports((status) => status);
  const library = useLibraryStatus();
  return describePanel(status, library, isPhone).map((section) =>
    section.icon ? (
      <Row key={section.id} section={section} />
    ) : (
      <p key={section.id} className={styles.note}>
        {section.title}
      </p>
    ),
  );
}

function Row({ section }: { section: Section }) {
  const { icon, title, bar, lines, status, isAlert, actions } = section;
  const Icon = icon && ICONS[icon];
  // By their place, so that the focus stays when `pause` becomes `resume`.
  const buttons = actions.map((action, index) => (
    <button key={index} type="button" onClick={() => void RUN[action]()}>
      {ACTION_NAMES[action]}
    </button>
  ));
  return (
    <div className={styles.row}>
      {Icon && <Icon {...ICON} />}
      <div role={isAlert ? 'alert' : undefined}>
        {title}
        {bar && <Bar name={title} {...bar} />}
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {status && <p role="status">{status}</p>}
      </div>
      {isAlert ? <div className={styles.actions}>{buttons}</div> : buttons}
    </div>
  );
}

function Bar({ name, done, all }: { name: string; done: number; all: number }) {
  const percent = all > 0 ? Math.min(100, (done / all) * 100) : 0;
  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      <div style={{ width: `${percent}%` }} />
    </div>
  );
}
