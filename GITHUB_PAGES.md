# PharmaSys — GitHub Pages

Cette version est une application HTML/JavaScript autonome. GitHub Pages n'a donc plus besoin de lancer `npm install` ou `npm run build`.

## Déploiement

Le workflow `.github/workflows/deploy.yml` prépare directement le site statique et le publie sur GitHub Pages.

URL :
`https://nurupharma865-svg.github.io/nurupharma/`

## Première configuration Supabase

1. Ouvrir le projet Supabase.
2. Aller dans **SQL Editor**.
3. Ouvrir/coller le contenu de `schema.sql`.
4. Exécuter tout le script.
5. Dans PharmaSys, saisir :
   - l'URL du projet : `https://xxxxx.supabase.co`
   - la clé **anon** (ou publishable key) du projet.
6. Donner un nom à l'espace et cliquer sur **Lier et configurer**.

Si l'application indique que `setup_tenant` n'existe pas, le script `schema.sql` n'a pas encore été exécuté complètement dans Supabase.

## Télécharger l'application Android (APK)

- Page de téléchargement : `https://nurupharma865-svg.github.io/nurupharma/telecharger.html`
- Le fichier doit s'appeler **`PharmaSys.apk`** et être placé **à la racine du dépôt** (à côté de `index.html`).
- Dans GitHub : **Settings → Pages → Source : GitHub Actions**. Le workflow `.github/workflows/deploy.yml` publie le site et l'APK à chaque push sur `main`.
- Tant que `PharmaSys.apk` n'est pas dans le dépôt, la page affiche « APK pas encore disponible ».
- Le guide pour fabriquer l'APK est dans `APK_ANDROID.md`.
