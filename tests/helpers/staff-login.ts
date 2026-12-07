import type { FastifyInstance } from 'fastify';

export async function staffLogin(
  app: FastifyInstance,
  email: string,
  password: string,
  remoteAddress = '127.0.0.1',
) {
  const form = await app.inject({ url: '/staff/login', remoteAddress });
  const csrfToken = form.body.match(/name="csrfToken" value="([^"]+)"/)![1]!;
  const csrfCookie = form.cookies.find((cookie) => cookie.name === 'fidelity_login_csrf')!;
  const response = await app.inject({
    method: 'POST',
    remoteAddress,
    url: '/staff/login',
    headers: { cookie: `${csrfCookie.name}=${csrfCookie.value}` },
    payload: { email, password, csrfToken },
  });
  if (response.statusCode !== 303) throw new Error('Test staff login failed');
  const session = response.cookies.find((cookie) => cookie.name === 'fidelity_staff')!;
  const cookie = `${session.name}=${session.value}`;
  const scan = await app.inject({
    url: String(response.headers.location),
    headers: { cookie },
    remoteAddress,
  });
  return { cookie, 'x-csrf-token': scan.body.match(/name="csrfToken" value="([^"]+)"/)![1]! };
}
