import { AuthgearTokenService } from '../src/authgear-token.service';
import { AuthgearUnavailableError } from '../src/authgear.errors';
import {
  ENDPOINT,
  makeKeys,
  mockAuthgearFetch,
  signToken,
  type TestKeys,
} from './test-tokens';
import { generateKeyPair } from 'jose';

describe('AuthgearTokenService', () => {
  let keys: TestKeys;
  let restoreFetch: () => void;

  beforeAll(async () => {
    keys = await makeKeys();
  });

  beforeEach(() => {
    restoreFetch = mockAuthgearFetch(keys.publicJwk);
  });

  afterEach(() => {
    restoreFetch();
  });

  async function buildService(
    clientID?: string,
  ): Promise<AuthgearTokenService> {
    const service = new AuthgearTokenService({ endpoint: ENDPOINT, clientID });
    await service.onModuleInit();
    return service;
  }

  it('verifies a valid token and maps claims', async () => {
    const service = await buildService();
    const token = await signToken(keys.privateKey);
    const claims = await service.verifyToken(token);
    expect(claims.sub).toBe('e3079029-f123-4c56-80c1-c2cd63a5b6af');
    expect(claims.iss).toBe(ENDPOINT);
    expect(claims.isVerified).toBe(true);
    expect(claims.isAnonymous).toBe(false);
    expect(claims.clientID).toBe('497d841ea22f33d3');
    expect(claims.raw.sub).toBe(claims.sub);
  });

  it('accepts an endpoint with a trailing slash', async () => {
    const service = new AuthgearTokenService({ endpoint: `${ENDPOINT}/` });
    await service.onModuleInit();
    const token = await signToken(keys.privateKey);
    const claims = await service.verifyToken(token);
    expect(claims.sub).toBe('e3079029-f123-4c56-80c1-c2cd63a5b6af');
  });

  it('maps the roles claim', async () => {
    const service = await buildService();
    const token = await signToken(keys.privateKey, {
      extraClaims: {
        'https://authgear.com/claims/user/roles': ['admin', 'editor'],
      },
    });
    const claims = await service.verifyToken(token);
    expect(claims.roles).toEqual(['admin', 'editor']);
  });

  it('leaves roles undefined when the claim is absent', async () => {
    const service = await buildService();
    const token = await signToken(keys.privateKey);
    const claims = await service.verifyToken(token);
    expect(claims.roles).toBeUndefined();
  });

  it('accepts a resource-bound token when the audience is configured', async () => {
    const service = new AuthgearTokenService({
      endpoint: ENDPOINT,
      audience: 'https://api.example.com',
    });
    await service.onModuleInit();
    const token = await signToken(keys.privateKey, {
      audience: 'https://api.example.com',
    });
    const claims = await service.verifyToken(token);
    expect(claims.aud).toBe('https://api.example.com');
  });

  it('rejects a token for the endpoint when another audience is configured', async () => {
    const service = new AuthgearTokenService({
      endpoint: ENDPOINT,
      audience: 'https://api.example.com',
    });
    await service.onModuleInit();
    const token = await signToken(keys.privateKey);
    await expect(service.verifyToken(token)).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    const service = await buildService();
    const token = await signToken(keys.privateKey, { expiresIn: '-1h' });
    await expect(service.verifyToken(token)).rejects.toThrow();
  });

  it('rejects a token with the wrong issuer', async () => {
    const service = await buildService();
    const token = await signToken(keys.privateKey, {
      issuer: 'https://evil.example.com',
    });
    await expect(service.verifyToken(token)).rejects.toThrow();
  });

  it('rejects a token with the wrong audience', async () => {
    const service = await buildService();
    const token = await signToken(keys.privateKey, {
      audience: 'https://someone-else.authgear.cloud',
    });
    await expect(service.verifyToken(token)).rejects.toThrow();
  });

  it('rejects a token signed by an unknown key', async () => {
    const service = await buildService();
    const other = await generateKeyPair('RS256');
    const token = await signToken(other.privateKey); // header kid still "test-key"
    await expect(service.verifyToken(token)).rejects.toThrow();
  });

  it('rejects a token whose client_id does not match configured clientID', async () => {
    const service = await buildService('expected-client');
    const token = await signToken(keys.privateKey, {
      clientID: 'other-client',
    });
    await expect(service.verifyToken(token)).rejects.toThrow();
  });

  it('accepts a token whose client_id matches configured clientID', async () => {
    const service = await buildService('expected-client');
    const token = await signToken(keys.privateKey, {
      clientID: 'expected-client',
    });
    const claims = await service.verifyToken(token);
    expect(claims.clientID).toBe('expected-client');
  });

  it('initializes lazily if verifyToken is called before onModuleInit', async () => {
    const service = new AuthgearTokenService({ endpoint: ENDPOINT });
    const token = await signToken(keys.privateKey);
    const claims = await service.verifyToken(token);
    expect(claims.sub).toBe('e3079029-f123-4c56-80c1-c2cd63a5b6af');
  });

  it('starts while Authgear is unreachable and recovers once it is back', async () => {
    restoreFetch();
    const original = global.fetch;
    global.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    restoreFetch = () => {
      global.fetch = original;
    };

    const service = new AuthgearTokenService({ endpoint: ENDPOINT });
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    const token = await signToken(keys.privateKey);
    await expect(service.verifyToken(token)).rejects.toBeInstanceOf(
      AuthgearUnavailableError,
    );

    restoreFetch();
    restoreFetch = mockAuthgearFetch(keys.publicJwk);
    const claims = await service.verifyToken(token);
    expect(claims.sub).toBe('e3079029-f123-4c56-80c1-c2cd63a5b6af');
  });

  it('refreshes JWKS and retries when the signing key has rotated', async () => {
    jest.useFakeTimers();
    try {
      // Service initializes and caches the original key set.
      const service = await buildService();

      // Advance past the 30s refresh cooldown so the retry branch is eligible,
      // but stay within the 5-minute staleness window so the proactive refresh
      // does NOT fire — we want the JWKSNoMatchingKey retry path specifically.
      jest.setSystemTime(Date.now() + 60_000);

      // Authgear rotates its signing key: a new kid is now served by the JWKS endpoint.
      const rotated = await makeKeys('rotated-key');
      restoreFetch();
      restoreFetch = mockAuthgearFetch(rotated.publicJwk);

      const token = await signToken(rotated.privateKey, { kid: 'rotated-key' });

      // First verify misses the cached key (JWKSNoMatchingKey) -> refresh -> retry succeeds.
      const claims = await service.verifyToken(token);
      expect(claims.sub).toBe('e3079029-f123-4c56-80c1-c2cd63a5b6af');
    } finally {
      jest.useRealTimers();
    }
  });
});
