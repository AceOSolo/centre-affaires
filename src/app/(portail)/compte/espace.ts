import { cache } from 'react'

import type { AuthenticatedUser } from '../../../lib/auth/membre.ts'
import { todayIsoDate } from '../../../lib/dates.ts'
import { currentTenant } from '../../../lib/tenant.ts'
import type { ClientAccount } from '../../../modules/clients/comptes.ts'
import { clientSections } from '../../../modules/clients/espace-rubriques.ts'
import { listContractsForAccounts } from '../../../modules/contrats/compte-queries.ts'
import { clientBellTodos, hasValidatedAgreement } from '../../../modules/contrats/domiciliation-queries.ts'
import { searchMailForAccounts } from '../../../modules/courrier/demandes-queries.ts'
import { countMailForAccounts } from '../../../modules/courrier/non-lus.ts'
import { countToSign, listInspectionsForAccounts } from '../../../modules/etats-des-lieux/queries.ts'
import { listInvoicesForAccounts } from '../../../modules/facturation/compte-queries.ts'
import { listPortalOffers } from '../../../modules/facturation/offres-portail.ts'
import { listOpenDomiciliationRequests } from '../../../modules/facturation/propositions-portail.ts'
import { listPortalProposals, proposalsToAccept } from '../../../modules/facturation/parcours-devis-queries.ts'
import { clientBellUnreadCount } from '../../../modules/notifications/cloche-client-queries.ts'
import { hasDocumentSpace } from '../../../modules/clients/pieces-queries.ts'
import { splitClientBookings } from '../../../modules/reservations/compte-regles.ts'
import { listBookingsForAccounts } from '../../../modules/reservations/compte-queries.ts'

/** Plis montrés sur l'accueil : les derniers arrivés, le reste est dans la boîte. */
const LATEST_MAIL = 3

/**
 * Ce que l'espace sait d'une entreprise, lu une fois par requête : la coque
 * s'en sert pour ses onglets et sa cloche, l'accueil pour ses cartes, les
 * préférences pour leurs groupes. `cache` évite de relire la même chose deux
 * fois dans un même rendu.
 *
 * Reçoit le compte vérifié par l'appelant : chaque page et la coque appellent
 * `requireClientAccount()` elles-mêmes (`gardes-espace-client.test.ts`). Le
 * même objet revient de cet appel dans toute la requête, d'où un seul
 * chargement. Chaque lecture passe par les requêtes de son domaine, qui
 * portent déjà la portée client (`inClientSpace`, ADR 019).
 *
 * Aucun montant de facture : Dolibarr facture (ADR 046). Les factures du site
 * ne servent plus qu'à montrer, ou non, l'onglet de la page « Factures »,
 * restée en place et vide jusqu'à la seconde tranche.
 */
export const loadClientSpace = cache(async ({ user, accounts }: { user: AuthenticatedUser; accounts: ClientAccount[] }) => {
  const tenant = await currentTenant()
  const today = todayIsoDate(tenant.timezone)
  const now = new Date()

  const [
    bookings,
    invoices,
    contracts,
    inspections,
    mail,
    latestMail,
    offers,
    domiciliationRequests,
    bellCount,
    documents,
    proposals,
    todos,
    agreementValidated,
  ] =
    await Promise.all([
      listBookingsForAccounts(accounts),
      listInvoicesForAccounts(accounts),
      listContractsForAccounts(accounts, today),
      listInspectionsForAccounts(accounts),
      // Plis non lus par la personne (ADR 077) : la pastille de l'onglet et l'accueil.
      countMailForAccounts(accounts),
      searchMailForAccounts(accounts, {}, { number: 1, size: LATEST_MAIL }, tenant.timezone),
      listPortalOffers(accounts, today),
      listOpenDomiciliationRequests(accounts),
      // Nouveautés non lues de la cloche (ADR 077), justes dès le premier affichage.
      clientBellUnreadCount(accounts, { now }),
      // Pièces justificatives de la domiciliation (ADR 075).
      hasDocumentSpace(accounts),
      // Devis remis par l'accueil (ADR 089).
      listPortalProposals(accounts),
      // Rappels de la cloche : pièces à déposer, contrat à signer (ADR 091).
      clientBellTodos(accounts),
      // Contrat de domiciliation validé : la domiciliation est ouverte (ADR 091).
      hasValidatedAgreement(accounts),
    ])

  const activeContracts = contracts.filter((contract) => contract.status === 'active')
  // Le courrier s'ouvre à la validation du contrat signé en ligne (ADR 091) ; un
  // contrat de domiciliation en cours ou du courrier déjà reçu l'ouvrent aussi,
  // pour les domiciliés d'avant ce parcours.
  const domiciliated =
    agreementValidated ||
    mail.total > 0 ||
    activeContracts.some((contract) => contract.contractType === 'domiciliation')

  return {
    user,
    accounts,
    tenant,
    today,
    upcoming: splitClientBookings(bookings, now).upcoming,
    activeContracts,
    toSign: countToSign(inspections),
    domiciliated,
    mail,
    latestMail: latestMail.rows,
    offerCount: offers.length,
    // Demandes de domiciliation en cours (ADR 068) : seule trace, dans
    // l'espace, d'une demande qui n'est qu'un devis.
    domiciliationRequests,
    proposals,
    proposalsToAccept: proposalsToAccept(proposals).length,
    bell: { count: bellCount + todos.length, unreadMail: mail.unread },
    todos,
    // Ce que l'entreprise utilise : les groupes de préférences à montrer (ADR 077).
    usage: {
      domiciliated,
      bookings: bookings.length,
      contracts: contracts.length,
      inspections: inspections.length,
      invoices: invoices.length,
    },
    sections: clientSections({
      domiciliated,
      invoices: invoices.length,
      contracts: contracts.length,
      inspections: inspections.length,
      unreadMail: mail.unread,
      documents,
      proposals: proposals.length,
    }),
  }
})
