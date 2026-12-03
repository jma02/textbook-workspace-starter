import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultCatalog = fileURLToPath(new URL('../public/exercises.json', import.meta.url));
const exerciseId = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/i;
const targetKinds = new Set(['page', 'chapter', 'exercise', 'section', 'equation', 'figure', 'table', 'algorithm', 'passage']);

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const normalize = value => value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

export function validateCatalog(catalog, { pdfTextPages } = {}) {
  const errors = [];
  const add = (path, message) => errors.push(`${path}: ${message}`);
  if (!record(catalog)) return ['Catalog must be an object.'];

  function text(value, path) {
    if (!nonempty(value)) add(path, 'expected nonempty text');
  }

  const pageCount = catalog.book?.pageCount;
  text(catalog.title, 'title');
  if (!positiveInteger(pageCount)) add('book.pageCount', 'expected a positive integer');
  if (pdfTextPages && pdfTextPages.length !== pageCount) {
    add('book.pageCount', `catalog says ${pageCount}, PDF has ${pdfTextPages.length} physical pages`);
  }

  function pages(item, path) {
    if (!positiveInteger(item.pdfPage) || (positiveInteger(pageCount) && item.pdfPage > pageCount)) {
      add(`${path}.pdfPage`, `expected a physical PDF page from 1 to ${pageCount ?? 'book.pageCount'}`);
    }
    if (item.page !== undefined && !positiveInteger(item.page)) {
      add(`${path}.page`, 'expected a positive printed page number');
    }
  }

  const chapterIds = new Set();
  if (!Array.isArray(catalog.chapters) || catalog.chapters.length === 0) {
    add('chapters', 'expected at least one chapter');
  } else {
    catalog.chapters.forEach((chapter, index) => {
      const path = `chapters[${index}]`;
      if (!record(chapter)) return add(path, 'expected a chapter object');
      if (!positiveInteger(chapter.id)) add(`${path}.id`, 'expected a positive chapter ID');
      else if (chapterIds.has(chapter.id)) add(`${path}.id`, `duplicate chapter ID ${chapter.id}`);
      else chapterIds.add(chapter.id);
      text(chapter.title, `${path}.title`);
      pages(chapter, path);
    });
  }

  function readings(items, path, exercise, explicitLater) {
    if (!Array.isArray(items)) return add(path, 'expected an array of textbook targets');
    items.forEach((item, index) => {
      const targetPath = `${path}[${index}]`;
      if (!record(item)) return add(targetPath, 'expected a textbook target object');
      pages(item, targetPath);
      if (!targetKinds.has(item.kind)) {
        add(`${targetPath}.kind`, `expected one of ${[...targetKinds].join(', ')}`);
      }
      text(item.id, `${targetPath}.id`);
      text(item.title, `${targetPath}.title`);
      if (item.later !== undefined && typeof item.later !== 'boolean') {
        add(`${targetPath}.later`, 'expected true or false');
      }
      if (!explicitLater && item.later !== true && item.pdfPage > exercise.pdfPage) {
        add(`${targetPath}.pdfPage`, 'a reading after the exercise belongs in laterCitations or needs later: true');
      }
      if ((explicitLater || item.later === true) && item.pdfPage < exercise.pdfPage) {
        add(`${targetPath}.pdfPage`, 'a later citation cannot point before the exercise');
      }
      if (item.kind === 'passage' || item.anchor !== undefined) text(item.anchor, `${targetPath}.anchor`);
      if (item.heading !== undefined) text(item.heading, `${targetPath}.heading`);
      if (item.offset !== undefined && (!Number.isFinite(item.offset) || item.offset < 0 || item.offset > 1)) {
        add(`${targetPath}.offset`, 'expected a vertical offset between 0 and 1');
      }
      const matchText = item.anchor ?? item.heading;
      const pdfText = pdfTextPages?.[item.pdfPage - 1];
      if (nonempty(matchText) && typeof pdfText === 'string') {
        const needle = normalize(matchText);
        if (!pdfText.split('\n').some(line => normalize(line).includes(needle))) {
          add(targetPath, `cannot find “${matchText}” on PDF page ${item.pdfPage} as one line of text`);
        }
      }
    });
  }

  const exerciseIds = new Set();
  if (!Array.isArray(catalog.exercises) || catalog.exercises.length === 0) {
    add('exercises', 'expected at least one exercise');
  } else {
    catalog.exercises.forEach((exercise, index) => {
      const path = `exercises[${index}]`;
      if (!record(exercise)) return add(path, 'expected an exercise object');
      if (typeof exercise.id !== 'string' || exercise.id.length > 80 || !exerciseId.test(exercise.id)) {
        add(`${path}.id`, 'expected up to 80 letters, digits, dots, or hyphens, with letters or digits between separators');
      } else if (exerciseIds.has(exercise.id.toLowerCase())) {
        add(`${path}.id`, `duplicate exercise ID ${exercise.id}`);
      } else {
        exerciseIds.add(exercise.id.toLowerCase());
      }
      if (!chapterIds.has(exercise.chapter)) add(`${path}.chapter`, 'expected an ID defined in chapters');
      for (const field of ['title', 'label', 'latex']) text(exercise[field], `${path}.${field}`);
      pages(exercise, path);
      if (!Array.isArray(exercise.figures)) add(`${path}.figures`, 'expected a figures array');
      readings(exercise.references, `${path}.references`, exercise, false);
      if (exercise.laterCitations !== undefined) readings(exercise.laterCitations, `${path}.laterCitations`, exercise, true);
    });
  }

  return errors;
}

export function readPdfText(pdfPath) {
  const result = spawnSync('pdftotext', ['-layout', '-enc', 'UTF-8', resolve(pdfPath), '-'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error?.code === 'ENOENT') {
    throw new Error('Install Poppler’s pdftotext to check targets against a specific PDF.');
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `pdftotext exited with status ${result.status}`);
  const pages = result.stdout.split('\f');
  if (pages.at(-1) === '') pages.pop();
  return pages;
}

function main(args) {
  if (args.includes('--help') || args.length > 2) {
    console.log('Usage: node scripts/validate-data.mjs [catalog.json] [book.pdf]');
    return args.length > 2 ? 1 : 0;
  }
  const [catalogPath = defaultCatalog, pdfPath] = args;
  try {
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
    const errors = validateCatalog(catalog, { pdfTextPages: pdfPath ? readPdfText(pdfPath) : undefined });
    if (errors.length) {
      console.error(errors.join('\n'));
      return 1;
    }
    console.log(`Validated ${catalog.exercises.length} exercises across ${catalog.chapters.length} chapters.`);
    if (pdfPath) console.log('The PDF page count and explicit text anchors match.');
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
