import type { FastifyInstance } from 'fastify';
import { resolveLanguage } from '../i18n/index.js';
import { servicePage } from '../views/service.js';
import { pageQuerySchema } from './validation.js';

export function publicServiceRoutes(app: FastifyInstance) {
  for (const path of ['/', '/about', '/privacy']) {
    app.get(path, async (request, reply) => {
      const lang = resolveLanguage(
        pageQuerySchema.parse(request.query),
        request.headers['accept-language'],
      );
      return reply.type('text/html').send(servicePage(lang, path === '/privacy'));
    });
  }
}
