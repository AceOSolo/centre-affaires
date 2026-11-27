import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { guardedRequest, type CrmRequest } from './adresse.ts'
import { DolibarrApiError, dolibarrClient, dolibarrHeaders, resolveProductId } from './dolibarr-api.ts'

/**
 * Le client de l'API REST de Dolibarr (ADR 073) : ce qu'il demande, ce qu'il
 * comprend des réponses, et ce qu'il refuse d'envoyer.
 */

type Seen = { url: string; method: string; headers: Record<string, string>; json?: unknown }

function scripted(replies: Record<string, { status: number; body?: unknown }>) {
  const seen: Seen[] = []
  const request: CrmRequest = async ({ url, method, headers, json }) => {
    seen.push({ url, method, headers, json })
    const key = Object.keys(replies).find((pattern) => `${method} ${url}`.includes(pattern))
    const reply = (key && replies[key]) || { status: 500, body: 'rien de prévu' }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null)
    return { status: reply.status, text: async () => text }
  }
  return { seen, client: dolibarrClient({ baseUrl: 'https://crm.exemple.fr', key: 'cle-secrete', request }) }
}

describe('client Dolibarr', () => {
  it('envoie la clé dans DOLAPIKEY et passe par /api/index.php', async () => {
    const { seen, client } = scripted({ '/products/ref/': { status: 200, body: { id: '14221', ref: 'tarif.salle.heure' } } })
    assert.equal(await client.findProductId('tarif.salle.heure'), '14221')
    assert.equal(seen[0]!.url, 'https://crm.exemple.fr/api/index.php/products/ref/tarif.salle.heure')
    assert.equal(seen[0]!.headers.DOLAPIKEY, 'cle-secrete')
  })

  it('désigne l’entité du Dolibarr multi-sociétés par DOLAPIENTITY, 3 sans réglage', () => {
    assert.equal(dolibarrHeaders('cle', '2').DOLAPIENTITY, '2')
    assert.equal(dolibarrHeaders('cle', '').DOLAPIENTITY, '3')
    assert.throws(() => dolibarrHeaders('cle', 'deux'), DolibarrApiError)
  })

  it('un 404 sur une recherche veut dire « rien trouvé », pas une panne', async () => {
    const { client } = scripted({
      '/products/ref/': { status: 404, body: { error: { code: 404, message: 'Not Found: Product not found' } } },
      '/thirdparties': { status: 404, body: { error: { code: 404, message: 'Not Found: No thirdparties found' } } },
      '/proposals': { status: 404, body: { error: { code: 404 } } },
    })
    assert.equal(await client.findProductId('tarif.salle.inconnu'), undefined)
    assert.equal(await client.findThirdparty({ siret: '12345678900012' }), undefined)
    assert.equal(await client.findProposalByClientRef('DV-2026-0001'), undefined)
  })

  it('cherche le tiers par SIRET, puis SIREN, puis adresse, et s’arrête au premier trouvé', async () => {
    const { seen, client } = scripted({
      't.siret': { status: 404 },
      't.siren': { status: 200, body: [{ id: '1173', name: 'Martin SAS' }] },
    })
    assert.equal(await client.findThirdparty({ siret: '12345678900012', siren: '123456789', email: 'a@b.fr' }), '1173')
    assert.equal(seen.length, 2)
    assert.match(decodeURIComponent(seen[0]!.url), /sqlfilters=\(t\.siret:=:'12345678900012'\)/)
    assert.match(decodeURIComponent(seen[1]!.url), /sqlfilters=\(t\.siren:=:'123456789'\)/)
  })

  it('ne met jamais dans un filtre une valeur qui pourrait en sortir', async () => {
    const { seen, client } = scripted({})
    assert.equal(await client.findThirdparty({ email: "x') or (1=1" }), undefined)
    assert.equal(await client.findContact('5', "a'b@c.fr"), undefined)
    assert.equal(await client.findProposalByClientRef("DV'--"), undefined)
    assert.equal(seen.length, 0)
  })

  it('cherche le contact parmi ceux du tiers', async () => {
    const { seen, client } = scripted({ '/contacts': { status: 200, body: [{ id: 55953 }] } })
    assert.equal(await client.findContact('1173', 'Claire@Exemple.fr'), '55953')
    const url = decodeURIComponent(seen[0]!.url)
    assert.match(url, /thirdparty_ids=1173/)
    assert.match(url, /\(t\.email:=:'claire@exemple\.fr'\)/)
  })

  it('retrouve une proposition par sa référence client', async () => {
    const { client } = scripted({ '/proposals': { status: 200, body: [{ id: '77', ref: 'PR2611-0003' }] } })
    assert.deepEqual(await client.findProposalByClientRef('DV-2026-0001'), { id: '77', ref: 'PR2611-0003' })
  })

  it('lit l’identifiant rendu à la création, nu ou entre guillemets', async () => {
    const nu = scripted({ 'POST https://crm.exemple.fr/api/index.php/proposals': { status: 200, body: 412 } })
    assert.equal(await nu.client.createProposal({ socid: '1' }), '412')
    assert.deepEqual(nu.seen[0]!.json, { socid: '1' })
    const texte = scripted({ '/thirdparties': { status: 200, body: '1173' } })
    assert.equal(await texte.client.createThirdparty({ name: 'X' }), '1173')
  })

  it('refuse une création qui ne rend pas d’identifiant', async () => {
    const { client } = scripted({ '/proposals': { status: 200, body: { warning: 'rien' } } })
    await assert.rejects(client.createProposal({}), /n’a pas rendu l’identifiant de la proposition/)
  })

  it('rattache le contact comme interlocuteur CUSTOMER', async () => {
    const { seen, client } = scripted({ '/contact/': { status: 200, body: { success: true } } })
    await client.linkProposalContact('412', '55953')
    assert.equal(seen[0]!.method, 'POST')
    assert.equal(seen[0]!.url, 'https://crm.exemple.fr/api/index.php/proposals/412/contact/55953/CUSTOMER')
  })

  it('passe l’acceptation à Dolibarr : proposition close signée, avec la note (ADR 089)', async () => {
    const { seen, client } = scripted({
      'POST https://crm.exemple.fr/api/index.php/proposals/412/close': { status: 200, body: 412 },
      'GET https://crm.exemple.fr/api/index.php/proposals/412': { status: 200, body: { id: '412', statut: '1' } },
    })
    await client.closeProposal('412', true, 'Accepté par Camille Martin')
    assert.deepEqual(seen.map((call) => call.method), ['GET', 'POST'])
    assert.deepEqual(seen[1]!.json, { status: 2, note_private: 'Accepté par Camille Martin', notrigger: 0 })
  })

  it('valide d’abord une proposition brouillon, et ne reclôt pas une proposition déjà signée', async () => {
    const brouillon = scripted({
      '/proposals/412/validate': { status: 200, body: 412 },
      '/proposals/412/close': { status: 200, body: 412 },
      'GET https://crm.exemple.fr/api/index.php/proposals/412': { status: 200, body: { id: '412', statut: 0 } },
    })
    await brouillon.client.closeProposal('412', false, 'Refusé')
    assert.deepEqual(brouillon.seen.map((call) => call.url.split('/proposals/')[1]), ['412?contact_list=0', '412/validate', '412/close'])
    assert.equal((brouillon.seen[2]!.json as { status: number }).status, 3)
    const signee = scripted({ '/proposals/412': { status: 200, body: { id: '412', statut: 2 } } })
    await signee.client.closeProposal('412', true, 'x')
    assert.equal(signee.seen.length, 1)
    assert.equal(await signee.client.proposalStatus('412'), 2)
  })

  it('lit la référence que Dolibarr a donnée à la proposition', async () => {
    const { client } = scripted({ '/proposals/412': { status: 200, body: { id: '412', ref: '(PROV412)' } } })
    assert.equal(await client.proposalRef('412'), '(PROV412)')
  })

  it('dit quelle étape a échoué, avec le message de Dolibarr', async () => {
    const { client } = scripted({
      '/proposals': { status: 400, body: { error: { code: 400, message: 'Bad Request: Field options_typage_devis is mandatory' } } },
    })
    await assert.rejects(client.createProposal({}), (error: unknown) => {
      assert.ok(error instanceof DolibarrApiError)
      assert.equal(error.status, 400)
      assert.match(error.message, /^Création de la proposition : réponse 400 de Dolibarr — Bad Request: Field options_typage_devis is mandatory\.$/)
      return true
    })
  })

  it('ajoute au message de Dolibarr la raison rangée dans error.details', async () => {
    const { client } = scripted({
      '/proposals': {
        status: 500,
        body: { error: { code: 500, message: 'Internal Server Error: Error creating order', details: ['ErrorFieldRequired options_typage_devis'] } },
      },
    })
    await assert.rejects(client.createProposal({}), (error: unknown) => {
      assert.ok(error instanceof DolibarrApiError)
      assert.match(error.message, /Error creating order : ErrorFieldRequired options_typage_devis\.$/)
      return true
    })
  })

  it('reprend aussi des détails en objet ou dans debug, et renvoie au journal de Dolibarr quand il ne dit rien', async () => {
    const withObject = scripted({
      '/contacts': { status: 500, body: { error: { code: 500, message: 'Error creating contact', details: { 0: 'ErrorFieldRequired origine_contact' } } } },
    })
    await assert.rejects(withObject.client.createContact({}), /Error creating contact : ErrorFieldRequired origine_contact\.$/)
    const silent = scripted({ '/contacts': { status: 500, body: { error: { code: 500, message: 'Error creating contact', details: [''] } } } })
    await assert.rejects(silent.client.createContact({}), /Error creating contact\. Dolibarr ne dit pas pourquoi : voir son documents\/dolibarr\.log/)
  })

  it('garde le corps envoyé sur l’erreur, pour le déboguer à la main', async () => {
    const { client } = scripted({ '/contacts': { status: 500, body: { error: { code: 500, message: 'Error creating contact' } } } })
    await assert.rejects(client.createContact({ socid: '9', lastname: 'Martin' }), (error: unknown) => {
      assert.ok(error instanceof DolibarrApiError)
      assert.deepEqual(error.sent, { socid: '9', lastname: 'Martin' })
      assert.equal(error.endpoint, 'POST /contacts')
      return true
    })
  })

  it('lit la raison que Dolibarr 16 range dans error["0"]', async () => {
    const { client } = scripted({
      '/proposals': { status: 500, body: { error: { 0: 'Date of proposal is required', code: 500, message: 'Internal Server Error: Error creating order' } } },
    })
    await assert.rejects(client.createProposal({}), /Error creating order : Date of proposal is required\.$/)
  })

  it('cherche un contact sans tiers parmi ceux de l’adresse, et le rattache par PUT', async () => {
    const { seen, client } = scripted({
      'GET https://crm.exemple.fr/api/index.php/contacts': {
        status: 200,
        body: [
          { id: '59803', socid: '56838' },
          { id: '84398', socid: null },
          { id: '84432', socid: null },
        ],
      },
      'PUT https://crm.exemple.fr/api/index.php/contacts/84398': { status: 200, body: { id: '84398' } },
    })
    assert.equal(await client.findOrphanContact('claire@exemple.fr'), '84398')
    await client.attachContact('84398', '56990')
    const put = seen.find((call) => call.method === 'PUT')!
    assert.deepEqual(put.json, { socid: '56990', fk_soc: '56990' })
  })

  it('une clé refusée est dite en toutes lettres', async () => {
    const { client } = scripted({ '/proposals': { status: 401, body: { error: { code: 401 } } } })
    await assert.rejects(client.createProposal({}), /Dolibarr refuse la clé \(401\)/)
  })

  it('une page d’erreur du frontal ne casse pas la lecture', async () => {
    const { client } = scripted({ '/proposals': { status: 502, body: '<html>Bad gateway</html>' } })
    await assert.rejects(client.createProposal({}), /réponse 502 de Dolibarr — <html>Bad gateway<\/html>/)
  })
})

describe('appel sortant qui écrit', () => {
  const reponse = (status: number, corps = '') => new Response(corps, { status })

  it('envoie le corps en JSON, sans suivre de redirection', async () => {
    const vus: { url: string; init: RequestInit }[] = []
    const request = guardedRequest({
      resolve: async () => ['93.184.216.34'],
      fetchImpl: (async (url: URL, init: RequestInit) => {
        vus.push({ url: String(url), init })
        return reponse(200, '412')
      }) as unknown as typeof fetch,
    })
    const rendu = await request({
      url: 'https://crm.exemple.fr/api/index.php/proposals',
      method: 'POST',
      headers: { DOLAPIKEY: 'cle' },
      json: { socid: '1' },
    })
    assert.equal(await rendu.text(), '412')
    assert.equal(vus[0]!.init.method, 'POST')
    assert.equal(vus[0]!.init.redirect, 'manual')
    assert.equal(vus[0]!.init.body, '{"socid":"1"}')
    assert.deepEqual(vus[0]!.init.headers, { DOLAPIKEY: 'cle', 'content-type': 'application/json' })
  })

  it('garde la même garde que la lecture : https, adresse publique', async () => {
    const request = guardedRequest({ resolve: async () => ['10.0.0.5'], fetchImpl: (async () => reponse(200)) as typeof fetch })
    await assert.rejects(request({ url: 'http://crm.exemple.fr', method: 'POST', headers: {}, json: {} }), /https seulement/)
    await assert.rejects(request({ url: 'https://127.0.0.1', method: 'POST', headers: {}, json: {} }), /locale ou privée/)
    await assert.rejects(request({ url: 'https://crm.exemple.fr', method: 'POST', headers: {}, json: {} }), /adresse privée/)
  })

  it('lit jusqu’à 64 Kio de réponse', async () => {
    const request = guardedRequest({
      resolve: async () => ['93.184.216.34'],
      fetchImpl: (async () => reponse(200, 'x'.repeat(100_000))) as typeof fetch,
    })
    const texte = await (await request({ url: 'https://crm.exemple.fr', method: 'GET', headers: {} })).text()
    assert.equal(texte.length, 64 * 1024)
  })
})

describe('produit désigné par son libellé', () => {
  const label = 'Frais location - location de salle 1/2 journée'

  it('retient le seul produit au libellé exact', async () => {
    const { client } = scripted({ '/products?': { status: 200, body: [{ id: '1', label: `${label} bis` }, { id: '12557', label }] } })
    assert.equal(await client.findProductByLabel(label), '12557')
  })

  it('ne choisit pas entre deux homonymes', async () => {
    const { client } = scripted({ '/products?': { status: 200, body: [{ id: '1', label }, { id: '2', label }] } })
    assert.equal(await client.findProductByLabel(label), undefined)
  })

  it('prend des chiffres pour un rowid, sans appel', async () => {
    const { client, seen } = scripted({})
    assert.equal(await resolveProductId(client, '12559'), '12559')
    assert.equal(seen.length, 0)
  })
})
