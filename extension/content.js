(() => {
  // Injection may be repeated after a reload or a lost message.
  if (globalThis.__subtitleWindowListenerInstalled) return;
  globalThis.__subtitleWindowListenerInstalled = true;

  let observedVideo = null;
  let observedTracks = null;
  function videoChanged() {
    chrome.runtime.sendMessage({ type: "subtitle-video-changed" }).catch(() => {});
  }
  function checkTracks() {
    if (!observedVideo) return;
    const tracks = Array.from(observedVideo.textTracks, track => [track, track.kind, track.mode]);
    if (observedTracks && (observedTracks.length !== tracks.length ||
        observedTracks.some((track, i) => track.some((value, j) => value !== tracks[i][j])))) videoChanged();
    observedTracks = tracks;
  }
  const observer = new MutationObserver(records => {
    if (!observedVideo) return;
    for (const record of records) {
      if (record.type === "attributes" &&
          (record.target === observedVideo || observedVideo.contains(record.target))) {
        videoChanged();
        return;
      }
      if (record.type === "childList" && [...record.addedNodes, ...record.removedNodes].some(node =>
        node === observedVideo || (node.nodeType === 1 &&
          (node.contains(observedVideo) || node.tagName === "VIDEO" || node.querySelector("video") ||
           (observedVideo.contains(node) && (node.tagName === "SOURCE" || node.querySelector("source")))))
      )) {
        videoChanged();
        return;
      }
    }
  });
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "subtitle-snapshot") return;
    if (location.origin !== message.origin) {
      sendResponse({ error: "origin-mismatch" });
      return;
    }
    try {
      const videos = document.querySelectorAll("video");
      if (videos.length !== 1) {
        sendResponse({ videoCount: videos.length });
        return;
      }
      const video = videos[0];
      if (observedVideo !== video) {
        if (observedVideo) {
          observedVideo.removeEventListener("emptied", videoChanged);
          observedVideo.removeEventListener("loadstart", videoChanged);
          for (const event of ["change", "addtrack", "removetrack"]) observedVideo.textTracks.removeEventListener(event, checkTracks);
        }
        observedVideo = video;
        observedTracks = null;
        video.addEventListener("emptied", videoChanged);
        video.addEventListener("loadstart", videoChanged);
        for (const event of ["change", "addtrack", "removetrack"]) video.textTracks.addEventListener(event, checkTracks);
      }
      checkTracks();
      const tracks = Array.from(video.textTracks, track => ({
        kind: track.kind,
        mode: track.mode,
        label: track.label,
        language: track.language
      }));
      const selected = tracks.map((track, index) => ({ track, index })).filter(({ track }) =>
        (track.kind === "subtitles" || track.kind === "captions") &&
        (track.mode === "showing" || track.mode === "hidden")
      );
      for (const { track, index } of selected) {
        try {
          const cues = video.textTracks[index].cues;
          if (cues === null) {
            track.error = "inaccessible";
          } else {
            track.cues = [];
            for (const cue of cues) {
              if (typeof cue.text !== "string") {
                track.error = "non-text";
                delete track.cues;
                break;
              }
              track.cues.push({ start: cue.startTime, end: cue.endTime, text: cue.text });
            }
          }
        } catch {
          track.error = "inaccessible";
        }
      }
      sendResponse({ videoCount: 1, tracks, time: video.currentTime, paused: video.paused });
    } catch {
      sendResponse({ error: "snapshot-failed" });
    }
  });
})();
