# Publishing Tussle

Each published GitHub release ships the same CLI under two public npm names.
Once the first release is published, choose **one** of these install commands.
Both provide the same `tussle` executable.

```sh
npm install -g @hillock-tech/tussle
# Or install the unscoped package
npm install -g tussle
```

Keep the leading `@` for the scoped npm package. Without it, npm interprets
`hillock-tech/tussle` as a GitHub repository.

## Before the first release

Confirm that the releasing account can publish both names, including public
packages under the npm organization `hillock-tech`. Configure the repository
Actions secret `NPM_TOKEN` with permission to publish both packages from CI.
The repository's GitHub organization does not grant npm permissions.

## Check a release locally

Run from a clean checkout with Node.js 22.13 or later.

```sh
npm ci
npm test
npm run build
node --test scripts/release.test.mjs
node scripts/release.mjs
```

The last command prepares both tarballs in a temporary directory and runs
`npm publish --dry-run` for each. It leaves the checkout and registry unchanged.

## Publish and recover

Update the version and lockfile together. Publish a GitHub release with a tag
matching the package version, such as `v0.1.0`. The publish workflow tests and
builds once, then publishes the scoped name first and the plain name second.
The two uploads are separate. If one fails, fix the access issue and rerun the
same workflow. It skips an existing version only if its integrity matches the
new tarball. Investigate any mismatch before choosing a new version.
