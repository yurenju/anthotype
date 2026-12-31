import type { Row } from '../../lightroom/describe.ts';
import styles from './lightroom.module.css';

/** How many photos there are of each kind. */
export function Rows({ rows }: { rows: readonly Row[] }) {
  return (
    <table className={styles.rows}>
      {rows.map(({ name, note, value, parts = [] }) => (
        <tbody key={name}>
          <tr>
            <th scope="row">
              {name}
              {note && <small>{note}</small>}
            </th>
            <td>{value}</td>
          </tr>
          {parts.map((part) => (
            <tr key={part.name} className={styles.part}>
              <th scope="row">{part.name}</th>
              <td>{part.value}</td>
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}
