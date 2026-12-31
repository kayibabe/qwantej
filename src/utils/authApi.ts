import { apiFetch } from './api.ts';
import type { UserProfile, UserRole } from '../types/user.ts';

export interface AuthUser { id: string; email: string; name: string; role: UserRole; emailVerified: boolean; }

export async function fetchMe(): Promise<{ user: AuthUser | null; authEnabled: boolean }> {
  try {
    const data = await apiFetch<{ user: AuthUser | null; authEnabled?: boolean }>('/api/auth/me');
    return { user: data.user ?? null, authEnabled: data.authEnabled !== false };
  } catch {
    return { user: null, authEnabled: false };
  }
}

export async function login(email: string, password: string): Promise<AuthUser> {
  const data = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return data.user;
}

export async function register(email: string, name: string, password: string): Promise<AuthUser> {
  const data = await apiFetch<{ user: AuthUser }>('/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password }),
  });
  return data.user;
}

export async function logout(): Promise<void> {
  await apiFetch('/api/auth/logout', { method: 'POST' });
}

export function toProfile(user: AuthUser | null): UserProfile | null {
  if (!user) return null;
  return {
    userId: user.id,
    role: user.role,
    displayName: user.name,
    localMigrated: false,
    createdAt: '',
    updatedAt: '',
  };
}
