# CIでの利用

`dslint gap --fail-on-new`で、ベースラインにない違反だけを検出してCIを止めます。導入時からある違反では止まりません。終了コードの意味は、`packages/design-ai-linter/README.md`の「CIで新規の違反だけを止める」にあります。

## 準備

1. `skills/design-system/rules.json`で、自動判定できるルールを1件以上承認します。
2. ベースラインを作り、リポジトリに追加します。

```bash
npx dslint gap --output ./reports/gap.json
npx dslint baseline --input ./reports/gap.json --output ./design-baseline.json
```

ベースラインには、ファイル名とスタイルの値が含まれます。公開リポジトリに追加する前に内容を確認してください。`reports/`をGitの管理から外すかは、導入先で決めてください。

## GitHub Actionsの例

```yaml
name: design-gap
on: [pull_request]

permissions:
  contents: read

jobs:
  gap:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 26
      - run: npm ci
      - name: 新規の違反を確認
        run: npx dslint gap --baseline ./design-baseline.json --fail-on-new --output ./reports/gap.json
      - name: HTMLレポートを作成
        if: ${{ !cancelled() && hashFiles('reports/gap.json') != '' }}
        run: npx dslint report --input ./reports/gap.json --output ./reports/gap.html
      - uses: actions/upload-artifact@v7
        if: ${{ !cancelled() }}
        with:
          name: design-gap
          path: reports/
          if-no-files-found: ignore
          retention-days: 14
```

- 公開リポジトリのArtifactは、GitHubにログインしていれば誰でもダウンロードできます。内部情報を含む場合は保存しないでください。
- CIではベースラインを更新しないでください。違反を受け入れる場合は、手元で`dslint baseline --force`を実行し、差分をレビューします。
- dslintを更新すると検出方法が変わり、新規の違反が出ることがあります。更新とベースラインの作り直しを、同じPRで行ってください。
- `--output`先が既にあると終了コード1になります。同じジョブで作り直す場合は`--force`を付けます。

## 補助データ（任意）

- **Figma**: `dslint sync`で作った`tokens.json`があれば、`gap --tokens ./tokens.json`で置き換え先の候補に加えます。判定結果は変わりません。
- **Storybook**: `*.stories.tsx`も通常のTSXとして解析します。Storyの値を対象外にするには、`--exclude "**/*.stories.*"`を指定します。Storybook固有の情報は使っていません。

## 実行時の検証（検討結果: 今回は実装しない）

Playwrightで画面を開けば、静的解析で`unknown`になる動的なクラスやCSS-in-JSの計算後のスタイル、フォーカス順を確認できます。ただし、次の理由で`dslint`本体には入れません。

- 計算後のスタイルには`var()`の名前が残らないため、「変数を使っているか」は判定できません。確認できるのは最終的な値だけです。
- アプリの起動方法、認証、テストデータがプロジェクトごとに違い、「準備なしで読み取り専用」という前提を保てません。
- ブラウザーの依存が大きく、使わない利用者にも影響します。

必要になった場合は、別パッケージの任意機能とし、静的解析の結果とは別の項目で報告する形が適切です。`unknown`を実行時の結果で`pass`に置き換えることはしません。
