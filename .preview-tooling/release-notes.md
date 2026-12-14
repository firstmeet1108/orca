This Bot Groups preview uses the `v1.4.309` release baseline and keeps its profile separate from stable Orca. It includes Bot group chats, nested sidebar folders, drag and drop, and 18 Bot group and folder CLI commands. [Source commit](https://github.com/firstmeet1108/orca/commit/e113fc79320f5e888057d05671755761ec88a9b0)

## What's new in this build

- Drag a folder onto the center of another folder to nest it. Drag near the top or bottom edge of a sibling folder to reorder it.
- Moving a folder keeps its subtree and Bot placements together, and dropping a folder onto itself or one of its descendants is rejected.
- Right-click a folder, or use its `…` button, to rename it, create a subfolder, move bots here, move the folder, or remove it.

## Install and update

- **Windows x64.** If you use an older portable preview ZIP, quit that copy, run the `.exe` installer, and open the installed Orca Bot Groups Preview. For later updates, choose **Help > Check for Updates**, download the update, and select **Restart to Update**.
- **macOS Apple Silicon and Intel.** Download the `-macos-arm64.zip` for Apple Silicon or the `-macos-x64.zip` for Intel. Extract **Orca Bot Groups Preview.app** and move it to Applications. These builds are signed ad hoc. If macOS blocks the first launch, verify the ZIP against `SHA256SUMS.txt` and use **Open Anyway** in **System Settings > Privacy & Security**. For later updates, choose **Orca Bot Groups Preview > Check for Updates**, quit the preview, and replace the app with the one in the verified ZIP. [Apple's first-launch instructions](https://support.apple.com/en-us/102445)

`SHA256SUMS.txt` lists the checksums for the three packages and their update manifests.

## Import stable Orca data

On first launch, the preview imports supported local data from your stable Orca profile. In an existing preview, choose **Import Stable Orca Data** from the app menu on macOS or the File menu on Windows to open a separate snapshot. Choose **Open Regular Preview** to return to your regular preview profile.

Supported import data includes Bots, sidebar folders, Markdown Bot memory, group chats, and supported group messages, replies, and images.

## Verification

Windows passed startup smoke and an in-app upgrade from the `1.4.309-preview.0` test build to `1.4.309-preview.29`, including installer execution, restart, and profile preservation. The smoke test also verified first launch, a separate import snapshot, existing preview data, and isolation from stable data.

On both macOS architectures, the app and packaged native modules passed architecture checks. The app passed `codesign --verify --strict` on both builds. [GitHub Actions run 49239306115](https://github.com/firstmeet1108/orca/actions/runs/49239306115)
