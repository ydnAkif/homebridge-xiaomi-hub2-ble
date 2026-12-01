const axios = require('axios');
const crypto = require('crypto');

function boundedNumber(value, fallback, min, max, integer = false) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  const bounded = Math.min(Math.max(parsed, min), max);
  return integer ? Math.floor(bounded) : bounded;
}

class XiaomiCloud {
  constructor(options) {
    this.country = options.country || 'tw';
    this.userId = options.userId;
    this.ssecurity = options.ssecurity;
    this.serviceToken = options.serviceToken;
    this.log = options.log;
    this.requestTimeout = boundedNumber(options.requestTimeout, 15000, 1000, 60000, true);
    this.requestRetries = boundedNumber(options.requestRetries, 2, 0, 5, true);
    this.retryDelay = boundedNumber(options.retryDelay, 1000, 0, 60000, true);
    this.readingTimes = new Map();
    this.authError = null;
    this.passToken = options.passToken || null;
    this.deviceId = options.deviceId || crypto.randomBytes(8).toString('hex').toUpperCase();
    this.onSessionRenewed = typeof options.onSessionRenewed === 'function' ? options.onSessionRenewed : null;
    this.renewPromise = null;
    this.oldSecrets = [];
  }

  redactSensitive(value) {
    if (value === undefined || value === null) {
      return value;
    }

    let text = String(value);
    const secrets = [this.userId, this.ssecurity, this.serviceToken, this.passToken, ...this.oldSecrets].filter(Boolean);

    for (const secret of secrets) {
      text = text.split(String(secret)).join('[REDACTED]');
    }

    return text;
  }

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  shouldRetryRequestError(error) {
    const status = error?.response?.status;

    if (!status) {
      return true;
    }

    return status === 429 || status >= 500;
  }

  formatRequestError(error) {
    const status = error?.response?.status;
    const code = error?.code;

    if (status) {
      return `HTTP ${status}`;
    }

    if (code) {
      return this.redactSensitive(`${code}: ${error.message || 'Unknown request error'}`);
    }

    return this.redactSensitive(error?.message || 'Unknown request error');
  }

  async postWithRetry(url, fields, path) {
    if (this.authError) throw this.authError;
    let lastError;

    for (let attempt = 0; attempt <= this.requestRetries; attempt++) {
      try {
        return await axios.post(url, null, {
          params: fields,
          timeout: this.requestTimeout,
          headers: {
            Accept: '*/*',
            'Accept-Encoding': 'identity',
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Android-7.1.1-1.0.0-ONEPLUS A3010-136-ABCDABCDABCDABCD',
            'x-xiaomi-protocal-flag-cli': 'PROTOCAL-HTTP2',
            'MIOT-ENCRYPT-ALGORITHM': 'ENCRYPT-RC4',
            Cookie: [
              `userId=${this.userId}`,
              `yetAnotherServiceToken=${this.serviceToken}`,
              `serviceToken=${this.serviceToken}`,
              'locale=en_GB',
              'timezone=GMT+03:00',
              'is_daylight=1',
              'dst_offset=3600000',
              'channel=MI_APP_STORE',
            ].join('; '),
          },
        });
      } catch (error) {
        const status = error?.response?.status;
        const message = error?.response?.data?.message;
        if (status === 401 || status === 403 || message === 'SERVICETOKEN_EXPIRED') {
          if (this.passToken) {
            // Not latched: request() renews the session with passToken and retries once.
            throw Object.assign(new Error('Xiaomi Cloud session expired.'), { code: 'XIAOMI_SESSION_EXPIRED' });
          }
          throw this.latchAuthError('Xiaomi Cloud session expired or rejected. Renew the session using QR login, update the credentials and restart this child bridge.');
        }
        lastError = error;

        if (attempt >= this.requestRetries || !this.shouldRetryRequestError(error)) {
          break;
        }

        const delay = this.retryDelay * (2 ** attempt);
        if (this.log && typeof this.log.warn === 'function') {
          this.log.warn(
            this.redactSensitive(`Xiaomi Cloud request failed for ${path} (${this.formatRequestError(error)}). Retrying in ${delay}ms.`),
          );
        }

        await this.sleep(delay);
      }
    }

    throw Object.assign(new Error(this.redactSensitive(`Xiaomi Cloud request failed for ${path}: ${this.formatRequestError(lastError)}`)), { status: lastError?.response?.status });
  }

  apiUrl(path) {
    const prefix = this.country === 'cn' ? '' : `${this.country}.`;
    return `https://${prefix}api.io.mi.com/app${path}`;
  }

  generateNonce() {
    const random = crypto.randomBytes(8);
    const minutes = Math.floor(Date.now() / 60000);
    const minuteBytes = Buffer.alloc(4);

    minuteBytes.writeUInt32BE(minutes);

    return Buffer.concat([random, minuteBytes]).toString('base64');
  }

  signedNonce(nonce) {
    return crypto
      .createHash('sha256')
      .update(
        Buffer.concat([
          Buffer.from(this.ssecurity, 'base64'),
          Buffer.from(nonce, 'base64'),
        ]),
      )
      .digest('base64');
  }

  rc4(keyBase64, payload) {
    const key = Buffer.from(keyBase64, 'base64');
    const input = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);

    const s = new Array(256);

    for (let i = 0; i < 256; i++) {
      s[i] = i;
    }

    let j = 0;

    for (let i = 0; i < 256; i++) {
      j = (j + s[i] + key[i % key.length]) & 255;
      const temp = s[i];
      s[i] = s[j];
      s[j] = temp;
    }

    let i = 0;
    j = 0;

    const nextByte = () => {
      i = (i + 1) & 255;
      j = (j + s[i]) & 255;

      const temp = s[i];
      s[i] = s[j];
      s[j] = temp;

      return s[(s[i] + s[j]) & 255];
    };

    for (let n = 0; n < 1024; n++) {
      nextByte();
    }

    const output = Buffer.alloc(input.length);

    for (let n = 0; n < input.length; n++) {
      output[n] = input[n] ^ nextByte();
    }

    return output;
  }

  encryptRc4(keyBase64, text) {
    return this.rc4(keyBase64, text).toString('base64');
  }

  decryptRc4(keyBase64, text) {
    return this.rc4(keyBase64, Buffer.from(text, 'base64')).toString('utf8');
  }

  generateSignature(url, method, signedNonce, params) {
    const path = url.split('com')[1].replace('/app/', '/');
    const parts = [method.toUpperCase(), path];

    for (const [key, value] of Object.entries(params)) {
      parts.push(`${key}=${value}`);
    }

    parts.push(signedNonce);

    return crypto
      .createHash('sha1')
      .update(parts.join('&'))
      .digest('base64');
  }

  generateEncryptedParams(url, method, signedNonce, nonce, params) {
    const fields = { ...params };

    fields.rc4_hash__ = this.generateSignature(url, method, signedNonce, fields);

    for (const key of Object.keys(fields)) {
      fields[key] = this.encryptRc4(signedNonce, fields[key]);
    }

    fields.signature = this.generateSignature(url, method, signedNonce, fields);
    fields.ssecurity = this.ssecurity;
    fields._nonce = nonce;

    return fields;
  }

  latchAuthError(message) {
    this.authError = Object.assign(new Error(message), { code: 'XIAOMI_AUTH_REQUIRED' });
    return this.authError;
  }

  parseAccountJson(text) {
    const body = String(text || '').replace(/^&&&START&&&/, '');
    try {
      return JSON.parse(body);
    } catch (_error) {
      return null;
    }
  }

  cookieValue(headers, name) {
    const raw = headers?.['set-cookie'];
    const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const cookie of cookies) {
      const match = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(cookie);
      if (match && match[1] && match[1] !== 'EXPIRED') {
        return match[1];
      }
    }
    return null;
  }

  async renewSession() {
    if (this.authError) throw this.authError;
    if (!this.renewPromise) {
      this.renewPromise = this.performRenewal().finally(() => {
        this.renewPromise = null;
      });
    }
    return this.renewPromise;
  }

  async performRenewal() {
    const accountHeaders = {
      'User-Agent': 'Android-7.1.1-1.0.0-ONEPLUS A3010-136-ABCDABCDABCDABCD APP/xiaomi.smarthome APPV/62830',
      Accept: '*/*',
    };
    const requestOptions = {
      timeout: this.requestTimeout,
      maxRedirects: 0,
      responseType: 'text',
      transformResponse: (data) => data,
      validateStatus: (status) => status >= 200 && status < 400,
    };

    let login;
    try {
      login = await axios.get('https://account.xiaomi.com/pass/serviceLogin', {
        ...requestOptions,
        params: { sid: 'xiaomiio', _json: 'true' },
        headers: {
          ...accountHeaders,
          Cookie: `userId=${this.userId}; passToken=${this.passToken}; deviceId=${this.deviceId}; sdkVersion=3.8.6`,
        },
      });
    } catch (error) {
      // Network trouble is not an auth failure: keep passToken and try again next cycle.
      throw new Error(this.redactSensitive(`Xiaomi session renewal failed: ${this.formatRequestError(error)}`));
    }

    const data = this.parseAccountJson(login.data);
    if (!data || data.code !== 0 || !data.ssecurity || !data.location) {
      throw this.latchAuthError('Xiaomi passToken was rejected, so the session could not be renewed automatically. Renew the session using QR login, update the credentials and restart this child bridge.');
    }

    // The location is already signed (_ssign) and single-use; adding clientSign makes STS withhold the token.
    let sts;
    try {
      sts = await axios.get(data.location, { ...requestOptions, headers: accountHeaders });
    } catch (error) {
      throw new Error(this.redactSensitive(`Xiaomi session renewal failed: ${this.formatRequestError(error)}`));
    }

    const serviceToken = this.cookieValue(sts.headers, 'serviceToken');
    if (!serviceToken) {
      throw this.latchAuthError('Xiaomi did not return a new service token, so the session could not be renewed automatically. Renew the session using QR login, update the credentials and restart this child bridge.');
    }

    this.oldSecrets.push(this.ssecurity, this.serviceToken);
    this.ssecurity = data.ssecurity;
    this.serviceToken = serviceToken;
    const rotatedPassToken = this.cookieValue(login.headers, 'passToken') || data.passToken;
    if (rotatedPassToken && rotatedPassToken !== this.passToken) {
      this.oldSecrets.push(this.passToken);
      this.passToken = rotatedPassToken;
    }
    this.oldSecrets = this.oldSecrets.filter(Boolean).slice(-12);

    if (this.log && typeof this.log.info === 'function') {
      this.log.info('Xiaomi Cloud session renewed automatically.');
    }
    if (this.onSessionRenewed) {
      try {
        await this.onSessionRenewed({
          userId: this.userId,
          ssecurity: this.ssecurity,
          serviceToken: this.serviceToken,
          passToken: this.passToken,
          deviceId: this.deviceId,
        });
      } catch (error) {
        if (this.log && typeof this.log.warn === 'function') {
          this.log.warn(this.redactSensitive(`Renewed Xiaomi session could not be saved: ${error.message || error}`));
        }
      }
    }
  }

  async request(path, params) {
    const tokenUsed = this.serviceToken;
    try {
      return await this.requestOnce(path, params);
    } catch (error) {
      if (error.code !== 'XIAOMI_SESSION_EXPIRED') throw error;
      // A parallel request may already have renewed the session; then just retry.
      if (this.serviceToken === tokenUsed) {
        await this.renewSession();
      }
      try {
        return await this.requestOnce(path, params);
      } catch (retryError) {
        if (retryError.code === 'XIAOMI_SESSION_EXPIRED') {
          throw this.latchAuthError('Xiaomi Cloud rejected a freshly renewed session. Renew the session using QR login, update the credentials and restart this child bridge.');
        }
        throw retryError;
      }
    }
  }

  async requestOnce(path, params) {
    const url = this.apiUrl(path);
    const nonce = this.generateNonce();
    const signedNonce = this.signedNonce(nonce);
    const fields = this.generateEncryptedParams(url, 'POST', signedNonce, nonce, params);

    const response = await this.postWithRetry(url, fields, path);

    if (response && typeof response.data === 'object' && response.data !== null) {
      return response.data;
    }

    if (typeof response?.data !== 'string') {
      throw new Error(`Unexpected Xiaomi response format for ${path}`);
    }

    let decoded;
    try {
      decoded = this.decryptRc4(this.signedNonce(fields._nonce), response.data);
    } catch (error) {
      throw new Error(`Failed to decrypt Xiaomi response for ${path}: ${error.message || error}`);
    }

    try {
      return JSON.parse(decoded);
    } catch (error) {
      if (this.log && typeof this.log.warn === 'function') {
        this.log.warn('Invalid data from Xiaomi Cloud');
      }
      return null;
    }
  }

  async getUserDeviceData(did, key) {
    const now = Math.floor(Date.now() / 1000);

    const response = await this.request('/user/get_user_device_data', {
      data: JSON.stringify({
        did,
        key,
        type: 'prop',
        time_end: now,
        limit: 1,
      }),
    });

    if (!response) {
      throw new Error('Invalid data from Xiaomi Cloud');
    }

    if (response.code !== 0) {
      throw new Error(this.redactSensitive(`Xiaomi Cloud error: ${JSON.stringify(response)}`));
    }

    if (!response.result || response.result.length === 0) {
      throw new Error(`No data for did=${did}, key=${key}`);
    }

    const reading = response.result[0];
    const timestamp = Number(reading.time);
    if (!Number.isFinite(timestamp) || timestamp <= 0 || timestamp > now + 300) {
      throw new Error('Missing or invalid sensor measurement timestamp');
    }
    this.readingTimes.set(`${did}:${key}`, timestamp * 1000);
    return reading.value;
  }

  async getTemperature(did) {
    const raw = await this.getUserDeviceData(did, '4100');
    return this.decodeBleValue(raw);
  }

  async getHumidity(did) {
    const raw = await this.getUserDeviceData(did, '4102');
    return this.decodeBleValue(raw);
  }

  async getBattery(did) {
    const raw = await this.getUserDeviceData(did, '4106');
    let parsed;
    try { parsed = JSON.parse(raw); } catch (_) { throw new Error('Invalid battery payload JSON'); }
    if (!Array.isArray(parsed) || parsed.length !== 1 || typeof parsed[0] !== 'string' || !/^[0-9a-f]{2}$/i.test(parsed[0])) {
      throw new Error('Invalid battery payload; expected one BLE byte');
    }
    const level = parseInt(parsed[0], 16);
    if (level > 100) throw new Error('Battery percentage is outside 0..100');
    return level;
  }

  async getRawValue(did, key) {
    return this.getUserDeviceData(did, key);
  }

  decodeBleValue(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Invalid BLE payload JSON: ${error.message || error}`);
    }

    if (!Array.isArray(parsed) || parsed.length === 0 || typeof parsed[0] !== 'string') {
      throw new Error(`Invalid BLE payload structure: ${raw}`);
    }

    const hex = parsed[0];
    if (!/^[0-9a-f]{4}$/i.test(hex)) {
      throw new Error(`Invalid BLE hex payload: ${hex}`);
    }

    const lo = parseInt(hex.slice(0, 2), 16);
    const hi = parseInt(hex.slice(2, 4), 16);

    if (Number.isNaN(lo) || Number.isNaN(hi)) {
      throw new Error(`Invalid BLE hex bytes: ${hex}`);
    }

    let value = (hi << 8) | lo;
    if ((value & 0x8000) !== 0) {
      value -= 0x10000;
    }

    return value / 10;
  }
}

module.exports = XiaomiCloud;
