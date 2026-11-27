import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

import { sql } from 'drizzle-orm'

import { withTenant, type Transaction } from '../../db/index.ts'
import { ouvrirBasesDeTest, raisonDeSaut, viderTables, type TestDatabases } from '../../db/test-support.ts'
import { DEFAULT_TENANT_ID } from '../../db/tenants.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { inClientSpace, type ClientAccount } from '../clients/comptes.ts'
import {
  completeForwardRequest,
  listRequestsForAccounts,
  requestForward,
  updateForwardShipping,
  type RequestOutcome,
} from './demandes-queries.ts'
import type { ForwardAddress } from './demandes-regles.ts'
import {
  findForwardProof,
  findForwardProofForAccounts,
  loadForwardModes,
  loadForwardModesForClient,
  saveForwardModes,
  type StoredProof,
} from './reexpedition.ts'

/**
 * Réexpédition (ADR 092), sous l'identité applicative : le mode d'envoi choisi
 * par le client est figé avec l'adresse, la preuve d'envoi ne s'écrit que par
 * l'accueil sur une réexpédition faite et ne se lit que par l'entreprise du
 * pli, les modes proposés se règlent par centre.
 */
describe('réexpédition : mode d’envoi et preuve', { skip: raisonDeSaut }, () => {
  let bases: TestDatabases

  const DURAND = '01a00000-0000-7000-8000-0000000f0c01'
  const PETIT = '01a00000-0000-7000-8000-0000000f0c02'
  const JEANNE = '01a00000-0000-7000-8000-0000000f0d01'
  const PAUL = '01a00000-0000-7000-8000-0000000f0d02'
  const CAMILLE = '01a00000-0000-7000-8000-0000000f0e01'

  const durand: ClientAccount[] = [{ memberId: JEANNE, clientId: DURAND, clientName: 'Atelier Durand' }]
  const petit: ClientAccount[] = [{ memberId: PAUL, clientId: PETIT, clientName: 'Boulangerie Petit' }]

  const ADRESSE: ForwardAddress = {
    recipient: 'Jeanne Durand',
    line1: '12 rue des Lilas',
    line2: null,
    postalCode: '38000',
    city: 'Grenoble',
    country: 'FR',
  }

  const preuve = (nom: string): StoredProof => ({
    storageKey: `reexpeditions/test/${nom}.pdf`,
    contentType: 'application/pdf',
    byteSize: 1200,
    keyVersion: 1,
  })

  const asTenant = <T>(run: (tx: Transaction) => Promise<T>) => withTenant(DEFAULT_TENANT_ID, run, bases.app.db)

  const lire = async (tx: Transaction, requete: ReturnType<typeof sql>) =>
    ((await tx.execute(requete)) as unknown as [Record<string, unknown>[]])[0]

  const demande = async (id: string) => (await asTenant((tx) => lire(tx, sql`select * from mail_requests where id = ${id}`)))[0]

  const ok = (outcome: RequestOutcome): string => {
    assert.ok(outcome.ok, outcome.ok ? '' : outcome.error)
    return outcome.requestId
  }

  const pli = async (clientId = DURAND): Promise<string> => {
    const id = uuidv7()
    await asTenant((tx) =>
      tx.execute(sql`
        insert into mail_items (id, client_id, kind, sender, received_at, status)
        values (${id}, ${clientId}, 'lettre', 'URSSAF', '2026-11-20 08:00:00', 'received')`),
    )
    return id
  }

  const historique = () =>
    listRequestsForAccounts(durand, { statuses: ['requested', 'in_progress', 'done', 'refused', 'cancelled'] }, { number: 1, size: 10 })

  /** Message de la base, ou échec du test si elle a laissé passer. */
  const refuse = async (run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (error) {
      const cause = (error as { cause?: { message?: string } }).cause
      return `${(error as Error).message} ${cause?.message ?? ''}`
    }
    assert.fail('la base aurait dû refuser')
  }

  before(async () => {
    bases = await ouvrirBasesDeTest()
    ;(globalThis as { database?: unknown }).database = bases.app
  })

  beforeEach(async () => {
    await viderTables(
      bases.owner,
      'mail_forward_mode_settings',
      'mail_requests',
      'mail_items',
      'client_members',
      'clients',
      'staff_members',
    )
    await asTenant(async (tx) => {
      await tx.execute(sql`
        insert into clients (id, name, status) values
          (${DURAND}, 'Atelier Durand', 'active'), (${PETIT}, 'Boulangerie Petit', 'active')`)
      await tx.execute(sql`
        insert into client_members (id, client_id, email, full_name, auth_user_id) values
          (${JEANNE}, ${DURAND}, 'jeanne@durand.fr', 'Jeanne Durand', 'u-jeanne-r'),
          (${PAUL}, ${PETIT}, 'paul@petit.fr', 'Paul Petit', 'u-paul-r')`)
      await tx.execute(sql`insert into staff_members (id, email, full_name) values (${CAMILLE}, 'camille@centre.fr', 'Camille')`)
    })
  })

  after(async () => {
    delete (globalThis as { database?: unknown }).database
    await bases?.fermer()
  })

  it('garde le mode choisi par le client, figé avec l’adresse', async () => {
    const id = ok(await requestForward(await pli(), durand, ADRESSE, null, 'registered_ar'))
    assert.equal((await demande(id)).forward_mode, 'registered_ar')
    const [ligne] = (await historique()).rows
    assert.equal(ligne.forwardMode, 'registered_ar')

    assert.match(
      await refuse(() => asTenant((tx) => tx.execute(sql`update mail_requests set forward_mode = 'simple' where id = ${id}`))),
      /figée/,
    )
  })

  it('n’accepte la preuve que sur une réexpédition faite, par l’accueil', async () => {
    const id = ok(await requestForward(await pli(), durand, ADRESSE, null, 'simple'))
    // Pas encore faite : la garde de la base refuse la preuve.
    assert.match(
      await refuse(() =>
        asTenant((tx) =>
          tx.execute(sql`
            update mail_requests set forward_proof_storage_key = 'reexpeditions/test/tot.pdf',
              forward_proof_content_type = 'application/pdf', forward_proof_byte_size = 10, forward_proof_key_version = 1
             where id = ${id}`),
        ),
      ),
      /CA008: Cette demande est « requested »/,
    )

    await completeForwardRequest(id, CAMILLE, { trackingNumber: '1A2B', postageCents: 520, proof: preuve('une') })
    const row = await demande(id)
    assert.equal(row.forward_proof_storage_key, 'reexpeditions/test/une.pdf')
    assert.equal(row.forward_proof_key_version, 1)
    assert.equal((await historique()).rows[0].hasForwardProof, true)

    // L'accueil la remplace ; une mise à jour sans fichier la garde.
    await updateForwardShipping(id, { trackingNumber: '1A2B', postageCents: 520, proof: preuve('deux') })
    await updateForwardShipping(id, { trackingNumber: '1A2C', postageCents: 520 })
    assert.equal((await findForwardProof(id))?.storageKey, 'reexpeditions/test/deux.pdf')

    // Depuis l'espace client, la preuve ne s'écrit pas.
    assert.match(
      await refuse(() =>
        inClientSpace(
          durand,
          (tx) => tx.execute(sql`update mail_requests set forward_proof_byte_size = 99 where id = ${id}`),
          bases.app.db,
        ),
      ),
      /CA008/,
    )
  })

  it('ne montre la preuve qu’à l’entreprise du pli', async () => {
    const id = ok(await requestForward(await pli(), durand, ADRESSE, null, 'simple'))
    await completeForwardRequest(id, CAMILLE, { trackingNumber: null, postageCents: null, proof: preuve('trois') })
    assert.equal((await findForwardProofForAccounts(id, durand))?.storageKey, 'reexpeditions/test/trois.pdf')
    assert.equal(await findForwardProofForAccounts(id, petit), undefined)
  })

  it('règle les modes proposés par centre, le réglage par défaut d’abord', async () => {
    const parDefaut = await loadForwardModes()
    assert.deepEqual(
      parDefaut.filter((mode) => mode.enabled).map((mode) => mode.mode),
      ['simple', 'registered_ar'],
    )
    await saveForwardModes([
      { mode: 'simple', enabled: true, indicativePriceCents: 152 },
      { mode: 'registered', enabled: true, indicativePriceCents: 520 },
      { mode: 'registered_ar', enabled: false, indicativePriceCents: 650 },
    ])
    // Rejoué : mis à jour, pas dupliqué.
    await saveForwardModes([{ mode: 'simple', enabled: true, indicativePriceCents: 160 }])
    const vu = await loadForwardModesForClient(durand)
    assert.deepEqual(
      vu.map((mode) => [mode.mode, mode.enabled, mode.indicativePriceCents]),
      [
        ['simple', true, 160],
        ['registered', true, 520],
        ['registered_ar', false, 650],
      ],
    )
  })
})
