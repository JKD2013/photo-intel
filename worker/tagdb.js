import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EXIFTOOL, ROOT } from '../shared/config.js';

const db = JSON.parse(readFileSync(path.join(ROOT, 'vendor', 'tagdb.json'), 'utf8'));
if (db.version !== EXIFTOOL.version) throw new Error('Tag database is out of date. Run: npm run setup');
export default db;
