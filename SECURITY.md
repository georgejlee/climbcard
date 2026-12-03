# Security

Please report security problems privately, through GitHub's **Report a vulnerability** button on the
repository's Security tab, rather than in a public issue.

What's in scope:

- **The local web server** (`npm run web`, `ride-planner web`). It should listen on 127.0.0.1 only,
  serve this folder read-only, never serve hidden files, and answer only to requests addressed to
  127.0.0.1 or localhost.
- **The web page.** It must not send ride files or profiles anywhere. Its content security policy
  allows only its own origin and the USGS elevation service.
- **The Strava connector.** It keeps your API app's credentials and tokens in
  `~/.config/ride-planner/strava.json`, readable only by you, and deletes cached segments after 7 days.
- **The file readers** (FIT, TCX, GPX), which parse files from anywhere.
