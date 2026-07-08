import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../lib/errors.js';

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        message: err.message,
        statusCode: err.statusCode,
        ...(err as any).details ? { details: (err as any).details } : {},
      },
    });
    return;
  }

  // Log unexpected errors
  console.error('[Unhandled Error]', err);

  res.status(500).json({
    error: {
      message: 'An unexpected internal error occurred.',
      statusCode: 500,
    },
  });
}
