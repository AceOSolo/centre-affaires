import { cookies } from 'next/headers'
import Image from 'next/image'
import Link from 'next/link'

import { SuiviHistorique } from '../../components/ui/lien-retour.tsx'
import { withTenant } from '../../db/index.ts'
import { staffRoleLabels } from '../../db/staff.ts'
import { can, permissionsOf } from '../../lib/auth/permissions.ts'
import { requireStaff } from '../../lib/auth/staff.ts'
import { currentTenant, currentTenantId } from '../../lib/tenant.ts'
import { staffHasClientSpace } from '../../modules/comptes/espace-equipe.ts'
import { openStaffClientSpaceAction } from '../../modules/comptes/espace-equipe-actions.ts'
import { listDomiciliationFilesToHandle } from '../../modules/contrats/domiciliation-queries.ts'
import { countPendingMailRequests } from '../../modules/courrier/demandes-queries.ts'
import { listOfferRequests } from '../../modules/facturation/offres-portail.ts'
import { StaffNotificationBell } from '../../modules/notifications/cloche.tsx'
import { awaitsReception } from '../../modules/facturation/propositions.ts'
import { listProposals } from '../../modules/facturation/propositions-queries.ts'
import { listPendingBookings } from '../../modules/reservations/queries.ts'
import { SignOutButton } from '../(auth)/sign-out-button.tsx'
import { inboxCount as countInbox, inboxCountsByShelf } from './aujourdhui/journee.ts'
import { MobileMenu } from './mobile-menu.tsx'
import { Nav } from './nav.tsx'
import { OPENED_COOKIE, parseOpened } from './nav-plie.ts'

/**
 * Rien n'est prérendu au build dans le back-office.
 *
 * Sans cette ligne, une page sans `searchParams` est figée à la compilation :
 * elle interroge la base au build et sert ensuite un instantané. Les écrans
 * d'administration montrent des données qui changent en dehors de l'application
 * — un import, une reprise manuelle — et le jour du multi-centres un
 * instantané serait de toute façon celui du mauvais centre.
 */
export const dynamic = 'force-dynamic'

/**
 * Coque du back-office : barre latérale rangée par catégories sur grand écran,
 * menu dépliant sur écran étroit. La navigation ne montre que les droits du rôle.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Premier verrou du back-office : sans membre d'équipe, on ne rend rien.
  // Les pages et les actions serveur vérifient le droit de leur rôle par
  // `requirePermission()` — les actions ne passent pas par cette coque
  // (ADR 008, ADR 019).
  const { user, member } = await requireStaff()
  const canHandleRequests = can(member.role, 'demandes.traiter')
  const canHandleMail = can(member.role, 'courrier.gerer')
  // La cloche de l'équipe (ADR 059, ADR 070) : même droit que sa route.
  const hasBell = can(member.role, 'notifications.consulter')
  // Les dossiers de domiciliation qui attendent l'accueil (ADR 091).
  const canHandleDossiers = can(member.role, 'pieces.valider')
  const [tenant, pending, draftProposals, offerRequests, mailRequests, hasClientSpace, domiciliationFiles] = await Promise.all([
    currentTenant(),
    canHandleRequests ? listPendingBookings() : [],
    // Les devis à compléter attendent aussi (ADR 048).
    canHandleRequests ? listProposals({ statuses: ['draft', 'ready', 'sent'] }) : [],
    // Les offres demandées depuis l'espace client aussi.
    canHandleRequests ? listOfferRequests() : [],
    // Demandes de courrier à traiter, toutes natures (ADR 037, ADR 057).
    canHandleMail ? countPendingMailRequests().then((counts) => counts.total) : 0,
    withTenant(currentTenantId(), (tx) => staffHasClientSpace(tx, user)),
    canHandleDossiers ? listDomiciliationFilesToHandle().then((files) => files.length) : 0,
  ])

  const logo = (
    <Link
      href="/aujourdhui"
      className="flex items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {tenant.logoPath ? (
        <Image
          src={tenant.logoPath}
          alt={tenant.name}
          width={600}
          height={191}
          priority
          className="h-7 w-auto"
        />
      ) : (
        <span className="text-sm font-semibold tracking-tight">{tenant.name}</span>
      )}
    </Link>
  )

  // La cloche compte tout ce qui attend l'accueil, une fois chacun : les
  // réservations en attente, les devis à compléter qui n'en accompagnent pas
  // une, les offres demandées (ADR 048), les demandes de courrier (ADR 057) —
  // le nombre de « Demandes » et d'« Aujourd'hui » (ADR 070). Juste dès le
  // premier affichage, puis relu par la cloche toutes les minutes.
  const proposalsToComplete = draftProposals.filter(awaitsReception)
  const inboxCount = countInbox({
    pendingBookings: pending.length,
    proposalsToComplete: proposalsToComplete.length,
    offerRequests,
    mailRequests,
    domiciliationFiles,
  })
  // Les mêmes, par rayon du menu : chacun dit les siennes (ADR 070).
  const inboxCounts = inboxCountsByShelf({
    pendingBookings: pending,
    proposalsToComplete,
    offerRequests,
    mailRequests,
    domiciliationFiles,
  })

  // Rayons ouverts du menu, lus dès le rendu serveur : la barre latérale arrive
  // telle que le membre l'a laissée, sans saut au chargement (ADR 064, 067).
  const opened = parseOpened((await cookies()).get(OPENED_COOKIE)?.value)

  const nav = (
    <Nav
      inboxCounts={inboxCounts}
      allowed={permissionsOf(member.role)}
      opened={opened}
    />
  )

  const account = (
    <div className="flex flex-col gap-2 text-xs text-muted-foreground">
      <p>
        <span className="block font-medium text-foreground">{member.fullName ?? member.email}</span>
        {staffRoleLabels[member.role]}
      </p>
      {/* Le fuseau est affiché : toutes les heures de l'écran sont les
          siennes, alors que la base est en UTC (décision 4). */}
      <p>Heures affichées en {tenant.timezone}</p>
      {/* Le même compte peut aussi être client du centre. Un formulaire et non
          un lien : la première fois, l'action crée la fiche. */}
      <form action={openStaffClientSpaceAction}>
        <button
          type="submit"
          className="font-medium text-primary underline-offset-2 transition-colors duration-150 ease-out hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {hasClientSpace ? 'Mon espace client' : 'Créer mon espace client'}
        </button>
      </form>
      <SignOutButton
        redirectTo="/auth/equipe"
        className="self-start rounded-md border border-border bg-white px-3 py-1.5 text-xs font-medium text-foreground transition-colors duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
    </div>
  )

  // Une barre latérale rangée par catégories plutôt qu'une rangée d'onglets :
  // à vingt entrées, la rangée passait sur plusieurs lignes et mangeait la
  // hauteur de chaque écran.
  return (
    <div className="min-h-screen bg-muted font-sans text-foreground lg:flex">
      {/* Vingt liens précèdent le contenu : au clavier, on les saute. */}
      <a
        href="#contenu"
        className="sr-only z-30 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Aller au contenu
      </a>

      {/* `z-20` : le panneau de la cloche déborde sur le contenu, il doit passer devant. */}
      <aside className="sticky top-0 z-20 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-white lg:flex">
        <div className="flex items-center justify-between gap-2 pb-4 pl-6 pr-3 pt-5">
          {logo}
          {hasBell && <StaffNotificationBell initialCount={inboxCount} placement="sidebar" />}
        </div>
        <div className="flex-1 overflow-y-auto px-3 pb-6">{nav}</div>
        <div className="border-t border-border px-6 py-4">{account}</div>
      </aside>

      <header className="relative flex items-center justify-between gap-4 border-b border-border bg-white px-4 py-2 lg:hidden">
        {logo}
        <div className="flex items-center gap-2">
          {hasBell && <StaffNotificationBell initialCount={inboxCount} placement="header" />}
          <MobileMenu>
            <div className="flex flex-col gap-6">
              {nav}
              <div className="border-t border-border px-3 pt-4">{account}</div>
            </div>
          </MobileMenu>
        </div>
      </header>

      <main id="contenu" className="mx-auto w-full min-w-0 max-w-6xl flex-1 px-6 py-8">
        <SuiviHistorique />
        {children}
      </main>
    </div>
  )
}
