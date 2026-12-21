/** Exception queue: summary, filters, bulk triage, assign, acknowledge, resolve (C3.4). */

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import {
  EXCEPTION_SEVERITIES,
  EXCEPTION_SEVERITY_LABELS,
  EXCEPTION_STATUSES,
  EXCEPTION_STATUS_LABELS,
  EXCEPTION_TYPES,
  EXCEPTION_TYPE_LABELS,
  type BulkExceptionResult,
  type ExceptionQueueSummary,
  type Paginated,
  type ShipmentExceptionView,
} from '@shipcheck/shared';

import { api, ApiError } from '../lib/api';
import { useToast } from '../components/Toast';
import { usePermission, useSession } from '../lib/session';
import { Button, Card, EmptyState, Field, Input, PageHeader, Select, checkboxClass } from '../components/ui';
import { ConfirmDialog } from '../components/Modal';
import {
  Column,
  DataTable,
  ExceptionStatusBadge,
  ExceptionTypeLabel,
  Pagination,
  SeverityBadge,
} from '../components/patterns';

interface MemberRow {
  userId: string;
  email: string;
  displayName: string;
  role: string;
  status: string;
}

type BulkAction = 'acknowledge' | 'assign' | 'resolve' | 'dismiss';

const BULK_ACTION_LABELS: Record<BulkAction, string> = {
  acknowledge: 'Acknowledge',
  assign: 'Assign',
  resolve: 'Resolve',
  dismiss: 'Dismiss',
};

export function ExceptionsPage() {
  const { activeOrganizationId } = useSession();
  const canResolve = usePermission('exception.resolve');
  const toast = useToast();
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>('open');
  const [severity, setSeverity] = useState<string>('all');
  const [type, setType] = useState<string>('all');
  const [assignedToMe, setAssignedToMe] = useState(false);
  const [unassigned, setUnassigned] = useState(false);

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<BulkAction>('acknowledge');
  const [bulkAssignee, setBulkAssignee] = useState('');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkReasonError, setBulkReasonError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // A selection must never outlive the filters that produced it: acting on
  // rows the operator can no longer see would be a surprise.
  useEffect(() => {
    setSelected(new Set());
  }, [page, status, severity, type, assignedToMe, unassigned]);

  const summary = useQuery({
    queryKey: ['shipcheck', activeOrganizationId, 'exceptions', 'summary'],
    queryFn: () =>
      api.get<ExceptionQueueSummary>(`/${activeOrganizationId}/exceptions/summary`),
    enabled: Boolean(activeOrganizationId),
  });

  const exceptions = useQuery({
    queryKey: [
      'shipcheck',
      activeOrganizationId,
      'exceptions',
      page,
      status,
      severity,
      type,
      assignedToMe,
      unassigned,
    ],
    queryFn: () =>
      api.get<Paginated<ShipmentExceptionView>>(
        `/${activeOrganizationId}/exceptions?${new URLSearchParams({
          page: String(page),
          pageSize: '25',
          status,
          severity,
          type,
          ...(assignedToMe ? { assignedToMe: 'true' } : {}),
          ...(unassigned ? { unassigned: 'true' } : {}),
        })}`,
      ),
    enabled: Boolean(activeOrganizationId),
  });

  const members = useQuery({
    queryKey: ['shipcheck', activeOrganizationId, 'members'],
    queryFn: () => api.get<{ members: MemberRow[] }>(`/${activeOrganizationId}/members`),
    enabled: Boolean(activeOrganizationId) && bulkAction === 'assign',
  });

  const bulk = useMutation({
    mutationFn: () =>
      api.post<BulkExceptionResult>(`/${activeOrganizationId}/exceptions/bulk`, {
        exceptionIds: [...selected],
        action: bulkAction,
        ...(bulkAction === 'assign' ? { assignedUserId: bulkAssignee || null } : {}),
        ...(bulkAction === 'resolve' || bulkAction === 'dismiss'
          ? { reason: bulkReason.trim() }
          : {}),
      }),
    onSuccess: (result) => {
      setSelected(new Set());
      setBulkReason('');
      setBulkReasonError(null);
      toast.success(
        `${result.updated} exception${result.updated === 1 ? '' : 's'} updated${
          result.skipped.length > 0 ? `, ${result.skipped.length} skipped` : ''
        }.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['shipcheck', activeOrganizationId] });
    },
    onError: (error) => {
      toast.error(error instanceof ApiError ? error.message : 'The bulk action failed.');
    },
  });

  const rows = exceptions.data?.items ?? [];
  const allOnPageSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));

  const toggleRow = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllOnPage = () => {
    setSelected((current) => {
      const next = new Set(current);
      if (allOnPageSelected) rows.forEach((row) => next.delete(row.id));
      else rows.forEach((row) => next.add(row.id));
      return next;
    });
  };

  const requestBulk = () => {
    if ((bulkAction === 'resolve' || bulkAction === 'dismiss') && bulkReason.trim().length < 3) {
      setBulkReasonError('Give a reason of at least 3 characters.');
      return;
    }
    setBulkReasonError(null);
    setConfirmOpen(true);
  };

  const bulkSummary =
    bulkAction === 'assign'
      ? `${selected.size} exception${selected.size === 1 ? '' : 's'} will be assigned to ${
          members.data?.members.find((member) => member.userId === bulkAssignee)?.displayName ?? 'nobody (unassigned)'
        }.`
      : bulkAction === 'acknowledge'
        ? `${selected.size} exception${selected.size === 1 ? '' : 's'} will be marked acknowledged.`
        : bulkAction === 'resolve'
          ? `${selected.size} exception${selected.size === 1 ? '' : 's'} will be resolved. The reason is kept permanently.`
          : `${selected.size} exception${selected.size === 1 ? '' : 's'} will be dismissed. The reason is kept permanently.`;

  const columns: Column<ShipmentExceptionView>[] = [
    {
      key: 'select',
      header: (
        <input
          type="checkbox"
          className={checkboxClass}
          aria-label="Select every exception on this page"
          checked={allOnPageSelected}
          ref={(element) => {
            if (element) element.indeterminate = selected.size > 0 && !allOnPageSelected;
          }}
          onChange={toggleAllOnPage}
        />
      ),
      render: (row) => (
        <input
          type="checkbox"
          className={checkboxClass}
          aria-label={`Select exception for ${row.trackingNumber}`}
          checked={selected.has(row.id)}
          onChange={() => toggleRow(row.id)}
        />
      ),
    },
    {
      key: 'trackingNumber',
      header: 'Shipment',
      render: (row) => (
        <div>
          <Link
            to={`/${activeOrganizationId}/shipments/${row.shipmentId}`}
            className="tabular block font-medium text-ink underline"
          >
            {row.trackingNumber}
          </Link>
          <span className="text-xs text-ink-muted">{row.customerName ?? '—'}</span>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      render: (row) => <ExceptionTypeLabel type={row.type} />,
    },
    { key: 'severity', header: 'Severity', render: (row) => <SeverityBadge severity={row.severity} /> },
    { key: 'status', header: 'Status', render: (row) => <ExceptionStatusBadge status={row.status} /> },
    {
      key: 'assignedUserName',
      header: 'Assigned',
      render: (row) =>
        row.assignedUserName ?? (
          <span className="text-ink-subtle">
            Unassigned{row.assignedUserId ? ' (left the team)' : ''}
          </span>
        ),
    },
    {
      key: 'ageHours',
      header: 'Age',
      align: 'right',
      render: (row) => <span className="tabular">{Math.round(row.ageHours)}h</span>,
    },
    {
      key: 'action',
      header: <span className="sr-only">Open</span>,
      align: 'right',
      render: (row) => (
        <Link
          to={`/${activeOrganizationId}/exceptions/${row.id}`}
          className="text-meta text-brand-700 underline"
        >
          Triage
        </Link>
      ),
    },
  ];

  const summaryChip = (
    label: string,
    value: string,
    active: boolean,
    onClick: () => void,
  ) => (
    <button
      key={label}
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        active
          ? 'rounded-full border border-brand-400 bg-brand-50 px-3 py-1 text-meta font-medium text-brand-700'
          : 'rounded-full border border-line-strong bg-surface-raised px-3 py-1 text-meta text-ink-muted hover:bg-surface-sunken hover:text-ink'
      }
    >
      {label} <span className="tabular font-semibold text-ink">{value}</span>
    </button>
  );

  return (
    <>
      <PageHeader
        title="Exceptions"
        description="Shipments that need a human decision. Resolving records what you did and why."
      />

      {summary.data ? (
        <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Exception queue summary">
          {summaryChip('Open', String(summary.data.byStatus.open ?? 0), status === 'open', () => {
            setStatus('open');
            setSeverity('all');
            setUnassigned(false);
            setAssignedToMe(false);
            setPage(1);
          })}
          {summaryChip(
            'Acknowledged',
            String(summary.data.byStatus.acknowledged ?? 0),
            status === 'acknowledged',
            () => {
              setStatus('acknowledged');
              setSeverity('all');
              setUnassigned(false);
              setAssignedToMe(false);
              setPage(1);
            },
          )}
          {summaryChip('Unassigned', String(summary.data.unassignedOpen), unassigned, () => {
            const next = !unassigned;
            setUnassigned(next);
            if (next) {
              setStatus('active');
              setSeverity('all');
              setAssignedToMe(false);
            }
            setPage(1);
          })}
          {summaryChip(
            'Critical (active)',
            String(summary.data.bySeverity.critical ?? 0),
            severity === 'critical',
            () => {
              setStatus('active');
              setSeverity('critical');
              setPage(1);
            },
          )}
          <span className="text-meta text-ink-muted">
            Oldest open exception: <span className="tabular">{summary.data.oldestOpenHours}h</span>
          </span>
          <span className="text-meta text-ink-muted">
            Waiting:{' '}
            <span className="tabular">&lt;24h {summary.data.aging.under24h}</span> ·{' '}
            <span className="tabular">1–3d {summary.data.aging.oneToThreeDays}</span> ·{' '}
            <span className="tabular">3–7d {summary.data.aging.threeToSevenDays}</span> ·{' '}
            <span className="tabular">&gt;7d {summary.data.aging.overSevenDays}</span>
          </span>
        </div>
      ) : null}

      <Card>
        <div className="flex flex-wrap items-end gap-3 border-b border-line p-3">
          <div>
            <label htmlFor="exception-status" className="mb-1 block text-xs font-medium text-ink-muted">
              Status
            </label>
            <Select
              id="exception-status"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">All statuses</option>
              <option value="active">Active (open + acknowledged)</option>
              {EXCEPTION_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {EXCEPTION_STATUS_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="exception-severity" className="mb-1 block text-xs font-medium text-ink-muted">
              Severity
            </label>
            <Select
              id="exception-severity"
              value={severity}
              onChange={(event) => {
                setSeverity(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">Any severity</option>
              {EXCEPTION_SEVERITIES.map((value) => (
                <option key={value} value={value}>
                  {EXCEPTION_SEVERITY_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="exception-type" className="mb-1 block text-xs font-medium text-ink-muted">
              Type
            </label>
            <Select
              id="exception-type"
              value={type}
              onChange={(event) => {
                setType(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">Any type</option>
              {EXCEPTION_TYPES.map((value) => (
                <option key={value} value={value}>
                  {EXCEPTION_TYPE_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>
          <label className="flex h-10 items-center gap-2 text-meta text-ink">
            <input
              type="checkbox"
              className={checkboxClass}
              checked={assignedToMe}
              onChange={(event) => {
                setAssignedToMe(event.target.checked);
                if (event.target.checked) setUnassigned(false);
                setPage(1);
              }}
            />
            Assigned to me
          </label>
        </div>

        {selected.size > 0 ? (
          <div className="flex flex-wrap items-end gap-3 border-b border-line bg-surface-sunken p-3">
            <p className="pb-2 text-meta font-medium text-ink" aria-live="polite">
              {selected.size} selected
            </p>
            <div>
              <label htmlFor="bulk-action" className="mb-1 block text-xs font-medium text-ink-muted">
                Action
              </label>
              <Select
                id="bulk-action"
                value={bulkAction}
                onChange={(event) => {
                  setBulkAction(event.target.value as BulkAction);
                  setBulkReasonError(null);
                }}
              >
                {(Object.keys(BULK_ACTION_LABELS) as BulkAction[]).map((action) => (
                  <option key={action} value={action}>
                    {BULK_ACTION_LABELS[action]}
                  </option>
                ))}
              </Select>
            </div>
            {bulkAction === 'assign' ? (
              <div>
                <label htmlFor="bulk-assignee" className="mb-1 block text-xs font-medium text-ink-muted">
                  Team member
                </label>
                <Select
                  id="bulk-assignee"
                  value={bulkAssignee}
                  disabled={members.isLoading}
                  onChange={(event) => setBulkAssignee(event.target.value)}
                >
                  <option value="">Unassigned</option>
                  {(members.data?.members ?? [])
                    .filter((member) => member.status === 'active')
                    .map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.displayName} ({member.email})
                      </option>
                    ))}
                </Select>
              </div>
            ) : null}
            {bulkAction === 'resolve' || bulkAction === 'dismiss' ? (
              <Field
                label="Reason (kept in the audit trail)"
                error={bulkReasonError ?? undefined}
                className="min-w-64 flex-1"
              >
                {({ id, describedBy, invalid }) => (
                  <Input
                    id={id}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    value={bulkReason}
                    onChange={(event) => {
                      setBulkReason(event.target.value);
                      if (bulkReasonError) setBulkReasonError(null);
                    }}
                    placeholder="What was done, and why"
                  />
                )}
              </Field>
            ) : null}
            <Button variant="primary" loading={bulk.isPending} disabled={!canResolve} onClick={requestBulk}>
              {canResolve ? `Apply to ${selected.size}` : 'Your role cannot triage'}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setSelected(new Set());
                setBulkReasonError(null);
              }}
            >
              Clear
            </Button>
          </div>
        ) : null}

        <DataTable
          caption="Shipment exceptions"
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.id}
          loading={exceptions.isLoading}
          error={exceptions.isError ? 'Could not load exceptions.' : null}
          onRetry={() => void exceptions.refetch()}
          empty={
            <EmptyState
              title="Nothing to triage"
              description="No exception matches these filters. That is good news, not missing data."
            />
          }
        />

        {exceptions.data && exceptions.data.total > 0 ? (
          <Pagination
            page={exceptions.data.page}
            pageSize={exceptions.data.pageSize}
            total={exceptions.data.total}
            onPageChange={setPage}
          />
        ) : null}
      </Card>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={`${BULK_ACTION_LABELS[bulkAction]} selected exceptions?`}
        summary={
          <>
            <p>{bulkSummary}</p>
            {bulkAction === 'resolve' || bulkAction === 'dismiss' ? (
              <p>
                Reason: <strong className="text-ink">{bulkReason.trim()}</strong>
              </p>
            ) : null}
          </>
        }
        confirmLabel={BULK_ACTION_LABELS[bulkAction]}
        tone={bulkAction === 'resolve' || bulkAction === 'dismiss' ? 'danger' : 'primary'}
        onConfirm={async () => {
          try {
            await bulk.mutateAsync();
          } catch {
            // Failures are surfaced by a toast.
          }
          setConfirmOpen(false);
        }}
      />
    </>
  );
}
