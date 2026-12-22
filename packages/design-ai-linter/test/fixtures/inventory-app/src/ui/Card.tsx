import type { CardProps } from 'some-types';

const styles = { box: { padding: 16, borderRadius: 8, lineHeight: 1.5 } };

export default function Card({ title, children }: CardProps) {
  return <section style={styles.box}><h2 style={{ color: '#1a73e8', marginTop: -4 }}>{title}</h2>{children}</section>;
}
