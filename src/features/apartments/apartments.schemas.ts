import { z } from 'zod';

// ─── List Apartments ────────────────────────────────────────────────────────

export const listApartmentsSchema = z.object({
  page: z
    .string()
    .optional()
    .default('1')
    .transform(Number)
    .refine((n) => n >= 1, 'page must be >= 1'),

  limit: z
    .string()
    .optional()
    .default('20')
    .transform(Number)
    .refine((n) => n >= 1 && n <= 100, 'limit must be between 1 and 100'),

  sortBy: z
    .enum(['street', 'neighborhood', 'borough', 'yearBuilt', 'floors', 'units', 'createdAt'])
    .optional()
    .default('street'),

  sortOrder: z.enum(['asc', 'desc']).optional().default('asc'),

  borough: z
    .string()
    .optional()
    .transform((v) => (v ? v.trim() : undefined)),

  neighborhood: z
    .string()
    .optional()
    .transform((v) => (v ? v.trim() : undefined)),
});

export type ListApartmentsQuery = z.infer<typeof listApartmentsSchema>;

// ─── Search Apartments ───────────────────────────────────────────────────────

export const searchApartmentsSchema = z.object({
  q: z
    .string()
    .min(1, 'Search query must not be empty')
    .max(200, 'Search query too long')
    .transform((v) => v.trim()),

  limit: z
    .string()
    .optional()
    .default('10')
    .transform(Number)
    .refine((n) => n >= 1 && n <= 50, 'limit must be between 1 and 50'),
});

export type SearchApartmentsQuery = z.infer<typeof searchApartmentsSchema>;

// ─── Get Apartment By ID ─────────────────────────────────────────────────────

export const getApartmentParamsSchema = z.object({
  id: z.string().min(1, 'id must not be empty'),
});

export type GetApartmentParams = z.infer<typeof getApartmentParamsSchema>;
