import type { ReactNode } from 'react';

type FieldProps = { label: string; value: string; onChange: (value: string) => void };

export const TextField = ({ label, value, onChange }: FieldProps) => (
  <label className="field">{label}<input value={value} onChange={event => onChange(event.target.value)} /></label>
);
export const TextArea = ({ label, value, onChange }: FieldProps) => (
  <label className="field">{label}<textarea value={value} onChange={event => onChange(event.target.value)} /></label>
);
export const SearchField = ({ label, value, onChange }: FieldProps) => (
  <label className="field">{label}<input type="search" value={value} onChange={event => onChange(event.target.value)} /></label>
);
export const LegacySearchBox = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <input placeholder="Search" value={value} onChange={event => onChange(event.target.value)} />
);
export const Select = ({ label, value, options, onChange }: FieldProps & { options: string[] }) => (
  <label className="field">{label}<select value={value} onChange={event => onChange(event.target.value)}>{options.map(option => <option key={option}>{option}</option>)}</select></label>
);
export const Checkbox = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) => (
  <label><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{label}</label>
);
export const Switch = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) => (
  <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}>{label}</button>
);
export const Button = ({ children, onClick, variant = 'primary' }: { children: ReactNode; onClick: () => void; variant?: 'primary' | 'secondary' }) => (
  <button type="button" className={variant === 'primary' ? 'button primary' : 'button'} onClick={onClick}>{children}</button>
);
export const DangerButton = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
  <button type="button" className="button danger" onClick={onClick}>{children}</button>
);
export const Dialog = ({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) => (
  <div role="dialog" aria-label={title}><h2>{title}</h2>{children}<Button variant="secondary" onClick={onClose}>閉じる</Button></div>
);
export const Toast = ({ message }: { message: string }) => <div role="status" className="toast">{message}</div>;
export const Banner = ({ message }: { message: string }) => <div role="alert" className="banner">{message}</div>;
export const Tabs = ({ items, active, onSelect }: { items: string[]; active: string; onSelect: (item: string) => void }) => (
  <div role="tablist">{items.map(item => <button key={item} type="button" role="tab" aria-selected={item === active} onClick={() => onSelect(item)}>{item}</button>)}</div>
);
export const Pagination = ({ page, total, onMove }: { page: number; total: number; onMove: (page: number) => void }) => (
  <nav aria-label="ページ"><button type="button" disabled={page <= 1} onClick={() => onMove(page - 1)}>前へ</button>{page} / {total}<button type="button" disabled={page >= total} onClick={() => onMove(page + 1)}>次へ</button></nav>
);
export const Toolbar = ({ children }: { children: ReactNode }) => <div className="toolbar">{children}</div>;
