const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { apply, applyResetCode, applyFcm } = require('../scripts/applyLiveEnv');

const ENV = { LIVEKIT_URL: 'wss://demo.livekit.cloud/', LIVEKIT_API_KEY: 'APIdemo', LIVEKIT_API_SECRET: 'demoSecret123', LIVE_AUDIENCE: 'all' };
const make = (text) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'live-env-')), '.env'); fs.writeFileSync(f, text); return f; };
const ok = async () => {};

test('live env: updates only its own lines, once, with a private backup', async () => {
  const original = 'PORT=3000\nJWT_SECRET=a=b\nLIVEKIT_URL=old\nLIVE_TRIAL_USERS=0100\n# note';
  const file = make(original);
  assert.equal(await apply({ env: ENV, file, check: ok }), 'updated');
  assert.equal(fs.readFileSync(file, 'utf8'), 'PORT=3000\nJWT_SECRET=a=b\nLIVE_TRIAL_USERS=0100\n# note\nLIVEKIT_URL=https://demo.livekit.cloud\nLIVEKIT_PUBLIC_URL=wss://demo.livekit.cloud\nLIVEKIT_API_KEY=APIdemo\nLIVEKIT_API_SECRET=demoSecret123\nLIVE_AUDIENCE=all\n');
  assert.equal(fs.readFileSync(`${file}.before-live.env`, 'utf8'), original);
  assert.equal(fs.statSync(`${file}.before-live.env`).mode & 0o777, 0o600);
  assert.equal(await apply({ env: ENV, file, check: ok }), 'unchanged');
});

test('live env: missing, malformed or rejected values change nothing', async () => {
  const file = make('PORT=3000\n');
  assert.equal(await apply({ env: { LIVE_AUDIENCE: 'all' }, file, check: ok }), 'skipped');
  for (const bad of [{ LIVE_AUDIENCE: 'x' }, { LIVEKIT_API_SECRET: '' }, { LIVEKIT_API_SECRET: 'x\nLIVE_AUDIENCE=all' }, { LIVEKIT_URL: 'bad host' }]) {
    assert.equal(await apply({ env: { ...ENV, ...bad }, file, check: ok }), 'incomplete');
  }
  assert.equal(await apply({ env: ENV, file, check: async () => { throw new Error('401'); } }), 'rejected');
  assert.equal(fs.readFileSync(file, 'utf8'), 'PORT=3000\n');
});

test('reset code: normalized, independent of the live settings, never shortened', () => {
  const file = make('PORT=3000\nPASSWORD_RESET_CODE=1\n');
  assert.equal(applyResetCode({ env: {}, file }), 'skipped');
  assert.equal(applyResetCode({ env: { PASSWORD_RESET_CODE: '1111 22' }, file }), 'too short');
  assert.equal(applyResetCode({ env: { PASSWORD_RESET_CODE: '1111 | 2222 | 3333' }, file }), 'updated');
  assert.equal(fs.readFileSync(file, 'utf8'), 'PORT=3000\nPASSWORD_RESET_CODE=1111,2222,3333\n');
  assert.equal(applyResetCode({ env: { PASSWORD_RESET_CODE: '1111,2222,3333' }, file }), 'unchanged');
});

test('firebase key: one valid line or no change at all', () => {
  const file = make('PORT=3000\n');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
  const good = b64({ project_id: 'demo', client_email: 'a@demo.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n' });
  assert.equal(applyFcm({ env: {}, file }), 'skipped');
  for (const bad of ['{}', b64({}), b64({ project_id: 'demo' }), `${good}\nX=1`]) assert.equal(applyFcm({ env: { FCM_SERVICE_ACCOUNT_B64: bad }, file }), 'invalid');
  assert.equal(fs.readFileSync(file, 'utf8'), 'PORT=3000\n');
  assert.equal(applyFcm({ env: { FCM_SERVICE_ACCOUNT_B64: good }, file }), 'updated');
  assert.equal(fs.readFileSync(file, 'utf8'), `PORT=3000\nFCM_SERVICE_ACCOUNT_B64=${good}\n`);
  assert.equal(applyFcm({ env: { FCM_SERVICE_ACCOUNT_B64: good }, file }), 'unchanged');
});
