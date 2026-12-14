import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { readVocabulary } from '../client/src/vocabulary/vocabulary.ts';

const dataFile = new URL('../client/src/app/pronunciation-recordings.json', import.meta.url);
const wordFile = new URL('../client/public/gre-words1300.csv', import.meta.url);
const wiktionary = 'https://en.wiktionary.org/w/api.php';
const commons = 'https://commons.wikimedia.org/w/api.php';
const accents = ['us', 'uk', 'au', 'ca'];
const licenses = new Set(['CC0', 'CC BY 3.0', 'CC BY 4.0', 'CC BY-SA 3.0', 'CC BY-SA 4.0']);
const batchSize = 40;
const start = process.argv[2] === undefined ? 0 : Number(process.argv[2]);
if (!Number.isSafeInteger(start) || start < 0) throw new Error('Provide a valid starting offset.');
const saved = JSON.parse(await readFile(dataFile, 'utf8'));
const recordings = new Map(Object.entries(saved));

const nextRequest = new Map();

async function query(api, params, retry = true) {
  const url = new URL(api);
  url.search = new URLSearchParams({ action: 'query', formatversion: '2', format: 'json', maxlag: '5', ...params });
  const delay = Math.max(0, (nextRequest.get(api) ?? 0) - Date.now());
  if (delay) await setTimeout(delay);
  nextRequest.set(api, Date.now() + 7000);
  let response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(20_000),
      headers: { 'User-Agent': 'LexiStep/1.0 (English pronunciation catalog for the bundled vocabulary)' },
    });
  } catch (error) {
    if (retry) return query(api, params, false);
    throw error;
  }
  if ((response.status === 429 || response.status === 503) && retry) {
    const header = response.headers.get('Retry-After');
    const seconds = Number(header);
    const wait = !header ? 60_000 : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    nextRequest.set(api, Date.now() + Math.max(30_000, Number.isFinite(wait) ? wait : 60_000));
    console.log(`Waiting for ${url.hostname} to lift its rate limit`);
    return query(api, params, false);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url.hostname}`);
  const result = await response.json();
  if (result.error) throw new Error(result.error.info);
  return result;
}

function normalize(text) {
  return text.toLowerCase().replace(/_/g, ' ').trim().replace(/[ -]+/g, ' ');
}

function candidate(title, term) {
  const regional = /^File:En[_-](us|uk|au|ca)[_-](.+)\.(?:ogg|oga|wav|mp3)$/i.exec(title);
  if (regional && normalize(regional[2]) === normalize(term)) {
    const accent = regional[1].toLowerCase();
    return { title, accent, priority: accents.indexOf(accent) };
  }
  const linguaLibre = /^File:LL-Q1860 \(eng\)-[^-]+-(.+)\.wav$/i.exec(title);
  if (linguaLibre && normalize(linguaLibre[1]) === normalize(term)) return { title, accent: '', priority: accents.length };
}

function credits(entry) {
  const metadata = entry?.extmetadata;
  const license = metadata?.LicenseShortName?.value;
  const artist = metadata?.Artist?.value
    ?.replace(/<\/li>/gi, ' · ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').replace(/(?: ·)+ *$/, '').trim();
  if (!licenses.has(license) || !artist || artist.length > 200) return;
  const media = URL.parse(entry.url);
  const source = URL.parse(entry.descriptionshorturl);
  const licenseUrl = URL.parse(metadata.LicenseUrl?.value);
  if (media?.origin !== 'https://upload.wikimedia.org' || !media.pathname.startsWith('/wikipedia/commons/') ||
      source?.origin !== 'https://commons.wikimedia.org' || licenseUrl?.hostname !== 'creativecommons.org') return;
  licenseUrl.protocol = 'https:';
  return [media.pathname, source.pathname, artist, license, licenseUrl.pathname];
}

const terms = readVocabulary(await readFile(wordFile, 'utf8')).map((word) => word.id);
for (let i = start; i < terms.length; i += batchSize) {
  console.log(`Checking words starting at offset ${i}`);
  const batch = terms.slice(i, i + batchSize);
  const images = new Map();
  let next = {};
  do {
    const data = await query(wiktionary, { prop: 'images', titles: batch.join('|'), imlimit: '500', redirects: '1', ...next });
    for (const page of data.query.pages) {
      const existing = images.get(page.title) ?? [];
      existing.push(...(page.images ?? []));
      images.set(page.title, existing);
    }
    next = data.continue;
  } while (next);

  const candidates = new Map(batch.map((term) => {
    const files = [...(images.get(term) ?? []), ...(images.get(term[0].toUpperCase() + term.slice(1)) ?? [])];
    const matches = files.map((file) => candidate(file.title, term)).filter(Boolean).sort((a, b) => a.priority - b.priority);
    return [term, matches.slice(0, 3)];
  }));
  const titles = [...new Set([...candidates.values()].flatMap((items) => items.map(({ title }) => title)))];
  const files = new Map();
  for (let j = 0; j < titles.length; j += batchSize) {
    const details = await query(commons, {
      prop: 'imageinfo', titles: titles.slice(j, j + batchSize).join('|'),
      iiprop: 'url|extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl',
    });
    for (const page of details.query.pages) {
      const record = credits(page.imageinfo?.[0]);
      if (record) files.set(page.title, record);
    }
  }
  for (const [term, matches] of candidates) {
    const match = matches.find(({ title }) => files.has(title));
    if (match) recordings.set(term, [...files.get(match.title), match.accent]);
  }
  const rows = [...recordings].sort(([a], [b]) => a.localeCompare(b));
  await writeFile(dataFile, `{\n${rows.map(([term, data]) => `  ${JSON.stringify(term)}: ${JSON.stringify(data)}`).join(',\n')}\n}\n`);
}

console.log(`Indexed ${recordings.size} of ${terms.length} terms`);
