import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../testutil/server.js';

// TEMPORARY: XFF 診斷用，確認後連同 /api/_ipcheck 一起移除（見 PR）
let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

test('/api/_ipcheck：回傳 XFF 原值與 clientIp，且不回傳 cookie／authorization', async () => {
  const r = await srv.get('/api/_ipcheck', {
    headers: {
      'X-Forwarded-For': '1.2.3.4, 5.6.7.8',
      Cookie: 'session=SECRET-COOKIE-123',
      Authorization: 'Bearer SECRET-AUTH-456',
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const text = await r.text();
  assert.ok(!text.includes('SECRET-COOKIE-123'));
  assert.ok(!text.includes('SECRET-AUTH-456'));
  const body = JSON.parse(text);
  assert.deepEqual(Object.keys(body).sort(), [
    'cfConnectingIp', 'clientIp', 'forwarded', 'remoteAddress', 'trueClientIp', 'xForwardedFor', 'xForwardedProto', 'xRealIp',
  ]);
  assert.equal(body.xForwardedFor, '1.2.3.4, 5.6.7.8');
  assert.equal(body.clientIp, '1.2.3.4');
  assert.equal(body.xRealIp, null);
  assert.equal(body.cfConnectingIp, null);
});
