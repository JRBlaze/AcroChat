# Publishing signed updates

The host checks [the latest release feed](https://github.com/JRBlaze/AcroChat/releases/latest/download/latest.json) at startup. The pinned public key is in `src-tauri/tauri.conf.json`. Keep its private half in a backed-up secret store outside Git and outside the build runners. Losing the private key requires a manual upgrade to trust a replacement key.

1. Bump the app version in `package.json`, the root records of `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and the matching Cargo lockfile. Use a stable version such as `1.2.1`. Run the checks in the README.
2. Build the exact commit using the desktop workflow. Confirm all four jobs passed and inspect the resulting files. Download the run without flattening the four platform subdirectories.
3. On a trusted signing machine, set `TAURI_SIGNING_PRIVATE_KEY` or `TAURI_SIGNING_PRIVATE_KEY_PATH` in a temporary environment for the signing process. Set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if needed. Do not print these values or store them in an environment file. Run the following from the repository root with a new destination directory.

```sh
gh run download RUN_ID --repo JRBlaze/AcroChat --dir evidence/candidate
node tools/prepare-release.mjs evidence/candidate release/candidate
```

4. Clear the signing environment. The tool checks each CI digest, signs the Windows installer, the two Mac app archives and both Linux packages with the declared version, and builds `latest.json` and `SHA256SUMS.txt`. The signatures are embedded in the manifest. DMGs and the Windows ZIP are for manual installation. Updater signatures are separate from operating system signing and notarization.
5. Set `ACROCHAT_RELEASE_DIR` to the absolute path of the prepared directory. Run `cargo test --manifest-path src-tauri/Cargo.toml --locked --test signed_release -- --nocapture`. Confirm all five updater targets verify. This uses a test host with an older version and never launches an installer. Clear the variable afterward.
6. Attach all ten files to one draft GitHub release with tag `v` followed by the version and the tested commit as its target. Compare the uploaded digests against local files. Publish the complete release as latest. Never promote a partial upload or a prerelease as latest.
7. With `ACROCHAT_VERIFY_PUBLIC=1`, rerun the signed release test against the public feed. Clear the variable. Verify the manual downloads and open **Updates** in the released app. Preserve published assets and create a higher patch version if a fix is needed.

The plugin picks the Linux package using Tauri's bundle marker. Keep both installer-specific entries. An unbundled Linux development executable has no such marker. On Mac the signed archive must contain a single top-level AcroChat.app with the same signature as the DMG copy. The Windows target covers both installed and portable hosts through NSIS.
