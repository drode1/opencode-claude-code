# opencode-claude-code

## Releases and Semantic Versioning

The primary repository is Forgejo `e.remezov/opencode-claude-code`. Forgejo CI checks the source package on `ubuntu-latest` and, on a push to `main`, publishes the `opencode-dist` branch. The sidecar matrix and the release packaging run in the GitHub mirror through `github-release.yml`. GitHub `drode1/opencode-claude-code` is a mirror, and `github-release.yml` publishes the release there by tag. Do not push to GitHub directly.

The project follows [Semantic Versioning](https://semver.org/): a version is `MAJOR.MINOR.PATCH`.

- **PATCH:** bug fixes and backward-compatible corrections.
- **MINOR:** backward-compatible features and additions.
- **MAJOR:** breaking changes, incompatible migrations, full redesigns, and large features that the operator assigned to this level.

Documentation-only changes and internal test-only changes do not change the version unless this section says otherwise.

Before every release:

1. Choose the bump by the most significant change and record the rationale.
2. Update the version in `package.json` and `package-lock.json`, and the release metadata, including the version section in `CHANGELOG.md`.
3. Make sure that the tag `vX.Y.Z`, the package version in it, and the release version match.
4. State the selected bump (PATCH, MINOR or MAJOR) and the reason in the release notes: in the version section of `CHANGELOG.md` and in the release description. Add them by hand to release notes that were generated automatically.
