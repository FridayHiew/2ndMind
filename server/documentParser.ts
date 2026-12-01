import path from 'path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { extractImageKnowledge, extractPdfKnowledge, type NoteAttachmentRef } from './gemini.ts';

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB limit per document

export type SupportedFileType = NoteAttachmentRef['fileType'];

export interface ParsedDocumentResult {
  fileType: SupportedFileType;
  normalizedMimeType: string;
  extractedMarkdown: string;
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const PDF_EXTENSIONS = new Set(['.pdf']);
const WORD_EXTENSIONS = new Set(['.docx', '.doc']);
const PPT_EXTENSIONS = new Set(['.pptx', '.ppt']);
const MD_EXTENSIONS = new Set(['.md', '.markdown']);
const TEXT_EXTENSIONS = new Set(['.txt']);

export function detectSupportedFileType(
  fileName: string,
  mimeType = ''
): { fileType: SupportedFileType; normalizedMimeType: string } | null {
  const ext = path.extname(fileName).toLowerCase();
  const mime = mimeType.toLowerCase();

  if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith('image/')) {
    const resolvedMime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
        ? 'image/webp'
        : ext === '.gif'
        ? 'image/gif'
        : 'image/jpeg';
    return { fileType: 'image', normalizedMimeType: mime.startsWith('image/') ? mime : resolvedMime };
  }

  if (PDF_EXTENSIONS.has(ext) || mime === 'application/pdf') {
    return {
      fileType: 'pdf',
      normalizedMimeType: 'application/pdf',
    };
  }

  if (
    WORD_EXTENSIONS.has(ext) ||
    mime.includes('wordprocessingml.document') ||
    mime === 'application/msword'
  ) {
    return {
      fileType: 'word',
      normalizedMimeType:
        ext === '.doc'
          ? 'application/msword'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }

  if (
    PPT_EXTENSIONS.has(ext) ||
    mime.includes('presentationml.presentation') ||
    mime === 'application/vnd.ms-powerpoint'
  ) {
    return {
      fileType: 'ppt',
      normalizedMimeType:
        ext === '.ppt'
          ? 'application/vnd.ms-powerpoint'
          : 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    };
  }

  if (MD_EXTENSIONS.has(ext) || mime === 'text/markdown') {
    return { fileType: 'md', normalizedMimeType: 'text/markdown' };
  }

  if (TEXT_EXTENSIONS.has(ext) || mime === 'text/plain') {
    return { fileType: 'text', normalizedMimeType: 'text/plain' };
  }

  return null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function extractXmlTextParagraphs(xml: string): string[] {
  const paragraphMatches = xml.match(/<a:p\b[\s\S]*?<\/a:p>/g) || [xml];
  const lines: string[] = [];

  for (const para of paragraphMatches) {
    const runs = para.match(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g) || [];
    if (runs.length === 0) continue;
    const joined = runs
      .map((r) => {
        const inner = r.replace(/^<a:t(?:\s[^>]*)?>/, '').replace(/<\/a:t>$/, '');
        return decodeXmlEntities(inner);
      })
      .join('')
      .replace(/\s+/g, ' ')
      .trim();

    if (joined) {
      lines.push(joined);
    }
  }

  return lines;
}

async function parsePptxBuffer(buffer: Buffer, fileName: string): Promise<string> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const slideFiles = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const numA = Number.parseInt(a.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
        const numB = Number.parseInt(b.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
        return numA - numB;
      });

    if (slideFiles.length === 0) {
      return extractFallbackPrintableText(buffer, fileName);
    }

    const sections: string[] = [];
    for (let i = 0; i < slideFiles.length; i++) {
      const slidePath = slideFiles[i];
      const slideNum = Number.parseInt(slidePath.match(/slide(\d+)\.xml/i)?.[1] || String(i + 1), 10);
      const xml = await zip.files[slidePath].async('string');
      const lines = extractXmlTextParagraphs(xml);

      // Also check for speaker notes
      const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
      let notesLines: string[] = [];
      if (zip.files[notesPath]) {
        const notesXml = await zip.files[notesPath].async('string');
        notesLines = extractXmlTextParagraphs(notesXml).filter((l) => !/^\d+$/.test(l));
      }

      if (lines.length === 0 && notesLines.length === 0) continue;

      const heading = lines[0] ? `#### Slide ${slideNum}: ${lines[0]}` : `#### Slide ${slideNum}`;
      const bullets = lines.slice(1).map((line) => `- ${line}`);
      const notesBlock =
        notesLines.length > 0 ? `\n*Speaker Notes:* ${notesLines.join(' ')}` : '';

      sections.push([heading, ...bullets].join('\n') + notesBlock);
    }

    return sections.join('\n\n') || `*(Presentation ${fileName} contained no extractable slide text)*`;
  } catch {
    return extractFallbackPrintableText(buffer, fileName);
  }
}

function extractFallbackPrintableText(buffer: Buffer, fileName: string): string {
  const raw = buffer.toString('utf8');
  const runs = raw.match(/[\x20-\x7E\n\r\t]{6,}/g) || [];
  const cleaned = runs
    .map((s) => s.trim())
    .filter((s) => s.length >= 6 && !/^[A-Za-z0-9+/=]{40,}$/.test(s))
    .join('\n')
    .slice(0, 45000);
  return cleaned || `*(Attached file: ${fileName})*`;
}

export async function parseDocumentBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType = ''
): Promise<ParsedDocumentResult> {
  if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error('File exceeds the 15 MB per-document limit.');
  }

  const detected = detectSupportedFileType(fileName, mimeType);
  if (!detected) {
    throw new Error(
      'Unsupported file format. Allowed formats: PDF (.pdf), Images (.png, .jpg, .webp, .gif), Word (.docx, .doc), PowerPoint (.pptx, .ppt), Text (.txt), and Markdown (.md).'
    );
  }

  const { fileType, normalizedMimeType } = detected;

  if (fileType === 'md' || fileType === 'text') {
    const text = buffer.toString('utf-8').replace(/\r\n/g, '\n').trim();
    return {
      fileType,
      normalizedMimeType,
      extractedMarkdown: text.slice(0, 80000) || `*(Empty ${fileType.toUpperCase()} file: ${fileName})*`,
    };
  }

  if (fileType === 'pdf') {
    try {
      const pdfKnowledge = await extractPdfKnowledge(buffer, fileName);
      return {
        fileType: 'pdf',
        normalizedMimeType,
        extractedMarkdown: pdfKnowledge.slice(0, 80000),
      };
    } catch {
      return {
        fileType: 'pdf',
        normalizedMimeType,
        extractedMarkdown: extractFallbackPrintableText(buffer, fileName),
      };
    }
  }

  if (fileType === 'word') {
    try {
      const result = await mammoth.extractRawText({ buffer });
      const text = (result.value || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      return {
        fileType,
        normalizedMimeType,
        extractedMarkdown:
          text.slice(0, 80000) || extractFallbackPrintableText(buffer, fileName),
      };
    } catch {
      return {
        fileType,
        normalizedMimeType,
        extractedMarkdown: extractFallbackPrintableText(buffer, fileName),
      };
    }
  }

  if (fileType === 'ppt') {
    const pptMarkdown = await parsePptxBuffer(buffer, fileName);
    return {
      fileType,
      normalizedMimeType,
      extractedMarkdown: pptMarkdown.slice(0, 80000),
    };
  }

  // Image file -> Gemini 3.1 Flash Lite multimodal OCR + visual description
  const imageKnowledge = await extractImageKnowledge(buffer, normalizedMimeType, fileName);
  return {
    fileType: 'image',
    normalizedMimeType,
    extractedMarkdown: imageKnowledge.slice(0, 40000),
  };
}
