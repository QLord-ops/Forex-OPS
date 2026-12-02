/**
 * Where an account works (owner, 02.12.2026): not only dispatchers sign in, accounting and IT do too. Only the dispatch
 * desk looks after trucks: lines, taken trucks and covers are for it alone. The role (admin / dispatcher) still sets
 * what an account may change.
 */
export const DEPARTMENTS = ['dispatch', 'accounting', 'it'] as const;
export type Department = typeof DEPARTMENTS[number];

export const DEPARTMENT_TEXT: Record<Department, string> = { dispatch: 'диспетчерская', accounting: 'бухгалтерия', it: 'IT' };

/** Accounts from before the column existed count as the dispatch desk. */
export const isDispatchDesk = (department: string | null | undefined) => (department ?? 'dispatch') === 'dispatch';

const textOf = (department: string) => DEPARTMENT_TEXT[department as Department] ?? department;

/** Why a truck, a line or a cover cannot go to this account. */
export const notDispatchDeskText = (name: string, department: string) => `${name} — ${textOf(department)}, не диспетчер: машины, линии и подмены ведут только диспетчеры.`;
