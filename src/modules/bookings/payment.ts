import { randomUUID } from 'node:crypto';

export type SimulatedOutcome = 'success' | 'fail';

export interface ChargeRequest {
  bookingId: string;
  amountCents: number;
  simulate?: SimulatedOutcome;
}

export type ChargeResult =
  | { ok: true; ref: string }
  | { ok: false; reason: string };

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
  refund(ref: string): Promise<void>;
}

export interface MockPaymentOptions {
  latencyMs: number;
  failureRate: number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export class MockPaymentGateway implements PaymentGateway {
  private readonly random: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: MockPaymentOptions) {
    this.random = options.random ?? Math.random;
    this.sleep = options.sleep ?? defaultSleep;
  }

  async charge({ amountCents, simulate }: ChargeRequest): Promise<ChargeResult> {
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      return { ok: false, reason: 'INVALID_AMOUNT' };
    }

    if (this.options.latencyMs > 0) {
      await this.sleep(this.options.latencyMs);
    }

    if (simulate === 'fail') {
      return { ok: false, reason: 'DECLINED' };
    }
    if (simulate !== 'success' && this.random() < this.options.failureRate) {
      return { ok: false, reason: 'DECLINED' };
    }

    return { ok: true, ref: `mock_${randomUUID()}` };
  }

  async refund(): Promise<void> {
    if (this.options.latencyMs > 0) {
      await this.sleep(this.options.latencyMs);
    }
  }
}
