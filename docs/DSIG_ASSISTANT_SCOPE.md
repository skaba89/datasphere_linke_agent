# DLA-07B — Assistant DSIG à affectation serveur

Brouillon, sans appel externe réel ni changement Render. POST /api/ai/dsig accepte uniquement prompt et maxTokens (1–256) sous session authentifiée, plan IA et budget de débit existants. Réponse courte conseillée à l'utilisateur, non fiable et non publiée. Le générateur existant de posts longs reste inchangé : 256 tokens ne permettent pas de garantir ses exigences JSON/multi-post.

Configuration serveur, désactivée par défaut :
- DSIG_GATEWAY_ENABLED=true (uniquement après qualification de recette).
- DSIG_GATEWAY_ORIGIN : origine HTTPS approuvée, sans chemin.
- DSIG_GATEWAY_ACCOUNTS_JSON : tableau de userId, organizationId et clé distincte attribuée côté serveur à l'organisation ; ne pas conserver dans Git, logs ou capture. Aucun identifiant tenant, modèle, URL ni clé ne peut provenir du navigateur.
- DSIG_GATEWAY_MODEL et DSIG_GATEWAY_FALLBACK_MODEL : facultatifs, modèles autorisés contractuellement.
- Clés limitées à chat. Plusieurs utilisateurs explicites d'une même organisation peuvent partager une clé ; une clé ne doit jamais couvrir deux organisations.
- La rotation du secret reconstruit le registre et ses états locaux. Aucune substitution vers un autre fournisseur ni rejeu après résultat ambigu.

Tests : configuration erronée, absence d'affectation, clé distincte, partage du quota local et rotation (transport simulé), HTTP authentifié désactivé sur PostgreSQL de recette. Avant activation réelle : vérifier les correspondances compte/tenant et clé coté DSIG, origin, modèle, quotas et logs, utiliser une demande synthétique et comparer les compteurs. Ne jamais transmettre de données métier ou personnelles avant validation. Pas d'interface intégrée ni test réel de la passerelle dans ce lot.
