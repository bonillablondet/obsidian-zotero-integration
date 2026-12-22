## 3.2.2 — corrective source checkpoint (local; no installable release)

Prepared from the accepted Zotero Integration 3.2.1 N3 implementation. This
versioned candidate passed 18/18 targeted tests; the full suite passed 50/51
with the inherited persisted-region newline failure. Type checking, lint and
production build passed. The source checkpoint has not been published remotely
as an installable release or production qualified, and N3.4 runtime checks
were not run on 3.2.2.

The JavaScript bundle is unchanged from accepted 3.2.1; the plugin version is
recorded in `manifest.json`. No functional source or dependency changes were
introduced for this version checkpoint.

The accepted 3.2.1 candidate remains the only candidate with N3.4 operator
runtime validation (7/7 checks) in the disposable N2.3 vault. Production
deployment has not occurred. Resolve Git dependency provenance and complete
production qualification before publication.

## Inherited upstream history through 3.2.1

The following upstream-generated history is retained from the canonical
baseline release notes:

806bfbc Add "firstAttachmentLink" template data
f0f9f9c 3.2.0
1b43895 Support epub and snapshot annotations
125bf26 Merge pull request #344 from brchristian/patch-1
7f967e0 Merge pull request #349 from abachant/fix-import-format-settings-327
1fdb5a9 Merge pull request #248 from fguiotte/patch-1
2754d35 Fix spelling of 'Bibliography'
60ec333 Update PDF Annotations.md
1961cad Fix coloCategory Blue
d05ea31 Fix colorCategory Purple
