import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../../api/http-client';
import { useAuth } from '../../../domain/auth/auth-context';

export type ActivityArea = 'studio' | 'reports';
export type AlertsFilterArea = 'all' | ActivityArea;

export async function loadActivity(area: ActivityArea, unreadOnly: boolean, offset: number) {
    const { data, error } = await apiClient.GET('/api/v1/workspace/activity', {
        params: { query: { area, unread_only: unreadOnly, offset } },
    });
    if (error || !data) throw new Error('Activity unavailable');
    return data;
}

export function useAreaAlertsCount(area: ActivityArea): { count: number; enabled: boolean } {
    const { authMode, company, currentUser } = useAuth();
    const enabled = authMode === 'backend_jwt' && Boolean(company);
    const badge = useQuery({
        queryKey: ['workspace-activity', company?.id, currentUser.id, area, 'badge'],
        queryFn: () => loadActivity(area, true, 0),
        enabled,
        refetchInterval: 15_000,
        retry: false,
    });
    const count = (badge.data?.unread_count ?? 0) + (badge.data?.reminder_count ?? 0);
    return { count, enabled };
}
