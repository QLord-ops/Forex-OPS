/**
 * Where an account works (owner, 02.12.2026): not only dispatchers sign in, accounting and IT do too. Only the dispatch
 * desk takes trucks, lines and covers; the role still sets what an account may change. The server checks it again.
 */
export type Department = 'dispatch' | 'accounting' | 'it'
export const DEPARTMENTS: Department[] = ['dispatch', 'accounting', 'it']
export const DEPARTMENT_LABEL: Record<Department, string> = { dispatch: 'Диспетчерская', accounting: 'Бухгалтерия', it: 'IT' }

/** Accounts from before 02.12.2026 and the shared login count as the dispatch desk. */
export const isDispatchDesk = (department: string | null | undefined) => (department ?? 'dispatch') === 'dispatch'

/** The role a new account of that department starts with: accounting and IT get admin rights (owner, 02.12.2026). */
export const defaultRoleOf = (department: Department): 'admin' | 'dispatcher' => department === 'dispatch' ? 'dispatcher' : 'admin'

export const departmentLabel = (department: string | null | undefined) => DEPARTMENT_LABEL[(department ?? 'dispatch') as Department] ?? department ?? ''
