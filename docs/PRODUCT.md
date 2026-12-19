# Product specification

## Purpose

Zotero Integration connects Zotero bibliographic records with Obsidian notes.
Zotero remains the authority for bibliographic metadata, citation keys,
attachments and related-item data. Obsidian provides reference notes and the
user's analytical workspace.

## Product principles

- Prefer native integration between Zotero and Obsidian over external
  orchestration where practical.
- Preserve manually authored analytical content when reference notes are
  refreshed.
- Identify bibliographic records deterministically and safely across
  libraries; do not guess when required identity is missing or ambiguous.
- Follow JoelOS conventions when the plugin is integrated into that
  environment. This checkpoint does not change JoelOS canonical documentation.
- Preserve existing upstream functionality unless a concrete correctness,
  data-integrity, security or operational reason justifies a change.
- Keep upstream attribution and the existing GPL license grant.

## Scope and status

The accepted N1–N3 baseline retains the upstream citation, bibliography,
metadata, note, attachment, annotation, template and import workflows, with
narrow defensive corrections documented in the
[baseline qualification report](N1-N3--BaselineQualification.md).

N4 native functionality is pending separate requirements and implementation
authorization. Detailed N4 features, interaction design and architecture
decisions remain pending; this specification does not pre-approve them.

## Known product boundaries

Recursive relationship expansion is limited to safely identified items in the
same library namespace. Mixed or ambiguous relationship collections are
handled conservatively. Requests may stall indefinitely because no timeout or
cancellation mechanism has been introduced. Qualification does not guarantee
universal compatibility or byte-for-byte preservation of all authored note
content.
