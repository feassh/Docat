import type {
  AdminUserItem,
  ApiResponse,
  AuthStatusResponse,
  BacklinkItem,
  ChannelSummary,
  ChannelType,
  DeliveryLogItem,
  DocumentDetail,
  DocumentRevisionItem,
  DocumentTreeNode,
  InviteCodeItem,
  PublishInfo,
  ReminderItem,
  SubscriptionAnalytics,
  SubscriptionDeliveryLogItem,
  SubscriptionItem,
  TagSummary,
  UserProfile,
} from '@docat/shared';

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

let refreshInFlight: Promise<boolean> | null = null;

async function tryRefreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API_BASE}/api/v1/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  allowRefresh = true,
): Promise<T> {
  const isFormData = init.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  };

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && allowRefresh && !path.startsWith('/api/v1/auth/')) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      return request<T>(path, init, false);
    }
  }

  let json: ApiResponse<T>;
  try {
    json = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new ApiClientError('INTERNAL_ERROR', `请求失败 (HTTP ${res.status})`, res.status);
  }

  if (!json.ok) {
    throw new ApiClientError(json.error.code, json.error.message, res.status, json.error.details);
  }
  return json.data;
}

export const api = {
  // Auth
  authStatus: () => request<AuthStatusResponse>('/api/v1/auth/status', {}, false),
  me: () => request<UserProfile>('/api/v1/auth/me'),
  updateMe: (body: {
    displayName?: string;
    timezone?: string;
    quietHours?: { enabled: boolean; start: string; end: string; behavior: 'defer' | 'mute' } | null;
    autoRevisionEnabled?: boolean;
  }) => request<UserProfile>('/api/v1/auth/me', { method: 'PATCH', body: JSON.stringify(body) }),
  register: (body: {
    email: string;
    password: string;
    displayName?: string;
    timezone?: string;
    inviteCode?: string;
  }) =>
    request<{ user: UserProfile }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string }) =>
    request<{ user: UserProfile }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  unbindGithub: () => request<UserProfile>('/api/v1/auth/oauth/github', { method: 'DELETE' }),
  githubLoginUrl: () => `${API_BASE}/api/v1/auth/oauth/github`,
  githubBindUrl: () => `${API_BASE}/api/v1/auth/oauth/github/bind`,
  logout: () => request<{ loggedOut: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  rotateCalendarToken: () =>
    request<UserProfile>('/api/v1/auth/me/calendar-token/rotate', { method: 'POST' }),

  // Admin: Invite Codes & Users
  getAdminInvites: () => request<{ items: InviteCodeItem[] }>('/api/v1/admin/invites'),
  createAdminInvites: (body: { count?: number; note?: string; expiresInDays?: number | null }) =>
    request<{ items: InviteCodeItem[] }>('/api/v1/admin/invites', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeAdminInvite: (id: string) =>
    request<{ revoked: boolean; id: string }>(`/api/v1/admin/invites/${id}`, { method: 'DELETE' }),
  getAdminUsers: () => request<{ items: AdminUserItem[] }>('/api/v1/admin/users'),

  // Documents
  getTree: () => request<{ items: DocumentTreeNode[] }>('/api/v1/documents/tree'),
  getTags: () => request<{ items: TagSummary[] }>('/api/v1/documents/tags'),
  getBacklinks: (id: string) =>
    request<{ backlinks: BacklinkItem[]; outgoingLinks: BacklinkItem[] }>(
      `/api/v1/documents/${id}/backlinks`,
    ),
  getRevisions: (id: string) =>
    request<{ items: DocumentRevisionItem[] }>(`/api/v1/documents/${id}/revisions`),
  createRevision: (id: string) =>
    request<DocumentRevisionItem>(`/api/v1/documents/${id}/revisions`, { method: 'POST' }),
  getRevisionDetail: (id: string, revId: string) =>
    request<DocumentRevisionItem & { contentMd: string }>(
      `/api/v1/documents/${id}/revisions/${revId}`,
    ),
  restoreRevision: (id: string, revId: string) =>
    request<DocumentDetail>(`/api/v1/documents/${id}/revisions/${revId}/restore`, {
      method: 'POST',
    }),
  deleteRevision: (id: string, revId: string) =>
    request<{ deleted: boolean; id: string }>(`/api/v1/documents/${id}/revisions/${revId}`, {
      method: 'DELETE',
    }),
  exportWorkspaceZipUrl: () => `${API_BASE}/api/v1/documents/export/zip`,
  getTrash: () =>
    request<{
      items: Array<{
        id: string;
        parentId: string | null;
        title: string;
        icon: string | null;
        deletedAt: number;
        updatedAt: number;
      }>;
    }>('/api/v1/documents/trash'),
  createDocument: (body: {
    parentId?: string | null;
    title?: string;
    icon?: string | null;
    contentMd?: string;
  }) => request<DocumentDetail>('/api/v1/documents', { method: 'POST', body: JSON.stringify(body) }),
  getDocument: (id: string) => request<DocumentDetail>(`/api/v1/documents/${id}`),
  updateDocument: (
    id: string,
    body: {
      title?: string;
      icon?: string | null;
      contentMd?: string;
      tags?: string[];
      isFavorite?: boolean;
      version: number;
    },
  ) =>
    request<DocumentDetail>(`/api/v1/documents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  moveDocument: (
    id: string,
    body: {
      parentId: string | null;
      prevSiblingId?: string | null;
      nextSiblingId?: string | null;
    },
  ) =>
    request<{ id: string; parentId: string | null; sortOrder: string; version: number }>(
      `/api/v1/documents/${id}/move`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  deleteDocument: (id: string, permanent = false) =>
    request<{ deleted: boolean; permanent: boolean }>(
      `/api/v1/documents/${id}${permanent ? '?permanent=true' : ''}`,
      { method: 'DELETE' },
    ),
  restoreDocument: (id: string) =>
    request<{ restored: boolean; id: string }>(`/api/v1/documents/${id}/restore`, {
      method: 'POST',
    }),
  searchDocuments: (q: string, tag?: string) => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (tag) sp.set('tag', tag);
    return request<{
      query: string;
      tag: string;
      items: Array<{
        id: string;
        title: string;
        icon: string | null;
        excerpt: string | null;
        tags: string[];
        updatedAt: number;
      }>;
    }>(`/api/v1/search?${sp.toString()}`);
  },

  // Assets (R2)
  uploadAsset: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{
      id: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      url: string;
      assetUri: string;
      deduplicated: boolean;
    }>('/api/v1/assets/upload', { method: 'POST', body: form });
  },

  // Publish
  publishDocument: (
    id: string,
    body: {
      slug?: string;
      visibility: 'unlisted' | 'public';
      includeChildren?: boolean;
      autoPublish: boolean;
      password?: string | null;
      clearPassword?: boolean;
      seoTitle?: string | null;
      seoDescription?: string | null;
      expiresAt?: number | null;
    },
  ) =>
    request<PublishInfo>(`/api/v1/documents/${id}/publish`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  unpublishDocument: (id: string) =>
    request<{ unpublished: boolean }>(`/api/v1/documents/${id}/publish`, { method: 'DELETE' }),

  // Notification Channels
  getChannels: () => request<{ items: ChannelSummary[] }>('/api/v1/channels'),
  createChannel: (body: {
    type: ChannelType;
    name: string;
    config: Record<string, unknown>;
    isDefault?: boolean;
    isEnabled?: boolean;
  }) => request<ChannelSummary>('/api/v1/channels', { method: 'POST', body: JSON.stringify(body) }),
  updateChannel: (
    id: string,
    body: {
      name?: string;
      config?: Record<string, unknown>;
      isDefault?: boolean;
      isEnabled?: boolean;
    },
  ) =>
    request<ChannelSummary>(`/api/v1/channels/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteChannel: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/channels/${id}`, { method: 'DELETE' }),
  testChannel: (id: string) =>
    request<{ sent: boolean; statusCode: number | null; errorMessage: string | null; testedAt: number }>(
      `/api/v1/channels/${id}/test`,
      { method: 'POST' },
    ),

  // Reminders
  getReminders: (params?: { status?: string; documentId?: string }) => {
    const sp = new URLSearchParams();
    if (params?.status) sp.set('status', params.status);
    if (params?.documentId) sp.set('documentId', params.documentId);
    const qs = sp.toString();
    return request<{ items: ReminderItem[] }>(`/api/v1/reminders${qs ? `?${qs}` : ''}`);
  },
  createReminder: (body: {
    documentId?: string | null;
    blockAnchor?: string | null;
    title: string;
    description?: string | null;
    priority?: 'low' | 'normal' | 'high';
    timezone?: string;
    startAt: number;
    rrule?: string | null;
    advanceMinutes?: number;
    channelIds?: string[];
  }) => request<ReminderItem>('/api/v1/reminders', { method: 'POST', body: JSON.stringify(body) }),
  updateReminder: (
    id: string,
    body: {
      documentId?: string | null;
      title?: string;
      description?: string | null;
      priority?: 'low' | 'normal' | 'high';
      timezone?: string;
      startAt?: number;
      rrule?: string | null;
      advanceMinutes?: number;
      status?: 'active' | 'snoozed' | 'paused' | 'completed' | 'expired';
      channelIds?: string[];
    },
  ) =>
    request<ReminderItem>(`/api/v1/reminders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  completeReminder: (id: string) =>
    request<ReminderItem>(`/api/v1/reminders/${id}/complete`, { method: 'POST' }),
  snoozeReminder: (id: string, body: { minutes?: number; until?: number }) =>
    request<ReminderItem>(`/api/v1/reminders/${id}/snooze`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  triggerReminderNow: (id: string) =>
    request<{ queuedCount: number; deliveryIds: string[] }>(`/api/v1/reminders/${id}/trigger-now`, {
      method: 'POST',
    }),
  getReminderDeliveries: (id: string) =>
    request<{ items: DeliveryLogItem[] }>(`/api/v1/reminders/${id}/deliveries`),
  deleteReminder: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/reminders/${id}`, { method: 'DELETE' }),

  // Subscriptions (Wallos-inspired)
  getSubscriptions: (params?: { status?: string; category?: string; currency?: string }) => {
    const sp = new URLSearchParams();
    if (params?.status) sp.set('status', params.status);
    if (params?.category) sp.set('category', params.category);
    if (params?.currency) sp.set('currency', params.currency);
    const qs = sp.toString();
    return request<{ items: SubscriptionItem[]; analytics: SubscriptionAnalytics }>(
      `/api/v1/subscriptions${qs ? `?${qs}` : ''}`,
    );
  },
  createSubscription: (body: {
    documentId?: string | null;
    name: string;
    icon?: string | null;
    url?: string | null;
    notes?: string | null;
    price: number;
    currency: string;
    billingCycle: 'daily' | 'weekly' | 'monthly' | 'yearly';
    billingInterval: number;
    startDate: number;
    nextBillingAt?: number;
    autoRenew: boolean;
    category: string;
    paymentMethod?: string | null;
    status?: 'active' | 'paused' | 'cancelled';
    notifyEnabled: boolean;
    notifyDaysBefore: number;
    notifyHour: number;
    timezone: string;
    channelIds?: string[];
  }) =>
    request<SubscriptionItem>('/api/v1/subscriptions', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateSubscription: (
    id: string,
    body: Partial<{
      documentId: string | null;
      name: string;
      icon: string | null;
      url: string | null;
      notes: string | null;
      price: number;
      currency: string;
      billingCycle: 'daily' | 'weekly' | 'monthly' | 'yearly';
      billingInterval: number;
      startDate: number;
      nextBillingAt: number;
      autoRenew: boolean;
      category: string;
      paymentMethod: string | null;
      status: 'active' | 'paused' | 'cancelled';
      notifyEnabled: boolean;
      notifyDaysBefore: number;
      notifyHour: number;
      timezone: string;
      channelIds: string[];
    }>,
  ) =>
    request<SubscriptionItem>(`/api/v1/subscriptions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  renewSubscription: (id: string) =>
    request<SubscriptionItem>(`/api/v1/subscriptions/${id}/renew`, { method: 'POST' }),
  triggerSubscriptionNow: (id: string) =>
    request<{ queuedCount: number; deliveryIds: string[] }>(
      `/api/v1/subscriptions/${id}/trigger-now`,
      { method: 'POST' },
    ),
  getSubscriptionDeliveries: (id: string) =>
    request<{ items: SubscriptionDeliveryLogItem[] }>(`/api/v1/subscriptions/${id}/deliveries`),
  deleteSubscription: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/subscriptions/${id}`, { method: 'DELETE' }),
};
