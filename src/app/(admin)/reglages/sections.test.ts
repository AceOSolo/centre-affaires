import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isPermission } from '../../../lib/auth/permissions.ts'
import { productOf, products } from '../../../modules/ressources/produits.ts'
import { resourceTypes, type ResourceType } from '../../../modules/ressources/schema.ts'
import {
  permissionsOf,
  reglagesHref,
  reglagesLinks,
  reglagesOf,
  reglagesPermissions,
  reglagesSections,
  reglagesServices,
} from './sections.ts'

/** « Réglages » rangés par service vendu, puis par sujet (ADR 082, ADR 100). */
describe('réglages par service', () => {
  it('suit les rayons du menu, puis les sujets communs et « Le centre »', () => {
    assert.deepEqual(reglagesServices.map((service) => service.title), [
      ...products.map((product) => product.label),
      'Prix et offres',
      'Horaires et réservation',
      'Courriels et espace client',
      'Le centre',
    ])
  })

  it('range chaque réglage sous un service connu, une fois', () => {
    const keys = reglagesServices.map((service) => service.key)
    assert.deepEqual(reglagesLinks.filter((link) => !keys.includes(link.service)), [])
    const hrefs = reglagesLinks.map((link) => link.href)
    assert.equal(new Set(hrefs).size, hrefs.length)
    // La page reprend chaque réglage, dans l'ordre des services.
    assert.deepEqual(
      reglagesSections.flatMap((section) => section.links),
      reglagesServices.flatMap((service) => reglagesOf(service.key)),
    )
    assert.ok(reglagesSections.every((section) => section.links.length > 0))
  })

  it('met le modèle d’état des lieux de chaque type sous son produit', () => {
    const templates = reglagesLinks.filter((link) => link.href.startsWith('/etats-des-lieux/modeles/'))
    assert.deepEqual(
      templates.map((link) => link.href.split('/').at(-1)).sort(),
      [...resourceTypes].sort(),
    )
    for (const link of templates) {
      const type = link.href.split('/').at(-1) as ResourceType
      assert.equal(link.service, productOf(type).key, link.href)
    }
  })

  it('range ce qui sert à tous par sujet, et ce qui règle le centre à part', () => {
    const hrefs = (service: Parameters<typeof reglagesOf>[0]) => reglagesOf(service).map((link) => link.href)
    assert.deepEqual(hrefs('prix'), ['/tarifs', '/tarifs/unites', '/offres', '/services'])
    assert.deepEqual(hrefs('reservation'), ['/disponibilites', '/disponibilites#regles-reservation', '/ressources/agendas'])
    assert.deepEqual(hrefs('clients'), [
      '/reglages/alertes',
      '/configuration#identite-courriels',
      '/notifications/cloche-client',
      '/reglages/depenses',
    ])
    assert.deepEqual(hrefs('centre'), ['/configuration', '/equipe', '/reglages/crm', '/indicateurs'])
  })

  it('donne à chaque réglage un libellé et une phrase courts', () => {
    for (const link of reglagesLinks) {
      assert.ok(link.label.length <= 50, link.label)
      assert.ok(link.description.length <= 70, `${link.href} : ${link.description}`)
    }
  })

  it('ne cite que des droits de la matrice, chacun une fois', () => {
    assert.deepEqual(reglagesPermissions.filter((permission) => !isPermission(permission)), [])
    assert.equal(new Set(reglagesPermissions).size, reglagesPermissions.length)
    assert.deepEqual(permissionsOf(reglagesOf('bureaux')), ['etats-des-lieux.modeles', 'formulaires.gerer'])
    assert.deepEqual(permissionsOf([]), [])
  })

  it('donne à chaque produit l’adresse de ses réglages', () => {
    assert.equal(reglagesHref('salles'), '/reglages?produit=salles')
  })
})
