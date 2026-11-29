import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { PDFParse } from 'pdf-parse';
import { normalizeWhitespace } from '../chunking';
import type { SourceDocument } from '../ingest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PDF_DIR = path.resolve(__dirname, '../../knowledge_pdfs');

const PDF_FILES = [
  'OpEd - A Revolution at Our Feet.pdf',
  'Research Paper - Gravitational Reversal Physics.pdf',
  'White Paper - The Development of Localized Gravity Reversal Technology.pdf',
];

const readPdfText = async (fileName: string): Promise<string> => {
  const data = await readFile(path.join(PDF_DIR, fileName));
  const parser = new PDFParse({ data });

  try {
    const result = await parser.getText();
    return normalizeWhitespace(result.text);
  } finally {
    // pdf-parse holds a pdfjs document open; releasing it lets the process exit.
    await parser.destroy();
  }
};

/**
 * Reads the three PDFs straight off disk and returns their plain text.
 * `source_id` is the file name minus the extension, so it is stable across
 * re-runs and we can use it to detect sources we have already ingested.
 */
export const loadPdfDocuments = async (): Promise<SourceDocument[]> => {
  const documents: SourceDocument[] = [];

  for (const fileName of PDF_FILES) {
    const text = await readPdfText(fileName);
    documents.push({
      source: 'pdf',
      source_id: path.basename(fileName, '.pdf'),
      text,
    });
  }

  return documents;
};
