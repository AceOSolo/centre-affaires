import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

import { eq, sql } from 'drizzle-orm'

import { DB_PROPOSAL_ACCEPTANCE_REFUSED, dbErrorCode } from '../../db/errors.ts'
import { withTenant, type Transaction } from '../../db/index.ts'
import { ouvrirBasesDeTest, raisonDeSaut, viderTables, type TestDatabases } from '../../db/test-support.ts'
import { DEFAULT_TENANT_ID } from '../../db/tenants.ts'
import { wallClockToUtc } from '../../lib/dates.ts'
import { listPendingRequests } from '../reservations/demandes-queries.ts'
import { createBookingRequest } from '../reservations/queries.ts'
import { bookings } from '../reservations/schema.ts'
import {
  acceptProposalAsClient,
  listOutcomesToPush,
  listPortalProposals,
  markOutcomePushed,
  prevalidateProposal,
} from './parcours-devis-queries.ts'
import { addProposalLine, createProposalInTransaction, markProposalSent, recordProposalOutcome } from './propositions-queries.ts'
import type { LineDraft } from './propositions.ts'
import { addRatePlanItem } from './queries.ts'
import { proposals } from './schema-devis.ts'

/**
 * Parcours devis contre la base (ADR 089) : prévalidation par l'accueil,
 * devis visible du client une fois dans Dolibarr, acceptation qui confirme la
 * demande, issue de Dolibarr qui confirme ou libère le créneau, et la règle
 * `CA031` (`53-acceptation-devis.sql`).
 *
 *   TEST_DB_NAME=ca_test_r3_lot3 node --test src/modules/facturation/parcours-devis.db.test.ts
 */
describe('parcours devis : prévalidation et acceptation', { skip: raisonDeSaut }, () => {
  let bases: TestDatabases

  const SALLE = '01a00000-0000-7000-8000-000000f0b001'
  const CLIENT = '01a00000-0000-7000-8000-000000f0c001'
  const AUTRE = '01a00000-0000-7000-8000-000000f0c002'
  const MEMBRE = '01a00000-0000-7000-8000-000000f0m001'
  const GRILLE = '01a00000-0000-7000-8000-000000f0a001'
  const ACCUEIL = '01a00000-0000-7000-8000-000000f0s001'
  const compte = [{ memberId: MEMBRE, clientId: CLIENT, clientName: 'Acme SAS' }]

  const asTenant = <T>(run: (tx: Transaction) => Promise<T>) => withTenant(DEFAULT_TENANT_ID, run, bases.app.db)

  const ligne: LineDraft = {
    source: 'manual',
    label: 'Domiciliation — forfait mensuel',
    description: null,
    unit: 'month',
    quantity: 12,
    unitPriceCents: 3_000,
    discountBp: null,
    discountAmountCents: null,
    vatRateBp: 2_000,
    resourceId: null,
    serviceId: null,
    ratePlanItemId: null,
  }

  /** Une domiciliation de l'entreprise, chiffrée, prête puis reprise par Dolibarr. */
  const transmis = async (clientId = CLIENT) => {
    const proposal = await asTenant((tx) =>
      createProposalInTransaction(tx, {
        product: 'domiciliation',
        channel: 'client',
        clientId,
        requesterEmail: 'lea@acme.fr',
        answers: { situation: 'creation' },
        lines: [],
      }),
    )
    await addProposalLine(proposal.id, ligne)
    await asTenant((tx) => tx.update(proposals).set({ status: 'ready', validatedByStaffId: ACCUEIL }).where(eq(proposals.id, proposal.id)))
    await markProposalSent(proposal.id, { id: `9${proposal.number.slice(-3)}`, ref: null })
    return proposal
  }

  const lire = async (id: string) => {
    const [row] = await asTenant((tx) => tx.select().from(proposals).where(eq(proposals.id, id)))
    return row
  }

  const code = async (run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (error) {
      return dbErrorCode(error)
    }
    return undefined
  }

  before(async () => {
    bases = await ouvrirBasesDeTest()
    ;(globalThis as { database?: unknown }).database = bases.app
  })

  after(async () => {
    delete (globalThis as { database?: unknown }).database
    await bases.fermer()
  })

  beforeEach(async () => {
    await viderTables(
      bases.owner,
      'proposal_lines',
      'proposals',
      'document_sequences',
      'bookings',
      'rate_plan_items',
      'rate_plans',
      'client_members',
      'clients',
      'resources',
      'staff_members',
    )
    await bases.owner.db.execute(sql`insert into staff_members (id, email, role) values (${ACCUEIL}, 'accueil@centre.fr', 'staff')`)
    await asTenant(async (tx) => {
      await tx.execute(sql`insert into resources (id, resource_type, code, name) values (${SALLE}, 'salle', 'SAL-01', 'Salle Horizon')`)
      await tx.execute(sql`insert into clients (id, name) values (${CLIENT}, 'Acme SAS'), (${AUTRE}, 'Autre SARL')`)
      await tx.execute(sql`insert into client_members (id, client_id, email, full_name) values (${MEMBRE}, ${CLIENT}, 'lea@acme.fr', 'Léa Martin')`)
      await tx.execute(sql`insert into rate_plans (id, name, is_default) values (${GRILLE}, 'Tarifs 2027', true)`)
    })
    await addRatePlanItem({ ratePlanId: GRILLE, resourceType: 'salle', unit: 'half_day', amountCents: 9_000 })
  })

  it('ne montre au client que le devis prévalidé, et le fait accepter une fois', async () => {
    const proposal = await transmis()
    assert.equal((await listPortalProposals(compte)).length, 0, 'pas encore prévalidé')

    const prevalidated = await prevalidateProposal(proposal.id, ACCUEIL)
    assert.equal(prevalidated.result, 'ok')
    assert.ok((await lire(proposal.id)).prevalidatedAt, 'date posée par la base')
    assert.equal((await prevalidateProposal(proposal.id, ACCUEIL)).result, 'refuse', 'une seule fois')

    const [visible] = await listPortalProposals(compte)
    assert.equal(visible?.id, proposal.id)
    assert.equal(visible?.lines.length, 1)
    // Une autre entreprise ne le voit pas, ne l'accepte pas.
    const autre = [{ memberId: MEMBRE, clientId: AUTRE, clientName: 'Autre SARL' }]
    assert.equal((await listPortalProposals(autre)).length, 0)
    assert.equal((await acceptProposalAsClient({ accounts: autre, proposalId: proposal.id, name: 'X' })).result, 'refuse')

    assert.equal((await acceptProposalAsClient({ accounts: compte, proposalId: proposal.id, name: '  Léa Martin ' })).result, 'ok')
    const accepted = await lire(proposal.id)
    assert.equal(accepted.status, 'accepted')
    assert.equal(accepted.acceptedByName, 'Léa Martin')
    assert.equal(accepted.acceptedByMemberId, MEMBRE)
    assert.ok(accepted.outcomeAt)
    assert.equal((await acceptProposalAsClient({ accounts: compte, proposalId: proposal.id, name: 'Léa' })).result, 'refuse')

    // L'issue part vers Dolibarr, une fois.
    assert.deepEqual((await listOutcomesToPush()).map((row) => row.id), [proposal.id])
    await markOutcomePushed(proposal.id)
    assert.ok((await lire(proposal.id)).outcomePushedAt)
    assert.equal((await listOutcomesToPush()).length, 0)
  })

  it('tient la règle en base (CA031)', async () => {
    const proposal = await transmis()
    const update = (values: Partial<typeof proposals.$inferInsert>) =>
      code(() => asTenant((tx) => tx.update(proposals).set(values).where(eq(proposals.id, proposal.id))))
    // Acceptation sans prévalidation, sans nom, ou hors signature : refusées.
    assert.equal(await update({ status: 'accepted', acceptedByMemberId: MEMBRE, acceptedByName: 'Léa' }), DB_PROPOSAL_ACCEPTANCE_REFUSED)
    assert.equal(await update({ outcomePushedAt: new Date() }), DB_PROPOSAL_ACCEPTANCE_REFUSED)
    await prevalidateProposal(proposal.id, ACCUEIL)
    assert.equal(await update({ prevalidatedAt: new Date('2020-01-01T00:00:00Z') }), DB_PROPOSAL_ACCEPTANCE_REFUSED)
    assert.equal(await update({ status: 'accepted', acceptedByMemberId: MEMBRE, acceptedByName: ' ' }), DB_PROPOSAL_ACCEPTANCE_REFUSED)
    assert.equal(await update({ acceptedByMemberId: MEMBRE, acceptedByName: 'Léa' }), DB_PROPOSAL_ACCEPTANCE_REFUSED)
    // Un devis annulé ne se prévalide pas.
    const other = await transmis()
    await asTenant((tx) => tx.update(proposals).set({ status: 'cancelled' }).where(eq(proposals.id, other.id)))
    assert.equal(
      await code(() => asTenant((tx) => tx.update(proposals).set({ prevalidatedByStaffId: ACCUEIL }).where(eq(proposals.id, other.id)))),
      DB_PROPOSAL_ACCEPTANCE_REFUSED,
    )
  })

  it('sort de la file une demande prévalidée ; signée dans Dolibarr, elle est confirmée', async () => {
    const created = await createBookingRequest({
      resourceId: SALLE,
      startsAt: wallClockToUtc('2027-01-12T09:00', 'Europe/Paris'),
      endsAt: wallClockToUtc('2027-01-12T13:00', 'Europe/Paris'),
      title: 'Comité',
      requesterName: 'Camille Dupont',
      requesterEmail: 'camille@exemple.fr',
      requesterPhone: '0600000000',
      proposal: { product: 'espace', answers: { participants: 8, usage: 'reunion' }, timeZone: 'Europe/Paris' },
    })
    const proposalId = created.proposal!.id
    assert.equal((await listPendingRequests()).length, 1)
    assert.equal((await prevalidateProposal(proposalId, ACCUEIL)).result, 'ok', 'prêt : prévalidé avant Dolibarr')
    assert.equal((await listPendingRequests()).length, 0, 'il attend le client, plus l’accueil')
    await markProposalSent(proposalId, { id: '777', ref: 'PR2701-0001' })

    const [pending] = await asTenant((tx) => tx.select().from(bookings).where(eq(bookings.id, created.id)))
    assert.equal(pending.status, 'pending', 'devis envoyé : le créneau reste bloqué, non confirmé')

    const outcome = await recordProposalOutcome(proposalId, 'accepted')
    assert.deepEqual(outcome.bookingIds, [created.id])
    const [confirmed] = await asTenant((tx) => tx.select().from(bookings).where(eq(bookings.id, created.id)))
    assert.equal(confirmed.status, 'confirmed')
  })

  it('refusé dans Dolibarr, le créneau est libéré', async () => {
    const created = await createBookingRequest({
      resourceId: SALLE,
      startsAt: wallClockToUtc('2027-01-13T09:00', 'Europe/Paris'),
      endsAt: wallClockToUtc('2027-01-13T13:00', 'Europe/Paris'),
      title: 'Comité',
      requesterName: 'Camille Dupont',
      requesterEmail: 'camille@exemple.fr',
      requesterPhone: '0600000000',
      proposal: { product: 'espace', answers: { participants: 8, usage: 'reunion' }, timeZone: 'Europe/Paris' },
    })
    await markProposalSent(created.proposal!.id, { id: '778', ref: null })
    await recordProposalOutcome(created.proposal!.id, 'refused')
    const [row] = await asTenant((tx) => tx.select().from(bookings).where(eq(bookings.id, created.id)))
    assert.equal(row.status, 'cancelled')
    assert.equal(row.cancellationReason, 'Devis refusé.')
    assert.equal((await lire(created.proposal!.id)).status, 'refused', 'l’annulation de la réservation ne touche pas un devis clos')
  })
})
