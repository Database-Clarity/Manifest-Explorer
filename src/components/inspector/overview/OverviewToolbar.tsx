import { useRef, useState, type ReactNode } from 'react';
import { moveSection, useOverviewPrefsStore } from '../../../stores/overviewPrefs';
import { ClearSearchInput } from '../../../ui/ClearSearchInput';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  MaximizeIcon,
  MinimizeIcon,
  SettingsIcon,
} from '../../../ui/Icons';
import { Popover } from '../../../ui/Popover';
import styles from './Overview.module.scss';

export interface ToolbarSection {
  id: string;
  title: string;
}

export interface OverviewToolbarProps {
  /** Short table name that section choices are saved under. */
  table: string;
  tableLabel: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** Every section of this definition in display order, hidden ones included. */
  sections: ToolbarSection[];
  onSetAllOpen: (open: boolean) => void;
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): ReactNode {
  return (
    <label className={styles.optionToggle}>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

export function OverviewToolbar({
  table,
  tableLabel,
  query,
  onQueryChange,
  sections,
  onSetAllOpen,
}: OverviewToolbarProps): ReactNode {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const prefs = useOverviewPrefsStore();
  const tablePrefs = prefs.tables[table];
  const hidden = tablePrefs?.hidden ?? [];
  const ids = sections.map(({ id }) => id);
  const hiddenCount = ids.filter((id) => hidden.includes(id)).length;
  const optionsTitle =
    hiddenCount > 0
      ? `Overview options (${hiddenCount} ${hiddenCount === 1 ? 'section' : 'sections'} hidden)`
      : 'Overview options';

  // The filter opens every section that has a match.
  const isFiltering = query.trim() !== '';

  return (
    <div className={styles.toolbar} data-escape-owner={query ? 'true' : undefined}>
      <ClearSearchInput
        className={styles.filter}
        wrapperClassName={styles.filterField}
        value={query}
        onValueChange={onQueryChange}
        placeholder="Filter overview…"
        aria-label="Filter overview"
        clearLabel="Clear overview filter"
        autoComplete="off"
        spellCheck={false}
      />
      {(
        [
          [true, 'Expand', MaximizeIcon],
          [false, 'Collapse', MinimizeIcon],
        ] as const
      ).map(([open, label, Icon]) => (
        <button
          key={label}
          type="button"
          className={styles.toolBtn}
          disabled={isFiltering}
          title={isFiltering ? 'Every match is open while you filter' : `${label} all sections`}
          aria-label={`${label} all sections`}
          onClick={() => onSetAllOpen(open)}
        >
          <Icon size={14} />
          <span className={styles.toolBtnLabel}>{label}</span>
        </button>
      ))}
      <button
        ref={optionsButton}
        type="button"
        className={styles.toolBtn}
        data-changed={hiddenCount > 0 || undefined}
        title={optionsTitle}
        aria-label={optionsTitle}
        aria-haspopup="dialog"
        aria-expanded={optionsOpen}
        onClick={() => setOptionsOpen((open) => !open)}
      >
        <SettingsIcon size={14} />
        <span className={styles.toolBtnLabel}>Options</span>
      </button>
      <Popover
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        anchorRef={optionsButton}
        align="end"
        label="Overview options"
        heading="Overview options"
        width="18rem"
      >
        <div className={styles.options}>
          <Toggle
            label="Explain the table"
            checked={prefs.showTableInfo}
            onChange={prefs.setShowTableInfo}
          />
          <Toggle
            label="Show descriptions"
            checked={prefs.showDescriptions}
            onChange={prefs.setShowDescriptions}
          />
          <Toggle label="Show hashes" checked={prefs.showHashes} onChange={prefs.setShowHashes} />
          <div className={styles.optionsHead}>
            <h3>Sections of every {tableLabel}</h3>
            {/* These buttons stay focusable, or the keyboard would lose its place in the menu. */}
            <button
              type="button"
              className={styles.smallBtn}
              aria-disabled={!tablePrefs || undefined}
              onClick={() => prefs.resetTable(table)}
            >
              Reset
            </button>
          </div>
          <ul className={styles.sectionOptions}>
            {sections.map((section, index) => (
              <li key={section.id} className={styles.sectionOption}>
                <Toggle
                  label={section.title}
                  checked={!hidden.includes(section.id)}
                  onChange={() => prefs.toggleHidden(table, section.id)}
                />
                {(
                  [
                    [-1, 'up', ArrowUpIcon],
                    [1, 'down', ArrowDownIcon],
                  ] as const
                ).map(([direction, word, MoveIcon]) => (
                  <button
                    key={word}
                    type="button"
                    className={styles.moveBtn}
                    title={`Move ${section.title} ${word}`}
                    aria-label={`Move ${section.title} ${word}`}
                    aria-disabled={!sections[index + direction] || undefined}
                    onClick={() => {
                      if (!sections[index + direction]) return;
                      prefs.setOrder(
                        table,
                        moveSection(ids, tablePrefs?.order ?? [], section.id, direction),
                      );
                    }}
                  >
                    <MoveIcon size={13} />
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </div>
      </Popover>
    </div>
  );
}
