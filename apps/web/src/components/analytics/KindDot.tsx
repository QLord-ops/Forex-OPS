import type { StopKind } from '../../lib/analytics'

/** The colour of a stop's kind; always shown next to its name, never alone. */
export function KindDot({ kind }: { kind: StopKind }) {
  return <span className={`analytics-dot analytics-dot-${kind.toLowerCase()}`} aria-hidden="true" />
}
