import { randomUUID } from 'node:crypto';
import { jwtDecrypt } from 'jose';

export default async function handler(req, res) {

  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/json');

  function send(status, data) {
    res.statusCode = status;
    res.end(JSON.stringify(data));
  }

  if (req.method !== 'POST') {
    return send(405, { error: 'Método não permitido.' });
  }

  let stage = 'configuracao';

  try {

    const origin = new URL(process.env.SITE_URL).origin;

    if (req.headers.origin !== origin) {
      return send(403, { error: 'Origem não autorizada.' });
    }

    const sessionCookie = (req.headers.cookie || '')
      .split(';')
      .map(value => value.trim())
      .find(value => value.startsWith('__Host-beup-session='))
      ?.slice('__Host-beup-session='.length);

    if (!sessionCookie) {
      return send(401, { error: 'Faça login primeiro.' });
    }

    try {

      const { payload } = await jwtDecrypt(
        sessionCookie,
        Buffer.from(process.env.SESSION_SECRET, 'hex'),
        {
          audience: '__Host-beup-session',
          keyManagementAlgorithms: ['dir'],
          contentEncryptionAlgorithms: ['A256GCM'],
          requiredClaims: ['exp', 'aud']
        }
      );

      if (!payload.data?.token) {
        return send(401, { error: 'Sessão inválida.' });
      }

    } catch {
      return send(401, { error: 'Sessão inválida.' });
    }

    const url = process.env.BEUP_REDIS_KV_REST_API_URL;
    const token = process.env.BEUP_REDIS_KV_REST_API_TOKEN;

    if (!url || !token) {
      throw new Error('Redis não configurado.');
    }

    async function redis(command) {

      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(command)
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        throw new Error('Falha na operação Redis.');
      }

      return data.result;
    }

    const key = `beup:test:${randomUUID()}`;

    stage = 'gravacao';

    const write = await redis([
      'SET', key, 'BEUP_OK', 'EX', 60
    ]);

    stage = 'leitura';

    const read = await redis(['GET', key]);

    stage = 'exclusao';

    const remove = await redis(['DEL', key]);

    const success =
      write === 'OK' &&
      read === 'BEUP_OK' &&
      remove === 1;

    console.log('BEUP REDIS: Teste concluído:', success);

    return send(success ? 200 : 502, {
      connected: success,
      write: write === 'OK',
      read: read === 'BEUP_OK',
      delete: remove === 1
    });

  } catch {

    console.error('BEUP REDIS: Falha na etapa:', stage);

    return send(502, {
      connected: false,
      stage
    });

  }
}