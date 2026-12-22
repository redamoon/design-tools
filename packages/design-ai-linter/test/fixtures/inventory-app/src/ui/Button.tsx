import { memo, type ReactNode } from 'react';

interface BaseProps { size?: 'sm' | 'md' }
export interface ButtonProps extends BaseProps { variant: string; label: string; children?: ReactNode }

const text = '#777777 77px';

function ButtonImpl({ variant, label, size }: ButtonProps) {
  return <button className={`btn-${variant}`} title={text} data-size={size}>{label}</button>;
}
export { ButtonImpl as Button };

export const Icon = memo(function Icon({ name }: { name: string }) {
  return <i className="icon" data-name={name} />;
});
