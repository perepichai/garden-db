# web

Angular front end (standalone components, signals, hash routing). Reads the public Supabase API only (publishable key; RLS and column grants protect the data).

    cd web && npm ci
    npx ng serve      # http://localhost:4200
    npx ng build      # production build in web/dist (NOT deployed without the owner approval)
    npx ng test --no-watch

See the root README for the architecture and the PR-only workflow.
