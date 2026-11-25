# rojadirecta-stremio

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run index.ts
```

This project was created using `bun init` in bun v1.4.0. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

## Artwork

Match posters, team logos and competition logos come from
[qwertyuiop8899/logo](https://github.com/qwertyuiop8899/logo). They are never
linked directly: the addon re-renders them on its own `/art/` endpoints
(1280×720 JPEG, blurred backdrop for logo-only images, rojadirecta wordmark
stamped bottom-right, cached in memory). When a match has no artwork in the repo
the generic sport image is used, and `/art/placeholder` is the last resort.
Events show their kick-off time (Europe/Rome) instead of the date.
