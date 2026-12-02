# Subtitle Window prototype

An unpacked MV3 Chrome/Edge extension that displays subtitle cues from a video in a separate movable window. Subtitle sources are detected automatically; the Jellyfin subtitle API is used only when no enabled browser text track has readable cues.

## Install and use

1. In Chrome or Edge, open the extensions page, enable developer mode, and load the `extension` directory as an unpacked extension.
2. Open and play a Jellyfin video in a normal tab. Click the extension icon to open the subtitle window.
3. Enter the server's exact HTTP(S) origin, including its port if applicable (for example `https://server.example:8096`). Click **Grant access & find tabs**, approve the browser prompt, choose a matching tab, and connect. Access is requested only in response to that button; no host is granted by default. Chrome host permission patterns do not distinguish ports, so the browser permission may cover other ports on that host; the extension checks the exact origin, including port, before reading a tab.
4. Choose current line or transcript, and optionally select a subtitle font and size (14–48 px). Leave the size blank or choose Default for the original typography. Display and font preferences are saved locally, not subtitle text. Named fonts must be installed locally and otherwise fall back to a generic font; no fonts are downloaded. In transcript mode, interacting with the cue area pauses auto-scroll; use **Resume auto-scroll** to follow playback again. Closing the window stops that window's polling; reopen it from the icon and reconnect.
5. The window prefers the first enabled browser subtitle/caption track with readable cues. Otherwise it checks subtitle stream indexes 0–9 in order on verified DirectPlay and locks the first readable stream. The status shows `TextTracks` or `ASS stream N`; **Re-detect** clears the lock and starts again. No index or source selection is needed. If none is readable, no cues are shown; detection resumes on an identity change or **Re-detect**. Failed eligibility checks are retried. Scans are at least three seconds apart, and clicks during a scan are ignored. Subtitle styling is reproduced for italic, bold, underline and color (SRT/HTML-ish `<i> <b> <u> <font color>` and ASS `\i \b \u \c \1c \r` overrides); the **Use subtitle bold/italic** and **Use subtitle colors** checkboxes (saved, default on) strip those attributes when cleared. Font family and size are not taken from subtitles.

Revoke site access through the browser's extension controls. The extension shows access and connection failures and clears old cues. Playback is polled, so updates are not instantaneous. Page reloads and temporary connection failures are retried. The extension does not switch tracks or enable disabled tracks.

## Floating overlay

In a terminal, run `cd overlay`, `npm install`, and `npm start`. Leave **Send to overlay** checked in the subtitle window. The overlay asks once whether to allow the extension ID; choose **Allow** to save that origin in the overlay's user-data `allowed.json`. Choose **Deny** to stop automatic retries and suppress new approval prompts for that origin for ten minutes. Toggle **Send to overlay**, press **Re-detect**, or reconnect to try again; retries within the cooldown are denied without a prompt. Unanswered requests close and retry with backoff. The overlay tray menu has **Reset approvals**, which revokes saved approvals and disconnects clients. Disable the checkbox to stop sending; the choice is saved. When another subtitle window takes over the overlay, the displaced window stops retrying and shows **Overlay used by another window**; toggle its checkbox to reconnect.

The overlay listens only on `127.0.0.1:17896`; the extension tries ports 17896–17900 in order. Subtitles are sent only after the overlay signals readiness, and clear on disconnect. By default the overlay is click-through and sits at the bottom of the primary display; launch with `--bottom` to adjust. To reposition it, use the tray **Move overlay** item or **Ctrl+Alt+M**, drag the dashed window, then click **Done** (or press Escape or toggle again); the position is saved and clamped to a display. Tray **Reset position** restores the default.

Approval trusts an extension origin, not a cryptographic identity: local programs can forge WebSocket origins or impersonate a loopback server. Use only on a trusted machine and approve only the expected extension ID.

## Scope and evidence

Only the selected tab's top document is inspected. Detection requires exactly one video; it chooses the first enabled (`showing` or `hidden`) subtitle/caption text track with valid cues. Empty, inaccessible or non-text tracks trigger the fallback; these conditions do not prove subtitles are absent or a format is unsupported. Video in a frame and image-based subtitles are outside this prototype. Text is rendered as text, not markup: paired `i`, `b`, `u`, `s` and `font` tags (only a valid `color` is used) and ASS override blocks become styled spans built with `textContent`; other paired tags are dropped but their text kept. Unpaired or unknown standalone tag-like text and HTML entities remain literal. A whole-cue paired `font` wrapper with quoted `face` and/or numeric `size` attributes is removed if it contains no other font tags; in such ASCII-Latin cues, line-initial left-to-right marks are also removed. Line breaks (including ASS `\N`) are displayed as spaces.

Automatic ASS probing requires a unique matching user/device DirectPlay session, an exact same-origin `/Videos/{item}/stream.{extension}` URL with a single `Static=true` and matching `MediaSourceId`, and server metadata confirming both item and source are local finite video files, not discs. Only `Static`, `MediaSourceId`, `DeviceId`, `ApiKey`, and `Tag` query parameters are accepted, without duplicates; other parameters, HLS, blob URLs, and reverse-proxy paths fail closed. These independent checks are needed because the session's playback method can be stale. The selected server's existing session token is used in memory in authorization headers for same-origin requests, not stored or sent to the extension window. The raw video URL stays in the page. Errors clear ASS cues; session and metadata are checked during probing and periodically during use. Probing finds the first readable stream, not necessarily the player-selected track. ASS-to-ASS switches or subtitles being turned off may be unobservable; Re-detect still chooses the first readable stream, so disconnect or close the window when you do not want those subtitles shown. This gate and extension time alignment have not been verified in a browser.

Prior observation in a browser console on a local Jellyfin server reporting version 12.4.0: an embedded ASS subtitle was visible while `video.textTracks.length` was 0. A selected external `Test Movie.en.srt` was displayed with language `und`, two cues and one active cue; timings were 1–4 and 5–8 seconds and the cue text values were strings. Browser identity (Chrome or Edge) and version were not verified. These are page-console observations, **not verification that the extension can access the tracks**, and do not establish universal format support.

The user reports the existing SRT extension's current line, transcript, pause, seek and reopen behavior working. In a separate browser proof on Jellyfin 12.4.0, the user observed a matching same-origin static DirectPlay URL without LiveStreamId and matching local video-file metadata, and retrieved 1,078 string-text ASS subtitle events. Alignment was not tested. Neither observation verifies the new extension integration, timing, or forced-transcode rejection.

## Validation

With Node.js 20 or newer, run `node --test tests\model.test.mjs tests\ass.test.mjs`. Automatic detection and overlay approval have not been browser-tested. Run `node --test overlay\test` for overlay tests.

| Manual scenario | Chrome | Edge |
| --- | --- | --- |
| Install unpacked, open, close and reopen window | Not run | Not run |
| Grant/deny exact-host permission, find matching tab and connect | Not run | Not run |
| Verify exact origin including different port and navigation away | Not run | Not run |
| External SRT: current line, transcript, pause, play, seek and cue boundaries | Not run | Not run |
| Change/remove track, empty list, inaccessible/non-text and multiple tracks | Not run | Not run |
| Reload tab, disconnect/reconnect, close tab and revoke permission | Not run | Not run |
| Browse transcript, resume auto-scroll and persist display mode | Not run | Not run |
| Enabled TextTracks preferred without authenticated requests; disabled/removed track triggers detection | Not run | Not run |
| Automatic ASS: skip unreadable indexes, lock first success, current line, transcript and seek | Not run | Not run |
| Automatic ASS: no readable tracks, Re-detect, identity change, reconnect and stale responses | Not run | Not run |
| Automatic ASS: forced transcode with stale session, HLS/blob and unsupported query parameters fail closed | Not run | Not run |
| Automatic ASS: local file metadata, remote/live/disc rejection, auth and network errors | Not run | Not run |
| Readability, keyboard use and safe rendering of markup-like cue text | Not run | Not run |
| Floating overlay: approve, display cues, clear on cue gap and disconnect, and disable | Not run | Not run |
| Floating overlay: deny, retry, restore approval and reset approvals | Not run | Not run |
| Floating overlay: font changes, click-through and bottom positioning | Not run | Not run |
| Styled cues: italic/bold/underline/color in window and overlay, and both preference checkboxes | Not run | Not run |
| Overlay move mode: tray, Ctrl+Alt+M, drag, Done/Escape, persistence across restart and Reset position | Not run | Not run |
| Automatic ASS: rapid Re-detect remains single-flight and discards stale results | Not run | Not run |
#   j e l l y f i n - s u b t i t l e - w i n d o w  
 