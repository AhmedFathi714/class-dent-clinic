import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'

export interface TableColumn<T> {
  key: string
  header: string
  render: (row: T) => ReactNode
  className?: string
}

interface DataTableProps<T> {
  columns: TableColumn<T>[]
  rows: T[]
  getRowKey: (row: T) => string
  emptyMessage?: string
}

export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  emptyMessage = 'لا توجد بيانات',
}: DataTableProps<T>) {
  return (
    <div className="scrollbar-subtle overflow-x-auto">
      <table className="w-full min-w-[740px] border-collapse text-right">
        <thead>
          <tr className="border-b border-black/[0.07] bg-ink-950/[0.018]">
            {columns.map((column) => (
              <th
                key={column.key}
                className={cn('whitespace-nowrap px-5 py-3.5 text-xs font-semibold text-ink-500', column.className)}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={getRowKey(row)} className="border-b border-black/[0.05] transition last:border-0 hover:bg-gold-400/[0.035]">
              {columns.map((column) => (
                <td key={column.key} className={cn('whitespace-nowrap px-5 py-4 text-sm text-ink-700', column.className)}>
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={columns.length} className="p-10 text-center text-sm text-ink-500">{emptyMessage}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
