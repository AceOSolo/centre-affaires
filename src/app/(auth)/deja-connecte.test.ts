import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { destinationSiConnecte, espaceOuvert, lienPourQui, suiteDeLaPorte } from './deja-connecte.ts'

const client = { equipe: false, client: true }
const equipe = { equipe: true, client: false }
const lesDeux = { equipe: true, client: true }
const rien = { equipe: false, client: false }

describe('pages de connexion, déjà connecté (ADR 077)', () => {
  it('renvoie un client vers son espace, l’équipe vers « Aujourd’hui »', () => {
    assert.equal(destinationSiConnecte('client', client), '/compte')
    assert.equal(destinationSiConnecte('equipe', equipe), '/aujourdhui')
  })

  it('n’ouvre pas l’espace client depuis la page de l’équipe (ADR 083)', () => {
    assert.equal(destinationSiConnecte('equipe', client), '/auth/acces-refuse')
  })

  it('mène au back-office l’équipe sans espace client venue par la page des clients (ADR 086)', () => {
    assert.equal(destinationSiConnecte('client', equipe), '/aujourdhui')
    assert.equal(destinationSiConnecte('client', equipe, '/clients/1'), '/clients/1')
    assert.equal(destinationSiConnecte('client', equipe, '/compte/courrier'), '/aujourdhui')
  })

  it('choisit l’espace de la page pour qui est à la fois client et membre de l’équipe', () => {
    assert.equal(destinationSiConnecte('client', lesDeux), '/compte')
    assert.equal(destinationSiConnecte('equipe', lesDeux), '/aujourdhui')
  })

  it('suit le chemin demandé s’il est sûr et hors des pages de connexion', () => {
    assert.equal(destinationSiConnecte('client', client, '/compte/courrier?non-lus=1'), '/compte/courrier?non-lus=1')
    assert.equal(destinationSiConnecte('client', client, 'https://autre.exemple/compte'), '/compte')
    assert.equal(destinationSiConnecte('client', client, '//autre.exemple'), '/compte')
    assert.equal(destinationSiConnecte('client', client, '/auth/connexion'), '/compte')
    assert.equal(destinationSiConnecte('equipe', equipe, '/auth'), '/aujourdhui')
  })

  it('ne suit pas un chemin demandé hors de l’espace de la page', () => {
    assert.equal(destinationSiConnecte('client', lesDeux, '/aujourdhui'), '/compte')
    assert.equal(destinationSiConnecte('equipe', lesDeux, '/compte/courrier'), '/aujourdhui')
    assert.equal(destinationSiConnecte('equipe', lesDeux, '/clients/1'), '/clients/1')
  })

  it('dit « Accès refusé » à un compte qui n’ouvre rien, quel que soit le chemin demandé', () => {
    assert.equal(destinationSiConnecte('client', rien), '/auth/acces-refuse')
    assert.equal(destinationSiConnecte('equipe', rien, '/aujourdhui'), '/auth/acces-refuse')
  })
})

describe('espace ouvert par chaque page de connexion (ADR 083, 086)', () => {
  it('ouvre l’espace de la page, et le back-office à l’équipe sans espace client', () => {
    assert.equal(espaceOuvert('client', client), 'client')
    assert.equal(espaceOuvert('client', equipe), 'equipe')
    assert.equal(espaceOuvert('client', lesDeux), 'client')
    assert.equal(espaceOuvert('client', rien), null)
    assert.equal(espaceOuvert('equipe', equipe), 'equipe')
    assert.equal(espaceOuvert('equipe', lesDeux), 'equipe')
    assert.equal(espaceOuvert('equipe', client), null)
    assert.equal(espaceOuvert('equipe', rien), null)
  })

  it('après connexion, mène dans l’espace de la page seulement', () => {
    assert.equal(suiteDeLaPorte('client'), '/compte')
    assert.equal(suiteDeLaPorte('equipe'), '/aujourdhui')
    assert.equal(suiteDeLaPorte('client', '/compte/pieces'), '/compte/pieces')
    assert.equal(suiteDeLaPorte('client', '/compte?onglet=1'), '/compte?onglet=1')
    assert.equal(suiteDeLaPorte('client', '/comptes/12'), '/compte')
    assert.equal(suiteDeLaPorte('client', '/reglages'), '/compte')
    assert.equal(suiteDeLaPorte('equipe', '/comptes/12'), '/comptes/12')
    assert.equal(suiteDeLaPorte('equipe', '/compte'), '/aujourdhui')
    assert.equal(suiteDeLaPorte('equipe', '/auth/suite'), '/aujourdhui')
  })
})

describe('lien de mot de passe ouvert en étant connecté', () => {
  it('distingue son propre compte d’un autre, ou d’un lien inconnu', () => {
    assert.equal(lienPourQui(null, 'u1'), 'anonyme')
    assert.equal(lienPourQui({ id: 'u1' }, 'u1'), 'meme-compte')
    assert.equal(lienPourQui({ id: 'u1' }, 'u2'), 'autre-compte')
    assert.equal(lienPourQui({ id: 'u1' }, null), 'autre-compte')
  })
})

/** Le code sans ses commentaires : une garde citée en commentaire ne garde rien. */
const code = (file: string) =>
  readFileSync(join(import.meta.dirname, 'auth', file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('pages qui renvoient, pages qui restent ouvertes', () => {
  it('renvoie depuis la connexion des clients, de l’équipe et le mot de passe oublié', () => {
    for (const page of ['connexion/page.tsx', 'equipe/page.tsx', 'mot-de-passe-oublie/page.tsx']) {
      assert.match(code(page), /\bredirigerSiConnecte\(/, page)
    }
  })

  it('laisse ouverts « Accès refusé », le choix du mot de passe et l’aiguillage', () => {
    for (const page of ['acces-refuse/page.tsx', 'nouveau-mot-de-passe/page.tsx', 'suite/page.tsx']) {
      assert.doesNotMatch(code(page), /\bredirigerSiConnecte\(/, page)
    }
  })
})
