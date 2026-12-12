# sfl-loader

Public distribution of the Sunflower Land bot loader (`loader.js`).

This repo contains a single file on purpose: the loader is public and downloadable
without authentication. The bot bundle itself stays in the private repo
`VQToan/sfl-bot` and is fetched by the loader with a GitHub token that has
`Contents: Read` access.

## Get it

```
https://raw.githubusercontent.com/VQToan/sfl-loader/main/loader.js
```

```bash
curl -fsSL https://raw.githubusercontent.com/VQToan/sfl-loader/main/loader.js -o loader.js
```

## Use it

Paste the contents of `loader.js` into the browser console on
<https://sunflower-land.com/play/>, then give the loader a token:

```js
sflBoot.setToken('github_pat_...')
```

The loader downloads the current bot bundle, starts it, and checks for updates
every five minutes.

## Source

`loader.js` is generated from the private repo and published with
`scripts/publish-loader.sh` there. Do not edit it here.
