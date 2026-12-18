/**
 * Delivery analytics (C3.9).
 *
 * Sample sizes and warnings are always shown. Carriers are never ranked,
 * because a comparison here would be misleading.
 */

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import { CARRIER_CATALOGUE } from '@shipcheck/shared';

import { api } from '../lib/api';
import { todayIso } from '../lib/format';
import { useSession } from '../lib/session';
import {
  Alert,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  TableSkeleton,
} from '../components/ui';
import { BarChart, MetricCard, ProportionBars, ShipmentStatusBadge } from '../components/patterns';

interface DeliveryReport {
  range: { from: string; to: string };
  outcomes: Array<{ status: string; label: string; count: number; share: number }>;
  totalShipments: number;
  averageTransitHoursByCarrier: Array<{
    carrierCode: string;
    carrierName: string;
    sampleSize: number;
    averageHours: number;
  }>;
  exceptionsByCarrier: Array<{
    carrierCode: string;
    carrierName: string;
    total: number;
    critical: number;
  }>;
  etaPerformance: {
    deliveredWithEta: number;
    onTime: number;
    late: number;
    onTimeRate: number | null;
    averageDelayHours: number;
    atRiskCount: number;
    atRisk: Array<{
      shipmentId: string;
      trackingNumber: string;
      customerName: string | null;
      carrierCode: string;
      carrierName: string;
      status: string;
      estimatedDeliveryAt: string;
      lastEventAt: string | null;
      daysLate: number;
    }>;
  };
  delayAging: Array<{ label: string; count: number; averageHours: number }>;
  warnings: string[];
}

export function AnalyticsPage() {
  const { activeOrganizationId } = useSession();
  const [from, setFrom] = useState(`${todayIso().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(todayIso());
  const [carrierCode, setCarrierCode] = useState('');
  const rangeInvalid = Boolean(from && to && from > to);

  const report = useQuery({
    queryKey: ['shipcheck', activeOrganizationId, 'delivery', from, to, carrierCode],
    queryFn: () =>
      api.get<DeliveryReport>(
        `/${activeOrganizationId}/reports/delivery?${new URLSearchParams({
          from,
          to,
          ...(carrierCode ? { carrierCode } : {}),
        })}`,
      ),
    enabled: Boolean(activeOrganizationId) && !rangeInvalid,
  });

  const data = report.data;
  const delivered = data?.outcomes.find((row) => row.status === 'delivered')?.count ?? 0;

  return (
    <>
      <PageHeader
        title="Analytics"
        description="What your recorded shipment data shows, with the limits of that data made explicit."
      />

      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From">
            {({ id }) => (
              <Input id={id} type="date" max={to || undefined} value={from} onChange={(event) => setFrom(event.target.value)} />
            )}
          </Field>
          <Field label="To" error={rangeInvalid ? 'Choose a date on or after the start date.' : undefined}>
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                type="date"
                min={from || undefined}
                aria-describedby={describedBy}
                invalid={invalid}
                value={to}
                onChange={(event) => setTo(event.target.value)}
              />
            )}
          </Field>
          <Field label="Carrier">
            {({ id }) => (
              <Select id={id} value={carrierCode} onChange={(event) => setCarrierCode(event.target.value)}>
                <option value="">All carriers</option>
                {CARRIER_CATALOGUE.map((carrier) => (
                  <option key={carrier.code} value={carrier.code}>
                    {carrier.displayName}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {report.isFetching && !rangeInvalid ? (
            <span role="status" className="flex items-center gap-1.5 pb-2 text-xs text-ink-muted">
              <Spinner className="h-3 w-3" /> Updating…
            </span>
          ) : null}
        </div>
      </Card>

      {rangeInvalid ? (
        <Card>
          <Alert tone="warning">
            The start date is after the end date, so nothing is loaded. Adjust the range to see the report.
          </Alert>
        </Card>
      ) : report.isLoading ? (
        <Card>
          <TableSkeleton rows={4} columns={4} />
        </Card>
      ) : report.isError ? (
        <Card>
          <ErrorState message="Could not load the delivery report." onRetry={() => void report.refetch()} />
        </Card>
      ) : null}

      {data && !rangeInvalid ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              label="Shipments in range"
              value={data.totalShipments}
              hint={`${data.range.from} to ${data.range.to}`}
            />
            <MetricCard
              label="Delivered"
              value={delivered}
              hint={
                data.totalShipments > 0
                  ? `${Math.round((delivered / data.totalShipments) * 100)}% of shipments in range`
                  : 'No shipments in range'
              }
            />
            <MetricCard
              label="Exceptions opened"
              value={data.exceptionsByCarrier.reduce((sum, row) => sum + row.total, 0)}
              hint="Raised in this window."
            />
            <MetricCard
              label="Critical exceptions"
              value={data.exceptionsByCarrier.reduce((sum, row) => sum + row.critical, 0)}
              hint="Highest severity."
            />
          </div>

          <Card title="Read this before using the numbers">
            {data.warnings.length === 0 ? (
              <p className="text-meta text-ink-muted">No caveats apply to this range.</p>
            ) : (
              <ul className="list-disc space-y-1 pl-5 text-meta text-ink-muted">
                {data.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Outcome mix">
              <ProportionBars
                data={data.outcomes
                  .filter((row) => row.count > 0)
                  .map((row) => ({ label: row.label, value: row.count }))}
                emptyMessage="No shipments in this range."
                valueLabel="shipments"
              />
            </Card>

            <Card title="Outcome counts">
              <BarChart
                label="Shipment outcome counts"
                valueLabel="Shipments"
                emptyMessage="No shipments in this range."
                data={data.outcomes.map((row) => ({ label: row.label, value: row.count }))}
              />
            </Card>
          </div>

          <Card
            title="Average transit time"
            description="Only shipments with both a ship date and a delivery date are included. Small samples are not comparable."
          >
            {data.averageTransitHoursByCarrier.length === 0 ? (
              <EmptyState
                title="No delivered shipments"
                description="Transit time needs a ship date and a delivery date. Nothing in this range has both."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-meta">
                  <caption className="sr-only">Average transit hours by carrier</caption>
                  <thead>
                    <tr className="border-b border-line text-xs text-ink-muted uppercase">
                      <th scope="col" className="py-2 font-semibold">Carrier</th>
                      <th scope="col" className="py-2 text-right font-semibold">Sample size</th>
                      <th scope="col" className="py-2 text-right font-semibold">Average hours</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.averageTransitHoursByCarrier.map((row) => (
                      <tr key={row.carrierCode} className="border-b border-line last:border-0">
                        <td className="py-2 text-ink">{row.carrierName}</td>
                        <td className="tabular py-2 text-right">{row.sampleSize}</td>
                        <td className="tabular py-2 text-right">
                          {row.averageHours}
                          {row.sampleSize < 5 ? (
                            <span className="ml-2 text-xs text-ink-subtle">too small to compare</span>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card
            title="Estimated delivery performance"
            description="Only delivered shipments that had an estimated delivery date are scored. A delivery on the estimated day counts as on time, whatever the hour."
          >
            <div className="mb-4 grid gap-3 sm:grid-cols-3">
              <MetricCard
                label="On-time rate"
                value={
                  data.etaPerformance.onTimeRate === null
                    ? 'No sample'
                    : `${data.etaPerformance.onTimeRate}%`
                }
                hint={`${data.etaPerformance.onTime} on time of ${data.etaPerformance.deliveredWithEta} delivered with an estimate`}
              />
              <MetricCard
                label="Late deliveries"
                value={data.etaPerformance.late}
                hint={
                  data.etaPerformance.late > 0
                    ? `Average ${data.etaPerformance.averageDelayHours}h past the estimate`
                    : 'None past their estimate'
                }
              />
              <MetricCard
                label="Past estimate, still open"
                value={data.etaPerformance.atRiskCount}
                hint="Not delivered or returned, with an estimate in the past."
              />
            </div>
            {data.etaPerformance.atRisk.length === 0 ? (
              <EmptyState
                title="Nothing is past its estimate"
                description="Every open shipment in this range is either inside its estimated window or has no estimate."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-meta">
                  <caption className="sr-only">Open shipments past their estimated delivery date</caption>
                  <thead>
                    <tr className="border-b border-line text-xs text-ink-muted uppercase">
                      <th scope="col" className="py-2 font-semibold">Shipment</th>
                      <th scope="col" className="py-2 font-semibold">Carrier</th>
                      <th scope="col" className="py-2 font-semibold">Status</th>
                      <th scope="col" className="py-2 text-right font-semibold">Days past estimate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.etaPerformance.atRisk.map((row) => (
                      <tr key={row.shipmentId} className="border-b border-line last:border-0">
                        <td className="py-2">
                          <Link
                            to={`/${activeOrganizationId}/shipments/${row.shipmentId}`}
                            className="tabular text-ink underline"
                          >
                            {row.trackingNumber}
                          </Link>
                          {row.customerName ? (
                            <span className="ml-2 text-xs text-ink-subtle">{row.customerName}</span>
                          ) : null}
                        </td>
                        <td className="py-2 text-ink">{row.carrierName}</td>
                        <td className="py-2"><ShipmentStatusBadge status={row.status} /></td>
                        <td className="tabular py-2 text-right">{row.daysLate}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Exception time to resolution">
            <ProportionBars
              data={data.delayAging.map((row) => ({
                label: row.label,
                value: row.count,
                detail: row.count > 0 ? `Average ${row.averageHours}h` : undefined,
              }))}
              emptyMessage="No exceptions were opened in this range."
              valueLabel="exceptions"
            />
          </Card>

          <SlaAndCausesSection
            organizationId={activeOrganizationId ?? ''}
            from={from}
            to={to}
          />
        </div>
      ) : null}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Carrier SLA scorecards and root-cause trends                               */
/* -------------------------------------------------------------------------- */

interface CarrierScorecard {
  carrierCode: string;
  carrierName: string;
  score: number | null;
  grade: string;
  confidence: 'insufficient' | 'early' | 'ok';
  sample: {
    shipments: number;
    delivered: number;
    deliveredWithEta: number;
    exceptions: number;
    openExceptions: number;
  };
  delivery: { deliveredWithEta: number; onTime: number; late: number; onTimeRate: number | null };
  response: {
    averageAckHours: number | null;
    averageResolveHours: number | null;
    ackCompliance: number | null;
    resolveCompliance: number | null;
    ackBreaches: number;
    resolveBreaches: number;
  };
}

interface ScorecardReport {
  range: { from: string; to: string };
  slaTargets: Array<{ severity: string; acknowledgeHours: number; resolveHours: number }>;
  carriers: CarrierScorecard[];
  warnings: string[];
  definitions: Record<string, string>;
}

interface CauseTrend {
  rootCause: string;
  label: string;
  count: number;
  sharePercent: number;
  openCount: number;
  resolvedCount: number;
  averageResolutionHours: number | null;
  previousCount: number;
  changePercent: number;
}

interface RootCauseReport {
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  bucket: 'week' | 'month';
  totals: {
    exceptions: number;
    tagged: number;
    untagged: number;
    taggedSharePercent: number;
    previousExceptions: number;
    changePercent: number;
  };
  causes: CauseTrend[];
  series: Array<{ bucketStart: string; rootCause: string; count: number }>;
  warnings: string[];
}

function SlaAndCausesSection({
  organizationId,
  from,
  to,
}: {
  organizationId: string;
  from: string;
  to: string;
}) {
  const scorecards = useQuery({
    queryKey: ['shipcheck', organizationId, 'scorecards', from, to],
    queryFn: () =>
      api.get<ScorecardReport>(`/${organizationId}/reports/carrier-scorecards?from=${from}&to=${to}`),
    enabled: Boolean(organizationId),
  });
  const trends = useQuery({
    queryKey: ['shipcheck', organizationId, 'root-causes', from, to],
    queryFn: () =>
      api.get<RootCauseReport>(`/${organizationId}/reports/root-cause-trends?from=${from}&to=${to}&bucket=week`),
    enabled: Boolean(organizationId),
  });

  const scoreTone = (grade: string) =>
    grade === 'A' || grade === 'B' ? 'success' : grade === 'C' ? 'warning' : grade === 'n/a' ? 'neutral' : 'danger';

  return (
    <>
      <Card
        title="Carrier SLA scorecards"
        description="Delivery performance for shipments created in the range and exception response for exceptions opened in it. Small samples are labelled, never ranked."
      >
        {scorecards.isLoading ? (
          <TableSkeleton rows={4} columns={5} />
        ) : scorecards.isError || !scorecards.data ? (
          <ErrorState message="Could not load the carrier scorecards." onRetry={() => void scorecards.refetch()} />
        ) : scorecards.data.carriers.length === 0 ? (
          <EmptyState
            title="No carrier activity in this range"
            description="Shipments or exceptions with a carrier are needed before a scorecard can be built."
          />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap gap-2 text-xs text-ink-muted">
              {scorecards.data.slaTargets.map((target) => (
                <span key={target.severity} className="rounded border border-line px-2 py-1 capitalize">
                  {target.severity}: ack {target.acknowledgeHours}h · resolve {target.resolveHours}h
                </span>
              ))}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-meta">
                <caption className="sr-only">Carrier SLA scorecards</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted uppercase">
                    <th scope="col" className="py-2 font-semibold">Carrier</th>
                    <th scope="col" className="py-2 font-semibold">Grade</th>
                    <th scope="col" className="py-2 text-right font-semibold">On-time</th>
                    <th scope="col" className="py-2 text-right font-semibold">Ack SLA</th>
                    <th scope="col" className="py-2 text-right font-semibold">Resolve SLA</th>
                    <th scope="col" className="py-2 text-right font-semibold">Open exc.</th>
                    <th scope="col" className="py-2 font-semibold">Sample</th>
                  </tr>
                </thead>
                <tbody>
                  {scorecards.data.carriers.map((row) => (
                    <tr key={row.carrierCode} className="border-b border-line last:border-0">
                      <td className="py-2 text-ink">{row.carrierName}</td>
                      <td className="py-2">
                        <Badge tone={scoreTone(row.grade)}>
                          {row.grade}
                          {row.score !== null ? ` · ${row.score}` : ''}
                        </Badge>
                      </td>
                      <td className="tabular py-2 text-right">
                        {row.delivery.onTimeRate === null ? 'No sample' : `${row.delivery.onTimeRate}%`}
                        <span className="ml-1 text-xs text-ink-subtle">({row.delivery.deliveredWithEta})</span>
                      </td>
                      <td className="tabular py-2 text-right">
                        {row.response.ackCompliance === null ? 'No sample' : `${row.response.ackCompliance}%`}
                        {row.response.ackBreaches > 0 ? (
                          <span className="ml-1 text-xs text-danger">{row.response.ackBreaches} breach</span>
                        ) : null}
                      </td>
                      <td className="tabular py-2 text-right">
                        {row.response.resolveCompliance === null ? 'No sample' : `${row.response.resolveCompliance}%`}
                      </td>
                      <td className="tabular py-2 text-right">{row.sample.openExceptions}</td>
                      <td className="py-2 text-xs">
                        {row.confidence === 'insufficient' ? (
                          <Badge tone="warning">Too few rows to judge</Badge>
                        ) : row.confidence === 'early' ? (
                          <Badge tone="info">Early sample</Badge>
                        ) : (
                          <span className="text-ink-subtle">
                            {row.sample.shipments} shipments · {row.sample.exceptions} exceptions
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-ink-muted">
              {scorecards.data.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </>
        )}
      </Card>

      <Card
        title="Root-cause trends"
        description="Counts of exceptions opened in the range by the root cause a person assigned, compared with the previous period of the same length."
      >
        {trends.isLoading ? (
          <TableSkeleton rows={4} columns={4} />
        ) : trends.isError || !trends.data ? (
          <ErrorState message="Could not load the root-cause trends." onRetry={() => void trends.refetch()} />
        ) : trends.data.totals.exceptions === 0 ? (
          <EmptyState
            title="No exceptions in this range"
            description="Nothing was opened, so there is nothing to group by cause."
          />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap gap-2 text-xs">
              <Badge tone="neutral">{trends.data.totals.exceptions} exception(s)</Badge>
              <Badge tone="info">{trends.data.totals.taggedSharePercent}% tagged</Badge>
              <Badge tone="warning">{trends.data.totals.untagged} untagged</Badge>
              <Badge tone={trends.data.totals.changePercent > 0 ? 'danger' : 'success'}>
                {trends.data.totals.changePercent > 0 ? '+' : ''}
                {trends.data.totals.changePercent}% vs {trends.data.previousRange.from} to {trends.data.previousRange.to}
              </Badge>
            </div>
            <ul className="space-y-2">
              {trends.data.causes.map((cause) => (
                <li key={cause.rootCause}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-meta">
                    <span className="text-ink">
                      {cause.label}
                      {cause.openCount > 0 ? (
                        <span className="ml-2 text-xs text-ink-subtle">{cause.openCount} open</span>
                      ) : null}
                    </span>
                    <span className="tabular text-ink-muted">
                      {cause.count} ({cause.sharePercent}%)
                      {cause.averageResolutionHours !== null ? (
                        <span className="ml-2 text-xs text-ink-subtle">avg {cause.averageResolutionHours}h</span>
                      ) : null}
                      {cause.previousCount > 0 ? (
                        <span className={`ml-2 text-xs ${cause.changePercent > 0 ? 'text-danger' : 'text-success'}`}>
                          {cause.changePercent > 0 ? '+' : ''}
                          {cause.changePercent}%
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
                    <div
                      className={`h-full rounded-full ${cause.rootCause === 'untagged' ? 'bg-ink-subtle' : 'bg-brand-500'}`}
                      style={{ width: `${Math.max(1, cause.sharePercent)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-ink-muted">
              {trends.data.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </>
  );
}