import { detectDocumentType, type ChecklistState } from '../clients/pieces-regles.ts'
import type { DomiciliationAgreementStatus } from './schema-domiciliation.ts'

/**
 * Parcours de la domiciliation, après la demande (recette du 27/11, lot 5,
 * ADR 091), sans base ni rendu :
 *
 * 1. devis accepté par le client (ADR 089) ;
 * 2. pièces justificatives déposées puis validées par l'accueil (ADR 075) ;
 * 3. contrat remis par l'accueil, lu et signé en ligne par le client ;
 * 4. contrat validé par l'accueil : l'espace de domiciliation (courrier)
 *    s'ouvre.
 */

/** Ce que le client lit, en texte : jamais la seule couleur. */
export const agreementClientLabels: Record<DomiciliationAgreementStatus, string> = {
  remitted: 'À signer',
  signed: 'Signé, en cours de validation',
  validated: 'Validé',
  withdrawn: 'Retiré par le centre',
}

/** Ce que l'équipe lit. */
export const agreementStaffLabels: Record<DomiciliationAgreementStatus, string> = {
  remitted: 'Remis, attend la signature du client',
  signed: 'Signé par le client, à valider',
  validated: 'Validé : domiciliation ouverte',
  withdrawn: 'Retiré',
}

/** Un contrat qui attend encore quelqu'un : la signature du client ou la validation de l'accueil. */
export function isOpenAgreement(status: DomiciliationAgreementStatus): boolean {
  return status === 'remitted' || status === 'signed'
}

/* -------------------------------------------------------------------------- */
/* Remise et validation par l'accueil                                         */
/* -------------------------------------------------------------------------- */

export type RemitFacts = {
  /** Le devis de domiciliation du client a été accepté (en ligne ou dans Dolibarr). */
  proposalAccepted: boolean
  /** Un contrat attend déjà sa signature ou sa validation. */
  openAgreement: boolean
  /** Un PDF à remettre : le modèle du centre, ou celui joint pour ce client. */
  hasPdf: boolean
}

/** Peut-on remettre un contrat ? Rend la raison du refus, à montrer telle quelle, ou `null`. */
export function remitRefusal(facts: RemitFacts): string | null {
  if (facts.openAgreement) return 'Un contrat attend déjà la signature du client ou votre validation : retirez-le d’abord.'
  if (!facts.proposalAccepted) return 'Le contrat se remet une fois le devis de domiciliation accepté par le client.'
  if (!facts.hasPdf) {
    return 'Aucun modèle de contrat : déposez-le dans Réglages > Domiciliation > Contrat de domiciliation, ou joignez le PDF de ce client.'
  }
  return null
}

export type ValidateFacts = {
  status: DomiciliationAgreementStatus
  /** États des pièces demandées à l'entreprise (`documentChecklist`). */
  pieces: readonly ChecklistState[]
}

/**
 * Peut-on valider le contrat, et ouvrir la domiciliation ? Il faut la
 * signature du client et toutes les pièces demandées validées — *choix par
 * défaut, à confirmer en recette*. Rend la raison du refus, ou `null`.
 */
export function validateRefusal(facts: ValidateFacts): string | null {
  if (facts.status !== 'signed') return 'Le contrat se valide une fois signé par le client.'
  const pending = facts.pieces.filter((state) => state !== 'accepted').length
  if (pending > 0) {
    return pending === 1
      ? 'Une pièce justificative n’est pas encore validée : vérifiez-la avant de valider le contrat.'
      : `${pending} pièces justificatives ne sont pas encore validées : vérifiez-les avant de valider le contrat.`
  }
  return null
}

export const WITHDRAWAL_REASON_MAX = 500

export function parseWithdrawalReason(value: string | null | undefined): { ok: true; reason: string | null } | { ok: false; error: string } {
  const reason = (value ?? '').replace(/\s+/g, ' ').trim()
  if (reason.length > WITHDRAWAL_REASON_MAX) {
    return { ok: false, error: `Le motif tient en ${WITHDRAWAL_REASON_MAX} caractères au plus.` }
  }
  return { ok: true, reason: reason || null }
}

/* -------------------------------------------------------------------------- */
/* Signature par le client                                                    */
/* -------------------------------------------------------------------------- */

export const SIGNER_NAME_MAX = 120

export type SignatureErrors = Partial<Record<'consent' | 'name', string>>

/**
 * Le formulaire de signature : la case « J'ai lu le contrat et je le signe »
 * cochée, et le nom du signataire, écrit en entier.
 */
export function parseSignature(input: { consent: unknown; name: unknown }):
  | { ok: true; name: string }
  | { ok: false; errors: SignatureErrors } {
  const errors: SignatureErrors = {}
  if (input.consent !== 'on' && input.consent !== 'oui') {
    errors.consent = 'Cochez la case pour signer le contrat.'
  }
  const name = String(input.name ?? '').replace(/\s+/g, ' ').trim()
  if (name.length < 3 || !name.includes(' ')) {
    errors.name = 'Écrivez votre prénom et votre nom.'
  } else if (name.length > SIGNER_NAME_MAX) {
    errors.name = `Le nom tient en ${SIGNER_NAME_MAX} caractères au plus.`
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, name }
}

/** Le navigateur du signataire, tel qu'on le garde : tronqué, sans caractère de contrôle. */
export function signerUserAgent(value: string | null | undefined): string | null {
  const cleaned = (value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return cleaned ? cleaned.slice(0, 300) : null
}

/* -------------------------------------------------------------------------- */
/* Le PDF                                                                     */
/* -------------------------------------------------------------------------- */

export const CONTRACT_MAX_BYTES = 10 * 1024 * 1024

/** Le contrat est un PDF, lu dans ses octets, de 10 Mo au plus. */
export function checkContractPdf(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) return 'Choisissez le contrat à déposer, en PDF.'
  if (detectDocumentType(bytes) !== 'application/pdf') return 'Le contrat se dépose en PDF.'
  if (bytes.byteLength > CONTRACT_MAX_BYTES) return 'Le PDF dépasse 10 Mo.'
  return null
}

/** Nom de fichier gardé : sans chemin, 200 caractères au plus, « contrat.pdf » à défaut. */
export function contractFileName(name: string | null | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, '').trim() ?? ''
  return (base || 'contrat-de-domiciliation.pdf').slice(0, 200)
}

/* -------------------------------------------------------------------------- */
/* Les étapes, pour la page du client                                         */
/* -------------------------------------------------------------------------- */

export type StepState = 'done' | 'current' | 'waiting' | 'upcoming'

export type DossierStep = {
  key: 'devis' | 'pieces' | 'contrat' | 'ouverture'
  title: string
  state: StepState
  /** Ce qui en est, en une phrase. */
  detail: string
}

export type DossierFacts = {
  /** Devis de domiciliation : accepté, envoyé (à accepter), ou pas encore remis. */
  proposal: 'accepted' | 'sent' | 'pending' | 'none'
  pieces: readonly ChecklistState[]
  agreement: DomiciliationAgreementStatus | null
}

export const stepStateLabels: Record<StepState, string> = {
  done: 'Fait',
  current: 'À faire',
  waiting: 'En cours au centre',
  upcoming: 'À venir',
}

/**
 * Les quatre étapes de la domiciliation, telles que le client les lit sur
 * « Pièces justificatives & contrat ». « À faire » : c'est à lui d'agir ;
 * « En cours au centre » : c'est à l'accueil.
 */
export function dossierSteps(facts: DossierFacts): DossierStep[] {
  const validated = facts.agreement === 'validated'
  const missing = facts.pieces.filter((state) => state === 'missing' || state === 'refused').length
  const received = facts.pieces.filter((state) => state === 'received').length

  const devis: DossierStep =
    facts.proposal === 'accepted' || validated
      ? { key: 'devis', title: 'Devis', state: 'done', detail: 'Devis accepté.' }
      : facts.proposal === 'sent'
        ? { key: 'devis', title: 'Devis', state: 'current', detail: 'Votre devis est prêt : consultez-le et acceptez-le.' }
        : { key: 'devis', title: 'Devis', state: 'waiting', detail: 'Le centre prépare votre devis.' }

  const pieces: DossierStep =
    missing > 0
      ? {
          key: 'pieces',
          title: 'Pièces justificatives',
          state: 'current',
          detail: missing === 1 ? '1 pièce à déposer.' : `${missing} pièces à déposer.`,
        }
      : received > 0
        ? {
            key: 'pieces',
            title: 'Pièces justificatives',
            state: 'waiting',
            detail: received === 1 ? '1 pièce en cours de vérification.' : `${received} pièces en cours de vérification.`,
          }
        : { key: 'pieces', title: 'Pièces justificatives', state: 'done', detail: 'Toutes les pièces sont validées.' }

  const contrat: DossierStep =
    facts.agreement === 'remitted'
      ? { key: 'contrat', title: 'Contrat', state: 'current', detail: 'Votre contrat est prêt : lisez-le, puis signez-le en ligne.' }
      : facts.agreement === 'signed'
        ? { key: 'contrat', title: 'Contrat', state: 'waiting', detail: 'Contrat signé : le centre le valide.' }
        : validated
          ? { key: 'contrat', title: 'Contrat', state: 'done', detail: 'Contrat signé et validé.' }
          : {
              key: 'contrat',
              title: 'Contrat',
              state: devis.state === 'done' ? 'waiting' : 'upcoming',
              detail:
                devis.state === 'done'
                  ? 'Le centre prépare votre contrat : il paraîtra ici, à signer.'
                  : 'Le contrat vous est remis une fois le devis accepté.',
            }

  const ouverture: DossierStep = validated
    ? { key: 'ouverture', title: 'Domiciliation ouverte', state: 'done', detail: 'Votre courrier est dans la rubrique « Courrier ».' }
    : {
        key: 'ouverture',
        title: 'Domiciliation ouverte',
        state: 'upcoming',
        detail: 'Votre espace courrier s’ouvre dès la validation du contrat.',
      }

  return [devis, pieces, contrat, ouverture]
}

/* -------------------------------------------------------------------------- */
/* Rappels de la cloche du client                                             */
/* -------------------------------------------------------------------------- */

export type ClientTodo = {
  key: 'pieces' | 'contrat'
  clientId: string
  label: string
  summary: string
  href: string
}

/**
 * Ce qui attend le client tant que ce n'est pas fait, en tête de sa cloche :
 * ses pièces à déposer (manquantes ou refusées), son contrat à signer. Un
 * rappel n'est pas un événement : il ne se marque pas lu, il disparaît quand
 * la chose est faite.
 */
export function clientTodos(
  dossiers: readonly { clientId: string; clientName: string; pieces: readonly ChecklistState[]; agreement: DomiciliationAgreementStatus | null }[],
  several: boolean,
): ClientTodo[] {
  const href = '/compte/pieces'
  return dossiers.flatMap((dossier) => {
    const suffix = several ? ` — ${dossier.clientName}` : ''
    const todos: ClientTodo[] = []
    const missing = dossier.pieces.filter((state) => state === 'missing' || state === 'refused').length
    // Plus de pièce à demander une fois la domiciliation ouverte.
    if (missing > 0 && dossier.agreement !== 'validated') {
      todos.push({
        key: 'pieces',
        clientId: dossier.clientId,
        label: 'Déposez vos pièces justificatives',
        summary: `${missing === 1 ? '1 pièce à déposer' : `${missing} pièces à déposer`}${suffix}`,
        href,
      })
    }
    if (dossier.agreement === 'remitted') {
      todos.push({
        key: 'contrat',
        clientId: dossier.clientId,
        label: 'Signez votre contrat de domiciliation',
        summary: `Contrat à lire et signer en ligne${suffix}`,
        href: `${href}#contrat-${dossier.clientId}`,
      })
    }
    return todos
  })
}
