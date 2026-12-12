import { describe, expect, it, vi } from 'vitest';
import { MockPaymentGateway } from '../src/modules/bookings/payment.js';

const noSleep = () => Promise.resolve();

describe('MockPaymentGateway', () => {
  it('succeeds by default and returns a reference', async () => {
    const gateway = new MockPaymentGateway({ latencyMs: 0, failureRate: 0 });
    const result = await gateway.charge({ bookingId: 'b1', amountCents: 1000 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ref).toMatch(/^mock_/);
  });

  it('fails when simulate is fail', async () => {
    const gateway = new MockPaymentGateway({ latencyMs: 0, failureRate: 0 });
    const result = await gateway.charge({ bookingId: 'b1', amountCents: 1000, simulate: 'fail' });
    expect(result).toEqual({ ok: false, reason: 'DECLINED' });
  });

  it('succeeds when simulate is success even with failure rate 1', async () => {
    const gateway = new MockPaymentGateway({ latencyMs: 0, failureRate: 1 });
    const result = await gateway.charge({ bookingId: 'b1', amountCents: 1000, simulate: 'success' });
    expect(result.ok).toBe(true);
  });

  it('applies failure rate when no outcome is requested', async () => {
    const fails = new MockPaymentGateway({ latencyMs: 0, failureRate: 0.5, random: () => 0.4 });
    const passes = new MockPaymentGateway({ latencyMs: 0, failureRate: 0.5, random: () => 0.6 });
    expect((await fails.charge({ bookingId: 'b1', amountCents: 1000 })).ok).toBe(false);
    expect((await passes.charge({ bookingId: 'b1', amountCents: 1000 })).ok).toBe(true);
  });

  it('rejects non-positive or fractional amounts', async () => {
    const gateway = new MockPaymentGateway({ latencyMs: 0, failureRate: 0 });
    expect(await gateway.charge({ bookingId: 'b1', amountCents: 0 })).toEqual({
      ok: false,
      reason: 'INVALID_AMOUNT',
    });
    expect((await gateway.charge({ bookingId: 'b1', amountCents: 10.5 })).ok).toBe(false);
  });

  it('waits for the configured latency', async () => {
    const sleep = vi.fn(noSleep);
    const gateway = new MockPaymentGateway({ latencyMs: 250, failureRate: 0, sleep });
    await gateway.charge({ bookingId: 'b1', amountCents: 1000 });
    expect(sleep).toHaveBeenCalledWith(250);
  });
});
