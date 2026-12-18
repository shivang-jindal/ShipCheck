/**
 * Operations dashboard and delivery analytics (Part C / C3.1, C3.9).
 *
 * Every metric is derived from shipment and event records. Sample sizes and
 * the data window are always shown, and carrier comparisons are only produced
 * with an explicit warning about comparability.
 */

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';

import {
  EXCEPTION_ROOT_CAUSE_LABELS,
  EXCEPTION_SLA_TARGETS,
  SHIPMENT_STATUS_LABELS,
  addDaysIso,
  daysBetweenIso,
  todayIso,
  type ExceptionRootCause,
  type ExceptionSeverity,
  type ShipmentStatus,
} from '@shipcheck/shared';

import type { AppDatabase } from '../db/client.js';
import { shipmentExceptions, shipments } from '../db/schema.js';
import type { ExceptionService } from './exception.service.js';
import { carrierName } from './shipment.service.js';

export interface OperationsDashboard {
  generatedAt: string;
  range: { from: string; to: string };
  counts: Record<ShipmentStatus, number>;
  totals: number;
  openExceptions: number;
  untrackedWithoutCarrier: number;
  staleShipments: number;
  recentExceptions: Array<{
    id: string;
    trackingNumber: string;
    type: string;
    severity: string;
    openedAt: string;
  }>;
  oldestOpenExceptionHours: number;
  carrierBreakdown: Array<{ carrierCode: string; carrierName: string; count: number; exceptions: number }>;
  agingList: Array<{
    shipmentId: string;
    trackingNumber: string;
    customerName: string | null;
    carrierCode: string;
    status: ShipmentStatus;
    lastEventAt: string | null;
    ageHours: number;
    openExceptions: number;
  }>;
  definitions: Record<string, string>;
}

export class ReportService {
  constructor(
    private readonly db: AppDatabase,
    private readonly exceptions: ExceptionService,
  ) {}

  async dashboard(organizationId: string, range: { from?: string; to?: string }): Promise<OperationsDashboard> {
    const to = range.to ?? todayIso('UTC');
    const from = range.from ?? `${to.slice(0, 7)}-01`;

    const statusRows = await this.db
      .select({ status: shipments.status, total: sql<number>`count(*)::int` })
      .from(shipments)
      .where(
        and(
          eq(shipments.organizationId, organizationId),
          sql`${shipments.archivedAt} is null`,
        ),
      )
      .groupBy(shipments.status);

    const counts = Object.fromEntries(statusRows.map((row) => [row.status, row.total])) as Record<
      ShipmentStatus,
      number
    >;
    const totals = statusRows.reduce((sum, row) => sum + row.total, 0);

    const exceptionSummary = await this.exceptions.summary(organizationId);

    const manualRows = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(shipments)
      .where(
        and(
          eq(shipments.organizationId, organizationId),
          eq(shipments.carrierCode, 'manual'),
          sql`${shipments.archivedAt} is null`,
        ),
      );

    const staleCutoff = new Date(Date.now() - 72 * 3_600_000);
    const staleRows = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(shipments)
      .where(
        and(
          eq(shipments.organizationId, organizationId),
          sql`${shipments.archivedAt} is null`,
          sql`${shipments.status} in ('label_created','in_transit','out_for_delivery')`,
          sql`(${shipments.lastEventAt} is null or ${shipments.lastEventAt} < ${staleCutoff})`,
        ),
      );

    const recentExceptions = await this.db
      .select({
        id: shipmentExceptions.id,
        trackingNumber: shipments.trackingNumber,
        type: shipmentExceptions.type,
        severity: shipmentExceptions.severity,
        openedAt: shipmentExceptions.openedAt,
      })
      .from(shipmentExceptions)
      .innerJoin(shipments, eq(shipments.id, shipmentExceptions.shipmentId))
      .where(
        and(
          eq(shipmentExceptions.organizationId, organizationId),
          inArray(shipmentExceptions.status, ['open', 'acknowledged']),
        ),
      )
      .orderBy(desc(shipmentExceptions.openedAt))
      .limit(10);

    /**
     * Per-carrier counts.
     *
     * The per-shipment exception count is computed in an inner query first.
     * Selecting it directly alongside `GROUP BY carrier_code` would reference
     * `shipments.id` from an ungrouped outer query, which PostgreSQL rejects.
     */
    const carrierRows = await this.db.execute<{
      carrier_code: string;
      total: number;
      exceptions: number;
    }>(sql`
      select per_carrier.carrier_code,
             count(*)::int as total,
             coalesce(sum(per_carrier.exceptions), 0)::int as exceptions
        from (
          select s.carrier_code,
                 (select count(*)::int
                    from shipment_exceptions e
                   where e.shipment_id = s.id
                     and e.status in ('open','acknowledged')) as exceptions
            from shipments s
           where s.organization_id = ${organizationId}
             and s.archived_at is null
        ) as per_carrier
       group by per_carrier.carrier_code
       order by count(*) desc
    `).then((result) => result.rows);

    const agingList = await this.db
      .select({
        shipmentId: shipments.id,
        trackingNumber: shipments.trackingNumber,
        customerName: shipments.customerName,
        carrierCode: shipments.carrierCode,
        status: shipments.status,
        lastEventAt: shipments.lastEventAt,
        openExceptions: sql<number>`(
          select count(*)::int from shipment_exceptions e
           where e.shipment_id = shipments.id and e.status in ('open','acknowledged')
        )`,
      })
      .from(shipments)
      .where(
        and(
          eq(shipments.organizationId, organizationId),
          sql`${shipments.archivedAt} is null`,
          inArray(shipments.status, ['label_created', 'in_transit', 'out_for_delivery', 'exception']),
        ),
      )
      .orderBy(sql`${shipments.lastEventAt} asc nulls first`)
      .limit(15);

    return {
      generatedAt: new Date().toISOString(),
      range: { from, to },
      counts,
      totals,
      openExceptions:
        (exceptionSummary.byStatus.open ?? 0) + (exceptionSummary.byStatus.acknowledged ?? 0),
      untrackedWithoutCarrier: manualRows[0]?.total ?? 0,
      staleShipments: staleRows[0]?.total ?? 0,
      recentExceptions: recentExceptions.map((row) => ({
        ...row,
        openedAt: row.openedAt.toISOString(),
      })),
      oldestOpenExceptionHours: exceptionSummary.oldestOpenHours,
      carrierBreakdown: carrierRows.map((row) => ({
        carrierCode: row.carrier_code,
        carrierName: carrierName(row.carrier_code),
        count: Number(row.total),
        exceptions: Number(row.exceptions),
      })),
      agingList: agingList.map((row) => ({
        ...row,
        status: row.status as ShipmentStatus,
        lastEventAt: row.lastEventAt?.toISOString() ?? null,
        ageHours: row.lastEventAt
          ? Math.round((Date.now() - row.lastEventAt.getTime()) / 3_600_000)
          : -1,
      })),
      definitions: {
        labelCreated:
          'Shipments registered in ShipCheck with no carrier data received yet. They are not "delayed" by ShipCheck.',
        inTransit: 'Latest meaningful event maps to "in transit".',
        outForDelivery: 'Latest meaningful event maps to "out for delivery".',
        delivered: 'A carrier-reported or manually recorded delivery event exists.',
        exception: 'The latest meaningful event is a delivery exception, failed delivery or address issue.',
        returnedToSender: 'The shipment was returned to the sender.',
        unknown: 'The event code was not recognised. ShipCheck stores it safely and never guesses a meaning.',
        staleShipments:
          'No tracking event for more than 72 hours while the shipment is still moving. A carrier outage does NOT create this state; only shipment staleness does.',
      },
    };
  }

  /** Delivery outcomes, transit time and delay aging for a window. */
  async deliveryReport(
    organizationId: string,
    options: { from?: string; to?: string; carrierCode?: string },
  ) {
    const to = options.to ?? todayIso('UTC');
    const from = options.from ?? `${to.slice(0, 4)}-01-01`;

    const filters = [
      eq(shipments.organizationId, organizationId),
      gte(shipments.createdAt, new Date(`${from}T00:00:00.000Z`)),
      lte(shipments.createdAt, new Date(`${to}T23:59:59.999Z`)),
    ];
    if (options.carrierCode) filters.push(eq(shipments.carrierCode, options.carrierCode));

    const outcomeRows = await this.db
      .select({ status: shipments.status, total: sql<number>`count(*)::int` })
      .from(shipments)
      .where(and(...filters))
      .groupBy(shipments.status);

    // Average transit time only where BOTH endpoints are known.
    const transit = await this.db
      .select({
        carrierCode: shipments.carrierCode,
        sampleSize: sql<number>`count(*)::int`,
        averageHours: sql<number>`coalesce(round(avg(extract(epoch from (${shipments.deliveredAt} - ${shipments.shippedAt})) / 3600)::numeric, 1), 0)::bigint`,
      })
      .from(shipments)
      .where(
        and(
          ...filters,
          sql`${shipments.deliveredAt} is not null and ${shipments.shippedAt} is not null`,
        ),
      )
      .groupBy(shipments.carrierCode);

    const exceptionRows = await this.exceptions.openedBetween(
      organizationId,
      new Date(`${from}T00:00:00.000Z`),
      new Date(`${to}T23:59:59.999Z`),
    );

    const byCarrier: Record<string, { total: number; critical: number }> = {};
    for (const row of exceptionRows) {
      const entry = byCarrier[row.carrierCode] ?? { total: 0, critical: 0 };
      entry.total += 1;
      if (row.severity === 'critical') entry.critical += 1;
      byCarrier[row.carrierCode] = entry;
    }

    const sampleSize = transit.reduce((sum, row) => sum + row.sampleSize, 0);

    /*
     * Estimated-delivery performance.
     *
     * `estimated_delivery_at` is a date chosen by the operator, stored at
     * midnight UTC, so "on time" compares calendar days rather than instants:
     * a parcel delivered at 17:00 on the estimated day is on time.
     */
    const etaAggregate = (
      await this.db
        .select({
          deliveredWithEta: sql<number>`count(*) filter (
            where ${shipments.deliveredAt} is not null and ${shipments.estimatedDeliveryAt} is not null
          )::int`,
          onTime: sql<number>`count(*) filter (
            where ${shipments.deliveredAt} is not null
              and ${shipments.estimatedDeliveryAt} is not null
              and ${shipments.deliveredAt}::date <= ${shipments.estimatedDeliveryAt}::date
          )::int`,
          late: sql<number>`count(*) filter (
            where ${shipments.deliveredAt} is not null
              and ${shipments.estimatedDeliveryAt} is not null
              and ${shipments.deliveredAt}::date > ${shipments.estimatedDeliveryAt}::date
          )::int`,
          averageDelayHours: sql<number>`coalesce(round(avg(
            case when ${shipments.deliveredAt} is not null
                      and ${shipments.estimatedDeliveryAt} is not null
                      and ${shipments.deliveredAt}::date > ${shipments.estimatedDeliveryAt}::date
                 then extract(epoch from (${shipments.deliveredAt} - ${shipments.estimatedDeliveryAt})) / 3600
            end
          )::numeric, 1), 0)::float8`,
        })
        .from(shipments)
        .where(and(...filters))
    )[0];

    const atRiskFilters = [
      ...filters,
      isNull(shipments.archivedAt),
      isNotNull(shipments.estimatedDeliveryAt),
      sql`${shipments.estimatedDeliveryAt} < now()`,
      sql`${shipments.status} not in ('delivered','returned_to_sender')`,
    ];
    const atRiskCount =
      (
        await this.db
          .select({ total: count() })
          .from(shipments)
          .where(and(...atRiskFilters))
      )[0]?.total ?? 0;
    const atRiskRows = await this.db
      .select({
        shipmentId: shipments.id,
        trackingNumber: shipments.trackingNumber,
        customerName: shipments.customerName,
        carrierCode: shipments.carrierCode,
        status: shipments.status,
        estimatedDeliveryAt: shipments.estimatedDeliveryAt,
        lastEventAt: shipments.lastEventAt,
      })
      .from(shipments)
      .where(and(...atRiskFilters))
      .orderBy(asc(shipments.estimatedDeliveryAt))
      .limit(10);

    const deliveredWithEta = etaAggregate?.deliveredWithEta ?? 0;
    const onTime = etaAggregate?.onTime ?? 0;

    return {
      range: { from, to },
      outcomes: outcomeRows.map((row) => ({
        status: row.status as ShipmentStatus,
        label: SHIPMENT_STATUS_LABELS[row.status as ShipmentStatus] ?? row.status,
        count: row.total,
        share:
          outcomeRows.reduce((sum, item) => sum + item.total, 0) > 0
            ? Math.round((row.total / outcomeRows.reduce((sum, item) => sum + item.total, 0)) * 100)
            : 0,
      })),
      totalShipments: outcomeRows.reduce((sum, row) => sum + row.total, 0),
      averageTransitHoursByCarrier: transit.map((row) => ({
        carrierCode: row.carrierCode,
        carrierName: carrierName(row.carrierCode),
        sampleSize: row.sampleSize,
        averageHours: Number(row.averageHours),
      })),
      exceptionsByCarrier: Object.entries(byCarrier).map(([carrierCode, value]) => ({
        carrierCode,
        carrierName: carrierName(carrierCode),
        total: value.total,
        critical: value.critical,
      })),
      etaPerformance: {
        deliveredWithEta,
        onTime,
        late: etaAggregate?.late ?? 0,
        /** null, not 0%, when no delivered shipment has an estimate. */
        onTimeRate:
          deliveredWithEta > 0 ? Math.round((onTime / deliveredWithEta) * 100) : null,
        averageDelayHours: Number(etaAggregate?.averageDelayHours ?? 0),
        atRiskCount,
        atRisk: atRiskRows.map((row) => ({
          shipmentId: row.shipmentId,
          trackingNumber: row.trackingNumber,
          customerName: row.customerName,
          carrierCode: row.carrierCode,
          carrierName: carrierName(row.carrierCode),
          status: row.status as ShipmentStatus,
          estimatedDeliveryAt: row.estimatedDeliveryAt!.toISOString(),
          lastEventAt: row.lastEventAt?.toISOString() ?? null,
          daysLate: Math.max(
            0,
            Math.floor((Date.now() - row.estimatedDeliveryAt!.getTime()) / 86_400_000),
          ),
        })),
      },
      delayAging: await this.delayBuckets(organizationId, from, to),
      warnings: [
        `Average transit time is based on ${sampleSize} delivered shipment(s) with both a ship date and a delivery date. Small samples are not comparable.`,
        'On-time rate only counts delivered shipments that had an estimated delivery date. It is null when nothing in range has both dates.',
        'Carrier performance is not ranked. Routes, services and data quality differ, so a comparison here would be misleading.',
        'Manual entries are included and labelled as manual; they are not carrier-confirmed data.',
      ],
    };
  }

  private async delayBuckets(organizationId: string, from: string, to: string) {
    const rows = await this.db
      .select({
        openedAt: shipmentExceptions.openedAt,
        resolvedAt: shipmentExceptions.resolvedAt,
      })
      .from(shipmentExceptions)
      .where(
        and(
          eq(shipmentExceptions.organizationId, organizationId),
          gte(shipmentExceptions.openedAt, new Date(`${from}T00:00:00.000Z`)),
          lte(shipmentExceptions.openedAt, new Date(`${to}T23:59:59.999Z`)),
        ),
      );

    const buckets = [
      { label: 'Under 4 hours', maxHours: 4, count: 0, totalHours: 0 },
      { label: '4-24 hours', maxHours: 24, count: 0, totalHours: 0 },
      { label: '1-3 days', maxHours: 72, count: 0, totalHours: 0 },
      { label: 'More than 3 days', maxHours: Number.POSITIVE_INFINITY, count: 0, totalHours: 0 },
    ];

    for (const row of rows) {
      const hours = Math.round(
        ((row.resolvedAt ?? new Date()).getTime() - row.openedAt.getTime()) / 3_600_000,
      );
      for (const bucket of buckets) {
        if (hours < bucket.maxHours) {
          bucket.count += 1;
          bucket.totalHours += hours;
          break;
        }
      }
    }
    return buckets.map((bucket) => ({
      label: bucket.label,
      maxHours: bucket.maxHours,
      count: bucket.count,
      averageHours: bucket.count > 0 ? Math.round(bucket.totalHours / bucket.count) : 0,
    }));
  }

  /**
   * Carrier SLA scorecards.
   *
   * Delivery performance uses shipments created in the window (the same rule
   * as the delivery report); exception response uses exceptions opened in the
   * window. A score is only shown when at least one component has data, and
   * every carrier carries a confidence label because a 3-shipment sample is
   * not a scorecard.
   */
  async carrierScorecards(organizationId: string, options: { from?: string; to?: string }) {
    const to = options.to ?? todayIso('UTC');
    const from = options.from ?? addDaysIso(to, -29);
    const fromInstant = new Date(`${from}T00:00:00.000Z`);
    const toInstant = new Date(`${to}T23:59:59.999Z`);

    const shipmentRows = await this.db
      .select({
        carrierCode: shipments.carrierCode,
        total: sql<number>`count(*)::int`,
        delivered: sql<number>`count(*) filter (where ${shipments.deliveredAt} is not null)::int`,
        deliveredWithEta: sql<number>`count(*) filter (
          where ${shipments.deliveredAt} is not null and ${shipments.estimatedDeliveryAt} is not null
        )::int`,
        onTime: sql<number>`count(*) filter (
          where ${shipments.deliveredAt} is not null
            and ${shipments.estimatedDeliveryAt} is not null
            and ${shipments.deliveredAt}::date <= ${shipments.estimatedDeliveryAt}::date
        )::int`,
      })
      .from(shipments)
      .where(
        and(
          eq(shipments.organizationId, organizationId),
          gte(shipments.createdAt, fromInstant),
          lte(shipments.createdAt, toInstant),
        ),
      )
      .groupBy(shipments.carrierCode);

    const exceptionRows = await this.db
      .select({
        carrierCode: shipments.carrierCode,
        severity: shipmentExceptions.severity,
        status: shipmentExceptions.status,
        openedAt: shipmentExceptions.openedAt,
        acknowledgedAt: shipmentExceptions.acknowledgedAt,
        resolvedAt: shipmentExceptions.resolvedAt,
      })
      .from(shipmentExceptions)
      .innerJoin(shipments, eq(shipments.id, shipmentExceptions.shipmentId))
      .where(
        and(
          eq(shipmentExceptions.organizationId, organizationId),
          gte(shipmentExceptions.openedAt, fromInstant),
          lte(shipmentExceptions.openedAt, toInstant),
        ),
      );

    interface Accumulator {
      totalShipments: number;
      delivered: number;
      deliveredWithEta: number;
      onTime: number;
      exceptions: number;
      openExceptions: number;
      ackEvaluated: number;
      ackBreaches: number;
      ackHoursTotal: number;
      ackMeasured: number;
      resolveEvaluated: number;
      resolveBreaches: number;
      resolveHoursTotal: number;
      resolveMeasured: number;
      breachesBySeverity: Record<string, number>;
    }

    const stats = new Map<string, Accumulator>();
    const ensure = (carrierCode: string): Accumulator => {
      const existing = stats.get(carrierCode);
      if (existing) return existing;
      const created: Accumulator = {
        totalShipments: 0,
        delivered: 0,
        deliveredWithEta: 0,
        onTime: 0,
        exceptions: 0,
        openExceptions: 0,
        ackEvaluated: 0,
        ackBreaches: 0,
        ackHoursTotal: 0,
        ackMeasured: 0,
        resolveEvaluated: 0,
        resolveBreaches: 0,
        resolveHoursTotal: 0,
        resolveMeasured: 0,
        breachesBySeverity: {},
      };
      stats.set(carrierCode, created);
      return created;
    };

    for (const row of shipmentRows) {
      const entry = ensure(row.carrierCode);
      entry.totalShipments = row.total;
      entry.delivered = row.delivered;
      entry.deliveredWithEta = row.deliveredWithEta;
      entry.onTime = row.onTime;
    }

    const now = Date.now();
    for (const row of exceptionRows) {
      const entry = ensure(row.carrierCode);
      const target = EXCEPTION_SLA_TARGETS[row.severity as ExceptionSeverity] ?? EXCEPTION_SLA_TARGETS.medium;
      entry.exceptions += 1;
      const isOpen = row.status === 'open' || row.status === 'acknowledged';
      if (isOpen) entry.openExceptions += 1;

      const firstResponse = row.acknowledgedAt ?? row.resolvedAt;
      const ackHours = firstResponse
        ? (firstResponse.getTime() - row.openedAt.getTime()) / 3_600_000
        : null;
      if (ackHours !== null) {
        entry.ackEvaluated += 1;
        entry.ackHoursTotal += ackHours;
        entry.ackMeasured += 1;
        if (ackHours > target.acknowledgeHours) {
          entry.ackBreaches += 1;
          entry.breachesBySeverity[row.severity] = (entry.breachesBySeverity[row.severity] ?? 0) + 1;
        }
      } else if (isOpen) {
        entry.ackEvaluated += 1;
        const age = (now - row.openedAt.getTime()) / 3_600_000;
        if (age > target.acknowledgeHours) {
          entry.ackBreaches += 1;
          entry.breachesBySeverity[row.severity] = (entry.breachesBySeverity[row.severity] ?? 0) + 1;
        }
      }

      const resolveHours = row.resolvedAt
        ? (row.resolvedAt.getTime() - row.openedAt.getTime()) / 3_600_000
        : null;
      if (resolveHours !== null) {
        entry.resolveEvaluated += 1;
        entry.resolveHoursTotal += resolveHours;
        entry.resolveMeasured += 1;
        if (resolveHours > target.resolveHours) entry.resolveBreaches += 1;
      } else if (isOpen) {
        entry.resolveEvaluated += 1;
        const age = (now - row.openedAt.getTime()) / 3_600_000;
        if (age > target.resolveHours) entry.resolveBreaches += 1;
      }
    }

    const carriers = [...stats.entries()]
      .map(([carrierCode, entry]) => {
        const onTimeRate =
          entry.deliveredWithEta > 0
            ? Math.round((entry.onTime / entry.deliveredWithEta) * 100)
            : null;
        const ackCompliance =
          entry.ackEvaluated > 0
            ? Math.round(((entry.ackEvaluated - entry.ackBreaches) / entry.ackEvaluated) * 100)
            : null;
        const resolveCompliance =
          entry.resolveEvaluated > 0
            ? Math.round(((entry.resolveEvaluated - entry.resolveBreaches) / entry.resolveEvaluated) * 100)
            : null;

        const components = [
          { weight: 0.5, value: onTimeRate },
          { weight: 0.25, value: ackCompliance },
          { weight: 0.25, value: resolveCompliance },
        ].filter((component): component is { weight: number; value: number } => component.value !== null);
        const weightSum = components.reduce((sum, component) => sum + component.weight, 0);
        const score =
          weightSum > 0
            ? Math.round(
                components.reduce((sum, component) => sum + component.value * component.weight, 0) /
                  weightSum,
              )
            : null;

        const measured = entry.deliveredWithEta + entry.exceptions;
        return {
          carrierCode,
          carrierName: carrierName(carrierCode),
          score,
          grade:
            score === null ? 'n/a' : score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F',
          confidence:
            measured < 5 ? ('insufficient' as const) : entry.totalShipments < 20 && entry.exceptions < 10 ? ('early' as const) : ('ok' as const),
          sample: {
            shipments: entry.totalShipments,
            delivered: entry.delivered,
            deliveredWithEta: entry.deliveredWithEta,
            exceptions: entry.exceptions,
            openExceptions: entry.openExceptions,
          },
          delivery: {
            deliveredWithEta: entry.deliveredWithEta,
            onTime: entry.onTime,
            late: entry.deliveredWithEta - entry.onTime,
            onTimeRate,
          },
          response: {
            averageAckHours:
              entry.ackMeasured > 0 ? round1(entry.ackHoursTotal / entry.ackMeasured) : null,
            averageResolveHours:
              entry.resolveMeasured > 0 ? round1(entry.resolveHoursTotal / entry.resolveMeasured) : null,
            ackCompliance,
            resolveCompliance,
            ackBreaches: entry.ackBreaches,
            resolveBreaches: entry.resolveBreaches,
          },
        };
      })
      .sort((a, b) => {
        // Carriers without enough data are listed last, never ranked.
        if (a.confidence === 'insufficient' && b.confidence !== 'insufficient') return 1;
        if (b.confidence === 'insufficient' && a.confidence !== 'insufficient') return -1;
        return (b.score ?? -1) - (a.score ?? -1) || a.carrierName.localeCompare(b.carrierName);
      });

    return {
      range: { from, to },
      slaTargets: (Object.entries(EXCEPTION_SLA_TARGETS) as Array<[ExceptionSeverity, { acknowledgeHours: number; resolveHours: number }]>).map(
        ([severity, target]) => ({ severity, ...target }),
      ),
      carriers,
      warnings: [
        'A scorecard mixes two windows: delivery performance counts shipments CREATED in the range, exception response counts exceptions OPENED in the range.',
        'Scores are only shown when a component has data; each component keeps its own sample size. Carriers with fewer than 5 measured rows are marked "insufficient" and are not ranked.',
        'Routes, services, package mixes and data quality differ between carriers, so a score compares recorded data quality as much as carrier performance.',
        'SLA targets are operational targets set by ShipCheck, not contractual carrier commitments.',
      ],
      definitions: {
        onTime:
          'Delivered on or before the estimated delivery date (calendar day), only for shipments with both a delivery and an estimate.',
        ackCompliance:
          'Share of exceptions whose first human response (acknowledge or resolve) met the per-severity acknowledge target. Unanswered open exceptions past the target count as breaches.',
        resolveCompliance:
          'Share of exceptions resolved within the per-severity resolve target. Still-open exceptions past the target count as breaches.',
        confidence:
          '"insufficient" below 5 measured rows, "early" below 20 shipments and 10 exceptions, otherwise "ok".',
      },
    };
  }

  /**
   * Root-cause tagging trends.
   *
   * Counts exceptions opened in the window by the human-assigned root cause,
   * compares them with the previous window of the same length, and returns a
   * per-bucket series. Untagged exceptions are reported separately, never
   * guessed into a cause.
   */
  async rootCauseTrends(
    organizationId: string,
    options: { from?: string; to?: string; bucket: 'week' | 'month' },
  ) {
    const to = options.to ?? todayIso('UTC');
    const from = options.from ?? addDaysIso(to, -89);
    const days = daysBetweenIso(from, to) + 1;
    const previousTo = addDaysIso(from, -1);
    const previousFrom = addDaysIso(previousTo, -(days - 1));

    const load = (rangeFrom: string, rangeTo: string) =>
      this.db
        .select({
          rootCause: shipmentExceptions.rootCause,
          type: shipmentExceptions.type,
          carrierCode: shipments.carrierCode,
          status: shipmentExceptions.status,
          openedAt: shipmentExceptions.openedAt,
          resolvedAt: shipmentExceptions.resolvedAt,
        })
        .from(shipmentExceptions)
        .innerJoin(shipments, eq(shipments.id, shipmentExceptions.shipmentId))
        .where(
          and(
            eq(shipmentExceptions.organizationId, organizationId),
            gte(shipmentExceptions.openedAt, new Date(`${rangeFrom}T00:00:00.000Z`)),
            lte(shipmentExceptions.openedAt, new Date(`${rangeTo}T23:59:59.999Z`)),
          ),
        );

    const [current, previous] = await Promise.all([load(from, to), load(previousFrom, previousTo)]);

    interface CauseAccumulator {
      count: number;
      open: number;
      resolved: number;
      resolutionHoursTotal: number;
    }
    const accumulate = (rows: typeof current) => {
      const map = new Map<string, CauseAccumulator>();
      for (const row of rows) {
        const key = row.rootCause ?? 'untagged';
        const entry = map.get(key) ?? { count: 0, open: 0, resolved: 0, resolutionHoursTotal: 0 };
        entry.count += 1;
        if (row.status === 'open' || row.status === 'acknowledged') entry.open += 1;
        if (row.resolvedAt) {
          entry.resolved += 1;
          entry.resolutionHoursTotal +=
            (row.resolvedAt.getTime() - row.openedAt.getTime()) / 3_600_000;
        }
        map.set(key, entry);
      }
      return map;
    };
    const currentByCause = accumulate(current);
    const previousByCause = accumulate(previous);

    const totalCurrent = current.length;
    const causes = [...currentByCause.entries()]
      .map(([key, entry]) => {
        const previousCount = previousByCause.get(key)?.count ?? 0;
        return {
          rootCause: key,
          label:
            key === 'untagged'
              ? 'Untagged'
              : EXCEPTION_ROOT_CAUSE_LABELS[key as ExceptionRootCause] ?? key,
          count: entry.count,
          sharePercent: totalCurrent > 0 ? Math.round((entry.count / totalCurrent) * 100) : 0,
          openCount: entry.open,
          resolvedCount: entry.resolved,
          averageResolutionHours:
            entry.resolved > 0 ? round1(entry.resolutionHoursTotal / entry.resolved) : null,
          previousCount,
          changePercent:
            previousCount > 0
              ? Math.round(((entry.count - previousCount) / previousCount) * 100)
              : entry.count > 0
                ? 100
                : 0,
        };
      })
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

    const seriesMap = new Map<string, number>();
    for (const row of current) {
      const key = row.rootCause ?? 'untagged';
      const bucket = bucketStart(row.openedAt.toISOString().slice(0, 10), options.bucket);
      const seriesKey = `${bucket}:${key}`;
      seriesMap.set(seriesKey, (seriesMap.get(seriesKey) ?? 0) + 1);
    }
    const series = [...seriesMap.entries()]
      .map(([key, count]) => {
        const [bucketStartDate, rootCause] = key.split(':');
        return { bucketStart: bucketStartDate!, rootCause: rootCause!, count };
      })
      .sort((a, b) => a.bucketStart.localeCompare(b.bucketStart) || a.rootCause.localeCompare(b.rootCause));

    const tagged = current.filter((row) => row.rootCause !== null).length;
    return {
      range: { from, to },
      previousRange: { from: previousFrom, to: previousTo },
      bucket: options.bucket,
      totals: {
        exceptions: totalCurrent,
        tagged,
        untagged: totalCurrent - tagged,
        taggedSharePercent: totalCurrent > 0 ? Math.round((tagged / totalCurrent) * 100) : 0,
        previousExceptions: previous.length,
        changePercent:
          previous.length > 0
            ? Math.round(((totalCurrent - previous.length) / previous.length) * 100)
            : totalCurrent > 0
              ? 100
              : 0,
      },
      causes,
      series,
      warnings: [
        'A root cause is a person’s judgement recorded with who set it and when. It is not carrier data and ShipCheck never infers it.',
        `Change compares with the previous ${days} days (${previousFrom} to ${previousTo}). A small count makes a percentage change noisy.`,
        'Untagged exceptions are listed as their own row so the gap is visible instead of silently attributed.',
      ],
    };
  }

  async countShipments(organizationId: string) {
    const rows = await this.db
      .select({ total: count() })
      .from(shipments)
      .where(eq(shipments.organizationId, organizationId));
    return rows[0]?.total ?? 0;
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Monday (week) or the first of the month (month) that a date belongs to. */
function bucketStart(date: string, bucket: 'week' | 'month'): string {
  if (bucket === 'month') return `${date.slice(0, 7)}-01`;
  const value = new Date(`${date}T00:00:00.000Z`);
  const weekday = (value.getUTCDay() + 6) % 7; // Monday = 0
  value.setUTCDate(value.getUTCDate() - weekday);
  return value.toISOString().slice(0, 10);
}