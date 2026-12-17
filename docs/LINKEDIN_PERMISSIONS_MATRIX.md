# LinkedIn — autorisations et limites vérifiées le 17 décembre 2026

**BLOCKED pour la qualification externe.** Aucun appel OAuth ni envoi LinkedIn pendant ces tests. Vérifier les produits activés dans le portail développeur, une identité de recette consentante, les clés applicatives, le chiffrement et la correspondance exacte de l’URI HTTPS de retour.

| Action | Autorisation du fournisseur | Comportement audité |
|---|---|---|
| Identifier un membre | [OpenID Connect](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2), openid, profile, email | Les deux retours OAuth vérifient le state et le sujet. L’adresse peut manquer. |
| Publier comme membre | [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), w_member_social | Le module partagé exige un compte personnel actif non expiré, le droit local et la correspondance du jeton. L'ancien endpoint ugcPosts reste à migrer et qualifier. |
| Lire les publications ou commentaires d’un membre | r_member_social, accès restreint | Droit non demandé. Lecture externe bloquée. |
| Lire ou publier comme page | r_organization_social ou w_organization_social selon l’action et [rôle de page autorisé](https://learn.microsoft.com/en-us/linkedin/marketing/usecases/page-management/organic-posts-usecase) | Aucun consentement de page démontré. Le module partagé bloque les URN d’organisation. |
| Renouveler | [Refresh tokens](https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens) pour partenaires éligibles | Éligibilité inconnue. Reconnexion nécessaire. Le retrait local efface les jetons sans prouver une révocation distante. |

## Vérifications avant activation

- Examiner les droits effectifs côté fournisseur. Si la réponse omet scope, le code conserve les droits demandés. L’injection réservée aux administrateurs et les comptes historiques demandent une nouvelle vérification indépendante.
- Le sélecteur traite les changements dans une transaction. Un compte supprimé localement, expiré ou révoqué ne peut être restauré par une simple sélection. Les appels sans identifiant explicite échouent si plusieurs comptes sont actifs. Pour une proposition client, contrôler le rattachement au compte actif du propriétaire.
- Lier durablement chaque approbation au compte choisi, y compris les publications personnelles. Tester deux processus PostgreSQL concurrents, les changements de compte entre approbation et envoi et la reprise après une réponse incertaine. Ne jamais relancer une publication incertaine sans rapprochement externe. Les envois directs sans proposition n’ont pas de réservation durable.
- Tests hors ligne dans `tests/unit/linkedin-identity.test.ts` avec adaptateurs simulés, `linkedin-token-crypto.test.ts` et `linkedin-oauth-state.test.ts`. Ils ne qualifient ni PostgreSQL, ni les permissions du compte, ni une livraison réelle.
