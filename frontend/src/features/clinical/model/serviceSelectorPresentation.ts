type SearchableService = { name: string; businessCode?: string | null; category?: string | null }

export function filterClinicalServices<T extends SearchableService>(services: T[], query: string, category: string): T[] {
  const needle = query.trim().toLocaleLowerCase('ar-EG')
  return services.filter((service) => {
    if (category !== 'ALL' && service.category !== category) return false
    if (!needle) return true
    return `${service.name} ${service.businessCode ?? ''} ${service.category ?? ''}`.toLocaleLowerCase('ar-EG').includes(needle)
  })
}

export function nextServiceIndex(current: number, key: string, count: number): number {
  if (key === 'Escape' || count === 0) return -1
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % count
  if (key === 'ArrowUp') return current < 0 ? count - 1 : (current - 1 + count) % count
  return current
}
