import type { CrmPullFlow } from './commun.ts'

/**
 * Où en est la lecture des flux reçus d'un CRM en ligne (ADR 102), gardé dans
 * `crm_connections.sync_state`. Module pur.
 *
 * Par flux : l'instant du début du dernier passage **complet** (`doneAt`), et,
 * si une lecture a été coupée faute de temps, la page où la reprendre
 * (`page`) avec la borne qu'elle employait (`pageSince`) : la reprise relit
 * la même liste, pas une autre.
 */
export type CrmFlowSyncState = {
  doneAt: string | null
  page: string | null
  pageSince: string | null
}

export type CrmSyncState = Partial<Record<CrmPullFlow, CrmFlowSyncState>>

/**
 * Marge prise sur le dernier passage : une fiche modifiée pendant la lecture
 * précédente, ou datée par une horloge du CRM un peu en retard, est relue
 * plutôt que perdue. Relire une fiche inchangée ne change rien.
 */
export const SYNC_OVERLAP_MS = 10 * 60 * 1000

const emptyFlowState: CrmFlowSyncState = { doneAt: null, page: null, pageSince: null }

/** L'état d'un flux relu de la base : une valeur illisible vaut « jamais lu ». */
export function readFlowState(state: CrmSyncState | null | undefined, flow: CrmPullFlow): CrmFlowSyncState {
  const raw = state?.[flow] as Partial<CrmFlowSyncState> | undefined
  if (!raw || typeof raw !== 'object') return emptyFlowState
  const instant = (value: unknown) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null)
  return {
    doneAt: instant(raw.doneAt),
    page: typeof raw.page === 'string' && raw.page ? raw.page.slice(0, 2000) : null,
    pageSince: instant(raw.pageSince),
  }
}

/**
 * La borne `since` du prochain appel : celle de la page en cours s'il y en a
 * une, sinon le dernier passage complet moins la marge, sinon `null` (tout
 * lire).
 */
export function nextSince(flowState: CrmFlowSyncState): Date | null {
  if (flowState.page) return flowState.pageSince ? new Date(flowState.pageSince) : null
  return flowState.doneAt ? new Date(Date.parse(flowState.doneAt) - SYNC_OVERLAP_MS) : null
}

/** Après une page lue : la suivante à reprendre, ou le passage complet. */
export function afterPage(
  flowState: CrmFlowSyncState,
  input: { next: string | null; since: Date | null; runStartedAt: Date },
): CrmFlowSyncState {
  if (input.next) return { doneAt: flowState.doneAt, page: input.next, pageSince: input.since ? input.since.toISOString() : null }
  return { doneAt: input.runStartedAt.toISOString(), page: null, pageSince: null }
}
