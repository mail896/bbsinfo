import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getSubmissionFile, validateSubmissionRoot } from './submission-files.mjs';
import { countPdfPages, renderPdfPage } from './submission-preview.mjs';

const storedNamePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isWebp = (data) => data.length > 100 && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP';

// Page preview of an editor PDF. Ghostscript renders each page once; the result is kept
// privately next to the original, because the same pages are read in the flow of every reader.
export async function editorPdfPage(root, storedName, page) {
  if (!storedNamePattern.test(storedName) || !Number.isSafeInteger(page) || page < 1 || page > 100) throw new Error('Ungültige PDF-Seite.');
  const file = await getSubmissionFile(root, storedName);
  const cached = join(validateSubmissionRoot(root), `${storedName}.p${page}.webp`);
  try {
    const data = await readFile(cached);
    if (isWebp(data)) return data;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (page > await countPdfPages(file.path)) return null;
  const data = await renderPdfPage(file.path, page);
  const temporary = `${cached}.${randomUUID()}.tmp`;
  await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
  try { await rename(temporary, cached); }
  catch { await unlink(temporary).catch(() => {}); }
  return data;
}
