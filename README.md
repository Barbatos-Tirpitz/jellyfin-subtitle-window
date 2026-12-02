# Jellyfin Subtitle Window

## What it is

A Chrome/Edge Manifest V3 extension that displays a video's subtitles in a separate window, with an optional floating Electron overlay.

## Features

- Movable subtitle window with **Current line** and **Transcript** modes.
- Automatic source choice: enabled browser `TextTracks` first; otherwise probe ASS indexes 0–9 on verified DirectPlay only, stopping at the first readable stream.
- Styled italic, bold, underlined, and colored cues, with subtitle font and size controls.
- Optional floating, click-through overlay. Use tray **Move overlay** or **Ctrl+Alt+M** to enter move mode; tray actions include **Reset position** and **Reset approvals**.

## Install the extension

1. In Chrome or Edge, open the extensions page (`chrome://extensions` or `edge://extensions`) and enable Developer mode.
2. Select **Load unpacked** and choose this repository's `extension` folder.
3. Open a Jellyfin video, then click the extension icon to open Subtitle Window.

## Set up the overlay

From a terminal:

```text
cd overlay
npm install
npm start
```

Approve the extension origin in the native dialog the first time it connects. Approval is saved until revoked with the tray's **Reset approvals** action. The tray also provides **Move overlay** and **Reset position**. The overlay listens on `127.0.0.1:17896`; the extension tries ports 17896–17900. To adjust the default bottom offset, run `npm start -- --bottom 20` (pixels). There is no configurable `--port` argument.

## Use it

1. In Subtitle Window, enter the Jellyfin server's exact HTTP(S) origin, click **Grant access & find tabs**, and approve the browser's site-access prompt.
2. Select the matching tab and click **Connect**. Use **Re-detect** after changing playback or when you want to restart automatic source detection.
3. Choose Current line or Transcript. Adjust subtitle font, size, bold/italic, and color preferences as desired. In Transcript mode, use **Resume auto-scroll** after browsing the transcript.
4. To use the overlay, leave **Send to overlay** enabled and start the overlay app. Disable it to stop sending cues.

## Privacy and security

The extension requests site access only when you initiate it and checks the exact origin, including port. The Jellyfin token stays in the page context; in-page code uses it only for same-origin Jellyfin requests and does not pass it to the extension window. There is no telemetry or third-party service; the configured Jellyfin server is contacted directly for subtitle data. Overlay cues travel only over loopback to `127.0.0.1`. The overlay's first-use origin approval is trust-on-first-use (TOFU), not cryptographic authentication; a local program could impersonate a loopback service or extension origin. Use it on a trusted machine.

## Limits

- ASS probing works only for verified DirectPlay. The first readable ASS index may not be the track selected in the Jellyfin player.
- ASS probing uses Jellyfin-specific APIs. Other sites are supported only when they expose readable browser text tracks.
- Dragging the overlay in move mode has not been manually verified.

## Tests

```text
node --test tests\model.test.mjs tests\ass.test.mjs
node --test overlay\test
```

## Manual test matrix

All checks below are **Not run**.

| Platform | Extension install and subtitle modes | TextTracks and ASS source choice | Overlay approval and click-through | Overlay move, save, and reset |
| --- | --- | --- | --- | --- |
| Chrome | Not run | Not run | Not run | Not run |
| Edge | Not run | Not run | Not run | Not run |
| Electron | Not run | Not run | Not run | Not run |