# N1–N3 baseline qualification

**Closeout date:** December 19, 2026<br>
**Status:** Accepted by the operator<br>
This is the consolidated qualification and closeout record for the accepted
N1–N3 milestones. No separate R-2026-12-19-001 report is maintained.

## Accepted milestones

- **N1 — Repository establishment:** accepted and closed. Canonical ancestry
  and separate upstream/secondary references are retained. Secondary push
  protection is configured.
- **N2 — Independent baseline qualification:** accepted and closed with
  caveats. The canonical 3.2.1 baseline was statically assessed, built and
  exercised in a representative runtime environment. The inherited newline
  test failure and N2.2-F01 operational deviation are documented; frozen
  artifacts were preserved.
- **N3 — External patch assessment and corrective implementation:** accepted
  and closed. Grub-basket informed assessment, but no derivative code was
  copied and no dependency was added.

## N2 evidence

The runtime environment was Arch Linux with Obsidian 1.15.1, Zotero 10.0.8
and Better BibTeX 9.0.81. The separate build and automated-test environment
used Node.js 26.15.0 and Yarn Classic 1.22.22 on Arch Linux.
Operator-reported representative workflows included citation selection and
resolution, metadata retrieval, Data Explorer, personal-library identity,
attachments, template rendering, Markdown/YAML generation, multi-item import,
reimport and persisted-region preservation. N3.4 runtime qualification used
the accepted version 3.2.1 candidate, installed and activated in the
disposable N2.3 qualification vault. According to operator validation, all
seven N3.4 runtime checks passed. These included attachment-free import and
reciprocal relationships through Zotero child notes. Candidate and installed
artifact hashes matched. Production deployment has not occurred. These are
operator-validated runtime results, separate from automated checks and
independent source review; they do not establish universal compatibility.

The frozen N2.2 build and automated checks passed except for one inherited
persisted-region newline test. Git dependency provenance and preparation
behavior remain uncertain. Runtime qualification did not establish universal
compatibility, timeout recovery, group-library coverage, cyclic relationship
coverage in production, PDF annotation extraction across all cases, or
byte-for-byte content preservation.

N2.2-F01 recorded an operational deviation: after sandbox DNS failure, one
tool-level retry used `require_escalated` for dependency acquisition. The
recorded process ran as an unprivileged UID inside bubblewrap with documented
mount boundaries; host home, SSH directory, runtime socket and canonical
checkout were not mounted. However, inherited environment variables and open
file descriptors were not inventoried, so the evidence does not establish
that credentials or other host state could not reach the process. Production
data and application services were not documented as mounted, but this is not
a proof that all channels of access were absent. The review's corrective
requirements remain in force: do not request escalation or persistent command
approvals, keep acquisition and qualification isolated, and preserve frozen
artifacts. No such retry or network access occurred in this closeout.

## N3 corrections and evidence

Independent corrections on the canonical 3.2.1 baseline:

1. Guard missing bibliographic data and optional attachment collections;
   reject incomplete, unexpected or wrong-library root data before note
   writes.
2. Track library-safe identities along the active relationship path to stop
   cycles while retaining cycle-edge references, long acyclic chains and
   shared branches.
3. Release queue slots exactly once in the corrected request paths.
4. Propagate validated relationship identity consistently and limit recursive
   expansion to safely identified same-library references.

Automated qualification: 18/18 targeted tests passed; full suite 50/51 passed
with only the inherited newline test failing; type checking, lint and
production build passed. Independent source review and targeted remediation
were completed. Operator runtime and artifact-integrity results are recorded
as operator-reported evidence and are distinct from automated checks.

## Candidate identities

The frozen N2.2 candidate is retained under
`/workspace/n2.2-qualification-evidence/candidate`:

- `main.js`: `c291ac2df711a47f55256edced489d69d3f49f179735107b19e0240aba0c7402`
- `manifest.json`: `c18f252a1f921085467ba823d7d272a369e65e3f30011f6f9558ae420191395c`
- `styles.css`: `3ea6988aab6c45183dc69c85d5873787dcbbd0d76264f211c07b8400f9dbc06a`

The accepted N3 candidate is version 3.2.1 under
`/workspace/n3.3-independent-review-candidate`. Its artifacts remained
unchanged after qualification. Its source/config tree SHA-256 is
`bbe19b158f1a3b95f34b3dbf24fc693c085b313e1b44d08249c4f352f0113542`:

- `main.js`: `75a8fc5fdce1454569b0ae5585fc0bfce61baf197c7b36d7645c71b09f34c6ec`
- `manifest.json`: `c18f252a1f921085467ba823d7d272a369e65e3f30011f6f9558ae420191395c`
- `styles.css`: `3ea6988aab6c45183dc69c85d5873787dcbbd0d76264f211c07b8400f9dbc06a`

The candidate and installed artifact hashes matched during N3.4 validation.
This candidate was activated only in the disposable N2.3 qualification vault;
production deployment has not occurred.

## Attribution and license metadata

The source derives from the community-archive Zotero Integration repository
and preserves its upstream license text and copyright notices. Original
authorship is attributed in the upstream manifest to Michael Meyers
(`mgmeyers`); community contributors are acknowledged through the repository
history. Grub-basket commit `53cc94941e4c9912240500ca59342a876ec6630e` informed
the defect assessment; no derivative implementation code was copied.

`package.json` had inherited `"license": "MIT"`, inconsistent with
`LICENSE.md`, which contains the GNU General Public License version 3 text.
Its metadata now points to `LICENSE.md` without choosing between
GPL-3.0-only and GPL-3.0-or-later. The upstream license grant was not changed.

## Version 3.2.2 checkpoint and release preparation

The accepted and runtime-qualified N3 candidate remains version 3.2.1 and is
not retroactively relabeled. Version 3.2.2 is the versioned corrective source
checkpoint. A local source commit does not publish the source remotely or
create an installable release; no installable release or production
deployment has occurred, and 3.2.2 has not received runtime qualification.
The package and manifest versions are prepared as `3.2.2`, with a matching
`versions.json` entry retaining minimum Obsidian version `1.1.1`. The plugin
ID remains `obsidian-zotero-desktop-connector`. `yarn.lock` contains
dependency resolutions and requires no version change.

### Separate 3.2.2 build and automated qualification

The candidate is retained at `/workspace/n3.2.2-candidate`. Its source/config
identity SHA-256 is
`bbd5214df5b31a5feeac9c446aba359918a652ebeceeed4244153e4f5e0da9d1`.
The functional `src/**`, build configuration and styles match the accepted N3
source state; the version metadata is the only release-related source change.
No functional source or dependency changes were introduced after N3.

The build and automated checks ran separately from the N2.3 runtime
environment, using Node.js 26.15.0, Yarn Classic 1.22.22 and the existing
qualified dependency tree. No dependency installation or network access was
used. Results: 18/18 targeted tests passed; the full suite passed 50/51, with
only the inherited persisted-region newline test failing; type checking, lint
and production build passed. This is automated build evidence, not runtime
qualification of version 3.2.2.

| 3.2.2 artifact | SHA-256 | Comparison with accepted 3.2.1 |
|---|---|---|
| `main.js` | `75a8fc5fdce1454569b0ae5585fc0bfce61baf197c7b36d7645c71b09f34c6ec` | Byte-identical; version metadata is not bundled into JavaScript. |
| `manifest.json` | `ec3cee556d215108941d0123534b1b1b51d1929fc9835be7aff10ba869ebe4e9` | Only the version field changed from 3.2.1 to 3.2.2. |
| `styles.css` | `3ea6988aab6c45183dc69c85d5873787dcbbd0d76264f211c07b8400f9dbc06a` | Byte-identical. |

The 3.2.2 candidate was not activated, remotely published or production
qualified.
The accepted 3.2.1 candidate and frozen N2.2 artifacts remain unchanged.

The existing `version-bump.mjs` reads `npm_package_version`, updates
`manifest.json` and `versions.json`, while the `bump` script also stages files
and regenerates release notes from Git history. The `release` script commits,
tags and pushes. Neither script was invoked.

The tag-triggered `.github/workflows/release.yml` runs on every pushed tag. It
uses Node.js 18, runs `npm install` and `npm run build`, then calls
`gh release create` to publish that tag and upload `main.js`, `manifest.json`,
`styles.css` and `release-notes.md`. A pushed tag can therefore publish an
installable GitHub release automatically. The workflow does not use Yarn's
frozen lockfile procedure. No workflow changes or release actions occurred.

Before publication, resolve Git dependency provenance and complete production
qualification. Separate authorization is required for commit, tag, push,
release publication and production deployment.

The N2.2 dependency review pinned `@codemirror/language` to Git commit
`1aadcc247f20ccfda76424a9f853dbb4ee203fdc`. Its `prepare` script
(`cm-buildhelper src/index.ts`) ran during Yarn dependency preparation despite
`--ignore-scripts`. The temporary Yarn clone reported a different HEAD,
`f3c1d6c975e568506883f6045c893e71f87b65d2`; inspection did not establish that
generated outputs came from that different HEAD or prove a source/output
mismatch. Provenance and reproducibility therefore remain unresolved.

## Limitations carried forward

- The inherited persisted-region newline test failure remains unchanged.
- A stalled request may block the serialized request queue indefinitely; no
  timeout or cancellation mechanism was added.
- Relationship expansion is restricted to the same-library boundary.
  Ambiguous or mixed-library references are preserved without recursive
  expansion; cross-library retrieval is not qualified.
- Git dependency provenance must be resolved before production deployment.
- Qualification is representative, not universal, and did not establish
  byte-for-byte preservation of all manually authored content.

N4 native development, N5 production qualification and N6 community
contribution remain pending. Separate requirements and authorization are
required before N4.
