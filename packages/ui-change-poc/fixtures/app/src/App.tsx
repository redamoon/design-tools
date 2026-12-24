import { useState } from 'react';
import { Button, Tabs, Toolbar } from './ui';
import { useCustomers } from './useCustomers';

export default function App() {
  const { customers, query, setQuery, register } = useCustomers();
  const [tab, setTab] = useState('一覧');
  const canRegister = tab === '一覧';

  return (
    <main>
      <h1>顧客管理</h1>
      <Tabs items={['一覧', '設定']} active={tab} onSelect={setTab} />
      <Toolbar>
        <span>{query ? `「${query}」の結果` : 'すべて'}: {customers.length}件</span>
      </Toolbar>
      <ul>
        {customers.map(name => (
          <li key={name}>
            {name}
            <Button variant="secondary" onClick={() => setQuery(name)}>絞り込む</Button>
          </li>
        ))}
      </ul>
      <footer>
        <Button onClick={register}>登録</Button>
        {canRegister && <Button variant="secondary" onClick={() => setQuery('')}>条件を消す</Button>}
      </footer>
    </main>
  );
}
