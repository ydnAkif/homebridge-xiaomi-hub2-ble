const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const XiaomiCloud = require('../src/xiaomiCloud');

test.afterEach(() => {
  axios.post = originalAxiosPost;
});

const originalAxiosPost = axios.post;

test('battery decodes real cloud history as one unsigned byte without scaling', async () => {
  const cloud = createCloud();
  for (const [raw, expected] of [['["64"]', 100], ['["32"]', 50], ['["0a"]', 10], ['["00"]', 0]]) {
    cloud.getUserDeviceData = async (_did, key) => { assert.equal(key, '4106'); return raw; };
    assert.equal(await cloud.getBattery('sensor'), expected);
  }
  for (const raw of ['garbage', '[]', '["6400"]', '["ff"]', '["gg"]', '[100]', '["64","32"]']) {
    cloud.getUserDeviceData = async () => raw;
    await assert.rejects(cloud.getBattery('sensor'), /battery|Battery/);
  }
});

function createCloud(overrides = {}) {
  return new XiaomiCloud({
    userId: 'user-id',
    ssecurity: 'AA==',
    serviceToken: 'service-token',
    log: { warn() {} },
    requestRetries: 1,
    retryDelay: 0,
    ...overrides,
  });
}

test('decodeBleValue decodes little-endian BLE values', () => {
  const cloud = createCloud();

  assert.equal(cloud.decodeBleValue('["0201"]'), 25.8);
});

test('expired token latches an actionable auth error without retrying', async () => {
  const cloud = createCloud();
  let calls = 0;
  axios.post = async () => { calls++; throw Object.assign(new Error('expired'), { response: { status: 426, data: { message: 'SERVICETOKEN_EXPIRED' } } }); };
  for (let i = 0; i < 2; i++) {
    await assert.rejects(cloud.postWithRetry('https://example.test', {}, '/test'), { code: 'XIAOMI_AUTH_REQUIRED' });
  }
  assert.equal(calls, 1);
});

test('reading timestamps are retained and missing timestamps are rejected', async () => {
  const cloud = createCloud();
  const time = Math.floor(Date.now() / 1000);
  cloud.request = async () => ({ code: 0, result: [{ time, value: '["0201"]' }] });
  assert.equal(await cloud.getTemperature('1'), 25.8);
  assert.equal(cloud.readingTimes.get('1:4100'), time * 1000);
  cloud.request = async () => ({ code: 0, result: [{ value: '["0201"]' }] });
  await assert.rejects(cloud.getTemperature('1'), /timestamp/);
});

test('malformed hexadecimal BLE values are rejected rather than partially parsed', () => {
  const cloud = createCloud();
  for (const value of ['["0g01"]', '["020100"]', '["01"]']) assert.throws(() => cloud.decodeBleValue(value));
});

test('shouldRetryRequestError retries transient failures only', () => {
  const cloud = createCloud();

  assert.equal(cloud.shouldRetryRequestError({ response: { status: 503 } }), true);
  assert.equal(cloud.shouldRetryRequestError({ response: { status: 429 } }), true);
  assert.equal(cloud.shouldRetryRequestError({ code: 'ECONNABORTED' }), true);
  assert.equal(cloud.shouldRetryRequestError({ response: { status: 401 } }), false);
});

test('request retries once and returns parsed response', async () => {
  const warnings = [];
  const cloud = createCloud({
    log: {
      warn(message) {
        warnings.push(message);
      },
    },
  });

  cloud.generateNonce = () => 'nonce';
  cloud.signedNonce = () => 'signed-nonce';
  cloud.generateEncryptedParams = () => ({ _nonce: 'nonce', data: 'encrypted' });
  cloud.decryptRc4 = () => '{"code":0,"result":[{"value":"[\\"0201\\"]"}]}' ;

  let attempts = 0;
  axios.post = async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error('Temporary upstream failure');
      error.response = { status: 503 };
      throw error;
    }

    return { data: 'encrypted-response' };
  };

  const response = await cloud.request('/user/get_user_device_data', { data: '{}' });

  assert.equal(attempts, 2);
  assert.equal(warnings.length, 1);
  assert.deepEqual(response, {
    code: 0,
    result: [{ value: '["0201"]' }],
  });
});

test('request warns and returns null on invalid JSON payload', async () => {
  const warnings = [];
  const cloud = createCloud({
    log: {
      warn(message) {
        warnings.push(message);
      },
    },
  });

  cloud.generateNonce = () => 'nonce';
  cloud.signedNonce = () => 'signed-nonce';
  cloud.generateEncryptedParams = () => ({ _nonce: 'nonce', data: 'encrypted' });
  cloud.decryptRc4 = () => '{invalid-json';

  axios.post = async () => ({ data: 'encrypted-response' });

  const response = await cloud.request('/user/get_user_device_data', { data: '{}' });

  assert.equal(response, null);
  assert.equal(warnings.includes('Invalid data from Xiaomi Cloud'), true);
});
test('constructor bounds unsafe request settings', () => {
  const cloud = createCloud({
    requestTimeout: 'invalid',
    requestRetries: 100,
    retryDelay: -10,
  });

  assert.equal(cloud.requestTimeout, 15000);
  assert.equal(cloud.requestRetries, 5);
  assert.equal(cloud.retryDelay, 0);
});

const originalAxiosGet = axios.get;
test.afterEach(() => {
  axios.get = originalAxiosGet;
});

function expiredError() {
  return Object.assign(new Error('expired'), { response: { status: 401, data: { message: 'SERVICETOKEN_EXPIRED' } } });
}

function mockAccount({ code = 0, serviceToken = 'new-token', rotatedPassToken = null, networkError = false } = {}) {
  const calls = [];
  axios.get = async (url, options) => {
    calls.push({ url, options });
    if (networkError) throw Object.assign(new Error('getaddrinfo ENOTFOUND account.xiaomi.com'), { code: 'ENOTFOUND' });
    if (url.includes('serviceLogin')) {
      const headers = rotatedPassToken ? { 'set-cookie': [`passToken=${rotatedPassToken}; Path=/`] } : {};
      return { status: 200, headers, data: `&&&START&&&${JSON.stringify({ code, ssecurity: 'BB==', location: 'https://sts.api.io.mi.com/sts?d=1', nonce: 42 })}` };
    }
    return { status: 302, headers: serviceToken ? { 'set-cookie': [`serviceToken=${serviceToken}; Path=/`] } : {}, data: '' };
  };
  return calls;
}

test('expired session is renewed with passToken, persisted and the request retried', async () => {
  const saved = [];
  const cloud = createCloud({ passToken: 'pass-1', onSessionRenewed: (s) => saved.push(s), log: { warn() {}, info() {} } });
  const calls = mockAccount({ rotatedPassToken: 'pass-2' });
  const tokensSeen = [];
  cloud.requestOnce = async () => {
    tokensSeen.push(cloud.serviceToken);
    if (cloud.serviceToken === 'service-token') throw Object.assign(new Error('x'), { code: 'XIAOMI_SESSION_EXPIRED' });
    return { code: 0 };
  };
  assert.deepEqual(await cloud.request('/p', {}), { code: 0 });
  assert.deepEqual(tokensSeen, ['service-token', 'new-token']);
  assert.match(calls[0].options.headers.Cookie, /passToken=pass-1/);
  assert.equal(calls[1].url, 'https://sts.api.io.mi.com/sts?d=1');
  assert.equal(cloud.ssecurity, 'BB==');
  assert.equal(cloud.passToken, 'pass-2');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].serviceToken, 'new-token');
  assert.equal(cloud.authError, null);
  assert.doesNotMatch(cloud.redactSensitive('a service-token b pass-1 c new-token'), /service-token|pass-1|new-token/);
});

test('parallel expired requests share one renewal', async () => {
  const cloud = createCloud({ passToken: 'pass-1', log: { warn() {}, info() {} } });
  const calls = mockAccount();
  let release;
  const gate = new Promise((r) => { release = r; });
  cloud.requestOnce = async () => {
    if (cloud.serviceToken === 'service-token') { await gate; throw Object.assign(new Error('x'), { code: 'XIAOMI_SESSION_EXPIRED' }); }
    return { ok: true };
  };
  const both = Promise.all([cloud.request('/a', {}), cloud.request('/b', {})]);
  release();
  assert.deepEqual(await both, [{ ok: true }, { ok: true }]);
  assert.equal(calls.filter((c) => c.url.includes('serviceLogin')).length, 1);
});

test('a request that failed with an already replaced token retries without renewing again', async () => {
  const cloud = createCloud({ passToken: 'pass-1', log: { warn() {}, info() {} } });
  const calls = mockAccount();
  let first = true;
  cloud.requestOnce = async () => {
    if (first) { first = false; cloud.serviceToken = 'renewed-elsewhere'; throw Object.assign(new Error('x'), { code: 'XIAOMI_SESSION_EXPIRED' }); }
    return { ok: true };
  };
  assert.deepEqual(await cloud.request('/a', {}), { ok: true });
  assert.equal(calls.length, 0);
});

test('network failure during renewal is not latched and can succeed later', async () => {
  const cloud = createCloud({ passToken: 'pass-1', log: { warn() {}, info() {} } });
  mockAccount({ networkError: true });
  cloud.requestOnce = async () => {
    if (cloud.serviceToken === 'service-token') throw Object.assign(new Error('x'), { code: 'XIAOMI_SESSION_EXPIRED' });
    return { ok: true };
  };
  await assert.rejects(cloud.request('/a', {}), (e) => e.code !== 'XIAOMI_AUTH_REQUIRED' && /renewal failed/.test(e.message) && !e.message.includes('pass-1'));
  assert.equal(cloud.authError, null);
  mockAccount();
  assert.deepEqual(await cloud.request('/a', {}), { ok: true });
});

test('rejected passToken or missing service token latches an actionable auth error', async () => {
  for (const opts of [{ code: 70016 }, { serviceToken: null }]) {
    const cloud = createCloud({ passToken: 'pass-1', log: { warn() {}, info() {} } });
    mockAccount(opts);
    cloud.requestOnce = async () => { throw Object.assign(new Error('x'), { code: 'XIAOMI_SESSION_EXPIRED' }); };
    await assert.rejects(cloud.request('/a', {}), { code: 'XIAOMI_AUTH_REQUIRED' });
    await assert.rejects(cloud.request('/a', {}), { code: 'XIAOMI_AUTH_REQUIRED' });
  }
});

test('session rejected again right after renewal is latched instead of looping', async () => {
  const cloud = createCloud({ passToken: 'pass-1', log: { warn() {}, info() {} } });
  const calls = mockAccount();
  cloud.requestOnce = async () => { throw Object.assign(new Error('x'), { code: 'XIAOMI_SESSION_EXPIRED' }); };
  await assert.rejects(cloud.request('/a', {}), { code: 'XIAOMI_AUTH_REQUIRED' });
  assert.equal(calls.filter((c) => c.url.includes('serviceLogin')).length, 1);
});

test('postWithRetry reports an unlatched session expiry when passToken is available', async () => {
  const cloud = createCloud({ passToken: 'pass-1' });
  axios.post = async () => { throw expiredError(); };
  await assert.rejects(cloud.postWithRetry('https://example.test', {}, '/t'), { code: 'XIAOMI_SESSION_EXPIRED' });
  assert.equal(cloud.authError, null);
});
