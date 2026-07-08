/**
 * NYC PLUTO Import Pipeline
 *
 * Fetches the full PLUTO dataset from NYC Open Data via the SODA API
 * (dataset ID: 64uk-42ks) in paginated batches, then inserts residential
 * buildings into the Apartment table using createMany + skipDuplicates.
 *
 * Strategy:
 *  - SODA API pages of 50,000 rows each (max allowed without auth)
 *  - Filters to residential land uses (LandUse 01–04) client-side
 *  - Normalizes addresses to Title Case
 *  - Generates URL-safe slugs for deduplication
 *  - DB batch inserts of 1,000 rows
 *  - Logs errors to data/import-errors.log
 *  - Idempotent: safe to re-run (skipDuplicates)
 *
 * Usage: npm run import:nyc
 */

import 'dotenv/config';
import * as https from 'https';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { parse } from 'csv-parse/sync';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';

// ─── Configuration ────────────────────────────────────────────────────────────

const DATASET_ID = '64uk-42ks';
const PAGE_SIZE = 10_000;   // SODA API max per page without auth token
const DB_BATCH_SIZE = 1_000;
const DATA_DIR = path.join(process.cwd(), 'data');
const ERROR_LOG_PATH = path.join(DATA_DIR, 'import-errors.log');

// Only residential / mixed-use
const RESIDENTIAL_LAND_USES = new Set(['01', '02', '03', '04', '1', '2', '3', '4']);

const BOROUGH_MAP: Record<string, string> = {
  MN: 'Manhattan',
  BX: 'Bronx',
  BK: 'Brooklyn',
  QN: 'Queens',
  SI: 'Staten Island',
  // Also handle numeric PLUTO borocodes
  '1': 'Manhattan',
  '2': 'Bronx',
  '3': 'Brooklyn',
  '4': 'Queens',
  '5': 'Staten Island',
};

// Map numeric borough codes to letter abbreviations
const BORO_NUM_TO_CODE: Record<string, string> = {
  '1': 'MN',
  '2': 'BX',
  '3': 'BK',
  '4': 'QN',
  '5': 'SI',
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toTitleCase(str: string): string {
  return str
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function generateSlug(street: string, borough: string): string {
  return [street, borough]
    .join(' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .trim();
}

function safeFloat(val: string | undefined | null): number | null {
  if (!val) return null;
  const n = parseFloat(val);
  return isNaN(n) || n === 0 ? null : n;
}

function safePositiveInt(val: string | undefined | null): number | null {
  if (!val) return null;
  const n = parseInt(val, 10);
  return isNaN(n) || n <= 0 ? null : n;
}

// ─── HTTP Fetch ───────────────────────────────────────────────────────────────

function fetchPage(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const doGet = (getUrl: string, redirectCount = 0) => {
      if (redirectCount > 5) return reject(new Error('Too many redirects'));

      const protocol: typeof https = getUrl.startsWith('https') ? https : http as any;
      const req = protocol.get(getUrl, {
        headers: {
          'User-Agent': 'StreetReview-Importer/1.0',
          'Accept': 'text/csv',
        }
      }, (res) => {
        // Follow redirects
        if ([301, 302, 307, 308].includes(res.statusCode!) && res.headers.location) {
          return doGet(res.headers.location, redirectCount + 1);
        }

        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode} fetching ${getUrl}`));
        }

        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
        res.on('error', reject);
      });

      req.on('error', reject);
      req.setTimeout(120_000, () => {
        req.destroy(new Error('Request timeout after 120s'));
      });
    };

    doGet(url);
  });
}

// ─── Parse CSV Page ───────────────────────────────────────────────────────────

function parseCsvPage(csvText: string): Record<string, string>[] {
  try {
    return parse(csvText, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
      relax_quotes: true,
    }) as Record<string, string>[];
  } catch {
    return [];
  }
}

// ─── Transform a PLUTO record → Apartment shape ───────────────────────────────

function transformRecord(
  raw: Record<string, string>,
  seenSlugs: Set<string>,
): Prisma.ApartmentCreateManyInput | null {
  // Normalize all keys to lowercase for consistency across PLUTO versions
  const r: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    r[k.trim().toLowerCase()] = (v ?? '').trim();
  }

  const address = r['address'] || r['addr'] || '';
  if (!address) return null;

  // Borough — try letter code first, then numeric
  let boroughCode = (r['borough'] || '').toUpperCase();
  if (BORO_NUM_TO_CODE[boroughCode]) {
    boroughCode = BORO_NUM_TO_CODE[boroughCode];
  }

  const boroughFull = BOROUGH_MAP[boroughCode] || null;
  if (!boroughFull) return null;

  // Land use filter — only residential
  const landUse = r['landuse']?.replace(/^0+/, '') || '';
  if (landUse && !RESIDENTIAL_LAND_USES.has(landUse) && !RESIDENTIAL_LAND_USES.has(r['landuse'] || '')) {
    return null;
  }

  const street = toTitleCase(address);
  const slug = generateSlug(street, boroughFull);

  if (seenSlugs.has(slug)) return null;
  seenSlugs.add(slug);

  const zipCode = r['postcode'] || r['zipcode'] || r['zip'] || null;
  const lat = safeFloat(r['latitude'] || r['lat']);
  const lng = safeFloat(r['longitude'] || r['lng'] || r['lon']);

  // Floors — PLUTO uses decimal (e.g. "3.0")
  const floorsRaw = r['numfloors'] || r['floors'] || '';
  const floors = floorsRaw ? Math.round(parseFloat(floorsRaw)) || null : null;

  const units = safePositiveInt(r['unitsres'] || r['units_res'] || r['units'] || '');
  const yearBuilt = safePositiveInt(r['yearbuilt'] || r['year_built'] || '');
  const validYear = yearBuilt && yearBuilt > 1700 && yearBuilt <= new Date().getFullYear()
    ? yearBuilt : null;

  const ntaRaw = r['ntaname'] || r['nta_name'] || r['neighborhood'] || '';
  const neighborhood = ntaRaw ? toTitleCase(ntaRaw) : null;

  const description = neighborhood
    ? `A residential building at ${street} in the ${neighborhood} neighborhood of ${boroughFull}.`
    : `A residential building at ${street} in ${boroughFull}, New York City.`;

  return {
    slug,
    name: null,
    street,
    city: 'New York',
    state: 'NY',
    zipCode: zipCode || null,
    borough: boroughFull,
    boroughCode,
    latitude: lat,
    longitude: lng,
    neighborhood,
    description,
    floors: floors && floors > 0 ? floors : null,
    units,
    yearBuilt: validYear,
  };
}

// ─── Flush a DB batch ─────────────────────────────────────────────────────────

async function flushBatch(
  batch: Prisma.ApartmentCreateManyInput[],
  errorLog: fs.WriteStream,
): Promise<{ inserted: number; skipped: number; failed: number }> {
  if (batch.length === 0) return { inserted: 0, skipped: 0, failed: 0 };

  try {
    const result = await prisma.apartment.createMany({
      data: batch,
      skipDuplicates: true,
    });
    return {
      inserted: result.count,
      skipped: batch.length - result.count,
      failed: 0,
    };
  } catch (err) {
    errorLog.write(`[BATCH ERROR] ${(err as Error).message}\n`);
    return { inserted: 0, skipped: 0, failed: batch.length };
  }
}

// ─── pg_trgm indexes for fast ILIKE search ────────────────────────────────────

async function setupSearchIndexes(): Promise<void> {
  console.log('\n🔍 Setting up trigram search indexes for fast partial matching…');
  try {
    await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS pg_trgm;`);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS apt_street_trgm
       ON "Apartment" USING GIN (street gin_trgm_ops);`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS apt_neighborhood_trgm
       ON "Apartment" USING GIN (neighborhood gin_trgm_ops);`
    );
    console.log('✓ Trigram indexes ready (street, neighborhood)\n');
  } catch (err) {
    console.warn('⚠  Trigram indexes skipped:', (err as Error).message, '\n');
  }
}

// ─── Main import loop ─────────────────────────────────────────────────────────

async function main() {
  console.log('\n╔══════════════════════════════════════════════════════╗');
  console.log('║   Street Review — NYC PLUTO Import Pipeline          ║');
  console.log('║   All 5 Boroughs | Residential Buildings Only        ║');
  console.log('╚══════════════════════════════════════════════════════╝\n');

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const errorLog = fs.createWriteStream(ERROR_LOG_PATH, { flags: 'w' });
  errorLog.write(`Import started: ${new Date().toISOString()}\n\n`);

  let totalProcessed = 0;
  let totalInserted = 0;
  let totalSkipped = 0;
  let totalFailed = 0;

  const seenSlugs = new Set<string>();

  let offset = 0;
  let pageNum = 0;
  let hasMore = true;

  while (hasMore) {
    pageNum++;
    const url =
      `https://data.cityofnewyork.us/resource/${DATASET_ID}.csv` +
      `?$limit=${PAGE_SIZE}&$offset=${offset}`;

    console.log(`📄 Fetching page ${pageNum} (offset ${offset.toLocaleString()})…`);

    let csvText: string;
    try {
      csvText = await fetchPage(url);
    } catch (err) {
      console.error(`  ✗ Failed to fetch page ${pageNum}: ${(err as Error).message}`);
      errorLog.write(`[PAGE ${pageNum} ERROR] ${(err as Error).message}\n`);
      break;
    }

    const records = parseCsvPage(csvText);
    console.log(`  Parsed ${records.length.toLocaleString()} rows from page ${pageNum}`);

    if (records.length === 0) {
      hasMore = false;
      break;
    }

    // Transform + filter
    const batch: Prisma.ApartmentCreateManyInput[] = [];

    for (const raw of records) {
      totalProcessed++;
      const transformed = transformRecord(raw, seenSlugs);
      if (!transformed) {
        totalSkipped++;
        continue;
      }
      batch.push(transformed);

      // Flush DB batch
      if (batch.length >= DB_BATCH_SIZE) {
        const result = await flushBatch(batch.splice(0, DB_BATCH_SIZE), errorLog);
        totalInserted += result.inserted;
        totalSkipped += result.skipped;
        totalFailed += result.failed;
      }
    }

    // Flush remainder
    if (batch.length > 0) {
      const result = await flushBatch(batch, errorLog);
      totalInserted += result.inserted;
      totalSkipped += result.skipped;
      totalFailed += result.failed;
    }

    console.log(
      `  ✓ Page ${pageNum} done | DB inserted so far: ${totalInserted.toLocaleString()} | Skipped: ${totalSkipped.toLocaleString()}`
    );

    // If this page was smaller than PAGE_SIZE, we've reached the end
    if (records.length < PAGE_SIZE) {
      hasMore = false;
    } else {
      offset += PAGE_SIZE;
      // Brief pause between pages to be a good API citizen
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  errorLog.end();

  console.log('\n══════════════════════════════════════════════════════');
  console.log('  NYC PLUTO Import Complete');
  console.log('══════════════════════════════════════════════════════');
  console.log(`  Pages fetched  : ${pageNum}`);
  console.log(`  Rows processed : ${totalProcessed.toLocaleString()}`);
  console.log(`  Rows inserted  : ${totalInserted.toLocaleString()}`);
  console.log(`  Rows skipped   : ${totalSkipped.toLocaleString()}`);
  console.log(`  Rows failed    : ${totalFailed}`);
  console.log(`  Error log      : ${ERROR_LOG_PATH}`);
  console.log('══════════════════════════════════════════════════════\n');

  // Add trigram indexes
  await setupSearchIndexes();

  // Final count
  const count = await prisma.apartment.count();
  console.log(`🏙  Database now contains ${count.toLocaleString()} apartment records.\n`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('\n❌ Import failed:', err);
  process.exit(1);
});
