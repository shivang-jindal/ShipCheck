/** Workspace settings: profile, members, audit and danger zone. */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ROLES, ROLE_LABELS, type Role } from '@shipcheck/shared';

import { api, ApiError } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { usePermission, useSession } from '../lib/session';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  TableSkeleton,
} from '../components/ui';
import { ConfirmDialog } from '../components/Modal';

interface OrganizationResponse {
  organization: {
    id: string;
    name: string;
    slug: string;
    countryCode: string;
    timezone: string;
    baseCurrency: string;
    createdAt: string;
  };
  role: string;
  permissions: string[];
}

interface Member {
  id: string;
  email: string;
  displayName: string | null;
  role: string;
  status: string;
  joinedAt: string | null;
  createdAt: string;
}

interface AuditEntry {
  id: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  actorEmail: string | null;
  createdAt: string;
}

export function SettingsPage() {
  const { activeOrganizationId, role, signOut, user } = useSession();
  const queryClient = useQueryClient();
  const canManageSettings = usePermission('settings.manage');
  const canManageMembers = usePermission('member.manage');
  const canViewAudit = usePermission('audit.view');

  const [name, setName] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member' | 'viewer'>('member');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Member | null>(null);

  const organization = useQuery({
    queryKey: ['shipcheck', activeOrganizationId, 'organization'],
    queryFn: () => api.get<OrganizationResponse>(`/${activeOrganizationId}`),
    enabled: Boolean(activeOrganizationId),
  });

  const members = useQuery({
    queryKey: ['shipcheck', activeOrganizationId, 'members'],
    queryFn: () => api.get<{ members: Member[] }>(`/${activeOrganizationId}/members`),
    enabled: Boolean(activeOrganizationId),
  });

  const audit = useQuery({
    queryKey: ['shipcheck', activeOrganizationId, 'audit'],
    queryFn: () =>
      api.get<{ entries: AuditEntry[] }>(`/${activeOrganizationId}/audit?page=1&pageSize=50`),
    enabled: Boolean(activeOrganizationId) && canViewAudit,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['shipcheck', activeOrganizationId] });
  };

  const saveProfile = useMutation({
    mutationFn: () =>
      api.patch(`/${activeOrganizationId}`, { name: (name ?? organization.data?.organization.name ?? '').trim() }),
    onSuccess: () => {
      setError(null);
      setNotice('Workspace details saved.');
      invalidate();
    },
    onError: (cause) => {
      setNotice(null);
      setError(cause instanceof ApiError ? cause.message : 'Could not save.');
    },
  });

  const invite = useMutation({
    mutationFn: () =>
      api.post<{ invitation: { acceptUrl?: string; emailed: boolean } }>(
        `/${activeOrganizationId}/members/invitations`,
        { email: inviteEmail.trim(), role: inviteRole },
      ),
    onSuccess: (data) => {
      setError(null);
      setInviteError(null);
      setInviteEmail('');
      setInviteUrl(data.invitation.acceptUrl ?? null);
      setNotice(
        data.invitation.emailed
          ? 'Invitation queued for delivery.'
          : 'Invitation created. No email provider is configured, so copy the link below.',
      );
      invalidate();
    },
    onError: (cause) => {
      setNotice(null);
      setError(cause instanceof ApiError ? cause.message : 'Could not create the invitation.');
    },
  });

  const changeRole = useMutation({
    mutationFn: ({ memberId, nextRole }: { memberId: string; nextRole: string }) =>
      api.patch(`/${activeOrganizationId}/members/${memberId}`, { role: nextRole }),
    onSuccess: invalidate,
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : 'Could not change the role.');
    },
  });

  const removeMember = useMutation({
    mutationFn: (memberId: string) => api.del(`/${activeOrganizationId}/members/${memberId}`),
    onSuccess: () => {
      setRemoveTarget(null);
      setError(null);
      setNotice('Member removed.');
      invalidate();
    },
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : 'Could not remove the member.');
    },
  });

  if (organization.isLoading) {
    return (
      <>
        <PageHeader title="Settings" />
        <Card>
          <TableSkeleton rows={4} columns={2} />
        </Card>
      </>
    );
  }

  if (organization.isError) {
    return (
      <>
        <PageHeader title="Settings" />
        <Card>
          <ErrorState message="Could not load the workspace." onRetry={() => void organization.refetch()} />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Settings" description="Workspace, team and audit trail." />

      {error ? (
        <Alert tone="danger" className="mb-4">{error}</Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" className="mb-4">{notice}</Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Workspace">
          <form
            className="space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const value = (name ?? organization.data?.organization.name ?? '').trim();
              if (!value) {
                setNameError('Enter a workspace name.');
                return;
              }
              setNameError(null);
              saveProfile.mutate();
            }}
          >
            <Field label="Workspace name" required error={nameError ?? undefined}>
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  invalid={invalid || Boolean(nameError)}
                  value={name ?? organization.data?.organization.name ?? ''}
                  disabled={!canManageSettings}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (nameError) setNameError(null);
                  }}
                  required
                />
              )}
            </Field>
            <dl className="grid gap-2 text-meta sm:grid-cols-2">
              <div>
                <dt className="text-ink-muted">Country</dt>
                <dd className="text-ink">{organization.data?.organization.countryCode}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Timezone</dt>
                <dd className="text-ink">{organization.data?.organization.timezone}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Your role</dt>
                <dd className="text-ink">{role ? ROLE_LABELS[role as Role] ?? role : '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">Created</dt>
                <dd className="tabular text-ink">
                  {formatDateTime(organization.data?.organization.createdAt)}
                </dd>
              </div>
            </dl>
            {canManageSettings ? (
              <Button type="submit" variant="primary" loading={saveProfile.isPending}>
                Save
              </Button>
            ) : (
              <p className="text-meta text-ink-muted">
                Your role cannot change workspace settings.
              </p>
            )}
          </form>
        </Card>

        <Card title="Invite a teammate">
          {canManageMembers ? (
            <form
              className="space-y-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                const email = inviteEmail.trim();
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                  setInviteError('Enter a valid email address.');
                  return;
                }
                setInviteError(null);
                invite.mutate();
              }}
            >
              <Field label="Email" required error={inviteError ?? undefined}>
                {({ id, describedBy, invalid }) => (
                  <Input
                    id={id}
                    type="email"
                    aria-describedby={describedBy}
                    invalid={invalid}
                    value={inviteEmail}
                    onChange={(event) => {
                      setInviteEmail(event.target.value);
                      if (inviteError) setInviteError(null);
                    }}
                    required
                  />
                )}
              </Field>
              <Field label="Role" required hint="Viewers can read but not change anything.">
                {({ id, describedBy }) => (
                  <Select
                    id={id}
                    aria-describedby={describedBy}
                    value={inviteRole}
                    onChange={(event) => setInviteRole(event.target.value as 'admin' | 'member' | 'viewer')}
                  >
                    {(['admin', 'member', 'viewer'] as const).map((value) => (
                      <option key={value} value={value}>
                        {ROLE_LABELS[value]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Button type="submit" variant="primary" loading={invite.isPending}>
                Send invitation
              </Button>
              {inviteUrl ? (
                <div className="rounded-lg border border-line bg-surface-sunken p-3">
                  <p className="text-meta text-ink">
                    Share this link directly. It is shown once.
                  </p>
                  <p className="tabular mt-1 break-all text-xs text-ink-muted">{inviteUrl}</p>
                </div>
              ) : null}
            </form>
          ) : (
            <p className="text-meta text-ink-muted">
              Your role cannot invite teammates.
            </p>
          )}
        </Card>
      </div>

      <Card className="mt-4" title="Team">
        {members.isLoading ? (
          <TableSkeleton rows={3} columns={4} />
        ) : members.isError ? (
          <ErrorState message="Could not load members." onRetry={() => void members.refetch()} />
        ) : (members.data?.members ?? []).length === 0 ? (
          <EmptyState title="No members" description="This workspace has no members." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-meta">
              <caption className="sr-only">Workspace members</caption>
              <thead>
                <tr className="border-b border-line text-xs text-ink-muted uppercase">
                  <th scope="col" className="py-2 font-semibold">Member</th>
                  <th scope="col" className="py-2 font-semibold">Role</th>
                  <th scope="col" className="py-2 font-semibold">Status</th>
                  <th scope="col" className="py-2 font-semibold">Joined</th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {(members.data?.members ?? []).map((member) => (
                  <tr key={member.id} className="border-b border-line last:border-0">
                    <td className="py-2">
                      <span className="block text-ink">{member.displayName ?? member.email}</span>
                      <span className="block text-xs text-ink-muted">{member.email}</span>
                    </td>
                    <td className="py-2">
                      {canManageMembers ? (
                        <Select
                          aria-label={`Role for ${member.email}`}
                          value={member.role}
                          disabled={changeRole.isPending && changeRole.variables?.memberId === member.id}
                          onChange={(event) =>
                            changeRole.mutate({ memberId: member.id, nextRole: event.target.value })
                          }
                        >
                          {(['admin', 'member', 'viewer'] as const).map((value) => (
                            <option key={value} value={value}>
                              {ROLE_LABELS[value]}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <span>{ROLE_LABELS[member.role as Role] ?? member.role}</span>
                      )}
                    </td>
                    <td className="py-2">
                      <Badge tone={member.status === 'active' ? 'success' : 'neutral'}>{member.status}</Badge>
                    </td>
                    <td className="tabular py-2">{formatDateTime(member.joinedAt)}</td>
                    <td className="py-2 text-right">
                      {canManageMembers && member.role !== 'owner' ? (
                        <Button size="sm" variant="ghost" onClick={() => setRemoveTarget(member)}>
                          Remove
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canViewAudit ? (
        <Card
          className="mt-4"
          title="Audit trail"
          description="Every change to a shipment, exception or setting, with who made it."
        >
          {audit.isLoading ? (
            <TableSkeleton rows={3} columns={2} />
          ) : audit.isError ? (
            <ErrorState message="Could not load the audit trail." onRetry={() => void audit.refetch()} />
          ) : (audit.data?.entries ?? []).length === 0 ? (
            <EmptyState title="Nothing recorded yet" description="The audit trail is empty." />
          ) : (
            <ul className="divide-y divide-line">
              {(audit.data?.entries ?? []).map((entry) => (
                <li key={entry.id} className="flex items-baseline justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block text-meta text-ink">
                      {entry.action.replace(/[._]/g, ' ')}
                    </span>
                    <span className="block text-xs text-ink-muted">
                      {entry.actorEmail ?? 'system'}
                      {entry.entityType ? ` · ${entry.entityType}` : ''}
                    </span>
                  </span>
                  <span className="tabular shrink-0 text-xs text-ink-subtle">
                    {formatDateTime(entry.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}

      <Card className="mt-4" title="Your account">
        <p className="text-meta text-ink-muted">
          Signed in as {user?.email ?? 'your account'}. ShipCheck uses Google as its only sign-in method, so
          there is no password to change or reset. To use a different account, sign out and choose
          it on the Google screen.
        </p>
        <Button className="mt-3" variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      </Card>

      <p className="mt-4 text-xs text-ink-subtle">
        Roles available: {ROLES.map((value) => ROLE_LABELS[value]).join(', ')}.
      </p>

      <ConfirmDialog
        open={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        title="Remove this member?"
        summary={
          removeTarget ? (
            <>
              <p>
                <strong className="text-ink">{removeTarget.displayName ?? removeTarget.email}</strong> will
                lose access to this workspace immediately.
              </p>
              <p>Their past activity stays in the audit trail.</p>
            </>
          ) : null
        }
        confirmLabel="Remove member"
        onConfirm={async () => {
          if (!removeTarget) return;
          try {
            await removeMember.mutateAsync(removeTarget.id);
          } catch {
            // The failure is surfaced by the page-level alert.
          }
        }}
      />
    </>
  );
}