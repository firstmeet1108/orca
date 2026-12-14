This Bot Groups preview uses the `v1.4.309` release baseline and keeps its profile separate from stable Orca. It includes Bot group chats, nested sidebar folders, drag and drop, and 18 Bot group and folder CLI commands. [Source commit](https://github.com/firstmeet1108/orca/commit/d8fa08c169ffc3c4ae566aaeab49e8ab3622a766)

## What's new in this build

- Drag a nested folder onto the Bots header target to move it back to the top level, including when it is an only child.
- Moving a folder to the top level keeps its subtree and Bot placements together.
- Existing nested dragging, sibling sorting, cycle rejection, and folder context menus remain unchanged.

## Install and update

- **Windows x64.** If you use an older portable preview ZIP, quit that copy, run the `.exe` installer, and open the installed Orca Bot Groups Preview. For later updates, choose **Help > Check for Updates**, download the update, and select **Restart to Update**.
- **macOS Apple Silicon and Intel.** Download the `-macos-arm64.zip` for Apple Silicon or the `-macos-x64.zip` for Intel. Extract **Orca Bot Groups Preview.app** and move it to Applications. These builds are signed ad hoc. If macOS blocks the first launch, verify the ZIP against `SHA256SUMS.txt` and use **Open Anyway** in **System Settings > Privacy & Security**. For later updates, choose **Orca Bot Groups Preview > Check for Updates**, quit the preview, and replace the app with the one in the verified ZIP. [Apple's first-launch instructions](https://support.apple.com/en-us/102445)

`SHA256SUMS.txt` lists the checksums for the three packages and their update manifests.

## Import stable Orca data

On first launch, the preview imports supported local data from your stable Orca profile. In an existing preview, choose **Import Stable Orca Data** from the app menu on macOS or the File menu on Windows to open a separate snapshot. Choose **Open Regular Preview** to return to your regular preview profile.

Supported import data includes Bots, sidebar folders, Markdown Bot memory, group chats, and supported group messages, replies, and images.

## Verification

The source change passed the web typecheck, focused folder tests, lint and formatting checks, plus a real-pointer sidebar regression covering root moves, nested moves, hierarchy restoration, context menus, and persistence.

Windows startup smoke and in-app upgrade verification run in the build workflow. Both macOS architectures are checked for packaged native-module architectures and strict code-signature validity.
