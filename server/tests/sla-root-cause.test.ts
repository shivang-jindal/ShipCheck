/**
 * Carrier SLA scorecards and root-cause tagging trends.
 *
 * SLA figures are derived from real exception timestamps, so breaches are
 * created by inserting exceptions with a backdated `opened_at` - the same rows
 * a slow real-world response would leave behind. Root causes are only ever set
 * by a person, so the tests tag them through the service.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

import { addDaysIso, todayIso, type ShipmentInput } from '@shipcheck/shared';

import { createApp } from '../src/app.js';
import { shipmentExceptions } from '../src/db/schema.js';
import { createTestContext, seedTenant, type TestContext } from './harness.js';

let context: TestContext;
let app: Express;
let tenant: Awaited<ReturnType<typeof seedTenant>>;
let other: Awaited<ReturnType<typeof seedTenant>>;
let agent: request.Agent;

const today = todayIso('UTC');

beforeAll(async () => {
  context = await createTestContext();
  app = createApp(context.services);
  tenant = await seedTenant(context, { email: 'sla@test.local', organizationName: 'SLA Co' });
  other = await seedTenant(context, { email: 'sla-other@test.local', organizationName: 'Other Co' });
  agent = request.agent(app);
  await agent
    .post('/api/v1/auth/login')
    .send({ email: 'sla@test.local', password: 'a-very-long-test-password' });
});

afterAll(async () => {
  await context.close();
});

function shipmentInput(overrides: Partial<ShipmentInput> = {}): ShipmentInput {
  return {
    trackingNumber: `SLA-${Math.random().toString(36).slice(2, 8)}`,
    carrierCode: 'ups',
    orderReference: null,
    publicReference: null,
    customerName: null,
    customerEmail: null,
    destinationCountry: null,
    shippedAt: null,
    estimatedDeliveryAt: null,
    internalNotes: null,
    ...overrides,
  };
}

describe('carrier SLA scorecards', () => {
  it('measures on-time delivery and exception response against the severity targets', async () => {
    const onTime = await context.services.shipments.create(
      tenant.organization.id,
      tenant.user.id,
      shipmentInput({ trackingNumber: 'SLA-ON-TIME', estimatedDeliveryAt: '2026-03-10' }),
    );
    await context.services.shipments.appendEvent(tenant.organization.id, onTime.shipment.id, {
      source: 'carrier',
      eventCode: 'delivered',
      description: 'Delivered on the estimated day',
      eventAt: new Date('2026-03-10T17:00:00.000Z'),
      providerEventId: 'sla-on-time',
    });

    const late = await context.services.shipments.create(
      tenant.organization.id,
      tenant.user.id,
      shipmentInput({ trackingNumber: 'SLA-LATE', estimatedDeliveryAt: '2026-03-10' }),
    );
    await context.services.shipments.appendEvent(tenant.organization.id, late.shipment.id, {
      source: 'carrier',
      eventCode: 'delivered',
      description: 'Delivered late',
      eventAt: new Date('2026-03-13T09:00:00.000Z'),
      providerEventId: 'sla-late',
    });

    // A critical exception answered and resolved immediately.
    const answered = await context.services.exceptions.open(tenant.organization.id, {
      shipmentId: onTime.shipment.id,
      type: 'stalled',
      severity: 'critical',
      createdBy: tenant.user.id,
    });
    await context.services.exceptions.acknowledge(
      tenant.organization.id,
      tenant.user.id,
      answered.id,
    );
    await context.services.exceptions.resolve(
      tenant.organization.id,
      tenant.user.id,
      answered.id,
      { status: 'resolved', reason: 'Carrier confirmed movement' },
    );

    // A critical exception ignored for 30 hours: breach of both targets.
    await context.handle.db.insert(shipmentExceptions).values({
      organizationId: tenant.organization.id,
      shipmentId: late.shipment.id,
      type: 'delivery_exception',
      severity: 'critical',
      status: 'open',
      openedAt: new Date(Date.now() - 30 * 3_600_000),
    });

    const report = await context.services.reports.carrierScorecards(tenant.organization.id, {
      from: '2020-01-01',
      to: '2030-12-31',
    });
    const ups = report.carriers.find((carrier) => carrier.carrierCode === 'ups')!;
    expect(ups.delivery.deliveredWithEta).toBe(2);
    expect(ups.delivery.onTime).toBe(1);
    expect(ups.delivery.onTimeRate).toBe(50);
    expect(ups.sample.exceptions).toBe(2);
    expect(ups.response.ackCompliance).toBe(50);
    expect(ups.response.resolveCompliance).toBe(50);
    expect(ups.response.ackBreaches).toBe(1);
    expect(ups.score).toBe(50);
    expect(ups.grade).toBe('F');
    // 2 delivered-with-ETA + 2 exceptions = 4 measured rows, below the floor.
    expect(ups.confidence).toBe('insufficient');
    expect(report.slaTargets).toHaveLength(4);
    expect(report.warnings.length).toBeGreaterThan(0);

    const response = await agent
      .get(`/api/v1/${tenant.organization.id}/reports/carrier-scorecards`)
      .expect(200);
    expect(Array.isArray(response.body.carriers)).toBe(true);
  });
});

describe('root-cause tagging', () => {
  it('stores a human tag on the exception and shows it in the detail view', async () => {
    const shipment = await context.services.shipments.create(
      tenant.organization.id,
      tenant.user.id,
      shipmentInput(),
    );
    const opened = await context.services.exceptions.open(tenant.organization.id, {
      shipmentId: shipment.shipment.id,
      type: 'address_issue',
      severity: 'medium',
      createdBy: tenant.user.id,
    });

    const tagged = await context.services.exceptions.tagRootCause(
      tenant.organization.id,
      tenant.user.id,
      opened.id,
      { rootCause: 'address_issue', note: 'Suite number missing' },
    );
    expect(tagged.rootCause).toBe('address_issue');
    expect(tagged.rootCauseNote).toBe('Suite number missing');
    expect(tagged.rootCauseTaggedAt).toBeInstanceOf(Date);

    const detail = await context.services.exceptions.detail(tenant.organization.id, opened.id);
    expect(detail.exception.rootCause).toBe('address_issue');

    const invalid = await agent
      .patch(`/api/v1/${tenant.organization.id}/exceptions/${opened.id}/root-cause`)
      .send({ rootCause: 'not_a_cause' })
      .expect(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');

    const valid = await agent
      .patch(`/api/v1/${tenant.organization.id}/exceptions/${opened.id}/root-cause`)
      .send({ rootCause: 'weather', note: 'Storm on the route' })
      .expect(200);
    expect(valid.body.exception.rootCause).toBe('weather');

    const wrongTenantShipment = await context.services.shipments.create(
      other.organization.id,
      other.user.id,
      shipmentInput(),
    );
    const foreignException = await context.services.exceptions.open(other.organization.id, {
      shipmentId: wrongTenantShipment.shipment.id,
      type: 'stalled',
      severity: 'low',
      createdBy: other.user.id,
    });
    const hidden = await agent
      .patch(`/api/v1/${tenant.organization.id}/exceptions/${foreignException.id}/root-cause`)
      .send({ rootCause: 'weather' })
      .expect(404);
    expect(hidden.body.error.code).toBe('NOT_FOUND');
  });

  it('aggregates cause counts, shares and the previous-period change', async () => {
    const shipments: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const created = await context.services.shipments.create(
        tenant.organization.id,
        tenant.user.id,
        shipmentInput(),
      );
      shipments.push(created.shipment.id);
    }

    const recent = await context.services.exceptions.open(tenant.organization.id, {
      shipmentId: shipments[0]!,
      type: 'stalled',
      severity: 'high',
      createdBy: tenant.user.id,
    });
    await context.services.exceptions.tagRootCause(tenant.organization.id, tenant.user.id, recent.id, {
      rootCause: 'carrier_delay',
    });
    const recentTwo = await context.services.exceptions.open(tenant.organization.id, {
      shipmentId: shipments[1]!,
      type: 'delivery_exception',
      severity: 'medium',
      createdBy: tenant.user.id,
    });
    await context.services.exceptions.tagRootCause(tenant.organization.id, tenant.user.id, recentTwo.id, {
      rootCause: 'carrier_delay',
    });
    // Left untagged on purpose.
    await context.services.exceptions.open(tenant.organization.id, {
      shipmentId: shipments[2]!,
      type: 'failed_delivery',
      severity: 'low',
      createdBy: tenant.user.id,
    });

    // One tagged exception in the previous period.
    await context.handle.db.insert(shipmentExceptions).values({
      organizationId: tenant.organization.id,
      shipmentId: shipments[0]!,
      type: 'stalled',
      severity: 'high',
      status: 'resolved',
      rootCause: 'carrier_delay',
      rootCauseTaggedAt: new Date(),
      openedAt: new Date(`${addDaysIso(today, -40)}T10:00:00.000Z`),
      resolvedAt: new Date(`${addDaysIso(today, -38)}T10:00:00.000Z`),
    });

    const trends = await context.services.reports.rootCauseTrends(tenant.organization.id, {
      from: addDaysIso(today, -29),
      to: today,
      bucket: 'week',
    });

    const carrierDelay = trends.causes.find((cause) => cause.rootCause === 'carrier_delay')!;
    expect(carrierDelay.count).toBe(2);
    expect(carrierDelay.previousCount).toBe(1);
    expect(carrierDelay.changePercent).toBe(100);
    const untagged = trends.causes.find((cause) => cause.rootCause === 'untagged')!;
    expect(untagged.count).toBeGreaterThanOrEqual(1);
    expect(trends.totals.taggedSharePercent).toBeGreaterThan(0);
    expect(trends.totals.untagged).toBeGreaterThan(0);
    expect(trends.series.length).toBeGreaterThan(0);
    expect(trends.warnings.length).toBeGreaterThan(0);

    const response = await agent
      .get(`/api/v1/${tenant.organization.id}/reports/root-cause-trends?bucket=month`)
      .expect(200);
    expect(response.body.bucket).toBe('month');
  });
});
