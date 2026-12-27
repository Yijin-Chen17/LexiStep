import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// A standalone release can reuse an existing installation's database and SMTP configuration.
export const home = process.env.LEXISTEP_HOME
  ? pathToFileURL(resolve(process.env.LEXISTEP_HOME) + sep)
  : new URL('../', import.meta.url);
export const dataDirectory = new URL('.lexistep/', home);
