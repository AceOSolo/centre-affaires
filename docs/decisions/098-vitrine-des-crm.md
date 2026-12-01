# ADR 098 — Une vitrine des CRM dans « Connexion au CRM »

**Date** : 2026-12-01
**Statut** : accepté — recette du 01/12, lot 4. Complète l'ADR 065 sans en
changer le fonctionnement. Les choix par défaut marqués « à confirmer en
recette » sont à valider par le responsable produit.

## Contexte

Réglages > Connexion au CRM ne montrait que Dolibarr, le seul CRM branché
(ADR 065, 073). Le responsable veut voir les CRM courants du marché, avec leur
nom et leur logo, et un bouton vers leur vraie configuration. Choix du
01/12 : une **vitrine soignée**, sans nouveau connecteur.

## Décision

1. En tête de la page, une carte par CRM : Dolibarr, Axonaut, Microsoft
   Dynamics 365, HubSpot, Odoo, Pipedrive, Salesforce, Sellsy, Zoho CRM. La
   liste vit dans `src/modules/crm/vitrine.ts` ; l'ajuster = une ligne.
2. **Dolibarr** dit l'état réel de sa connexion : « Branché » quand un jeton
   d'accès est réglé (dans l'écran, ou l'ancien jeton du serveur), sinon « Pas
   encore branché », et le nombre de flux ouverts parmi ceux que le connecteur
   sait servir. Son bouton « Configurer » mène à la configuration existante,
   plus bas sur la même page, inchangée.
3. **Les autres** sont « Bientôt disponible », avec un lien vers la page
   officielle du CRM où l'on crée sa clé d'accès (nouvel onglet, signalé par
   une icône et pour les lecteurs d'écran). Rien n'est enregistré pour eux :
   pas de réglage, pas de colonne, pas de migration. Les brancher reste le
   chemin de l'ADR 065 (un connecteur, une ligne de catalogue, une migration de
   l'énumération).
4. **Logos** : fichiers SVG du dépôt, `public/crm/<id>.svg`, affichés en
   40 px, nom écrit à côté, texte alternatif vide. Les logos officiels ne
   peuvent pas être reproduits proprement de mémoire, et les télécharger à
   l'affichage enverrait l'adresse des visiteurs à des sites tiers : chaque
   CRM a donc une **pastille à ses initiales**, bleu foncé de la charte, texte
   blanc. Pour mettre un logo officiel (kit presse de l'éditeur), déposer son
   SVG sous le même nom : aucun code à changer.
5. **Ordre** : les CRM branchables d'abord (Dolibarr), puis les autres par
   ordre alphabétique — à confirmer en recette.

## Conséquences

- Aucun réglage nouveau, aucune donnée nouvelle : la page Réglages et son
  rangement (lot 6) ne changent pas.
- Les liens externes pointent vers des pages d'éditeurs qui peuvent bouger ;
  un lien mort se corrige dans `vitrine.ts`.
- Testé par `src/modules/crm/vitrine.test.ts` : ordre, logos présents, liens
  en https, état de Dolibarr et décompte des flux.
