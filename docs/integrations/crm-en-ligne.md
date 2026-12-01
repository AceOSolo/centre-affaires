# Brancher un CRM en ligne (ADR 102)

Axonaut, HubSpot, Odoo, Pipedrive, Salesforce, Sellsy et Zoho CRM. Pour
Dolibarr, voir `dolibarr.md`.

## Le principe

Rien à installer du côté du CRM. Le centre y crée un accès (une clé, ou un
identifiant et un secret), le colle dans **Réglages > Connexion au CRM**, et
c'est le site qui appelle le CRM :

- **à chaque devis prêt**, et toutes les cinq minutes, il crée le devis dans le
  CRM (si « Le site crée les devis dans le CRM » est coché), et en relit
  l'issue ;
- **tous les quarts d'heure** (`/api/maintenance/crm`), il crée les factures
  **brouillon** des consommations (si la case est cochée) et relit les flux
  reçus ouverts : entreprises, contrats, produits, factures émises.

Chaque appel laisse une ligne au journal des échanges, en bas de la page. Un
appel qui échoue est repris au passage suivant, sans doublon.

## Ce que chaque CRM permet

| CRM | Devis | Factures brouillon | Tiers | Contrats | Produits | Factures émises |
|---|---|---|---|---|---|---|
| Axonaut | devis | — ¹ | oui | commandes récurrentes | oui | oui |
| HubSpot | transaction (deal) | oui | oui | — | oui | oui |
| Odoo | devis (`sale.order`) | oui | oui | — ² | oui | oui |
| Pipedrive | transaction (deal) | — ³ | oui | — | oui | — ³ |
| Salesforce | opportunité | — ⁴ | oui | oui ⁵ | oui | — ⁴ |
| Sellsy | devis | oui | oui | — | oui | oui |
| Zoho CRM | devis (`Quotes`) ⁶ | — ⁷ | oui | — | oui | oui ⁶ |

1. L'API d'Axonaut ne crée que des factures définitives, numérotées.
2. Les abonnements d'Odoo sont réservés à Odoo Enterprise.
3. Pipedrive n'a pas de factures.
4. Salesforce n'a pas de factures en standard (Billing est une option payante).
5. Type, ressource et loyer viennent de champs personnalisés à désigner.
6. Devis et factures n'existent qu'à partir de l'édition Standard de Zoho CRM.
7. Zoho numérote une facture dès sa création : pas de vrai brouillon.

Le détail (étapes de création de l'accès, droits à donner, limites) est affiché
à l'écran quand on choisit le CRM ; il vient de chaque connecteur
(`src/modules/crm/api/<crm>.ts`, `setupSteps` et `limits`).

## Le SIRET

HubSpot, Pipedrive, Salesforce et Zoho n'ont pas de champ SIRET. Si le centre
en a créé un (champ personnalisé), donnez son nom à l'écran : le site s'en sert
pour retrouver une entreprise et le remplit à la création. Sans lui, une
entreprise est retrouvée par l'adresse électronique de ses contacts, puis par
son nom exact.

## Les lignes sans produit

Odoo, Salesforce et Zoho exigent un produit sur chaque ligne d'un devis. Pour
une ligne saisie à la main, le site emploie un service générique
(`SITE-LIGNE-LIBRE`, ou le code réglé à l'écran pour Zoho) : voir les étapes du
CRM à l'écran.

## Avant de vendre le site sur un CRM : l'essai

Les connecteurs sont écrits d'après la documentation officielle de chaque
éditeur et testés par des appels simulés, **pas encore sur un vrai compte**.
Les points incertains sont marqués `À vérifier sur un compte de test` dans le
code de chaque connecteur. Pour chaque CRM, une fois, sur un compte d'essai
(tous en proposent un gratuit) :

1. Créer l'accès en suivant les étapes affichées, l'enregistrer, **Tester la
   connexion**.
2. Ouvrir le flux « Devis », cocher l'envoi, faire une demande de salle depuis
   le site public : le devis doit apparaître dans le CRM avec ses lignes, ses
   montants HT et sa TVA justes, l'entreprise et le contact.
3. Accepter le devis dans l'espace client : son issue doit passer dans le CRM.
   Puis l'inverse : gagner (ou signer) un autre devis dans le CRM, attendre un
   passage — la demande se confirme sur le site.
4. Ouvrir « Tiers » et « Produits », attendre un passage : les fiches du CRM
   arrivent sur le site, le journal dit combien.
5. Là où c'est permis : une consommation (pli numérisé), puis le passage du
   jour d'envoi — une facture **brouillon** apparaît dans le CRM, jamais
   validée.
6. Relire le journal des échanges : aucune ligne en échec inexpliquée.

Corriger ce qui doit l'être dans le connecteur, retirer le commentaire « À
vérifier » correspondant.
