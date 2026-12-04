/** Mirrors internal/memory/import_docx.go maxDOCXBytes (160 MiB). */
export const DOCX_MAX_BYTES = 160 * 1024 * 1024;

/** Client-side precheck so a wrong or oversized file fails before a long upload. */
export function docxProblem(file: Pick<File, 'name' | 'size'>): string | null {
  if (!/\.docx$/i.test(file.name)) return '仅支持 .docx 文件；.doc / PDF 请先另存为 .docx。';
  if (file.size === 0) return '文件为空。';
  if (file.size > DOCX_MAX_BYTES) return `文件 ${(file.size / 1024 / 1024).toFixed(1)} MB，超过 160 MB 上限，可按篇拆分后分批导入。`;
  return null;
}

/** Book title suggested from the file name: extension removed, separators normalised. */
export function docxTitle(name: string): string {
  return name.replace(/\.docx$/i, '').replace(/[_]+/g, ' ').trim();
}
