# web

Angular front end (standalone components, signals, hash routing). Reads the public Supabase API only (publishable key; RLS and column grants protect the data).

    cd web && npm ci
    npx ng serve      # http://localhost:4200, AI answers from placeholder fixtures
    npx ng serve -c live     # the same, against the real `ask` function (spends the daily quota)
    npx ng build      # production build in web/dist (NOT deployed without the owner approval)
    npx ng test --no-watch   # unit tests (Vitest)
    npm run lint             # ESLint (angular-eslint + typescript-eslint)
    npm run format:check     # Prettier (npm run format to fix)
    npm run check            # lint + format + tests + build, same as the web-ci workflow

See the root README for the architecture and the PR-only workflow.

## Structure

- `src/app/core`: config (public values only), `Api` (HttpClient), `supabase.interceptor` (apikey, timeout, one DbUnavailableError), pure helpers (`search-state`, `cards`, `highlight`) with tests.
- `src/app/pages`: `search-page` (Signal Forms search box, `rxResource`, precomputed cards, `@boundary`), `about-page`. Styling is Tailwind CSS v4 (utility classes in the templates, no SCSS): `src/styles.css` holds the design tokens as CSS variables (light/dark via prefers-color-scheme), the `@theme` mapping and a few shared component classes (`.btn`, `.notice`). Setup is the same as `ng new --style=tailwind` produces (`.postcssrc.json` + `@import 'tailwindcss'`); prettier-plugin-tailwindcss sorts the classes.
- Tests (Vitest, zoneless): pure functions, `Api` with `HttpTestingController`, pages with `RouterTestingHarness`, and a WCAG AA contrast test over the design tokens (light and dark).
