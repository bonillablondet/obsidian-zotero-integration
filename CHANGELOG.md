# Changelog

This file records changes specific to the community-archive-derived fork.
Features inherited from upstream are not repeated here; see the upstream
history and [plugin documentation](docs/README.md).

## 3.2.2 corrective source checkpoint (prepared locally)

First versioned corrective checkpoint based on the accepted 3.2.1 N3
implementation. This candidate is built and has automated qualification
results, but is not an installable release and is not production qualified.
It does not retroactively change the accepted N3 candidate identity.

- Prepared package and plugin versions as 3.2.2; retained the existing plugin
  ID and minimum Obsidian version.
- No functional source or dependency changes since accepted N3.
- The version bump does not change the JavaScript bundle; the manifest carries
  the plugin version separately.

See the [consolidated N1–N3 qualification record](docs/N1-N3--BaselineQualification.md)
for artifact hashes, test results and remaining limitations.

## 3.2.1 engineering checkpoint (accepted December 19, 2026)

Independent corrections implemented against canonical commit
`2043211d87ff2ca5db31bf587b5024eac9f49171`:

- Reject incomplete or misidentified root bibliographic data before note
  lookup or writes; tolerate absent optional attachment data.
- Prevent recursive relationship cycles with library-safe active-path
  identities while preserving relationship references at cycle boundaries.
- Release owned queue slots exactly once in corrected request paths.
- Decline recursive expansion when relationship library association is
  unavailable, ambiguous, or outside the qualified same-library boundary.

Grub-basket commit `53cc94941e4c9912240500ca59342a876ec6630e` informed defect
discovery and assessment. No derivative implementation code was copied and no
dependencies were added.

N3.4 runtime validation passed 7/7 operator checks in the disposable N2.3
vault, including attachment-free import and reciprocal child-note
relationships. The accepted 3.2.1 artifacts were activated only there;
production deployment has not occurred. Qualification caveats remain: one
inherited newline test failure, no timeout or cancellation for stalled
requests, unqualified cross-library recursive retrieval, and unresolved Git
dependency provenance. See the consolidated qualification record.
