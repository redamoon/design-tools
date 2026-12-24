# dslint 現行CLIの調査と回帰ベースライン

Issue #4 の成果物です。#5以降の実装で壊してはいけない契約と、引き継がない制約を分けて記録します。

- 調査日: 2026-12-22
- 対象: `@design-tools/design-ai-linter` 0.0.7（依存更新後）
- 回帰テスト: `packages/design-ai-linter/test/`

## 1. 検証結果

| 項目 | 依存更新前（`456f6e6`） | 現在 |
|---|---|---|
| lint | 0 errors / 34 warnings | 0 errors / 38 warnings |
| linterのbuild | 成功 | 成功 |
| exampleのbuild | 成功 | 成功 |
| linterのテスト | 7成功 / 1失敗 | 全件成功 |
| create-design-system-skillのテスト | 3成功 | 3成功 |
| ルートの`pnpm build` / `pnpm test:run` | 失敗（パッケージ名の指定ミス） | 成功 |

- 更新前の失敗1件は、`aiRunner`が返す`problem`や`line`などを期待値に含めていなかったテスト側のずれです。
- 警告の増加は、ESLintのルール更新によるものです。
- `example`に対する`lint` / `fix`のJSONは、依存更新の前後でバイト単位で一致しました。
- OpenAI / Gemini / Figmaの実APIは呼び出していません。

### 調査後に修正したもの

- `sync`が、Variables APIの色の変数で`TypeError`になる不具合。エイリアスも参照先の値に解決します。
- `--commit-diff`の値がシェルで解釈される問題。
- CIでテストとビルドを実行していなかった問題。

## 2. 維持する契約

### コマンドと既定動作

| | `lint` | `fix` | `sync` |
|---|---|---|---|
| 既定の対象 | 設定の`files`。なければステージ済みファイル | 設定の`files`。なければ全コードファイル | Figma |
| 書き込み | `--json`の出力先のみ | `--json`の出力先のみ。**ソースは書き換えない** | `--output`（既定`./tokens.json`）を上書き |

`lint`と`fix`の対象は、`--commit-diff`、`--staged`、`--files`、設定の`files`の順に優先されます。

| 引数 | 対象 | 既定値 |
|---|---|---|
| `-c, --config <path>` | lint / fix | `./designlintrc.json` |
| `-s, --source <path>` | lint / fix | 設定の`source.path` |
| `-f, --files <glob>` | lint / fix | 設定の`files` |
| `--json <path>` | lint / fix | なし |
| `--pr-comment` | lint / fix | なし |
| `--staged` | lint / fix | なし |
| `--commit-diff <range>` | lint / fix | なし |
| `--model <name>` | lint / fix | なし |
| `--prompt-file <path>` | lint | なし |
| `--prompt-output-json` | lint | なし |
| `-k, --key <key>` | sync | `FIGMA_FILE_KEY` |
| `-t, --token <token>` | sync | `FIGMA_ACCESS_TOKEN` |
| `-o, --output <path>` | sync | `./tokens.json` |

- 設定ファイルがない場合やJSONとして不正な場合は、警告して既定設定で続行します。
- コードファイルが1件以上あれば、`raw-color`と`raw-pixel`は設定がなくても`warn`で有効になります。
- AIキーがなければAIルールを省略します。省略しても終了コードは変わりません。

### 終了コード

| 状況 | コード |
|---|---|
| 問題なし、または`warn` / `info`のみ | 0 |
| `error`が1件以上 | 1 |
| トークンファイルが読めない、出力先ディレクトリがない、未知のオプション | 1 |
| `sync`の認証情報不足、取得失敗 | 1 |

個々のAIルールの失敗は、終了コードには影響しません。#29で、`unevaluatedRules`と画面の表示から失敗と未実行を区別できるようにしました。

### 出力

- `--json`: `{ issues: [...], summary: { total, errors, warnings, info } }`。`issues`の項目は`src/reporters/jsonReporter.ts`の`LintReport`に従い、値が`undefined`の項目は出力されません。評価できなかったAIルールがある場合だけ、`unevaluatedRules`を追加します（#29）。
- `--pr-comment`: Markdownを標準出力に追加します。進行ログも同じ標準出力に出ます。

## 3. 既知の制約（新機能へ引き継がない）

### 抽出（`src/adapters/codeFileAdapter.ts`）

- 行単位の正規表現で抽出し、プロパティ名や構文を見ません。`#add`のようなIDセレクターや、1行のブロックコメントを色として誤検出します。
- 8桁・4桁hex、`rgb(9 9 9)`形式、名前付き色を検出しません。
- `var(`または`--`を含む行は、同じ行の生のpxも含めて読み飛ばします。
- globは拡張子以外をほぼ無視します。`src/**/*.css`を指定しても`other/o.css`が対象に入ります。
- 読めないディレクトリは、警告なしで読み飛ばします。
- `--staged`をサブディレクトリで実行すると、Gitルート基準のパスを解決できず0件になり、終了コード0で終わります。

### 判定（`src/engine/staticRunner.ts`）

- **トークンと同値の生の値は報告しません。** トークン参照と、同値のハードコードを区別できません。
- 色の推奨は近似色ではなく、常に先頭の色トークンです。トークンがなければ、実在しない`color.primary`を提案します。
- pxは用途を区別しません。`font-size: 16px`が`spacing.md`と一致した扱いになります。
- `rgba`の透明度を無視します。hexと`rgb()`の同値も認識しません。
- 「違反なし」と「評価できなかった」を区別しません。

### tokens.json への依存（`src/adapters/tokensJsonAdapter.ts`）

- `lint`と`fix`は、コードだけを調べる場合も`tokens.json`が必須です。
- 値に`null`を含むノードや、オブジェクト型の色の値があると異常終了します。
- 設定ファイルに`source`がないと異常終了します。

### 出力と安全性

- `fixedCode`には**修正後のファイル全文**が入ります。JSONとPRコメントにソース全文が載ります。
- `--commit-diff`に存在しない範囲を渡すと、警告だけを出して0件とし、終了コード0で終わります。

### 既存の不具合

- `package.json`の`main`と`types`が指す`dist/index.*`は生成されません。ライブラリとして`import`できません。
- 設定の`report.format`と`report.outputPath`は読み込まれていません。
- WALKTHROUGHには「CIがPRでdslintを実行する」とありますが、実際のCIではdslintを実行していません。

## 4. canonical Skillの調査

`skills/design-system/SKILL.md`の必須ルール5件のうち、決定的に判定できる候補は次のとおりです。

| ルール | 静的判定 | 備考 |
|---|---|---|
| 1. トークンをハードコードしない | 可能 | 色・余白・文字・radius・shadow。具体的な値やスケールの定義はない |
| 2. Semantic namingを優先 | 一部 | 既存の`naming-convention`は書式だけを見る |
| 3. variant / size / stateの整合性 | 要レビュー | 判定基準の定義がない |
| 4. アクセシビリティ | 一部 | 基準値の定義がない |
| 5. 利用者向けドキュメントの更新 | 対象外 | コードのスナップショットからは判定できない |

各ルールには安定したID、重要度、承認状態がありません。#7で付与方法を決める必要があります。Skillにない具体値は補完しません。

## 5. 次の実装範囲（#5〜#9）

既存の`lint`は現状の動作を保ち、新機能は別のコマンドとモジュールとして追加します。

| Issue | 変更・追加するファイル（案） | 方針 |
|---|---|---|
| #5 | `src/cli/cli.ts`（コマンド登録のみ）、`src/discovery/`、`src/analysis/schema.ts` | 既存の`Diagnostic`は変更しない。`tokens.json`を読まない。globは既存の実装を使わない |
| #6 | `src/discovery/scanners/` | TypeScript Compiler APIとPostCSSを使う。`extractRawColors`と`extractRawPixels`は使わない |
| #7 | `src/skill/` | 承認済みルールのみを判定に使う |
| #8 | `src/gap/` | 同値のハードコードも違反にする。`Diagnostic`へは変換アダプターで渡す |
| #9 | `src/reporters/htmlReporter.ts` | `fixedCode`のようなソース全文を埋め込まない |

TypeScript 7は`typescript-eslint`が未対応のため、6.0系を使います。

## 6. テスト方針

- `test/cli/cliContract.test.ts`: 第2章の契約。CLIを子プロセスで実行します。**#5以降で変更せずに通ることが互換性の条件です。** 例外として、#29で`unevaluatedRules`の追加に合わせて1件を更新しました。
- `test/staticRunner.test.ts`: 静的ルールの基本動作と、既知の制約。制約は意図して直すときに更新します。
- `test/figmaSync.test.ts`: `fetch`を差し替えた`sync`の動作。
- 新機能は、値・用途・件数・相対パス・行を固定したfixtureで検証します。実行後にソース、`.gitignore`、Git indexが変わらないことも確認します。
