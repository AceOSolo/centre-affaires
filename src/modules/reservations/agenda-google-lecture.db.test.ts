import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test'

import { ouvrirBasesDeTest, raisonDeSaut, viderTables, type TestDatabases } from '../../db/test-support.ts'
import { DEFAULT_TENANT_ID } from '../../db/tenants.ts'
import { sealSecret } from '../../lib/chiffrement.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { googleEventId } from './agenda-google.ts'
import { disconnectGoogleCalendar, listGoogleCalendarConflicts, readGoogleCalendars } from './agenda-google-queries.ts'

/**
 * Lecture des agendas Google (ADR 094), Google simulé : un créneau pris dans
 * Google devient « Occupé (Google) » dans `bookings`, sous le garde
 * anti-chevauchement ; une réservation du site n'est jamais touchée, le
 * conflit est noté ; un événement disparu de Google libère le créneau.
 */
describe('lecture des agendas Google, en base', { skip: raisonDeSaut }, () => {
  const CLE = Buffer.alloc(32, 7).toString('base64')
  const ENV = ['SECRETS_ENCRYPTION_KEY', 'APP_URL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'] as const
  const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]))
  const AGENDA = 'mont-blanc@group.calendar.google.com'
  let bases: TestDatabases
  let admin: string
  let salle: string
  let reservation: string
  let demain: string
  /** Les événements que l'agenda simulé rend. */
  let evenements: object[]
  let lecturesEnEchec = false

  const brut = async <T>(requete: string, params: unknown[] = []) =>
    ((await bases.owner.client.query(requete, params)) as unknown as [T[]])[0]
  const creneauxGoogle = () =>
    brut<{ title: string; starts_at: Date; ends_at: Date }>(
      `select title, starts_at, ends_at from bookings where from_google and status <> 'cancelled' order by starts_at`,
    )
  const heure = (h: number) => `${demain}T${String(h).padStart(2, '0')}:00:00Z`
  const evenement = (id: string, debut: number, fin: number, extra: object = {}) => ({
    id,
    start: { dateTime: heure(debut) },
    end: { dateTime: heure(fin) },
    ...extra,
  })

  const google = () =>
    mock.method(globalThis, 'fetch', async (input: string | URL) => {
      const url = new URL(String(input))
      if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'acces' })
      if (url.pathname.endsWith('/events')) {
        if (lecturesEnEchec) return Response.json({ error: { errors: [{ reason: 'backendError' }] } }, { status: 500 })
        // Seuls les champs utiles sont demandés : ni titre, ni participants.
        assert.match(url.searchParams.get('fields') ?? '', /^items\(id,status,transparency,location,start,end\)/)
        return Response.json({ items: evenements })
      }
      return Response.json({ error: { errors: [{ reason: 'inattendu' }] } }, { status: 500 })
    })

  before(async () => {
    bases = await ouvrirBasesDeTest()
    ;(globalThis as { database?: unknown }).database = bases.app
    admin = uuidv7()
    salle = uuidv7()
    reservation = uuidv7()
    demain = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    await bases.owner.client.query(
      `insert into staff_members (id, tenant_id, email, full_name, role) values (?, ?, 'admin@exemple.fr', 'Admin', 'admin')`,
      [admin, DEFAULT_TENANT_ID],
    )
    await bases.owner.client.query(
      `insert into resources (id, resource_type, code, name) values (?, 'salle', 'SAL-1', 'Salle Mont Blanc')`,
      [salle],
    )
  })

  beforeEach(async () => {
    process.env.SECRETS_ENCRYPTION_KEY = CLE
    process.env.APP_URL = 'https://centre.exemple.fr'
    process.env.GOOGLE_CLIENT_ID = '123-serveur.apps.googleusercontent.com'
    process.env.GOOGLE_CLIENT_SECRET = 'GOCSPX-serveur'
    evenements = []
    lecturesEnEchec = false
    await viderTables(
      bases.owner,
      'google_calendar_conflicts',
      'resource_google_calendars',
      'google_calendar_connections',
      'bookings',
    )
    const connexion = uuidv7()
    await bases.owner.client.query(
      `insert into google_calendar_connections (id, google_email, refresh_token_sealed, connected_by) values (?, 'centre@gmail.com', ?, ?)`,
      [connexion, sealSecret('renouvellement', Buffer.from(CLE, 'base64')), admin],
    )
    await bases.owner.client.query(
      `insert into resource_google_calendars (id, resource_id, connection_id, calendar_id) values (?, ?, ?, ?)`,
      [uuidv7(), salle, connexion, AGENDA],
    )
    await bases.owner.client.query(
      `insert into bookings (id, resource_id, channel, status, title, starts_at, ends_at)
       values (?, ?, 'staff', 'confirmed', 'Réunion de cadrage', ?, ?)`,
      [reservation, salle, `${demain} 10:00:00`, `${demain} 11:00:00`],
    )
  })

  afterEach(() => {
    mock.restoreAll()
    for (const name of ENV) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })

  after(async () => {
    await viderTables(
      bases.owner,
      'google_calendar_conflicts',
      'resource_google_calendars',
      'google_calendar_connections',
      'bookings',
      'resources',
      'staff_members',
    )
    delete (globalThis as { database?: unknown }).database
    await bases?.fermer()
  })

  it('rend indisponible un créneau pris dans Google, sans rien recopier de l’événement', async () => {
    google()
    evenements = [evenement('rdvdirectdansgoogle', 14, 16)]
    await readGoogleCalendars({ force: true })
    const creneaux = await creneauxGoogle()
    assert.equal(creneaux.length, 1)
    assert.equal(creneaux[0].title, 'Occupé (Google)')
    assert.deepEqual(creneaux[0].starts_at, new Date(heure(14)))

    // Le créneau est désormais refusé à une réservation du site, par la base.
    await assert.rejects(
      bases.owner.client.query(
        `insert into bookings (id, resource_id, channel, status, title, starts_at, ends_at) values (?, ?, 'staff', 'confirmed', 'Tentative', ?, ?)`,
        [uuidv7(), salle, `${demain} 15:00:00`, `${demain} 15:30:00`],
      ),
      /CA000/,
    )
  })

  it('ne touche jamais la réservation du site : le conflit est noté et montré', async () => {
    google()
    evenements = [evenement('chevauchement', 9, 12)]
    await readGoogleCalendars({ force: true })

    const [resa] = await brut<{ status: string; starts_at: Date }>('select status, starts_at from bookings where id = ?', [reservation])
    assert.equal(resa.status, 'confirmed')
    // Autour de la réservation, le créneau Google est bloqué.
    assert.deepEqual(
      (await creneauxGoogle()).map((c) => [c.starts_at.toISOString(), c.ends_at.toISOString()]),
      [
        [new Date(heure(9)).toISOString(), new Date(heure(10)).toISOString()],
        [new Date(heure(11)).toISOString(), new Date(heure(12)).toISOString()],
      ],
    )
    const conflits = await listGoogleCalendarConflicts()
    assert.equal(conflits.length, 1)
    assert.equal(conflits[0].booking.id, reservation)
    assert.equal(conflits[0].resource.name, 'Salle Mont Blanc')
  })

  it('ignore les événements « Disponible » et ceux que le site a écrits', async () => {
    google()
    evenements = [
      evenement('libre', 14, 15, { transparency: 'transparent' }),
      evenement(googleEventId(reservation), 10, 11),
    ]
    await readGoogleCalendars({ force: true })
    assert.deepEqual(await creneauxGoogle(), [])
    assert.deepEqual(await listGoogleCalendarConflicts(), [])
  })

  it('libère le créneau quand l’événement disparaît de Google', async () => {
    google()
    evenements = [evenement('ephemere', 14, 16)]
    await readGoogleCalendars({ force: true })
    evenements = []
    await readGoogleCalendars({ force: true })
    assert.deepEqual(await creneauxGoogle(), [])
  })

  it('un agenda illisible garde les créneaux de la lecture précédente, et l’échec se voit', async () => {
    google()
    evenements = [evenement('stable', 14, 16)]
    await readGoogleCalendars({ force: true })
    lecturesEnEchec = true
    await readGoogleCalendars({ force: true })
    assert.equal((await creneauxGoogle()).length, 1)
    const [connexion] = await brut<{ last_read_error: string | null }>('select last_read_error from google_calendar_connections')
    assert.match(connexion.last_read_error ?? '', /Mont Blanc/)
  })

  it('sans lecture récente seulement : deux ouvertures rapprochées n’appellent Google qu’une fois', async () => {
    const appel = google()
    await readGoogleCalendars()
    const apres = appel.mock.callCount()
    await readGoogleCalendars()
    assert.equal(appel.mock.callCount(), apres)
  })

  it('la déconnexion libère les créneaux venus de Google', async () => {
    google()
    evenements = [evenement('avant-deconnexion', 14, 16)]
    await readGoogleCalendars({ force: true })
    await disconnectGoogleCalendar()
    assert.deepEqual(await creneauxGoogle(), [])
  })
})
