/**
 * RFC 7807 problem+json errors for the admin API (docs/admin-panel.md §4). Routes throw {@link Problem};
 * the error handler (registered in index.ts) renders it as `application/problem+json`. Unexpected errors
 * become a generic 500 with no leaked internals (logged separately).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { logger } from '@budget/shared';

export class Problem extends Error {
  constructor(
    public status: number,
    public title: string,
    public detail?: string,
  ) {
    super(detail ?? title);
    this.name = 'Problem';
  }
}

export const badRequest = (detail?: string): Problem => new Problem(400, 'Bad Request', detail);
export const unauthorized = (detail?: string): Problem => new Problem(401, 'Unauthorized', detail);
export const forbidden = (detail?: string): Problem => new Problem(403, 'Forbidden', detail);
export const notFound = (detail?: string): Problem => new Problem(404, 'Not Found', detail);
export const tooManyRequests = (detail?: string): Problem =>
  new Problem(429, 'Too Many Requests', detail);

/** Wire the problem+json error handler onto a Fastify instance (scoped to the admin plugin). */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: Error, request: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof Problem) {
      return reply
        .code(err.status)
        .type('application/problem+json')
        .send({ type: 'about:blank', title: err.title, status: err.status, detail: err.detail });
    }
    if (err instanceof ZodError) {
      return reply.code(400).type('application/problem+json').send({
        type: 'about:blank',
        title: 'Bad Request',
        status: 400,
        detail: 'Validation failed',
        errors: err.issues,
      });
    }
    // Unknown error — log with context, return an opaque 500 (never leak internals to the client).
    logger.error({ err: err.message, url: request.url }, 'admin api error');
    return reply.code(500).type('application/problem+json').send({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
    });
  });
}
