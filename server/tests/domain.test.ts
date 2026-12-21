/**
 * Domain rules: status normalization, event de-duplication, out-of-order
 * events, unknown codes, CSV parsing and the honest carrier boundary (C4).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  escapeCsvCell,
  IMPORT_MAX_ROWS,
  normalizeStatus,
  parseCsv,
  type ShipmentInput,
} from '@shipcheck/shared';

import { createTestContext, seedTenant, type TestContext } from './harness.js';
import { eq } from 'drizzle-orm';
import { shipmentExceptions } from '../src/db/schema.js';
let context: TestContext;

beforeAll(async () => {
  context = await createTestContext();
});

afterAll(async () => {
  await context.close();
});

function shipmentInput(overrides: Partial<ShipmentInput> = {}): ShipmentInput {
  return {
    trackingNumber: 'TRK-0001',
    carrierCode: 'manual',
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

describe('status normalization (C4 step 7)', () => {
  it('maps known carrier codes case-insensitively', () => {
    expect(normalizeStatus('delivered')).toBe('delivered');
    expect(normalizeStatus('DELIVERED')).toBe('delivered');
    expect(normalizeStatus('Out For Delivery')).toBe('out_for_delivery');
    expect(normalizeStatus('out-for-delivery')).toBe('out_for_delivery');
    expect(normalizeStatus('info_received')).toBe('label_created');
    expect(normalizeStatus('pod')).toBe('delivered');
  });

  it('maps an unrecognised code to unknown rather than guessing', () => {
    expect(normalizeStatus('wibble')).toBe('unknown');
    expect(normalizeStatus('TENTH_MOON')).toBe('unknown');
    expect(normalizeStatus('')).toBe('unknown');
  });
});

describe('event de-duplication and ordering (C4 steps 5-7)', () => {
  it('is not pinned to "label created" by the synthetic creation record', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'bootstrap@test.local',
      organizationName: 'Bootstrap Co',
    });
    const created = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'BOOTSTRAP-1' }),
    );
    const shipmentId = created.shipment.id;

    // The creation record is stamped `now`; a carrier event is backdated.
    await context.services.shipments.appendEvent(organization.id, shipmentId, {
      source: 'carrier',
      eventCode: 'in_transit',
      description: 'Moving through the network',
      eventAt: new Date('2020-06-01T09:00:00.000Z'),
      providerEventId: 'boot-1',
    });

    const detail = await context.services.shipments.detail(organization.id, shipmentId);
    // The real event must win, otherwise no shipment could ever progress.
    expect(detail.shipment.status).toBe('in_transit');
    expect(detail.shipment.lastEventAt).toBe('2020-06-01T09:00:00.000Z');
    // The creation record is still on the timeline.
    expect(detail.events.length).toBeGreaterThan(1);
  });

  it('ignores a repeated provider event id', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'dedupe@test.local',
      organizationName: 'Dedupe Co',
    });
    const created = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'DEDUPE-1' }),
    );
    const shipmentId = created.shipment.id;

    const event = {
      source: 'carrier' as const,
      eventCode: 'departed',
      description: 'Left the depot',
      eventAt: new Date('2026-01-02T10:00:00.000Z'),
      providerEventId: 'carrier-event-1',
    };

    const first = await context.services.shipments.appendEvent(
      organization.id,
      shipmentId,
      event,
    );
    expect(first.deduplicated).toBe(false);

    const second = await context.services.shipments.appendEvent(
      organization.id,
      shipmentId,
      event,
    );
    // The duplicate is reported, not silently written twice.
    expect(second.deduplicated).toBe(true);

    const detail = await context.services.shipments.detail(organization.id, shipmentId);
    const departed = detail.events.filter((candidate) => candidate.providerEventId === 'carrier-event-1');
    expect(departed).toHaveLength(1);
  });

  it('derives status from the newest event time, not arrival order', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'ordering@test.local',
      organizationName: 'Ordering Co',
    });
    const created = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'ORDER-1' }),
    );
    const shipmentId = created.shipment.id;

    // Arrives newest-first.
    await context.services.shipments.appendEvent(organization.id, shipmentId, {
      source: 'carrier',
      eventCode: 'delivered',
      description: 'Delivered',
      eventAt: new Date('2026-02-02T12:00:00.000Z'),
      providerEventId: 'e-delivered',
    });
    await context.services.shipments.appendEvent(organization.id, shipmentId, {
      source: 'carrier',
      eventCode: 'departed',
      description: 'Departed',
      eventAt: new Date('2026-02-01T08:00:00.000Z'),
      providerEventId: 'e-departed',
    });

    const detail = await context.services.shipments.detail(organization.id, shipmentId);
    expect(detail.shipment.status).toBe('delivered');
    expect(detail.shipment.lastEventAt).toBe('2026-02-02T12:00:00.000Z');
  });

  it('does not downgrade status when an older event arrives late', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'nodowngrade@test.local',
      organizationName: 'No Downgrade Co',
    });
    const created = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'NODOWN-1' }),
    );
    const shipmentId = created.shipment.id;

    await context.services.shipments.appendEvent(organization.id, shipmentId, {
      source: 'carrier',
      eventCode: 'out_for_delivery',
      description: 'Out for delivery',
      eventAt: new Date('2026-03-02T09:00:00.000Z'),
      providerEventId: 'late-1',
    });
    await context.services.shipments.appendEvent(organization.id, shipmentId, {
      source: 'carrier',
      eventCode: 'in_transit',
      description: 'Still moving',
      eventAt: new Date('2026-03-01T09:00:00.000Z'),
      providerEventId: 'late-0',
    });

    const detail = await context.services.shipments.detail(organization.id, shipmentId);
    expect(detail.shipment.status).toBe('out_for_delivery');
  });

  it('stores an unknown carrier code as unknown and keeps the raw wording', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'unknown@test.local',
      organizationName: 'Unknown Co',
    });
    const created = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'UNKNOWN-1' }),
    );
    const shipmentId = created.shipment.id;

    await context.services.shipments.appendEvent(organization.id, shipmentId, {
      source: 'carrier',
      eventCode: 'something_carriers_never_said',
      description: 'Unrecognized carrier wording',
      eventAt: new Date('2026-04-01T09:00:00.000Z'),
      providerEventId: 'u-1',
    });

    const detail = await context.services.shipments.detail(organization.id, shipmentId);
    expect(detail.shipment.lastCarrierStatus).toBe('unknown');
    const stored = detail.events.find((event) => event.providerEventId === 'u-1');
    // The original code is preserved for the operator, never overwritten.
    expect(stored?.eventCode).toBe('something_carriers_never_said');
  });
});

describe('manual events are labelled (C3.3)', () => {
  it('marks a manual event as manual and hides it from the customer by default', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'manual@test.local',
      organizationName: 'Manual Co',
    });
    const created = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'MANUAL-1' }),
    );
    const shipmentId = created.shipment.id;

    await context.services.shipments.addManualEvent(
      organization.id,
      user.id,
      shipmentId,
      {
        eventCode: 'delivered',
        description: 'Customer confirmed by phone',
        occurredAt: '2024-05-01',
        isCustomerVisible: false,
      },
    );

    const detail = await context.services.shipments.detail(organization.id, shipmentId);
    const manual = detail.events.filter((event) => event.eventCode === 'delivered');
    expect(manual).toHaveLength(1);
    expect(manual[0]?.source).toBe('manual');
    expect(manual[0]?.isCustomerVisible).toBe(false);
  });
});

describe('carrier boundary is honest (C3.2)', () => {
  it('reports every carrier as not implemented and never claims a connection', async () => {
    const { organization } = await seedTenant(context, {
      email: 'carrier@test.local',
      organizationName: 'Carrier Co',
    });

    const carriers = await context.services.integrations.list(organization.id);
    expect(carriers.length).toBeGreaterThan(0);
    for (const carrier of carriers) {
      expect(carrier.implemented).toBe(false);
      expect(carrier.status).not.toBe('configured');
      // The limitation must be stated, not hidden.
      expect(carrier.limitations.join(' ')).toMatch(/no automated polling|adapter|implement/i);
    }
  });

  it('refuses to poll a carrier that has no adapter', async () => {
    const { organization } = await seedTenant(context, {
      email: 'poll@test.local',
      organizationName: 'Poll Co',
    });

    await expect(context.services.integrations.pollCarrier(organization.id, 'dhl')).rejects.toMatchObject({
      code: 'INTEGRATION_UNAVAILABLE',
    });
  });

  it('reports a failed connection test truthfully', async () => {
    const { organization, user } = await seedTenant(context, {
      email: 'testconn@test.local',
      organizationName: 'Test Conn Co',
    });

    const result = await context.services.integrations.test(organization.id, 'dhl', user.id);
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/no implemented adapter/i);
    expect(result.status).toBe('not_configured');

    const carriers = await context.services.integrations.list(organization.id);
    const dhl = carriers.find((carrier) => carrier.carrierCode === 'dhl');
    expect(dhl?.lastErrorCode).toBe('adapter_not_implemented');
  });
});

describe('exception triage queue', () => {
  it('bulk-triages only active exceptions and reports what was skipped', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'bulk@test.local',
      organizationName: 'Bulk Co',
    });

    const shipmentIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const created = await context.services.shipments.create(
        organization.id,
        user.id,
        shipmentInput({ trackingNumber: `BULK-${index}` }),
      );
      shipmentIds.push(created.shipment.id);
    }

    const opened = [];
    for (const shipmentId of shipmentIds) {
      opened.push(
        await context.services.exceptions.open(organization.id, {
          shipmentId,
          type: 'stalled',
          severity: 'high',
          createdBy: user.id,
        }),
      );
    }

    const acknowledged = await context.services.exceptions.bulkAction(organization.id, user.id, {
      exceptionIds: opened.map((row) => row.id),
      action: 'acknowledge',
    });
    expect(acknowledged.updated).toBe(3);
    expect(acknowledged.skipped).toHaveLength(0);

    const assigned = await context.services.exceptions.bulkAction(organization.id, user.id, {
      exceptionIds: [opened[0]!.id, opened[1]!.id],
      action: 'assign',
      assignedUserId: user.id,
    });
    expect(assigned.updated).toBe(2);

    // Close one through the single-item route, then ask the bulk action for
    // both: the closed one must be skipped, never silently reopened.
    await context.services.exceptions.resolve(organization.id, user.id, opened[1]!.id, {
      status: 'resolved',
      reason: 'Carrier confirmed delivery',
    });
    const resolved = await context.services.exceptions.bulkAction(organization.id, user.id, {
      exceptionIds: [opened[0]!.id, opened[1]!.id],
      action: 'resolve',
      reason: 'Customer collected the parcel',
    });
    expect(resolved.updated).toBe(1);
    expect(resolved.skipped).toHaveLength(1);
    expect(resolved.skipped[0]?.reason).toMatch(/Already resolved/);

    // Backdate the still-active exception so the aging buckets are real.
    await context.handle.db
      .update(shipmentExceptions)
      .set({ openedAt: new Date(Date.now() - 10 * 86_400_000) })
      .where(eq(shipmentExceptions.status, 'acknowledged'));

    const summary = await context.services.exceptions.summary(organization.id);
    expect(summary.totalOpen).toBe(1);
    expect(summary.byStatus.acknowledged).toBe(1);
    expect(summary.unassignedOpen).toBe(0);
    expect(summary.aging).toEqual({
      under24h: 0,
      oneToThreeDays: 0,
      threeToSevenDays: 0,
      overSevenDays: 1,
    });

    // "Assigned to me" compares against the signed-in user id, not the string
    // "true", so it must never return someone else's rows.
    const mine = await context.services.exceptions.list(organization.id, {
      page: 1,
      pageSize: 25,
      status: 'all',
      type: 'all',
      severity: 'all',
      assignedToMe: true,
      currentUserId: user.id,
    });
    expect(mine.items.length).toBeGreaterThan(0);
    expect(mine.items.every((row) => row.assignedUserId === user.id)).toBe(true);

    // The detail view joins the shipment facts the triage screen renders.
    const detail = await context.services.exceptions.detail(
      organization.id,
      opened[0]!.id,
    );
    expect(detail.exception.trackingNumber).toBe('BULK-0');
    expect(detail.exception.carrierName).toBe('Manual / unknown carrier');
    expect(detail.exception.shipmentStatus).toBeTruthy();
  });
});

describe('estimated delivery performance (C3.9)', () => {
  it('scores deliveries against the estimate and lists open shipments past it', async () => {
    const { user, organization } = await seedTenant(context, {
      email: 'eta@test.local',
      organizationName: 'ETA Co',
    });

    const onTime = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'ETA-ON-TIME', estimatedDeliveryAt: '2026-03-10' }),
    );
    await context.services.shipments.appendEvent(organization.id, onTime.shipment.id, {
      source: 'carrier',
      eventCode: 'delivered',
      description: 'Delivered in the afternoon',
      eventAt: new Date('2026-03-10T17:00:00.000Z'),
      providerEventId: 'eta-on-time',
    });

    const late = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'ETA-LATE', estimatedDeliveryAt: '2026-03-10' }),
    );
    await context.services.shipments.appendEvent(organization.id, late.shipment.id, {
      source: 'carrier',
      eventCode: 'delivered',
      description: 'Delivered three days late',
      eventAt: new Date('2026-03-13T09:00:00.000Z'),
      providerEventId: 'eta-late',
    });

    const atRisk = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'ETA-RISK', estimatedDeliveryAt: '2020-01-01' }),
    );
    await context.services.shipments.appendEvent(organization.id, atRisk.shipment.id, {
      source: 'carrier',
      eventCode: 'in_transit',
      description: 'Still moving',
      eventAt: new Date('2020-01-02T09:00:00.000Z'),
      providerEventId: 'eta-risk',
    });

    const report = await context.services.reports.deliveryReport(organization.id, {
      from: '2020-01-01',
      to: '2030-12-31',
    });

    expect(report.etaPerformance.deliveredWithEta).toBe(2);
    expect(report.etaPerformance.onTime).toBe(1);
    expect(report.etaPerformance.late).toBe(1);
    expect(report.etaPerformance.onTimeRate).toBe(50);
    expect(report.etaPerformance.averageDelayHours).toBeGreaterThan(72);
    expect(report.etaPerformance.atRiskCount).toBe(1);
    expect(report.etaPerformance.atRisk[0]?.trackingNumber).toBe('ETA-RISK');
    // Aging buckets now carry a real average so the chart is not misleading.
    expect(report.delayAging.every((bucket) => typeof bucket.averageHours === 'number')).toBe(true);
  });
});

describe('filtered CSV export', () => {
  it('exports exactly the rows the list filters select, and everything without filters', async () => {
    const { organization, user } = await seedTenant(context, {
      email: 'exportfilters@test.local',
      organizationName: 'Export Filters Co',
    });

    const a = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'FILTER-A' }),
    );
    await context.services.shipments.appendEvent(organization.id, a.shipment.id, {
      source: 'carrier',
      eventCode: 'in_transit',
      description: 'Moving',
      eventAt: new Date('2026-05-01T09:00:00.000Z'),
      providerEventId: 'filter-a',
    });
    await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'FILTER-B' }),
    );
    const c = await context.services.shipments.create(
      organization.id,
      user.id,
      shipmentInput({ trackingNumber: 'FILTER-C', carrierCode: 'ups' }),
    );
    await context.services.shipments.appendEvent(organization.id, c.shipment.id, {
      source: 'carrier',
      eventCode: 'in_transit',
      description: 'Moving',
      eventAt: new Date('2026-05-02T09:00:00.000Z'),
      providerEventId: 'filter-c',
    });

    const trackingNumbers = (csv: string) =>
      parseCsv(csv).rows.map((row) => row[0]).sort();

    const byStatus = await context.services.exports.shipmentsCsv({
      organizationId: organization.id,
      actorUserId: user.id,
      includeCustomerEmail: false,
      filters: { status: 'in_transit' },
    });
    expect(trackingNumbers(byStatus.csv)).toEqual(['FILTER-A', 'FILTER-C']);

    const byCarrier = await context.services.exports.shipmentsCsv({
      organizationId: organization.id,
      actorUserId: user.id,
      includeCustomerEmail: false,
      filters: { status: 'all', carrierCode: 'ups' },
    });
    expect(trackingNumbers(byCarrier.csv)).toEqual(['FILTER-C']);

    const bySearch = await context.services.exports.shipmentsCsv({
      organizationId: organization.id,
      actorUserId: user.id,
      includeCustomerEmail: false,
      filters: { status: 'all', q: 'FILTER-B' },
    });
    expect(trackingNumbers(bySearch.csv)).toEqual(['FILTER-B']);

    // No filters: the full-workspace export is unchanged.
    const all = await context.services.exports.shipmentsCsv({
      organizationId: organization.id,
      actorUserId: user.id,
      includeCustomerEmail: false,
    });
    expect(trackingNumbers(all.csv)).toEqual(['FILTER-A', 'FILTER-B', 'FILTER-C']);
  });
});

describe('CSV import (C4)', () => {
  it('maps columns, validates rows and reports every problem', async () => {
    const { organization, user } = await seedTenant(context, {
      email: 'import@test.local',
      organizationName: 'Import Co',
    });

    const csv = [
      'Tracking Number,Carrier,Client Email,Country',
      'IMP-1,ups,buyer@example.com,US',
      'IMP-2,,not-an-email,US',
      ',dhl,buyer@example.com,DE',
    ].join('\n');

    const preview = await context.services.imports.preview({
      organizationId: organization.id,
      actorUserId: user.id,
      filename: 'shipments.csv',
      content: csv,
      // Column matching is exact after normalization; a synonym like
      // "Client Email" is never guessed at, so the mapping is explicit.
      mapping: { customer_email: 'Client Email', destination_country: 'Country' },
    });

    expect(preview.totalRows).toBe(3);
    expect(preview.validRows).toBe(1);
    expect(preview.invalidRows).toBe(2);
    expect(preview.errors.some((error) => error.errorCode === 'missing_tracking_number')).toBe(true);
    expect(preview.errors.some((error) => error.errorCode === 'invalid_email')).toBe(true);
    // Row numbers point at the real line in the file.
    expect(preview.errors.map((error) => error.rowNumber).sort()).toEqual([3, 4]);
  });

  it('rejects an impossible calendar date instead of silently rolling it over', async () => {
    const { organization, user } = await seedTenant(context, {
      email: 'baddate@test.local',
      organizationName: 'Bad Date Co',
    });

    // 2026-02-31 matches YYYY-MM-DD but is not a real day: JavaScript would
    // roll it over to 2026-03-03 and the shipment would be stored with the
    // wrong date if only the shape were validated.
    const csv = ['tracking_number,shipped_at,estimated_delivery_at', 'DATE-1,2026-02-31,2026-03-10'].join('\n');
    const preview = await context.services.imports.preview({
      organizationId: organization.id,
      actorUserId: user.id,
      filename: 'dates.csv',
      content: csv,
      mapping: {},
    });

    expect(preview.validRows).toBe(0);
    expect(preview.errors).toHaveLength(1);
    expect(preview.errors[0]?.errorCode).toBe('invalid_date');
    expect(preview.errors[0]?.message).toContain('shipped_at');
  });

  it('refuses to preview without a tracking_number column', async () => {
    const { organization, user } = await seedTenant(context, {
      email: 'nocol@test.local',
      organizationName: 'No Column Co',
    });

    await expect(
      context.services.imports.preview({
        organizationId: organization.id,
        actorUserId: user.id,
        filename: 'bad.csv',
        content: 'name,city\nWidget,London',
        mapping: {},
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rejects a file with more rows than the import limit', async () => {
    const { organization, user } = await seedTenant(context, {
      email: 'toomany@test.local',
      organizationName: 'Too Many Co',
    });

    const header = 'tracking_number\n';
    const rows = Array.from({ length: IMPORT_MAX_ROWS + 5 }, (_, index) => `TOOBIG-${index}`).join('\n');
    await expect(
      context.services.imports.preview({
        organizationId: organization.id,
        actorUserId: user.id,
        filename: 'huge.csv',
        content: header + rows,
        mapping: {},
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('never lets a formula-leading cell reach a spreadsheet', async () => {
    // The escaping guarantee itself.
    expect(escapeCsvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(escapeCsvCell('+1')).toBe("'+1");
    expect(escapeCsvCell('normal')).toBe('normal');

    const { organization, user } = await seedTenant(context, {
      email: 'formula@test.local',
      organizationName: 'Formula Co',
    });

    // A row whose failing cell begins with '='.
    const csv = ['tracking_number,customer_email', 'FORMULA-1,=not an email'].join('\n');
    const preview = await context.services.imports.preview({
      organizationId: organization.id,
      actorUserId: user.id,
      filename: 'formula.csv',
      content: csv,
      mapping: {},
    });

    expect(preview.errors).toHaveLength(1);

    // The error report carries only the row number, code and reason, so no
    // submitted value can ever be rendered as a live formula.
    const report = await context.services.imports.errorReportCsv(organization.id, preview.importId);
    expect(report).toContain('row_number');
    expect(report).not.toMatch(/^[^\n]*,\s*=|\r\n[0-9]+,[^,]*,\s*=/m);

    // The created CSV export escapes every cell it writes.
    const created = await context.services.shipments.create(
      organization.id,
      user.id,
      {
        trackingNumber: 'EXPORT-FORMULA-1',
        carrierCode: 'manual',
        orderReference: '=SUM(1:9)',
        publicReference: null,
        customerName: '+1',
        customerEmail: null,
        destinationCountry: null,
        shippedAt: null,
        estimatedDeliveryAt: null,
        internalNotes: null,
      },
    );
    expect(created.shipment.id).toBeTruthy();

    const exported = await context.services.exports.shipmentsCsv({
      organizationId: organization.id,
      actorUserId: user.id,
      includeCustomerEmail: false,
    });
    expect(exported.csv).toContain("'=SUM(1:9)");

    // No exported cell may begin with a formula trigger.
    const { rows } = parseCsv(exported.csv);
    for (const row of rows) {
      for (const cell of row) {
        expect(['=', '+', '-', '@']).not.toContain(cell.charAt(0));
      }
    }
  });
});