import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { NotFoundError } from '../../lib/errors';
import type { ListApartmentsQuery, SearchApartmentsQuery } from './apartments.schemas';

// ─── Placeholder AI Insights ─────────────────────────────────────────────────

function buildAiInsights(apartment: {
  street: string;
  neighborhood: string | null;
  borough: string | null;
  yearBuilt: number | null;
  floors: number | null;
  units: number | null;
}) {
  const area = apartment.neighborhood || apartment.borough || 'New York City';
  const age = apartment.yearBuilt
    ? new Date().getFullYear() - apartment.yearBuilt
    : null;

  return {
    summary: age !== null
      ? `This ${age}-year-old building in ${area} has not yet been reviewed on Street Review. Be the first to share your experience.`
      : `This building in ${area} has not yet been reviewed on Street Review. Be the first to share your experience.`,
    scores: {},
    available: false,
  };
}

// ─── Format apartment for a list/search response ─────────────────────────────

function formatListItem(apt: {
  id: string;
  slug: string;
  name: string | null;
  street: string;
  city: string;
  state: string;
  zipCode: string | null;
  borough: string | null;
  boroughCode: string | null;
  latitude: number | null;
  longitude: number | null;
  neighborhood: string | null;
  floors: number | null;
  units: number | null;
  yearBuilt: number | null;
  reviewCount: number;
  avgRating: number | null;
}) {
  return {
    id: apt.id,
    slug: apt.slug,
    name: apt.name ?? null,
    street: apt.street,
    address: apt.street,
    city: apt.city,
    state: apt.state,
    zipCode: apt.zipCode ?? null,
    borough: apt.borough ?? null,
    boroughCode: apt.boroughCode ?? null,
    latitude: apt.latitude ?? null,
    longitude: apt.longitude ?? null,
    neighborhood: apt.neighborhood ?? null,
    floors: apt.floors ?? null,
    units: apt.units ?? null,
    yearBuilt: apt.yearBuilt ?? null,
    reviewCount: apt.reviewCount,
    avgRating: apt.avgRating ?? null,
  };
}

// ─── List Apartments (paginated, sorted, filtered) ───────────────────────────

export async function listApartments(query: ListApartmentsQuery) {
  const { page, limit, sortBy, sortOrder, borough, neighborhood } = query;
  const skip = (page - 1) * limit;

  const where: Prisma.ApartmentWhereInput = {};
  if (borough) {
    where.borough = { contains: borough, mode: 'insensitive' };
  }
  if (neighborhood) {
    where.neighborhood = { contains: neighborhood, mode: 'insensitive' };
  }

  const [apartments, total] = await Promise.all([
    prisma.apartment.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortBy]: sortOrder },
      select: {
        id: true,
        slug: true,
        name: true,
        street: true,
        city: true,
        state: true,
        zipCode: true,
        borough: true,
        boroughCode: true,
        latitude: true,
        longitude: true,
        neighborhood: true,
        floors: true,
        units: true,
        yearBuilt: true,
        reviewCount: true,
        avgRating: true,
      },
    }),
    prisma.apartment.count({ where }),
  ]);

  return {
    data: apartments.map(formatListItem),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

// ─── Search Apartments ────────────────────────────────────────────────────────
// Uses pg_trgm similarity scoring for fuzzy, relevance-ranked results.
// Prefix matches always rank above pure similarity matches.
// Falls back to ILIKE-only mode for zip code queries.

export async function searchApartments(query: SearchApartmentsQuery) {
  const { q, limit } = query;

  // ── Zip code: exact match only ────────────────────────────────────────────
  if (/^\d{5}$/.test(q)) {
    const apartments = await prisma.apartment.findMany({
      where: { zipCode: { equals: q } },
      take: limit,
      orderBy: [{ reviewCount: 'desc' }, { street: 'asc' }],
      select: {
        id: true, slug: true, name: true, street: true, city: true,
        state: true, zipCode: true, borough: true, boroughCode: true,
        latitude: true, longitude: true, neighborhood: true,
        floors: true, units: true, yearBuilt: true, reviewCount: true, avgRating: true,
      },
    });
    return { data: apartments.map(formatListItem), count: apartments.length, query: q };
  }

  // ── Smart tokenization ────────────────────────────────────────────────────
  // If the query starts with a number (house number), split it off:
  // "830 Amsterdam" → streetPrefix="830 Amsterdam", addresslessQ="Amsterdam"
  const houseNumberMatch = q.match(/^(\d+[A-Za-z]?)\s+(.+)$/);
  const streetQuery = q;            // Full query for street matching (includes house num)
  const wordQuery = houseNumberMatch ? houseNumberMatch[2] : q; // Without house number

  // ── Raw SQL with pg_trgm similarity scoring ───────────────────────────────
  // Scoring tiers (DESC):
  //   3 — street starts with the full query (strongest prefix)
  //   2 — street contains a prefix-matching word token  
  //   1 — pg_trgm similarity ≥ 0.1 on any relevant field
  // Within each tier, sort by reviewCount DESC then street ASC.
  const results = await prisma.$queryRaw<Array<{
    id: string; slug: string; name: string | null; street: string;
    city: string; state: string; zipCode: string | null;
    borough: string | null; boroughCode: string | null;
    latitude: number | null; longitude: number | null;
    neighborhood: string | null; floors: number | null;
    units: number | null; yearBuilt: number | null;
    reviewCount: number; avgRating: number | null;
  }>>`
    SELECT
      id, slug, name, street, city, state,
      "zipCode", borough, "boroughCode",
      latitude, longitude, neighborhood,
      floors, units, "yearBuilt", "reviewCount", "avgRating",
      -- Relevance tier: prefix match on full street beats word-level, beats similarity
      CASE
        WHEN street ILIKE ${streetQuery + '%'} THEN 3
        WHEN street ILIKE ${'% ' + wordQuery + '%'} THEN 2
        ELSE 1
      END AS tier,
      GREATEST(
        similarity(street,      ${streetQuery}),
        similarity(street,      ${wordQuery}),
        similarity(COALESCE(neighborhood, ''), ${wordQuery}),
        similarity(COALESCE(borough, ''),      ${wordQuery}),
        similarity(COALESCE(name, ''),         ${wordQuery})
      ) AS sim
    FROM "Apartment"
    WHERE
      street      ILIKE ${'%' + streetQuery + '%'}
      OR street   ILIKE ${'%' + wordQuery + '%'}
      OR neighborhood ILIKE ${'%' + wordQuery + '%'}
      OR borough      ILIKE ${'%' + wordQuery + '%'}
      OR name         ILIKE ${'%' + wordQuery + '%'}
      OR GREATEST(
           similarity(street,                  ${streetQuery}),
           similarity(COALESCE(neighborhood,''),${wordQuery}),
           similarity(COALESCE(borough,''),     ${wordQuery}),
           similarity(COALESCE(name,''),        ${wordQuery})
         ) > 0.15
    ORDER BY
      tier DESC,
      sim  DESC,
      "reviewCount" DESC,
      street ASC
    LIMIT ${limit}
  `;

  return {
    data: results.map((apt) => formatListItem({
      ...apt,
      reviewCount: Number(apt.reviewCount),
      avgRating: apt.avgRating != null ? Number(apt.avgRating) : null,
    })),
    count: results.length,
    query: q,
  };
}

// ─── Get Apartment By ID ──────────────────────────────────────────────────────

export async function getApartmentById(id: string) {
  // Support lookup by cuid OR slug
  const apartment = await prisma.apartment.findFirst({
    where: {
      OR: [{ id }, { slug: id }],
    },
  });

  if (!apartment) {
    throw new NotFoundError('Apartment', id);
  }

  return {
    data: {
      id: apartment.id,
      slug: apartment.slug,
      name: apartment.name ?? null,
      street: apartment.street,
      address: apartment.street,
      city: apartment.city,
      state: apartment.state,
      zipCode: apartment.zipCode ?? null,
      borough: apartment.borough ?? null,
      boroughCode: apartment.boroughCode ?? null,
      latitude: apartment.latitude ?? null,
      longitude: apartment.longitude ?? null,
      neighborhood: apartment.neighborhood ?? null,
      description: apartment.description ?? null,
      floors: apartment.floors ?? null,
      units: apartment.units ?? null,
      yearBuilt: apartment.yearBuilt ?? null,
      reviewCount: apartment.reviewCount,
      avgRating: apartment.avgRating ?? null,
      // Empty collections — populated in future phases
      reviews: [],
      photos: [],
      // Placeholder AI Insights
      aiInsights: buildAiInsights(apartment),
      createdAt: apartment.createdAt,
      updatedAt: apartment.updatedAt,
    },
  };
}
