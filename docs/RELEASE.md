# Release checklist

## Package metadata

- Match the version in `package.json` to the changelog and the installation examples. Keep the package name and the module name in `cordis.patch.yml` consistent.
- Check `engines.dsh` against each target Host. Use a Node.js version supported by both the Host and the plugin.
- Check that `dsh.bundle.patch` and the Web client point to the shipped files. Confirm that the Host entry point, client, icon and locale files are exported.
- Include [LICENSE](../LICENSE) and [third-party notices](../THIRD_PARTY_NOTICES.md) in the archive. Keep the original copyright notices in bundled code.

## Build and inspect the package

Run these commands from the checkout. Commit the generated `client.js` whenever the client source changes.

```sh
npm run build
npm pack --dry-run
npm pack
```

The prepack script checks that `client.js` matches its source. Inspect the archive for the Cordis patch, entry points, icon, locale files, [Chinese guide](AGENTS.zh.md), [English guide](AGENTS.md) and each `meta.detail` page. Keep local profiles, credentials and generated archives out of the package.

## Installation and distribution

Follow the [installation instructions](../README.md) to install the archive in a separate Web profile. Check the loaded version and open the Team panel. Confirm that the default profile selects only the Chinese guide and `guideLanguage: en` selects only the English guide for native, approval and Codex members.

For npm distribution, use the package name and version from the manifest. For Git distribution, specify the HTTPS repository URL and commit. The Git tree includes the built client, so installation requires no build script. For catalog discovery, provide the npm package name or HTTPS Git URL to the index maintainer. The reference generator requires `dsh.bundle` and excludes private packages.
