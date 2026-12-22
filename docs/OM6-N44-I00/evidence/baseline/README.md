## Obsidian Zotero Integration

This repository is an independently maintained engineering fork descended
from the [community-archive repository](https://github.com/community-archive/obsidian-zotero-integration).
It preserves the original Zotero Integration plugin ID and upstream feature
set. The original project was authored by Michael Meyers (`mgmeyers`) with
contributions from the upstream community; see the upstream documentation and
history for usage guidance and attribution.

### Development status

The N1–N3 engineering checkpoint was accepted on December 19, 2026. The
accepted and N3.4 runtime-qualified candidate is version 3.2.1. A separate
version 3.2.2 corrective source checkpoint has been prepared for review; no
installable release has been published and it is not production qualified.
Production deployment has not occurred. N4 native functionality development
requires separate requirements and authorization. This component is intended
to fit JoelOS conventions as a native Zotero-to-Obsidian integration; no
JoelOS canonical documentation has
been changed as part of this checkpoint.

### Development

Use Node.js and Yarn Classic with the dependency versions recorded in
`package.json` and `yarn.lock`:

```sh
yarn install --frozen-lockfile --ignore-scripts
yarn dev       # watch and rebuild main.js during development
yarn build     # production bundle
```

Run dependency acquisition in an isolated environment without access to
credentials or production data. The `--ignore-scripts` flag is not a guarantee
that no script will run: during N2.2, Yarn Classic still ran the Git
CodeMirror dependency's preparation script. The dependency's provenance and
preparation behavior need resolution before production deployment. Do not
treat these commands as release approval. The `bump` and `release` scripts
also stage files, create commits or tags, and push; inspect their effects and
obtain separate authorization before using release automation.

### Project documents

- [Fork changelog](CHANGELOG.md)
- [Product specification](docs/PRODUCT.md)
- [Roadmap](docs/ROADMAP.md)
- [Consolidated N1–N3 qualification record](docs/N1-N3--BaselineQualification.md)
- [Upstream plugin documentation](docs/README.md)

### Compatibility and known limitations

The baseline was qualified with Obsidian 1.15.1, Zotero 10.0.8 and Better
BibTeX 9.0.81 on the recorded N2.2 environment. This representative
qualification does not establish universal compatibility. Known issues and
scope limits include the inherited persisted-region newline test failure,
requests that can remain stalled indefinitely, same-library-only recursive
relationship expansion, and unresolved Git dependency provenance. See the
[baseline qualification record](docs/N1-N3--BaselineQualification.md) before
using this fork as a deployment artifact.

### License and attribution

The upstream GPL license text and copyright notices are preserved in
[LICENSE.md](LICENSE.md). This fork retains upstream attribution to Michael
Meyers and the community contributors recorded in the
[community-archive project](https://github.com/community-archive/obsidian-zotero-integration).
Grub-basket is acknowledged in the qualification report as an engineering
reference. The package metadata points to `LICENSE.md`; the precise
GPL-3.0-only versus GPL-3.0-or-later designation remains unresolved.

The existing Obsidian Community Plugins installation and support instructions
below describe the upstream plugin. They do not indicate that this fork has
been released.

---

Insert and import citations, bibliographies, notes, and PDF annotations from Zotero into Obsidian. Requires the [Better BibTeX for Zotero](https://retorque.re/zotero-better-bibtex/installation/) plugin.

You can find the documentation for this plugin [here](https://github.com/mgmeyers/obsidian-zotero-integration/blob/main/docs/README.md). The documentation is currently incomplete. Please reach out if you'd like to help.

## Help, how do I install the plugin?

In Obsidian, open Settings, on the left under Options open Community Plugins, on Community Plugins select Browse and search for 'Zotero Integration'

## Help, the plugin doesn't load!

Please insure your Obsidian installer version is at least `v0.13.24`. If not, try reinstalling obsidian.

## Help, I get an error when creating a citation or bibliography!

Please ensure you have selected a quick copy style in Zotero:

<img src="https://raw.githubusercontent.com/mgmeyers/obsidian-zotero-integration/main/screenshots/04.png" alt="A screenshot Zotero's quick copy settings">

And that you can copy a citation in Zotero when and item is selected:

<img src="https://raw.githubusercontent.com/mgmeyers/obsidian-zotero-integration/main/screenshots/05.png" alt="A screenshot Zotero's edit menu showing the copy citation option">


## Screenshots

<img src="https://raw.githubusercontent.com/mgmeyers/obsidian-zotero-integration/main/screenshots/01.png" alt="A screenshot of this plugin's settings">

<img src="https://raw.githubusercontent.com/mgmeyers/obsidian-zotero-integration/main/screenshots/02.png" alt="A screenshot of available plugin commands">

<img src="https://raw.githubusercontent.com/mgmeyers/obsidian-zotero-integration/main/screenshots/03.png" alt="A screenshot of the Zotero search bar">

<img src="https://raw.githubusercontent.com/mgmeyers/obsidian-zotero-integration/main/screenshots/demo.gif" alt="A short gif demonstraiting importing notes form Zotero into the current file">
