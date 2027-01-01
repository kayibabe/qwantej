import { apiFetch } from './api.ts';

export type AdminTier = 'free' | 'pro' | 'admin';

export interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  role: AdminTier;
  plan: string;
  status: string;
  currentPeriodEnd: string | null;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUserInput {
  name: string;
  email: string;
  password?: string;
  role: AdminTier;
}

export async function fetchAdminUsers(): Promise<AdminUserRow[]> {
  const data = await apiFetch<{ users: AdminUserRow[] }>('/api/admin/users');
  return data.users;
}

export async function createAdminUser(input: AdminUserInput): Promise<AdminUserRow> {
  const data = await apiFetch<{ user: AdminUserRow }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.user;
}

export async function updateAdminUser(
  id: string,
  input: Partial<AdminUserInput>
): Promise<AdminUserRow> {
  const data = await apiFetch<{ user: AdminUserRow }>(
    `/api/admin/users/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(input) }
  );
  return data.user;
}

export async function deleteAdminUser(id: string): Promise<void> {
  await apiFetch(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
