import type { Request, Response, NextFunction } from 'express';
import * as apartmentsService from './apartments.service';
import type { ListApartmentsQuery, SearchApartmentsQuery } from './apartments.schemas';

// ─── GET /api/apartments ─────────────────────────────────────────────────────

export async function listApartments(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await apartmentsService.listApartments(
      req.query as unknown as ListApartmentsQuery,
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
}

// ─── GET /api/apartments/search?q= ───────────────────────────────────────────

export async function searchApartments(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await apartmentsService.searchApartments(
      req.query as unknown as SearchApartmentsQuery,
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
}

// ─── GET /api/apartments/:id ──────────────────────────────────────────────────

export async function getApartmentById(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const result = await apartmentsService.getApartmentById(String(req.params.id));
    res.json(result);
  } catch (err) {
    next(err);
  }
}
