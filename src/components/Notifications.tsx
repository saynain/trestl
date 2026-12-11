import { useState } from 'react';
import { Bell, Check, CheckCheck, Circle } from 'lucide-react';
import type { MentionNotification } from '../../shared/types';
import { viaText, viaTitle } from '../../shared/via';
import { useApp } from '../lib/context';
import { fullDateTime, navigate } from '../lib/model';
import { patch, post } from '../lib/api';
import { Avatar } from './ui';
import './notifications.css';

export function NotificationBell() {
  const { data } = useApp();
  const unread = (data.notifications ?? []).filter((n) => !n.readAt).length;
  return (
    <button
      className="icon-button notification-bell"
      aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
      title="Notifications"
      onClick={() => navigate('notifications')}
    >
      <Bell size={19} />
      {unread > 0 && (
        <span className="notification-count" aria-hidden="true">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </button>
  );
}

export default function Notifications({ tab }: { tab: string }) {
  const { data, refresh, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const notifications = data.notifications ?? [];
  const unread = notifications.filter((n) => !n.readAt);
  const all = tab === 'all';
  const visible = all ? notifications : unread;
  async function change(notification: MentionNotification, read: boolean, open = false) {
    if (busy) return;
    setBusy(true);
    try {
      if (!!notification.readAt !== read)
        await patch(`/notifications/${notification.id}`, { read });
      await refresh();
      if (open) {
        const params = new URLSearchParams({ item: notification.itemId });
        if (all) params.set('tab', 'all');
        if (notification.activityId) params.set('activity', notification.activityId);
        window.location.hash = `/notifications?${params}`;
      }
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function markAllRead() {
    setBusy(true);
    try {
      await post('/notifications/read-all', {});
      await refresh();
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="notifications-page page-column" aria-label="Notifications">
      <div className="column-toolbar notifications-toolbar">
        <div className="segmented" role="group" aria-label="Notification filters">
          <button type="button" aria-pressed={!all} onClick={() => navigate('notifications')}>
            Unread{' '}
            <span className={`count-badge ${unread.length ? '' : 'is-zero'}`}>{unread.length}</span>
          </button>
          <button
            type="button"
            aria-pressed={all}
            onClick={() => navigate('notifications', undefined, 'all')}
          >
            All
          </button>
        </div>
        <button
          className="button ghost"
          disabled={busy || !unread.length}
          onClick={() => void markAllRead()}
        >
          <CheckCheck size={15} />
          Mark all as read
        </button>
      </div>
      {visible.length ? (
        <ul
          className="notifications-list"
          aria-label={all ? 'All notifications' : 'Unread notifications'}
        >
          {visible.map((notification) => {
            const item = data.items.find((i) => i.id === notification.itemId);
            if (!item) return null;
            const actor = data.users.find((u) => u.id === notification.actorId);
            const actorName = actor?.name ?? 'A former member';
            const created = new Date(notification.createdAt);
            return (
              <li
                className={`notification-row ${notification.readAt ? '' : 'unread'}`}
                key={notification.id}
              >
                <button
                  className="notification-open"
                  disabled={busy}
                  onClick={() => void change(notification, true, true)}
                >
                  <span className="notification-dot" aria-hidden="true" />
                  {!notification.readAt && <span className="sr-only">Unread: </span>}
                  <Avatar user={actor} size={20} />
                  <span className="notification-content">
                    <span className="notification-action">
                      <strong>{actorName}</strong>{' '}
                      {notification.via && (
                        <span title={viaTitle(notification.via)}>{viaText(notification.via)} </span>
                      )}
                      mentioned you in {notification.activityId ? 'a comment' : 'a description'}
                    </span>
                    <code>{item.identifier}</code>
                    <span className="notification-item">{item.title}</span>
                  </span>
                  <time
                    dateTime={notification.createdAt}
                    title={fullDateTime(notification.createdAt)}
                  >
                    {compactTime(created)}
                  </time>
                </button>
                <button
                  className="icon-button sm notification-read"
                  disabled={busy}
                  aria-label={`${notification.readAt ? 'Mark unread' : 'Mark as read'}: ${item.identifier}`}
                  title={notification.readAt ? 'Mark unread' : 'Mark as read'}
                  onClick={() => void change(notification, !notification.readAt)}
                >
                  {notification.readAt ? <Circle size={14} /> : <Check size={14} />}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="empty-state notifications-empty" role="status">
          <h2>{all ? 'No notifications yet' : 'You’re all caught up'}</h2>
          <p>Mentions in work item descriptions and comments appear here.</p>
          {!all && notifications.length > 0 && (
            <button
              className="button ghost"
              onClick={() => navigate('notifications', undefined, 'all')}
            >
              View read notifications
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** "14:30" today, "9 Dec" this year, "9 Dec 2025" otherwise. */
function compactTime(date: Date) {
  const now = new Date();
  if (date.toDateString() === now.toDateString())
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}
