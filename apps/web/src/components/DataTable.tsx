import type { CSSProperties, ReactNode } from 'react'

/**
 * On a phone a row is a card: each cell goes on a line of its own with its column name before it (`--col-N`, see
 * `.data-table` in styles.css), so the table never has to be dragged sideways.
 */
export function DataTable({
  columns,
  children
}: {
  columns: string[]
  children: ReactNode
}) {
  const labels = Object.fromEntries(columns.map((column, index) => [`--col-${index + 1}`, JSON.stringify(column)])) as CSSProperties
  return (
    <div className="work-surface data-table-wrap overflow-x-auto">
      <table className="data-table min-w-full divide-y divide-slate-200" style={labels}>
        <thead className="bg-slate-50">
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" className="whitespace-nowrap px-3 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  )
}
