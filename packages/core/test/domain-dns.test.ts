import { afterEach, describe, expect, test } from 'bun:test';
import {
  lookupDns,
  setDnsResolver,
  setZoneResolver,
  type DnsResolver,
} from '../src/modules/billing/domains.ts';

const host = 'loja.example.com';
const target = 'loja.vendua.test';
const token = 'abc123';
const txt = { [`_vendua.${host}`]: { txt: [[`vendua-verify=${token}`]] } };
const miss = () => Promise.reject(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));

function stub(
  records: Record<string, { a?: string[]; cname?: string[]; txt?: string[][] }>,
): DnsResolver {
  return {
    resolveCname: async (h) => records[h]?.cname ?? miss(),
    resolve4: async (h) => records[h]?.a ?? miss(),
    resolveTxt: async (h) => records[h]?.txt ?? miss(),
  };
}

afterEach(() => {
  setDnsResolver(null);
  setZoneResolver(null);
});

describe('lookupDns', () => {
  test('a TXT the shared resolver still misses is found at the domain’s own servers', async () => {
    // the shared resolver kept "no such record" from a look before the owner saved the TXT
    setDnsResolver(stub({ [host]: { a: ['203.0.113.7'] }, [target]: { a: ['203.0.113.7'] } }));
    setZoneResolver(async () => null);
    expect(await lookupDns(host, target, token)).toEqual({
      ok: false,
      error: `O registro TXT _vendua.${host} ainda não foi encontrado.`,
    });
    const asked: string[] = [];
    setZoneResolver(async (h) => {
      asked.push(h);
      return stub({ [host]: { a: ['203.0.113.7'] }, ...txt });
    });
    expect(await lookupDns(host, target, token)).toEqual({ ok: true, error: null });
    expect(asked).toEqual([host]);
  });

  test('the host’s records come from its own servers, the target’s from the shared resolver', async () => {
    // a stale shared resolver has neither of the host's records; the zone holds no `target`
    setDnsResolver(stub({ [target]: { a: ['203.0.113.7'] } }));
    setZoneResolver(async () => stub({ [host]: { a: ['203.0.113.7'] }, ...txt }));
    expect(await lookupDns(host, target, token)).toEqual({ ok: true, error: null });
    // a CNAME at the domain's servers counts as pointing too
    setZoneResolver(async () => stub({ [host]: { cname: [`${target}.`] }, ...txt }));
    expect(await lookupDns(host, target, token)).toEqual({ ok: true, error: null });
  });

  test('either resolver finding a record counts, and a miss at both is still reported', async () => {
    setDnsResolver(
      stub({ [host]: { a: ['203.0.113.7'] }, [target]: { a: ['203.0.113.7'] }, ...txt }),
    );
    // the domain's servers unreachable, or answering nothing: the shared answer stands
    setZoneResolver(async () => stub({}));
    expect(await lookupDns(host, target, token)).toEqual({ ok: true, error: null });
    setDnsResolver(stub({ [target]: { a: ['203.0.113.7'] } }));
    expect(await lookupDns(host, target, token)).toEqual({
      ok: false,
      error: `O domínio ainda não aponta para ${target}.`,
    });
    // A records somewhere else don't point at us, wherever they're read
    setZoneResolver(async () => stub({ [host]: { a: ['198.51.100.9'] }, ...txt }));
    expect((await lookupDns(host, target, token)).ok).toBe(false);
  });
});
