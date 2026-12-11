import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

import { sql } from 'drizzle-orm'

import { withTenant, type Transaction } from '../../db/index.ts'
import { ouvrirBasesDeTest, raisonDeSaut, viderTables, type TestDatabases } from '../../db/test-support.ts'
import { DEFAULT_TENANT_ID } from '../../db/tenants.ts'
import type { Message, SendResult } from '../../lib/courriel.ts'
import { demandeNonAnnoncee, destinatairesAlerte, loadAlertSettings, saveAlertSettings } from './alertes.ts'
import { notifyBookingRequestSubmitted } from './declencheurs-reservations.ts'

/**
 * Qui reçoit le courriel « demande à valider » (ADR 090), contre une vraie
 * base : réglage par défaut, réglage par type, membre retiré, et l'envoi
 * d'une demande de camion avec son lien direct.
 */
describe('alertes des demandes à l’équipe', { skip: raisonDeSaut }, () => {
  let bases: TestDatabases
  const T = DEFAULT_TENANT_ID
  const DIRECTION = '01a00000-0000-7000-8000-000000090a01'
  const PAT = '01a00000-0000-7000-8000-000000090a02'
  const SAM = '01a00000-0000-7000-8000-000000090a03'
  const ACCUEIL = '01a00000-0000-7000-8000-000000090a04'
  const CAMION = '01a00000-0000-7000-8000-000000090b01'
  const RESA = '01a00000-0000-7000-8000-000000090b02'

  let envoyes: Message[] = []
  const send = async (message: Message): Promise<SendResult> => {
    envoyes.push(message)
    return { status: 'sent', recipients: message.to, failed: [], error: null }
  }
  const asTenant = <R>(run: (tx: Transaction) => Promise<R>) => withTenant(T, run, bases.app.db)
  const db = () => ({ database: bases.app.db })
  const emails = async (type: Parameters<typeof destinatairesAlerte>[1]) =>
    (await destinatairesAlerte(T, type, db())).map((member) => member.email)

  before(async () => {
    for (const nom of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM']) delete process.env[nom]
    process.env.APP_URL ||= 'http://localhost:3000'
    bases = await ouvrirBasesDeTest()
    ;(globalThis as { database?: unknown }).database = bases.app
  })

  beforeEach(async () => {
    envoyes = []
    await viderTables(bases.owner, 'notification_deliveries', 'request_alert_recipients', 'bookings', 'resources', 'staff_members')
    await bases.owner.client.query("update tenants set email = 'contact@centre.exemple' where id = ?", [T])
    await asTenant(async (tx) => {
      await tx.execute(sql`insert into staff_members (id, email, full_name, role) values
        (${DIRECTION}, 'direction@centre.exemple', 'Alexis', 'super_admin'),
        (${PAT}, 'pat@centre.exemple', 'Pat', 'admin'),
        (${SAM}, 'sam@centre.exemple', 'Sam', 'admin'),
        (${ACCUEIL}, 'accueil@centre.exemple', null, 'staff')`)
      await tx.execute(sql`insert into resources (id, resource_type, code, name) values (${CAMION}, 'vehicule', 'CAM-90', 'Camion 12 m³')`)
    })
  })

  after(async () => {
    await viderTables(bases.owner, 'notification_deliveries', 'request_alert_recipients', 'bookings', 'resources', 'staff_members')
    delete (globalThis as { database?: unknown }).database
    await bases.fermer()
  })

  it('sans réglage, tous les exploitants reçoivent toutes les demandes', async () => {
    assert.deepEqual(await emails('salles'), ['pat@centre.exemple', 'sam@centre.exemple'])
    assert.deepEqual(await emails('autres'), ['pat@centre.exemple', 'sam@centre.exemple'])
    const settings = await loadAlertSettings(T, db())
    assert.ok(settings.types.every((type) => !type.configured))
  })

  it('réglé par type : les seuls membres cochés ; un membre retiré ne reçoit plus rien', async () => {
    const tous = [DIRECTION, PAT, SAM, ACCUEIL]
    const result = await saveAlertSettings(
      T,
      { salles: [ACCUEIL], bureaux: tous, domiciliation: [DIRECTION, SAM], vehicules: [SAM], materiel: tous, autres: [DIRECTION] },
      db(),
    )
    assert.deepEqual(result, { ok: true })
    assert.deepEqual(await emails('salles'), ['accueil@centre.exemple'])
    assert.deepEqual(await emails('domiciliation'), ['direction@centre.exemple', 'sam@centre.exemple'])

    await asTenant((tx) => tx.execute(sql`update staff_members set deleted_at = CURRENT_TIMESTAMP(3) where id = ${SAM}`))
    assert.deepEqual(await emails('domiciliation'), ['direction@centre.exemple'])
    // Camion : Sam seul, retiré — le défaut reprend : les exploitants (ADR 107).
    assert.deepEqual(await emails('vehicules'), ['pat@centre.exemple'])
  })

  it('refuse un type sans personne, sans rien écrire', async () => {
    const result = await saveAlertSettings(T, { salles: [PAT], bureaux: [PAT] }, db())
    assert.deepEqual(result, { ok: false, empty: ['domiciliation', 'vehicules', 'materiel', 'autres'] })
    const [rows] = (await bases.owner.client.query('select count(*) as n from request_alert_recipients')) as unknown as [{ n: number }[]]
    assert.equal(Number(rows[0].n), 0)
  })

  it('la demande de camion part aux membres réglés pour le camion, avec le lien vers elle', async () => {
    await asTenant((tx) =>
      tx.execute(sql`insert into bookings (id, resource_id, channel, status, title, requester_name, requester_email,
                                           requester_phone, starts_at, ends_at)
        values (${RESA}, ${CAMION}, 'public', 'pending', 'Déménagement', 'Camille Rousseau', 'camille@rousseau.exemple',
                '0600000000', CURRENT_TIMESTAMP(3) + interval 3 day, CURRENT_TIMESTAMP(3) + interval 3 day + interval 4 hour)`),
    )
    const options = { database: bases.app.db, send }

    // Sans réglage : les exploitants.
    assert.equal((await notifyBookingRequestSubmitted(RESA, options))?.status, 'sent')
    assert.deepEqual(envoyes[0].to, ['pat@centre.exemple', 'sam@centre.exemple'])
    assert.match(envoyes[0].text, new RegExp(`/demandes\\?produit=vehicules#demande-${RESA}`))

    // Réglé sur l'accueil seul.
    const tous = [DIRECTION, PAT, SAM, ACCUEIL]
    await saveAlertSettings(T, { salles: tous, bureaux: tous, domiciliation: tous, vehicules: [ACCUEIL], materiel: tous, autres: tous }, db())
    await notifyBookingRequestSubmitted(RESA, options)
    assert.deepEqual(envoyes[1].to, ['accueil@centre.exemple'])

    // L'accueil, seul coché, est retiré : le défaut reprend, les exploitants (ADR 107).
    await asTenant((tx) => tx.execute(sql`update staff_members set deleted_at = CURRENT_TIMESTAMP(3) where id = ${ACCUEIL}`))
    await notifyBookingRequestSubmitted(RESA, options)
    assert.deepEqual(envoyes[2].to, ['pat@centre.exemple', 'sam@centre.exemple'])
  })

  /**
   * Les cas de la recette du 11/12 (ADR 107) : qui reçoit, et si personne ne
   * reçoit, le bandeau le dit — jusqu'à ce qu'une alerte reparte.
   */
  it('sans exploitant, la direction ; personne du tout : bandeau, levé par la prochaine alerte partie', async () => {
    await asTenant((tx) =>
      tx.execute(sql`insert into bookings (id, resource_id, channel, status, title, requester_name, requester_email,
                                           requester_phone, starts_at, ends_at)
        values (${RESA}, ${CAMION}, 'public', 'pending', 'Déménagement', 'Camille Rousseau', 'camille@rousseau.exemple',
                '0600000000', CURRENT_TIMESTAMP(3) + interval 3 day, CURRENT_TIMESTAMP(3) + interval 3 day + interval 4 hour)`),
    )
    const options = { database: bases.app.db, send }
    assert.equal(await demandeNonAnnoncee(T, db()), null, 'aucune alerte encore : pas de bandeau')

    // Aucun exploitant : la direction, avant l'adresse du centre.
    await asTenant((tx) => tx.execute(sql`update staff_members set deleted_at = CURRENT_TIMESTAMP(3) where id in (${PAT}, ${SAM})`))
    assert.deepEqual(await emails('vehicules'), ['direction@centre.exemple'])
    const settings = await loadAlertSettings(T, db())
    assert.ok(settings.types.every((type) => type.source === 'direction'))

    // SMTP non configuré : rien ne part, le bandeau le dit.
    const outcome = await notifyBookingRequestSubmitted(RESA, { database: bases.app.db })
    assert.equal(outcome?.status, 'not_configured')
    assert.equal((await demandeNonAnnoncee(T, db()))?.status, 'not_configured')

    // Personne dans l'équipe ni adresse du centre : non envoyé, bandeau.
    await asTenant((tx) => tx.execute(sql`update staff_members set deleted_at = CURRENT_TIMESTAMP(3) where id = ${DIRECTION}`))
    await bases.owner.client.query('update tenants set email = null where id = ?', [T])
    assert.equal((await notifyBookingRequestSubmitted(RESA, options))?.status, 'skipped')
    const bandeau = await demandeNonAnnoncee(T, db())
    assert.equal(bandeau?.status, 'skipped')
    assert.equal(bandeau?.event, 'booking_request_submitted')

    // Une alerte repart : le bandeau disparaît.
    await bases.owner.client.query("update tenants set email = 'contact@centre.exemple' where id = ?", [T])
    assert.equal((await notifyBookingRequestSubmitted(RESA, options))?.status, 'sent')
    assert.deepEqual(envoyes.at(-1)?.to, ['contact@centre.exemple'])
    assert.equal(await demandeNonAnnoncee(T, db()), null)
  })
})
