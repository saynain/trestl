import type { User } from '../../shared/types';

/**
 * Offers active people who can open the item. The current assignee stays visible when their
 * account is disabled or they have lost access, but cannot be chosen again.
 */
export function assigneeOptions(users: User[], currentId?: string | null, allowed: User[] = users) {
  const allowedIds = new Set(allowed.map((user) => user.id));
  const names = new Map<string, number>();
  for (const user of users) {
    const name = user.name.trim().toLowerCase();
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return users
    .filter((user) => (!user.disabledAt && allowedIds.has(user.id)) || user.id === currentId)
    .map((user) => ({
      id: user.id,
      label:
        user.name +
        ((names.get(user.name.trim().toLowerCase()) ?? 0) > 1 ? ` · ${user.email}` : '') +
        (user.disabledAt ? ' (disabled)' : allowedIds.has(user.id) ? '' : ' (no access)'),
      disabled: !!user.disabledAt || !allowedIds.has(user.id),
    }));
}
