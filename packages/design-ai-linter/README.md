# Design AI Linter

FigmaからエクスポートされたDesign Systemトークン（例：Figma Tokens / Token Studio経由）をリントするCLIツールです。静的解析とAIによる意味解析を組み合わせて、デザイントークンの品質を保証します。

## 機能

### コア機能

- **トークン正規化**: `tokens.json`を読み込み、解析用に正規化します
- **静的ルールチェック**: 命名規則、生のカラー/ピクセル値の検出とトークン提案
- **AIルールチェック**: LLM（OpenAI/Gemini）を使用した意味解析
- **コードファイル解析**: TypeScript、JavaScript、CSSファイルを解析して生の値を検出
- **Git統合**: ステージングされたファイルやコミット範囲の差分を自動検出
- **カスタムAIルール**: プロンプトファイルとZodスキーマで独自ルールを定義
- **Figma同期**: Figma APIから直接トークンを同期
- **レポート出力**: JSON形式やPRコメント形式でレポートを出力

### 実装されているルール

#### 静的ルール

1. **naming-convention**: トークン名が指定された正規表現パターンに一致するかチェック
2. **raw-color**: コードファイル内の生のカラー値（`#FF0000`、`rgb()`など）を検出し、デザイントークンへの置き換えを提案
3. **raw-pixel**: コードファイル内の生のピクセル値（`24px`など）を検出し、スペーシング/サイズトークンへの置き換えを提案

#### AIルール（デフォルト）

1. **ai-semantic-naming**: トークン名の意味的一貫性をチェック
   - 階層的命名の違反
   - 同義語の混在（例: "info" vs "information"）
   - 数値と記述的値の混在
   - 命名の深さの不一致

2. **ai-spacing-consistency**: スペーシングトークンの一貫性をチェック
   - スペーシングスケールの整合性
   - 使用されていないトークンの検出

3. **ai-design-complexity**: デザインシステムの複雑さを評価
   - トークンの数、階層の深さ、使用パターンの分析

#### カスタムAIルール

プロンプトファイル（`.md`）とZodスキーマファイル（`.ts`）を組み合わせて、プロジェクト固有のルールを定義できます。

## インストール

### npmパッケージとしてインストール

```bash
# Node.js 22.12以上が必要です
npm install @design-tools/design-ai-linter
# または
pnpm add @design-tools/design-ai-linter
# または
yarn add @design-tools/design-ai-linter
```

### 開発用インストール（リポジトリから）

```bash
git clone https://github.com/redamoon/design-tools.git
cd design-tools
pnpm install
```

## セットアップ

### 環境変数の設定（AI機能を使用する場合）

プロジェクトルートに`.env`ファイルを作成し、以下のいずれかを設定します：

```bash
OPENAI_API_KEY=sk-...
# または
GEMINI_API_KEY=AIza...
```

### 設定ファイルの作成

プロジェクトルートに`designlintrc.json`を作成します：

```json
{
  "source": {
    "type": "tokensJson",
    "path": "./tokens.json"
  },
  "rules": {
    "naming-convention": {
      "severity": "error",
      "pattern": "^([a-z]+)(\\.[a-z0-9\\-]+)*$"
    }
  },
  "report": {
    "format": ["console"],
    "outputPath": "./reports"
  }
}
```

## 使用方法

### 基本的なリント

```bash
# npmパッケージとしてインストールした場合
npx dslint lint

# 開発モード（リポジトリからインストールした場合）
pnpm dev lint

# ビルドして実行（リポジトリからインストールした場合）
pnpm build
pnpm start lint
```

**デフォルト動作**: `lint`コマンドは、デフォルトでステージングされたファイルのみをチェックします。これにより、CI/CDパイプラインやpre-commitフックでの使用に適しています。

### オプション

```bash
# カスタム設定ファイルを指定
dslint lint --config ./custom-config.json

# カスタムトークンファイルを指定
dslint lint --source ./custom-tokens.json

# コードファイルを解析（明示的に指定した場合）
dslint lint --files "src/**/*.{tsx,css}"

# ステージングされたファイルのみをチェック（デフォルト動作）
dslint lint --staged

# コミット範囲の差分のみをチェック
dslint lint --commit-diff HEAD~1..HEAD
dslint lint --commit-diff main..HEAD

# AIモデルを指定
dslint lint --model gpt-6-luna
dslint lint --model gemini-3.5-flash-lite

# JSONレポートを出力
dslint lint --json ./report.json

# PRコメント形式で出力
dslint lint --pr-comment
```

### fixコマンド

`fix`コマンドは、デフォルトで全ファイルを横断的にチェックします：

```bash
# 全ファイルをチェック
dslint fix

# ステージングされたファイルのみをチェック
dslint fix --staged

# コミット範囲の差分のみをチェック
dslint fix --commit-diff HEAD~1..HEAD

# 特定のモデルを指定
dslint fix --model gemini-3.5-flash-lite

# コードファイルパターンを指定
dslint fix --files "src/**/*.{tsx,css}"
```

### 既存アプリへの導入手順

デザインシステム、Figma、`tokens.json`、APIキーがなくても始められます。

1. **現状を調べる**: `dslint discover --format html --output ./reports/discovery.html`
2. **ルールを決める**: `skills/design-system/SKILL.md`にルールを書き、`dslint rules extract`で候補を作り、人が`rules.json`で承認します。
3. **比較する**: `dslint gap --output ./reports/gap.json`
4. **基準を保存する**: `dslint baseline --input ./reports/gap.json --output ./design-baseline.json`。以降は`gap --baseline`で、増えた違反を確認します。

`discover`と`gap`が書き込むのは、`--output`で指定したファイルだけです。レポートには、ファイル名、コンポーネント名、スタイルの値などの内部情報が含まれます。Gitで管理する場合や社外に共有する場合は、先に内容を確認してください。

実アプリでの精度と実行時間は、リポジトリの`docs/adoption-check.md`に記録しています。

### discoverコマンド

既存プロジェクトを読み取り専用で調査し、結果をJSONで出力します。`tokens.json`、Figma、AIのAPIキーは不要で、外部通信もしません。

```bash
# 標準出力にJSONを出力（進行状況は標準エラー）
dslint discover --project .

# ファイルに出力（ディレクトリは自動で作成）
dslint discover --project . --format json --output ./reports/discovery.json

# 既存のレポートを上書き
dslint discover --output ./reports/discovery.json --force

# 対象と除外を指定（複数指定可、プロジェクトからの相対パス）
dslint discover --include "src/**/*.{tsx,css}" --exclude "**/legacy/**"
```

**抽出する内容**（`inventory`）

- `tokens`: CSS / SCSS / JSXの`style`にある色・余白・文字・角丸・影。変数の定義（`definition`）、変数の参照（`reference`）、生の値（`literal`）を区別し、用途のプロパティと位置を記録します。
- `components`: Reactコンポーネントの公開名、props、使用箇所、依存関係。`tsconfig.json`の`paths`とバレルファイルもたどります。
- `externalComponents`: npmパッケージから使っているコンポーネント。
- `similarComponents`: 名前やpropsが似ているもののグループ。候補の提示だけで、統合すべきという判断ではありません。

観測した値は、承認済みのデザイントークンを意味しません。

**解析の限界**

静的に解決できなかった箇所は、違反でも問題なしでもなく、`unresolved`に記録します。

- 動的なクラス名と`style`、CSS-in-JS（styled-components、Emotion、MUIの`styled`や`sx`など）、JSX内の`<style>`、Sassの関数・mixin・マップ、Tailwindの任意値、解決できないimport
- LessとSass（インデント構文）は未対応です。
- `theme.ts`のように、スタイルとして使われていない場所にある色の文字列は抽出しません。
- `<Icon color="#fff">`のように、コンポーネントのpropsへ渡す色と、`element.style.color = …`のようなDOM操作は抽出しません。
- Tailwindの通常のユーティリティクラス（`p-4`など）は記録しません。Tailwindを使っている場合は警告を表示します。
- `width`などの寸法、位置、枠線の太さは対象外です。
- 別ファイルの型を使うpropsは読み切れないため、`propsResolved: false`になります。
- `tsconfig.json`の`extends`はたどりません。

**対象と除外**

- 既定の対象は、TypeScript / JavaScript / CSS / SCSS / Sass / Lessです。
- `node_modules`、`dist`や`build`などの生成物、`.`で始まるファイルとディレクトリは常に除外します。`.gitignore`は参照しません。
- `.env`、`.npmrc`、鍵ファイルは、`--include`で指定しても読み込みません。
- シンボリックリンクはたどりません。
- 2MBを超えるファイル、UTF-8以外のファイル、構文エラーのファイルは、`failures`に記録します。

**書き込み**

- 書き込むのは`--output`で指定したファイルだけです。ソース、`.gitignore`、Git indexは変更しません。
- 既存ファイルの上書きには`--force`が必要です。`--force`を付けても、dslintのレポート以外は上書きしません。
- レポートには、ファイル名、ディレクトリ構成、コンポーネント名、スタイルの値が含まれます。コミットや共有の前に内容を確認してください。

**終了コード**: レポートを生成できれば0、できなければ1です。一部のファイルを読み取れなかった場合も0なので、`failures`と`warnings`を確認してください。

### rulesコマンド

`SKILL.md`に書かれたルールを読み取り、承認状態を`rules.json`で管理します。AIのAPIキーは不要です。違反の判定には`dslint gap`を使います。

```bash
# ルールの候補をrules.jsonに追加（すべて未承認）
dslint rules extract

# 状態を確認（SKILL.mdの変更が反映されていなければ終了コード1）
dslint rules check

# ファイルの場所を指定（プロジェクトからの相対パス）
dslint rules extract --skill docs/SKILL.md --rules docs/rules.json
```

既定の場所は`skills/design-system/`です。「Rules」「ルール」「原則」などを含む見出しの下にある箇条書きを、1項目1ルールとして読み取ります。段落や表は読み取らず、行番号を表示します。

**承認の手順**

1. `dslint rules extract`を実行します。
2. `rules.json`の`severity`（重要度）、`appliesTo`（対象ファイル）、`evaluation`（判定方法）を確認します。いずれも文章から作った案です。
3. 採用するルールの`status`を`approved`に、採用しないルールは`rejected`に書き換えます。`id`は分かりやすい名前に変更できます。

コマンドが`approved`を設定することはありません。

| 状態 | 意味 |
|---|---|
| `approved` | 承認済みで、文章も承認時のまま |
| `draft` | 未承認 |
| `rejected` | 不採用 |
| `needs-review` | 承認または不採用にした後で、文章か見出しが変わった |
| 元の文章なし | `SKILL.md`から削除された、または大きく書き換えられた |
| 未登録 | `SKILL.md`にあるが、`rules.json`にない |

自動判定に使うのは、`approved`で、`evaluation.type`が`deterministic`のルールだけです。`review`のルールは人が確認します。

### gapコマンド

既存コードと、`rules.json`の承認済みルールを比較し、結果をJSONで出力します。読み取り専用で、AIのAPIキーは不要です。

```bash
dslint gap --project . --output ./reports/gap-analysis.json
```

`--include`、`--exclude`、`--force`は`discover`と、`--skill`、`--rules`は`rules`と同じです。

| 判定（`verdict`） | 意味 |
|---|---|
| `pass` | 変数を参照している |
| `fail` | 生の値を直接書いている |
| `review` | 人の確認が必要（`var()`の代替値に書いた生の値、自動判定できないルール） |
| `unknown` | 評価できない（動的なクラス名や`style`、定義の見つからない変数、構文エラー、承認後に変わったルール） |
| `not-applicable` | 適用外（変数の定義、`appliesTo`に含まれないファイル） |

- 適合率 = `pass / (pass + fail)`
- 評価カバレッジ = `(pass + fail) / (pass + fail + review + unknown)`

分母が0の場合は`null`（算出不可）です。違反が0件でも、カバレッジが低ければ適合しているとは言えません。

- 未承認のルールは評価しません。`rules`に状態だけを記録します。
- `pass`は変数を使っていることだけを示します。その変数がデザイントークンとして承認済みかは確認しません。
- `candidates`は同じ値を持つ変数の候補です。置き換えてよいかは、用途を見て判断してください。
- `fingerprint`は、行番号を含まない指摘の識別子です。同じファイルに同じ内容が複数あると同じ値になり、`occurrence`に順番と総数を記録します。
- 違反があっても終了コードは0です。

### HTMLレポート

解析結果を、1ファイルのHTMLにできます。サーバーは不要で、オフラインのままブラウザーで開けます。検索、カテゴリや判定での絞り込み、根拠の表示ができます。

```bash
# 現状の調査結果
dslint discover --format html --output ./reports/discovery.html

# ルールとの比較結果
dslint gap --format html --output ./reports/gap-analysis.html

# 保存したJSONから作成
dslint report --input ./reports/gap-analysis.json --format html --output ./reports/gap-analysis.html
```

- HTMLは外部と通信しません。
- ソースコードの全文と絶対パスは含みませんが、ファイル名、コンポーネント名、スタイルの値、`SKILL.md`のルールの文章は含みます。共有する前に内容を確認してください。
- レポートをGitで管理するかは、導入先で決めてください。`.gitignore`は変更しません。

### Markdownレポート

`discover`、`gap`、`report`に`--format markdown`を指定すると、同じ結果をMarkdownで出力します。一覧は種類ごとに100件までです。

### ベースラインとの比較

既存の違反が多いプロジェクトで、これから増えた違反だけを見分けるために使います。

```bash
# 現在の違反を基準として保存（--forceで更新）
dslint gap --output ./reports/gap.json
dslint baseline --input ./reports/gap.json --output ./design-baseline.json

# 基準と比較
dslint gap --baseline ./design-baseline.json --format html --output ./reports/gap.html
```

| 変化 | 意味 |
|---|---|
| 新規（`new`） | 基準になかった違反 |
| 既存（`existing`） | 基準にもある違反。行がずれただけの場合も含む |
| 解消（`resolved`） | 同じ条件で再評価し、見つからなかった違反 |
| 比較不能（`unverified`） | ルールや対象範囲の変更、解析の失敗、評価できない箇所の増加により、比べられない違反 |

- 比較するのは違反（`fail`）だけです。
- ファイル名を変えると、元のファイルの違反は解消、新しいファイルの違反は新規になります。
- ルールの`id`を変えると、比較不能になります。
- 同じファイルに同じ違反が複数あり件数が変わった場合、増減の数は分かりますが、どれが増減したかは特定できません（`ambiguous`）。
- 基準は`dslint baseline`を実行したときだけ保存します。Gitで管理するかは導入先で決めてください。

### CIで新規の違反だけを止める

```bash
dslint gap --baseline ./design-baseline.json --fail-on-new --output ./reports/gap.json
```

| 終了コード | 意味 |
|---|---|
| 0 | 新規の違反はない（既存の違反だけなら成功） |
| 1 | 実行エラー（設定の誤り、レポートを書き込めないなど） |
| 2 | 新規の違反がある |
| 3 | 新規の違反がないことを確認できない（評価できるルールがない、比較不能な違反がある、解析できないファイルが増えた） |

`--fail-on-new`を付けなければ、違反があっても0です。`lint`の終了コードは変わりません。GitHub Actionsの設定例は、リポジトリの`docs/ci.md`にあります。

### Figmaのトークンを候補に使う（任意）

`dslint sync`などで作った`tokens.json`があれば、`dslint gap --tokens ./tokens.json`で、同じ値を持つトークンを`candidates`に加えます。判定結果は変わりません。

### カスタムプロンプトの実行

カスタムプロンプトファイルを使用して、AIにトークン分析を実行させることができます。これは設定ファイルを使わずに、単発でAI分析を実行したい場合に便利です：

```bash
# 基本的な使用方法
dslint lint --prompt-file prompt.md

# JSON形式で出力
dslint lint --prompt-file prompt.md --prompt-output-json

# カスタムトークンファイルを指定
dslint lint --source ./custom-tokens.json --prompt-file prompt.md

# 特定のモデルを指定
dslint lint --prompt-file prompt.md --model gpt-6-luna
```

**プロンプトファイルのプレースホルダー**:
- `{{TOKENS}}`: トークン情報が自動的に挿入されます。使用しない場合は、プロンプトの末尾に自動的に追加されます。
- コードファイルが指定されている場合、コードファイルの情報も自動的に追加されます。

### Figmaからトークンを同期

```bash
# コマンドライン引数で指定
dslint sync --key <file_key> --token <access_token> --output ./tokens.json

# 環境変数で指定（.envファイルに設定）
FIGMA_FILE_KEY=xxx
FIGMA_ACCESS_TOKEN=xxx
dslint sync --output ./tokens.json
```

## Git差分のチェック

### lintコマンドのデフォルト動作

`lint`コマンドは、デフォルトでステージングされたファイルのみをチェックします。これにより、CI/CDパイプラインやpre-commitフックでの使用に適しています。

### コミット範囲の指定

特定のコミット範囲の差分のみをチェックできます：

```bash
# 直前のコミットとの差分
dslint lint --commit-diff HEAD~1..HEAD

# mainブランチとの差分
dslint lint --commit-diff main..HEAD

# 特定のコミット間の差分
dslint lint --commit-diff abc123..def456
```

### fixコマンドでの全ファイルチェック

`fix`コマンドは、デフォルトで全ファイルを横断的にチェックします。これにより、プロジェクト全体のリファクタリングや一括修正に適しています。

## AIモデルの指定

### 既定のモデル

| サービス | 既定のモデル |
|---|---|
| OpenAI | `gpt-6-luna` |
| Gemini | `gemini-3.5-flash-lite` |

`--model`で、各サービスが提供するほかのモデルも指定できます。両方のAPIキーがある場合はOpenAIを使います。`gemini-`で始まるモデルを指定した場合はGeminiを使います。

AIルールを実行すると、トークンの名前と値、対象ファイルの相対パスと先頭500文字を、使用するサービスに送信します。Geminiの無料枠では、送信した内容がGoogleの製品の改善に使われます（[料金ページ](https://aistudio.google.com/docs/pricing)、2026-12-25に確認）。社外に出せないコードでは注意してください。

### モデルの指定方法

```bash
# 特定のモデルを指定
dslint lint --model gpt-6-luna
dslint fix --model gemini-3.5-flash-lite

# 指定しない場合は、既定のモデルを使用
dslint lint
```

利用枠の超過やモデルの提供終了で実行できない場合、別のモデルには自動で切り替えません。そのルールは「評価不能」として、理由とあわせて表示します。

## ルール

### 静的ルール

#### naming-convention

トークン名が指定された正規表現パターンに一致するかチェックします。

**設定例**：
```json
{
  "rules": {
    "naming-convention": {
      "severity": "error",
      "pattern": "^([a-z]+)(\\.[a-z0-9\\-]+)*$"
    }
  }
}
```

**検出される問題**:
- パターンに一致しないトークン名
- 命名規則の違反

#### raw-color

コードファイル内で生のカラー値（`#FF0000`、`rgb(255, 0, 0)`、`rgba(255, 0, 0, 1)`など）が使用されていないかチェックし、デザイントークンへの置き換えを提案します。

**設定例**：
```json
{
  "rules": {
    "raw-color": {
      "severity": "warn",
      "enabled": true
    }
  }
}
```

**検出される問題**:
- コード内の生のカラー値
- デザイントークンが使用されていない箇所

**出力される情報**:
- `suggestedToken`: 推奨されるトークン名
- `fixedCode`: 修正後のコード例

**注意**: コードファイルを`--files`オプションで指定した場合に自動的に有効になります。

#### raw-pixel

コードファイル内で生のピクセル値（`24px`、`16px`など）が使用されていないかチェックし、スペーシング/サイズトークンへの置き換えを提案します。

**設定例**：
```json
{
  "rules": {
    "raw-pixel": {
      "severity": "warn",
      "enabled": true
    }
  }
}
```

**検出される問題**:
- コード内の生のピクセル値
- スペーシング/サイズトークンが使用されていない箇所

**出力される情報**:
- `suggestedToken`: 推奨されるトークン名
- `fixedCode`: 修正後のコード例

**注意**: コードファイルを`--files`オプションで指定した場合に自動的に有効になります。

### AIルール（詳細）

AIルールは、OpenAIまたはGeminiのAPIキーが設定されている場合に自動的に実行されます。

#### ai-semantic-naming

AIを使用してトークン名の意味的一貫性をチェックします。

**検出される問題**:
- トークンの一貫した階層的命名の違反
- "info" vs "information"のような同義語の混在
- 数値と記述的値の混在（例: `spacing.8` vs `spacing.small`）
- 命名の深さの不一致

**出力される情報**:
- `problem`: 検出された問題の説明
- `reason`: 問題の理由
- `suggestion`: 改善提案

#### ai-spacing-consistency

スペーシングトークンの一貫性をチェックします。

**検出される問題**:
- スペーシングスケールの整合性の欠如
- 使用されていないトークンの検出
- スケールの不規則性

**出力される情報**:
- `problem`: 検出された問題の説明
- `reason`: 問題の理由
- `suggestion`: 改善提案

#### ai-design-complexity

デザインシステムの複雑さを評価します。

**評価項目**:
- トークンの総数
- 階層の深さ
- 使用パターン
- システムの複雑さレベル

**出力される情報**:
- `problem`: 複雑さに関する警告
- `reason`: 複雑さの理由
- `impact`: 影響度（Low/Medium/High）

## カスタムAIルール

デフォルトのAIルールに加えて、独自のカスタムAIルールを定義できます。プロンプトファイルとZodスキーマファイルを作成し、設定ファイルで参照することで、プロジェクト固有のルールを追加できます。

### カスタムルールの定義

1. **プロンプトファイルを作成** (`prompts/my-rule.md`):

```md
あなたはデザインシステムアーキテクトです。
以下のトークンを分析してください。

{{TOKENS}}

出力フォーマット:
{
  "issues": [
    {
      "problem": "string",
      "reason": "string",
      ...
    }
  ]
}
```

2. **スキーマファイルを作成** (`schemas/my-rule.ts`):

```typescript
import { z } from 'zod';

export const schema = z.object({
  issues: z.array(z.object({
    file: z.string().nullable().optional(),
    line: z.number().nullable().optional(),
    problem: z.string(),
    reason: z.string(),
    suggestedToken: z.string().nullable().optional(),
    fixedCode: z.string().nullable().optional(),
    impact: z.enum(['Low', 'Medium', 'High']).nullable().optional(),
    tokenName: z.string().nullable().optional(),
    suggestion: z.string().nullable().optional()
  }))
});
```

3. **設定ファイルに追加** (`designlintrc.json`):

```json
{
  "rules": {
    "custom-rules": [
      {
        "id": "my-custom-rule",
        "description": "My custom rule description",
        "severity": "warn",
        "prompt": "./prompts/my-rule.md",
        "schema": "./schemas/my-rule.ts"
      }
    ]
  }
}
```

### プロンプトファイルのプレースホルダー

- `{{TOKENS}}`: トークン情報が自動的に挿入されます。使用しない場合は、プロンプトの末尾に自動的に追加されます。
- コードファイルが指定されている場合、コードファイルの情報も自動的に追加されます。

### スキーマファイルの要件

- TypeScriptファイル（`.ts`）またはJavaScriptファイル（`.js`）を使用できます
- `export const schema`または`export default schema`でZodスキーマをエクスポートする必要があります
- TypeScriptファイルを使用する場合、`ts-node`または`tsx`が必要です（プロジェクトにインストールされている必要があります）

### 使用例

```bash
# カスタムルールを含む設定でlint実行
dslint lint

# fixコマンドでもカスタムルールが実行される
dslint fix
```

詳細な例は`example/`ディレクトリを参照してください。

## コード解析

`--files`オプションを使用してコードファイルを解析すると、以下の機能が有効になります：

1. **生の値の検出**: コード内で直接使用されているカラー値（`#FF0000`、`rgb(255, 0, 0)`など）やピクセル値（`24px`など）を検出
2. **トークン提案**: 検出された生の値に対して、適切なデザイントークンへの置き換えを提案
3. **修正コードの生成**: トークンを使用した修正後のコードを提案（`fixedCode`フィールドに含まれます）

**対応ファイル形式**: TypeScript (`.ts`, `.tsx`), JavaScript (`.js`, `.jsx`), CSS (`.css`, `.scss`, `.sass`)

例：
```bash
# 特定のファイルパターンを指定
dslint lint --files "src/**/*.{tsx,css}" --source ./tokens.json

# 設定ファイルでfilesパターンを指定している場合
dslint lint --source ./tokens.json
```

**注意**: `raw-color`と`raw-pixel`ルールは、コードファイルが指定されている場合に自動的に有効になります。

## レポート

### JSONレポート

```bash
dslint lint --json ./report.json
dslint fix --json ./report.json
```

出力されるJSONには、検出されたすべての問題の詳細情報が含まれます。

評価できなかったAIルールがある場合は、`unevaluatedRules`に記録します。**指摘が0件でも、このルールについては問題なしとは限りません。** すべて評価できた場合、この項目は出力しません。

```json
{ "unevaluatedRules": [{ "ruleId": "ai-semantic-naming", "status": "failed", "reason": "quota" }] }
```

| `status` | 意味 |
|---|---|
| `skipped` | 実行していない（`no-api-key`、`no-candidates`） |
| `failed` | 実行に失敗した（`quota`、`auth`、`model-unavailable`、`invalid-response`、`load-error`、`error`） |
| `partial` | 応答の形式が不正で、読み取れた指摘だけを出力した |

標準出力とPRコメントにも表示します。**終了コードは変わりません。**

### PRコメント形式

```bash
dslint lint --pr-comment
dslint fix --pr-comment
```

GitHubのPRコメントとして使用できる形式で出力されます。

## 開発

### ビルド

```bash
pnpm build
```

### テスト

```bash
pnpm test
```

### ルールの追加

新しいルールを追加するには：

1. `src/rules/`に新しいファイルを作成
2. `Token[]`を受け取り`Diagnostic[]`を返す関数をエクスポート
3. `src/cli/cli.ts`にルールを登録

静的ルールの例：
```typescript
import { Token, Diagnostic } from '../types';

export function myCustomRule(
  tokens: Token[], 
  config: any
): Diagnostic[] {
  const diags: Diagnostic[] = [];
  // ルールの実装
  return diags;
}
```

AIルールの例：
```typescript
import { AIRule } from '../types';
import { z } from 'zod';

export const myAIRule: AIRule = {
  id: 'my-ai-rule',
  description: 'My custom AI rule',
  severity: 'warn',
  schema: z.object({
    issues: z.array(z.object({
      // スキーマ定義
    }))
  }),
  prompt: (context) => `
    // プロンプトテンプレート
  `
};
```

## アーキテクチャ

詳細なアーキテクチャとAI実装の詳細については、ルートディレクトリの[WALKTHROUGH.md](../../WALKTHROUGH.md)と[ARCHITECTURE.md](../../ARCHITECTURE.md)を参照してください。

## ライセンス

MIT

