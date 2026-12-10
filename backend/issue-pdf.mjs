import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getSubmissionFile } from './submission-files.mjs';
import { runMediaJob } from './media-jobs.mjs';

const SCRIPT = fileURLToPath(new URL('./render_issue_pdf.py', import.meta.url));
const maxPdfBytes = 64 * 1024 * 1024;
const maxDocuments = 20;

// Stored names of editor PDFs whose page previews are embedded in the issue text, its updates and contributions.
export function editorPdfReferences(issue) {
  const html = [issue?.bodyHtml, ...(issue?.updates || []).map((item) => item.bodyHtml), ...(issue?.contributions || []).map((item) => item.bodyHtml)].filter((value) => typeof value === 'string').join('\n');
  const names = [];
  for (const match of html.matchAll(/src="\/bbsinfo\/editor-files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/page\/(?:[1-9][0-9]?|100)\.webp"/g)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  if (names.length > maxDocuments) throw new Error('Zu viele PDF-Dokumente.');
  return names;
}

// documents: stored names of verified editor PDFs; their embedded pages are inserted as real pages at their place in the text.
export async function renderIssuePdf(issue, editorImageRoot, submissionRoot = null, documents = []) {
  const linked = {};
  for (const storedName of documents) {
    if (!editorImageRoot) throw new Error('Redaktionsdateien nicht verfügbar.');
    linked[storedName] = (await getSubmissionFile(editorImageRoot, storedName)).path;
  }
  const attachments = [];
  for (const attachment of issue.attachments || []) {
    if (!submissionRoot) throw new Error('Steckbriefspeicher nicht verfügbar.');
    const file = await getSubmissionFile(submissionRoot, attachment.storedName);
    attachments.push({ title: attachment.title, mediaType: attachment.mediaType, path: file.path });
  }
  const payload = JSON.stringify({ issue: { ...issue, attachments, documents: linked }, editorImageRoot });
  return runMediaJob(() => new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', ['-I', SCRIPT], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } });
    const chunks = [];
    let size = 0;
    let processError = null;
    const fail = (message) => {
      processError ||= new Error(message);
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => fail('PDF konnte nicht erstellt werden.'), 45000);
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxPdfBytes) fail('PDF konnte nicht erstellt werden.');
      else chunks.push(chunk);
    });
    child.stdout.once('error', () => fail('PDF konnte nicht erstellt werden.'));
    child.once('error', () => { processError ||= new Error('PDF-Erzeugung nicht verfügbar.'); });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (processError || code !== 0 || size <= 100 || size > maxPdfBytes) reject(processError || new Error('PDF konnte nicht erstellt werden.'));
      else resolve(Buffer.concat(chunks));
    });
    child.stdin.once('error', () => fail('PDF konnte nicht erstellt werden.'));
    try { child.stdin.end(payload); }
    catch { fail('PDF konnte nicht erstellt werden.'); }
  }));
}
