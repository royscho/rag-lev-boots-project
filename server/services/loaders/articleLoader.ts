import { normalizeWhitespace } from '../chunking';
import type { SourceDocument } from '../ingest';

const BASE_URL =
  'https://gist.githubusercontent.com/JonaCodes/394d01021d1be03c9fe98cd9696f5cf3/raw';

/** Order matters: the article number in the URL is the array index + 1. */
const ARTICLE_IDS = [
  'military-deployment-report',
  'urban-commuting',
  'hover-polo',
  'warehousing',
  'consumer-safety',
];

const fetchArticle = async (
  articleNumber: number,
  articleId: string
): Promise<string> => {
  const url = `${BASE_URL}/article-${articleNumber}_${articleId}.md`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(
      `Failed to fetch article ${articleNumber} (${articleId}): HTTP ${response.status}`
    );
  }

  return normalizeWhitespace(await response.text());
};

export const loadArticleDocuments = async (): Promise<SourceDocument[]> => {
  const documents: SourceDocument[] = [];

  for (const [index, articleId] of ARTICLE_IDS.entries()) {
    const text = await fetchArticle(index + 1, articleId);
    documents.push({
      source: 'article',
      source_id: `article-${articleId}`,
      text,
    });
  }

  return documents;
};
