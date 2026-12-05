import { useQuery } from '@tanstack/react-query';
import type { LocationDto, Paginated, RoleDto } from '@mbr/shared';
import { api } from './client';

export interface PermissionRow {
  code: string;
  module: string;
  scope: 'tenant' | 'location';
  milestone: number;
  nameEn: string;
  nameAr: string;
}
export interface PermissionGroup {
  module: string;
  nameEn: string;
  nameAr: string;
  permissions: PermissionRow[];
}
export interface Attribute {
  id: string;
  code: string;
  nameEn?: string;
  nameAr?: string;
  hex?: string | null;
  sortOrder?: number;
}
export interface PriceList {
  id: string;
  currency: string;
  name: string;
}
export interface Subscription {
  plan: { code: string; nameEn: string; nameAr: string; features: string[] };
  usage: Record<'branches' | 'warehouses' | 'users', { used: number; limit: number | null }>;
}

export const useLocations = () => useQuery({ queryKey: ['locations'], queryFn: () => api.get<Paginated<LocationDto>>('/locations?pageSize=100') });
export const useRoles = () => useQuery({ queryKey: ['roles'], queryFn: () => api.get<RoleDto[]>('/roles') });
export const usePermissions = () =>
  useQuery({ queryKey: ['permissions'], queryFn: () => api.get<PermissionGroup[]>('/permissions'), staleTime: Infinity });
export const useSizes = () => useQuery({ queryKey: ['sizes'], queryFn: () => api.get<Attribute[]>('/catalog/sizes') });
export const useColours = () => useQuery({ queryKey: ['colours'], queryFn: () => api.get<Attribute[]>('/catalog/colours') });
export const useCategories = () => useQuery({ queryKey: ['categories'], queryFn: () => api.get<Attribute[]>('/catalog/categories') });
export const usePriceLists = () => useQuery({ queryKey: ['price-lists'], queryFn: () => api.get<PriceList[]>('/price-lists') });
export const useSubscription = () => useQuery({ queryKey: ['subscription'], queryFn: () => api.get<Subscription>('/subscription') });
