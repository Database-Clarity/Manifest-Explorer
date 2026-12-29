import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { loadManifestDocs, type FieldDoc, type ManifestDocs } from '../../../manifest/docs';
import { getFriendlyTableName, getShortTableName } from '../../../manifest/tables';
import { CopyIcon, ExternalLinkIcon } from '../../../ui/Icons';
import { Popover } from '../../../ui/Popover';
import { Skeleton } from '../../../ui/Skeleton';
import { useOverviewActions } from './links';
import styles from './Overview.module.scss';

/** Longer strings are shown in the overview itself. */
const MAX_VALUE_LENGTH = 80;

interface FieldTarget {
  anchor: HTMLElement;
  table: string;
  /** Empty for the table itself. */
  path: string;
  /** Explains a value that is not a field of its own, under this title. */
  note?: { title: string; text: string } | undefined;
  /** The field belongs to another definition, so this one has nothing to show. */
  isElsewhere: boolean;
}

const FieldCardContext = createContext<{
  table: string;
  open: (target: FieldTarget) => void;
} | null>(null);

/** What a field of the inspected definition holds, as the JSON has it. */
function describeValue(data: Record<string, unknown>, path: string): string | undefined {
  let value: unknown = data;
  for (const key of path.match(/[^.[\]]+/g) ?? []) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return value.length <= MAX_VALUE_LENGTH ? `"${value}"` : undefined;
  if (typeof value !== 'object' || value === null) return undefined;
  const count = Object.keys(value).length;
  const [one, many] = Array.isArray(value) ? ['entry', 'entries'] : ['field', 'fields'];
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

function describeType({ type, table }: FieldDoc): string | undefined {
  // That it holds more fields is plain to see.
  if (!table) return /^object/.test(type) ? undefined : type;
  const many = /list|map/.test(type) ? 'Hashes that point' : 'Hash that points';
  return `${many} at ${getFriendlyTableName(table)}`;
}

function CardBody({
  target,
  data,
  onClose,
}: {
  target: FieldTarget;
  data: Record<string, unknown>;
  onClose: () => void;
}): ReactNode {
  const { copy, showPath } = useOverviewActions();
  const { table, path, note, isElsewhere } = target;
  const [docs, setDocs] = useState<ManifestDocs | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  useEffect(() => {
    let isCurrent = true;
    loadManifestDocs().then(
      (loaded) => isCurrent && setDocs(loaded),
      () => isCurrent && setHasFailed(true),
    );
    return () => {
      isCurrent = false;
    };
  }, []);

  if (!docs && !hasFailed) return <Skeleton height="3.5rem" width="100%" />;
  const tableDoc = docs?.table(table);
  const field = path ? docs?.field(table, path) : undefined;
  const type = field && !note ? describeType(field) : undefined;
  const value = path && !note && !isElsewhere ? describeValue(data, path) : undefined;
  const description = note?.text ?? (path ? field?.description : (tableDoc?.description ?? tableDoc?.summary));
  return (
    <div className={styles.fieldCard}>
      {path && !note ? <p className={styles.fieldPath}>{path}</p> : null}
      {type ? <p className={styles.fieldType}>{type}</p> : null}
      {value ? (
        <p className={styles.fieldType}>
          Value: <code className={styles.fieldValue}>{value}</code>
        </p>
      ) : null}
      <p className={styles.fieldText}>
        {description ??
          (hasFailed
            ? 'The field descriptions could not be loaded.'
            : 'Bungie’s API documentation does not describe this field.')}
      </p>
      {note ? null : (
        <div className={styles.fieldActions}>
          {path && showPath && !isElsewhere ? (
            <button
              type="button"
              className={styles.smallBtn}
              onClick={() => {
                onClose();
                showPath(path);
              }}
            >
              Show in JSON
            </button>
          ) : null}
          {path ? (
            <button type="button" className={styles.smallBtn} onClick={() => copy(path, `Copied ${path}`)}>
              <CopyIcon size={12} />
              Copy path
            </button>
          ) : null}
          {tableDoc?.url ? (
            <a className={styles.docsLink} href={tableDoc.url} target="_blank" rel="noreferrer">
              Bungie API docs
              <ExternalLinkIcon size={12} />
            </a>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** One shared card that explains the field or table that was clicked. */
export function FieldCardProvider({
  table,
  data,
  children,
}: {
  /** Table of the inspected definition, which fields belong to unless they say otherwise. */
  table: string;
  data: Record<string, unknown>;
  children: ReactNode;
}): ReactNode {
  const [target, setTarget] = useState<FieldTarget | null>(null);
  const close = useCallback(() => setTarget(null), []);
  const context = useMemo(() => ({ table, open: setTarget }), [table]);
  const anchorRef = useMemo(() => ({ current: target?.anchor ?? null }), [target]);
  const fieldName = target?.path.split('.').at(-1)!.replace(/\[\d*\]/g, '');
  const heading = target ? target.note?.title || fieldName || getFriendlyTableName(target.table) : '';
  return (
    <FieldCardContext.Provider value={context}>
      {children}
      <Popover
        open={target !== null}
        onClose={close}
        anchorRef={anchorRef}
        label={heading}
        heading={heading}
        width="21rem"
      >
        {target ? <CardBody target={target} data={data} onClose={close} /> : null}
      </Popover>
    </FieldCardContext.Provider>
  );
}

export interface FieldButtonProps {
  /** JSON path, or a template with `[]`. Leave it out to explain the table. */
  path?: string;
  /** Another table that the field belongs to. */
  table?: string;
  note?: FieldTarget['note'];
  className?: string | undefined;
  /** What to read instead of the path. */
  children?: ReactNode;
}

/** Long paths break between words rather than inside one. */
export function PathText({ path }: { path: string }): ReactNode {
  return path.split(/(?=\.|[A-Z][a-z])/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));
}

/** Name of a field, which opens an explanation of it. */
export function FieldButton({ path = '', table, note, className, children }: FieldButtonProps): ReactNode {
  const card = useContext(FieldCardContext);
  if (!card) throw new Error('FieldButton needs a FieldCardProvider.');
  const owner = table ?? card.table;
  return (
    <button
      type="button"
      className={className ?? styles.fieldName}
      aria-haspopup="dialog"
      title={path ? `${path}: what is this field?` : `What is ${getShortTableName(owner)}?`}
      onClick={(event) =>
        card.open({
          anchor: event.currentTarget,
          table: owner,
          path,
          note,
          isElsewhere: owner !== card.table,
        })
      }
    >
      {children ?? <PathText path={path} />}
    </button>
  );
}
