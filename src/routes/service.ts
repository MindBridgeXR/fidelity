import type { FastifyInstance } from 'fastify';
import { resolveLanguage } from '../i18n/index.js';
import { contactPage, servicePage } from '../views/service.js';
import { pageQuerySchema } from './validation.js';

export function publicServiceRoutes(app: FastifyInstance) {
  for (const path of ['/', '/about', '/privacy', '/contact']) {
    app.get(path, async (request, reply) => {
      const lang = resolveLanguage(
        pageQuerySchema.parse(request.query),
        request.headers['accept-language'],
      );
      return reply
        .type('text/html')
        .send(path === '/contact' ? contactPage(lang) : servicePage(lang, path === '/privacy'));
    });
  }
}
