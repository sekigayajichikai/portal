/**
 * OpenRouter AI サービス
 *
 * OpenRouter経由でClaude等の複数のAIモデルを利用してPDFから記事を抽出します。
 *
 * @module services/openRouterService
 */

import OpenAI from 'openai';
import type { Article, Category, ExtractionResult } from '../../types/index.js';
import { MOCK_ARTICLES } from '../../constants/mockData.js';
import { invokeAIProxy, isAIProxyAvailable } from './aiProxyClient.js';

/**
 * Chat Completions APIのレスポンス（SDK・プロキシ共通の最小形）
 */
type ChatCompletionResponse = {
  choices: Array<{ message?: { content?: string | null } }>;
};

/**
 * ローカルで直接利用可能なAPIキーを取得
 *
 * - Node環境（サーバー・バッチ）: process.env.OPENROUTER_API_KEY
 * - ブラウザ: 開発モード（DEV）のみ VITE_OPENROUTER_API_KEY を許可
 *   （本番バンドルへのキー混入を防ぐため、本番ビルドでは常にプロキシを使用）
 */
function getLocalApiKey(): string | undefined {
  const nodeKey = typeof process !== 'undefined' && process.env?.OPENROUTER_API_KEY;
  if (nodeKey) return nodeKey;

  const env = (import.meta as any).env;
  if (env?.DEV) {
    return env?.VITE_OPENROUTER_API_KEY || env?.OPENROUTER_API_KEY;
  }
  return undefined;
}

/**
 * OpenRouterが利用可能か（ローカルキー or プロキシ）
 */
function hasOpenRouterAccess(): boolean {
  return !!getLocalApiKey() || isAIProxyAvailable();
}

/**
 * OpenRouter Chat Completions APIを呼び出す
 *
 * ローカルキーがあればSDKで直接、なければEdge Function（ai-proxy）経由で呼び出します。
 */
async function callOpenRouterAPI(body: {
  model: string;
  max_tokens: number;
  messages: unknown[];
}): Promise<ChatCompletionResponse> {
  const apiKey = getLocalApiKey();
  if (apiKey) {
    const client = new OpenAI({
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey,
      dangerouslyAllowBrowser: true, // 開発モードのブラウザでのみ使用される
      defaultHeaders: {
        'HTTP-Referer':
          typeof window !== 'undefined' ? window.location.origin : 'https://cc-saas.app',
        'X-Title': 'CC-SaaS Digital Circular Board',
      },
    });
    return (await client.chat.completions.create(body as any)) as unknown as ChatCompletionResponse;
  }
  return invokeAIProxy<ChatCompletionResponse>('openrouter', body);
}

/**
 * 使用するモデルを取得
 * 環境変数で指定可能、デフォルトはClaude Sonnet 4.6
 */
function getModelName(): string {
  const model =
    (typeof process !== 'undefined' && process.env?.OPENROUTER_MODEL) ||
    (import.meta as any).env?.VITE_OPENROUTER_MODEL ||
    'anthropic/claude-sonnet-4-6';

  return model;
}

/**
 * PDFから記事を抽出（OpenRouter経由）
 *
 * OpenRouter経由でClaude等のAIモデルを使用してPDFを解析し、記事を構造化して抽出します。
 * APIキーが未設定の場合は、モックデータを返します。
 *
 * 注意: OpenRouterはPDF直接読み込みに対応していない場合があります。
 * その場合は、テキスト抽出を行ってから送信する必要があります。
 *
 * @param pdfBase64 - Base64エンコードされたPDFデータ
 * @param categories - 組織のカテゴリ設定
 * @returns 抽出された記事のリストと処理時間
 */
export async function extractArticlesFromPDF(
  pdfBase64: string,
  categories: Category[]
): Promise<ExtractionResult> {
  if (!hasOpenRouterAccess()) {
    // AIにアクセスできない場合はモックデータを返す
    return mockExtractArticles();
  }

  const startTime = Date.now();

  // プロンプト生成
  const prompt = generateExtractionPrompt(categories);
  const modelName = getModelName();

  try {
    // OpenRouterでは、画像としてPDFを送信する方法を試す
    // PDFページを画像として処理する（OpenRouterの制限による）
    const response = await callOpenRouterAPI({
      model: modelName,
      max_tokens: 8000,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: {
                url: `data:application/pdf;base64,${pdfBase64}`,
              },
            },
            {
              type: 'text',
              text: prompt,
            },
          ],
        },
      ],
    });

    // レスポンスからテキストを抽出
    const textContent = response.choices[0]?.message?.content;
    if (!textContent) {
      throw new Error('テキストレスポンスが見つかりません');
    }

    // JSONを抽出して解析
    const articles = parseArticlesFromResponse(textContent);

    return {
      articles,
      processingTime: Date.now() - startTime,
    };
  } catch (error: any) {
    console.error('OpenRouter API エラー:', error);

    // PDFの直接読み込みがサポートされていない可能性
    if (error.message?.includes('image') || error.message?.includes('pdf')) {
      console.warn(
        'OpenRouterはPDF直接読み込みに対応していない可能性があります。テキスト抽出が必要です。'
      );
      throw new Error(
        'OpenRouterでのPDF処理に失敗しました。Claude APIの直接利用を推奨します。'
      );
    }

    throw error;
  }
}

/**
 * プロンプト生成
 *
 * 実装ガイドの詳細なプロンプトを使用して、AIに記事抽出を指示します。
 *
 * @param categories - 組織のカテゴリ設定
 * @returns プロンプト文字列
 */
function generateExtractionPrompt(categories: Category[]): string {
  return `
あなたは自治会の広報誌を分析する専門家です。
以下の広報誌から記事を抽出し、構造化してください。

【抽出ルール】
1. 記事の区切り判断基準：
   - 見出し（大きな文字、太字）
   - 枠線や罫線で区切られたセクション
   - 明確な空白やレイアウトの変化
   - トピックの変化

2. 各記事に以下を付与：

**title（20文字以内）**: 記事の見出し。わかりやすく簡潔に。

**category**: 以下から選択
${categories.map((c) => `- ${c.id}: ${c.label}`).join('\n')}

**article_type**: 記事の種類（自治会公式の広報誌なので、常に "official" を設定）
- official: 自治会からの公式なお知らせ
- local-info: 地域からのお知らせ（※このPDFは自治会公式なので使用しない）

**priority**:
- high: 締切あり、要対応、全会員が必ず確認すべき情報
  例：施設休館、ゴミ収集変更、重要イベント、アンケート締切
- medium: 確認推奨のお知らせ、イベント告知
  例：コンサート、講座、一般的なイベント
- low: 参考情報、読み物、報告
  例：会議報告、募金結果、サークル活動

**deadline**: 締切日があれば YYYY-MM-DD 形式（なければnull）

**4段階要約**:
- headline: 5文字以内（例：どんど焼き、会館休館）
- brief: 15文字程度（例：1/10どんど焼き開催）
- summary: 40文字程度（いつ・どこで・何を が全部入る）
- content: PDFの原文を一言一句そのまま転記してください（Markdown形式）
  ※ 文言の書き換え・要約・省略・補足は一切しないでください。原文に忠実に転記することが最優先です。
  ※ Markdown記法の指示：
  - 見出しは ## または ### を使用
  - 箇条書きは - または 1. を使用
  - 段落は空行で区切る
  - 日時や場所などの重要情報は **太字** で強調
  - 改行を適切に保持

**tags**: 関連キーワード3-5個（配列）

**visibility**:
- public: 地域全体に公開してOKな情報
- members-only: 会員限定（デフォルト）
- board-only: 役員のみ

**source**: この記事の出典（例：関ヶ谷だより、会報ふれあい）

**attachments**: PDFへのリンクが必要な場合のみ（基本的には空配列）

3. 特殊な扱い：

**合同会議の報告・決定事項（「合同会議で決まったこと」「合同会議のハイライト」など）**:
- 1つの見出しの下に、決定事項や報告が箇条書き・短い段落で並ぶ欄は、**欄全体で1つの記事**にする。項目（一行）ごとに記事を作らない
- title は紙面の見出しをそのまま使う（例：「10月合同会議で決まったこと」）
- content は紙面の順に、**全項目**を箇条書きで書く（省略しない。項目の中の小見出しは **太字** にする）
- category は admin、priority は low（全会員が必ず確認すべき決定が含まれるときだけ medium）
- 欄に含めた項目は、別に個別記事を作らない。ただし同じ話題に**説明文付きの独立した記事**（3行以上の本文がある囲み記事）が別にある場合は、その記事だけ個別記事にし、欄の行はそのまま残してよい

**文化欄（俳句・図書など）**:
- category: "culture"
- priority: "low"
- すべて含める（省略しない）

4. 出力形式：
必ずJSON形式で返してください。前後の説明文は不要です。

{
  "articles": [
    {
      "title": "...",
      "category": "event",
      "article_type": "official",
      "priority": "high",
      "deadline": "2026-01-10",
      "headline": "どんど焼き",
      "brief": "1/10どんど焼き開催",
      "summary": "1月10日（土）11時～奥座公園でどんど焼き。お焚き上げ、豚汁振る舞い、餅つき体験",
      "content": "...",
      "tags": ["正月", "イベント", "奥座公園"],
      "visibility": "public",
      "source": "関ヶ谷だより",
      "attachments": []
    }
  ]
}
`;
}

/**
 * レスポンスから記事を解析
 *
 * OpenRouter APIのレスポンステキストからJSON形式の記事データを抽出します。
 *
 * @param responseText - OpenRouter APIからのレスポンステキスト
 * @returns 記事データの配列
 */
function parseArticlesFromResponse(
  responseText: string
): Omit<Article, 'id' | 'newsletter_id' | 'organization_id' | 'created_at' | 'updated_at'>[] {
  // JSONブロックを探す（```json...```またはプレーンJSON）
  const jsonMatch =
    responseText.match(/```json\s*([\s\S]*?)\s*```/) || responseText.match(/\{[\s\S]*\}/);

  if (!jsonMatch) {
    throw new Error('JSONレスポンスが見つかりません');
  }

  const jsonText = jsonMatch[1] || jsonMatch[0];
  const parsed = JSON.parse(jsonText);

  if (!parsed.articles || !Array.isArray(parsed.articles)) {
    throw new Error('記事配列が見つかりません');
  }

  return parsed.articles;
}

/**
 * モック抽出（API未設定時のフォールバック）
 *
 * APIキーが設定されていない場合、モックデータを返します。
 *
 * @returns モック記事データと処理時間
 */
function mockExtractArticles(): ExtractionResult {
  // モックデータから必要なフィールドのみを抽出
  const articles = MOCK_ARTICLES.slice(0, 3).map((a) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id, newsletter_id, organization_id, created_at, updated_at, ...rest } = a;
    return rest;
  });

  return {
    articles,
    processingTime: 2000, // 2秒のシミュレート
  };
}

/**
 * PDFファイルをBase64に変換
 *
 * FileオブジェクトをBase64エンコード文字列に変換します。
 *
 * @param file - PDFファイル
 * @returns Base64エンコード文字列（データURLプレフィックスなし）
 */
export async function convertPDFToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      // data:application/pdf;base64, の部分を除去
      const base64 = (reader.result as string).split(',')[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
