import { Fragment, lazy, useState } from 'react';
import { Dialog } from '@vendor/ui';
import * as UI from '@/ui';
import { Button, Card } from '@/ui';
import { Ghost } from '~/ghost';
import css from './page.module.css';

const Settings = lazy(() => import('./Settings'));

export default function App({ as: Tag, tone, ...rest }: { as: 'div'; tone: string }) {
  const [width] = useState(10);
  return (
    <Fragment>
      <Card title="t">
        <Button variant="a" label="b" {...rest} />
        <div><UI.Icon name="x" /></div>
      </Card>
      <Dialog.Title />
      <Ghost /><Ghost />
      <Settings />
      <Tag />
      <p className={tone} style={{ width, padding: tone ? '10px' : 12, ...rest }} />
      <p className={css.lead} style={{ '--local': '4px', gap: 'var(--local)' } as object} />
      <p className="p-[13px]" />
    </Fragment>
  );
}
