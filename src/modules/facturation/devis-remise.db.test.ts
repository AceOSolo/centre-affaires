import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

import { eq, sql } from 'drizzle-orm'

import { DB_PROPOSAL_REFUSED, DB_PROPOSAL_REMITTANCE_REFUSED, dbErrorCode } from '../../db/errors.ts'
import { withTenant, type Transaction } from '../../db/index.ts'
import { ouvrirBasesDeTest, raisonDeSaut, viderTables, type TestDatabases } from '../../db/test-support.ts'
import { DEFAULT_TENANT_ID } from '../../db/tenants.ts'
import { sealSecret } from '../../lib/chiffrement.ts'
import type { CrmRequest } from '../crm/adresse.ts'
import { quoteCrmState } from '../crm/queries.ts'
import { notifyProposalRemitted } from '../notifications/declencheurs-devis.ts'
import { forcedPushFailure, pushProposalNow, pushReadyProposals } from './devis-dolibarr-envoi.ts'
import { canRemitWithoutCrm } from './parcours-devis.ts'
import {
  acceptProposalAsClient,
  listPortalProposals,
  prevalidateProposal,
  remitProposalWithoutCrm,
} from './parcours-devis-queries.ts'
import { addProposalLine, createProposalInTransaction } from './propositions-queries.ts'
import type { LineDraft } from './propositions.ts'
import { proposals } from './schema-devis.ts'

/**
 * Devis prévalidé débloqué à la main (ADR 106) : « Envoyer maintenant à
 * Dolibarr », réussi ou échoué (Dolibarr simulé), et « Remettre au client sans
 * attendre Dolibarr », puis reprise par Dolibarr sans second courriel — y
 * compris quand le client a accepté entre-temps. Règle `CA047`.
 *
 *   TEST_DB_NAME=ca_test_r5_lot4 node --test src/modules/facturation/devis-remise.db.test.ts
 */
describe('devis prévalidé : envoi forcé et remise sans Dolibarr', { skip: raisonDeSaut }, () => {
  let bases: TestDatabases
  // Une clé de test : la clé d'API du CRM est chiffrée en base (le CI n'a pas de `.env.local`).
  const savedKey = process.env.SECRETS_ENCRYPTION_KEY

  const CLIENT = '01a00000-0000-7000-8000-000000f4c001'
  const MEMBRE = '01a00000-0000-7000-8000-000000f4m001'
  const ACCUEIL = '01a00000-0000-7000-8000-000000f4s001'
  const compte = [{ memberId: MEMBRE, clientId: CLIENT, clientName: 'Acme SAS' }]
  const BASE = 'https://crm.exemple.fr'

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

  /** Un devis de l'entreprise, prêt et prévalidé, pas encore dans Dolibarr. */
  const prevalide = async () => {
    const proposal = await asTenant((tx) =>
      createProposalInTransaction(tx, {
        product: 'domiciliation',
        channel: 'client',
        clientId: CLIENT,
        requesterEmail: 'lea@acme.fr',
        answers: { situation: 'creation' },
        lines: [],
      }),
    )
    await addProposalLine(proposal.id, ligne)
    await asTenant((tx) => tx.update(proposals).set({ status: 'ready', validatedByStaffId: ACCUEIL }).where(eq(proposals.id, proposal.id)))
    assert.equal((await prevalidateProposal(proposal.id, ACCUEIL)).result, 'ok')
    return proposal
  }

  const lire = async (id: string) => {
    const [row] = await asTenant((tx) => tx.select().from(proposals).where(eq(proposals.id, id)))
    return row
  }

  const courriels = async (id: string) => {
    const [rows] = (await bases.owner.client.query(
      `select count(*) as n from notification_deliveries where event = 'proposal_remitted' and related_id = ?`,
      [id],
    )) as unknown as [{ n: number }[]]
    return Number(rows[0].n)
  }

  const code = async (run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (error) {
      return dbErrorCode(error)
    }
    return undefined
  }

  /** Dolibarr simulé : rien de trouvé, tout se crée ; `panne`, la création du tiers échoue. */
  let appels: string[] = []
  const dolibarr =
    (panne = false): CrmRequest =>
    async ({ url, method }) => {
      const path = url.replace(`${BASE}/api/index.php`, '').split('?')[0]
      appels.push(`${method} ${path}`)
      const rep = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) })
      if (method === 'GET' && path === '/proposals/501') return rep(200, { id: '501', ref: 'PR2612-0001', statut: 1 })
      if (method === 'GET') return rep(404, { error: { code: 404, message: 'Not found' } })
      if (method === 'POST' && path === '/thirdparties') {
        return panne ? rep(500, { error: { code: 500, message: 'Error creating thirdparty' } }) : rep(200, 301)
      }
      if (method === 'POST' && path === '/contacts') return rep(200, 401)
      if (method === 'POST' && path === '/proposals') return rep(200, 501)
      return rep(200, 1)
    }

  before(async () => {
    process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 4).toString('base64')
    bases = await ouvrirBasesDeTest()
    ;(globalThis as { database?: unknown }).database = bases.app
  })

  after(async () => {
    delete (globalThis as { database?: unknown }).database
    if (savedKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY
    else process.env.SECRETS_ENCRYPTION_KEY = savedKey
    await bases.fermer()
  })

  beforeEach(async () => {
    appels = []
    await viderTables(
      bases.owner,
      'notification_deliveries',
      'crm_exchanges',
      'crm_connections',
      'proposal_lines',
      'proposals',
      'document_sequences',
      'client_members',
      'clients',
      'staff_members',
    )
    await bases.owner.db.execute(
      sql`insert into staff_members (id, email, full_name, role) values (${ACCUEIL}, 'accueil@centre.fr', 'Marie Accueil', 'staff')`,
    )
    await asTenant(async (tx) => {
      await tx.execute(sql`insert into clients (id, name) values (${CLIENT}, 'Acme SAS')`)
      await tx.execute(sql`insert into client_members (id, client_id, email, full_name) values (${MEMBRE}, ${CLIENT}, 'lea@acme.fr', 'Léa Martin')`)
    })
    // Dolibarr branché, flux « Devis » ouvert, mais l'envoi automatique coupé par la direction.
    await bases.owner.client.query(
      `insert into crm_connections (id, tenant_id, connector, base_url, outbound_key_sealed, outbound_key_set_at, enabled_flows, push_quotes)
       values (uuid(), ?, 'dolibarr', ?, ?, current_timestamp(3), json_array('quotes'), false)`,
      [DEFAULT_TENANT_ID, BASE, sealSecret('cle-secrete')],
    )
  })

  it('envoi forcé réussi : dans Dolibarr malgré l’envoi coupé, remis au client une fois, tracé', async () => {
    const proposal = await prevalide()
    assert.equal((await pushReadyProposals(dolibarr())).skipped, 'desactive', 'rien ne part de lui-même')
    assert.equal(appels.length, 0)

    const outcome = await pushProposalNow(proposal.id, { name: 'Marie Accueil' }, dolibarr())
    assert.deepEqual(outcome, { result: 'ok' })
    const sent = await lire(proposal.id)
    assert.equal(sent.status, 'sent')
    assert.equal(sent.dolibarrRef, 'PR2612-0001')
    assert.ok(appels.includes('POST /proposals'))
    assert.equal(await courriels(proposal.id), 1, 'le devis part au client comme d’habitude')

    const state = await quoteCrmState(proposal.number)
    assert.equal(state.sendable, true)
    assert.equal(state.lastAttempt?.ok, true)
    assert.match(state.lastAttempt?.message ?? '', /envoi forcé par Marie Accueil, réussi/)
  })

  it('envoi forcé échoué : l’erreur en clair, le devis reste prêt, la remise devient possible', async () => {
    const proposal = await prevalide()
    const outcome = await pushProposalNow(proposal.id, { name: 'Marie Accueil' }, dolibarr(true))
    assert.equal(outcome.result, 'echec')
    assert.match(outcome.result === 'echec' ? outcome.message : '', /tiers/i)
    const still = await lire(proposal.id)
    assert.equal(still.status, 'ready')
    assert.equal(await courriels(proposal.id), 0)

    const state = await quoteCrmState(proposal.number)
    assert.equal(state.lastAttempt?.ok, false)
    const failure = forcedPushFailure(state.lastAttempt?.message ?? '')
    assert.doesNotMatch(failure, /JSON|envoi forcé|Devis /, 'la phrase seule, sans le numéro ni le corps envoyé')
    assert.ok(canRemitWithoutCrm(still, { sendable: state.sendable, lastAttemptFailed: true }))
  })

  it('flux « Devis » coupé : rien ne part, même forcé', async () => {
    const proposal = await prevalide()
    await bases.owner.client.query(`update crm_connections set enabled_flows = json_array()`)
    const outcome = await pushProposalNow(proposal.id, { name: 'Marie Accueil' }, dolibarr())
    assert.equal(outcome.result, 'echec')
    assert.match(outcome.result === 'echec' ? outcome.message : '', /coupé/)
    assert.equal(appels.length, 0)
    assert.equal((await quoteCrmState(proposal.number)).sendable, false)
  })

  it('remis sans Dolibarr : visible, un courriel ; repris ensuite par Dolibarr sans second courriel', async () => {
    const proposal = await prevalide()
    assert.equal((await listPortalProposals(compte)).length, 0, 'en attente de Dolibarr : caché')

    assert.equal((await remitProposalWithoutCrm(proposal.id, ACCUEIL)).result, 'ok')
    const remis = await lire(proposal.id)
    assert.equal(remis.status, 'ready', 'garde sa place dans la file')
    assert.ok(remis.remittedAt, 'date posée par la base')
    assert.equal(remis.remittedByStaffId, ACCUEIL)
    assert.deepEqual((await listPortalProposals(compte)).map((row) => row.id), [proposal.id])
    await notifyProposalRemitted(proposal.id)
    assert.equal(await courriels(proposal.id), 1)
    assert.equal((await remitProposalWithoutCrm(proposal.id, ACCUEIL)).result, 'refuse', 'une seule fois')

    // Il ne revient plus en brouillon : le client l'a sous les yeux.
    assert.equal(
      await code(() => asTenant((tx) => tx.update(proposals).set({ status: 'draft' }).where(eq(proposals.id, proposal.id)))),
      DB_PROPOSAL_REFUSED,
    )

    assert.deepEqual(await pushProposalNow(proposal.id, { name: 'Marie Accueil' }, dolibarr()), { result: 'ok' })
    assert.equal((await lire(proposal.id)).status, 'sent')
    assert.equal(await courriels(proposal.id), 1, 'pas de second courriel au client')
  })

  it('remis, accepté par le client, puis entré dans Dolibarr déjà signé', async () => {
    const proposal = await prevalide()
    await remitProposalWithoutCrm(proposal.id, ACCUEIL)
    await notifyProposalRemitted(proposal.id)

    assert.equal((await acceptProposalAsClient({ accounts: compte, proposalId: proposal.id, name: 'Léa Martin' })).result, 'ok')
    const accepted = await lire(proposal.id)
    assert.equal(accepted.status, 'accepted')
    assert.equal(accepted.dolibarrId, null)
    assert.ok(accepted.outcomeAt)

    await bases.owner.client.query(`update crm_connections set push_quotes = true`)
    const report = await pushReadyProposals(dolibarr())
    assert.equal(report.sent, 1)
    const signed = await lire(proposal.id)
    assert.equal(signed.status, 'accepted')
    assert.equal(signed.dolibarrId, '501')
    assert.ok(signed.outcomePushedAt, 'clos signé dans Dolibarr au même passage')
    assert.ok(appels.includes('POST /proposals/501/close'))
    assert.equal(await courriels(proposal.id), 1)

    // Le passage suivant ne le renvoie pas.
    appels = []
    await pushReadyProposals(dolibarr())
    assert.ok(!appels.includes('POST /proposals'))
  })

  it('tient la règle en base (CA047)', async () => {
    const proposal = await prevalide()
    const remettre = () =>
      asTenant((tx) => tx.update(proposals).set({ remittedByStaffId: ACCUEIL }).where(eq(proposals.id, proposal.id)))
    // Pas prévalidé : refusé.
    const autre = await asTenant((tx) =>
      createProposalInTransaction(tx, { product: 'domiciliation', channel: 'client', clientId: CLIENT, requesterEmail: 'lea@acme.fr', answers: {}, lines: [] }),
    )
    await addProposalLine(autre.id, ligne)
    await asTenant((tx) => tx.update(proposals).set({ status: 'ready', validatedByStaffId: ACCUEIL }).where(eq(proposals.id, autre.id)))
    assert.equal(
      await code(() => asTenant((tx) => tx.update(proposals).set({ remittedByStaffId: ACCUEIL }).where(eq(proposals.id, autre.id)))),
      DB_PROPOSAL_REMITTANCE_REFUSED,
    )
    await remettre()
    // La date est celle de la base, et ne change plus.
    assert.equal(
      await code(() => asTenant((tx) => tx.update(proposals).set({ remittedAt: new Date('2020-01-01') }).where(eq(proposals.id, proposal.id)))),
      DB_PROPOSAL_REMITTANCE_REFUSED,
    )
  })
})
