import { describe, expect, it } from 'vitest';
import { allowedHosts, isCrossSite } from '@/lib/origin';

const h = (init: Record<string, string>) => new Headers(init);

describe('allowedHosts', () => {
  it('collects the public URL host, the first X-Forwarded-Host and Host (lowercase)', () => {
    const hosts = allowedHosts(h({ host: 'crm:3000', 'x-forwarded-host': 'CRM.Example.com, proxy.internal' }), 'https://crm.example.com/');
    expect([...hosts].sort()).toEqual(['crm.example.com', 'crm:3000']);
  });

  it('ignores a malformed CRM_PUBLIC_URL', () => {
    expect([...allowedHosts(h({ host: 'a.test' }), 'not a url')]).toEqual(['a.test']);
  });
});

describe('isCrossSite', () => {
  const site = 'https://crm.example.com';

  it('never blocks safe methods', () => {
    for (const m of ['GET', 'HEAD', 'OPTIONS', 'get']) {
      expect(isCrossSite(m, h({ host: 'crm.example.com', origin: 'https://evil.test' }), site)).toBe(false);
    }
  });

  it('allows a same-site Origin (public URL, forwarded host or Host)', () => {
    expect(isCrossSite('POST', h({ host: 'internal:3000', origin: 'https://crm.example.com' }), site)).toBe(false);
    expect(isCrossSite('POST', h({ host: 'internal:3000', 'x-forwarded-host': 'crm2.example.com', origin: 'https://crm2.example.com' }), undefined)).toBe(false);
    expect(isCrossSite('DELETE', h({ host: 'localhost:3000', origin: 'http://localhost:3000' }), undefined)).toBe(false);
  });

  it('blocks a foreign, null or malformed Origin', () => {
    expect(isCrossSite('POST', h({ host: 'crm.example.com', origin: 'https://evil.test' }), site)).toBe(true);
    expect(isCrossSite('POST', h({ host: 'crm.example.com', origin: 'https://crm.example.com.evil.test' }), site)).toBe(true);
    expect(isCrossSite('POST', h({ host: 'crm.example.com', origin: 'null' }), site)).toBe(true);
    expect(isCrossSite('POST', h({ host: 'crm.example.com', origin: '::::' }), site)).toBe(true);
  });

  it('without Origin, only Sec-Fetch-Site: cross-site is blocked', () => {
    expect(isCrossSite('POST', h({ host: 'crm.example.com', 'sec-fetch-site': 'cross-site' }), site)).toBe(true);
    expect(isCrossSite('POST', h({ host: 'crm.example.com', 'sec-fetch-site': 'same-origin' }), site)).toBe(false);
    expect(isCrossSite('POST', h({ host: 'crm.example.com' }), site)).toBe(false);
  });
});
