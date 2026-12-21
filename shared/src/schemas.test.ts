import { describe, expect, it } from 'vitest';

import { shipmentListQuerySchema } from './schemas.js';

describe('ISO date fields', () => {
  it('rejects dates that look ISO but do not exist on the calendar', () => {
    for (const from of ['2026-02-31', '2026-13-01', '2025-02-29']) {
      expect(shipmentListQuerySchema.safeParse({ from }).success).toBe(false);
    }
  });

  it('accepts real dates, including a leap day', () => {
    expect(shipmentListQuerySchema.safeParse({ from: '2026-02-28' }).success).toBe(true);
    expect(shipmentListQuerySchema.safeParse({ from: '2024-02-29' }).success).toBe(true);
    expect(shipmentListQuerySchema.safeParse({ to: '2026-12-31' }).success).toBe(true);
  });
});
