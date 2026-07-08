import { Router } from 'express';
import * as controller from './apartments.controller';
import { validateQuery, validateParams } from '../../middleware/validate';
import {
  listApartmentsSchema,
  searchApartmentsSchema,
  getApartmentParamsSchema,
} from './apartments.schemas';

const router = Router();

/**
 * GET /api/apartments/search?q=chelsea&limit=10
 * Fast partial-match search across address, neighborhood, borough, zip.
 * Must be defined BEFORE the /:id route to avoid "search" being treated as an id.
 */
router.get(
  '/search',
  validateQuery(searchApartmentsSchema),
  controller.searchApartments,
);

/**
 * GET /api/apartments?page=1&limit=20&sortBy=street&sortOrder=asc
 * Paginated, sorted, optionally filtered list of all apartments.
 */
router.get(
  '/',
  validateQuery(listApartmentsSchema),
  controller.listApartments,
);

/**
 * GET /api/apartments/:id
 * Full apartment detail by cuid or slug.
 * Returns: apartment info, empty reviews[], empty photos[], placeholder aiInsights.
 */
router.get(
  '/:id',
  validateParams(getApartmentParamsSchema),
  controller.getApartmentById,
);

export default router;
