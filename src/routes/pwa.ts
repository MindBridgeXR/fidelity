import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { messages, resolveLanguage } from '../i18n/index.js';
import { page } from '../views/html.js';
import { pageQuerySchema } from './validation.js';

export async function pwaRoutes(app: FastifyInstance, development = false) {
  const require = createRequire(import.meta.url);
  const staticFiles = [
    ['/assets/visit-history.js', new URL('../../public/visit-history.js', import.meta.url)],
    ['/assets/programs.js', new URL('../../public/programs.js', import.meta.url)],
    ['/assets/master.css', new URL('../../public/master.css', import.meta.url)],
    ['/assets/rewards.js', new URL('../../public/rewards.js', import.meta.url)],
    ['/assets/billing.js', new URL('../../public/billing.js', import.meta.url)],
    ['/assets/administration.js', new URL('../../public/administration.js', import.meta.url)],
    ['/assets/v2.css', new URL('../../public/v2.css', import.meta.url)],
    ['/assets/enrollment.js', new URL('../../public/enrollment.js', import.meta.url)],
    ['/assets/verification.js', new URL('../../public/verification.js', import.meta.url)],
    ['/assets/enrollment.css', new URL('../../public/enrollment.css', import.meta.url)],
    ['/assets/designer.js', new URL('../../public/designer.js', import.meta.url)],
    ['/assets/loyalty.js', new URL('../../public/loyalty.js', import.meta.url)],
    ['/assets/wallet-status.js', new URL('../../public/wallet-status.js', import.meta.url)],
    ['/assets/designer.css', new URL('../../public/designer.css', import.meta.url)],
    ['/assets/membership.css', new URL('../../public/membership.css', import.meta.url)],
    ['/assets/staff-ui.js', new URL('../../public/staff-ui.js', import.meta.url)],
    ['/assets/staff.css', new URL('../../public/staff.css', import.meta.url)],
    ['/assets/scanner.js', new URL('../../public/scanner.js', import.meta.url)],
    ['/assets/card.js', new URL('../../public/card.js', import.meta.url)],
    ['/assets/html5-qrcode.js', require.resolve('html5-qrcode/html5-qrcode.min.js')],
    ['/staff/sw.js', new URL('../../public/staff-sw.js', import.meta.url)],
  ] as const;
  for (const [path, file] of staticFiles) {
    const script = await readFile(file, 'utf8');
    app.get(path, async (_request, reply) =>
      reply
        .type(path.endsWith('.css') ? 'text/css' : 'text/javascript')
        .header(
          'Cache-Control',
          path === '/staff/sw.js' ? 'no-cache' : development ? 'no-store' : 'public, max-age=3600',
        )
        .send(script),
    );
  }
  const iconSvg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="96" fill="#284638"/><path d="M133 180h196v135c0 58-196 58-196 0Z" fill="#fff"/><path d="M329 198h30c80 0 80 105 0 105h-30M110 385h245M195 98v45M259 90v53" fill="none" stroke="#fff" stroke-width="24" stroke-linecap="round"/></svg>',
  );
  for (const size of [192, 512]) {
    const image = await sharp(iconSvg).resize(size).png().toBuffer();
    app.get(`/assets/staff-icon-${size}.png`, async (_request, reply) =>
      reply.type('image/png').header('Cache-Control', 'public, max-age=86400').send(image),
    );
  }
  app.get('/staff/manifest.webmanifest', async (request, reply) => {
    const lang = resolveLanguage(
      pageQuerySchema.parse(request.query),
      request.headers['accept-language'],
    );
    return reply.type('application/manifest+json').send({
      id: '/staff/',
      name: `${messages[lang].appName} — ${messages[lang].staffArea}`,
      short_name: messages[lang].appName,
      lang,
      dir: lang === 'ar' ? 'rtl' : 'ltr',
      start_url: `/staff/stats?lang=${lang}`,
      scope: '/staff/',
      display: 'standalone',
      background_color: '#f7f6f2',
      theme_color: '#284638',
      icons: [192, 512].map((size) => ({
        src: `/assets/staff-icon-${size}.png`,
        sizes: `${size}x${size}`,
        type: 'image/png',
        purpose: 'any',
      })),
    });
  });
  app.get('/staff/offline', async (request, reply) => {
    const lang = resolveLanguage(
      pageQuerySchema.parse(request.query),
      request.headers['accept-language'],
    );
    const t = messages[lang];
    return reply
      .type('text/html')
      .header('Cache-Control', 'public, max-age=3600')
      .send(
        page(
          t.offlineTitle,
          lang,
          `<section class="error-page"><h1>${t.offlineTitle}</h1><p>${t.offlineIntro}</p><a href="/staff/scan?lang=${lang}">${t.reopenScanner}</a></section>`,
        ),
      );
  });
}
