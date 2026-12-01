# ADR 102 — Les CRM en ligne, appelés par le site

**Date** : 2026-12-01
**Statut** : accepté. Remplace le point 3 de l'ADR 098 (« les autres sont
Bientôt disponible »). Complète les ADR 065, 066, 073, 089 et 101 sans
changer leur fonctionnement pour Dolibarr. Les choix par défaut marqués « à
confirmer » sont à valider par le responsable produit.

## Contexte

La vitrine de l'ADR 098 annonçait Axonaut, HubSpot, Odoo, Pipedrive,
Salesforce, Sellsy et Zoho CRM « Bientôt disponible ». Le 01/12, le
responsable demande de les brancher tous : le site doit pouvoir être vendu à un
centre quel que soit son CRM.

Dolibarr, lui, vient chercher et pousser ses données sur l'API du site
(`/api/dolibarr/*`) : un développeur Dolibarr a écrit un connecteur de son
côté. Pour les CRM en ligne, personne n'écrira rien de leur côté : le centre
crée une clé, et c'est tout.

## Décision

1. **Le site appelle lui-même le CRM en ligne**, avec la clé que la direction
   règle dans Réglages > Connexion au CRM. Il n'y a ni jeton d'accès à
   remettre, ni route `/api/<crm>/*`.
2. **Un contrat commun** (`src/modules/crm/api/commun.ts`) : un connecteur par
   CRM (`src/modules/crm/api/<crm>.ts`) ne fait que traduire dans la langue de
   son CRM (chercher et créer une entreprise, un contact, un devis, une facture
   brouillon ; lister des entreprises, contrats, produits, factures). Tout le
   reste est commun et déjà écrit pour Dolibarr :
   - **Devis** : les mêmes devis « prêts », envoyés par le même déclencheur
     (`pushReadyProposals` passe la main au moteur quand le CRM du centre n'est
     pas Dolibarr) ; l'issue suit dans les deux sens (ADR 089) ;
   - **Factures brouillon** : le même registre des consommations, le même
     regroupement (ADR 101), jamais validées ni envoyées ;
   - **Tiers, contrats, factures émises** : le connecteur rend le corps que
     l'API du site attend de Dolibarr (`docs/integrations/dolibarr.md`), relu
     par les mêmes contrôles (`readThirdParty`, `readCrmContract`,
     `readCrmInvoice`) et appliqué par les mêmes fonctions ;
   - **Produits** : lus comme un produit Dolibarr (ADR 049), la référence fait
     tout (`tarif.<type>…` ou code de service).
3. **Le moteur** (`src/modules/crm/api/synchro.ts`) tourne tous les quarts
   d'heure (`POST /api/maintenance/crm`) ; les devis partent aussi aussitôt
   prêts et toutes les cinq minutes, comme pour Dolibarr. La lecture reprend
   depuis le dernier passage complet, moins dix minutes de marge, par pages ;
   où elle en est se garde dans `crm_connections.sync_state` (migration 0038),
   remis à zéro au changement de CRM. Chaque appel fait une ligne au journal
   des échanges.
4. **Identifiants** : tous les champs d'un CRM (clé, identifiant et secret
   OAuth, adresse de l'instance, base Odoo, région Zoho…) sont gardés
   ensemble, en JSON, dans la clé chiffrée existante (`outbound_key_sealed`).
   Aucune colonne par CRM ; un secret n'est jamais réaffiché. Les jetons OAuth
   ne vivent qu'en mémoire du processus.
5. **Ce qu'un CRM n'a pas, le site ne l'invente pas** : pas de facture
   brouillon là où l'API ne crée que des factures définitives (Axonaut), pas
   de factures du tout chez Pipedrive et Salesforce, pas de contrats là où le
   CRM n'en a pas. L'écran grise ces flux et chaque connecteur dit ses limites
   à la direction (`limits`). **Le site n'émet jamais une vraie facture** : la
   règle de l'ADR 101 vaut pour tous.
6. **Les « devis » suivent l'objet commercial de chaque CRM** : proposition
   (Dolibarr), devis (Axonaut, Sellsy, Zoho), bon de commande en devis (Odoo),
   transaction avec ses produits (HubSpot, Pipedrive), opportunité avec ses
   lignes (Salesforce). La référence du site y est rangée dans un champ que le
   connecteur sait rechercher : un envoi rejoué ne crée pas de doublon.
7. **SIRET** : là où le CRM n'a pas de champ SIRET, un réglage facultatif
   désigne le champ personnalisé qui le porte ; sans lui, l'entreprise est
   retrouvée par adresse électronique puis par nom exact.
8. **Vitrine** : toutes les cartes se choisissent ; celle du CRM du centre dit
   son état réel (« Branché » quand ses identifiants sont enregistrés).

## Conséquences

- **Écrits d'après la documentation officielle de chaque éditeur, sans compte
  de test** : chaque connecteur est couvert par ses tests (appels simulés),
  et les points incertains sont marqués « À vérifier sur un compte de test »
  dans son code. Avant de vendre le site à un centre sur un CRM donné, un
  essai sur un compte d'essai de ce CRM est nécessaire (notice :
  `docs/integrations/crm-en-ligne.md`).
- La crontab du serveur gagne une ligne (`infra/serveur/README.md`).
- Odoo : JSON-RPC, déprécié à partir d'Odoo 19, retiré en Odoo 22 (2028) ; le
  connecteur sera à porter vers la nouvelle API d'ici là.
- Brancher un autre CRM : un fichier sous `src/modules/crm/api/`, une ligne
  dans `crmApiIds`, `crmConnectorIds` et `api/catalogue.ts`, une migration de
  l'énumération, une carte dans `vitrine.ts`.
- Testé par `api/socle.test.ts` (identifiants, reprise de la lecture,
  montants, produits), un fichier de tests par connecteur, et les tests de la
  vitrine et du test de connexion.
