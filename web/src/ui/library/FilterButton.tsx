import { ListFilter } from 'lucide-react';
import { type RefObject, useEffect, useState } from 'react';
import { isFiltering } from '../../library/filter.ts';
import { library } from '../../library/library.ts';
import { useShown } from '../../library/showing.ts';
import { ICON } from '../icon.ts';
import { laterPart } from '../later-part.ts';
import { Later } from '../Later.tsx';
import barStyles from '../TopBar.module.css';

const FilterPanel = laterPart(async () => (await import('./FilterPanel.tsx')).FilterPanel);

const LABEL = (
  <>
    <ListFilter {...ICON} />
    過濾
  </>
);

/** Shows only some of the photos. `place` is where the button is, whichever one it is by now. */
export function FilterButton({ place }: { place: RefObject<HTMLSpanElement | null> }) {
  const [wanted, setWanted] = useState(false);
  const isActive = useShown(({ filter }) => isFiltering(filter));
  useEffect(() => {
    void library.afterFirstScreen.then(FilterPanel.load);
  }, []);
  const button = (
    <button
      type="button"
      className={barStyles.button}
      aria-haspopup="dialog"
      aria-pressed={isActive}
      onClick={() => setWanted(true)}
    >
      {LABEL}
    </button>
  );
  return (
    <span ref={place} style={{ display: 'contents' }}>
      {wanted ? (
        <Later
          part={FilterPanel}
          props={{ trigger: LABEL, isActive }}
          fallback={button}
          onClose={() => setWanted(false)}
        />
      ) : (
        button
      )}
    </span>
  );
}
