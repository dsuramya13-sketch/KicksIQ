# ShoeFin

ShoeFin is a single-page React application with a generated product catalogue, a server-side search endpoint, and a scheduled discovery workflow. The existing visual design is retained in `index.html`.

## Product discovery and deployment

- `catalog.json` and `brands.json` are the persistent discovery catalogue and brand directory. The sync job updates these files; they are not admin-managed UI data.
- `scripts/shoeSearchService.ts` queries configured Google Shopping providers and public official brand feeds, normalizes the results, retains cached products during provider outages, and paginates results.
- `scripts/syncProductCollection.ts` performs scheduled discovery, deduplication, image/link verification, and brand-directory updates.
- `.github/workflows/sync-shoefin.yml` runs the sync daily and can also be started manually from GitHub Actions.
- `api/search.ts` provides live paginated search. Deploy the project to Vercel (or another Node/serverless host that supports this API handler) to use it. GitHub Pages can host the static UI and generated JSON files, but it cannot execute `/api/search`.

### Required configuration

Set at least one of these server-side environment variables on the API host:

- `SERPER_API_KEY`
- `SERPAPI_API_KEY`

Add the same values as GitHub repository Actions secrets for scheduled synchronization. The official public storefront feeds can run without these API keys, but the broader Google Shopping discovery providers require them. Do not place API keys in `index.html` or any browser-visible file.

### Local development

```bash
npm install
npm run typecheck
npm test
npm run sync
npm run dev
```

`npm run dev` starts the Vercel development server. The static `index.html` remains the entry point.

## Notes on data quality

- Missing retailer size data remains unknown; ShoeFin does not invent UK sizes.
- UK/India, EU, and US sizes are normalized before matching. Unknown-size products remain visible in a separate “Size Not Verified” section.
- Images are shown only when the backend verification status is `VERIFIED`. Failed or mismatched images fall back to the neutral product placeholder; images are never borrowed from another product.
- A temporary source failure does not delete a previously discovered product. Products are marked out of stock only when all known retailer offers explicitly report unavailable.
- Search coverage depends on the providers and storefronts configured, their public endpoints, API credentials, and their terms/rate limits. No crawler can guarantee every shoe listing available in India.
