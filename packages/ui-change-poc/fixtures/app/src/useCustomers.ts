import { useState } from 'react';

const initial = ['青木商店', '石田工業', '上野デザイン'];

/** 顧客の一覧と登録。検索の処理は用意済みだが、画面には検索欄がない */
export function useCustomers() {
  const [customers, setCustomers] = useState(initial);
  const [query, setQuery] = useState('');
  return {
    customers: customers.filter(name => name.includes(query)),
    query,
    setQuery,
    register: () => setCustomers(current => [...current, `新規顧客${current.length + 1}`])
  };
}
