# ATMNOPIN Blog + Admin

## What is included
- Public blog listing at /blog
- Individual post pages at /blog/[slug]
- Protected admin area at /admin
- Draft/publish support, featured image, gallery images, YouTube/Vimeo links, tags, and simple SEO metadata
- Optional Cloudinary uploads for persistent image storage; local uploads are used when Cloudinary is not configured

## Admin login
1. Set `ADMIN_EMAIL` and either `ADMIN_PASSWORD_HASH` or `ADMIN_PASSWORD` in your environment.
2. Start the server with `node server.js`.
3. Open `/admin` and sign in.

## Create a post
1. Sign in at `/admin`.
2. Fill in title, excerpt, body, tags, status, and video links.
3. Upload a featured image and gallery images if desired.
4. Save as draft or publish.

## Media uploads
- Local uploads are stored in `uploads/`.
- If `CLOUDINARY_CLOUD_NAME` and `CLOUDINARY_UPLOAD_PRESET` are provided, image uploads go to Cloudinary instead.
- Only safe image types are accepted: jpg, jpeg, png, webp.

## Poker Wildlife
- Editorial series of fictional poker-table archetypes at `/stories/poker-wildlife`.
- Managed from the **Poker Wildlife** tab in `/admin` (create/edit/publish/feature/order/delete).
- Species images reuse the same upload flow as the blog. In production, a species using a local `/uploads/...` image cannot be published — upload it to Cloudinary first.
- Individual species: `/stories/poker-wildlife/<slug>`. Drafts are private; admins can preview with `?preview=1`.
- Smoke test: `node scripts/smoke-wildlife.js`.

## Environment variables
See `.env.example` for the variables. The server never reads that file: set real values in Railway's Variables tab, or for local development copy it to `.env` (git-ignored). Admin sign-in needs `ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH` (plaintext `ADMIN_PASSWORD` works locally only) and is disabled otherwise.
Optional: `SQLITE_DB_FILE` overrides the local SQLite path (used by the smoke test).

## Deployment notes
- The local upload path is fine for development.
- For persistent production hosting, configure Cloudinary upload preset and set the Cloudinary variables in your deployment environment.
