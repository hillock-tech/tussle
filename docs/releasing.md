# Publishing Tussle

This is for maintainers who cut releases. Each published GitHub release ships the CLI to npm as `tussle`.

```sh
npm install -g tussle
```

The scoped name `@hillock-tech/tussle` comes later. To add it, publish it once by hand, give it a trusted publisher, then add it to `names` in `scripts/release.mjs`.

## Before the first release

npm only lets you add a trusted publisher to a package that already exists, so the first version goes up by hand.

1. Run `npm login` with an account that has two-factor authentication on.
2. Run `npm publish` from a clean checkout of `main`.
   - `prepublishOnly` runs the tests and the build first.
3. On npmjs.com, open the `tussle` package, then **Settings**, then **Trusted publishing**.
4. Choose **GitHub Actions**. Set organization `hillock-tech`, repository `tussle` and workflow `publish.yml`. Leave environment blank.
5. Make sure the next release publishes from the workflow, then turn off token publishing for the package.

The workflow signs in to npm through GitHub Actions OIDC. It needs no npm token secret.

## Check a release locally

Run from a clean checkout with Node.js 22.13 or later.

```sh
npm ci
npm test
npm run build
node --test scripts/release.test.mjs
node scripts/release.mjs
```

The last command packs each release name in a temporary directory and runs
`npm publish --dry-run` for it. It leaves the checkout and registry unchanged.

## Publish and recover

Update the version and lockfile together. Publish a GitHub release with a tag
matching the package version, such as `v0.1.0`. The publish workflow tests and
builds once, then publishes each name in `scripts/release.mjs`. If an upload
fails, fix the access issue and rerun the same workflow. It skips an existing version only if its integrity matches the
new tarball. Investigate any mismatch before choosing a new version.
